/**
 * G4 · the device of a Canvas for a thread that belongs to none, as the worker of the sky.
 *
 * A page has a device for each Canvas and no other. Whoever wants one is lent that of the Canvas made
 * last, and takes its turns in the GPU slot there. A Canvas that goes takes its device along: what was
 * under way is lost, and the next one is asked for anew.
 */
import type { RelayPort } from '../gpu-view/device-relay';

/** Serves the device behind the port until the returned function is called. */
export type LendDevice = (port: RelayPort) => () => void;

/** A Canvas that is about to come. Without one there is no picture either that would wait. */
const WAIT_MS = 2_000;

const lenders: LendDevice[] = [];
const waiting = new Set<() => void>();

/** A Canvas has a device to lend, until the returned function is called. */
export function offerDevice(lend: LendDevice): () => void {
	lenders.push(lend);
	for (const wake of [...waiting]) wake();
	return () => {
		const at = lenders.indexOf(lend);
		if (at >= 0) lenders.splice(at, 1);
	};
}

/**
 * Gives a port to a device, or `null` when there is no Canvas. The returned function gives it back, or
 * asks no longer.
 */
export function borrowDevice(give: (port: MessagePort | null) => void): () => void {
	let end: (() => void) | null = null;
	let limit: ReturnType<typeof setTimeout> | undefined;
	const settle = () => {
		clearTimeout(limit);
		waiting.delete(settle);
		const lend = lenders.at(-1);
		if (!lend) return give(null);
		const { port1, port2 } = new MessageChannel();
		end = lend(port1 as unknown as RelayPort);
		give(port2);
	};
	if (lenders.length) settle();
	else {
		waiting.add(settle);
		limit = setTimeout(settle, WAIT_MS);
	}
	return () => {
		clearTimeout(limit);
		waiting.delete(settle);
		end?.();
		end = null;
	};
}
