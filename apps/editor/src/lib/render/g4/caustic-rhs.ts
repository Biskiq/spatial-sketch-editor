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
import type { DiffuseCausticIdentity, DiffuseCausticRequest } from '../diffuse/engine-types';
import type { PatchSet } from '../diffuse/exchange';
import type { ReflectanceTable } from '../diffuse/types';
import { compareCodeUnits, freezeContract } from './contract';
import type { SliceClock } from '../optics/cooperative';
import {
	intersectPolygonsArea,
	polygonArea,
	polygonBox,
	separatedBoxes,
	type Point2,
	type Polygon2,
} from './chart-geometry';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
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
	return { ok: true, footprints, projectedByPatchKey };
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
		let best: { binding: V1PatchChartBinding; overlap: number } | null = null;
		for (const projected of input.targets.projectedByPatchKey.values()) {
			const binding = projected.binding;
			if (binding.chartKey !== cell.chartKey) continue;
			if (binding.path !== cell.occurrencePath) continue;
			if (binding.side !== (cell.side === 'front' ? 0 : 1)) continue;
			if (binding.component !== cell.component) continue;
			if (binding.barrierGroup !== cell.barrierGroup) continue;
			const overlap = bindingOverlap(projected, cell);
			if (overlap <= areaTolerance(cell.coveredAreaM2)) continue;
			if (!best || overlap > best.overlap) best = { binding, overlap };
		}
		if (!best)
			return {
				ok: false,
				reason: 'cell-patch-binding-missing',
				message: `Receiver cell ${cell.cellId} has no matching D1 patch footprint.`,
			};
		const entry = input.reflectance.get(best.binding.material);
		if (!entry)
			return {
				ok: false,
				reason: 'missing-cell-reflectance',
				message: `Receiver cell ${cell.cellId} material ${best.binding.material} has no diffuse reflectance.`,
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
	if (input.rawField) {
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
	const n = input.set.patches.length;
	const patchIndex = new Map(input.set.patches.map((patch, index) => [patch.key, index]));
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	const naiveProduct = new Float64Array(3 * n);
	const restrictionDifference = new Float64Array(3 * n);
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
	const labels: string[] = [];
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
	const diagnostics = integrated.result.diagnostics;
	const provenance = freezeContract<CausticRhsProvenance>({
		...baseProvenance(input, null),
		areaUncertaintyM2: diagnostics.totalAreaUncertaintyM2,
		maxRowAreaMarginErrorM2: diagnostics.maxRowAreaMarginErrorM2,
		maxColumnOverflowM2: diagnostics.maxColumnOverflowM2,
		maxColumnUndercoverageM2: diagnostics.maxColumnUndercoverageM2,
		productFluxRelativeError: diagnostics.productFluxRelativeError,
		totalFluxRelativeError: diagnostics.totalFluxRelativeError,
		labels: Object.freeze(labels),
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
		areaUncertaintyM2: diagnostics.totalAreaUncertaintyM2,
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
	return { ok: true, footprints, projectedByPatchKey };
}

async function resolveCellResponseCooperative(
	input: {
		readonly mesh: ReceiverMesh;
		readonly reflectance: ReflectanceTable;
		readonly targets: CausticPatchTargets;
		readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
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
	// Index projected patch bindings by chartKey so each leaf scans only its own chart.
	const projectedByChart = new Map<
		string,
		{
			readonly binding: V1PatchChartBinding;
			readonly polygons: readonly Polygon2[];
			readonly area: number;
		}[]
	>();
	for (const projected of input.targets.projectedByPatchKey.values()) {
		const list = projectedByChart.get(projected.binding.chartKey);
		if (list) list.push(projected);
		else projectedByChart.set(projected.binding.chartKey, [projected]);
	}
	const responseByCell: Record<string, readonly number[]> = {};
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
		let best: { binding: V1PatchChartBinding; overlap: number } | null = null;
		const chartCandidates = projectedByChart.get(cell.chartKey) ?? [];
		for (const projected of chartCandidates) {
			const binding = projected.binding;
			if (binding.path !== cell.occurrencePath) continue;
			if (binding.side !== (cell.side === 'front' ? 0 : 1)) continue;
			if (binding.component !== cell.component) continue;
			if (binding.barrierGroup !== cell.barrierGroup) continue;
			const overlap = bindingOverlap(projected, cell);
			if (overlap <= areaTolerance(cell.coveredAreaM2)) continue;
			if (!best || overlap > best.overlap) best = { binding, overlap };
		}
		if (!best)
			return {
				ok: false,
				reason: 'cell-patch-binding-missing',
				message: `Receiver cell ${cell.cellId} has no matching D1 patch footprint.`,
			};
		const entry = input.reflectance.get(best.binding.material);
		if (!entry)
			return {
				ok: false,
				reason: 'missing-cell-reflectance',
				message: `Receiver cell ${cell.cellId} material ${best.binding.material} has no diffuse reflectance.`,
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
	for (let i = 0; i < input.field.cellIds.length; i++) {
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
	if (input.rawField) {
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
	const response = await resolveCellResponseCooperative(
		{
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
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop)))
		return failure(input, 'cancelled', 'Cooperative RHS build cancelled.');
	const n = input.set.patches.length;
	const patchIndex = new Map(input.set.patches.map((patch, index) => [patch.key, index]));
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	const naiveProduct = new Float64Array(3 * n);
	const restrictionDifference = new Float64Array(3 * n);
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
	const labels: string[] = [];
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
	const diagnostics = integrated.result.diagnostics;
	const provenance = freezeContract<CausticRhsProvenance>({
		...baseProvenance(input, null),
		areaUncertaintyM2: diagnostics.totalAreaUncertaintyM2,
		maxRowAreaMarginErrorM2: diagnostics.maxRowAreaMarginErrorM2,
		maxColumnOverflowM2: diagnostics.maxColumnOverflowM2,
		maxColumnUndercoverageM2: diagnostics.maxColumnUndercoverageM2,
		productFluxRelativeError: diagnostics.productFluxRelativeError,
		totalFluxRelativeError: diagnostics.totalFluxRelativeError,
		labels: Object.freeze(labels),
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
		areaUncertaintyM2: diagnostics.totalAreaUncertaintyM2,
		provenance,
	};
}
