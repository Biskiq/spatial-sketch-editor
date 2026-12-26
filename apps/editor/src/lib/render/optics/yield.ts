/**
 * G4 Stage 6b WS5 · cooperative macrotask yield via `MessageChannel` (C19).
 *
 * Replaces nested `setTimeout(0)` calls, which Chromium clamps to >= 4 ms per
 * hop (costing a third or more of an 8 ms worker slice). Uses a single reusable
 * `MessageChannel` with a FIFO resolver queue. Ports are ref'd only while a
 * yield is pending and unref'd when idle, so a standalone Node CLI with a
 * top-level awaited yield does not exit early and idle ports never keep
 * test/CLI event loops alive. Falls back safely to `setTimeout(0)` when
 * `MessageChannel` is unavailable.
 *
 * Node drains up to 1000 chained port messages before it returns to its event
 * loop, which starves timers and incoming requests for seconds. Where
 * `setImmediate` exists (Node only, never a browser) it is one loop turn per
 * yield, so it is used instead.
 */

type YieldResolver = () => void;

const queue: YieldResolver[] = [];
let channel: MessageChannel | null = null;
let scheduled = false;

function ensureChannel(): MessageChannel | null {
	if (channel !== null) return channel;
	if (typeof MessageChannel !== 'function') return null;
	const created = new MessageChannel();
	const p1 = created.port1 as MessagePort & { unref?: () => void };
	const p2 = created.port2 as MessagePort & { unref?: () => void };
	p1.onmessage = () => {
		scheduled = false;
		const batch = queue.splice(0);
		if (queue.length === 0) {
			p1.unref?.();
			p2.unref?.();
		}
		for (let i = 0; i < batch.length; i++) batch[i]!();
	};
	p1.unref?.();
	p2.unref?.();
	channel = created;
	return channel;
}

/** Yield one macrotask turn without Chromium's >= 4 ms nested timer clamp. */
export function yieldCooperative(): Promise<void> {
	const immediate = (globalThis as { setImmediate?: (task: () => void) => unknown }).setImmediate;
	if (typeof immediate === 'function')
		return new Promise<void>((resolve) => void immediate(() => resolve()));
	const mc = ensureChannel();
	if (mc === null) {
		return new Promise<void>((resolve) => setTimeout(resolve, 0));
	}
	return new Promise<void>((resolve) => {
		queue.push(resolve);
		if (!scheduled) {
			scheduled = true;
			const p1 = mc.port1 as MessagePort & { ref?: () => void };
			const p2 = mc.port2 as MessagePort & { ref?: () => void };
			p1.ref?.();
			p2.ref?.();
			mc.port2.postMessage(null);
		}
	});
}

/** Yield until this thread has nothing else to do, where the browser can tell. */
export function yieldToAll(): Promise<void> {
	const { scheduler } = globalThis as {
		scheduler?: {
			postTask?(task: () => void, options: { priority: 'background' }): Promise<void>;
		};
	};
	return scheduler?.postTask?.(() => {}, { priority: 'background' }) ?? yieldBehind();
}

/** Who goes first on a thread that several works share: the first light of a world, then its display. */
export const URGENCY = { solve: 0, display: 1, firstLight: 2 } as const;
type Urgency = (typeof URGENCY)[keyof typeof URGENCY];

/** Turns that more urgent work gets for each turn of the rest. */
const URGENT_TURNS = 4;
const urgent = [0, 0, 0];

/** Work of this urgency runs until the returned function is called. */
export function hurry(urgency: Urgency): () => void {
	urgent[urgency]!++;
	let over = false;
	return () => {
		if (!over) urgent[urgency]!--;
		over = true;
	};
}

/** `yieldCooperative` that lets more urgent work go ahead. */
export async function yieldBehind(urgency: Urgency = URGENCY.solve): Promise<void> {
	await yieldCooperative();
	const waits = () => urgent.some((count, other) => other > urgency && count > 0);
	for (let turn = 1; turn < URGENT_TURNS && waits(); turn++) await yieldCooperative();
}
