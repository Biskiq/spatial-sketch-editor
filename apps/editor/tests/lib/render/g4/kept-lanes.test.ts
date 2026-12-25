/** WS10 · light that is kept for a surface is the light a fresh solve gives it. */
import { describe, expect, it } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createKeptLanes, createNumberDigest } from '$lib/render/g4/kept-lanes';
import { reconstructLanesSteps } from '$lib/render/g4/shared-lanes';
import {
	createWs6NeumannOperator,
	type Ws6LaneReconstructionResult,
	type Ws6NeumannOperator,
} from '$lib/render/g4/ws6-reconstruction';

const N = 6;
type Room = { readonly name: string; readonly area?: number; readonly wall?: number };

/** Square floors that share no light, with cells named by room. */
function rooms(list: readonly Room[]): Ws6NeumannOperator {
	const cells = [];
	const subfaces = [];
	for (const { name, area = 0.01, wall } of list)
		for (let i = 0; i < N; i++)
			for (let j = 0; j < N; j++) {
				const id = (a: number, b: number) => `${name}-${a}${b}`;
				cells.push({ cellId: id(i, j), areaM2: area, nominalSideM: 0.1 });
				const face = { sharedEdgeLengthM: 0.1, centerToFaceA: 0.05, centerToFaceB: 0.05 };
				if (i + 1 < N && i !== wall) subfaces.push({ cellA: id(i, j), cellB: id(i + 1, j), ...face });
				if (j + 1 < N) subfaces.push({ cellA: id(i, j), cellB: id(i, j + 1), ...face });
			}
	const made = createWs6NeumannOperator({ cells, subfaces, minimumCumulativeRoots: 4096 });
	if (!made.ok) throw new Error(made.message);
	return made.operator;
}

type Light = (cellId: string, lane: number) => number;
const spots: Light = (id, lane) => {
	const [name, at] = [id.charCodeAt(0), Number(id.slice(2))];
	return name === 100 ? 0 : (at * 7 + lane * 13 + name) % 11 === 0 ? 1 + (at % 5) + lane / 3 : 0;
};

const LANES = 5;
/** Lane 4 is dark, and lane 3 ends in single precision. */
function solve(
	operator: Ws6NeumannOperator,
	light: Light,
	kept?: ReturnType<typeof createKeptLanes>,
	roots = 8,
) {
	const results: Ws6LaneReconstructionResult[] = [];
	const solvedCells: number[] = [];
	const steps = reconstructLanesSteps({
		count: LANES,
		operatorOf: () => operator,
		laneOf: (k) => ({
			laneId: `lane-${k}`,
			extensiveSums: Float64Array.from(operator.cellIds, (id) => (k === 4 ? 0 : light(id, k))),
			committedRoots: roots,
			nonnegative: true,
		}),
		helpers: () => [
			{
				room: 1,
				async solve(shape) {
					solvedCells.push(shape.areas.length);
					return null;
				},
			},
		],
		keep: kept && {
			kept,
			group: 'test',
			slotOf: (k) => `lane-${k}`,
			single: (k) => k === 3,
		},
		finish: (k, result) => void (results[k] = result),
	});
	while (!steps.next().done);
	return {
		solvedCells,
		light: results.map(({ ok, values }, k) => ({
			ok,
			values: [...(k === 3 ? Float32Array.from(values) : Float64Array.from(values))],
		})),
	};
}

const HOUSE: Room[] = [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }];
const CELLS = N * N;

describe('lanes kept for the next solve', () => {
	const cases: readonly [string, Room[], Light, number, number][] = [
		['nothing changed', HOUSE, spots, 8, 0],
		['light moved in one room', HOUSE, (id, k) => spots(id, id[0] === 'b' ? k + 1 : k), 8, CELLS],
		['a dark room is lit', HOUSE, (id, k) => (id === 'd-11' ? 2 : spots(id, k)), 8, CELLS],
		['a room goes dark', HOUSE, (id, k) => (id[0] === 'a' ? 0 : spots(id, k)), 8, 0],
		['cells of one room changed', [{ name: 'a', area: 0.02 }, ...HOUSE.slice(1)], spots, 8, CELLS],
		// Its light and cells are the same: only the edges tell.
		['a wall divides a room', [HOUSE[0]!, { name: 'b', wall: 2 }, ...HOUSE.slice(2)], spots, 8, CELLS],
		['a room is gone', HOUSE.slice(1), spots, 8, 0],
		['a room is new', [...HOUSE, { name: 'e' }], spots, 8, CELLS],
		['other numbers of paths', HOUSE, spots, 16, 3 * CELLS],
	];
	it.each(cases)('%s', (_, house, light, roots, cells) => {
		const kept = createKeptLanes();
		solve(rooms(HOUSE), spots, kept);
		const operator = rooms(house);
		const after = solve(operator, light, kept, roots);
		expect(after.light).toEqual(solve(rooms(house), light, undefined, roots).light);
		expect(Math.max(0, ...after.solvedCells)).toBe(cells);
		// What was put together is kept as a whole again.
		expect(solve(operator, light, kept, roots).solvedCells).toEqual([]);
	});

	it('undo finds the light from before the edit', () => {
		const kept = createKeptLanes();
		const before = solve(rooms(HOUSE), spots, kept);
		const moved: Light = (id, k) => spots(id, id[0] === 'b' ? k + 1 : k);
		expect(solve(rooms(HOUSE), moved, kept).solvedCells).not.toEqual([]);
		const undone = solve(rooms(HOUSE), spots, kept);
		expect(undone.solvedCells).toEqual([]);
		expect(undone.light).toEqual(before.light);
	});

	it('is forgotten when memory runs out, and gives the same light then', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 100_000 });
		const kept = createKeptLanes(capacity);
		const fresh = solve(rooms(HOUSE), spots);
		solve(rooms(HOUSE), spots, kept);
		expect(capacity.held().cpu).toBeGreaterThan(4 * CELLS * 8);
		expect(capacity.trim(0)).toHaveLength(1);
		expect(capacity.held().cpu).toBe(0);
		const again = solve(rooms(HOUSE), spots, kept);
		expect(again.light).toEqual(fresh.light);
		expect(Math.max(...again.solvedCells)).toBe(3 * CELLS);
		kept.release();
		expect(capacity.held().cpu).toBe(0);
	});

	it('tells numbers apart by their bits', () => {
		const digest = createNumberDigest();
		const of = (...values: number[]) => {
			const out = new Uint32Array(4);
			digest.start();
			for (const value of values) digest.add(value);
			digest.end(out, 0);
			return out.join();
		};
		const lists = [[], [0], [-0], [0, 0], [1], [1 + 2 ** -52], [1, 2], [2, 1], [1, 2, 0], [NaN]];
		expect(new Set(lists.map((list) => of(...list))).size).toBe(lists.length);
		const seen = new Set<string>();
		for (let k = 0; k < 20_000; k++) seen.add(of(k / 3, 5, k & 1));
		expect(seen.size).toBe(20_000);
	});
});
