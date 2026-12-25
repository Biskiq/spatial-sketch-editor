/** G4 WS9 · a tracer that rounds in its own way gets every block, so light never depends on timing. */
import { describe, expect, it } from 'vitest';
import {
	createForwardBlocks,
	type ForwardBlock,
	type ForwardBlockTracer,
	type ForwardHelper,
} from '$lib/render/g4/forward-blocks';
import type { PhotonHelp } from '$lib/render/g4/solve-help';
import type { ForwardTracerSetup } from '$lib/render/g4/ws6-caustic-continuation';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createSliceClock, runCooperativeSteps } from '$lib/render/optics/cooperative';
import type { OpticalScene } from '$lib/render/optics/scene';
import { createTileHelpers } from '$lib/render/transport/tile-helpers';

const ranges = Array.from({ length: 40 }, (_, k) => ({
	sourceId: 'sun',
	replicateId: 'r0',
	firstOrdinal: k * 256,
	count: 256,
}));
type Tagged = ForwardBlock & { readonly by: string };
const blockOf = (range: (typeof ranges)[number], by: string) =>
	({
		planId: 'plan',
		range,
		by,
		deposits: [],
		casters: { paths: [], path: new Uint16Array(), root: new Uint16Array(), score: new Float64Array() },
		prepared: { ok: false },
	}) as unknown as Tagged;
const later = <T>(value: T, ms: number) => new Promise<T>((done) => setTimeout(() => done(value), ms));

async function whoTraced(options: { opensAfter: number; leavesAt?: number; refuses?: boolean }) {
	const { opensAfter, leavesAt = Number.POSITIVE_INFINITY, refuses } = options;
	let open = false;
	let gone = false;
	let out = 0;
	let asked = 0;
	const only: ForwardHelper = {
		alone: true,
		get room() {
			return open ? 6 - out : 0;
		},
		async trace(range) {
			out++;
			if (++asked > leavesAt) gone = true;
			const back = gone || range.firstOrdinal % 1024 === 0;
			const block = await later(back ? null : blockOf(range as never, 'gpu'), 1 + (asked % 3));
			out--;
			return block;
		},
	};
	const worker: ForwardHelper = {
		room: 2,
		trace: (range) => later(blockOf(range as never, 'cpu'), 1),
	};
	const blocks = createForwardBlocks({
		ranges,
		tracer: () =>
			({
				planIdOf: () => 'plan',
				*steps(range: (typeof ranges)[number]) {
					yield;
					return blockOf(range, 'cpu');
				},
			}) as unknown as ForwardBlockTracer,
		helpers: () => (gone ? [worker] : [only, worker]),
		...(refuses ? { reserve: () => null } : {}),
	});
	setTimeout(() => {
		open = true;
		blocks.share();
	}, opensAfter);
	const clock = createSliceClock();
	const by: string[] = [];
	for (const range of ranges) {
		const block = (await runCooperativeSteps(blocks.nextSteps(), clock))!.value as Tagged;
		expect(block.range).toBe(range);
		by.push(block.by);
	}
	blocks.release();
	return by;
}

describe('a helper that takes every block', () => {
	const expected = ranges.map(({ firstOrdinal }) => (firstOrdinal % 1024 === 0 ? 'cpu' : 'gpu'));

	it('is waited for, and only what it gives back is traced by others', async () => {
		expect(await whoTraced({ opensAfter: 0 })).toEqual(expected);
		expect(await whoTraced({ opensAfter: 60 })).toEqual(expected);
	});

	it('never holds up a solve when it leaves, or when there is no room for blocks ahead', async () => {
		const by = await whoTraced({ opensAfter: 0, leavesAt: 12 });
		expect(by.slice(-10)).toEqual(Array(10).fill('cpu'));
		expect(await whoTraced({ opensAfter: 0, refuses: true })).toEqual(ranges.map(() => 'cpu'));
	});

	it('has its place before the solve says what it traces with, when workers could start already', () => {
		const gpu: ForwardHelper = { alone: true, room: 5, trace: () => Promise.resolve(null) };
		let there = [gpu];
		const photons = {
			begin: () => ({ helpers: () => there, end() {} }),
			gather: () => ({ helpers: () => [], end() {} }),
		} satisfies PhotonHelp;
		const pool = (help?: PhotonHelp) =>
			createTileHelpers({
				capacity: createOpticalCapacity(),
				spawn: () => ({ postMessage() {}, terminate() {}, onmessage: null, onerror: null }),
				...(help ? { photons: help } : {}),
			});
		const scene = { occurrences: new Map() } as unknown as OpticalScene;
		const setup = {} as ForwardTracerSetup;
		const solve = pool(photons).beginSolve(scene, setup, () => {});
		const tracers: readonly ForwardHelper[] = solve.tracers();
		expect(tracers.map(({ alone, room }) => [alone, room])).toEqual([[true, 0]]);
		solve.trace({} as ForwardBlockTracer, []);
		const ready: readonly ForwardHelper[] = solve.tracers();
		expect(ready.map(({ alone, room }) => [alone, room])).toEqual([[true, 5]]);
		there = [];
		expect(solve.tracers()).toEqual([]);
		// Nobody waits for a GPU that is not there, or that will never be asked.
		expect(pool().beginSolve(scene, setup, () => {}).tracers()).toEqual([]);
		expect(pool(photons).beginSolve(scene, null, () => {}).tracers()).toEqual([]);
	});

	it('leaves the workers without receivers of their own until there are paths for them', async () => {
		const range = ranges[0]! as never;
		async function told(before: string | null, use: (solve: Solve) => unknown) {
			let there: ForwardHelper[] = [{ alone: true, room: 5, trace: () => Promise.resolve(null) }];
			const traces: boolean[] = [];
			const setup = {} as ForwardTracerSetup;
			const helpers = createTileHelpers({
				count: 1,
				capacity: createOpticalCapacity(),
				photons: {
					begin: () => ({ helpers: () => there, end() {} }),
					gather: () => ({ helpers: () => [], end() {} }),
					refused: () => before,
				},
				spawn: () => ({
					postMessage: (message) =>
						void (message.kind === 'solve' && traces.push(message.trace === setup)),
					terminate() {},
					onmessage: null,
					onerror: null,
				}),
			});
			const scene = {
				occurrences: new Map(),
				epoch: () => 1,
				whole: () => ({}),
			} as unknown as OpticalScene;
			const solve = helpers.beginSolve(scene, setup, () => {});
			await later(null, 20);
			solve.trace({} as ForwardBlockTracer, []);
			await use(Object.assign(solve, { leave: () => (there = []) }));
			await later(null, 20);
			helpers.release();
			return traces;
		}
		type Solve = ReturnType<ReturnType<typeof createTileHelpers>['beginSolve']> & {
			leave(): unknown;
		};
		expect(await told(null, (solve) => solve.tracers())).toEqual([false]);
		// It gave one back, it left, or it had left the last solve to them.
		expect(await told(null, (solve) => solve.tracers()[0]!.trace(range))).toEqual([false, true]);
		expect(await told(null, (solve) => (solve.leave(), solve.tracers()))).toEqual([false, true]);
		expect(await told('fog', (solve) => solve.tracers())).toEqual([true]);
	});
});
