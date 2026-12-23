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
import {
	resolveDiffuseKernel,
	responseDescriptorKey,
	supportsSeparableMoments,
	type DiffuseKernel,
	type Dir,
} from './response-eval';
import type { ResponseDescriptor } from './response-types';
import { hashString128 } from './measure-stage';
import type { SurfaceShading } from '../optics/types';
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
	nodeWavelength,
	spectralBundlePower,
	spectralBundleStride,
	wavelengthTables,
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

type CollectedRoot = {
	readonly closedRoot: {
		readonly deposits: readonly BoundIncidentDeposit[];
	} | null;
};

export type ProductionUCollector = {
	readonly active: boolean;
	/** Supported U receiver leaf count, including leaves with no deposits. */
	readonly entryCount: number;
	/** Diffuse leaves whose material has no accepted family. */
	readonly withheldLeafCount: number;
	/** Bytes held now. */
	readonly bytes: number;
	/** Most bytes held while `buildSteps` runs, the collected rows included. */
	buildPeakBytes(last: boolean): number;
	/** Give up for lack of memory: free every row and withhold U light from here on. */
	abandon(): void;
	collect(root: CollectedRoot): void;
	/**
	 * Build the store of everything collected so far; pauses between rows. The `last` build
	 * frees the rows as it reads them, and nothing can be collected after it.
	 */
	buildSteps(input: {
		readonly totalRootsBySource: Readonly<Record<string, number>>;
		readonly last?: boolean;
	}): Generator<void, ProductionUStoreOutcome, void>;
};

const FRAME_GENERATION = 'production-frame-v1' as const;
const ROWS_PER_PAGE = 1024;
const BUILD_STEP_ROWS = 512;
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

	page(row: number): T {
		return this.#pages[Math.floor(row / ROWS_PER_PAGE)]!;
	}

	offset(row: number): number {
		return (row % ROWS_PER_PAGE) * this.#stride;
	}
}

/** One response, prepared so that a deposit costs one table lookup and one short sum. */
type PreparedResponse = {
	readonly descriptor: ResponseDescriptor;
	readonly separable: boolean;
	readonly kernel: DiffuseKernel;
	/** Per term: `c(λ)·w_k(λ)` at each wavelength node, or the RGB factor. */
	readonly terms: readonly Float64Array[];
};

function prepareResponse(
	descriptor: ResponseDescriptor,
	mode: ProductionUSpectralMode,
): PreparedResponse {
	const kernel = resolveDiffuseKernel(descriptor);
	const { dual } = wavelengthTables();
	return {
		descriptor,
		separable: supportsSeparableMoments(descriptor),
		kernel,
		terms: kernel.terms.map((term) => {
			if (mode === 'rgb-control') return Float64Array.from(term.rgbFactor);
			const values = new Float64Array(WAVELENGTH_NODES * 3);
			for (let node = 0; node < WAVELENGTH_NODES; node++) {
				const factor = term.spectralFactor(nodeWavelength(node));
				for (let c = 0; c < 3; c++) values[node * 3 + c] = factor * dual[node * 3 + c]!;
			}
			return values;
		}),
	};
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
				'g4-ws8-u-field/v3',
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
	// `leaf·sources + source` → row. Sparse: most cells of a room never see a caustic.
	const rowOf = new Map<number, number>();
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
	const moments = new RowPages(Float64Array, U_MOMENT_STRIDE, grow);
	const deposits = new RowPages(Float64Array, U_DEPOSIT_STRIDE + 1, grow);
	// Same rows as `moments`, and as `deposits`: first node, lanes, then the weights.
	// Single precision, like the table they become: a cell sums a few thousand deposits at most.
	const bands = new RowPages(Float32Array, U_BAND_STRIDE, grow);
	const lanes = new RowPages(Float32Array, 2 + SPECTRAL_BUNDLE_LANES, grow);
	let closed = false;
	let events = 0;

	/** This root's sums, one row per leaf it reached: a root is one sample, however often it lands. */
	const rootKeys: number[] = [];
	const rootValues: number[] = [];
	const rootBands: number[] = [];

	const flushRoot = (): void => {
		for (let i = 0; i < rootKeys.length; i++) {
			const key = rootKeys[i]!;
			let row = rowOf.get(key);
			if (row === undefined) {
				if (rowOf.size % ROWS_PER_PAGE === 0 && !grow(ROWS_PER_PAGE * LEAF_INDEX_BYTES))
					withheld = 'u-store-capacity';
				row = withheld ? -1 : moments.add();
				if (row < 0 || (keepSpectrum && bands.add() < 0)) {
					withheld ??= 'u-store-capacity';
					break;
				}
				rowOf.set(key, row);
			}
			const page = moments.page(row);
			const at = moments.offset(row);
			const r = rootValues[i * 4]!;
			const g = rootValues[i * 4 + 1]!;
			const b = rootValues[i * 4 + 2]!;
			page[at]! += r;
			page[at + 1]! += g;
			page[at + 2]! += b;
			page[at + 3]! += rootValues[i * 4 + 3]!;
			page[at + 4]! += r * r;
			page[at + 5]! += r * g;
			page[at + 6]! += r * b;
			page[at + 7]! += g * g;
			page[at + 8]! += g * b;
			page[at + 9]! += b * b;
			if (!keepSpectrum) continue;
			const split = bands.page(row);
			const to = bands.offset(row);
			for (let k = 0; k < U_BAND_STRIDE; k++) split[to + k]! += rootBands[i * U_BAND_STRIDE + k]!;
		}
		rootKeys.length = 0;
		rootValues.length = 0;
		rootBands.length = 0;
	};

	/** Power of a deposit, or a reason why this light cannot be stored. */
	const powerOf = (deposit: BoundIncidentDeposit): number | string => {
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
		{ payload }: BoundIncidentDeposit,
		factors: Float64Array,
		scale: number,
		out: number[],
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

	const bandSum = (
		{ payload }: BoundIncidentDeposit,
		factors: Float64Array,
		scale: number,
		to: number,
	): void => {
		if (payload.kind !== 'spectral-bundle') return;
		const stride = spectralBundleStride(payload);
		for (let j = 0, node = payload.firstNode; j < payload.weights.length; j++, node += stride) {
			const weight = payload.weights[j]! * scale;
			const at = to + NODE_BAND[node]! * 3;
			for (let c = 0; c < 3; c++) rootBands[at + c]! += weight * factors[node * 3 + c]!;
		}
	};

	const collect = (root: CollectedRoot): void => {
		if (closed) throw new Error('The U collector is closed after its last build.');
		if (!active || withheld) return;
		collectRoot(root);
		if (withheld) dropRows();
	};

	/** Partial light is never published, so nothing collected is worth its bytes. */
	const dropRows = (): void => {
		rowOf.clear();
		moments.clear();
		deposits.clear();
		bands.clear();
		lanes.clear();
		bytes = 0;
	};

	const collectRoot = ({ closedRoot }: CollectedRoot): void => {
		if (!closedRoot) return;
		for (const deposit of closedRoot.deposits) {
			const leaf = leafIndex.get(deposit.leafId);
			if (leaf === undefined) continue;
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
			const ns: Vec3 = [
				deposit.address.shadingNormal[0],
				deposit.address.shadingNormal[1],
				deposit.address.shadingNormal[2],
			];
			const [tx, bx] = tangentFrame(ns);
			const local = toLocal(deposit.incomingDirection, tx, bx, ns);
			const norm = Math.hypot(local[0], local[1], local[2]);
			// Bent normals can put an arrival below the shading horizon, where the response is zero.
			if (!(local[2] > 1e-12 * norm) || !(power > 0)) continue;
			const wi: Dir = [local[0] / norm, local[1] / norm, local[2] / norm];
			const key = leaf * sourceCount + source;
			const response = responses[leafResponse[leaf]!]!;
			events += 1;
			if (response.separable) {
				let slot = rootKeys.indexOf(key);
				if (slot < 0) {
					slot = rootKeys.length;
					rootKeys.push(key);
					rootValues.push(0, 0, 0, 0);
					if (keepSpectrum) for (let k = 0; k < U_BAND_STRIDE; k++) rootBands.push(0);
				}
				// The Lambert term holds its own 1/π.
				const into =
					response.descriptor.family === 'lambert-uncoupled'
						? 1
						: response.kernel.material.incidentFactor(wi) / Math.PI;
				termSum(deposit, response.terms[0]!, into, rootValues, slot * 4);
				if (keepSpectrum) bandSum(deposit, response.terms[0]!, into, slot * U_BAND_STRIDE);
				rootValues[slot * 4 + 3]! += power;
				continue;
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
		}
		flushRoot();
	};

	/** Bytes of the table's rows, by the pages they are read from. */
	const tableParts = () => ({
		moments: rowOf.size * (U_MOMENT_STRIDE * 8 + 4),
		bands: keepSpectrum ? rowOf.size * U_BAND_STRIDE * 4 : 0,
		// The sort order, then the rows; keys and starts are at most one a row.
		deposits: deposits.rows * (8 + 8 + U_DEPOSIT_STRIDE * 8),
		lanes: keepSpectrum ? deposits.rows * (3 + SPECTRAL_BUNDLE_LANES * 4) : 0,
	});

	const buildPeakBytes = (last: boolean): number => {
		if (!active || withheld) return bytes;
		const table = tableParts();
		const sheen = table.deposits + table.lanes;
		if (!last) return bytes + table.moments + table.bands + sheen;
		const afterMoments = bytes - moments.bytes + table.moments + table.bands;
		return Math.max(
			bytes + table.moments,
			afterMoments,
			afterMoments - bands.bytes - rowOf.size * LEAF_INDEX_BYTES + sheen,
		);
	};

	/** Free pages that the last build has read. */
	const free = (pages: { readonly bytes: number; clear(): void }): void => {
		bytes -= pages.bytes;
		pages.clear();
	};

	function* buildSteps({
		totalRootsBySource,
		last = false,
	}: {
		readonly totalRootsBySource: Readonly<Record<string, number>>;
		readonly last?: boolean;
	}): Generator<void, ProductionUStoreOutcome, void> {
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

		const momentKeys = Uint32Array.from(rowOf.keys()).sort();
		yield;
		const values = new Float64Array(momentKeys.length * U_MOMENT_STRIDE);
		for (let i = 0; i < momentKeys.length; i++) {
			if (i % BUILD_STEP_ROWS === 0) yield;
			const key = momentKeys[i]!;
			const n = roots[key % sourceCount]!;
			const area = areas[Math.floor(key / sourceCount)]!;
			const row = rowOf.get(key)!;
			const page = moments.page(row);
			const at = moments.offset(row);
			const to = i * U_MOMENT_STRIDE;
			const scale = 1 / (area * n);
			for (let c = 0; c < 4; c++) values[to + c] = page[at + c]! * scale;
			// Covariance of the mean over all roots, the ones that miss this cell included.
			const spread = 1 / (area * area * n * (n - 1));
			let slot = 4;
			for (let c = 0; c < 3; c++)
				for (let d = c; d < 3; d++, slot++)
					values[to + slot] = (page[at + slot]! - (page[at + c]! * page[at + d]!) / n) * spread;
		}
		if (last) free(moments);
		const split = new Float32Array(keepSpectrum ? momentKeys.length * U_BAND_STRIDE : 0);
		if (keepSpectrum)
			for (let i = 0; i < momentKeys.length; i++) {
				if (i % BUILD_STEP_ROWS === 0) yield;
				const key = momentKeys[i]!;
				const scale = 1 / (areas[Math.floor(key / sourceCount)]! * roots[key % sourceCount]!);
				const row = rowOf.get(key)!;
				const from = bands.page(row);
				const start = bands.offset(row);
				for (let k = 0; k < U_BAND_STRIDE; k++)
					split[i * U_BAND_STRIDE + k] = from[start + k]! * scale;
			}
		if (last) {
			free(bands);
			bytes -= Math.ceil(rowOf.size / ROWS_PER_PAGE) * ROWS_PER_PAGE * LEAF_INDEX_BYTES;
			rowOf.clear();
		}

		const order: number[] = [];
		const keyOfRow = (row: number) => deposits.page(row)[deposits.offset(row)]!;
		for (let row = 0; row < deposits.rows; row++) order.push(row);
		order.sort((a, b) => keyOfRow(a) - keyOfRow(b) || a - b);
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
			const page = deposits.page(order[i]!);
			const at = deposits.offset(order[i]!);
			const key = page[at]!;
			if (depositKeys[depositKeys.length - 1] !== key) {
				depositKeys.push(key);
				depositStarts.push(i);
			}
			const scale = 1 / (areas[Math.floor(key / sourceCount)]! * roots[key % sourceCount]!);
			for (let c = 0; c < U_DEPOSIT_STRIDE; c++)
				depositValues[i * U_DEPOSIT_STRIDE + c] = page[at + 1 + c]! * (c < 3 ? 1 : scale);
			if (!keepSpectrum) continue;
			const from = lanes.page(order[i]!);
			const start = lanes.offset(order[i]!);
			laneNodes[i] = from[start]!;
			laneSizes[i] = from[start + 1]!;
			for (let j = 0; j < SPECTRAL_BUNDLE_LANES; j++)
				laneWeights[i * SPECTRAL_BUNDLE_LANES + j] = from[start + 2 + j]! * scale;
		}
		depositStarts.push(order.length);
		if (last) {
			free(deposits);
			free(lanes);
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

	return {
		active,
		entryCount: leaves.length,
		withheldLeafCount,
		get bytes() {
			return bytes;
		},
		buildPeakBytes,
		abandon() {
			withheld ??= 'u-store-capacity';
			dropRows();
		},
		collect,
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
