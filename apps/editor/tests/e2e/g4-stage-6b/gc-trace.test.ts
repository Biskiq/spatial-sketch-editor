import { describe, expect, it } from 'vitest';
import { breachGcOverlap, gcPauses, gcTraceEvents } from './gc-trace.mjs';

const events = [
	{ name: 'thread_name', ph: 'M', pid: 1, tid: 7, args: { name: 'DedicatedWorker thread' } },
	{ name: 'thread_name', ph: 'M', pid: 1, tid: 1, args: { name: 'CrRendererMain' } },
	{ name: 'qei-gc-clock', ph: 'I', pid: 1, tid: 1, ts: 5_000_000 },
	{ name: 'MajorGC', ph: 'X', pid: 1, tid: 7, ts: 4_010_000, dur: 20_000 },
	{ name: 'MinorGC', ph: 'X', pid: 1, tid: 1, ts: 4_012_000, dur: 9_000 },
];

describe('GC trace', () => {
	it('places pauses on the wall clock and charges a breach only for its own worker thread', () => {
		const pauses = gcPauses(events, 100_000)!;
		expect(pauses[0]).toMatchObject({ kind: 'MajorGC', startedAtMs: 99_010, durationMs: 20 });
		const [hit, miss] = breachGcOverlap(
			[
				{ phase: 'forward-transport', elapsedMs: 30, startedAtMs: 99_005, endedAtMs: 99_035 },
				{ phase: 'raw-field', elapsedMs: 20, startedAtMs: 99_040, endedAtMs: 99_060 },
			],
			pauses,
		);
		expect(hit).toMatchObject({ gcMs: 20, workMs: 10, kinds: ['MajorGC'] });
		expect(miss).toMatchObject({ gcMs: 0, workMs: 20, kinds: [] });
	});

	it('cuts its own events out of the raw trace bytes', () => {
		const noise = { name: 'Other } "{ event', ph: 'X', args: { nested: { deep: '\\"}' } } };
		const trace = Buffer.from(
			JSON.stringify({ traceEvents: [noise, ...events, noise], metadata: { a: {} } }),
		);
		expect(gcTraceEvents(trace)).toEqual(events);
	});

	it('reports nothing when the clock anchor is missing', () => {
		expect(gcPauses(events.slice(3), 100_000)).toBeNull();
	});
});
