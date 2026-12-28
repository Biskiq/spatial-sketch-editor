/**
 * G4 Stage 3a · qualified Q-only caustic RHS restriction onto D1 patches.
 *
 * The caustic field is `L S+ D` incident energy only. It is restricted to the
 * existing D1 physical exchange patches through clipped overlaps, with the
 * diffuse response multiplied per receiver cell before footprint averaging:
 *   b_caustic_Q,j = Σ_C A_jC (f_C · ρ_C) / A_j.
 * The result is already reflected first-response RHS for the single D1 solve
 * `(I − K) x = b_ordinary + b_caustic_Q`. Admission is fail-closed: provisional
 * fields, collapsed history without a certified bound, stale identity, unit
 * mismatch, non-finite/negative values, corrupt pages, and released handles
 * all withhold the RHS with an explicit reason.
 */
import type { GpuBuffer } from '../gpu-view/device';
import { rowLookup } from './packed-views';
import type { DiffuseCausticIdentity, DiffuseCausticRequest } from '../diffuse/engine-types';
import type { PatchSet } from '../diffuse/exchange';
import type { ChartPatch, KeptOverlaps, Overlaps } from './kept-overlaps';
import type { ReflectanceTable } from '../diffuse/types';
import { compareCodeUnits, freezeContract } from './contract';
import { drainSteps, runCooperativeSteps, type SliceClock } from '../optics/cooperative';
import { createChartBoxIndex, type ChartBoxIndex } from './chart-box-index';
import {
	intersectPolygonsArea,
	polygonArea,
	polygonBox,
	separatedBoxes,
	type Point2,
	type Polygon2,
} from './chart-geometry';
import {
	getRegisteredReceiverMeshSupport,
	receiverCharts,
	type ReceiverCell,
	type ReceiverMesh,
} from './receiver-coverage';
import { restrictionOverlapSteps, type SupportPatchInput } from './receiver-support-forest';
import {
	type FootprintPiece,
	integrateReconstructedRhsProducts,
	integrateReconstructedRhsProductsCooperative,
	type ReceiverFootprint,
} from './receiver-integration';
import { decodeReceiverPageBuffers } from './receiver-page-codec';
import type {
	RawReceiverField,
	ReconstructedReceiverCell,
	ReconstructedReceiverField,
	ReconstructionMethod,
} from './receiver-reconstruction';
import { verifyReconstructedFieldScaling } from './receiver-bridge';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { resolveGain, samePowerBasis, sourceUnitsKey, type SourceUnits } from './units';

const AREA_REL_TOL = 1e-6;
const AREA_ABS_TOL = 1e-9;

function areaTolerance(area: number): number {
	return Math.max(AREA_ABS_TOL, AREA_REL_TOL * Math.max(1, area));
}

/**
 * Overlap below which a patch is only a neighbour of the cell. Clipping can leave cells smaller
 * than the area tolerance itself, and those still belong to the patch that covers most of them.
 */
function bindingTolerance(coveredAreaM2: number): number {
	return Math.min(areaTolerance(coveredAreaM2), coveredAreaM2 / 2);
}

export type CausticRhsCertifiedBounds = {
	readonly maxCollapsedFraction?: number;
	readonly maxInheritedCountFraction?: number;
};

export type CausticRhsProvenance = {
	readonly [key: string]: unknown;
	readonly fieldStatus: 'measured' | 'provisional';
	readonly method: string;
	readonly basisKey: string;
	readonly sourceUnitsKey: string | null;
	readonly allowProvisional: boolean;
	readonly diagnosticOptIn: boolean;
	readonly certifiedBounds: CausticRhsCertifiedBounds | null;
	readonly areaUncertaintyM2: number;
	readonly maxRowAreaMarginErrorM2: number;
	readonly maxColumnOverflowM2: number;
	readonly maxColumnUndercoverageM2: number;
	readonly productFluxRelativeError: readonly number[] | null;
	readonly totalFluxRelativeError: readonly number[] | null;
	readonly collapsedHistoryFraction: number;
	readonly maxInheritedCountFraction: number;
	readonly labels: readonly string[];
	readonly withholdReason: string | null;
};

export type CausticQOnlyRhsSuccess = {
	readonly ok: true;
	readonly status: 'qualified' | 'provisional';
	readonly identity: DiffuseCausticIdentity;
	readonly expected: DiffuseCausticIdentity;
	readonly patchKeys: readonly string[];
	/** Reflected first response, 3 per patch in patch-key order. */
	readonly rhs: Float64Array;
	/** Unreflected Q-only incident irradiance, 3 per patch. */
	readonly incident: Float64Array;
	/** Control term for witness checks: naive mean(f) · mean(ρ). */
	readonly naiveProduct: Float64Array;
	/** Difference rhs − naiveProduct (non-zero proves product-before-average). */
	readonly restrictionDifference: Float64Array;
	readonly areaUncertaintyM2: number;
	readonly provenance: CausticRhsProvenance;
};

export type CausticQOnlyRhsFailure = {
	readonly ok: false;
	readonly status: 'withheld';
	readonly reason: string;
	readonly message: string;
	readonly identity: DiffuseCausticIdentity;
	readonly expected: DiffuseCausticIdentity;
	readonly provenance: CausticRhsProvenance;
};

export type CausticQOnlyRhsResult = CausticQOnlyRhsSuccess | CausticQOnlyRhsFailure;

export type GpuProjectQToPatches = (input: {
	readonly patchCount: number;
	readonly rowPtr: Uint32Array;
	readonly cellIdx: Uint32Array;
	readonly areaShare: Float32Array;
	readonly cellRho: Float32Array;
	/** Three values a cell, or the buffer of the GPU that has them already. */
	readonly cellIrradiance?: Float32Array;
	readonly gpuCellIrradiance?: GpuBuffer;
}) => Promise<{
	readonly rhs: Float64Array;
	readonly incident: Float64Array;
	readonly naiveProduct: Float64Array;
} | null>;

export type CausticRhsInput = {
	readonly mesh: ReceiverMesh;
	readonly field: ReconstructedReceiverField;
	readonly set: PatchSet;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly reflectance: ReflectanceTable;
	/** Optional per-cell local diffuse response (e.g. painted/textured albedo inside one patch). */
	readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
	readonly identity: DiffuseCausticIdentity;
	readonly expected: DiffuseCausticIdentity;
	readonly expectedChannelUnits?: readonly string[];
	readonly sourceUnits?: SourceUnits;
	readonly expectedSourceUnits?: SourceUnits;
	readonly allowProvisional?: boolean;
	readonly diagnosticOptIn?: boolean;
	readonly certifiedBounds?: CausticRhsCertifiedBounds;
	readonly rawField?: RawReceiverField;
	readonly maxAreaUncertaintyM2?: number;
	readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
	readonly fieldKey?: string;
	/**
	 * WS8: spectral-first signed linear lanes. Enables signed channel values when
	 * the field declares signed channels; nonnegative RGB and signed response
	 * cells (narrowband RHS) remain fail-closed.
	 */
	readonly spectralFirst?: boolean;
	/** What cells and patches shared the last time. */
	readonly kept?: KeptOverlaps | undefined;
	/** Optional GPU-resident Q-to-patch CSR projection callback on the Canvas device. */
	readonly gpuProjectQToPatches?: GpuProjectQToPatches;
	/**
	 * The light of the cells where it was solved, in the order of `field.cellIds`, and how much of it
	 * all receivers have. The values of `field` are then never read, and the light is checked by its sum.
	 */
	readonly resident?: ResidentIrradiance;
};
export type ResidentIrradiance = {
	readonly irradiance: GpuBuffer;
	readonly flux: readonly number[];
	/** The same light brought here, to check the projection against. */
	readonly read: () => Promise<Float32Array | null>;
};

export type CausticPatchTargets = {
	readonly ok: true;
	readonly footprints: readonly ReceiverFootprint[];
	readonly projectedByPatchKey: ReadonlyMap<
		string,
		{
			readonly binding: V1PatchChartBinding;
			readonly polygons: readonly Polygon2[];
			readonly area: number;
		}
	>;
	/** Receivers under glass: they answer with their own material and feed no D1 patch. */
	readonly underDielectric: readonly ProjectedPatch[];
};

export type CausticPatchTargetsFailure = {
	readonly ok: false;
	readonly reason: string;
	readonly message: string;
};

function identityMismatch(
	identity: DiffuseCausticIdentity,
	expected: DiffuseCausticIdentity,
): string | null {
	if (identity.snapshotKey !== expected.snapshotKey) return 'snapshot-key-mismatch';
	if (identity.partitionGeneration !== expected.partitionGeneration)
		return 'partition-generation-mismatch';
	if (identity.coverageRevision !== expected.coverageRevision) return 'coverage-revision-mismatch';
	if (identity.contactRevision !== expected.contactRevision) return 'contact-revision-mismatch';
	if (identity.basisKey !== expected.basisKey) return 'basis-key-mismatch';
	return null;
}

function baseProvenance(
	input: Pick<
		CausticRhsInput,
		| 'field'
		| 'identity'
		| 'expected'
		| 'allowProvisional'
		| 'diagnosticOptIn'
		| 'sourceUnits'
		| 'certifiedBounds'
	>,
	withholdReason: string | null,
	overrides: Partial<CausticRhsProvenance> = {},
): CausticRhsProvenance {
	const field = input.field;
	return {
		fieldStatus: field.status,
		method: field.method,
		basisKey: field.basisKey,
		sourceUnitsKey: input.sourceUnits !== undefined ? sourceUnitsKey(input.sourceUnits) : null,
		allowProvisional: input.allowProvisional === true || input.diagnosticOptIn === true,
		diagnosticOptIn: input.diagnosticOptIn === true,
		certifiedBounds: input.certifiedBounds ?? null,
		areaUncertaintyM2: 0,
		maxRowAreaMarginErrorM2: 0,
		maxColumnOverflowM2: 0,
		maxColumnUndercoverageM2: 0,
		productFluxRelativeError: null,
		totalFluxRelativeError: null,
		collapsedHistoryFraction: field.collapsedHistoryFraction,
		maxInheritedCountFraction: field.diagnostics.maxInheritedCountFraction,
		labels: [],
		withholdReason,
		...overrides,
	};
}

function failure(
	input: Pick<
		CausticRhsInput,
		| 'field'
		| 'identity'
		| 'expected'
		| 'allowProvisional'
		| 'diagnosticOptIn'
		| 'sourceUnits'
		| 'certifiedBounds'
	>,
	reason: string,
	message: string,
	overrides: Partial<CausticRhsProvenance> = {},
): CausticQOnlyRhsFailure {
	return {
		ok: false,
		status: 'withheld',
		reason,
		message,
		identity: input.identity,
		expected: input.expected,
		provenance: baseProvenance(input, reason, overrides),
	};
}

function signedArea2D(points: readonly Point2[]): number {
	let sum = 0;
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return sum / 2;
}

function ensureCcw(points: readonly Point2[]): Polygon2 {
	return signedArea2D(points) < 0 ? [...points].reverse() : [...points];
}

function projectTriangle(
	binding: V1PatchChartBinding,
	triangles: readonly number[],
	triangleIndex: number,
): Polygon2 | null {
	const { origin, uAxis, vAxis } = binding.frame;
	const points: Point2[] = [];
	for (let corner = 0; corner < 3; corner++) {
		const offset = triangleIndex * 9 + corner * 3;
		const x = triangles[offset]! - origin[0];
		const y = triangles[offset + 1]! - origin[1];
		const z = triangles[offset + 2]! - origin[2];
		points.push([
			x * uAxis[0] + y * uAxis[1] + z * uAxis[2],
			x * vAxis[0] + y * vAxis[1] + z * vAxis[2],
		]);
	}
	if (!(Math.abs(signedArea2D(points)) > 1e-14)) return null;
	return ensureCcw(points);
}

function underDielectricPatches(bindings: readonly V1PatchChartBinding[]): ProjectedPatch[] {
	return bindings
		.filter((binding) => binding.underDielectric)
		.map((binding) => {
			const polygons: Polygon2[] = [];
			for (let t = 0; t < Math.floor(binding.triangles.length / 9); t++) {
				const polygon = projectTriangle(binding, binding.triangles, t);
				if (polygon) polygons.push(polygon);
			}
			return { binding, polygons, area: binding.area };
		});
}

/**
 * Bind every D1 patch to the matching V1 chart frame and build clipped
 * footprints in chart coordinates. Missing/duplicated/stale bindings fail.
 */
export function buildCausticD1PatchTargets(input: {
	readonly set: PatchSet;
	readonly bindings: readonly V1PatchChartBinding[];
}): CausticPatchTargets | CausticPatchTargetsFailure {
	const bindingByKey = new Map<string, V1PatchChartBinding>();
	for (const binding of input.bindings) {
		if (bindingByKey.has(binding.patchKey))
			return {
				ok: false,
				reason: 'duplicate-patch-binding',
				message: `Duplicate V1 chart binding for patch ${binding.patchKey}.`,
			};
		bindingByKey.set(binding.patchKey, binding);
	}
	const footprints: ReceiverFootprint[] = [];
	const projectedByPatchKey = new Map<
		string,
		{
			readonly binding: V1PatchChartBinding;
			readonly polygons: readonly Polygon2[];
			readonly area: number;
		}
	>();
	for (const patch of input.set.patches) {
		const binding = bindingByKey.get(patch.key);
		if (!binding)
			return {
				ok: false,
				reason: 'patch-binding-missing',
				message: `D1 patch ${patch.key} has no V1 chart binding.`,
			};
		if (patch.samplingKey !== undefined)
			return {
				ok: false,
				reason: 'local-frame-patch-unsupported',
				message: `D1 patch ${patch.key} is in a D4 local frame; Stage 3a requires world patches.`,
			};
		if (patch.path !== binding.path || patch.range !== binding.range || patch.side !== binding.side)
			return {
				ok: false,
				reason: 'patch-binding-mismatch',
				message: `D1 patch ${patch.key} ownership disagrees with its V1 chart binding.`,
			};
		const bindingPhysicalArea = binding.area * binding.chartAreaScaleM2;
		if (
			Math.abs(patch.area - bindingPhysicalArea) >
			areaTolerance(Math.max(patch.area, bindingPhysicalArea))
		)
			return {
				ok: false,
				reason: 'patch-area-mismatch',
				message: `D1 patch ${patch.key} area ${patch.area} disagrees with V1 binding physical area ${bindingPhysicalArea}.`,
			};
		const pieces: FootprintPiece[] = [];
		const polygons: Polygon2[] = [];
		let area = 0;
		const triangleCount = Math.floor(binding.triangles.length / 9);
		for (let t = 0; t < triangleCount; t++) {
			const polygon = projectTriangle(binding, binding.triangles, t);
			if (!polygon) continue;
			const pieceArea = polygonArea(polygon);
			if (!(pieceArea > 0)) continue;
			polygons.push(polygon);
			area += pieceArea;
			pieces.push({
				chartKey: binding.chartKey,
				chartAreaScaleM2: binding.chartAreaScaleM2,
				polygon,
				ownership: {
					domainKey: `v1-domain:${binding.path}`,
					occurrencePath: binding.path,
					side: binding.side === 0 ? 'front' : 'back',
					component: binding.component,
					barrierGroup: binding.barrierGroup,
				},
			});
		}
		if (pieces.length === 0 || !(area > 0))
			return {
				ok: false,
				reason: 'empty-patch-footprint',
				message: `D1 patch ${patch.key} projects to an empty V1 chart footprint.`,
			};
		if (Math.abs(area - binding.area) > areaTolerance(Math.max(area, binding.area)))
			return {
				ok: false,
				reason: 'projected-area-mismatch',
				message: `D1 patch ${patch.key} projected area ${area} disagrees with binding area ${binding.area}.`,
			};
		footprints.push({ footprintId: patch.key, pieces });
		projectedByPatchKey.set(patch.key, { binding, polygons, area });
	}
	return {
		ok: true,
		footprints,
		projectedByPatchKey,
		underDielectric: underDielectricPatches(input.bindings),
	};
}

function bindingOverlap(
	projected: { readonly polygons: readonly Polygon2[] },
	cell: ReceiverCell,
): number {
	let overlap = 0;
	const cellBox = polygonBox(cell.polygon);
	for (const polygon of projected.polygons) {
		// Stage 6a · exact rejection: separated boxes intersect in exactly zero area.
		if (separatedBoxes(polygonBox(polygon), cellBox)) continue;
		overlap += intersectPolygonsArea(polygon, cell.polygon);
	}
	return overlap * cell.chartAreaScaleM2;
}

type ProjectedPatch = {
	readonly binding: V1PatchChartBinding;
	readonly polygons: readonly Polygon2[];
	readonly area: number;
};

/** The patches that lie on each chart, those under glass last. */
function patchesByChart(targets: CausticPatchTargets): ReadonlyMap<string, readonly ChartPatch[]> {
	const charts = new Map<string, ChartPatch[]>();
	for (const { binding, polygons } of [
		...targets.projectedByPatchKey.values(),
		...targets.underDielectric,
	]) {
		const chart = charts.get(binding.chartKey);
		if (chart) chart.push({ binding, polygons });
		else charts.set(binding.chartKey, [{ binding, polygons }]);
	}
	return charts;
}

/** Finds the patch that covers most of a cell, looking only at patches near it. */
function bindingLocator(
	patchesOf: ReadonlyMap<string, readonly ChartPatch[]>,
): (cell: ReceiverCell) => V1PatchChartBinding | null {
	const indexes = new Map<string, ChartBoxIndex>();
	return (cell) => {
		const patches = patchesOf.get(cell.chartKey);
		if (!patches) return null;
		let index = indexes.get(cell.chartKey);
		if (!index) {
			index = createChartBoxIndex(patches.map((patch) => polygonBox(patch.polygons.flat())));
			indexes.set(cell.chartKey, index);
		}
		const side = cell.side === 'front' ? 0 : 1;
		const tolerance = bindingTolerance(cell.coveredAreaM2);
		let best: V1PatchChartBinding | null = null;
		let most = tolerance;
		for (const at of index.query(polygonBox(cell.polygon))) {
			const patch = patches[at]!;
			const binding = patch.binding;
			if (
				binding.path !== cell.occurrencePath ||
				binding.side !== side ||
				binding.component !== cell.component ||
				binding.barrierGroup !== cell.barrierGroup
			)
				continue;
			const overlap = bindingOverlap(patch, cell);
			if (overlap <= most) continue;
			best = binding;
			most = overlap;
		}
		return best;
	};
}

type CsrRhsIntegrationResult =
	| {
			readonly kind: 'ok';
			readonly rhs: Float64Array;
			readonly incident: Float64Array;
			readonly naiveProduct: Float64Array;
			readonly restrictionDifference: Float64Array;
			readonly areaUncertaintyM2: number;
			readonly totalFluxRelativeError: readonly number[];
			readonly productFluxRelativeError: readonly number[];
			readonly maxRowAreaMarginErrorM2: number;
			readonly maxColumnOverflowM2: number;
			readonly maxColumnUndercoverageM2: number;
			readonly provenance: {
				readonly entries: number;
				readonly patches: number;
				readonly fragments: number;
			};
			readonly gpuPayload?: {
				readonly patchCount: number;
				readonly rowPtr: Uint32Array;
				readonly cellIdx: Uint32Array;
				readonly areaShare: Float32Array;
				readonly cellRho: Float32Array;
				readonly exact: ExactProjection;
				readonly cellIrradiance?: Float32Array;
				readonly directTotals: readonly [number, number, number];
				readonly csrTotals: readonly [number, number, number];
			};
	  }
	| { readonly kind: 'unavailable' }
	| { readonly kind: 'failure'; readonly reason: string; readonly message: string };

/**
 * Product-integrate the Q-only RHS over the WS6 support forest using the sparse
 * CSR restriction overlaps. Both area margins are checked before any RHS is
 * formed; when registered support is unavailable the legacy uniform integration
 * path remains in use (no adaptive label is emitted).
 */
function integrateViaRestrictionCsr(input: RestrictionCsrInput): CsrRhsIntegrationResult {
	return drainSteps(restrictionCsrSteps(input));
}

type RestrictionCsrInput = {
	readonly mesh: ReceiverMesh;
	readonly field: ReconstructedReceiverField;
	readonly set: PatchSet;
	readonly targets: CausticPatchTargets;
	readonly responseByCell: Readonly<Record<string, readonly number[]>>;
	readonly allowUncoveredPatches: boolean;
	readonly overlaps?: Overlaps | undefined;
	readonly collectGpuPayload?: boolean;
	/** The light is on the GPU, where cells are in the order of the field. Only areas are read here. */
	readonly late?: boolean;
};

const NO_LIGHT = [0, 0, 0] as const;

/** Light that reaches patches may differ this much from what the cells have in all. */
const RESIDENT_FLUX_ERROR = 1e-4;

/** What the GPU has in single precision: the share of a patch that each of its cells is, and what cells reflect. */
export type ExactProjection = { readonly share: Float64Array; readonly rho: Float64Array };
type Projection = Awaited<ReturnType<GpuProjectQToPatches>>;

/**
 * Compares `P(rho E)`, `P E` and their plain product with the same sums in double precision, patch by
 * patch, from the light `E` that the GPU had. `null` when one is further off than rounding explains: a
 * total can be right where patches are not, and right for `E` where it is not for `rho E`.
 */
export function checkProjection(input: {
	readonly rowPtr: Uint32Array;
	readonly cellIdx: Uint32Array;
	readonly exact: ExactProjection;
	readonly irradiance: Float32Array;
	readonly found: NonNullable<Projection>;
	readonly patchAreas: ArrayLike<number>;
	readonly cellAreas: ArrayLike<number>;
}): { readonly worst: number; readonly productFlux: readonly number[] } | null {
	const { rowPtr, cellIdx, exact, irradiance, found, patchAreas, cellAreas } = input;
	const left = Float64Array.from(cellAreas);
	const onPatches = [0, 0, 0];
	let worst = 0;
	for (let p = 0; p < patchAreas.length; p++) {
		const [from, to] = [rowPtr[p]!, rowPtr[p + 1]!];
		// Every sum and product rounds once in single precision, and so did what went in.
		const rounding = 2 ** -23 * (to - from + 8);
		for (let e = from; e < to; e++) left[cellIdx[e]!]! -= patchAreas[p]! * exact.share[e]!;
		for (let c = 0; c < 3; c++) {
			let [product, light, rho, productSize, lightSize] = [0, 0, 0, 0, 0];
			for (let e = from; e < to; e++) {
				const at = 3 * cellIdx[e]! + c;
				const lit = exact.share[e]! * irradiance[at]!;
				light += lit;
				lightSize += Math.abs(lit);
				product += lit * exact.rho[at]!;
				productSize += Math.abs(lit) * exact.rho[at]!;
				rho += exact.share[e]! * exact.rho[at]!;
			}
			const k = 3 * p + c;
			for (const [own, wanted, size] of [
				[found.rhs[k]!, product, productSize],
				[found.incident[k]!, light, lightSize],
				[found.naiveProduct[k]!, light * rho, 2 * lightSize * rho],
			] as const) {
				const off = Math.abs(own - wanted);
				if (!(off <= rounding * size + 1e-30)) return null;
				if (size > 0) worst = Math.max(worst, off / size);
			}
			onPatches[c]! += patchAreas[p]! * found.rhs[k]!;
		}
	}
	// What cells reflect in all, against what the patches were given of it and what no patch has.
	const productFlux = onPatches.map((sum, c) => {
		let direct = 0;
		let rest = 0;
		for (let cell = 0; cell < left.length; cell++) {
			const reflected = irradiance[3 * cell + c]! * exact.rho[3 * cell + c]!;
			direct += cellAreas[cell]! * reflected;
			rest += left[cell]! * reflected;
		}
		return Math.abs(sum + rest - direct) / Math.max(1, Math.abs(direct));
	});
	return productFlux.every((error) => error <= RESIDENT_FLUX_ERROR) ? { worst, productFlux } : null;
}

/**
 * The light of the patches from cells that are on the GPU. Its sum over the patches has to be the flux
 * that was added up from the integers of the photons, and what they reflect has to be what double
 * precision makes of the same light.
 */
async function residentRhs(
	input: CausticRhsInput,
	{ irradiance, flux, read }: ResidentIrradiance,
	payload: Omit<Parameters<GpuProjectQToPatches>[0], 'cellIrradiance' | 'gpuCellIrradiance'> & {
		readonly exact: ExactProjection;
	},
	project: GpuProjectQToPatches,
) {
	const { patchCount, rowPtr, cellIdx, areaShare, cellRho } = payload;
	const { patches } = input.set;
	// One more row takes what no patch has of the cells, so all rows together have all of their light.
	const rowOf = rowLookup(input.field.cellIds);
	const cellAreas = new Float64Array(input.field.cellIds.length);
	for (const cell of input.mesh.cells)
		if (cell.isLeaf) cellAreas[rowOf(cell.cellId)] = cell.coveredAreaM2;
	const missing = cellAreas.slice();
	for (const [p, { area }] of patches.entries())
		for (let e = rowPtr[p]!; e < rowPtr[p + 1]!; e++) missing[cellIdx[e]!]! -= area * areaShare[e]!;
	const rest = Uint32Array.from(missing.keys()).filter((cell) => missing[cell] !== 0);
	const joined = {
		cells: new Uint32Array(cellIdx.length + rest.length),
		shares: new Float32Array(cellIdx.length + rest.length),
	};
	joined.cells.set(cellIdx);
	joined.cells.set(rest, cellIdx.length);
	joined.shares.set(areaShare);
	for (const [i, cell] of rest.entries()) joined.shares[cellIdx.length + i] = missing[cell]!;
	const all = await project({
		patchCount: patchCount + 1,
		rowPtr: Uint32Array.from(
			{ length: rowPtr.length + 1 },
			(_, p) => rowPtr[p] ?? joined.cells.length,
		),
		cellIdx: joined.cells,
		areaShare: joined.shares,
		cellRho,
		gpuCellIrradiance: irradiance,
	});
	const own = 3 * patches.length;
	if (!all || all.rhs.length !== own + 3) return null;
	const found = {
		rhs: all.rhs.subarray(0, own),
		incident: all.incident.subarray(0, own),
		naiveProduct: all.naiveProduct.subarray(0, own),
	};
	const signed = (c: number) =>
		input.spectralFirst === true && input.field.channelSignedness[c] === true;
	const totals = Array.from(all.incident.subarray(own));
	for (const [k, value] of found.rhs.entries()) {
		const lit = found.incident[k]!;
		if (!Number.isFinite(value + lit + found.naiveProduct[k]!)) return null;
		if ((value < 0 || lit < 0) && !signed(k % 3)) return null;
		totals[k % 3]! += patches[Math.floor(k / 3)]!.area * lit;
	}
	const size = Math.max(1, ...flux.map(Math.abs));
	const fluxError = totals.map((total, c) => Math.abs(total - flux[c]!) / size);
	if (!fluxError.every((error) => error <= RESIDENT_FLUX_ERROR)) return null;
	const light = await read();
	const checked =
		light &&
		checkProjection({
			rowPtr,
			cellIdx,
			exact: payload.exact,
			irradiance: light,
			found,
			patchAreas: patches.map(({ area }) => area),
			cellAreas,
		});
	return checked && { ...found, fluxError, productError: checked.productFlux };
}

function* restrictionCsrSteps(
	input: RestrictionCsrInput,
): Generator<void, CsrRhsIntegrationResult, void> {
	const support = getRegisteredReceiverMeshSupport(input.mesh);
	if (!support || support.entries.length === 0 || support.diagnostics.length > 0)
		return { kind: 'unavailable' };
	const meshLeaves = input.mesh.cells.filter((cell) => cell.isLeaf);
	const responseCells = new Set<string>();
	const leafIdxById = input.collectGpuPayload ? new Map<string, number>() : null;
	const lateRows = input.late ? rowLookup(input.field.cellIds) : null;
	for (let li = 0; li < meshLeaves.length; li++) {
		const cell = meshLeaves[li]!;
		if (!input.responseByCell[cell.cellId]) return { kind: 'unavailable' };
		responseCells.add(cell.cellId);
		const row = lateRows ? lateRows(cell.cellId) : li;
		if (row < 0) return { kind: 'unavailable' };
		leafIdxById?.set(cell.cellId, row);
	}
	yield;
	const n = input.set.patches.length;
	const patchIndexByKey = new Map(input.set.patches.map((patch, index) => [patch.key, index]));
	const gpuPatchEdges = input.collectGpuPayload
		? Array.from({ length: n }, () => ({ cells: [] as number[], areas: [] as number[] }))
		: null;
	const accumulators = new Map<
		string,
		{
			areaM2: number;
			incidentM2: [number, number, number];
			exitanceM2: [number, number, number];
			responseWeighted: [number, number, number];
		}
	>();
	let maxRowAreaMarginErrorM2 = 0;
	let maxColumnError = 0;
	let totalFragments = 0;
	let coveredCellPieces = new Set<string>();
	/** Patches by the chart they lie on, in their order. */
	const patchesOn = new Map<string, [string, ProjectedPatch][]>();
	for (const [patchKey, projected] of input.targets.projectedByPatchKey) {
		const list = patchesOn.get(projected.binding.chartId);
		if (list) list.push([patchKey, projected]);
		else patchesOn.set(projected.binding.chartId, [[patchKey, projected]]);
	}
	yield;
	for (const entry of support.entries) {
		const ctx = entry.context;
		const frameJac = ctx.frame.worldAreaJacobian;
		const { fragments, cellIdOf: fragmentCell } = entry.restriction();
		for (const cellId of fragmentCell.values()) {
			if (!responseCells.has(cellId)) return { kind: 'unavailable' };
			coveredCellPieces.add(cellId);
		}
		totalFragments += fragmentCell.size;
		yield;
		const supportPatches: SupportPatchInput[] = [];
		const parentBySubpatch = new Map<string, string>();
		for (const [patchKey, projected] of patchesOn.get(ctx.chartId) ?? []) {
			const binding = projected.binding;
			if (
				binding.path !== ctx.occurrencePath ||
				binding.component !== ctx.component ||
				binding.barrierGroup !== ctx.barrierGroup ||
				(binding.side === 0 ? 'front' : 'back') !== ctx.side
			)
				continue;
			for (let pieceIndex = 0; pieceIndex < projected.polygons.length; pieceIndex++) {
				const polygon = projected.polygons[pieceIndex]!;
				const areaChart = polygonArea(polygon);
				if (!(areaChart > 0)) continue;
				const subpatchId = `${patchKey}#csr-piece-${pieceIndex}:${ctx.chartId}`;
				supportPatches.push({
					patchId: subpatchId,
					polygon,
					coveredAreaM2: areaChart * frameJac,
				});
				parentBySubpatch.set(subpatchId, patchKey);
			}
		}
		if (supportPatches.length === 0) continue;
		let overlap = input.overlaps?.overlapOf(entry, supportPatches);
		if (!overlap) {
			const found = yield* restrictionOverlapSteps({
				forest: { context: ctx, fragments },
				patches: supportPatches,
				areasOnly: true,
				...(input.allowUncoveredPatches ? { allowUncoveredPatches: true } : {}),
			});
			if (!found.ok)
				return {
					kind: 'failure',
					reason: `rhs-integration-restriction-${found.reason}`,
					message: `${found.message} ${found.issues[0]?.message ?? ''}`.trim(),
				};
			yield;
			const most = (errors: Readonly<Record<string, number>>) =>
				Object.values(errors).reduce((max, error) => Math.max(max, error), 0);
			overlap = {
				...found.csr,
				rowError: most(found.margins.patchErrors),
				columnError: most(found.margins.fragmentErrors),
				patches: supportPatches.map(({ patchId, polygon }) => ({ patchId, polygon })),
			};
			input.overlaps?.addOverlap(entry, overlap);
		}
		maxRowAreaMarginErrorM2 = Math.max(maxRowAreaMarginErrorM2, overlap.rowError);
		maxColumnError = Math.max(maxColumnError, overlap.columnError);
		// The response is constant over a cell, so each product integral is an overlap-area sum.
		const cellCount = overlap.fragmentIds.length;
		const incidentOf = new Float64Array(3 * cellCount);
		const responseOf = new Float64Array(3 * cellCount);
		for (let f = 0; f < cellCount; f++) {
			if (f % 256 === 255) yield;
			const cellId = fragmentCell.get(overlap.fragmentIds[f]!);
			const values =
				cellId === undefined
					? undefined
					: input.late
						? NO_LIGHT
						: input.field.cells[cellId]?.combinedValues;
			if (cellId === undefined || !values) return { kind: 'unavailable' };
			for (let channel = 0; channel < 3; channel++) {
				incidentOf[3 * f + channel] = values[channel] ?? 0;
				responseOf[3 * f + channel] = input.responseByCell[cellId]?.[channel] ?? 0;
			}
		}
		yield;
		const coveredAreaBySubpatch = new Map(
			supportPatches.map((patch) => [patch.patchId, patch.coveredAreaM2!]),
		);
		const fragLeafIdx = leafIdxById
			? Uint32Array.from(overlap.fragmentIds, (fid) => leafIdxById.get(fragmentCell.get(fid)!) ?? 0)
			: null;
		const { patchIds, rowOffsets, columnIndices, areasM2 } = overlap;
		for (let row = 0; row < patchIds.length; row++) {
			const parent = parentBySubpatch.get(patchIds[row]!);
			if (!parent) return { kind: 'unavailable' };
			let acc = accumulators.get(parent);
			if (!acc) {
				acc = {
					areaM2: 0,
					incidentM2: [0, 0, 0],
					exitanceM2: [0, 0, 0],
					responseWeighted: [0, 0, 0],
				};
				accumulators.set(parent, acc);
			}
			acc.areaM2 += coveredAreaBySubpatch.get(patchIds[row]!)!;
			if (gpuPatchEdges && fragLeafIdx) {
				const pIdx = patchIndexByKey.get(parent);
				if (pIdx !== undefined) {
					const edgeList = gpuPatchEdges[pIdx]!;
					for (let k = rowOffsets[row]!; k < rowOffsets[row + 1]!; k++) {
						edgeList.cells.push(fragLeafIdx[columnIndices[k]!]!);
						edgeList.areas.push(areasM2[k]!);
					}
				}
			}
			for (let channel = 0; channel < 3; channel++) {
				let incident = 0;
				let exitance = 0;
				let response = 0;
				for (let k = rowOffsets[row]!; k < rowOffsets[row + 1]!; k++) {
					const at = 3 * columnIndices[k]! + channel;
					const lit = areasM2[k]! * incidentOf[at]!;
					incident += lit;
					exitance += lit * responseOf[at]!;
					response += areasM2[k]! * responseOf[at]!;
				}
				if (
					!Number.isFinite(incident) ||
					!Number.isFinite(exitance) ||
					(!input.field.channelSignedness[channel] && exitance < 0)
				)
					return {
						kind: 'failure',
						reason: 'rhs-integration-restriction-invalid-rhs-result',
						message: `RHS channel for patch ${patchIds[row]!} is nonfinite or unphysically negative.`,
					};
				acc.incidentM2[channel]! += incident;
				acc.exitanceM2[channel]! += exitance;
				acc.responseWeighted[channel]! += response;
			}
			if (row % 256 === 255) yield;
		}
	}
	yield;
	for (const cellId of responseCells)
		if (!coveredCellPieces.has(cellId)) return { kind: 'unavailable' };
	for (const patch of input.set.patches)
		if (!accumulators.has(patch.key)) return { kind: 'unavailable' };
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	const naiveProduct = new Float64Array(3 * n);
	const restrictionDifference = new Float64Array(3 * n);
	const csrTotals = [0, 0, 0];
	for (const patch of input.set.patches) {
		const index = patchIndexByKey.get(patch.key)!;
		const acc = accumulators.get(patch.key)!;
		if (!(acc.areaM2 > 0))
			return {
				kind: 'failure',
				reason: 'rhs-integration-empty-patch',
				message: `Restriction CSR patch ${patch.key} has zero covered area.`,
			};
		for (let channel = 0; channel < 3; channel++) {
			const exitance = acc.exitanceM2[channel] / acc.areaM2;
			const meanIncident = acc.incidentM2[channel] / acc.areaM2;
			const meanResponse = acc.responseWeighted[channel] / acc.areaM2;
			const naive = meanIncident * meanResponse;
			const offset = index * 3 + channel;
			rhs[offset] = exitance;
			incident[offset] = meanIncident;
			naiveProduct[offset] = naive;
			restrictionDifference[offset] = exitance - naive;
			csrTotals[channel]! += patch.area * exitance;
		}
	}
	yield;
	const directTotals = [0, 0, 0];
	let areaUncertaintyM2 = 0;
	let summed = 0;
	for (const cell of meshLeaves) {
		if (++summed % 256 === 0) yield;
		areaUncertaintyM2 += cell.coverageErrorM2 + cell.supportErrorM2;
		const values = input.late ? NO_LIGHT : input.field.cells[cell.cellId]!.combinedValues;
		const response = input.responseByCell[cell.cellId]!;
		for (let channel = 0; channel < 3; channel++)
			directTotals[channel]! +=
				cell.coveredAreaM2 * (values[channel] ?? 0) * (response[channel] ?? 0);
	}
	const relative = [0, 0, 0];
	for (let channel = 0; channel < 3; channel++) {
		const scale = Math.max(1, Math.abs(directTotals[channel]!));
		relative[channel] = Math.abs(csrTotals[channel]! - directTotals[channel]!) / scale;
	}
	let gpuPayload:
		| {
				readonly patchCount: number;
				readonly rowPtr: Uint32Array;
				readonly cellIdx: Uint32Array;
				readonly areaShare: Float32Array;
				readonly cellRho: Float32Array;
				readonly exact: ExactProjection;
				readonly cellIrradiance?: Float32Array;
				readonly directTotals: readonly [number, number, number];
				readonly csrTotals: readonly [number, number, number];
		  }
		| undefined;
	if (gpuPatchEdges) {
		const rowPtr = new Uint32Array(n + 1);
		let totalEdges = 0;
		for (let p = 0; p < n; p++) {
			rowPtr[p] = totalEdges;
			totalEdges += gpuPatchEdges[p]!.cells.length;
		}
		rowPtr[n] = totalEdges;
		const cellIdx = new Uint32Array(totalEdges);
		const areaShare = new Float32Array(totalEdges);
		const exact = {
			share: new Float64Array(totalEdges),
			rho: new Float64Array(meshLeaves.length * 3),
		};
		let cursor = 0;
		for (let p = 0; p < n; p++) {
			const patch = input.set.patches[p]!;
			const invArea = 1 / Math.max(1e-30, accumulators.get(patch.key)!.areaM2);
			const edge = gpuPatchEdges[p]!;
			for (let e = 0; e < edge.cells.length; e++, cursor++) {
				cellIdx[cursor] = edge.cells[e]!;
				areaShare[cursor] = exact.share[cursor] = edge.areas[e]! * invArea;
			}
		}
		const cellRho = new Float32Array(meshLeaves.length * 3);
		const cellIrradiance = input.late ? undefined : new Float32Array(meshLeaves.length * 3);
		for (let li = 0; li < meshLeaves.length; li++) {
			const cid = meshLeaves[li]!.cellId;
			const rho = input.responseByCell[cid]!;
			const o = 3 * leafIdxById!.get(cid)!;
			cellRho[o] = rho[0]!;
			cellRho[o + 1] = rho[1]!;
			cellRho[o + 2] = rho[2]!;
			exact.rho.set(rho, o);
			if (cellIrradiance) cellIrradiance.set(input.field.cells[cid]!.combinedValues, o);
		}
		gpuPayload = {
			patchCount: n,
			rowPtr,
			cellIdx,
			areaShare,
			cellRho,
			exact,
			...(cellIrradiance ? { cellIrradiance } : {}),
			directTotals: [directTotals[0]!, directTotals[1]!, directTotals[2]!],
			csrTotals: [csrTotals[0]!, csrTotals[1]!, csrTotals[2]!],
		};
	}
	return {
		kind: 'ok',
		rhs,
		incident,
		naiveProduct,
		restrictionDifference,
		areaUncertaintyM2,
		totalFluxRelativeError: Object.freeze(relative),
		productFluxRelativeError: Object.freeze(relative),
		maxRowAreaMarginErrorM2,
		maxColumnOverflowM2: maxColumnError,
		maxColumnUndercoverageM2: maxColumnError,
		provenance: {
			entries: support.entries.length,
			patches: n,
			fragments: totalFragments,
		},
		...(gpuPayload ? { gpuPayload } : {}),
	};
}

function resolveCellResponse(input: {
	readonly mesh: ReceiverMesh;
	readonly reflectance: ReflectanceTable;
	readonly targets: CausticPatchTargets;
	readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
}):
	| {
			readonly ok: true;
			readonly leaves: readonly ReceiverCell[];
			readonly responseByCell: Readonly<Record<string, readonly number[]>>;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	const responseByCell: Record<string, readonly number[]> = {};
	const locate = bindingLocator(patchesByChart(input.targets));
	for (const cell of leaves) {
		if (input.responseByCell) {
			const direct = input.responseByCell[cell.cellId];
			if (
				!direct ||
				direct.length !== 3 ||
				!direct.every((value) => Number.isFinite(value) && value >= 0)
			)
				return {
					ok: false,
					reason: 'invalid-cell-response',
					message: `Receiver cell ${cell.cellId} response must be a finite nonnegative RGB vector.`,
				};
			responseByCell[cell.cellId] = [direct[0]!, direct[1]!, direct[2]!];
			continue;
		}
		const best = locate(cell);
		if (!best)
			return {
				ok: false,
				reason: 'cell-patch-binding-missing',
				message: `Receiver cell ${cell.cellId} has no matching D1 patch footprint.`,
			};
		const entry = input.reflectance.get(best.material);
		if (!entry)
			return {
				ok: false,
				reason: 'missing-cell-reflectance',
				message: `Receiver cell ${cell.cellId} material ${best.material} has no diffuse reflectance.`,
			};
		const rho = entry.rho;
		if (
			!Array.isArray(rho) ||
			rho.length !== 3 ||
			!rho.every((value) => Number.isFinite(value) && value >= 0)
		)
			return {
				ok: false,
				reason: 'invalid-cell-reflectance',
				message: `Receiver cell ${cell.cellId} diffuse reflectance must be a finite nonnegative RGB vector.`,
			};
		responseByCell[cell.cellId] = [rho[0], rho[1], rho[2]];
	}
	return { ok: true, leaves, responseByCell };
}

/**
 * Build the qualified Q-only caustic RHS for D1 patches from a Stage 2b/2c
 * reconstructed receiver field. Refuses/withholds with an explicit reason on
 * provisional, collapsed-without-bound, stale identity, unit mismatch,
 * non-finite/negative values, or binding/coverage failure.
 */
export function buildCausticQOnlyRhs(input: CausticRhsInput): CausticQOnlyRhsResult {
	if (input.isLive) {
		const live = input.isLive();
		if (!live.live)
			return failure(input, live.reason ?? 'store-released', 'Caustic RHS handle is not live.');
	}
	const mismatch = identityMismatch(input.identity, input.expected);
	if (mismatch)
		return failure(
			input,
			mismatch,
			'Caustic RHS identity does not match the current accepted snapshot/partition.',
		);
	if (
		input.expectedChannelUnits &&
		(input.field.channelUnits.length !== input.expectedChannelUnits.length ||
			input.field.channelUnits.some((unit, index) => unit !== input.expectedChannelUnits![index]))
	)
		return failure(
			input,
			'unit-mismatch',
			'Caustic field channel units disagree with the expected D1 field units.',
		);
	if (
		input.sourceUnits &&
		input.expectedSourceUnits &&
		!samePowerBasis(input.sourceUnits, input.expectedSourceUnits)
	)
		return failure(
			input,
			'unit-mismatch',
			'Caustic source units are incompatible with the expected D1 source units.',
		);
	if (input.field.basisKey !== input.expected.basisKey)
		return failure(
			input,
			'basis-key-mismatch',
			'Caustic field basis key disagrees with the expected D1 basis.',
		);
	if (input.field.status !== 'measured' && input.field.status !== 'provisional')
		return failure(
			input,
			'invalid-field-status',
			'Caustic field status must be explicit measured or provisional provenance.',
		);
	if (
		!Number.isFinite(input.field.collapsedHistoryFraction) ||
		input.field.collapsedHistoryFraction < 0 ||
		!Number.isFinite(input.field.diagnostics.maxInheritedCountFraction) ||
		input.field.diagnostics.maxInheritedCountFraction < 0
	)
		return failure(
			input,
			'invalid-history-provenance',
			'Caustic field collapsed/inherited history fractions must be finite and nonnegative.',
		);
	const permitProvisional = input.allowProvisional === true || input.diagnosticOptIn === true;
	if (input.field.status === 'provisional' && !permitProvisional)
		return failure(
			input,
			'provisional-field-not-permitted',
			'Provisional caustic fields require explicit diagnostic opt-in.',
		);
	const certified = input.certifiedBounds ?? null;
	if (
		input.field.collapsedHistoryFraction > 0 &&
		(certified?.maxCollapsedFraction === undefined ||
			input.field.collapsedHistoryFraction > certified.maxCollapsedFraction)
	)
		return failure(
			input,
			'replay-required',
			'Collapsed/inherited caustic history has no certified bound; replay is required.',
		);
	if (
		input.field.diagnostics.maxInheritedCountFraction > 0 &&
		(certified?.maxInheritedCountFraction === undefined ||
			input.field.diagnostics.maxInheritedCountFraction > certified.maxInheritedCountFraction)
	)
		return failure(
			input,
			'replay-required',
			'Inherited caustic history has no certified bound; replay is required.',
		);
	if (input.field.dimension !== 3 || input.field.channelSignedness.length !== 3)
		return failure(
			input,
			'unsupported-field-dimension',
			'Stage 3a Q-only caustic RHS requires a 3-channel RGB receiver field.',
		);
	for (const cellId of input.field.cellIds) {
		const cell = input.field.cells[cellId];
		if (!cell)
			return failure(
				input,
				'missing-field-cell',
				`Caustic field is missing receiver cell ${cellId}.`,
			);
		if (cell.combinedValues.length !== 3)
			return failure(
				input,
				'unsupported-field-dimension',
				`Caustic cell ${cellId} does not have 3 channels.`,
			);
		for (let channel = 0; channel < cell.combinedValues.length; channel++) {
			const value = cell.combinedValues[channel]!;
			if (!Number.isFinite(value))
				return failure(
					input,
					'non-finite-caustic-field',
					`Caustic cell ${cellId} contains a non-finite value.`,
				);
			const signedLane =
				input.spectralFirst === true && input.field.channelSignedness[channel] === true;
			if (value < 0 && !signedLane)
				return failure(
					input,
					'negative-caustic-irradiance',
					`Caustic cell ${cellId} contains negative irradiance.`,
				);
		}
	}
	if (input.rawField && !(input as CausticRhsInput).resident) {
		const scaling = verifyReconstructedFieldScaling(input.rawField, input.field);
		if (!scaling.ok)
			return failure(
				input,
				'scaling-mismatch',
				`Caustic field violates the factor-of-N scaling invariant: ${scaling.issues[0] ?? 'unknown'}.`,
			);
	}
	const targets = buildCausticD1PatchTargets({
		set: input.set,
		bindings: input.bindings,
	});
	if (!targets.ok) return failure(input, targets.reason, targets.message);
	const response = resolveCellResponse({
		mesh: input.mesh,
		reflectance: input.reflectance,
		targets,
		...(input.responseByCell ? { responseByCell: input.responseByCell } : {}),
	});
	if (!response.ok) return failure(input, response.reason, response.message);
	const hasBoundedQuadrature = response.leaves.some(
		(cell) => cell.coverageMethod === 'bounded-quadrature',
	);
	const csr = integrateViaRestrictionCsr({
		mesh: input.mesh,
		field: input.field,
		set: input.set,
		targets,
		responseByCell: response.responseByCell,
		allowUncoveredPatches: hasBoundedQuadrature,
	});
	if (csr.kind === 'failure') return failure(input, csr.reason, csr.message);
	const n = input.set.patches.length;
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	const naiveProduct = new Float64Array(3 * n);
	const restrictionDifference = new Float64Array(3 * n);
	let areaUncertaintyM2: number;
	let maxRowAreaMarginErrorM2: number;
	let maxColumnOverflowM2: number;
	let maxColumnUndercoverageM2: number;
	let productFluxRelativeError: readonly number[] | null = null;
	let totalFluxRelativeError: readonly number[] | null = null;
	const labels: string[] = [];
	if (csr.kind === 'ok') {
		rhs.set(csr.rhs);
		incident.set(csr.incident);
		naiveProduct.set(csr.naiveProduct);
		restrictionDifference.set(csr.restrictionDifference);
		areaUncertaintyM2 = csr.areaUncertaintyM2;
		maxRowAreaMarginErrorM2 = csr.maxRowAreaMarginErrorM2;
		maxColumnOverflowM2 = csr.maxColumnOverflowM2;
		maxColumnUndercoverageM2 = csr.maxColumnUndercoverageM2;
		productFluxRelativeError = csr.productFluxRelativeError;
		totalFluxRelativeError = csr.totalFluxRelativeError;
		labels.push('d1-restriction-csr');
	} else {
		const integrated = integrateReconstructedRhsProducts({
			mesh: input.mesh,
			field: input.field,
			footprints: targets.footprints,
			responseByCell: response.responseByCell,
			options: {
				requireFullCellCoverage: true,
				allowUncoveredArea: hasBoundedQuadrature,
				allowProvisional: permitProvisional,
				...(input.maxAreaUncertaintyM2 !== undefined
					? { maxAreaUncertaintyM2: input.maxAreaUncertaintyM2 }
					: {}),
			},
		});
		if (!integrated.ok)
			return failure(input, `rhs-integration-${integrated.reason}`, integrated.message);
		const patchIndex = new Map(input.set.patches.map((patch, index) => [patch.key, index]));
		for (const footprint of integrated.result.footprints) {
			const index = patchIndex.get(footprint.footprintId);
			if (index === undefined)
				return failure(
					input,
					'unknown-footprint',
					`Integrated footprint ${footprint.footprintId} does not name a D1 patch.`,
				);
			for (let channel = 0; channel < 3; channel++) {
				const offset = index * 3 + channel;
				rhs[offset] = footprint.meanProduct[channel]!;
				incident[offset] = footprint.fieldMean[channel]!;
				naiveProduct[offset] = footprint.productOfAverages[channel]!;
				restrictionDifference[offset] = footprint.restrictionDifference[channel]!;
			}
		}
		const diagnostics = integrated.result.diagnostics;
		areaUncertaintyM2 = diagnostics.totalAreaUncertaintyM2;
		maxRowAreaMarginErrorM2 = diagnostics.maxRowAreaMarginErrorM2;
		maxColumnOverflowM2 = diagnostics.maxColumnOverflowM2;
		maxColumnUndercoverageM2 = diagnostics.maxColumnUndercoverageM2;
		productFluxRelativeError = diagnostics.productFluxRelativeError;
		totalFluxRelativeError = diagnostics.totalFluxRelativeError;
	}
	for (let i = 0; i < rhs.length; i++) {
		if (
			!Number.isFinite(rhs[i]!) ||
			!Number.isFinite(incident[i]!) ||
			!Number.isFinite(naiveProduct[i]!) ||
			!Number.isFinite(restrictionDifference[i]!)
		)
			return failure(
				input,
				'non-finite-caustic-rhs',
				'Integrated caustic RHS contains a non-finite value.',
			);
		const signedLane =
			input.spectralFirst === true && input.field.channelSignedness[i % 3] === true;
		if ((rhs[i]! < 0 || incident[i]! < 0) && !signedLane)
			return failure(
				input,
				'negative-caustic-rhs',
				'Integrated caustic RHS contains negative irradiance.',
			);
	}
	if (hasBoundedQuadrature) labels.push('bounded-quadrature-area-uncertainty');
	if (input.field.collapsedHistoryFraction > 0) labels.push('collapsed-history-bounded');
	if (input.field.diagnostics.maxInheritedCountFraction > 0)
		labels.push('inherited-history-bounded');
	if (input.spectralFirst === true) {
		labels.push('spectral-first-rhs');
		if (input.field.channelSignedness.some(Boolean)) labels.push('signed-spectral-lanes-preserved');
	}
	const status: 'qualified' | 'provisional' =
		input.field.status === 'provisional' ? 'provisional' : 'qualified';
	if (status === 'provisional') labels.push('provisional-diagnostic');
	const provenance = freezeContract<CausticRhsProvenance>({
		...baseProvenance(input, null),
		areaUncertaintyM2,
		maxRowAreaMarginErrorM2,
		maxColumnOverflowM2,
		maxColumnUndercoverageM2,
		productFluxRelativeError,
		totalFluxRelativeError,
		labels: Object.freeze(labels),
		...(csr.kind === 'ok' ? { restrictionCsr: Object.freeze(csr.provenance) } : {}),
		...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
	});
	return {
		ok: true,
		status,
		identity: input.identity,
		expected: input.expected,
		patchKeys: Object.freeze(input.set.patches.map((patch) => patch.key)),
		rhs,
		incident,
		naiveProduct,
		restrictionDifference,
		areaUncertaintyM2,
		provenance,
	};
}

/**
 * Decode Stage 2c packed pages fail-closed, verify page metadata/mass/nonnegativity,
 * and build the Q-only caustic RHS. Corrupt/unverified pages withhold.
 */
export function buildCausticQOnlyRhsFromPackedPages(input: {
	readonly pages: readonly (ArrayBuffer | Uint8Array)[];
	readonly mesh: ReceiverMesh;
	readonly set: PatchSet;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly reflectance: ReflectanceTable;
	readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
	readonly identity: DiffuseCausticIdentity;
	readonly expected: DiffuseCausticIdentity;
	readonly expectedFieldKey?: string;
	readonly expectedChannelUnits?: readonly string[];
	readonly sourceUnits?: SourceUnits;
	readonly expectedSourceUnits?: SourceUnits;
	readonly allowProvisional?: boolean;
	readonly diagnosticOptIn?: boolean;
	readonly certifiedBounds?: CausticRhsCertifiedBounds;
	readonly maxAreaUncertaintyM2?: number;
	readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
	/** Required field provenance; never defaulted, so provisional/collapsed pages fail closed. */
	readonly fieldStatus: 'measured' | 'provisional';
	readonly collapsedHistoryFraction: number;
	readonly maxInheritedCountFraction: number;
	readonly method?: ReconstructionMethod;
	readonly basisKey?: string;
	readonly channelUnits?: readonly string[];
	readonly spectralFirst?: boolean;
}): CausticQOnlyRhsResult {
	const decoded = decodeReceiverPageBuffers(input.pages);
	const fallbackField: ReconstructedReceiverField = {
		contract: 'g4-reconstructed-receiver-field/v1',
		status: input.fieldStatus,
		method: input.method ?? 'neumann-diffusion',
		effectiveMethodBySource: {},
		basisKey: input.basisKey ?? input.expected.basisKey,
		dimension: 3,
		channelSignedness: [false, false, false],
		channelUnits: input.channelUnits ?? input.expectedChannelUnits ?? ['W', 'W', 'W'],
		cellIds: [],
		cells: {},
		sources: {},
		collapsedHistoryFraction: input.collapsedHistoryFraction,
		omittedMassBound: 0,
		diagnostics: {
			operatorFallbackSources: [],
			maxResidual: 0,
			minPhysicalValue: 0,
			negativePhysicalThreshold: 1e-9,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: input.maxInheritedCountFraction,
		},
	};
	const failureInput = {
		field: fallbackField,
		identity: input.identity,
		expected: input.expected,
		allowProvisional: input.allowProvisional,
		diagnosticOptIn: input.diagnosticOptIn,
		sourceUnits: input.sourceUnits,
		certifiedBounds: input.certifiedBounds,
	};
	if (
		(input.fieldStatus !== 'measured' && input.fieldStatus !== 'provisional') ||
		!Number.isFinite(input.collapsedHistoryFraction) ||
		input.collapsedHistoryFraction < 0 ||
		!Number.isFinite(input.maxInheritedCountFraction) ||
		input.maxInheritedCountFraction < 0
	)
		return failure(
			failureInput,
			'invalid-field-provenance',
			'Packed pages require explicit fieldStatus, collapsedHistoryFraction and maxInheritedCountFraction provenance.',
		);
	if (!decoded.ok)
		return failure(failureInput, `corrupt-page-${decoded.reason}`, decoded.message, {
			fieldKey: input.expectedFieldKey,
		});
	if (input.expectedFieldKey !== undefined && decoded.fieldKey !== input.expectedFieldKey)
		return failure(
			failureInput,
			'field-key-mismatch',
			`Decoded page fieldKey ${decoded.fieldKey ?? '(missing)'} disagrees with expected ${input.expectedFieldKey}.`,
		);
	if (decoded.dimension !== 3)
		return failure(
			failureInput,
			'unsupported-field-dimension',
			'Stage 3a packed pages must carry a 3-channel RGB field.',
		);
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	if (decoded.cellIds.length !== leaves.length)
		return failure(
			failureInput,
			'field-mesh-cell-count',
			'Decoded page cell count disagrees with receiver leaves.',
		);
	const cells: Record<string, ReconstructedReceiverCell> = {};
	const decodedMass = [0, 0, 0];
	for (let index = 0; index < leaves.length; index++) {
		const leaf = leaves[index]!;
		const cellId = decoded.cellIds[index]!;
		if (cellId !== leaf.cellId)
			return failure(
				failureInput,
				'field-missing-cell',
				`Decoded page cell ${cellId} does not match receiver leaf ${leaf.cellId}.`,
			);
		const area = decoded.coveredAreasM2[index]!;
		if (Math.abs(area - leaf.coveredAreaM2) > areaTolerance(Math.max(area, leaf.coveredAreaM2)))
			return failure(
				failureInput,
				'field-covered-area-mismatch',
				`Decoded cell ${cellId} area disagrees with receiver mesh.`,
			);
		const values = decoded.valuesByCell[cellId];
		if (!values || values.length !== 3)
			return failure(
				failureInput,
				'invalid-field-value',
				`Decoded cell ${cellId} does not have 3 values.`,
			);
		for (let channel = 0; channel < 3; channel++) {
			const value = values[channel]!;
			if (!Number.isFinite(value))
				return failure(
					failureInput,
					'non-finite-caustic-field',
					`Decoded cell ${cellId} contains a non-finite value.`,
				);
			const signedLane =
				input.spectralFirst === true && decoded.channelSignedness[channel] === true;
			if (value < 0 && !signedLane)
				return failure(
					failureInput,
					'negative-caustic-irradiance',
					`Decoded cell ${cellId} contains negative irradiance.`,
				);
			decodedMass[channel] = decodedMass[channel]! + area * Math.abs(value);
		}
		cells[cellId] = {
			cellId,
			coveredAreaM2: area,
			combinedValues: Object.freeze([...values]),
			perSource: {},
		};
	}
	const totalArea = leaves.reduce((sum, leaf) => sum + leaf.coveredAreaM2, 0);
	const massTolerance = totalArea * decoded.precisionBound * 2 + 1e-9;
	for (let channel = 0; channel < 3; channel++) {
		if (Math.abs(decodedMass[channel]! - decoded.weightedAbsMass[channel]!) > massTolerance)
			return failure(
				failureInput,
				'page-mass-mismatch',
				`Decoded page weighted mass for channel ${channel} disagrees with payload.`,
			);
	}
	const field: ReconstructedReceiverField = {
		contract: 'g4-reconstructed-receiver-field/v1',
		status: input.fieldStatus,
		method: input.method ?? 'neumann-diffusion',
		effectiveMethodBySource: {},
		basisKey: input.basisKey ?? input.expected.basisKey,
		dimension: 3,
		channelSignedness: decoded.channelSignedness,
		channelUnits: input.channelUnits ?? input.expectedChannelUnits ?? ['W', 'W', 'W'],
		cellIds: [...decoded.cellIds],
		cells,
		sources: {},
		collapsedHistoryFraction: input.collapsedHistoryFraction,
		omittedMassBound: 0,
		diagnostics: {
			operatorFallbackSources: [],
			maxResidual: 0,
			minPhysicalValue: 0,
			negativePhysicalThreshold: 1e-9,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: input.maxInheritedCountFraction,
		},
	};
	return buildCausticQOnlyRhs({
		mesh: input.mesh,
		field,
		set: input.set,
		bindings: input.bindings,
		reflectance: input.reflectance,
		...(input.responseByCell ? { responseByCell: input.responseByCell } : {}),
		identity: input.identity,
		expected: input.expected,
		...(input.expectedChannelUnits ? { expectedChannelUnits: input.expectedChannelUnits } : {}),
		...(input.sourceUnits ? { sourceUnits: input.sourceUnits } : {}),
		...(input.expectedSourceUnits ? { expectedSourceUnits: input.expectedSourceUnits } : {}),
		...(input.allowProvisional !== undefined ? { allowProvisional: input.allowProvisional } : {}),
		...(input.diagnosticOptIn !== undefined ? { diagnosticOptIn: input.diagnosticOptIn } : {}),
		...(input.certifiedBounds ? { certifiedBounds: input.certifiedBounds } : {}),
		...(input.spectralFirst !== undefined ? { spectralFirst: input.spectralFirst } : {}),
		...(input.maxAreaUncertaintyM2 !== undefined
			? { maxAreaUncertaintyM2: input.maxAreaUncertaintyM2 }
			: {}),
		...(input.isLive ? { isLive: input.isLive } : {}),
		...(input.expectedFieldKey !== undefined ? { fieldKey: input.expectedFieldKey } : {}),
	});
}

/**
 * A8 linear gain rescale without retracing Stage 2a roots: recompute combined
 * values from per-source `valuesBase` and `resolveGain`. Hidden sources have
 * factor 0 and reactivate linearly.
 */
export function rescaleReconstructedFieldGains(input: {
	readonly field: ReconstructedReceiverField;
	readonly gains: Readonly<Record<string, number>>;
	readonly baseGains?: Readonly<Record<string, number>>;
}):
	| { readonly ok: true; readonly field: ReconstructedReceiverField }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	const sourceIds = new Set<string>([
		...Object.keys(input.field.sources),
		...Object.keys(input.gains),
		...Object.keys(input.baseGains ?? {}),
	]);
	for (const cell of Object.values(input.field.cells))
		for (const sourceId of Object.keys(cell.perSource)) sourceIds.add(sourceId);
	const factors = new Map<string, number>();
	for (const sourceId of sourceIds) {
		const source = input.field.sources[sourceId];
		const baseGain = input.baseGains?.[sourceId] ?? source?.baseGain;
		const gain = input.gains[sourceId] ?? source?.baseGain ?? baseGain;
		if (baseGain === undefined)
			return {
				ok: false,
				reason: 'missing-base-gain',
				message: `Source ${sourceId} has no base gain for rescaling.`,
			};
		if (gain === undefined)
			return {
				ok: false,
				reason: 'missing-gain',
				message: `Source ${sourceId} has no gain for rescaling.`,
			};
		const resolved = resolveGain(gain, baseGain);
		if (!resolved.ok)
			return {
				ok: false,
				reason: 'invalid-gain',
				message: resolved.issues[0]?.message ?? `Invalid gain for source ${sourceId}.`,
			};
		factors.set(sourceId, resolved.value.factor);
	}
	const cells: Record<string, ReconstructedReceiverCell> = {};
	for (const cellId of input.field.cellIds) {
		const cell = input.field.cells[cellId];
		if (!cell)
			return {
				ok: false,
				reason: 'missing-field-cell',
				message: `Field is missing receiver cell ${cellId}.`,
			};
		const perSource: Record<string, ReconstructedReceiverCell['perSource'][string]> = {};
		const combined = new Array<number>(input.field.dimension).fill(0);
		const entries = Object.entries(cell.perSource);
		if (entries.length === 0) {
			return {
				ok: false,
				reason: 'missing-per-source-base',
				message: `Cell ${cellId} has no per-source base values to rescale.`,
			};
		}
		for (const [sourceId, entry] of entries) {
			const factor = factors.get(sourceId) ?? 1;
			if (entry.valuesBase.length !== input.field.dimension)
				return {
					ok: false,
					reason: 'dimension-mismatch',
					message: `Cell ${cellId} source ${sourceId} valuesBase dimension disagrees with field.`,
				};
			for (let channel = 0; channel < input.field.dimension; channel++)
				combined[channel] = combined[channel]! + entry.valuesBase[channel]! * factor;
			perSource[sourceId] = {
				...entry,
				gainFactor: factor,
			};
		}
		cells[cellId] = {
			...cell,
			combinedValues: Object.freeze(combined),
			perSource,
		};
	}
	const sources: Record<string, ReconstructedReceiverField['sources'][string]> = {};
	for (const [sourceId, source] of Object.entries(input.field.sources)) {
		const factor = factors.get(sourceId) ?? source.gainFactor;
		sources[sourceId] = {
			...source,
			gainFactor: factor,
			totalFluxReconstructed: source.totalFluxBase.map((value) => value * factor),
		};
	}
	for (const sourceId of sourceIds) {
		if (sources[sourceId]) continue;
		const baseGain = input.baseGains?.[sourceId] ?? 1;
		sources[sourceId] = {
			baseGain,
			roots: 0,
			gainFactor: factors.get(sourceId) ?? 0,
			totalFluxBase: new Array<number>(input.field.dimension).fill(0),
			totalFluxReconstructed: new Array<number>(input.field.dimension).fill(0),
			conservationRelativeError: new Array<number>(input.field.dimension).fill(0),
			bandwidthRadiusMByCell: {},
		};
	}
	return {
		ok: true,
		field: freezeContract<ReconstructedReceiverField>({
			...input.field,
			cellIds: [...input.field.cellIds],
			cells,
			sources,
		}),
	};
}

/** Build the engine request from a Stage 3a RHS result (fail-closed on failure). */
export function causticRhsToDiffuseRequest(
	result: CausticQOnlyRhsResult,
	options: {
		readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
		readonly bytes?: number;
		/** WS8: signed linear spectral lanes; lets signed RHS/incident reach D1. */
		readonly signedSpectral?: boolean;
	} = {},
): DiffuseCausticRequest {
	if (!result.ok)
		return {
			status: 'withheld',
			identity: result.identity,
			expected: result.expected,
			patchKeys: [],
			rhs: new Float64Array(0),
			provenance: result.provenance,
			reason: result.reason,
			allowProvisional: false,
			...(options.isLive ? { isLive: options.isLive } : {}),
		};
	return {
		status: result.status,
		identity: result.identity,
		expected: result.expected,
		patchKeys: result.patchKeys,
		rhs: result.rhs,
		incident: result.incident,
		provenance: result.provenance,
		reason: null,
		allowProvisional: result.status === 'provisional',
		...(options.isLive ? { isLive: options.isLive } : {}),
		...(options.bytes !== undefined ? { bytes: options.bytes } : {}),
		...(options.signedSpectral === true ? { signedSpectral: true } : {}),
	};
}

async function buildCausticD1PatchTargetsCooperative(
	input: {
		readonly set: PatchSet;
		readonly bindings: readonly V1PatchChartBinding[];
	},
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<CausticPatchTargets | CausticPatchTargetsFailure> {
	const bindingByKey = new Map<string, V1PatchChartBinding>();
	for (let i = 0; i < input.bindings.length; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop)))
			return { ok: false, reason: 'cancelled', message: 'Cooperative RHS build cancelled.' };
		const binding = input.bindings[i]!;
		if (bindingByKey.has(binding.patchKey))
			return {
				ok: false,
				reason: 'duplicate-patch-binding',
				message: `Duplicate V1 chart binding for patch ${binding.patchKey}.`,
			};
		bindingByKey.set(binding.patchKey, binding);
	}
	const footprints: ReceiverFootprint[] = [];
	const projectedByPatchKey = new Map<
		string,
		{
			readonly binding: V1PatchChartBinding;
			readonly polygons: readonly Polygon2[];
			readonly area: number;
		}
	>();
	for (let pi = 0; pi < input.set.patches.length; pi++) {
		if (pi > 0 && (pi % 32 === 0 || clock.shouldYield()) && !(await clock.checkpoint(shouldStop)))
			return { ok: false, reason: 'cancelled', message: 'Cooperative RHS build cancelled.' };
		const patch = input.set.patches[pi]!;
		const binding = bindingByKey.get(patch.key);
		if (!binding)
			return {
				ok: false,
				reason: 'patch-binding-missing',
				message: `D1 patch ${patch.key} has no V1 chart binding.`,
			};
		if (patch.samplingKey !== undefined)
			return {
				ok: false,
				reason: 'local-frame-patch-unsupported',
				message: `D1 patch ${patch.key} is in a D4 local frame; Stage 3a requires world patches.`,
			};
		if (patch.path !== binding.path || patch.range !== binding.range || patch.side !== binding.side)
			return {
				ok: false,
				reason: 'patch-binding-mismatch',
				message: `D1 patch ${patch.key} ownership disagrees with its V1 chart binding.`,
			};
		const bindingPhysicalArea = binding.area * binding.chartAreaScaleM2;
		if (
			Math.abs(patch.area - bindingPhysicalArea) >
			areaTolerance(Math.max(patch.area, bindingPhysicalArea))
		)
			return {
				ok: false,
				reason: 'patch-area-mismatch',
				message: `D1 patch ${patch.key} area ${patch.area} disagrees with V1 binding physical area ${bindingPhysicalArea}.`,
			};
		const pieces: FootprintPiece[] = [];
		const polygons: Polygon2[] = [];
		let area = 0;
		const triangleCount = Math.floor(binding.triangles.length / 9);
		for (let t = 0; t < triangleCount; t++) {
			const polygon = projectTriangle(binding, binding.triangles, t);
			if (!polygon) continue;
			const pieceArea = polygonArea(polygon);
			if (!(pieceArea > 0)) continue;
			polygons.push(polygon);
			area += pieceArea;
			pieces.push({
				chartKey: binding.chartKey,
				chartAreaScaleM2: binding.chartAreaScaleM2,
				polygon,
				ownership: {
					domainKey: `v1-domain:${binding.path}`,
					occurrencePath: binding.path,
					side: binding.side === 0 ? 'front' : 'back',
					component: binding.component,
					barrierGroup: binding.barrierGroup,
				},
			});
		}
		if (pieces.length === 0 || !(area > 0))
			return {
				ok: false,
				reason: 'empty-patch-footprint',
				message: `D1 patch ${patch.key} projects to an empty V1 chart footprint.`,
			};
		if (Math.abs(area - binding.area) > areaTolerance(Math.max(area, binding.area)))
			return {
				ok: false,
				reason: 'projected-area-mismatch',
				message: `D1 patch ${patch.key} projected area ${area} disagrees with binding area ${binding.area}.`,
			};
		footprints.push({ footprintId: patch.key, pieces });
		projectedByPatchKey.set(patch.key, { binding, polygons, area });
	}
	return {
		ok: true,
		footprints,
		projectedByPatchKey,
		underDielectric: underDielectricPatches(input.bindings),
	};
}

async function resolveCellResponseCooperative(
	input: {
		readonly mesh: ReceiverMesh;
		readonly reflectance: ReflectanceTable;
		readonly targets: CausticPatchTargets;
		readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
		readonly overlaps?: Overlaps | undefined;
	},
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<
	| {
			readonly ok: true;
			readonly leaves: readonly ReceiverCell[];
			readonly responseByCell: Readonly<Record<string, readonly number[]>>;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string }
> {
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	const responseByCell: Record<string, readonly number[]> = {};
	const patchesOf = patchesByChart(input.targets);
	const locate = bindingLocator(patchesOf);
	/** The material under each cell of a chart, once one of its cells asks. */
	const materialsBelow = new Map<string, readonly (string | undefined)[]>();
	const charts = receiverCharts(input.mesh);
	const places = new Map<string, number>();
	const materialBelow = (cell: ReceiverCell): string | undefined => {
		const chart = charts.get(cell.chartKey);
		if (!chart) return locate(cell)?.material;
		let own = materialsBelow.get(cell.chartKey);
		if (!own) {
			const patches = patchesOf.get(cell.chartKey) ?? [];
			own = input.overlaps?.materialsOf(chart, patches);
			if (!own) {
				const found = chart.cells.map((at) => locate(at)?.material);
				own = found;
				if (found.every((material) => material !== undefined))
					input.overlaps?.addMaterials(chart, { patches, materials: found as string[] });
			}
			materialsBelow.set(cell.chartKey, own);
		}
		// Leaves come by ascending id, and so do the cells of a chart.
		const place = places.get(cell.chartKey) ?? 0;
		places.set(cell.chartKey, place + 1);
		return own[place];
	};
	for (let li = 0; li < leaves.length; li++) {
		if (li > 0 && (li % 128 === 0 || clock.shouldYield()) && !(await clock.checkpoint(shouldStop)))
			return { ok: false, reason: 'cancelled', message: 'Cooperative RHS build cancelled.' };
		const cell = leaves[li]!;
		if (input.responseByCell) {
			const direct = input.responseByCell[cell.cellId];
			if (
				!direct ||
				direct.length !== 3 ||
				!direct.every((value) => Number.isFinite(value) && value >= 0)
			)
				return {
					ok: false,
					reason: 'invalid-cell-response',
					message: `Receiver cell ${cell.cellId} response must be a finite nonnegative RGB vector.`,
				};
			responseByCell[cell.cellId] = [direct[0]!, direct[1]!, direct[2]!];
			continue;
		}
		const material = materialBelow(cell);
		if (material === undefined)
			return {
				ok: false,
				reason: 'cell-patch-binding-missing',
				message: `Receiver cell ${cell.cellId} has no matching D1 patch footprint.`,
			};
		const entry = input.reflectance.get(material);
		if (!entry)
			return {
				ok: false,
				reason: 'missing-cell-reflectance',
				message: `Receiver cell ${cell.cellId} material ${material} has no diffuse reflectance.`,
			};
		const rho = entry.rho;
		if (
			!Array.isArray(rho) ||
			rho.length !== 3 ||
			!rho.every((value) => Number.isFinite(value) && value >= 0)
		)
			return {
				ok: false,
				reason: 'invalid-cell-reflectance',
				message: `Receiver cell ${cell.cellId} diffuse reflectance must be a finite nonnegative RGB vector.`,
			};
		responseByCell[cell.cellId] = [rho[0], rho[1], rho[2]];
	}
	return { ok: true, leaves, responseByCell };
}

/** What every cell gives to every patch. Only a restriction that is whole is left for the next World. */
async function restrict(
	input: CausticRhsInput,
	targets: CausticPatchTargets,
	overlaps: Overlaps | undefined,
	clock: SliceClock,
	shouldStop?: () => boolean,
) {
	const response = await resolveCellResponseCooperative(
		{
			overlaps,
			mesh: input.mesh,
			reflectance: input.reflectance,
			targets,
			...(input.responseByCell ? { responseByCell: input.responseByCell } : {}),
		},
		clock,
		shouldStop,
	);
	if (!response.ok) return failure(input, response.reason, response.message);
	const hasBoundedQuadrature = response.leaves.some(
		(cell) => cell.coverageMethod === 'bounded-quadrature',
	);
	const integration = await runCooperativeSteps(
		restrictionCsrSteps({
			mesh: input.mesh,
			field: input.field,
			set: input.set,
			targets,
			responseByCell: response.responseByCell,
			allowUncoveredPatches: hasBoundedQuadrature,
			overlaps,
			collectGpuPayload: Boolean(input.gpuProjectQToPatches),
			late: input.resident !== undefined,
		}),
		clock,
		shouldStop,
	);
	if (!integration) return failure(input, 'cancelled', 'Cooperative RHS build cancelled.');
	const csr = integration.value;
	if (csr.kind === 'failure') return failure(input, csr.reason, csr.message);
	overlaps?.keep();
	return { response, hasBoundedQuadrature, csr };
}

/**
 * WS5/C20 cooperative Q-only caustic RHS builder. Cursor-slices field checks,
 * patch target projection, per-cell response resolution, and footprint product
 * integration while preserving identical math and fail-closed guards.
 */
export async function buildCausticQOnlyRhsCooperative(
	input: CausticRhsInput,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<CausticQOnlyRhsResult> {
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) {
		return failure(input, 'cancelled', 'Cooperative RHS build cancelled.');
	}
	if (input.isLive) {
		const live = input.isLive();
		if (!live.live)
			return failure(input, live.reason ?? 'store-released', 'Caustic RHS handle is not live.');
	}
	const mismatch = identityMismatch(input.identity, input.expected);
	if (mismatch)
		return failure(
			input,
			mismatch,
			'Caustic RHS identity does not match the current accepted snapshot/partition.',
		);
	if (
		input.expectedChannelUnits &&
		(input.field.channelUnits.length !== input.expectedChannelUnits.length ||
			input.field.channelUnits.some((unit, index) => unit !== input.expectedChannelUnits![index]))
	)
		return failure(
			input,
			'unit-mismatch',
			'Caustic field channel units disagree with the expected D1 field units.',
		);
	if (
		input.sourceUnits &&
		input.expectedSourceUnits &&
		!samePowerBasis(input.sourceUnits, input.expectedSourceUnits)
	)
		return failure(
			input,
			'unit-mismatch',
			'Caustic source units are incompatible with the expected D1 source units.',
		);
	if (input.field.basisKey !== input.expected.basisKey)
		return failure(
			input,
			'basis-key-mismatch',
			'Caustic field basis key disagrees with the expected D1 basis.',
		);
	if (input.field.status !== 'measured' && input.field.status !== 'provisional')
		return failure(
			input,
			'invalid-field-status',
			'Caustic field status must be explicit measured or provisional provenance.',
		);
	if (
		!Number.isFinite(input.field.collapsedHistoryFraction) ||
		input.field.collapsedHistoryFraction < 0 ||
		!Number.isFinite(input.field.diagnostics.maxInheritedCountFraction) ||
		input.field.diagnostics.maxInheritedCountFraction < 0
	)
		return failure(
			input,
			'invalid-history-provenance',
			'Caustic field collapsed/inherited history fractions must be finite and nonnegative.',
		);
	const permitProvisional = input.allowProvisional === true || input.diagnosticOptIn === true;
	if (input.field.status === 'provisional' && !permitProvisional)
		return failure(
			input,
			'provisional-field-not-permitted',
			'Provisional caustic fields require explicit diagnostic opt-in.',
		);
	const certified = input.certifiedBounds ?? null;
	if (
		input.field.collapsedHistoryFraction > 0 &&
		(certified?.maxCollapsedFraction === undefined ||
			input.field.collapsedHistoryFraction > certified.maxCollapsedFraction)
	)
		return failure(
			input,
			'replay-required',
			'Collapsed/inherited caustic history has no certified bound; replay is required.',
		);
	if (
		input.field.diagnostics.maxInheritedCountFraction > 0 &&
		(certified?.maxInheritedCountFraction === undefined ||
			input.field.diagnostics.maxInheritedCountFraction > certified.maxInheritedCountFraction)
	)
		return failure(
			input,
			'replay-required',
			'Inherited caustic history has no certified bound; replay is required.',
		);
	if (input.field.dimension !== 3 || input.field.channelSignedness.length !== 3)
		return failure(
			input,
			'unsupported-field-dimension',
			'Stage 3a Q-only caustic RHS requires a 3-channel RGB receiver field.',
		);
	for (let i = 0; !input.resident && i < input.field.cellIds.length; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop)))
			return failure(input, 'cancelled', 'Cooperative RHS build cancelled.');
		const cellId = input.field.cellIds[i]!;
		const cell = input.field.cells[cellId];
		if (!cell)
			return failure(
				input,
				'missing-field-cell',
				`Caustic field is missing receiver cell ${cellId}.`,
			);
		if (cell.combinedValues.length !== 3)
			return failure(
				input,
				'unsupported-field-dimension',
				`Caustic cell ${cellId} does not have 3 channels.`,
			);
		for (let channel = 0; channel < cell.combinedValues.length; channel++) {
			const value = cell.combinedValues[channel]!;
			if (!Number.isFinite(value))
				return failure(
					input,
					'non-finite-caustic-field',
					`Caustic cell ${cellId} contains a non-finite value.`,
				);
			const signedLane =
				input.spectralFirst === true && input.field.channelSignedness[channel] === true;
			if (value < 0 && !signedLane)
				return failure(
					input,
					'negative-caustic-irradiance',
					`Caustic cell ${cellId} contains negative irradiance.`,
				);
		}
	}
	if (input.rawField && !(input as CausticRhsInput).resident) {
		const scaling = verifyReconstructedFieldScaling(input.rawField, input.field);
		if (!scaling.ok)
			return failure(
				input,
				'scaling-mismatch',
				`Caustic field violates the factor-of-N scaling invariant: ${scaling.issues[0] ?? 'unknown'}.`,
			);
	}
	const targets = await buildCausticD1PatchTargetsCooperative(
		{ set: input.set, bindings: input.bindings },
		clock,
		shouldStop,
	);
	if (!targets.ok) return failure(input, targets.reason, targets.message);
	const overlaps = input.kept?.open(input.mesh, input.set, input.bindings);
	const found = await restrict(input, targets, overlaps, clock, shouldStop).finally(() =>
		overlaps?.close(),
	);
	if (!('csr' in found)) return found;
	const { response, hasBoundedQuadrature, csr } = found;
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop)))
		return failure(input, 'cancelled', 'Cooperative RHS build cancelled.');
	const n = input.set.patches.length;
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	const naiveProduct = new Float64Array(3 * n);
	const restrictionDifference = new Float64Array(3 * n);
	let areaUncertaintyM2: number;
	let maxRowAreaMarginErrorM2: number;
	let maxColumnOverflowM2: number;
	let maxColumnUndercoverageM2: number;
	let productFluxRelativeError: readonly number[] | null = null;
	let totalFluxRelativeError: readonly number[] | null = null;
	const labels: string[] = [];
	const { resident } = input;
	if (resident) {
		const found =
			csr.kind === 'ok' && csr.gpuPayload && input.gpuProjectQToPatches
				? await residentRhs(input, resident, csr.gpuPayload, input.gpuProjectQToPatches)
				: null;
		// Whoever has the light then brings it here and asks again.
		if (!found || csr.kind !== 'ok')
			return failure(input, 'light-on-gpu', 'The GPU could not hand its light to the patches.');
		rhs.set(found.rhs);
		incident.set(found.incident);
		naiveProduct.set(found.naiveProduct);
		for (let k = 0; k < 3 * n; k++) restrictionDifference[k] = rhs[k]! - naiveProduct[k]!;
		productFluxRelativeError = Object.freeze(found.productError);
		totalFluxRelativeError = Object.freeze(found.fluxError);
		areaUncertaintyM2 = csr.areaUncertaintyM2;
		maxRowAreaMarginErrorM2 = csr.maxRowAreaMarginErrorM2;
		maxColumnOverflowM2 = csr.maxColumnOverflowM2;
		maxColumnUndercoverageM2 = csr.maxColumnUndercoverageM2;
		labels.push('d1-restriction-gpu', 'd1-restriction-resident', 'd1-restriction-csr');
	} else if (csr.kind === 'ok') {
		let usedGpuProjection = false;
		if (input.gpuProjectQToPatches && csr.gpuPayload) {
			const gpuRes = await input.gpuProjectQToPatches({
				patchCount: csr.gpuPayload.patchCount,
				rowPtr: csr.gpuPayload.rowPtr,
				cellIdx: csr.gpuPayload.cellIdx,
				areaShare: csr.gpuPayload.areaShare,
				cellRho: csr.gpuPayload.cellRho,
				cellIrradiance: csr.gpuPayload.cellIrradiance!,
			});
			if (gpuRes && gpuRes.rhs.length === 3 * n) {
				let validGpu = true;
				const gpuTotals = [0, 0, 0];
				for (let p = 0; p < n && validGpu; p++) {
					const area = input.set.patches[p]!.area;
					for (let c = 0; c < 3; c++) {
						const o = p * 3 + c;
						const rVal = gpuRes.rhs[o]!;
						const iVal = gpuRes.incident[o]!;
						const nVal = gpuRes.naiveProduct[o]!;
						if (!Number.isFinite(rVal) || !Number.isFinite(iVal) || !Number.isFinite(nVal)) {
							validGpu = false;
							break;
						}
						const signedLane =
							input.spectralFirst === true && input.field.channelSignedness[c] === true;
						if ((rVal < 0 || iVal < 0) && !signedLane) {
							validGpu = false;
							break;
						}
						gpuTotals[c]! += area * rVal;
					}
				}
				const gpuRel = [0, 0, 0];
				if (validGpu) {
					for (let c = 0; c < 3; c++) {
						const csrTot = csr.gpuPayload.csrTotals[c]!;
						const csrScale = Math.max(1, Math.abs(csrTot));
						if (!(Math.abs(gpuTotals[c]! - csrTot) / csrScale <= 1e-4)) {
							validGpu = false;
							break;
						}
						const direct = csr.gpuPayload.directTotals[c]!;
						const scale = Math.max(1, Math.abs(direct));
						gpuRel[c] = Math.abs(gpuTotals[c]! - direct) / scale;
					}
				}
				if (validGpu) {
					usedGpuProjection = true;
					rhs.set(gpuRes.rhs);
					incident.set(gpuRes.incident);
					naiveProduct.set(gpuRes.naiveProduct);
					for (let k = 0; k < 3 * n; k++) {
						restrictionDifference[k] = gpuRes.rhs[k]! - gpuRes.naiveProduct[k]!;
					}
					productFluxRelativeError = Object.freeze(gpuRel);
					totalFluxRelativeError = Object.freeze(gpuRel);
					labels.push('d1-restriction-gpu');
				}
			}
		}
		if (!usedGpuProjection) {
			rhs.set(csr.rhs);
			incident.set(csr.incident);
			naiveProduct.set(csr.naiveProduct);
			restrictionDifference.set(csr.restrictionDifference);
			productFluxRelativeError = csr.productFluxRelativeError;
			totalFluxRelativeError = csr.totalFluxRelativeError;
		}
		areaUncertaintyM2 = csr.areaUncertaintyM2;
		maxRowAreaMarginErrorM2 = csr.maxRowAreaMarginErrorM2;
		maxColumnOverflowM2 = csr.maxColumnOverflowM2;
		maxColumnUndercoverageM2 = csr.maxColumnUndercoverageM2;
		labels.push('d1-restriction-csr');
	} else {
		const integrated = await integrateReconstructedRhsProductsCooperative(
			{
				mesh: input.mesh,
				field: input.field,
				footprints: targets.footprints,
				responseByCell: response.responseByCell,
				options: {
					requireFullCellCoverage: true,
					allowUncoveredArea: hasBoundedQuadrature,
					allowProvisional: permitProvisional,
					...(input.maxAreaUncertaintyM2 !== undefined
						? { maxAreaUncertaintyM2: input.maxAreaUncertaintyM2 }
						: {}),
				},
			},
			clock,
			shouldStop,
		);
		if (!integrated.ok) {
			if (integrated.reason === 'cancelled')
				return failure(input, 'cancelled', 'Cooperative RHS build cancelled.');
			return failure(input, `rhs-integration-${integrated.reason}`, integrated.message);
		}
		const patchIndex = new Map(input.set.patches.map((patch, index) => [patch.key, index]));
		for (let fi = 0; fi < integrated.result.footprints.length; fi++) {
			if (fi > 0 && fi % 256 === 0 && !(await clock.checkpoint(shouldStop)))
				return failure(input, 'cancelled', 'Cooperative RHS build cancelled.');
			const footprint = integrated.result.footprints[fi]!;
			const index = patchIndex.get(footprint.footprintId);
			if (index === undefined)
				return failure(
					input,
					'unknown-footprint',
					`Integrated footprint ${footprint.footprintId} does not name a D1 patch.`,
				);
			for (let channel = 0; channel < 3; channel++) {
				const offset = index * 3 + channel;
				rhs[offset] = footprint.meanProduct[channel]!;
				incident[offset] = footprint.fieldMean[channel]!;
				naiveProduct[offset] = footprint.productOfAverages[channel]!;
				restrictionDifference[offset] = footprint.restrictionDifference[channel]!;
			}
		}
		const diagnostics = integrated.result.diagnostics;
		areaUncertaintyM2 = diagnostics.totalAreaUncertaintyM2;
		maxRowAreaMarginErrorM2 = diagnostics.maxRowAreaMarginErrorM2;
		maxColumnOverflowM2 = diagnostics.maxColumnOverflowM2;
		maxColumnUndercoverageM2 = diagnostics.maxColumnUndercoverageM2;
		productFluxRelativeError = diagnostics.productFluxRelativeError;
		totalFluxRelativeError = diagnostics.totalFluxRelativeError;
	}
	for (let i = 0; i < rhs.length; i++) {
		if (
			!Number.isFinite(rhs[i]!) ||
			!Number.isFinite(incident[i]!) ||
			!Number.isFinite(naiveProduct[i]!) ||
			!Number.isFinite(restrictionDifference[i]!)
		)
			return failure(
				input,
				'non-finite-caustic-rhs',
				'Integrated caustic RHS contains a non-finite value.',
			);
		const signedLane =
			input.spectralFirst === true && input.field.channelSignedness[i % 3] === true;
		if ((rhs[i]! < 0 || incident[i]! < 0) && !signedLane)
			return failure(
				input,
				'negative-caustic-rhs',
				'Integrated caustic RHS contains negative irradiance.',
			);
	}
	if (hasBoundedQuadrature) labels.push('bounded-quadrature-area-uncertainty');
	if (input.field.collapsedHistoryFraction > 0) labels.push('collapsed-history-bounded');
	if (input.field.diagnostics.maxInheritedCountFraction > 0)
		labels.push('inherited-history-bounded');
	if (input.spectralFirst === true) {
		labels.push('spectral-first-rhs');
		if (input.field.channelSignedness.some(Boolean)) labels.push('signed-spectral-lanes-preserved');
	}
	const status: 'qualified' | 'provisional' =
		input.field.status === 'provisional' ? 'provisional' : 'qualified';
	if (status === 'provisional') labels.push('provisional-diagnostic');
	const provenance = freezeContract<CausticRhsProvenance>({
		...baseProvenance(input, null),
		areaUncertaintyM2,
		maxRowAreaMarginErrorM2,
		maxColumnOverflowM2,
		maxColumnUndercoverageM2,
		productFluxRelativeError,
		totalFluxRelativeError,
		labels: Object.freeze(labels),
		...(csr.kind === 'ok' ? { restrictionCsr: Object.freeze(csr.provenance) } : {}),
		...(input.fieldKey !== undefined ? { fieldKey: input.fieldKey } : {}),
	});
	return {
		ok: true,
		status,
		identity: input.identity,
		expected: input.expected,
		patchKeys: Object.freeze(input.set.patches.map((patch) => patch.key)),
		rhs,
		incident,
		naiveProduct,
		restrictionDifference,
		areaUncertaintyM2,
		provenance,
	};
}
