/**
 * Matches worker slice breaches against the garbage collections Chromium traced.
 *
 * Workers expose no heap reading, so a long slice cannot tell its own GC pause from long work.
 * The trace runs on the browser clock; one `performance.mark` on the page ties it to wall time.
 */
export const GC_TRACE_CATEGORIES = [
	'v8',
	'devtools.timeline',
	'disabled-by-default-v8.gc',
	'blink.user_timing',
	'__metadata',
];
export const GC_TRACE_ANCHOR = 'qei-gc-clock';

/** Top-level pauses only; the per-step events nested inside them would count time twice. */
const PAUSES = new Set(['MajorGC', 'MinorGC']);

export function gcPauses(events, anchorWallMs) {
	const anchor = events.find((event) => event.name === GC_TRACE_ANCHOR);
	if (!anchor) return null;
	const threads = new Map(
		events
			.filter((event) => event.name === 'thread_name')
			.map((event) => [`${event.pid}:${event.tid}`, event.args?.name ?? '']),
	);
	return events
		.filter((event) => PAUSES.has(event.name) && event.ph === 'X')
		.map((event) => {
			const startedAtMs = anchorWallMs + (event.ts - anchor.ts) / 1000;
			return {
				kind: event.name,
				thread: threads.get(`${event.pid}:${event.tid}`) ?? '',
				startedAtMs,
				durationMs: (event.dur ?? 0) / 1000,
			};
		})
		.sort((a, b) => a.startedAtMs - b.startedAtMs);
}

/** For each breach, the traced GC time inside it on a worker thread. */
export function breachGcOverlap(breaches, pauses) {
	return breaches.map((breach) => {
		const inside = pauses.filter(
			(pause) =>
				/worker/i.test(pause.thread) &&
				pause.startedAtMs < breach.endedAtMs &&
				pause.startedAtMs + pause.durationMs > breach.startedAtMs,
		);
		const gcMs = inside.reduce(
			(total, pause) =>
				total +
				Math.min(breach.endedAtMs, pause.startedAtMs + pause.durationMs) -
				Math.max(breach.startedAtMs, pause.startedAtMs),
			0,
		);
		return {
			phase: breach.phase,
			elapsedMs: breach.elapsedMs,
			gcMs,
			workMs: breach.elapsedMs - gcMs,
			kinds: inside.map((pause) => pause.kind),
		};
	});
}
