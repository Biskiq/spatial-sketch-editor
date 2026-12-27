/**
 * G4 Stage 6b WS8 · production collection of incident light on U receivers.
 *
 * Folds the committed forward deposits of every accepted U leaf into the exact
 * statistics of `u-receiver-table`. Rows are made only where light lands, and
 * they live in fixed pages, so growth never copies what is already held.
 */
import { drainSteps } from '../optics/cooperative';
import type { Vec3 } from '../atmosphere/types';
import { tangentFrame } from '../emitters/sampling';
import { toLocal } from '../transport/context';
import { encodeCanonicalTuple } from './contract';
import type { BoundIncidentDeposit } from './incident-history';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { leafPatchKeyOf, plainDataAccountedBytes, type ReceiverMesh } from './receiver-coverage';
import {
	classifyProductionReceiverFamily,
	productionReceiverDescriptor,
} from './receiver-families';
import { prepareResponse, type PreparedResponse } from './matte-response';
import { responseDescriptorKey, type Dir } from './response-eval';
import { hashString128 } from './measure-stage';
import type { SurfaceShading } from '../optics/types';
import { lateTableOf, type LateSolve } from './resident-solve';
import { createUReceiverStore, type UReceiverStore } from './u-receiver';
import {
	U_BAND_STRIDE,
	U_DEPOSIT_STRIDE,
	U_MOMENT_STRIDE,
	uReceiverTableBytes,
} from './u-receiver-table';
import {
	NODE_BAND,
	SPECTRAL_BUNDLE_LANES,
	WAVELENGTH_NODES,
	spectralBundlePower,
	spectralBundleStride,
} from './wavelength-lanes';

export type ProductionUSpectralMode = 'spectral-first' | 'rgb-control';

export type ProductionUCollectorInput = {
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
	readonly spectralMode: ProductionUSpectralMode;
	readonly sourceIds: readonly string[];
	readonly basisKey: string;
	readonly snapshotKey: string;
	readonly partitionGeneration: string;
	readonly sourcesKey: string;
	/**
	 * Keep the light's spectrum too, and Q leaves beside the U ones: an eye path behind
	 * dispersive glass carries one wavelength and cannot read an RGB sum. Spectral-first only.
	 */
	readonly keepSpectrum?: boolean;
	/** Ask for `bytes` in all; a refusal withholds U light with a stated reason. */
	readonly reserve?: (bytes: number) => boolean;
};

export type ProductionUStoreOutcome = {
	readonly store: UReceiverStore | null;
	readonly withheldReason: string | null;
	/** U leaves the store answers for, lit or not. */
	readonly entries: number;
	/** Incident deposits folded in. */
	readonly events: number;
	readonly bytes: number;
};

/** A reconstruction of one value per cell of the mesh; a constant stays constant. */
export type UFieldSmoother = {
	/** Cells in the order of `smooth`'s values. */
	readonly cellIds: readonly string[];
	/** Reconstructs lanes and hands each over once, in any order; `false` when a solve failed. */
	smooth(
		lanes: readonly UFieldLane[],
		take: (lane: number, values: ArrayLike<number>) => void,
	): Generator<void, boolean, void>;
};

/** One value of every row of a source. */
export type UFieldLane = {
	readonly sourceId: string;
	readonly signed: boolean;
	/** The raw density of every cell. */
	density(): Float64Array;
	/** Which value of the source it is. */
	readonly name: string;
	/** It ends in single precision. */
	readonly single: boolean;
};

type CollectedRoot = {
	readonly closedRoot: {
		readonly deposits: readonly KeptDeposit[];
	} | null;
};

/** What of a deposit is collected. */
export type KeptDeposit = Pick<
	BoundIncidentDeposit,
	'leafId' | 'sourceId' | 'payload' | 'incomingDirection'
> & { readonly address: Pick<BoundIncidentDeposit['address'], 'shadingNormal'> };

export type ProductionUCollector = {
	readonly active: boolean;
	/** Which response a cell's moments hold; −1 for a cell that has none. */
	responseOf(cellId: string): number;
	/** Supported U receiver leaf count, including leaves with no deposits. */
	readonly entryCount: number;
	/** Diffuse leaves whose material has no accepted family. */
	readonly withheldLeafCount: number;
	/** Bytes held now. */
	readonly bytes: number;
	/** Give up for lack of memory: free every row and withhold U light from here on. */
	abandon(): void;
	collect(root: CollectedRoot): void;
	/** One sample of light gathered at a receiver, as spectral irradiance on its cell. */
	collectGathered(deposit: GatheredDeposit): void;
	/** Pre-reduced separable gathered moments + bands for one lit cell (from single-writer GPU gather). */
	collectGatheredMoments(deposit: GatheredMomentsDeposit): void;
	/** Pre-reduced separable photon moments + bands for one lit cell (from GPU-resident photons). */
	collectTracedMoments(deposit: GatheredMomentsDeposit): void;
	/** Take back all photons of a source, to collect them again from its first root. */
	forgetTraced(sourceId: string): void;
	/** One extensive deposit from the conditional planar integrator (`planar-integrator.ts`). */
	collectPlanar(deposit: KeptDeposit): void;
	/**
	 * Build the store of everything collected so far; pauses between rows. The `last` build
	 * frees the rows as it reads them, and nothing can be collected after it.
	 */
	buildSteps(input: {
		readonly totalRootsBySource: Readonly<Record<string, number>>;
		readonly last?: boolean;
		/** Samples gathered on every cell, for the sources that gather. */
		readonly gatheredSamples?: Readonly<Record<string, number>>;
		/** Total draws (replicates × drawsPerReplicate) per source for `collectPlanar`. */
		readonly planarDraws?: Readonly<Record<string, number>>;
		readonly smoother?: UFieldSmoother;
		/**
		 * Reconstruct the wavelength bands too. Only a view through dispersive glass reads them,
		 * and they are nine tenths of the work, so a provisional table keeps the raw estimate.
		 */
		readonly smoothBands?: boolean;
		/** Told the most bytes the rows and the new table will hold together; may refuse. */
		readonly charge?: (peakBytes: number) => boolean;
	}): Generator<void, ProductionUStoreOutcome, void>;
	/**
	 * Of light whose other rows are on the GPU: what was collected here of a source, at the cells of the
	 * field. `null` when it is not of the kind that adds up there.
	 */
	collectedOf(input: {
		readonly sourceId: string;
		readonly roots: number;
		readonly planarDraws: number;
		readonly cellOf: (leafId: string) => number;
	}): CollectedMoments | null;
	/** The store of light that is on the GPU. The `last` one closes the collector. */
	lateStore(input: {
		readonly late: LateSolve;
		readonly cellOf: (leafId: string) => number;
		readonly last: boolean;
	}): ProductionUStoreOutcome;
};

/** Moments that were collected here, as densities, for whoever has all the others. */
export type CollectedMoments = { readonly cells: Uint32Array; readonly values: Float64Array };

export type GatheredDeposit = Pick<
	BoundIncidentDeposit,
	'leafId' | 'sourceId' | 'payload' | 'incomingDirection'
> & { readonly shadingNormal: Vec3 };

export type GatheredMomentsDeposit = {
	readonly leafId: string;
	readonly sourceId: string;
	/** `[momR, momG, momB, power]` summed over all gathered samples of this cell. */
	readonly moments: readonly [number, number, number, number];
	/** Optional 36-float (`U_BAND_STRIDE`) band projection summed over all gathered samples. */
	readonly bands?: ArrayLike<number> | null;
};

const FRAME_GENERATION = 'production-frame-v1' as const;
const ROWS_PER_PAGE = 1024;
const BUILD_STEP_ROWS = 512;
/** Share of the brightest cell below which the far tail of a reconstruction is dropped. */
const DARK = 1e-9;
/** Map entry and bucket share of one leaf index. */
const LEAF_INDEX_BYTES = 40;

const withheldOutcome = (reason: string, entries: number, events: number) => ({
	store: null,
	withheldReason: reason,
	entries,
	events,
	bytes: 0,
});

type RowValues = Float64Array | Float32Array;

/** Rows of `stride` values in fixed pages. */
class RowPages<T extends RowValues> {
	readonly #stride: number;
	readonly #pages: T[] = [];
	readonly #make: { new (length: number): T; readonly BYTES_PER_ELEMENT: number };
	readonly #grow: (bytes: number) => boolean;
	rows = 0;

	constructor(
		make: { new (length: number): T; readonly BYTES_PER_ELEMENT: number },
		stride: number,
		grow: (bytes: number) => boolean,
	) {
		this.#make = make;
		this.#stride = stride;
		this.#grow = grow;
	}

	get bytes(): number {
		return this.#pages.length * ROWS_PER_PAGE * this.#stride * this.#make.BYTES_PER_ELEMENT;
	}

	/** A new zero row, or −1 when the page was refused. */
	add(): number {
		if (this.rows === this.#pages.length * ROWS_PER_PAGE) {
			const values = ROWS_PER_PAGE * this.#stride;
			if (!this.#grow(values * this.#make.BYTES_PER_ELEMENT)) return -1;
			this.#pages.push(new this.#make(values));
		}
		return this.rows++;
	}

	clear(): void {
		this.#pages.length = 0;
		this.rows = 0;
	}

	/** Keep only `rows`, which are in rising order, and move them up. */
	keep(rows: readonly number[]): void {
		for (const [to, from] of rows.entries())
			if (to !== from) {
				const at = this.offset(from);
				this.page(to).set(this.page(from).subarray(at, at + this.#stride), this.offset(to));
			}
		this.rows = rows.length;
		this.#pages.length = Math.ceil(rows.length / ROWS_PER_PAGE);
		// A row is zero until something is added to it.
		if (this.rows % ROWS_PER_PAGE) this.page(this.rows).fill(0, this.offset(this.rows));
	}

	page(row: number): T {
		return this.#pages[Math.floor(row / ROWS_PER_PAGE)]!;
	}

	offset(row: number): number {
		return (row % ROWS_PER_PAGE) * this.#stride;
	}
}

/**
 * Build a collector over actual forward deposits. The collector is inactive
 * (zero forward overhead) when the receiver mesh has no accepted U leaf.
 */
export function createProductionUCollector(input: ProductionUCollectorInput): ProductionUCollector {
	return drainSteps(createProductionUCollectorSteps(input));
}

/** Cells looked at between two pauses. */
const LEAF_STEP = 1024;

/** `createProductionUCollector`, paused between groups of cells and between responses. */
export function* createProductionUCollectorSteps(
	input: ProductionUCollectorInput,
): Generator<void, ProductionUCollector, void> {
	let looked = 0;
	const keepSpectrum = input.keepSpectrum === true && input.spectralMode === 'spectral-first';
	const materialByPatchKey = new Map(
		input.bindings.map((binding) => [binding.patchKey, binding.material] as const),
	);
	const leaves: {
		leafId: string;
		materialId: string;
		side: 'front' | 'back';
	}[] = [];
	let withheldLeafCount = 0;
	const familyByMaterial = new Map<
		string,
		ReturnType<typeof classifyProductionReceiverFamily> | 'withheld'
	>();
	for (const cell of input.mesh.cells) {
		if (++looked % LEAF_STEP === 0) yield;
		if (!cell.isLeaf) continue;
		const materialId = materialByPatchKey.get(leafPatchKeyOf(input.leafPatchKeys, cell) ?? '');
		// A leaf nobody can name a material for would refuse every path that reaches it.
		if (materialId === undefined) {
			withheldLeafCount += 1;
			continue;
		}
		const shading = input.shadingByMaterialId.get(materialId);
		if (!shading) continue;
		let family = familyByMaterial.get(materialId);
		if (family === undefined) {
			family = classifyProductionReceiverFamily(shading);
			if (!family && shading.rho.some((value) => value > 0)) family = 'withheld';
			familyByMaterial.set(materialId, family);
		}
		if (family === 'withheld') withheldLeafCount += 1;
		else if (family?.class === 'U' || (family && keepSpectrum))
			leaves.push({
				leafId: cell.cellId,
				materialId,
				side: cell.side === 'back' ? 'back' : 'front',
			});
	}
	yield;
	leaves.sort((a, b) => (a.leafId < b.leafId ? -1 : a.leafId > b.leafId ? 1 : 0));

	yield;

	const active = leaves.length > 0;
	const materialGeneration = `production-u-material:${hashString128(
		encodeCanonicalTuple([
			'g4-ws8-u-material/v2',
			input.spectralMode,
			FRAME_GENERATION,
			[...new Set(leaves.map((leaf) => leaf.materialId))]
				.sort()
				.map((id) => [id, input.shadingByMaterialId.get(id)!]),
		]),
	)}`;

	const responses: PreparedResponse[] = [];
	const responseIndex = new Map<string, number>();
	const leafResponse = new Uint16Array(leaves.length);
	const leafIndex = new Map<string, number>();
	for (const [index, leaf] of leaves.entries()) {
		if (index % LEAF_STEP === LEAF_STEP - 1) yield;
		const key = `${leaf.side}:${leaf.materialId}`;
		let response = responseIndex.get(key);
		if (response === undefined) {
			response = responses.length;
			responseIndex.set(key, response);
			yield;
			responses.push(
				prepareResponse(
					productionReceiverDescriptor({
						id: `production-u-${hashString128(leaf.materialId)}-${leaf.side}`,
						shading: input.shadingByMaterialId.get(leaf.materialId)!,
						spectral: input.spectralMode,
						materialGeneration,
						frameGeneration: FRAME_GENERATION,
						side: leaf.side,
						explicit: true,
					}),
					input.spectralMode,
				),
			);
		}
		leafResponse[index] = response;
		leafIndex.set(leaf.leafId, index);
	}
	yield;
	const leafIds = Object.freeze(leaves.map((leaf) => leaf.leafId));
	const areas = new Float64Array(leaves.length);
	for (const cell of input.mesh.cells) {
		if (++looked % LEAF_STEP === 0) yield;
		const index = cell.isLeaf ? leafIndex.get(cell.cellId) : undefined;
		if (index !== undefined) areas[index] = cell.coveredAreaM2;
	}

	const identity = {
		snapshotKey: input.snapshotKey,
		partitionGeneration: input.partitionGeneration,
		fieldGeneration: `production-u-field:${hashString128(
			encodeCanonicalTuple([
				'g4-ws8-u-field/v4',
				keepSpectrum,
				input.snapshotKey,
				input.partitionGeneration,
				input.basisKey,
				input.sourcesKey,
				input.spectralMode,
			]),
		)}`,
		responseGeneration: `production-u-response:${hashString128(
			encodeCanonicalTuple([
				'g4-ws8-u-response/v2',
				responses.map((response) => responseDescriptorKey(response.descriptor)).sort(),
			]),
		)}`,
		materialGeneration,
		frameGeneration: FRAME_GENERATION,
	};

	const sourceIndex = new Map(input.sourceIds.map((id, index) => [id, index] as const));
	const sourceCount = input.sourceIds.length;
	let bytes = active
		? leaves.length * (LEAF_INDEX_BYTES + 8 + 2) + responses.length * WAVELENGTH_NODES * 24
		: 0;
	let withheld: string | null = null;
	const grow = (more: number): boolean => {
		if (input.reserve && !input.reserve(bytes + more)) return false;
		bytes += more;
		return true;
	};
	if (active && input.reserve && !input.reserve(bytes)) withheld = 'u-store-capacity';
	/** Photons and gathered samples are averaged over different counts, so each keeps its rows. */
	const rowSet = () => ({
		// `leaf·sources + source` → row. Sparse: most cells of a room never see a caustic.
		rowOf: new Map<number, number>(),
		moments: new RowPages(Float64Array, U_MOMENT_STRIDE, grow),
		deposits: new RowPages(Float64Array, U_DEPOSIT_STRIDE + 1, grow),
		// Same rows as `moments`, and as `deposits`: first node, lanes, then the weights.
		// Single precision, like the table they become: a cell sums a few thousand deposits at most.
		bands: new RowPages(Float32Array, U_BAND_STRIDE, grow),
		lanes: new RowPages(Float32Array, 2 + SPECTRAL_BUNDLE_LANES, grow),
	});
	type RowSet = ReturnType<typeof rowSet>;
	const traced = rowSet();
	const gathered = rowSet();
	const planar = rowSet();
	const sets = [traced, gathered, planar] as const;
	let closed = false;
	let events = 0;
	const tracedEvents = new Float64Array(sourceCount);

	/** The moment row of `key`, made on first use, or −1 when memory was refused. */
	const momentRow = ({ rowOf, moments, bands }: RowSet, key: number): number => {
		const known = rowOf.get(key);
		if (known !== undefined) return known;
		const row =
			rowOf.size % ROWS_PER_PAGE === 0 && !grow(ROWS_PER_PAGE * LEAF_INDEX_BYTES)
				? -1
				: moments.add();
		if (row < 0 || (keepSpectrum && bands.add() < 0)) return -1;
		rowOf.set(key, row);
		return row;
	};

	/** Power of a deposit, or a reason why this light cannot be stored. */
	const powerOf = (deposit: Pick<BoundIncidentDeposit, 'payload'>): number | string => {
		const { payload } = deposit;
		if (input.spectralMode === 'spectral-first')
			return payload.kind === 'spectral-bundle'
				? spectralBundlePower(payload)
				: 'u-store-payload-mode-mismatch';
		if (payload.kind !== 'rgb-control') return 'u-store-payload-mode-mismatch';
		// Working linear RGB is never turned into an invented calibrated power.
		return payload.power ? payload.power.value : 'u-store-independent-power-unavailable';
	};

	const termSum = (
		{ payload }: Pick<BoundIncidentDeposit, 'payload'>,
		factors: Float64Array,
		scale: number,
		out: number[] | Float64Array,
		to: number,
	): void => {
		if (payload.kind === 'spectral-bundle') {
			const stride = spectralBundleStride(payload) * 3;
			for (let j = 0, at = payload.firstNode * 3; j < payload.weights.length; j++, at += stride) {
				const weight = payload.weights[j]! * scale;
				out[to]! += weight * factors[at]!;
				out[to + 1]! += weight * factors[at + 1]!;
				out[to + 2]! += weight * factors[at + 2]!;
			}
		} else if (payload.kind === 'rgb-control')
			for (let c = 0; c < 3; c++) out[to + c]! += payload.linearRgb[c]! * factors[c]! * scale;
	};

	/** Bands of one deposit. Summed here first: single precision then rounds once, not per lane. */
	const bandScratch = new Float64Array(U_BAND_STRIDE);
	const bandSum = (
		{ payload }: Pick<BoundIncidentDeposit, 'payload'>,
		factors: Float64Array,
		scale: number,
		out: Float32Array,
		to: number,
	): void => {
		if (payload.kind !== 'spectral-bundle') return;
		const stride = spectralBundleStride(payload);
		bandScratch.fill(0);
		for (let j = 0, node = payload.firstNode; j < payload.weights.length; j++, node += stride) {
			const weight = payload.weights[j]! * scale;
			const at = NODE_BAND[node]! * 3;
			for (let c = 0; c < 3; c++) bandScratch[at + c]! += weight * factors[node * 3 + c]!;
		}
		for (let k = 0; k < U_BAND_STRIDE; k++)
			if (bandScratch[k] !== 0) out[to + k]! += bandScratch[k]!;
	};

	const collect = (root: CollectedRoot): void => {
		if (closed) throw new Error('The U collector is closed after its last build.');
		if (!active || withheld) return;
		for (const deposit of root.closedRoot?.deposits ?? []) {
			add(traced, deposit, deposit.address.shadingNormal);
			if (!withheld) continue;
			dropRows();
			return;
		}
	};

	const collectGathered = (deposit: GatheredDeposit): void => {
		if (closed) throw new Error('The U collector is closed after its last build.');
		if (!active || withheld) return;
		// It was gathered over the front of this very cell, so from behind it cannot be this cell's.
		const [d, n] = [deposit.incomingDirection, deposit.shadingNormal];
		if (d[0] * n[0] + d[1] * n[1] + d[2] * n[2] < -1e-6) withheld = 'u-store-gathered-from-behind';
		else add(gathered, deposit, deposit.shadingNormal);
		if (withheld) dropRows();
	};

	const addMoments = (set: RowSet, deposit: GatheredMomentsDeposit): void => {
		if (closed) throw new Error('The U collector is closed after its last build.');
		if (!active || withheld) return;
		const leaf = leafIndex.get(deposit.leafId);
		if (leaf === undefined) return;
		const source = sourceIndex.get(deposit.sourceId);
		if (source === undefined) {
			withheld = 'u-store-source-unknown';
			dropRows();
			return;
		}
		if (!(deposit.moments[3] > 0)) return;
		const response = responses[leafResponse[leaf]!]!;
		if (!response.separable) {
			withheld = 'u-store-nonseparable-moments';
			dropRows();
			return;
		}
		const key = leaf * sourceCount + source;
		const row = momentRow(set, key);
		if (row < 0) {
			withheld = 'u-store-capacity';
			dropRows();
			return;
		}
		events += 1;
		if (set === traced) tracedEvents[source]! += 1;
		const page = set.moments.page(row);
		const at = set.moments.offset(row);
		page[at]! += deposit.moments[0];
		page[at + 1]! += deposit.moments[1];
		page[at + 2]! += deposit.moments[2];
		page[at + 3]! += deposit.moments[3];
		if (keepSpectrum && deposit.bands) {
			const bPage = set.bands.page(row);
			const bAt = set.bands.offset(row);
			for (let k = 0; k < U_BAND_STRIDE; k++) bPage[bAt + k]! += deposit.bands[k]!;
		}
	};

	const collectGatheredMoments = (deposit: GatheredMomentsDeposit): void =>
		addMoments(gathered, deposit);

	const collectTracedMoments = (deposit: GatheredMomentsDeposit): void =>
		addMoments(traced, deposit);

	const forgetTraced = (sourceId: string): void => {
		if (closed) throw new Error('The U collector is closed after its last build.');
		const source = sourceIndex.get(sourceId);
		if (!active || withheld || source === undefined) return;
		const { rowOf, moments, deposits, bands, lanes } = traced;
		const indexBytes = () =>
			Math.ceil(rowOf.size / ROWS_PER_PAGE) * ROWS_PER_PAGE * LEAF_INDEX_BYTES;
		const pages = [moments, bands, deposits, lanes];
		const held = () => indexBytes() + pages.reduce((sum, rows) => sum + rows.bytes, 0);
		const before = held();
		// Rows are numbered in the order their cells were first lit, which is the order of the map.
		const lit = [...rowOf].filter(([key]) => key % sourceCount !== source);
		rowOf.clear();
		for (const [row, [key]] of lit.entries()) rowOf.set(key, row);
		moments.keep(lit.map(([, row]) => row));
		const single: number[] = [];
		for (let row = 0; row < deposits.rows; row++)
			if (deposits.page(row)[deposits.offset(row)]! % sourceCount !== source) single.push(row);
		deposits.keep(single);
		if (keepSpectrum) {
			bands.keep(lit.map(([, row]) => row));
			lanes.keep(single);
		}
		bytes -= before - held();
		events -= tracedEvents[source]!;
		tracedEvents[source] = 0;
	};

	const collectPlanar = (deposit: KeptDeposit): void => {
		if (closed) throw new Error('The U collector is closed after its last build.');
		if (!active || withheld) return;
		add(planar, deposit, deposit.address.shadingNormal);
		if (withheld) dropRows();
	};

	/** Partial light is never published, so nothing collected is worth its bytes. */
	const dropRows = (): void => {
		for (const set of sets)
			for (const rows of [set.rowOf, set.moments, set.deposits, set.bands, set.lanes]) rows.clear();
		bytes = 0;
	};

	const add = (
		set: RowSet,
		deposit: Omit<GatheredDeposit, 'shadingNormal'>,
		normal: readonly number[],
	): void => {
		const leaf = leafIndex.get(deposit.leafId);
		if (leaf === undefined) return;
		const source = sourceIndex.get(deposit.sourceId);
		if (source === undefined) {
			withheld = 'u-store-source-unknown';
			return;
		}
		const power = powerOf(deposit);
		if (typeof power === 'string') {
			withheld = power;
			return;
		}
		const ns: Vec3 = [normal[0]!, normal[1]!, normal[2]!];
		const [tx, bx] = tangentFrame(ns);
		const local = toLocal(deposit.incomingDirection, tx, bx, ns);
		const norm = Math.hypot(local[0], local[1], local[2]);
		// Bent normals can put an arrival below the shading horizon, where the response is zero.
		if (!(local[2] > 1e-12 * norm) || !(power > 0)) return;
		const wi: Dir = [local[0] / norm, local[1] / norm, local[2] / norm];
		const key = leaf * sourceCount + source;
		const response = responses[leafResponse[leaf]!]!;
		events += 1;
		if (set === traced) tracedEvents[source]! += 1;
		if (response.separable) {
			const row = momentRow(set, key);
			if (row < 0) {
				withheld = 'u-store-capacity';
				return;
			}
			// The Lambert term holds its own 1/π.
			const into =
				response.descriptor.family === 'lambert-uncoupled'
					? 1
					: response.kernel.material.incidentFactor(wi) / Math.PI;
			const { moments, bands } = set;
			const page = moments.page(row);
			const at = moments.offset(row);
			termSum(deposit, response.terms[0]!, into, page, at);
			page[at + 3]! += power;
			if (keepSpectrum)
				bandSum(deposit, response.terms[0]!, into, bands.page(row), bands.offset(row));
			return;
		}
		const { payload } = deposit;
		if (
			keepSpectrum &&
			payload.kind === 'spectral-bundle' &&
			payload.laneCount !== SPECTRAL_BUNDLE_LANES
		) {
			withheld = 'u-store-lane-count';
			return;
		}
		const { deposits, lanes } = set;
		const row = deposits.add();
		if (row < 0 || (keepSpectrum && lanes.add() < 0)) {
			withheld = 'u-store-capacity';
			return;
		}
		const sums = [0, 0, 0, 0, 0, 0];
		for (let t = 0; t < response.terms.length; t++)
			termSum(deposit, response.terms[t]!, 1, sums, t * 3);
		deposits.page(row).set([key, ...wi, power, ...sums], deposits.offset(row));
		if (keepSpectrum && payload.kind === 'spectral-bundle')
			lanes
				.page(row)
				.set([payload.firstNode, payload.weights.length, ...payload.weights], lanes.offset(row));
	};

	/** Free pages that the last build has read. */
	const free = (pages: { readonly bytes: number; clear(): void }): void => {
		bytes -= pages.bytes;
		pages.clear();
	};

	function* buildSteps({
		totalRootsBySource,
		last = false,
		gatheredSamples = {},
		planarDraws = {},
		smoother,
		smoothBands = true,
		charge,
	}: Parameters<ProductionUCollector['buildSteps']>[0]): Generator<
		void,
		ProductionUStoreOutcome,
		void
	> {
		closed ||= last;
		if (!active)
			return {
				store: null,
				withheldReason: null,
				entries: 0,
				events: 0,
				bytes: 0,
			};
		if (withheld) return withheldOutcome(withheld, leaves.length, events);
		const roots = input.sourceIds.map((id) => totalRootsBySource[id] ?? 0);
		if (!roots.every((count) => Number.isInteger(count) && count > 1))
			return withheldOutcome('u-store-source-roots-unavailable', leaves.length, events);
		const samples = input.sourceIds.map((id) => gatheredSamples[id] ?? 0);
		const pDraws = input.sourceIds.map((id) => planarDraws[id] ?? 0);
		/** Turns the sum of a row into the mean light of its cell. */
		const scaleOf = (set: RowSet, key: number): number =>
			set === traced
				? 1 / (areas[Math.floor(key / sourceCount)]! * roots[key % sourceCount]!)
				: set === planar
					? 1 / (areas[Math.floor(key / sourceCount)]! * pDraws[key % sourceCount]!)
					: 1 / samples[key % sourceCount]!;
		if ([...gathered.rowOf.keys()].some((key) => !(samples[key % sourceCount]! > 0)))
			return withheldOutcome('u-store-gathered-samples-unavailable', leaves.length, events);
		if ([...planar.rowOf.keys()].some((key) => !(pDraws[key % sourceCount]! > 0)))
			return withheldOutcome('u-store-planar-draws-unavailable', leaves.length, events);
		yield;

		// Raw rows by source, with the cell each belongs to in the reconstruction's order.
		const cellCount = smoother ? smoother.cellIds.length : leaves.length;
		const cellOfLeaf = new Uint32Array(leaves.length);
		const leafOfCell = new Int32Array(cellCount).fill(-1);
		for (let cell = 0; cell < cellCount; cell++) {
			if (cell % LEAF_STEP === 0) yield;
			const leaf = smoother ? leafIndex.get(smoother.cellIds[cell]!) : cell;
			if (leaf === undefined) continue;
			cellOfLeaf[leaf] = cell;
			leafOfCell[cell] = leaf;
		}
		const rawRows: { set: RowSet; row: number; cell: number; scale: number }[][] =
			input.sourceIds.map(() => []);
		let seen = 0;
		for (const set of sets)
			for (const [key, row] of set.rowOf) {
				if (++seen % LEAF_STEP === 0) yield;
				rawRows[key % sourceCount]!.push({
					set,
					row,
					cell: cellOfLeaf[Math.floor(key / sourceCount)]!,
					scale: scaleOf(set, key),
				});
			}
		type Lane = {
			readonly source: number;
			readonly pages: (set: RowSet) => RowPages<Float64Array> | RowPages<Float32Array>;
			readonly component: number;
			readonly signed: boolean;
			readonly name: string;
			readonly single: boolean;
		};
		/** Reconstruct lanes and hand each over once, in any order. */
		function* solve(
			lanes: readonly Lane[],
			take: (lane: Lane, values: ArrayLike<number>) => void,
			reconstruct = true,
		): Generator<void, boolean, void> {
			const densityOf = ({ source, pages, component }: Lane) => {
				const density = new Float64Array(cellCount);
				for (const { set, row, cell, scale } of rawRows[source]!) {
					const from = pages(set);
					density[cell]! += from.page(row)[from.offset(row) + component]! * scale;
				}
				return density;
			};
			if (smoother && reconstruct)
				return yield* smoother.smooth(
					lanes.map((lane) => ({
						sourceId: input.sourceIds[lane.source]!,
						signed: lane.signed,
						density: () => densityOf(lane),
						name: lane.name,
						single: lane.single,
					})),
					(k, values) => take(lanes[k]!, values),
				);
			for (const lane of lanes) {
				yield;
				take(lane, densityOf(lane));
			}
			return true;
		}
		const failed = () => withheldOutcome('u-store-reconstruction-failed', leaves.length, events);

		// Power decides which cells have a row. It is never negative and bounds the other values.
		const lit: { cells: Uint32Array; power: Float64Array }[] = [];
		const powers = input.sourceIds.map((_, source) => ({
			source,
			pages: (set: RowSet) => set.moments,
			component: 3,
			signed: false,
			name: 'power',
			single: false,
		}));
		const solvedPowers = yield* solve(powers, ({ source }, density) => {
			let peak = 0;
			for (let cell = 0; cell < cellCount; cell++) peak = Math.max(peak, density[cell]!);
			const cells: number[] = [];
			for (let cell = 0; cell < cellCount; cell++)
				if (leafOfCell[cell]! >= 0 && density[cell]! > DARK * peak) cells.push(cell);
			lit[source] = {
				cells: Uint32Array.from(cells),
				power: Float64Array.from(cells, (cell) => density[cell]!),
			};
		});
		if (!solvedPowers) return failed();
		yield;
		const momentKeys = new Uint32Array(lit.reduce((sum, { cells }) => sum + cells.length, 0));
		let filled = 0;
		for (const [source, { cells }] of lit.entries())
			for (const cell of cells) momentKeys[filled++] = leafOfCell[cell]! * sourceCount + source;
		momentKeys.sort();
		yield;
		const rowOfKey = new Map<number, number>();
		for (let i = 0; i < momentKeys.length; i++) {
			if (i % LEAF_STEP === 0) yield;
			rowOfKey.set(momentKeys[i]!, i);
		}
		const targets = lit.map(({ cells }, source) =>
			Uint32Array.from(cells, (cell) => rowOfKey.get(leafOfCell[cell]! * sourceCount + source)!),
		);
		rowOfKey.clear();
		yield;

		const depositRows = sets.reduce((sum, set) => sum + set.deposits.rows, 0);
		const table = {
			moments: momentKeys.length * (U_MOMENT_STRIDE * 8 + 4),
			bands: keepSpectrum ? momentKeys.length * U_BAND_STRIDE * 4 : 0,
			// The sort order, then the rows; keys and starts are at most one a row.
			deposits: depositRows * (8 + 8 + U_DEPOSIT_STRIDE * 8),
			lanes: keepSpectrum ? depositRows * (3 + SPECTRAL_BUNDLE_LANES * 4) : 0,
		};
		const momentPages = sets.reduce((sum, set) => sum + set.moments.bytes, 0);
		const bandPages = sets.reduce((sum, set) => sum + set.bands.bytes, 0);
		const sheen = table.deposits + table.lanes;
		// The last build frees the pages of the moments, then of the bands, as it reads them.
		const buildPeak = last
			? Math.max(
					bytes + table.moments,
					bytes - momentPages + table.moments + table.bands,
					bytes - momentPages - bandPages + table.moments + table.bands + sheen,
				)
			: bytes + table.moments + table.bands + sheen;
		if (charge && !charge(buildPeak))
			return withheldOutcome('u-store-capacity', leaves.length, events);

		/** The lanes of `count` values a row, of every source that lights something. */
		const lanesOf = (pages: Lane['pages'], count: number, single: boolean): Lane[] =>
			lit.flatMap(({ cells }, source) =>
				cells.length === 0
					? []
					: Array.from({ length: count }, (_, component) => ({
							source,
							pages,
							component,
							signed: true,
							name: `${single ? 'band' : 'moment'}${component}`,
							single,
						})),
			);
		const keep =
			(into: Float64Array | Float32Array, stride: number) =>
			({ source, component }: Lane, density: ArrayLike<number>) => {
				const { cells } = lit[source]!;
				const rows = targets[source]!;
				for (let i = 0; i < rows.length; i++)
					into[rows[i]! * stride + component] = density[cells[i]!]!;
			};
		const values = new Float64Array(momentKeys.length * U_MOMENT_STRIDE);
		for (const [source, { power }] of lit.entries()) {
			const rows = targets[source]!;
			for (let i = 0; i < rows.length; i++) values[rows[i]! * U_MOMENT_STRIDE + 3] = power[i]!;
		}
		const moments = lanesOf((set) => set.moments, 3, false);
		if (!(yield* solve(moments, keep(values, U_MOMENT_STRIDE)))) return failed();
		if (last) for (const set of sets) free(set.moments);
		const split = new Float32Array(keepSpectrum ? momentKeys.length * U_BAND_STRIDE : 0);
		const bands = keepSpectrum ? lanesOf((set) => set.bands, U_BAND_STRIDE, true) : [];
		if (!(yield* solve(bands, keep(split, U_BAND_STRIDE), smoothBands))) return failed();
		if (last)
			for (const { bands, rowOf } of sets) {
				free(bands);
				bytes -= Math.ceil(rowOf.size / ROWS_PER_PAGE) * ROWS_PER_PAGE * LEAF_INDEX_BYTES;
				rowOf.clear();
			}

		// A deposit is one direction, so a cell's deposits are listed and never averaged.
		const order: { set: RowSet; row: number; key: number }[] = [];
		for (const set of sets)
			for (let row = 0; row < set.deposits.rows; row++)
				order.push({ set, row, key: set.deposits.page(row)[set.deposits.offset(row)]! });
		order.sort((a, b) => a.key - b.key);
		yield;
		const depositKeys: number[] = [];
		const depositStarts: number[] = [];
		const depositValues = new Float64Array(order.length * U_DEPOSIT_STRIDE);
		const laneRows = keepSpectrum ? order.length : 0;
		const laneNodes = new Uint16Array(laneRows);
		const laneSizes = new Uint8Array(laneRows);
		const laneWeights = new Float32Array(laneRows * SPECTRAL_BUNDLE_LANES);
		for (let i = 0; i < order.length; i++) {
			if (i % BUILD_STEP_ROWS === 0) yield;
			const { set, row, key } = order[i]!;
			const page = set.deposits.page(row);
			const at = set.deposits.offset(row);
			if (depositKeys[depositKeys.length - 1] !== key) {
				depositKeys.push(key);
				depositStarts.push(i);
			}
			const scale = scaleOf(set, key);
			for (let c = 0; c < U_DEPOSIT_STRIDE; c++)
				depositValues[i * U_DEPOSIT_STRIDE + c] = page[at + 1 + c]! * (c < 3 ? 1 : scale);
			if (!keepSpectrum) continue;
			const from = set.lanes.page(row);
			const start = set.lanes.offset(row);
			laneNodes[i] = from[start]!;
			laneSizes[i] = from[start + 1]!;
			for (let j = 0; j < SPECTRAL_BUNDLE_LANES; j++)
				laneWeights[i * SPECTRAL_BUNDLE_LANES + j] = from[start + 2 + j]! * scale;
		}
		depositStarts.push(order.length);
		if (last)
			for (const set of sets) {
				free(set.deposits);
				free(set.lanes);
			}
		yield;
		try {
			const store = createUReceiverStore({
				contract: 'g4-u-receiver-store/v1',
				identity,
				entries: [],
				table: Object.freeze({
					responses: Object.freeze(responses.map((response) => response.descriptor)),
					sourceIds: Object.freeze([...input.sourceIds]),
					gains: Object.freeze(input.sourceIds.map(() => 1)),
					leafIds,
					leafResponse,
					momentKeys,
					moments: values,
					depositKeys: Uint32Array.from(depositKeys),
					depositStarts: Uint32Array.from(depositStarts),
					deposits: depositValues,
					events,
					...(keepSpectrum
						? {
								spectrum: Object.freeze({
									bands: split,
									laneCount: SPECTRAL_BUNDLE_LANES,
									laneNodes,
									laneSizes,
									laneWeights,
								}),
							}
						: {}),
				}),
			});
			return {
				store,
				withheldReason: null,
				entries: leaves.length,
				events,
				bytes: productionUStoreAccountedBytes(store),
			};
		} catch (error) {
			return withheldOutcome(
				`u-store-validation-failed:${error instanceof Error ? error.message : 'invalid'}`,
				leaves.length,
				events,
			);
		}
	}

	const collectedOf: ProductionUCollector['collectedOf'] = ({
		sourceId,
		roots,
		planarDraws,
		cellOf,
	}) => {
		const source = sourceIndex.get(sourceId);
		if (withheld || source === undefined || sets.some((set) => set.deposits.rows > 0)) return null;
		const stride = U_MOMENT_STRIDE + U_BAND_STRIDE;
		const rows = new Map<number, Float64Array>();
		for (const [set, count] of [
			[traced, roots],
			[planar, planarDraws],
		] as const)
			for (const [key, row] of set.rowOf) {
				if (key % sourceCount !== source) continue;
				const leaf = Math.floor(key / sourceCount);
				const cell = cellOf(leafIds[leaf]!);
				if (cell < 0 || !(count > 0)) return null;
				const scale = 1 / (areas[leaf]! * count);
				const into = rows.get(cell) ?? new Float64Array(stride);
				rows.set(cell, into);
				const [page, at] = [set.moments.page(row), set.moments.offset(row)];
				for (let k = 0; k < U_MOMENT_STRIDE; k++) into[k]! += page[at + k]! * scale;
				if (!keepSpectrum) continue;
				const [bands, from] = [set.bands.page(row), set.bands.offset(row)];
				for (let k = 0; k < U_BAND_STRIDE; k++)
					into[U_MOMENT_STRIDE + k]! += bands[from + k]! * scale;
			}
		const values = new Float64Array(rows.size * stride);
		for (const [i, own] of [...rows.values()].entries()) values.set(own, i * stride);
		return { cells: Uint32Array.from(rows.keys()), values };
	};

	const lateStore: ProductionUCollector['lateStore'] = ({ late, cellOf, last }) => {
		if (withheld) return withheldOutcome(withheld, leaves.length, events);
		if (last) {
			closed = true;
			dropRows();
		}
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity,
			entries: [],
			table: lateTableOf({
				late,
				plain: {
					responses: Object.freeze(responses.map((response) => response.descriptor)),
					sourceIds: Object.freeze([...input.sourceIds]),
					gains: Object.freeze(input.sourceIds.map(() => 1)),
					leafIds,
					leafResponse,
					depositKeys: new Uint32Array(),
					depositStarts: new Uint32Array(1),
					deposits: new Float64Array(),
					events,
				},
				cellOfLeaf: Int32Array.from(leafIds, cellOf),
				spectrum: keepSpectrum
					? {
							laneCount: SPECTRAL_BUNDLE_LANES,
							laneNodes: new Uint16Array(),
							laneSizes: new Uint8Array(),
							laneWeights: new Float32Array(),
						}
					: null,
			}),
		});
		return {
			store,
			withheldReason: null,
			entries: leaves.length,
			events,
			bytes: productionUStoreAccountedBytes(store),
		};
	};

	return {
		active,
		collectedOf,
		lateStore,
		responseOf(cellId) {
			const leaf = leafIndex.get(cellId);
			return leaf !== undefined && responses[leafResponse[leaf]!]!.separable
				? leafResponse[leaf]!
				: -1;
		},
		entryCount: leaves.length,
		withheldLeafCount,
		get bytes() {
			return bytes;
		},
		abandon() {
			withheld ??= 'u-store-capacity';
			dropRows();
		},
		collect,
		collectGathered,
		collectGatheredMoments,
		collectTracedMoments,
		forgetTraced,
		collectPlanar,
		buildSteps,
	};
}

/** Accounted bytes of a store for resource reports and resident charges. */
export function productionUStoreAccountedBytes(store: UReceiverStore | null): number {
	if (!store) return 0;
	const { table, ...plain } = store;
	if (!table) return plainDataAccountedBytes(plain);
	return (
		plainDataAccountedBytes(plain) +
		plainDataAccountedBytes(table.responses) +
		plainDataAccountedBytes(table.leafIds) +
		uReceiverTableBytes(table)
	);
}
