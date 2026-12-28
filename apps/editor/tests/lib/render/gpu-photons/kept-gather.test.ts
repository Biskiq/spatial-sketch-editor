import { describe, expect, it } from 'vitest';
import type { GatherCells } from '$lib/render/g4/gather-block';
import { sameCellsSteps } from '$lib/render/gpu-photons/kept-gather';
import { drainSteps } from '$lib/render/optics/cooperative';

type Cell = { name: number; x: number; look: number; triangles?: number };
const cellsOf = (cells: readonly Cell[]): GatherCells => {
	const starts = [0];
	for (const { triangles = 1 } of cells) starts.push(starts.at(-1)! + triangles);
	const each = cells.flatMap((cell) => Array.from({ length: cell.triangles ?? 1 }, () => cell));
	return {
		count: cells.length,
		names: Uint32Array.from(cells, ({ name }) => name),
		starts: Uint32Array.from(starts),
		corners: Float64Array.from(each.flatMap(({ x }) => [x, 0, 0, x + 1, 0, 0, x, 1, 0])),
		areas: Float64Array.from(each, () => 0.5),
		frames: Float64Array.from(cells.flatMap(({ triangles = 1 }) => [0, 0, 1, 0.5 * triangles])),
		material: Int32Array.from(cells, ({ look }) => look),
		materials: ['a', 'b'],
	};
};
const same = (before: readonly Cell[], now: readonly Cell[], looks = ['matte', 'gloss']) =>
	Array.from(
		drainSteps(
			sameCellsSteps(
				{ cells: cellsOf(before), looks: ['matte', 'gloss'] },
				{ cells: cellsOf(now), looks },
			),
		),
		(place) => (place === 0xffffffff ? null : place),
	);

describe('cells that an edit left as they were', () => {
	const [a, b, c] = [
		{ name: 7, x: 0, look: 0 },
		{ name: 8, x: 2, look: 1, triangles: 3 },
		{ name: 9, x: 4, look: 0 },
	];
	it('are found wherever they lie now', () => {
		expect(same([a, b, c], [c, { name: 1, x: 0, look: 0 }, a, b])).toEqual([2, null, 0, 1]);
	});
	it('have the same shape, cut and look, whatever their name', () => {
		expect(same([a, b, c], [{ ...a, x: 0.001 }, { ...b, triangles: 2 }, { ...c, look: 1 }])).toEqual(
			[null, null, null],
		);
		expect(same([a, b, c], [a, b, c], ['matte', 'other gloss'])).toEqual([0, null, 2]);
	});
	it('may have no material', () => {
		expect(same([{ ...a, look: -1 }], [{ ...a, look: -1 }])).toEqual([0]);
		expect(same([{ ...a, look: -1 }], [a])).toEqual([null]);
	});
});
