import { describe, expect, it, vi } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import type { TileBlock, TileTracer } from '$lib/render/transport/tile-block';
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
			scene: { epoch: () => epoch, whole: () => ({ epoch }), occurrences: new Map() },
			closure: null,
			caustic: null,
			solved: null,
		} as unknown as Parameters<ReturnType<typeof createTileHelpers>['beginView']>[0];
	};
	const view = {} as Parameters<ReturnType<typeof createTileHelpers>['beginView']>[1];
	function workers() {
		const made: (TileWorkerLike & { terminate: ReturnType<typeof vi.fn>; ids: number[] })[] = [];
		const kinds: string[][] = [];
		const spawn = () => {
			const sent: string[] = [];
			kinds.push(sent);
			const worker = {
				onmessage: null as TileWorkerLike['onmessage'],
				onerror: null,
				terminate: vi.fn(),
				ids: [] as number[],
				postMessage(message: Parameters<TileWorkerLike['postMessage']>[0]) {
					if ('id' in message) this.ids.push(message.id);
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
		// Called off in the middle of its plan, the one that planned goes, and another comes for it.
		design.end();
		expect(made[0]!.terminate).toHaveBeenCalledTimes(1);
		// The solve itself takes two, and gives them back when it ends.
		const solve = helpers.beginSolve(scene, null, () => {});
		expect(helpers.beginView(world(), view).viewers()).toHaveLength(0);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(helpers.beginView(world(), view).viewers()).toHaveLength(0);
		solve.end();
		const next = helpers.beginView(world(), view);
		await vi.waitFor(() => expect(next.viewers()).toHaveLength(2));
		expect(made).toHaveLength(3);
		helpers.release();
		expect(await design.result).toBeNull();
	});

	it('are free again once a plan is made, whether or not its solve may start yet', async () => {
		const { made, spawn } = workers();
		const helpers = createTileHelpers({ spawn, count: 1 });
		const { scene } = world();
		const design = helpers.beginDesign(scene, {} as Parameters<typeof helpers.beginDesign>[1]);
		await vi.waitFor(() => expect(made[0]?.postMessage).toBeDefined());
		await new Promise((resolve) => setTimeout(resolve, 30));
		const [id] = made[0]!.ids.slice(-1);
		const plan = { ok: true };
		made[0]!.onmessage?.({ data: { kind: 'block', id: id!, block: plan } as never });
		expect(await design.result).toBe(plan);
		const picture = helpers.beginView(world(), view);
		await vi.waitFor(() => expect(picture.viewers()).toHaveLength(1));
		helpers.release();
	});

	it('that still plan for a solve called off are never given to the next one', async () => {
		const capacity = createOpticalCapacity({ cpu: 2 ** 30, gpu: 2 ** 28 });
		const { made, spawn } = workers();
		const photons = {} as NonNullable<Parameters<typeof createTileHelpers>[0]['photons']>;
		const helpers = createTileHelpers({ spawn, capacity, count: 1, photons });
		const { scene } = world();
		const input = {} as Parameters<typeof helpers.beginDesign>[1];
		const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
		const first = helpers.beginDesign(scene, input);
		await settle();
		expect(made).toHaveLength(1);
		const held = capacity.stats().used;
		expect(held.gpu).toBeGreaterThan(0);
		// Called off while its worker is deep in the plan: that worker stops before its memory is free.
		made[0]!.terminate.mockImplementation(() => {
			expect(capacity.stats().used.gpu).toBe(held.gpu);
		});
		first.end();
		expect(made[0]!.terminate).toHaveBeenCalledTimes(1);
		expect(capacity.stats().used).toEqual({ gpu: 0, cpu: 0 });
		const second = helpers.beginDesign(scene, input);
		await settle();
		expect(made).toHaveLength(2);
		// The late answer of the first, and its second end, reach nobody.
		made[0]!.onmessage?.({ data: { kind: 'block', id: made[0]!.ids.at(-1)!, block: { ok: false } } as never });
		first.end();
		expect(await first.result).toBeNull();
		expect(made[1]!.terminate).not.toHaveBeenCalled();
		expect(capacity.stats().used).toEqual(held);
		const plan = { ok: true };
		made[1]!.onmessage?.({ data: { kind: 'block', id: made[1]!.ids.at(-1)!, block: plan } as never });
		expect(await second.result).toBe(plan);
		await settle();
		expect(capacity.stats().used).toEqual({ gpu: 0, cpu: 0 });
		helpers.release();
	});

	it('keep the GPU memory of a plan called off until the GPU is done with it', async () => {
		const capacity = createOpticalCapacity({ cpu: 2 ** 30, gpu: 2 ** 28 });
		const { made, spawn } = workers();
		const photons = {} as NonNullable<Parameters<typeof createTileHelpers>[0]['photons']>;
		const helpers = createTileHelpers({ spawn, capacity, count: 1, photons });
		const input = {} as Parameters<typeof helpers.beginDesign>[1];
		const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
		const design = helpers.beginDesign(world().scene, input);
		await settle();
		const { gpu } = capacity.stats().used;
		let retire!: () => void;
		made[0]!.terminate.mockReturnValue(new Promise<void>((resolve) => (retire = resolve)));
		design.end();
		await settle();
		expect(capacity.stats().used).toEqual({ gpu, cpu: 0 });
		retire();
		await settle();
		expect(capacity.stats().used).toEqual({ gpu: 0, cpu: 0 });
		helpers.release();
	});

	it('build the receivers of a plan while its light is on the way', async () => {
		const capacity = createOpticalCapacity({ cpu: 2 ** 30, gpu: 2 ** 28 });
		const { made, kinds, spawn } = workers();
		const helpers = createTileHelpers({ spawn, capacity, count: 2 });
		const budget = {} as Parameters<typeof helpers.expectDesign>[1];
		const input = {} as Parameters<typeof helpers.beginDesign>[1];
		const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
		const { scene } = world();
		helpers.expectDesign(scene, budget);
		await settle();
		const held = capacity.stats().used;
		const design = helpers.beginDesign(scene, input);
		await settle();
		expect(kinds).toEqual([['scene', 'receivers', 'design']]);
		expect(capacity.stats().used).toEqual(held);
		const plan = { ok: true };
		made[0]!.onmessage?.({ data: { kind: 'block', id: made[0]!.ids.at(-1)!, block: plan } as never });
		expect(await design.result).toBe(plan);
		// Those of another World are of no use, and go with the one that built them.
		helpers.expectDesign(scene, budget);
		await settle();
		const next = helpers.beginDesign(world().scene, input);
		await settle();
		expect(made[0]!.terminate).toHaveBeenCalledTimes(1);
		expect(kinds.at(-1)).toEqual(['scene', 'design']);
		next.end();
		helpers.expectDesign(scene, budget);
		await settle();
		helpers.release();
		expect(made.every(({ terminate }) => terminate.mock.calls.length === 1)).toBe(true);
		expect(capacity.stats().used).toEqual({ gpu: 0, cpu: 0 });
	});

	it('that wait for a plan nobody asks for are let go', async () => {
		vi.useFakeTimers();
		try {
			const capacity = createOpticalCapacity({ cpu: 2 ** 30, gpu: 2 ** 28 });
			const { spawn } = workers();
			const helpers = createTileHelpers({ spawn, capacity, count: 1 });
			helpers.expectDesign(world().scene, {} as Parameters<typeof helpers.expectDesign>[1]);
			expect(capacity.stats().used.cpu).toBeGreaterThan(0);
			await vi.advanceTimersByTimeAsync(20_000);
			expect(helpers.count()).toBe(0);
			expect(capacity.stats().used.cpu).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('are fewer in a World so large that two would not fit beside it', async () => {
		const { made, spawn } = workers();
		const helpers = createTileHelpers({ spawn, count: 2 });
		const small = helpers.beginView(world() as never, view);
		await vi.waitFor(() => expect(small.viewers()).toHaveLength(2));
		small.end();
		const occurrences = new Map(Array.from({ length: 272 }, (_, i) => [`${i}`, {}]));
		const large = { ...world(), scene: { ...world().scene, occurrences } };
		const grown = helpers.beginView(large as never, view);
		await vi.waitFor(() => expect(grown.viewers()).toHaveLength(1));
		expect(made.map(({ terminate }) => terminate.mock.calls.length)).toEqual([0, 1]);
		grown.end();
		helpers.release();
	});

	it('plan only within memory that was set aside for them', async () => {
		const { made, spawn } = workers();
		const mib = 2 ** 20;
		const capacity = createOpticalCapacity({ cpu: 100 * mib, gpu: 100 * mib });
		const helpers = createTileHelpers({ spawn, capacity, count: 1 });
		const design = helpers.beginDesign(world().scene, {} as Parameters<typeof helpers.beginDesign>[1]);
		expect(await design.result).toBeNull();
		expect(made).toHaveLength(0);
		expect(capacity.stats().used.cpu).toBe(0);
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
});
