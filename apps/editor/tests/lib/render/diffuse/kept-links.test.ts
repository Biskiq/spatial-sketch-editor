import { describe, expect, it } from 'vitest';
import { type Assemble, keepDoubts, keepLinks, type KeptLinks, type LinkRows, partsOf } from '$lib/render/diffuse/kept-links';
import type { LinkSolve, RaySums } from '$lib/render/diffuse/resident-rays';
import { memoryLedger } from '$lib/render/diffuse/memory';

/** What a patch met: patches by name, and for others that something dimmed on the way. */
const saw = (to: readonly number[], dimmed: readonly number[] = []): RaySums => ({
	accepted: 8,
	uncertain: 0,
	lost: 0,
	seats: Uint32Array.from(to),
	hits: Uint32Array.from(to, () => 4),
	through: Uint32Array.from(to, () => 4),
	open: new Uint32Array(8),
	dimmed: dimmed.map((seat, k) => ({ k, seat, left: [1, 1, 1], distance: 1 })),
});
/** Patches by their place, which is also their name. */
const rowsOf = (patches: ReadonlyMap<number, RaySums>, fog?: LinkRows['fog']): LinkRows => {
	const places = [...patches.keys()];
	const patchAt = new Int32Array(64).fill(-1);
	for (const [i, place] of places.entries()) patchAt[place] = i;
	return {
		names: places.map(String),
		covered: new Float64Array(places.length).fill(1),
		shares: new Float64Array(places.length).fill(0.125),
		sums: [...patches.values()].map((sums) => [sums]),
		patchAt,
		fog,
	};
};

/** A device that notes the names it is asked for. Each row has one link, to itself. */
function device() {
	const asked: string[][] = [];
	const solved: LinkSolve[] = [];
	const held: { gone: boolean }[] = [];
	const groups = new Set<object>();
	let refuse = 0;
	const from =
		(rows: LinkRows): Assemble =>
		async (only, group) => {
			asked.push(Array.from(only, (patch) => rows.names[patch]!));
			if (refuse > 0) return refuse--, null;
			const n = only.length;
			const own = { gone: false };
			held.push(own);
			groups.add(group);
			return {
				...{ count: n, steps: 32, off: 0, components: [], parts: Uint32Array.from({ length: 4 * n }, (_, k) => k >> 2) },
				proof: { walks: 6, bytes: 8, milliseconds: 0 },
				host: { rows: 0, links: 0, bytes: 0, milliseconds: 0 },
				rows: Float32Array.from({ length: 12 * n }, (_, k) => {
					const r = Math.floor(k / 12);
					if (k % 12 !== 3) return Number(rows.names[only[r]!]!);
					const patch = only[r]!;
					// This mock device links every open patch to itself alone and emits 0 links to closed patches.
					return rows.sums[patch]!.every((s) => s.seats.length === 0 && s.dimmed.length === 0) ? 0 : 1;
				}),
				held: {
					there: () => !own.gone,
					join: (group) => void groups.add(group),
					rows: async () => ({
						ends: Uint32Array.from({ length: 2 * n }, (_, k) => k >> 1),
						gives: Float32Array.from({ length: 4 * n }, (_, k) => Number(rows.names[only[k >> 2]!])),
						off: new Float32Array(4 * n),
					}),
					solve: async (what) => {
						solved.push(what);
						return { x: what.b.map((v) => 2 * v), residual: 0, bound: 1e-6, q: 0.5, steps: 16, solved: n, settled: true };
					},
				},
			};
		};
	return { asked, solved, held, from, refuseNext: (times = 1) => void (refuse = times) };
}
const light = (n: number, lit: Readonly<Record<number, number>>) => {
	const b = new Float64Array(3 * n);
	for (const [i, v] of Object.entries(lit)) b.fill(v, 3 * Number(i), 3 * Number(i) + 3);
	return b;
};
const solve = (kept: KeptLinks, b: Float64Array) =>
	kept.links.held.solve({ passes: new Float64Array(b.length).fill(0.5), b, x0: null, grey: true, tolerance: 1e-3, checkpoint: async () => {} });

/** Two parts of three patches; a ray through glass is all that ties 12 to its own. */
const [s0, s1, s2, s10, s11, s12] = [saw([1]), saw([2]), saw([0]), saw([11]), saw([10]), saw([], [11])];
const world = () => new Map([[0, s0], [1, s1], [2, s2], [10, s10], [11, s11], [12, s12]]);

describe('links that an edit leaves alone', () => {
	it('tells parts by every way that rays go', () => {
		expect([...partsOf(rowsOf(world())).part]).toEqual([0, 0, 0, 3, 3, 3]);
		expect([...partsOf(rowsOf(world().set(2, saw([12])))).sizes]).toEqual([6, 0, 0, 0, 0, 0]);
	});

	it('asks for the part that changed alone, whatever the order of the others', async () => {
		const gpu = device();
		const first = rowsOf(world());
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const moved = rowsOf(new Map([[20, saw([10])], ...world().set(10, saw([12]))]));
		const kept = (await keepLinks(moved, [before], gpu.from(moved)))!;
		expect(gpu.asked).toEqual([['0', '1', '2', '10', '11', '12'], ['20', '10', '11', '12']]);
		expect(kept.links.keptRows).toBe(3);
		const { ends, gives } = (await kept.links.held.rows())!;
		expect([...ends]).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]);
		// What each row gives is that of its own patch.
		expect([...gives].filter((_, k) => k % 4 === 0)).toEqual([20, 0, 1, 2, 10, 11, 12]);
		expect([...kept.links.parts].filter((_, k) => k % 4 === 0)).toEqual([0, 1, 2, 3, 4, 5, 6]);
	});

	it.each([
		['a neighbour that is gone', (at: Map<number, RaySums>) => void at.delete(2), ['0', '1']],
		['a neighbour that is new and that nobody sees', (at: Map<number, RaySums>) => void at.set(20, saw([1])), ['0', '1', '2', '20']],
		['a new way to the other part', (at: Map<number, RaySums>) => void at.set(0, saw([1, 11])), ['0', '1', '2', '10', '11', '12']],
	])('takes a part anew for %s', async (_, edit, anew) => {
		const gpu = device();
		const first = rowsOf(world());
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const at = world();
		edit(at);
		const now = rowsOf(at);
		await keepLinks(now, [before], gpu.from(now));
		expect([...gpu.asked[1]!].sort()).toEqual([...anew].sort());
	});

	it('keeps nothing in other air, in another order within a part, or for other areas', async () => {
		const gpu = device();
		const first = rowsOf(world());
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const air = rowsOf(world(), [{ density: 1 }] as unknown as LinkRows['fog']);
		expect((await keepLinks(air, [before], gpu.from(air)))!.links.keptRows).toBe(0);
		const turned = rowsOf(new Map([...world()].reverse()));
		expect((await keepLinks(turned, [before], gpu.from(turned)))!.links.keptRows).toBe(0);
		const wider = { ...first, covered: first.covered.map((v, i) => (i === 4 ? v + 1e-15 * 4 : v)) };
		expect((await keepLinks(wider, [before], gpu.from(wider)))!.links.keptRows).toBe(3);
	});

	it('has the arrays of the host charged once, with those of the exchange before', async () => {
		const gpu = device();
		const first = rowsOf(world());
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const now = rowsOf(world().set(10, saw([12])));
		const kept = (await keepLinks(now, [before], gpu.from(now)))!;
		const none = { points: new Map(), set: null };
		const exchange = (links: KeptLinks[]) =>
			memoryLedger(
				{
					set: { patches: [] },
					rows: [],
					exchange: { rows: [], links, doubts: [] },
					shadows: new Map(),
					receivers: [],
					operator: { bytes: 0 },
					x: new Float64Array(0),
					matte: new Float64Array(0),
					display: new Map([['coarse', { state: none, set: { patches: [] } }]]),
				} as unknown as Parameters<typeof memoryLedger>[0],
				0,
				null,
				null,
			).exchange;
		const one = exchange([before]);
		expect(one).toBeGreaterThan(0);
		expect(exchange([before, before])).toBe(one);
		expect(exchange([kept, before])).toBeGreaterThan(one);
		await solve(before, light(6, { 0: 1 }));
		expect(exchange([before])).toBeGreaterThan(one);
	});

	it('solves only where the light or the links are others', async () => {
		const gpu = device();
		const first = rowsOf(world());
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const b = light(6, { 0: 1, 3: 2 });
		await solve(before, b);
		expect((await solve(before, b))!.solved).toBe(0);
		expect(gpu.solved).toHaveLength(1);
		const now = rowsOf(world().set(10, saw([12])));
		const kept = (await keepLinks(now, [before], gpu.from(now)))!;
		const found = (await solve(kept, b))!;
		expect([found.solved, gpu.solved.length]).toEqual([3, 2]);
		expect([...found.x]).toEqual([...b.map((v) => 2 * v)]);
		// The patches of the old block that are gone from it send no light into it.
		const other = light(6, { 0: 5, 3: 2 });
		expect([...(await solve(kept, other))!.x]).toEqual([...other.map((v) => 2 * v)]);
		expect([...gpu.solved[2]!.b]).toEqual([...light(6, { 0: 5 })]);
		expect([...gpu.solved[2]!.passes].slice(9)).toEqual(new Array(9).fill(0));
		// Where no light comes nothing is asked, and there is none.
		expect(await solve(kept, light(6, {}))).toMatchObject({ solved: 0, bound: 0, settled: true });
	});

	it('takes all anew where the links went or the part has no room beside them', async () => {
		const gpu = device();
		const first = rowsOf(world());
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const now = rowsOf(world().set(10, saw([12])));
		gpu.refuseNext();
		expect((await keepLinks(now, [before], gpu.from(now)))!.links.keptRows).toBe(0);
		expect(gpu.asked.slice(1).map(({ length }) => length)).toEqual([3, 6]);
		gpu.refuseNext(2);
		expect(await keepLinks(now, [before], gpu.from(now))).toBeNull();
		gpu.held[0]!.gone = true;
		expect((await keepLinks(now, [before], gpu.from(now)))!.links.keptRows).toBe(0);
	});

	it('stays in few blocks, with no more patches that are gone than there are', async () => {
		const gpu = device();
		const own = Array.from({ length: 20 }, (_, i) => saw([i]));
		const at = new Map(own.map((one, i) => [i, one]));
		const start = rowsOf(at);
		let kept = (await keepLinks(start, [], gpu.from(start)))!;
		for (let k = 0; k < 40; k++) {
			at.set(k % 20, saw([k % 20]));
			const now = rowsOf(at);
			kept = (await keepLinks(now, [kept], gpu.from(now)))!;
			expect(kept.blocks.length).toBeLessThanOrEqual(8);
			expect(kept.blocks.reduce((sum, { size }) => sum + size, 0)).toBeLessThanOrEqual(40);
			expect(gpu.asked.at(-1)).toContain(String(k % 20));
		}
	});

	it('has a patch that sees none beside each part that sees it, and joins no parts by it', async () => {
		const gpu = device();
		// Both parts see the ground at 20, which sees none; 21 sees it alone.
		const [ground, over] = [saw([]), saw([20])];
		const both = (at = world()) => new Map([...at.set(0, saw0).set(10, saw10), [20, ground], [21, over]]);
		const [saw0, saw10] = [saw([1, 20]), saw([11, 20])];
		const first = rowsOf(both());
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const moved = rowsOf(both(world().set(11, saw([10, 12]))));
		const kept = (await keepLinks(moved, [before], gpu.from(moved)))!;
		expect(gpu.asked[1]).toEqual(['10', '11', '12', '20']);
		expect(kept.links.keptRows).toBe(5);
		// This device links every patch to itself alone, and what sees none has only the links of others.
		const { ends, gives } = (await kept.links.held.rows())!;
		expect([...ends].filter((_, k) => k % 2 === 0)).toEqual([0, 1, 2, 3, 4, 5, 7]);
		expect([...gives].filter((_, k) => k % 4 === 0)).toEqual([0, 1, 2, 10, 11, 12, 21]);
		// Actual emitted count matches `ends.length / 2` (this mock emits self-links only for open rows).
		expect(kept.links.count).toBe(ends.length / 2);
		// Light on it is its own.
		const found = (await solve(kept, light(8, { 6: 3 })))!;
		expect([...found.x].slice(18, 21)).toEqual([6, 6, 6]);
		// Once it sees one of them, it hands light on: then all that see it are one part.
		const open = rowsOf(new Map([...both(world().set(11, saw([10, 12]))), [20, saw([1])]]));
		await keepLinks(open, [kept], gpu.from(open));
		expect([...gpu.asked[2]!].sort()).toEqual(['0', '1', '10', '11', '12', '2', '20', '21']);
	});

	it('joins no parts by a way that no light is left on', async () => {
		const gpu = device();
		const dark = { ...saw([1, 11], [12]), hits: Uint32Array.of(4, 0), through: Uint32Array.of(4, 0) };
		const crossed = { ...dark, dimmed: dark.dimmed.map((one) => ({ ...one, left: [0, 0, 0] as const })) };
		const first = rowsOf(world().set(0, crossed));
		const before = (await keepLinks(first, [], gpu.from(first)))!;
		const moved = rowsOf(world().set(0, crossed).set(11, saw([10, 12])));
		expect((await keepLinks(moved, [before], gpu.from(moved)))!.links.keptRows).toBe(3);
		expect(gpu.asked[1]).toEqual(['10', '11', '12']);
		// How far patches are from agreeing counts such a pair too.
		expect([...partsOf(first).sizes]).toEqual([6, 0, 0, 0, 0, 0]);
	});

	it('asks how far patches are from agreeing only for the parts that changed', async () => {
		const asked: number[][] = [];
		const ask = async (only: Uint32Array) => {
			asked.push([...only]);
			// The sum over its pairs, and how many they are; the last row has none.
			return Float32Array.from([...only].flatMap((i, row) => (row === only.length - 1 ? [0, 0] : [6 * (i + 1), 2])));
		};
		const first = rowsOf(world());
		const before = (await keepDoubts(first, undefined, ask))!;
		expect([...before.doubts]).toEqual([3, 6, 9, 12, 15, 0]);
		expect((await keepDoubts(first, before, ask))!.asked).toBe(0);
		expect(asked).toHaveLength(1);
		// A patch that comes before all others moves those that stay as they were.
		const now = rowsOf(new Map([[20, saw([10])], ...world()]));
		const kept = (await keepDoubts(now, before, ask))!;
		expect(asked[1]).toEqual([0, 4, 5, 6]);
		expect([...kept.doubts]).toEqual([3, 3, 6, 9, 15, 18, 0]);
		expect(await keepDoubts(now, undefined, async () => null)).toBeNull();
	});
});
