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
