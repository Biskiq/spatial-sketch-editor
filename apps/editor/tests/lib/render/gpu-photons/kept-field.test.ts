import { describe, expect, it } from 'vitest';
import { NO_PLACE } from '$lib/render/g4/resident-pages';
import {
	ANEW,
	cellsThen,
	DARK,
	onlyParts,
	type PartLight,
	planField,
	SAME,
	sameParts,
	SECOND,
	statesOf,
} from '$lib/render/gpu-photons/kept-field';
import { packWs6LaneShapeForGpu } from '$lib/render/gpu-photons/resident-reconstruct-gpu';

type Shape = Parameters<typeof packWs6LaneShapeForGpu>[0];
/** Cells in chains, each cell exchanging with the next one of its chain by `weight`. */
function chains(parts: readonly (readonly number[])[], weight = 0.25, area = 1): Shape {
	const n = parts.flat().length;
	return {
		areas: new Float64Array(n).fill(area),
		components: parts.map((cells) => ({
			globalIndices: cells,
			pcg: {
				invalid: false,
				a: cells.slice(1).map((_, i) => i),
				b: cells.slice(1).map((_, i) => i + 1),
				quarter: cells.slice(1).map(() => weight),
			},
		})),
	} as unknown as Shape;
}
const light = (digests: readonly number[], key = 'one'): PartLight => ({
	key,
	digests: Uint32Array.from(digests.flatMap((value) => [value, 0, 0, value, value === 0 ? 0 : 1])),
	extra: null,
});

describe('light that an edit leaves alone', () => {
	const names = ['a', 'b', 'c', 'd', 'e'];
	const then = packWs6LaneShapeForGpu(chains([[0, 1, 2], [3, 4]]));

	it('finds a part again under other numbers, and none that has other cells or edges', () => {
		// A cell before all others has every number go up by one.
		const later = ['A', ...names];
		const now = packWs6LaneShapeForGpu(chains([[0], [1, 2, 3], [4, 5]]));
		const cellThen = cellsThen(names, later);
		expect([...cellThen]).toEqual([NO_PLACE, 0, 1, 2, 3, 4]);
		expect([...sameParts(then, now, cellThen)]).toEqual([-1, 0, 1]);
		const same = cellsThen(names, names);
		expect([...sameParts(then, packWs6LaneShapeForGpu(chains([[0, 1, 2], [3, 4]], 0.2)), same)]).toEqual([-1, -1]);
		expect([...sameParts(then, packWs6LaneShapeForGpu(chains([[0, 1, 2], [3, 4]], 0.25, 2)), same)]).toEqual([-1, -1]);
		expect([...sameParts(then, packWs6LaneShapeForGpu(chains([[0, 2, 1], [3, 4]])), same)]).toEqual([-1, 1]);
		expect([...sameParts(then, packWs6LaneShapeForGpu(chains([[0, 1], [2, 3, 4]])), same)]).toEqual([-1, -1]);
	});

	it('solves a part anew for other light, for other weights and for what the CPU adds', () => {
		const cellThen = cellsThen(names, names);
		const same = sameParts(then, then, cellThen);
		const withCanon = (p: PartLight, canon: readonly number[]): PartLight => ({ ...p, canonical: canon });
		const states = (now: PartLight, was: PartLight) => [...statesOf(then, now, { operator: then, light: was, same, cellThen })];
		expect([...statesOf(then, light([7, 0]), null)]).toEqual([ANEW, DARK]);
		// Without canonical provenance or confirm, nonzero digest equality alone must not reuse.
		expect(states(light([7, 8]), light([7, 8]))).toEqual([ANEW, ANEW]);
		expect(states(withCanon(light([7, 8]), [7, 8]), withCanon(light([7, 8]), [7, 8]))).toEqual([SAME, SAME]);
		// Forced equal digest with mismatched canonical data must recompute.
		expect(states(withCanon(light([7, 8]), [7, 99]), withCanon(light([7, 8]), [7, 8]))).toEqual([SAME, ANEW]);
		expect(states(withCanon(light([7, 9]), [7, 9]), withCanon(light([7, 8]), [7, 8]))).toEqual([SAME, ANEW]);
		expect(states(withCanon(light([7, 0]), [7, 0]), withCanon(light([7, 8]), [7, 8]))).toEqual([SAME, DARK]);
		// No light weighs the same however it is weighed.
		expect(states(withCanon(light([7, 0], 'two'), [7, 0]), withCanon(light([7, 0]), [7, 0]))).toEqual([ANEW, SAME]);
		const extra = (cell: number, value: number, quantum = 4) => ({
			...withCanon(light([7, 0]), [7, 0]),
			extra: { cells: Uint32Array.of(cell), values: Float64Array.of(value), lanes: 1, quantum },
		});
		expect(states(extra(3, 1), extra(3, 1))).toEqual([SAME, SAME]);
		expect(states(extra(3, 2), extra(3, 1))).toEqual([SAME, ANEW]);
		expect(states(extra(4, 1), extra(3, 1))).toEqual([SAME, ANEW]);
		expect(states(extra(3, 1, 8), extra(3, 1))).toEqual([SAME, ANEW]);
		expect(states(withCanon(light([7, 0]), [7, 0]), extra(3, 1))).toEqual([SAME, DARK]);
		expect(states(extra(3, 1), withCanon(light([7, 0]), [7, 0]))).toEqual([SAME, ANEW]);
	});

	it('cuts out parts with their edges in the same order', () => {
		const all = packWs6LaneShapeForGpu(chains([[0, 2, 4], [1], [3, 5]]));
		const { operator, cells, parts, whole } = onlyParts(all, Uint32Array.of(0, 2));
		expect(whole).toBe(false);
		expect([...parts]).toEqual([0, 2]);
		expect([...cells]).toEqual([0, 2, 3, 4, 5]);
		expect([...operator.rowStart]).toEqual([0, 1, 3, 4, 5, 6]);
		expect([...operator.colIdx]).toEqual([1, 0, 3, 4, 1, 2]);
		expect([...operator.compCellIdx]).toEqual([0, 1, 3, 2, 4]);
		expect(onlyParts(all, Uint32Array.of(0, 2)).operator).toBe(operator);
		expect(onlyParts(all, Uint32Array.of(0, 1, 2)).operator).toBe(all);
	});

	it('leaves rows where they are, takes over groups that stay, and gives dark cells none', () => {
		const cellThen = cellsThen(names, names);
		const first = planField(5, (i) => (i === 4 ? DARK : ANEW), 2, null);
		expect([...first.places]).toEqual([SECOND, SECOND + 1, SECOND + 2, SECOND + 3, NO_PLACE]);
		expect(first).toMatchObject({ from: null, kept: 0, dark: 1 });
		// The second group of the first cell is another; all else is as it was.
		const before = { places: first.places, cellThen, rows: [0, 4] as const };
		const next = planField(5, (i, g) => (i === 0 && g === 1 ? ANEW : SAME), 2, before);
		expect([...next.places]).toEqual([SECOND, 1, 2, 3, NO_PLACE]);
		expect(next).toMatchObject({ from: 1, kept: 3, dark: 1 });
		expect([...next.cells]).toEqual([0]);
		expect([...next.carried]).toEqual([0, SECOND, 1, 0]);
		// A run that is hardly used any more is let go, and what is left of it taken along.
		const last = planField(5, (i) => (i === 1 ? SAME : ANEW), 2, { ...before, rows: [0, 4] });
		expect(last).toMatchObject({ from: null, kept: 0 });
		expect([...last.carried]).toEqual([1, SECOND + 1, 3, 0]);
	});
});
