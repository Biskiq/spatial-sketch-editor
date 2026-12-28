import { describe, expect, it } from 'vitest';
import { type Assemble, keepDoubts, keepLinks, type KeptLinks, type LinkRows, partsOf } from '$lib/render/diffuse/kept-links';
import type { LinkSolve, RaySums } from '$lib/render/diffuse/resident-rays';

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
				rows: Float32Array.from({ length: 12 * n }, (_, k) => (k % 12 === 3 ? 1 : Number(rows.names[only[Math.floor(k / 12)]!]))),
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
