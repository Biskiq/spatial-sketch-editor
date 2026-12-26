import { expect, it } from 'vitest';
import type { CausticTraceInput } from '$lib/render/g4/publication';
import { joinTraceShare, traceShareParts } from '$lib/render/g4/trace-share';

const cell = (
	row: number,
	isLeaf: boolean,
	polygon: readonly (readonly [number, number])[],
) => ({
	cellId: `cell-${row}`,
	isLeaf,
	chartKey: `chart-${row % 2}`,
	occurrencePath: 'S:floor',
	side: 'front',
	component: 'c',
	barrierGroup: 'b',
	chart: { kind: 'planar', index: row % 2 },
	bounds: { uMin: row, uMax: row + 1, vMin: 0, vMax: 0.1 },
	polygon,
});

it('a publication survives being sent in small parts', () => {
	const bands = Float64Array.from({ length: 700_001 }, (_, i) => i / 3);
	const cells = [
		// Both ways round, a cut corner, and a cell that was split.
		cell(0, true, [[0, 0], [1, 0], [1, 0.1], [0, 0.1]]),
		cell(1, true, [[2, 0.1], [2, 0], [1, 0], [1, 0.1]]),
		cell(2, true, [[2, 0], [3, 0], [2, 0.1]]),
		cell(3, false, [[3, 0], [4, 0], [4, 0.1], [3, 0.1]]),
		cell(4, true, [[4, 0], [5, 0], [5, 0.05], [4, 0.1]]),
	];
	const trace = {
		labels: ['x'],
		mesh: { cells },
		bindings: [],
		uStore: { entries: [], table: { leafIds: Array.from({ length: 9000 }, (_, i) => `leaf-${i}`), bands, few: new Uint8Array([1, 2]) } },
		field: { packed: { combined: bands.slice(5), sources: [{ id: 's', values: bands }] } },
	} as unknown as CausticTraceInput;

	const parts = [...traceShareParts(trace)];
	for (const part of parts)
		if (part.part === 'piece')
			expect(
				'buffer' in part.values ? part.values.buffer.byteLength : part.values.length * 512,
			).toBeLessThanOrEqual(2 ** 21);
	const joined = joinTraceShare(structuredClone(parts))!;

	expect(joined.uStore).toEqual(trace.uStore);
	expect(joined.labels).toEqual(['x']);
	const { packed } = joined.field as unknown as {
		packed: { combined: Float64Array; sources: { id: string; values: Float64Array }[] };
	};
	expect(packed.combined).toEqual(bands.slice(5));
	expect(packed.sources[0]).toMatchObject({ id: 's', values: new Float64Array() });
	const leaves = cells.filter(({ isLeaf }) => isLeaf);
	expect(joined.mesh.cells).toHaveLength(leaves.length);
	joined.mesh.cells.forEach((got, i) => {
		for (const [key, value] of Object.entries(leaves[i]!))
			expect(got[key as keyof typeof got], key).toEqual(value);
	});
	expect(joinTraceShare(parts.slice(0, -1))).toBeNull();
});
