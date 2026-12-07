import { perfMark } from '$lib/platform/perf-marks';

/**
 * Mark an entry's first presented opportunity: two rendering opportunities after an
 * active run starts (the first may only upload the reused scene). Returns the cancel.
 */
export function markEntryFrame(runEpoch: number): () => void {
	let inner = 0;
	const outer = requestAnimationFrame(() => {
		inner = requestAnimationFrame(() => perfMark('visitor:entry-frame', { runEpoch }));
	});
	return () => {
		cancelAnimationFrame(outer);
		cancelAnimationFrame(inner);
	};
}
