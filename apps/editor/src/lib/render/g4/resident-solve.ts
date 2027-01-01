/**
 * G4 · a field and a receiver table whose values are on the GPU.
 *
 * The solved pages of `ResidentLight` own the values. The diffuse solve and the display read them where
 * they are. What the CPU needs of a field to publish it, which is its shape, fluxes, checks and noise,
 * is made here from sums. A cell's own value comes here only when something that runs on the CPU asks
 * for it: a relight, a pixel that the GPU gave back, or a view without a GPU.
 */
import { drainSteps } from '../optics/cooperative';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { PackedField, PackedSource } from './packed-field';
import { lateField, packedCells, packedRadii } from './packed-field';
import { LightNeeded, withLate, type LateLight } from './packed-views';
import type { DaylightAir, FieldDaylight } from './received-daylight';
import type { GatheredSource } from './receiver-gather';
import { GATHER_BATCHES } from './gather-block';
import { GATHERED_PLANE, type GatheredPlanes } from './solve-help';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import type {
	GatheredParts,
	LightSlot,
	ResidentLight,
	SourceTallies,
} from '../gpu-photons/resident-light';
import {
	keepLateRows,
	U_BAND_STRIDE,
	U_MOMENT_STRIDE,
	type UReceiverTable,
} from './u-receiver-table';
import type { Ws6NeumannOperator } from './ws6-reconstruction';
import type { Ws6TerminalTargets } from './ws6-terminal-checks';

const OWNER = 'g4-light-copy';
const NOTHING = { rows: new Uint32Array(), values: new Float64Array() };

/** What a page holds of a cell: `PAGE` of the kernels. */
const SEEN = 3;
const MOMENTS = 6;
const SHOWN = 46;
const STRIDE = 49;

export type LateSolve = LateLight & {
	readonly light: ResidentLight;
	/** The page of a source, once it is here. */
	page(sourceId: string): Float32Array;
	/** Bytes that were brought. */
	readonly copied: number;
};

/** `light` with the means to bring it here. It takes over the hold of whoever made it. */
export function lateSolveOf(
	light: ResidentLight,
	capacity: Pick<OpticalCapacity, 'reserve'> | null,
	onCopy?: (bytes: number, reason: string) => void,
): LateSolve {
	const pages = new Map<string, Float32Array>();
	/** Cells that a pixel read which the GPU gave back. */
	const cells = new Map<number, ReadonlyMap<string, Float32Array>>();
	let filling: Promise<boolean> | null = null;
	let filled = false;
	let owners = 1;
	let lease: CapacityLease | null = null;
	const bytes = light.pages.size * light.cells * STRIDE * 4;
	async function bring(): Promise<boolean> {
		lease = capacity?.reserve(OWNER, { cpu: bytes, gpu: 0 }, 'committed-optical') ?? null;
		if (capacity && !lease) return false;
		for (const sourceId of light.pages.keys()) {
			const page = await light.read(sourceId).catch(() => null);
			if (!page) {
				pages.clear();
				lease?.release();
				lease = null;
				return false;
			}
			pages.set(sourceId, page);
		}
		if (owners === 0) {
			lease?.release();
			lease = null;
		}
		filled = true;
		onCopy?.(bytes, 'cpu-reader');
		return true;
	}
	const late: LateSolve = {
		light,
		get filled() {
			return filled;
		},
		get gone() {
			return !filled && light.gone;
		},
		get copied() {
			return filled ? bytes : 0;
		},
		fill() {
			if (filled) return Promise.resolve(true);
			filling ??= bring().then((ok) => {
				if (!ok) filling = null;
				return ok;
			});
			return filling;
		},
		page: (sourceId) => pages.get(sourceId)!,
		cell(row) {
			const own = cells.get(row);
			if (!own) throw new LightNeeded(late, row);
			return own;
		},
		async bringCells(rows) {
			const found = await light.readCells(rows).catch(() => null);
			if (!found) return false;
			for (const [i, row] of rows.entries())
				cells.set(
					row,
					new Map([...found].map(([id, own]) => [id, own.subarray(i * STRIDE, (i + 1) * STRIDE)])),
				);
			onCopy?.(rows.length * light.pages.size * STRIDE * 4, 'cells');
			return true;
		},
		hold() {
			owners++;
		},
		letGo() {
			if (owners === 0 || --owners > 0) return;
			light.letGo();
			lease?.release();
			lease = null;
		},
	};
	SOLVES.add(late);
	return late;
}

const SOLVES = new WeakSet<LateLight>();

/** `make`, once, when it is first asked for. */
export const onceMade = <T>(make: () => T): (() => T) => {
	let made: T | undefined;
	return () => (made ??= make());
};

/** The solve that `late` is, while its values are on the GPU. */
export const lateSolveFrom = (late: LateLight): LateSolve | null =>
	SOLVES.has(late) && !late.filled ? (late as LateSolve) : null;

/** `light` has the pages of `of` under gains of its own. What is brought of them is brought once, by `of`. */
export function regainedSolveOf(of: LateSolve, light: ResidentLight): LateSolve {
	let owners = 1;
	of.hold();
	const late: LateSolve = {
		light,
		get filled() {
			return of.filled;
		},
		get gone() {
			return of.gone;
		},
		get copied() {
			return of.copied;
		},
		fill: () => of.fill(),
		page: (sourceId) => of.page(sourceId),
		cell: (row) => of.cell(row),
		bringCells: (rows) => of.bringCells(rows),
		hold() {
			owners++;
		},
		letGo() {
			if (owners === 0 || --owners > 0) return;
			light.letGo();
			of.letGo();
		},
	};
	SOLVES.add(late);
	return late;
}

/** The solve that a field was made of, while its values are where it left them. */
export function lateSolveIn(field: ReconstructedReceiverField): LateSolve | null {
	const late = lateField(field);
	return (late && lateSolveFrom(late)) ?? null;
}

/** A pause comes each time that so many slots (as a power of two) were made. */
const SLOT_STEP_BITS = 12;

/** The slots whose spread the checks of a plan need, after the three of all cells. */
export const terminalSlots = (
	...given: Parameters<typeof terminalSlotsSteps>
): readonly LightSlot[] => drainSteps(terminalSlotsSteps(...given));

/** The same, pausing between objectives: a World has hundreds of thousands. */
export function* terminalSlotsSteps(
	cells: number,
	targets: Ws6TerminalTargets | null,
): Generator<void, readonly LightSlot[], void> {
	const all = Uint32Array.from({ length: cells }, (_, i) => i);
	const slots: LightSlot[] = [0, 1, 2].map((channel) => ({ cells: all, channel }));
	for (const [objective, { kind, leaves, areasM2, channel }] of (
		targets?.objectives ?? []
	).entries()) {
		const add = (own: readonly number[], k: number) =>
			slots.push({ cells: own, channel, objective, perArea: areasM2 ? 1 / areasM2[k]! : 1 });
		const before = slots.length;
		if (kind === 'peak') for (const [k, leaf] of leaves.entries()) add([leaf], k);
		else add(leaves, 0);
		if (before >> SLOT_STEP_BITS !== slots.length >> SLOT_STEP_BITS) yield;
	}
	return slots;
}

/** `ws6TerminalMomentsSteps` from the sums of the slots of `terminalSlots`, when all of them were brought. */
export function terminalMomentsOf(
	slots: readonly LightSlot[],
	tally: Float64Array,
	replicates: number,
): { readonly variance: number[]; readonly scale: number[] } | null {
	const variance: number[] = [];
	const scale: number[] = [];
	for (const [slot, { objective = -1, perArea = 1 }] of slots.entries()) {
		if (objective < 0) continue;
		const means = tally.subarray(slot * replicates, (slot + 1) * replicates);
		let mean = 0;
		for (const value of means) mean += (value * perArea) / replicates;
		let squares = 0;
		for (const value of means) squares += (value * perArea - mean) ** 2;
		const own = squares / (replicates * (replicates - 1));
		if (!Number.isFinite(own)) return null;
		variance.push(own);
		scale[objective] = Math.max(scale[objective] ?? 0, Math.abs(mean));
	}
	return { variance, scale };
}

/** `[replicate][channel]` of all cells, from the first three slots. */
export function totalsOf(tally: Float64Array, replicates: number): Float64Array {
	const out = new Float64Array(3 * replicates);
	for (let r = 0; r < replicates; r++)
		for (let c = 0; c < 3; c++) out[3 * r + c] = tally[c * replicates + r]!;
	return out;
}

const sumOfParts = (tallies: SourceTallies, replicates: number): number[] => {
	const sum = [0, 0, 0];
	for (const part of [tallies.photons, tallies.gathered, tallies.planar])
		if (part)
			for (const [k, value] of totalsOf(part, replicates).entries())
				sum[k % 3]! += value / replicates;
	return sum;
};

export type LateFieldInput = {
	readonly late: LateSolve;
	readonly cellIds: readonly string[];
	readonly areasM2: Float64Array;
	readonly replicates: number;
	readonly basisKey: string;
	readonly channelSignedness: readonly boolean[];
	readonly channelUnits: readonly string[];
	readonly sources: readonly {
		readonly sourceId: string;
		readonly roots: number;
		readonly operator: Ws6NeumannOperator;
		/** Terms of the series that solved it. */
		readonly terms: number;
		/** The source, where eye paths sample its gathered light for themselves. */
		readonly seen: Extract<GatheredSource, { kind: 'distant' }> | null;
		readonly omittedMassBound: number;
	}[];
	readonly air: DaylightAir;
};

/** The field that those pages are. Every value of a cell is read from them, or not at all. */
export function lateFieldOf(input: LateFieldInput): {
	readonly field: ReconstructedReceiverField;
	readonly massDrift: number;
	readonly iterations: number;
	readonly maxResidual: number;
} {
	const { late, cellIds, areasM2, replicates } = input;
	const cells = cellIds.length;
	const channels = (sourceId: string, from: number) => {
		const page = late.page(sourceId);
		const out = new Float64Array(3 * cells);
		for (let i = 0; i < cells; i++)
			for (let c = 0; c < 3; c++) out[3 * i + c] = page[STRIDE * i + from + c]!;
		return out;
	};
	let massDrift = 0;
	let least = 0;
	let maxResidual = 0;
	const summaries: Record<string, ReconstructedReceiverField['sources'][string]> = {};
	const sources = input.sources.map(({ sourceId, roots, operator }): PackedSource => {
		const radii = Float64Array.from(operator.radiiM);
		const checks = late.light.pages.get(sourceId)!.checks;
		const total = sumOfParts(late.light.tallies.get(sourceId)!, replicates);
		for (const [k, check] of checks.entries()) {
			if (k > 2) break;
			massDrift = Math.max(massDrift, check.massRelativeError);
			maxResidual = Math.max(maxResidual, check.residualInf);
			if (!input.channelSignedness[k]) least = Math.min(least, check.minValue);
		}
		summaries[sourceId] = Object.freeze({
			baseGain: 1,
			roots,
			gainFactor: 1,
			totalFluxBase: Object.freeze(total),
			// The check of each lane compares its light before and after.
			totalFluxReconstructed: Object.freeze(
				total.map((value, c) => {
					const { massBefore, massAfter } = checks[c]!;
					return massBefore ? value * (massAfter / massBefore) : value;
				}),
			),
			conservationRelativeError: Object.freeze(checks.slice(0, 3).map((c) => c.massRelativeError)),
			bandwidthRadiusMByCell: packedRadii(cellIds, radii),
		});
		return withLate(
			{
				sourceId,
				roots,
				gainFactor: 1,
				// What a cell held before it was reconstructed stays with the rows of the photons.
				densities: NOTHING,
				radii,
				collapsed: NOTHING,
				inherited: NOTHING,
			},
			late,
			{ values: onceMade(() => channels(sourceId, 0)) },
		);
	});
	const packed: PackedField = withLate({ cellIds, dimension: 3, areas: areasM2, sources }, late, {
		combined: onceMade(() => {
			const sum = new Float64Array(3 * cells);
			for (const { values } of sources) for (let k = 0; k < sum.length; k++) sum[k]! += values[k]!;
			return sum;
		}),
	});
	const daylight = input.sources.flatMap(
		({ sourceId, seen }): FieldDaylight['sources'][number][] =>
			seen
				? [
						withLate({ source: seen }, late, {
							irradiance: onceMade(() => channels(sourceId, SEEN)),
							shown: onceMade(() => channels(sourceId, SHOWN)),
						}),
					]
				: [],
	);
	const field: ReconstructedReceiverField = Object.freeze({
		contract: 'g4-reconstructed-receiver-field/v1' as const,
		status: 'measured' as const,
		method: 'neumann-diffusion' as const,
		effectiveMethodBySource: Object.freeze(
			Object.fromEntries(input.sources.map(({ sourceId }) => [sourceId, 'ws6-neumann-1'])),
		),
		basisKey: input.basisKey,
		dimension: 3,
		channelSignedness: Object.freeze([...input.channelSignedness]),
		channelUnits: Object.freeze([...input.channelUnits]),
		cellIds,
		cells: packedCells(packed),
		sources: Object.freeze(summaries),
		collapsedHistoryFraction: 0,
		omittedMassBound: input.sources.reduce((sum, s) => Math.max(sum, s.omittedMassBound), 0),
		diagnostics: Object.freeze({
			operatorFallbackSources: Object.freeze([]),
			maxResidual,
			minPhysicalValue: least,
			negativePhysicalThreshold: 1e-9,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: 0,
		}),
		...(daylight.length > 0 ? { daylight: { sources: daylight, ...input.air } } : {}),
	});
	return {
		field,
		massDrift,
		// The series has its length from the operator: every lane takes all of it.
		iterations: input.sources.reduce((sum, { terms }) => sum + 3 * terms, 0),
		maxResidual,
	};
}

/** The rows of a receiver table that those pages are. */
export function lateTableOf(input: {
	readonly late: LateSolve;
	readonly plain: Omit<UReceiverTable, 'momentKeys' | 'moments' | 'spectrum'>;
	/** The cell of each leaf of the table, or −1 for a leaf whose response has no moments. */
	readonly cellOfLeaf: Int32Array;
	readonly spectrum: Omit<NonNullable<UReceiverTable['spectrum']>, 'bands'> | null;
}): UReceiverTable {
	const { late, plain, cellOfLeaf } = input;
	const count = plain.sourceIds.length;
	let rows: { keys: Uint32Array; moments: Float64Array; bands: Float32Array } | null = null;
	const read = () => {
		if (rows) return rows;
		const pages = plain.sourceIds.map((id) => late.page(id));
		const lit: number[] = [];
		for (const [leaf, cell] of cellOfLeaf.entries())
			for (let s = 0; cell >= 0 && s < count; s++)
				if (pages[s]![STRIDE * cell + MOMENTS + 3]! > 0) lit.push(leaf * count + s);
		const keys = Uint32Array.from(lit);
		const moments = new Float64Array(keys.length * U_MOMENT_STRIDE);
		const bands = new Float32Array(input.spectrum ? keys.length * U_BAND_STRIDE : 0);
		for (const [row, key] of keys.entries()) {
			const at = STRIDE * cellOfLeaf[Math.floor(key / count)]! + MOMENTS;
			const page = pages[key % count]!;
			moments.set(page.subarray(at, at + U_MOMENT_STRIDE), row * U_MOMENT_STRIDE);
			if (input.spectrum)
				bands.set(
					page.subarray(at + U_MOMENT_STRIDE, at + U_MOMENT_STRIDE + U_BAND_STRIDE),
					row * U_BAND_STRIDE,
				);
		}
		return (rows = { keys, moments, bands });
	};
	const table: UReceiverTable = withLate(
		{
			...plain,
			...(input.spectrum
				? { spectrum: withLate(input.spectrum, late, { bands: () => read().bands }) }
				: {}),
		},
		late,
		{ momentKeys: () => read().keys, moments: () => read().moments },
	);
	return keepLateRows(table, (leaf, source) => {
		const cell = cellOfLeaf[leaf]!;
		const row = cell < 0 ? null : late.cell(cell).get(plain.sourceIds[source]!)!;
		// Only what a table would have a row for: some light came.
		return row && row[MOMENTS + 3]! > 0 ? row.subarray(MOMENTS, SHOWN) : null;
	});
}

/** Where the kept light of a gathered source is, for the solver. */
export function gatheredPartsOf(
	planes: GatheredPlanes,
	source: number,
	samples: { readonly direct: number; readonly reflected: number },
	/** Eye paths sample its direct light for themselves: only what a mirror sent is the cells' own. */
	seen: boolean,
): GatheredParts | null {
	const { buffer, cells } = planes;
	const { from, count, quantum } = planes.at[source]!;
	if (count === 0) return null;
	const part = (at: number, replicates: number, samples: number) => ({
		buffer,
		at: from + at * cells,
		quantum,
		counts: new Array<number>(replicates).fill(samples),
		power: false,
	});
	const own = seen ? samples.reflected : samples.direct;
	return {
		direct: part(GATHERED_PLANE.direct, GATHER_BATCHES, samples.direct),
		reflected: samples.reflected
			? part(GATHERED_PLANE.reflected, GATHER_BATCHES, samples.reflected)
			: null,
		moments: own ? part(GATHERED_PLANE.moments, 1, GATHER_BATCHES * own) : null,
		shown: seen ? part(GATHERED_PLANE.shown, 1, GATHER_BATCHES * samples.direct) : null,
		seen,
		...(planes.provenanceOf ? { provenance: planes.provenanceOf(source) } : {}),
	};
}
