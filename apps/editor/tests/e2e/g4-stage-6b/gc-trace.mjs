/**
 * Matches worker slice breaches against the garbage collections Chromium traced.
 *
 * Workers expose no heap reading, so a long slice cannot tell its own GC pause from long work.
 * The trace runs on the browser clock; one `performance.mark` on the page ties it to wall time.
 */
export const GC_TRACE_CATEGORIES = ['v8', 'blink.user_timing', '__metadata'];
export const GC_TRACE_ANCHOR = 'qei-gc-clock';

/**
 * @typedef {{ name: string, ph?: string, ts?: number, dur?: number, pid?: number, tid?: number,
 *   args?: { name?: string } }} TraceEvent
 * @typedef {{ kind: string, thread: string, startedAtMs: number, durationMs: number }} GcPause
 * @typedef {{ phase: string, elapsedMs: number, startedAtMs: number, endedAtMs: number }} Breach
 */

/** Top-level pauses only; the per-step events nested inside them would count time twice. */
const PAUSES = new Set(['MajorGC', 'MinorGC']);

/**
 * The events this module reads, taken from the raw trace bytes. A minutes-long trace exceeds the
 * longest string V8 allows, so events are cut out one at a time instead of parsing the whole file.
 *
 * @param {Buffer} trace
 * @returns {TraceEvent[]}
 */
export function gcTraceEvents(trace) {
	const wanted = [...PAUSES, 'thread_name', GC_TRACE_ANCHOR].map((name) => `"name":"${name}"`);
	/** @type {TraceEvent[]} */
	const events = [];
	let from = 0;
	let depth = 0;
	let quoted = false;
	for (let at = 0; at < trace.length; at++) {
		const byte = trace[at];
		if (quoted) {
			if (byte === 0x5c) at++;
			else if (byte === 0x22) quoted = false;
		} else if (byte === 0x22) quoted = true;
		else if (byte === 0x7b) {
			if (++depth === 2) from = at;
		} else if (byte === 0x7d && depth-- === 2) {
			const text = trace.toString('utf8', from, at + 1);
			if (wanted.some((name) => text.includes(name))) events.push(JSON.parse(text));
		}
	}
	return events;
}

/**
 * @param {TraceEvent[]} events
 * @param {number} anchorWallMs
 * @returns {GcPause[] | null}
 */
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
			const startedAtMs = anchorWallMs + ((event.ts ?? 0) - (anchor.ts ?? 0)) / 1000;
			return {
				kind: event.name,
				thread: threads.get(`${event.pid}:${event.tid}`) ?? '',
				startedAtMs,
				durationMs: (event.dur ?? 0) / 1000,
			};
		})
		.sort((a, b) => a.startedAtMs - b.startedAtMs);
}

/**
 * For each breach, the traced GC time inside it on a worker thread.
 *
 * @param {Breach[]} breaches
 * @param {GcPause[]} pauses
 */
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
