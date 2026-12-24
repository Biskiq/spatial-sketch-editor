import { describe, expect, it, vi } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import type { TileBlock, TileTracer } from '$lib/render/transport/tile-block';
import { helperPlaces } from '$lib/render/optics/site-locks';
import { createTileHelpers, type TileWorkerLike } from '$lib/render/transport/tile-helpers';
import { tileBlocks, tracePass, type TileHelper } from '$lib/render/transport/tile-schedule';

const PIXELS = Array.from({ length: 5000 }, (_, i) => i * 3);
const block = (pixels: Int32Array) => ({ pixels }) as TileBlock;
const tracer: TileTracer = {
	*trace(pixels) {
		for (let i = 0; i < pixels.length; i++) yield;
		return block(pixels);
	},
};

function helper(answer: (pixels: Int32Array) => Promise<TileBlock | null>) {
	let out = 0;
	const it: TileHelper & { asked: number } = {
		asked: 0,
		get room() {
			return 2 - out;
		},
		async trace(pixels) {
			out++;
			it.asked++;
			const got = await answer(pixels);
			out--;
			return got;
		},
	};
	return it;
}

async function run(helpers: TileHelper[], stopped = () => false) {
	const seen: number[] = [];
	const done = await tracePass({
		pixels: PIXELS,
		from: 0,
		to: 4,
		tracer,
		helpers: () => helpers,
		stopped,
		add: ({ pixels }) => seen.push(...pixels),
	});
	return { done, seen: seen.sort((a, b) => a - b) };
}

describe('blocks of a tile', () => {
	it('hold every pixel once', () => {
		expect(tileBlocks(PIXELS, 4).flatMap((pixels) => [...pixels])).toEqual(PIXELS);
	});

	it('are each added once, whoever traces them', async () => {
		const quick = helper(async (pixels) => block(pixels));
		expect(await run([])).toEqual({ done: true, seen: PIXELS });
		expect(await run([quick])).toEqual({ done: true, seen: PIXELS });
		expect(quick.asked).toBeGreaterThan(0);
	});

	it('are finished here when a helper never answers or gives them back', async () => {
		const silent = helper(() => new Promise(() => {}));
		expect(await run([silent])).toEqual({ done: true, seen: PIXELS });
		expect(silent.asked).toBe(2);
		let left = 3;
		const gone = helper(async () => null);
		const leaving: TileHelper = {
			get room() {
				return left > 0 ? gone.room : 0;
			},
			trace: (...input) => {
				left--;
				return gone.trace(...input);
			},
		};
		expect(await run([leaving])).toEqual({ done: true, seen: PIXELS });
	});

	it('are dropped once the tile is stopped', async () => {
		let answer: (value: TileBlock) => void = () => {};
		const late = helper(() => new Promise((resolve) => (answer = resolve)));
		const { done, seen } = await run([late], () => true);
		expect(done).toBe(false);
		const before = seen.length;
		answer(block(new Int32Array([1])));
		await Promise.resolve();
		expect(seen.length).toBe(before);
	});
});

describe('helper workers', () => {
	const world = () => {
		const epoch = {};
		return {
			scene: { epoch: () => epoch, whole: () => ({ epoch }) },
			closure: null,
			caustic: null,
			solved: null,
		} as unknown as Parameters<ReturnType<typeof createTileHelpers>['beginView']>[0];
	};
	const view = {} as Parameters<ReturnType<typeof createTileHelpers>['beginView']>[1];
	function workers() {
		const made: (TileWorkerLike & { terminate: ReturnType<typeof vi.fn> })[] = [];
		const kinds: string[][] = [];
		const spawn = () => {
			const sent: string[] = [];
			kinds.push(sent);
			const worker = {
				onmessage: null as TileWorkerLike['onmessage'],
				onerror: null,
				terminate: vi.fn(),
				postMessage(message: Parameters<TileWorkerLike['postMessage']>[0]) {
					sent.push(message.kind);
					if (message.kind === 'view') this.onmessage?.({ data: { kind: 'ready', id: message.id, skill: 'view' } });
				},
			};
			made.push(worker);
			return worker;
		};
		return { made, kinds, spawn };
	}

	it('are charged, and give way when the room is needed', async () => {
		const capacity = createOpticalCapacity();
		const { made, spawn } = workers();
		const helpers = createTileHelpers({ spawn, capacity, count: 2 });
		const share = helpers.beginView(world(), view);
		await vi.waitFor(() => expect(share.viewers()).toHaveLength(2));
		const [first] = share.viewers();
		const waiting = first!.own(0, 4);
		expect(capacity.stats().used.cpu).toBeGreaterThan(0);
		// Room for one of them is needed, then for everything.
		const { used, limits } = capacity.stats();
		const one = capacity.reserve('light', { gpu: 0, cpu: limits.cpu - used.cpu + 1 });
		expect(one).not.toBeNull();
		expect(helpers.count()).toBe(1);
		one!.release();
		capacity.reserve('light', { gpu: 0, cpu: limits.cpu })!.release();
		expect(await waiting).toBeNull();
		expect(first!.room).toBe(0);
		expect(made.every((worker) => worker.terminate.mock.calls.length === 1)).toBe(true);
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('stay with a solve while a view is traced beside it', async () => {
		const { made, kinds, spawn } = workers();
		const helpers = createTileHelpers({ spawn, count: 2 });
		const { scene } = world();
		const design = helpers.beginDesign(scene, {} as Parameters<typeof helpers.beginDesign>[1]);
		const picture = helpers.beginView(world(), view);
		await vi.waitFor(() => expect(picture.viewers()).toHaveLength(1));
		expect(made).toHaveLength(2);
		// First light, solved meanwhile, does not take the one that plans.
		const light = helpers.beginSolve(scene, null, () => {});
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(kinds.map((sent) => sent.filter((kind) => /design|solve/.test(kind)))).toEqual([
			['design'],
			['solve'],
		]);
		light.end();
		// The solve itself takes both, and gives them back when it ends.
		design.end();
		const solve = helpers.beginSolve(scene, null, () => {});
		expect(helpers.beginView(world(), view).viewers()).toHaveLength(0);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(helpers.beginView(world(), view).viewers()).toHaveLength(0);
		solve.end();
		const next = helpers.beginView(world(), view);
		await vi.waitFor(() => expect(next.viewers()).toHaveLength(2));
		expect(made).toHaveLength(2);
		helpers.release();
		expect(await design.result).toBeNull();
	});

	it('are not started without room, nor again after one failed to start', async () => {
		const { made, spawn } = workers();
		const full = createTileHelpers({
			spawn,
			capacity: createOpticalCapacity({ cpu: 1, gpu: 1 }),
		});
		full.beginView(world(), view);
		const fail = vi.fn(() => {
			throw new Error('no workers here');
		});
		const broken = createTileHelpers({ spawn: fail });
		broken.beginView(world(), view);
		await vi.waitFor(() => expect(fail).toHaveBeenCalledTimes(1));
		broken.beginView(world(), view);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(fail).toHaveBeenCalledTimes(1);
		expect(made).toHaveLength(0);
	});

	/** Locks as a browser keeps them for all tabs and workers of a site. */
	function siteLocks() {
		const held = new Set<string>();
		return {
			held,
			async request(name: string, _: object, run: (lock: object | null) => Promise<void> | undefined) {
				if (held.has(name)) return run(null);
				held.add(name);
				await Promise.resolve(run({ name })).finally(() => held.delete(name));
			},
		};
	}

	it('are two in the whole app, however many worlds are solved', async () => {
		const locks = siteLocks();
		const { made, spawn } = workers();
		// Each world has a worker of its own, which knows nothing of the other.
		const [stage, preview] = [0, 1].map(() =>
			createTileHelpers({ spawn, place: helperPlaces(locks, 2) }),
		);
		stage!.beginView(world(), view);
		preview!.beginView(world(), view);
		await vi.waitFor(() => expect(made).toHaveLength(2));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(stage!.count() + preview!.count()).toBe(2);
		// Places are given back, and the other world may have them for its next task.
		stage!.release();
		preview!.release();
		await vi.waitFor(() => expect(locks.held.size).toBe(0));
		const later = preview!.beginView(world(), view);
		await vi.waitFor(() => expect(later.viewers()).toHaveLength(2));
		preview!.release();
	});

	it('give their place back when the worker cannot start or the task has ended', async () => {
		const locks = siteLocks();
		const broken = createTileHelpers({
			spawn: () => {
				throw new Error('no workers here');
			},
			place: helperPlaces(locks, 2),
		});
		broken.beginView(world(), view);
		const { made, spawn } = workers();
		const brief = createTileHelpers({
			spawn,
			place: async () => {
				task.end();
				return helperPlaces(locks, 2)();
			},
		});
		const task = brief.beginView(world(), view);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(made).toHaveLength(0);
		expect(locks.held.size).toBe(0);
	});
});
