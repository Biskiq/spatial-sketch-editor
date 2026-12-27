import { describe, expect, it } from 'vitest';
import { LightNeeded, withCells } from '$lib/render/g4/packed-views';
import { packedFieldOf } from '$lib/render/g4/packed-field';
import {
	gatheredPartsOf,
	lateFieldOf,
	lateSolveIn,
	lateSolveOf,
	regainedSolveOf,
	terminalSlots,
} from '$lib/render/g4/resident-solve';
import type { GatheredPlanes } from '$lib/render/g4/solve-help';
import type { ResidentLight } from '$lib/render/gpu-photons/resident-light';

const STRIDE = 49;
const CELLS = 2;
const check = { massRelativeError: 0, residualInf: 0, minValue: 0, massBefore: 1, massAfter: 1 };

/** A light of one source that shows `10 * cell + channel`, and how often it was read and let go. */
function lightOf(reads: (() => Promise<Float32Array | null>)[]) {
	const page = new Float32Array(STRIDE * CELLS);
	for (let i = 0; i < CELLS; i++) for (let c = 0; c < 3; c++) page[STRIDE * i + c] = 10 * i + c;
	const counts = { read: 0, letGo: 0, cells: 0 };
	const light = {
		cells: CELLS,
		pages: new Map([['sun', { checks: [check, check, check] }]]),
		tallies: new Map([['sun', { photons: new Float64Array(6).fill(2), gathered: null, planar: null }]]),
		gone: false,
		read: () => (reads[counts.read++] ?? (async () => page))(),
		readCells: async (rows: readonly number[]) => {
			counts.cells += rows.length;
			const own = new Float32Array(STRIDE * rows.length);
			for (const [i, row] of rows.entries()) own.set(page.subarray(STRIDE * row, STRIDE * (row + 1)), STRIDE * i);
			return new Map([['sun', own]]);
		},
		letGo: () => void counts.letGo++,
	} as unknown as ResidentLight;
	return { light, counts };
}
const capacityOf = (room: boolean) => {
	const held = { bytes: 0 };
	const reserve = (_: string, { cpu }: { cpu: number }) => {
		if (!room) return null;
		held.bytes += cpu;
		return { release: () => void (held.bytes -= cpu) };
	};
	return { held, capacity: { reserve } as never };
};
const packedOf = (field: ReturnType<typeof fieldOf>) => {
	const found = packedFieldOf(field);
	if (!found.ok) throw new Error(found.reason);
	return found.packed;
};
const fieldOf = (late: ReturnType<typeof lateSolveOf>) =>
	lateFieldOf({
		late,
		cellIds: ['a', 'b'],
		areasM2: Float64Array.of(1, 1),
		replicates: 2,
		basisKey: 'rgb',
		channelSignedness: [false, false, false],
		channelUnits: ['W', 'W', 'W'],
		sources: [
			{
				sourceId: 'sun',
				roots: 8,
				operator: { radiiM: [0, 0] } as never,
				terms: 4,
				seen: null,
				omittedMassBound: 0,
			},
		],
		air: {} as never,
	}).field;

describe('a field whose light is on the GPU', () => {
	it('has its fluxes without a copy, and refuses a cell until its pages are here', async () => {
		const { light, counts } = lightOf([]);
		const late = lateSolveOf(light, null);
		const field = fieldOf(late);
		expect(field.sources['sun']!.totalFluxBase).toEqual([2, 2, 2]);
		expect(counts.read).toBe(0);
		expect(lateSolveIn(field)).toBe(late);
		expect(() => packedOf(field).combined).toThrow(/light-on-gpu/);
		expect(await late.fill()).toBe(true);
		expect(Array.from(packedOf(field).combined)).toEqual([0, 1, 2, 10, 11, 12]);
		// Whoever looks for the light on the GPU has it here now.
		expect(lateSolveIn(field)).toBeNull();
		await late.fill();
		expect(counts.read).toBe(1);
	});

	it('stays empty when a page is lost, and may be asked again', async () => {
		const { light } = lightOf([async () => null]);
		const { held, capacity } = capacityOf(true);
		const late = lateSolveOf(light, capacity);
		expect(await late.fill()).toBe(false);
		expect([late.filled, held.bytes]).toEqual([false, 0]);
		expect(await late.fill()).toBe(true);
		expect(held.bytes).toBe(CELLS * STRIDE * 4);
		late.letGo();
		expect(held.bytes).toBe(0);
	});

	it('copies nothing without room for it', async () => {
		const { light, counts } = lightOf([]);
		const late = lateSolveOf(light, capacityOf(false).capacity);
		expect(await late.fill()).toBe(false);
		expect(counts.read).toBe(0);
	});

	it('brings only the cells that somebody reads', async () => {
		const { light, counts } = lightOf([]);
		const late = lateSolveOf(light, null);
		const field = fieldOf(late);
		const read = async () => field.cells['b']!.combinedValues;
		await expect(read()).rejects.toThrow(LightNeeded);
		expect(await withCells(read, 4)).toEqual([10, 11, 12]);
		expect([counts.cells, counts.read, late.filled]).toEqual([1, 0, false]);
		// The other cell is still where it was.
		expect(() => field.cells['a']!.combinedValues).toThrow(LightNeeded);
	});

	it('is brought whole when too many cells are asked for, and an error stays one', async () => {
		const { light, counts } = lightOf([]);
		const late = lateSolveOf(light, null);
		const field = fieldOf(late);
		const read = async () => ['a', 'b'].map((id) => field.cells[id]!.combinedValues[0]);
		expect(await withCells(read, 1)).toEqual([0, 10]);
		expect([counts.cells, counts.read, late.filled]).toEqual([1, 1, true]);
		await expect(withCells(() => Promise.reject(new Error('other')), 4)).rejects.toThrow('other');
	});

	it('shares what was brought with the same light under other gains', async () => {
		const { light, counts } = lightOf([]);
		const other = lightOf([]);
		const late = lateSolveOf(light, null);
		const dimmed = regainedSolveOf(late, other.light);
		expect(await dimmed.fill()).toBe(true);
		expect([late.filled, dimmed.filled, counts.read, other.counts.read]).toEqual([true, true, 1, 0]);
		late.letGo();
		expect(counts.letGo).toBe(0);
		dimmed.letGo();
		expect([counts.letGo, other.counts.letGo]).toEqual([1, 1]);
	});

	it('is let go of once, by the last that holds it', () => {
		const { light, counts } = lightOf([]);
		const late = lateSolveOf(light, null);
		late.hold();
		late.letGo();
		expect(counts.letGo).toBe(0);
		late.letGo();
		late.letGo();
		expect(counts.letGo).toBe(1);
	});
});

it('asks for a slot of each cell of a peak, and for one of a region', () => {
	const slots = terminalSlots(3, {
		objectives: [
			{ kind: 'region', leaves: [0, 2], areasM2: null, channel: 1 },
			{ kind: 'peak', leaves: [1, 2], areasM2: [0.5, 0.25], channel: 0 },
		],
	} as never);
	expect(slots.slice(0, 3).map(({ channel, cells }) => [channel, cells.length])).toEqual([
		[0, 3],
		[1, 3],
		[2, 3],
	]);
	expect(slots.slice(3)).toEqual([
		{ cells: [0, 2], channel: 1, objective: 0, perArea: 1 },
		{ cells: [1], channel: 0, objective: 1, perArea: 2 },
		{ cells: [2], channel: 0, objective: 1, perArea: 4 },
	]);
});

it('has no gathered part of a source that sends nothing', () => {
	const planes = { cells: 1, at: [{ from: 0, count: 0, quantum: 1 }] } as unknown as GatheredPlanes;
	expect(gatheredPartsOf(planes, 0, { direct: 1, reflected: 1 }, true)).toBeNull();
});
