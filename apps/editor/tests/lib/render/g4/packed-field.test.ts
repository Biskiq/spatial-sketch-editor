import { describe, expect, it } from 'vitest';
import {
	packedFieldOf,
	packedCells,
	packedRadii,
	portableField,
	restoreField,
} from '$lib/render/g4/packed-field';
import { isPlainObject } from '$lib/render/g4/contract';
import { packedRecord, rowLookup } from '$lib/render/g4/packed-views';
import { plainDataAccountedBytes } from '$lib/render/g4/receiver-coverage';
import type { ReconstructedReceiverField } from '$lib/render/g4/receiver-reconstruction';

const CELLS = 400;

/** A plain field in which only every fiftieth cell received light. */
function plainField(): ReconstructedReceiverField {
	const cellIds = Array.from({ length: CELLS }, (_, i) => `cell-${String(i).padStart(4, '0')}`);
	const source = (id: string, row: number, k: number) => ({
		sourceId: id,
		valuesBase: [k * row, -k, 1 / (row + 1)],
		densityBase: row % 50 === 0 ? [k, -row, 0] : [0, 0, 0],
		roots: 256 * k,
		gainFactor: k,
		bandwidthRadiusM: 0.1 + row / 1000,
		supportAreaM2: Math.PI * (0.1 + row / 1000) * (0.1 + row / 1000),
		collapsedFraction: row % 50 === 0 ? 0.25 : 0,
		inheritedCountFraction: 0,
	});
	const summary = (k: number) => ({
		baseGain: 1,
		roots: 256 * k,
		gainFactor: k,
		totalFluxBase: [1, 2, 3],
		totalFluxReconstructed: [1, 2, 3],
		conservationRelativeError: [0, 0, 0],
		bandwidthRadiusMByCell: Object.fromEntries(cellIds.map((id, row) => [id, 0.1 + row / 1000])),
	});
	return {
		contract: 'g4-reconstructed-receiver-field/v1',
		status: 'measured',
		method: 'neumann-diffusion',
		effectiveMethodBySource: { sun: 'neumann-diffusion', lamp: 'neumann-diffusion' },
		basisKey: 'basis',
		dimension: 3,
		channelSignedness: [true, true, true],
		channelUnits: ['a', 'b', 'c'],
		cellIds,
		cells: Object.fromEntries(
			cellIds.map((cellId, row) => [
				cellId,
				{
					cellId,
					coveredAreaM2: 1 + row,
					combinedValues: [row, -row, 0.5],
					perSource: { sun: source('sun', row, 1), lamp: source('lamp', row, 2) },
				},
			]),
		),
		sources: { sun: summary(1), lamp: summary(2) },
		collapsedHistoryFraction: 0,
		omittedMassBound: 0,
		diagnostics: {
			operatorFallbackSources: [],
			maxResidual: 0,
			minPhysicalValue: 0,
			negativePhysicalThreshold: 0,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: 0,
		},
	} as ReconstructedReceiverField;
}

function packed(plain: ReconstructedReceiverField): ReconstructedReceiverField {
	const result = packedFieldOf(plain);
	if (!result.ok) throw new Error(result.reason);
	const { packed } = result;
	return {
		...plain,
		cells: packedCells(packed),
		sources: Object.fromEntries(
			packed.sources.map((s) => [
				s.sourceId,
				{
					...plain.sources[s.sourceId]!,
					bandwidthRadiusMByCell: packedRadii(packed.cellIds, s.radii),
				},
			]),
		),
	};
}

describe('packed receiver field', () => {
	it('is plain data without building a record', () => {
		let built = 0;
		const ids = ['a', 'b'];
		const view = packedRecord(ids, (id) => ids.indexOf(id), () => ++built, []);
		expect(isPlainObject(view)).toBe(true);
		expect(built).toBe(0);
	});

	it('reads back exactly the records it was given', () => {
		const plain = plainField();
		const field = packed(plain);
		expect(JSON.stringify(field)).toBe(JSON.stringify(plain));
		expect(Object.keys(field.cells)).toEqual(plain.cellIds);
		expect('cell-0001' in field.cells).toBe(true);
		expect(field.cells['cell-9999']).toBeUndefined();
		expect({ ...field.cells }['cell-0050']).toEqual(plain.cells['cell-0050']);
	});

	it('refuses writes', () => {
		const field = packed(plainField());
		const cells = field.cells as Record<string, unknown>;
		expect(() => (cells['cell-0001'] = {})).toThrow(TypeError);
		expect(() => delete cells['cell-0001']).toThrow(TypeError);
	});

	it('crosses a worker boundary as its storage and arrives with the same records', () => {
		const plain = plainField();
		const field = packed(plain);
		expect(() => structuredClone(field)).toThrow();
		const arrived = restoreField(structuredClone(portableField(field)));
		expect(arrived).toEqual(plain);
		expect(portableField(plain)).toBe(plain);
	});

	it('is charged for its arrays, not for records built on access', () => {
		const plain = plainField();
		const field = packed(plain);
		const bytes = plainDataAccountedBytes(field);
		const numbers = CELLS * 8 * (3 + 1 + 2 * (3 + 1));
		expect(bytes).toBeGreaterThan(numbers);
		expect(bytes).toBeLessThan(0.5 * plainDataAccountedBytes(plain));
		for (const cell of Object.values(field.cells)) void cell.perSource;
		expect(plainDataAccountedBytes(field)).toBe(bytes);
	});

	it('names what is missing from an incomplete field', () => {
		const plain = plainField();
		const { sun } = plain.cells['cell-0003']!.perSource;
		const broken = {
			...plain,
			cells: { ...plain.cells, 'cell-0003': { ...plain.cells['cell-0003']!, perSource: { sun } } },
		} as ReconstructedReceiverField;
		expect(packedFieldOf(broken)).toEqual({ ok: false, reason: 'missing-per-source-channel' });
	});

	it('finds rows in ids of any order', () => {
		for (const ids of [['a', 'b', 'd'], ['d', 'a', 'b'], []]) {
			const rowOf = rowLookup(ids);
			expect(ids.map(rowOf)).toEqual(ids.map((_, i) => i));
			expect(rowOf('c')).toBe(-1);
		}
	});
});
