/**
 * G4 Stage 6b WS6-correct · production allocation, milestone planning and
 * terminal stopping policy.
 *
 * Implements `4–5 · Production allocation and stopping` from
 * `docs/plans/t2-light-and-form/ws6-correct.md`: objective construction from
 * independent validation pilots, the continuous cost relaxation closed form,
 * power-of-two target rounding with the 2²⁴ cap and predicted shortfall,
 * sparse caster handling, canonical 8-replicate production plans, milestone
 * ranges and the terminal `first` / `refining` / `settled` / `limited` state
 * machine. Withheld dispositions are never overwritten by a progress label.
 */
import type { BaseCells } from './receiver-areas';
import { drainSteps } from '../optics/cooperative';
import { validPlannedAims, type PlannedAims } from './path-budgets';
import { ws6CommitmentIssues } from './ws6-plan-commitment';
import {
	compareCodeUnits,
	encodeCanonicalElement,
	encodeCanonicalTuple,
	freezeContract,
	sealContract,
} from './contract';
import {
	intactWs6SealedTerminalTargetsSteps,
	sealWs6TerminalTargetsSteps,
	validWs6SealedTerminalTargets,
	ws6SealedTargetSources,
	ws6SparseReplicateVerdict,
	type Ws6SealedTerminalTargets,
	type Ws6SparseReplicateSums,
	type Ws6TerminalTargets,
} from './ws6-terminal-checks';

export {
	WS6_SPARSE_MAX_ROOT_FRACTION,
	WS6_SPARSE_POSITIVE_ROOT_MINIMUM,
} from './ws6-terminal-checks';

export const WS6_REPLICATE_COUNT = 8 as const;
export const WS6_BASE_ROOTS = 32768 as const;
export const WS6_SPARSE_CASTER_FLOOR_ROOTS = 2 ** 21;
export const WS6_TARGET_CAP_ROOTS = 2 ** 24;
export const WS6_CANONICAL_COMMIT_ROOTS = 256;

export type Ws6ObjectiveKind = 'integrated-shape' | 'peak' | 'flux' | 'other';
export type Ws6RegionKind =
	| 'chart-component'
	| 'voted-interior'
	| 'base-tile'
	| 'd1-patch'
	| 'display-footprint'
	| 'other';

export type Ws6AllocationObjective = {
	readonly objectiveId: string;
	readonly kind: Ws6ObjectiveKind;
	readonly regionId: string;
	readonly regionKind: Ws6RegionKind;
	/** Absolute target T (flux, density or declared channel units). */
	readonly target: number;
	readonly targetFraction: number | null;
	readonly scaleFloorApplied: boolean;
	readonly scaleFloorValue: number;
	readonly sparseRequired: boolean;
	readonly sparseReasons: readonly string[];
	readonly sparseSources: readonly string[];
	readonly pilotScale: number;
	/** Per-root score variance on all validation roots including zeros. */
	readonly vBySource: Readonly<Record<string, number>>;
	readonly deterministicZeroSources: readonly string[];
};

export type Ws6ObjectiveCreateResult =
	| { readonly ok: true; readonly objective: Ws6AllocationObjective }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function objectiveFailure(reason: string, message: string): Ws6ObjectiveCreateResult {
	return freezeContract({ ok: false as const, reason, message });
}

const OBJECTIVE_KINDS: readonly Ws6ObjectiveKind[] = ['integrated-shape', 'peak', 'flux', 'other'];
const REGION_KINDS: readonly Ws6RegionKind[] = [
	'chart-component',
	'voted-interior',
	'base-tile',
	'd1-patch',
	'display-footprint',
	'other',
];

export function createWs6Objective(input: {
	readonly objectiveId: string;
	readonly kind: Ws6ObjectiveKind;
	readonly regionId: string;
	readonly regionKind: Ws6RegionKind;
	readonly target: number;
	readonly targetFraction?: number | null;
	readonly scaleFloorApplied?: boolean;
	readonly scaleFloorValue?: number;
	readonly sparseRequired?: boolean;
	readonly sparseReasons?: readonly string[];
	readonly sparseSources?: readonly string[];
	readonly pilotScale?: number;
	readonly vBySource: Readonly<Record<string, number>>;
	readonly deterministicZeroSources?: readonly string[];
}): Ws6ObjectiveCreateResult {
	if (typeof input.objectiveId !== 'string' || input.objectiveId.length === 0)
		return objectiveFailure('invalid-objective-id', 'WS6 objectiveId must be nonempty.');
	if (typeof input.regionId !== 'string' || input.regionId.length === 0)
		return objectiveFailure('invalid-region-id', 'WS6 regionId must be nonempty.');
	if (!OBJECTIVE_KINDS.includes(input.kind))
		return objectiveFailure(
			'invalid-objective-kind',
			`Unknown WS6 objective kind ${String(input.kind)}.`,
		);
	if (!REGION_KINDS.includes(input.regionKind))
		return objectiveFailure(
			'invalid-region-kind',
			`Unknown WS6 region kind ${String(input.regionKind)}.`,
		);
	if (!(Number.isFinite(input.target) && input.target >= 0))
		return objectiveFailure(
			'invalid-target',
			'WS6 objective target must be finite and nonnegative.',
		);
	if (
		input.targetFraction !== undefined &&
		input.targetFraction !== null &&
		!(Number.isFinite(input.targetFraction) && input.targetFraction >= 0)
	)
		return objectiveFailure(
			'invalid-target-fraction',
			'WS6 objective targetFraction must be finite and nonnegative.',
		);
	const vBySource: Record<string, number> = {};
	for (const sourceId of Object.keys(input.vBySource).sort(compareCodeUnits)) {
		const v = input.vBySource[sourceId]!;
		if (!(Number.isFinite(v) && v >= 0))
			return objectiveFailure(
				'invalid-variance',
				`WS6 objective ${input.objectiveId} variance for source ${sourceId} must be finite and nonnegative.`,
			);
		vBySource[sourceId] = v;
	}
	if (Object.keys(vBySource).length === 0)
		return objectiveFailure(
			'empty-objective-sources',
			'WS6 objective requires at least one source variance.',
		);
	const sparseRequired = input.sparseRequired === true;
	const deterministicZeroSources: string[] = [];
	for (const sourceId of [...(input.deterministicZeroSources ?? [])].sort(compareCodeUnits)) {
		if (!(sourceId in vBySource))
			return objectiveFailure(
				'unknown-objective-source',
				`WS6 deterministic zero source ${sourceId} is not an objective source.`,
			);
		if (vBySource[sourceId] !== 0)
			return objectiveFailure(
				'nonzero-deterministic-zero',
				`WS6 source ${sourceId} cannot be a deterministic zero while its variance is positive.`,
			);
		deterministicZeroSources.push(sourceId);
	}
	const sparseSources = [
		...new Set(input.sparseSources ?? (sparseRequired ? Object.keys(vBySource) : [])),
	].sort(compareCodeUnits);
	for (const sourceId of sparseSources) {
		if (!(sourceId in vBySource))
			return objectiveFailure(
				'unknown-sparse-source',
				`WS6 sparse source ${sourceId} is not an objective source.`,
			);
	}
	// Every part is new here, so it is sealed as it stands: a plan makes thousands of these.
	return Object.freeze({
		ok: true as const,
		objective: sealContract({
			objectiveId: input.objectiveId,
			kind: input.kind,
			regionId: input.regionId,
			regionKind: input.regionKind,
			target: input.target,
			targetFraction: input.targetFraction ?? null,
			scaleFloorApplied: input.scaleFloorApplied === true,
			scaleFloorValue: input.scaleFloorValue ?? 0,
			sparseRequired,
			sparseReasons: [...(input.sparseReasons ?? [])].sort(compareCodeUnits),
			sparseSources,
			pilotScale: input.pilotScale ?? 0,
			vBySource,
			deterministicZeroSources,
		}),
	});
}

export type Ws6PilotRootVariance = {
	readonly roots: number;
	readonly meanBase: number;
	readonly mean: number;
	readonly varianceBase: number;
	readonly variance: number;
	readonly absoluteIntegralScaleBase: number;
	readonly absoluteIntegralScale: number;
	readonly allZero: boolean;
};

export type Ws6PilotVarianceResult =
	| { readonly ok: true; readonly summary: Ws6PilotRootVariance }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/** Exact pilot moments over all launched roots, zeros included (base gain). */
export type Ws6PilotMoments = {
	readonly roots: number;
	readonly mean: number;
	readonly variance: number;
	/** Mean absolute root score; equals `mean` for nonnegative channels. */
	readonly absoluteMean?: number;
	readonly allZero: boolean;
};

/** Raw per-root values, or moments already summarized from them. */
export type Ws6PilotEvidence = readonly number[] | Ws6PilotMoments;

function resolvePilotEvidence(evidence: Ws6PilotEvidence, gain: number): Ws6PilotVarianceResult {
	if (!evidence || Array.isArray(evidence) || ArrayBuffer.isView(evidence))
		return summarizeWs6PilotVariance(evidence as readonly number[], gain);
	const moments = evidence as Ws6PilotMoments;
	const absoluteMean = moments.absoluteMean ?? Math.abs(moments.mean);
	const mean = moments.mean * gain;
	const variance = moments.variance * gain * gain;
	const absoluteIntegralScale = absoluteMean * gain;
	if (
		!Number.isSafeInteger(moments.roots) ||
		moments.roots < 2 ||
		!(moments.variance >= 0) ||
		!Number.isFinite(mean) ||
		!Number.isFinite(variance) ||
		!(absoluteIntegralScale >= 0 && Number.isFinite(absoluteIntegralScale))
	)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-pilot-moments',
			message: 'WS6 pilot moments need at least two roots and finite nonnegative spread.',
		});
	return Object.freeze({
		ok: true as const,
		summary: Object.freeze({
			roots: moments.roots,
			meanBase: moments.mean,
			mean,
			varianceBase: moments.variance,
			variance,
			absoluteIntegralScaleBase: absoluteMean,
			absoluteIntegralScale,
			allZero: moments.allZero,
		}),
	});
}

function compensatedSum(values: ArrayLike<number>): number {
	let sum = 0;
	let correction = 0;
	for (let i = 0; i < values.length; i++) {
		const value = values[i]!;
		const t = sum + value;
		if (Math.abs(sum) >= Math.abs(value)) correction += sum - t + value;
		else correction += value - t + sum;
		sum = t;
	}
	return sum + correction;
}

/**
 * Extensive regional sums per root (zeros included) -> mean and unbiased
 * sample variance. Gain enters the mean once and the variance squared.
 */
export function summarizeWs6PilotVariance(
	values: readonly number[],
	gain = 1,
): Ws6PilotVarianceResult {
	if (!values || typeof values.length !== 'number')
		return freezeContract({
			ok: false as const,
			reason: 'invalid-values',
			message: 'WS6 pilot variance requires per-root values.',
		});
	if (!Number.isFinite(gain) || gain < 0)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-gain',
			message: 'WS6 pilot variance gain must be finite and nonnegative.',
		});
	const n = values.length;
	if (n === 0)
		return freezeContract({
			ok: false as const,
			reason: 'empty-pilot-roots',
			message: 'WS6 pilot variance requires at least one root.',
		});
	let allZero = true;
	const absTerms = new Array<number>(n);
	for (let i = 0; i < n; i++) {
		const value = values[i]!;
		if (!Number.isFinite(value))
			return freezeContract({
				ok: false as const,
				reason: 'nonfinite-pilot-value',
				message: 'WS6 pilot variance values must be finite.',
			});
		if (value !== 0) allZero = false;
		absTerms[i] = Math.abs(value);
	}
	const meanBase = compensatedSum(values) / n;
	let varianceBase = 0;
	if (n >= 2) {
		const squares = new Array<number>(n);
		for (let i = 0; i < n; i++) squares[i] = (values[i]! - meanBase) ** 2;
		varianceBase = compensatedSum(squares) / (n - 1);
	}
	const absoluteIntegralScaleBase = compensatedSum(absTerms) / n;
	const mean = meanBase * gain;
	const variance = varianceBase * gain * gain;
	const absoluteIntegralScale = absoluteIntegralScaleBase * gain;
	if (
		!Number.isFinite(mean) ||
		!Number.isFinite(variance) ||
		!Number.isFinite(absoluteIntegralScale)
	)
		return freezeContract({
			ok: false as const,
			reason: 'numerical-overflow',
			message: 'WS6 pilot variance summary overflowed.',
		});
	return freezeContract({
		ok: true as const,
		summary: freezeContract({
			roots: n,
			meanBase,
			mean,
			varianceBase,
			variance,
			absoluteIntegralScaleBase,
			absoluteIntegralScale,
			allZero,
		}),
	});
}

export type Ws6FluxObjectiveInput = {
	readonly objectiveId: string;
	readonly regionId: string;
	readonly regionKind: Ws6RegionKind;
	readonly pilotRootValuesBySource: Readonly<Record<string, Ws6PilotEvidence>>;
	readonly gainsBySource: Readonly<Record<string, number>>;
	readonly chartAbsoluteFlux: number;
	readonly signed?: boolean;
	readonly potentiallyLit?: boolean;
	/** Force the local scale-floor rule even for chart-component region objectives. */
	readonly local?: boolean;
};

function fluxTargetFraction(regionKind: Ws6RegionKind): number {
	if (regionKind === 'display-footprint') return 0.02;
	if (regionKind === 'd1-patch') return 0.0075;
	return 0.03;
}

/**
 * What `createWs6FluxObjective` makes of nonnegative light at the gains of the pilot, from the variance
 * and the mean of each source in the order of `sourceIds`, which is that of their names. A plan has a
 * hundred thousand of these, so the parts are not sealed one by one. `null` when it is for the checked
 * constructor to say what is wrong.
 */
export function plainWs6FluxObjective(input: {
	readonly objectiveId: string;
	readonly regionId: string;
	readonly regionKind: Ws6RegionKind;
	readonly sourceIds: readonly string[];
	readonly pilots: readonly Ws6PilotMoments[];
	readonly chartAbsoluteFlux: number;
}): Ws6AllocationObjective | null {
	const { sourceIds, pilots, regionKind, chartAbsoluteFlux } = input;
	if (!input.objectiveId || !input.regionId || !sourceIds.length) return null;
	const vBySource: Record<string, number> = {};
	const deterministicZeroSources: string[] = [];
	let pilotAbsolute = 0;
	for (let i = 0; i < sourceIds.length; i++) {
		const { roots, mean, variance, allZero, absoluteMean = Math.abs(mean) } = pilots[i]!;
		if (!Number.isSafeInteger(roots) || roots < 2 || !(variance >= 0) || variance === Infinity)
			return null;
		if (!Number.isFinite(mean) || !(absoluteMean >= 0 && absoluteMean < Infinity)) return null;
		if (allZero && variance !== 0) return null;
		vBySource[sourceIds[i]!] = variance;
		if (allZero || (variance === 0 && mean === 0)) deterministicZeroSources.push(sourceIds[i]!);
		pilotAbsolute += Math.abs(mean);
	}
	const fraction = fluxTargetFraction(regionKind);
	const floor = regionKind === 'chart-component' ? 0 : 0.01 * chartAbsoluteFlux;
	const target = fraction * pilotAbsolute;
	const floored = floor > target;
	if (!(chartAbsoluteFlux >= 0 && Math.max(floor, pilotAbsolute) < Infinity)) return null;
	return {
		objectiveId: input.objectiveId,
		kind: 'flux',
		regionId: input.regionId,
		regionKind,
		target: floored ? floor : target,
		targetFraction: fraction,
		scaleFloorApplied: floored,
		scaleFloorValue: floor,
		sparseRequired: false,
		sparseReasons: [],
		sparseSources: [],
		pilotScale: pilotAbsolute,
		vBySource,
		deterministicZeroSources,
	};
}

/**
 * Flux/regional objective: 3% for other regions, 2% at footprints and 0.75% at
 * D1 patches. Local objectives take a 1% chart absolute flux scale floor;
 * the whole-chart objective omits that floor.
 */
export function createWs6FluxObjective(input: Ws6FluxObjectiveInput): Ws6ObjectiveCreateResult {
	if (!(Number.isFinite(input.chartAbsoluteFlux) && input.chartAbsoluteFlux >= 0))
		return objectiveFailure(
			'invalid-chart-scale',
			'WS6 flux objective requires finite nonnegative chartAbsoluteFlux.',
		);
	const sourceIds = Object.keys(input.pilotRootValuesBySource).sort(compareCodeUnits);
	if (sourceIds.length === 0)
		return objectiveFailure(
			'empty-objective-sources',
			'WS6 flux objective requires at least one source.',
		);
	const vBySource: Record<string, number> = {};
	const deterministicZeroSources: string[] = [];
	let pilotAbsolute = 0;
	const signed = input.signed === true;
	for (const sourceId of sourceIds) {
		const gain = input.gainsBySource[sourceId];
		if (gain === undefined || !Number.isFinite(gain) || gain < 0)
			return objectiveFailure(
				'invalid-gain',
				`WS6 flux objective source ${sourceId} has no finite nonnegative gain.`,
			);
		const summaryRes = resolvePilotEvidence(input.pilotRootValuesBySource[sourceId]!, gain);
		if (!summaryRes.ok) return objectiveFailure(summaryRes.reason, summaryRes.message);
		const summary = summaryRes.summary;
		vBySource[sourceId] = summary.variance;
		if (summary.allZero || (summary.variance === 0 && summary.mean === 0))
			deterministicZeroSources.push(sourceId);
		pilotAbsolute += signed ? summary.absoluteIntegralScale : Math.abs(summary.mean);
	}
	const fraction = fluxTargetFraction(input.regionKind);
	let target = fraction * pilotAbsolute;
	const local = input.local ?? input.regionKind !== 'chart-component';
	const floorValue = local ? 0.01 * input.chartAbsoluteFlux : 0;
	const scaleFloorApplied = local && floorValue > target;
	if (scaleFloorApplied) target = floorValue;
	let sparseRequired = false;
	const sparseReasons: string[] = [];
	if (input.chartAbsoluteFlux === 0 && input.potentiallyLit === true) {
		sparseRequired = true;
		sparseReasons.push('zero-chart-scale-on-potentially-lit-support');
	}
	if (!Number.isFinite(target) || !Number.isFinite(pilotAbsolute))
		return objectiveFailure('numerical-overflow', 'WS6 flux objective target overflowed.');
	return createWs6Objective({
		objectiveId: input.objectiveId,
		kind: 'flux',
		regionId: input.regionId,
		regionKind: input.regionKind,
		target,
		targetFraction: fraction,
		scaleFloorApplied,
		scaleFloorValue: floorValue,
		sparseRequired,
		sparseReasons,
		sparseSources: sparseRequired ? sourceIds : [],
		pilotScale: pilotAbsolute,
		vBySource,
		deterministicZeroSources,
	});
}

export type Ws6IntegratedShapeObjectiveInput = {
	readonly objectiveId: string;
	readonly regionId: string;
	readonly regionKind: Ws6RegionKind;
	/** Per-source per-leaf flux per-root variances from validation pilots. */
	readonly leafFluxVariancesBySource: Readonly<Record<string, Readonly<Record<string, number>>>>;
	/** Per-source pilot integrated flux (base gain) on the same raw leaves. */
	readonly pilotFluxBySource: Readonly<Record<string, number>>;
	/** Optional pilot absolute flux per source for signed channels. */
	readonly pilotAbsoluteFluxBySource?: Readonly<Record<string, number>>;
	readonly gainsBySource: Readonly<Record<string, number>>;
	readonly chartAbsoluteFlux: number;
	readonly signed?: boolean;
	readonly potentiallyLit?: boolean;
	readonly local?: boolean;
};

/**
 * Integrated-shape objective: `v_i = (Σ_c sqrt(v_ic))²` per source (gain
 * squared), multiplied by S independent sources for the combined proxy by
 * Cauchy–Schwarz; target 3% of the pilot absolute flux.
 */
export function createWs6IntegratedShapeObjective(
	input: Ws6IntegratedShapeObjectiveInput,
): Ws6ObjectiveCreateResult {
	if (!(Number.isFinite(input.chartAbsoluteFlux) && input.chartAbsoluteFlux >= 0))
		return objectiveFailure(
			'invalid-chart-scale',
			'WS6 integrated-shape objective requires finite nonnegative chartAbsoluteFlux.',
		);
	const sourceIds = Object.keys(input.leafFluxVariancesBySource).sort(compareCodeUnits);
	if (sourceIds.length === 0)
		return objectiveFailure(
			'empty-objective-sources',
			'WS6 integrated-shape objective requires at least one source.',
		);
	const S = sourceIds.length;
	const vBySource: Record<string, number> = {};
	const deterministicZeroSources: string[] = [];
	let pilotAbsolute = 0;
	const signed = input.signed === true;
	for (const sourceId of sourceIds) {
		const gain = input.gainsBySource[sourceId];
		if (gain === undefined || !Number.isFinite(gain) || gain < 0)
			return objectiveFailure(
				'invalid-gain',
				`WS6 integrated-shape source ${sourceId} has no finite nonnegative gain.`,
			);
		const leaves = input.leafFluxVariancesBySource[sourceId]!;
		if (typeof leaves !== 'object' || leaves === null)
			return objectiveFailure(
				'invalid-leaf-variances',
				`WS6 integrated-shape source ${sourceId} requires leaf variances.`,
			);
		let rootSum = 0;
		let maxVariance = 0;
		for (const leafId of Object.keys(leaves).sort(compareCodeUnits)) {
			const variance = leaves[leafId]!;
			if (!(Number.isFinite(variance) && variance >= 0))
				return objectiveFailure(
					'invalid-leaf-variance',
					`WS6 integrated-shape leaf ${leafId} variance must be finite and nonnegative.`,
				);
			rootSum += Math.sqrt(variance);
			if (variance > maxVariance) maxVariance = variance;
		}
		const sourceScale = rootSum * rootSum;
		// S independent sources combined by Cauchy–Schwarz: use S v_i.
		const combined = S * sourceScale * gain * gain;
		if (!Number.isFinite(combined) || combined < 0)
			return objectiveFailure(
				'numerical-overflow',
				`WS6 integrated-shape variance for ${sourceId} overflowed.`,
			);
		vBySource[sourceId] = combined;
		const pilotFluxBase = input.pilotFluxBySource[sourceId];
		if (pilotFluxBase === undefined || !Number.isFinite(pilotFluxBase))
			return objectiveFailure(
				'missing-pilot-flux',
				`WS6 integrated-shape objective needs finite pilot flux for ${sourceId}.`,
			);
		const pilotFlux = pilotFluxBase * gain;
		const pilotAbsoluteFluxBase = input.pilotAbsoluteFluxBySource?.[sourceId];
		let pilotMagnitude: number;
		if (signed && pilotAbsoluteFluxBase !== undefined) {
			if (!(Number.isFinite(pilotAbsoluteFluxBase) && pilotAbsoluteFluxBase >= 0))
				return objectiveFailure(
					'invalid-pilot-absolute-flux',
					`WS6 integrated-shape absolute flux for ${sourceId} must be finite and nonnegative.`,
				);
			pilotMagnitude = pilotAbsoluteFluxBase * gain;
		} else {
			pilotMagnitude = Math.abs(pilotFlux);
		}
		pilotAbsolute += pilotMagnitude;
		if (maxVariance === 0 && pilotFlux === 0 && rootSum === 0)
			deterministicZeroSources.push(sourceId);
	}
	const fraction = 0.03;
	let target = fraction * pilotAbsolute;
	const local = input.local ?? input.regionKind !== 'chart-component';
	const floorValue = local ? 0.01 * input.chartAbsoluteFlux : 0;
	const scaleFloorApplied = local && floorValue > target;
	if (scaleFloorApplied) target = floorValue;
	let sparseRequired = false;
	const sparseReasons: string[] = [];
	if (input.chartAbsoluteFlux === 0 && input.potentiallyLit === true) {
		sparseRequired = true;
		sparseReasons.push('zero-chart-scale-on-potentially-lit-support');
	}
	if (!Number.isFinite(target) || !Number.isFinite(pilotAbsolute))
		return objectiveFailure('numerical-overflow', 'WS6 integrated-shape target overflowed.');
	return createWs6Objective({
		objectiveId: input.objectiveId,
		kind: 'integrated-shape',
		regionId: input.regionId,
		regionKind: input.regionKind,
		target,
		targetFraction: fraction,
		scaleFloorApplied,
		scaleFloorValue: floorValue,
		sparseRequired,
		sparseReasons,
		sparseSources: sparseRequired ? sourceIds : [],
		pilotScale: pilotAbsolute,
		vBySource,
		deterministicZeroSources,
	});
}

export type Ws6PeakObjectiveInput = {
	readonly objectiveId: string;
	readonly regionId: string;
	readonly regionKind: Ws6RegionKind;
	/** Per-root density values at the highest pilot-density leaf (and ties). */
	readonly peakLeafRootDensitiesBySource: Readonly<
		Record<string, readonly number[] | Readonly<Record<string, Ws6PilotEvidence>>>
	>;
	readonly gainsBySource: Readonly<Record<string, number>>;
	readonly pilotPeakDensity: number;
	readonly chartPeakDensity: number;
	readonly potentiallyLit?: boolean;
	readonly local?: boolean;
};

/** Peak objective in density units, target 1% of the pilot peak. */
export function createWs6PeakObjective(input: Ws6PeakObjectiveInput): Ws6ObjectiveCreateResult {
	if (!(Number.isFinite(input.pilotPeakDensity) && input.pilotPeakDensity >= 0))
		return objectiveFailure(
			'invalid-pilot-peak',
			'WS6 peak objective requires finite nonnegative pilotPeakDensity.',
		);
	if (!(Number.isFinite(input.chartPeakDensity) && input.chartPeakDensity >= 0))
		return objectiveFailure(
			'invalid-chart-peak',
			'WS6 peak objective requires finite nonnegative chartPeakDensity.',
		);
	const sourceIds = Object.keys(input.peakLeafRootDensitiesBySource).sort(compareCodeUnits);
	if (sourceIds.length === 0)
		return objectiveFailure(
			'empty-objective-sources',
			'WS6 peak objective requires at least one source.',
		);
	const vBySource: Record<string, number> = {};
	const deterministicZeroSources: string[] = [];
	for (const sourceId of sourceIds) {
		const gain = input.gainsBySource[sourceId];
		if (gain === undefined || !Number.isFinite(gain) || gain < 0)
			return objectiveFailure(
				'invalid-gain',
				`WS6 peak objective source ${sourceId} has no finite nonnegative gain.`,
			);
		const values = input.peakLeafRootDensitiesBySource[sourceId]!;
		let variance = 0;
		let allZero = true;
		if (Array.isArray(values) || ArrayBuffer.isView(values)) {
			const summaryRes = summarizeWs6PilotVariance(values as readonly number[], gain);
			if (!summaryRes.ok) return objectiveFailure(summaryRes.reason, summaryRes.message);
			variance = summaryRes.summary.variance;
			allZero = summaryRes.summary.allZero;
		} else {
			const sortedLeafIds = Object.keys(values as Record<string, Ws6PilotEvidence>).sort(
				compareCodeUnits,
			);
			if (sortedLeafIds.length === 0)
				return objectiveFailure(
					'empty-peak-ties',
					`WS6 peak objective source ${sourceId} has no tied peak leaf values.`,
				);
			for (const leafId of sortedLeafIds) {
				const summaryRes = resolvePilotEvidence(
					(values as Record<string, Ws6PilotEvidence>)[leafId]!,
					gain,
				);
				if (!summaryRes.ok) return objectiveFailure(summaryRes.reason, summaryRes.message);
				variance = Math.max(variance, summaryRes.summary.variance);
				if (!summaryRes.summary.allZero) allZero = false;
			}
		}
		vBySource[sourceId] = variance;
		if (allZero && variance === 0) deterministicZeroSources.push(sourceId);
	}
	const fraction = 0.01;
	let target = fraction * input.pilotPeakDensity;
	const local = input.local ?? input.regionKind !== 'chart-component';
	const floorValue = local ? 0.01 * input.chartPeakDensity : 0;
	const scaleFloorApplied = local && floorValue > target;
	if (scaleFloorApplied) target = floorValue;
	let sparseRequired = false;
	const sparseReasons: string[] = [];
	if (input.chartPeakDensity === 0 && input.potentiallyLit === true) {
		sparseRequired = true;
		sparseReasons.push('zero-chart-scale-on-potentially-lit-support');
	}
	return createWs6Objective({
		objectiveId: input.objectiveId,
		kind: 'peak',
		regionId: input.regionId,
		regionKind: input.regionKind,
		target,
		targetFraction: fraction,
		scaleFloorApplied,
		scaleFloorValue: floorValue,
		sparseRequired,
		sparseReasons,
		sparseSources: sparseRequired ? sourceIds : [],
		pilotScale: input.pilotPeakDensity,
		vBySource,
		deterministicZeroSources,
	});
}

export type Ws6AllocationSourceInput = {
	readonly sourceId: string;
	/** Validation mean work `1 + traversed interactions + evaluated guide boxes` per root. */
	readonly validationWork: number;
	readonly sparseCasterSupport?: boolean;
	/** Wholly unobserved active support with no proven exclusion. */
	readonly whollyUnobservedActiveSupportNoExclusion?: boolean;
	readonly unresolvedFlags?: readonly string[];
	readonly planReasons?: readonly string[];
};

export type Ws6AllocationInput = {
	readonly sources: readonly Ws6AllocationSourceInput[];
	readonly objectives: readonly Ws6AllocationObjective[];
	readonly replicateCount?: number;
};

export type Ws6SourceAllocation = {
	readonly sourceId: string;
	readonly targetRoots: number;
	readonly targetPerReplicate: number;
	readonly desiredRoots: number;
	readonly exponent: number;
	readonly cappedAt2Pow24: boolean;
	readonly sparseFloorApplied: boolean;
	readonly stopLimitedAtSparseFloor: boolean;
	readonly sparseShortfall: number | null;
	readonly unresolvedFlags: readonly string[];
	readonly planReasons: readonly string[];
	readonly deterministicZeroOnly: boolean;
	readonly predictedShortfall: {
		readonly desiredRoots: number;
		readonly cappedRoots: number;
		readonly factor: number;
		readonly predictedSeRatio: number;
	} | null;
};

export type Ws6ProductionPlanSource = {
	readonly sourceId: string;
	readonly targetRoots: number;
	readonly targetPerReplicate: number;
	/** Most roots that this source may have; `targetRoots` never passes it. */
	readonly capRoots: number;
	readonly exponent: number;
	readonly sparse: boolean;
	readonly unresolvedFlags: readonly string[];
	readonly planReasons: readonly string[];
	/** Which roots of a cycle aim at which box. */
	readonly aims?: PlannedAims;
	readonly milestones: readonly Ws6MilestoneSourceEntry[];
};

export type Ws6MilestoneSourceEntry = {
	readonly sourceId: string;
	readonly step: number;
	readonly cumulativeRootsTotal: number;
	readonly cumulativePerReplicate: number;
	readonly appendTotal: number;
	readonly appendPerReplicate: number;
};

export type Ws6MilestoneRange = {
	readonly sourceId: string;
	readonly replicateIndex: number;
	readonly firstOrdinal: number;
	readonly count: number;
};

export type Ws6MilestonePlan = {
	readonly step: number;
	readonly sources: readonly Ws6MilestoneSourceEntry[];
	/** Canonical source, replicate range declaration for this milestone. */
	readonly ranges: readonly Ws6MilestoneRange[];
};

export type Ws6PartitionRefinement = {
	/** Resolved base receiver cell edge before adaptive quad splits. */
	readonly baseCellSizeM: number;
	/** Areas whose base cells are larger. */
	readonly coarserAreas?: BaseCells['coarser'];
	/** Accepted quad split batches, replayable in order on the base mesh. */
	readonly splitRounds: readonly (readonly string[])[];
	/** Partition generation of the resulting adaptive receiver mesh. */
	readonly partitionGeneration: string;
};

/** Each area once, in order, with cells larger than the base. */
function validCoarserAreas({ baseCellSizeM, coarserAreas }: Ws6PartitionRefinement): boolean {
	return (
		coarserAreas === undefined ||
		(Array.isArray(coarserAreas) &&
			coarserAreas.every(
				([area, size], i) =>
					typeof area === 'string' &&
					Number.isFinite(size) &&
					size > baseCellSizeM &&
					(i === 0 || coarserAreas[i - 1]![0] < area),
			))
	);
}

export type Ws6ProductionPlan = {
	readonly contract: 'g4-ws6-production-plan/v1';
	readonly planKey: string;
	readonly replicateCount: number;
	readonly sources: readonly Ws6ProductionPlanSource[];
	/** All roots that the plan traces, over every source and replicate. */
	readonly workRoots: number;
	readonly milestones: readonly Ws6MilestonePlan[];
	readonly unresolvedFlags: readonly string[];
	readonly planReasons: readonly string[];
	readonly deterministicZeroSources: readonly string[];
	readonly partitionRefinement?: Ws6PartitionRefinement;
	/** Linear objective scales frozen by the validation pilot for the terminal checks. */
	readonly terminalTargets?: Ws6SealedTerminalTargets;
};

export type Ws6QuotaFallback = {
	readonly firstFeasibleStrongVoteReserveFraction: 0.125;
	readonly note: string;
};

export type Ws6AllocationResult =
	| {
			readonly ok: true;
			readonly contract: 'g4-ws6-allocation/v1';
			readonly replicateCount: number;
			readonly sources: readonly Ws6SourceAllocation[];
			readonly productionPlan: Ws6ProductionPlan;
			readonly unresolvedFlags: readonly string[];
			readonly quotaPolicy: Ws6QuotaFallback;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
	  };

function allocationFailure(reason: string, message: string): Ws6AllocationResult {
	return freezeContract({ ok: false as const, reason, message });
}

/**
 * Create an immutable production plan with canonical source order and
 * milestones k = 0, 1, ..., each appending through
 * `min(target, 32768 * 4^k) / R` roots per replicate. A milestone reconstructs the whole
 * light and ends nothing early, so between the first and the last there are few, or with
 * `twoLooks` none.
 */
type Ws6ProductionPlanInput = {
	readonly sources: readonly {
		readonly sourceId: string;
		readonly targetRoots: number;
		/** Most roots that this source may have; its target, where nothing says otherwise. */
		readonly capRoots?: number;
		readonly exponent: number;
		readonly sparse?: boolean;
		readonly unresolvedFlags?: readonly string[];
		readonly planReasons?: readonly string[];
		readonly aims?: PlannedAims;
	}[];
	readonly replicateCount?: number;
	readonly unresolvedFlags?: readonly string[];
	readonly planReasons?: readonly string[];
	readonly deterministicZeroSources?: readonly string[];
	readonly partitionRefinement?: Ws6PartitionRefinement;
	readonly terminalTargets?: Ws6TerminalTargets;
	/** Trace all paths before the light is reconstructed: for whoever traces them in seconds. */
	readonly oneLook?: boolean;
	/** Show the base roots of every source, then the whole plan, which keeps them. */
	readonly twoLooks?: boolean;
};

type Ws6ProductionPlanResult =
	| { readonly ok: true; readonly plan: Ws6ProductionPlan }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export function createWs6ProductionPlan(input: Ws6ProductionPlanInput): Ws6ProductionPlanResult {
	return drainSteps(ws6ProductionPlanSteps(input));
}

/**
 * `createWs6ProductionPlan`, pausing while it seals the terminal targets, whose size
 * follows the scene.
 */
export function* ws6ProductionPlanSteps(
	input: Ws6ProductionPlanInput,
): Generator<void, Ws6ProductionPlanResult, void> {
	const replicateCount = input.replicateCount ?? WS6_REPLICATE_COUNT;
	if (!Number.isSafeInteger(replicateCount) || replicateCount < 1)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-replicate-count',
			message: 'WS6 production plan requires a positive safe integer replicate count.',
		});
	if (!Array.isArray(input.sources) || input.sources.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'empty-sources',
			message: 'WS6 production plan requires at least one source.',
		});
	const sorted = [...input.sources].sort((a, b) => compareCodeUnits(a.sourceId, b.sourceId));
	const seen = new Set<string>();
	let steps = 0;
	const planSources: Ws6ProductionPlanSource[] = [];
	for (const source of sorted) {
		if (typeof source.sourceId !== 'string' || source.sourceId.length === 0)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-source',
				message: 'WS6 production plan sourceId must be nonempty.',
			});
		if (seen.has(source.sourceId))
			return freezeContract({
				ok: false as const,
				reason: 'duplicate-source',
				message: `Duplicate WS6 production plan source ${source.sourceId}.`,
			});
		seen.add(source.sourceId);
		if (!Number.isSafeInteger(source.exponent) || source.exponent < 0 || source.exponent > 9)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-exponent',
				message: `WS6 production plan exponent for ${source.sourceId} must be an integer in [0, 9].`,
			});
		const expectedTarget = WS6_BASE_ROOTS * 2 ** source.exponent;
		if (source.targetRoots !== expectedTarget)
			return freezeContract({
				ok: false as const,
				reason: 'target-mismatch',
				message: `WS6 production plan target for ${source.sourceId} must equal 32768 * 2^${source.exponent}.`,
			});
		const capRoots = source.capRoots ?? source.targetRoots;
		if (!Number.isSafeInteger(capRoots) || capRoots < source.targetRoots)
			return freezeContract({
				ok: false as const,
				reason: 'target-over-cap',
				message: `WS6 production plan target for ${source.sourceId} exceeds its cap.`,
			});
		if (source.aims && !validPlannedAims(source.aims))
			return freezeContract({
				ok: false as const,
				reason: 'invalid-aims',
				message: `WS6 production plan aims for ${source.sourceId} do not fit a cycle.`,
			});
		const perReplicate = source.targetRoots / replicateCount;
		if (!Number.isSafeInteger(perReplicate) || perReplicate <= 0)
			return freezeContract({
				ok: false as const,
				reason: 'target-not-divisible',
				message: `WS6 production plan target for ${source.sourceId} is not divisible by ${replicateCount} replicates.`,
			});
		if (perReplicate % WS6_CANONICAL_COMMIT_ROOTS !== 0)
			return freezeContract({
				ok: false as const,
				reason: 'milestone-not-block-aligned',
				message: `WS6 production plan per-replicate target for ${source.sourceId} is not a multiple of ${WS6_CANONICAL_COMMIT_ROOTS}.`,
			});
		const milestones: Ws6MilestoneSourceEntry[] = [];
		let previousTotal = 0;
		for (let step = 0; previousTotal < source.targetRoots; step++) {
			const cumulativeRootsTotal = input.oneLook
				? source.targetRoots
				: input.twoLooks && step > 0
					? source.targetRoots
					: Math.min(source.targetRoots, WS6_BASE_ROOTS * 4 ** step);
			const cumulativePerReplicate = cumulativeRootsTotal / replicateCount;
			if (
				!Number.isSafeInteger(cumulativePerReplicate) ||
				cumulativePerReplicate % WS6_CANONICAL_COMMIT_ROOTS !== 0
			)
				return freezeContract({
					ok: false as const,
					reason: 'milestone-not-block-aligned',
					message: `WS6 milestone ${step} for ${source.sourceId} is not divisible into canonical commits.`,
				});
			const appendTotal = cumulativeRootsTotal - previousTotal;
			const appendPerReplicate = appendTotal / replicateCount;
			milestones.push(
				freezeContract({
					sourceId: source.sourceId,
					step,
					cumulativeRootsTotal,
					cumulativePerReplicate,
					appendTotal,
					appendPerReplicate,
				}),
			);
			previousTotal = cumulativeRootsTotal;
		}
		planSources.push(
			freezeContract({
				sourceId: source.sourceId,
				targetRoots: source.targetRoots,
				targetPerReplicate: perReplicate,
				capRoots,
				exponent: source.exponent,
				sparse: source.sparse === true,
				unresolvedFlags: freezeContract([...(source.unresolvedFlags ?? [])].sort(compareCodeUnits)),
				planReasons: freezeContract([...(source.planReasons ?? [])].sort(compareCodeUnits)),
				...(source.aims ? { aims: source.aims } : {}),
				milestones: freezeContract(milestones),
			}),
		);
		steps = Math.max(steps, milestones.length);
	}
	const milestones: Ws6MilestonePlan[] = [];
	for (let step = 0; step < steps; step++) {
		const entries: Ws6MilestoneSourceEntry[] = [];
		const ranges: Ws6MilestoneRange[] = [];
		for (const source of planSources) {
			if (step < source.milestones.length) {
				const entry = source.milestones[step]!;
				entries.push(entry);
				if (entry.appendPerReplicate > 0) {
					for (let replicateIndex = 0; replicateIndex < replicateCount; replicateIndex++) {
						ranges.push(
							freezeContract({
								sourceId: source.sourceId,
								replicateIndex,
								firstOrdinal: entry.cumulativePerReplicate - entry.appendPerReplicate,
								count: entry.appendPerReplicate,
							}),
						);
					}
				}
			} else {
				entries.push(
					freezeContract({
						sourceId: source.sourceId,
						step,
						cumulativeRootsTotal: source.targetRoots,
						cumulativePerReplicate: source.targetPerReplicate,
						appendTotal: 0,
						appendPerReplicate: 0,
					}),
				);
			}
		}
		milestones.push(
			freezeContract({
				step,
				sources: freezeContract(entries.map((entry) => ({ ...entry }))),
				ranges: freezeContract(ranges),
			}),
		);
	}
	const unresolvedFlags = [
		...new Set([
			...(input.unresolvedFlags ?? []),
			...planSources.flatMap((source) => [...source.unresolvedFlags]),
		]),
	].sort(compareCodeUnits);
	const planReasons = [
		...new Set([
			...(input.planReasons ?? []),
			...planSources.flatMap((source) => [...source.planReasons]),
		]),
	].sort(compareCodeUnits);
	let partitionRefinement: Ws6PartitionRefinement | undefined;
	if (input.partitionRefinement !== undefined) {
		const candidate = input.partitionRefinement;
		if (
			!candidate ||
			!(Number.isFinite(candidate.baseCellSizeM) && candidate.baseCellSizeM > 0) ||
			!validCoarserAreas(candidate) ||
			typeof candidate.partitionGeneration !== 'string' ||
			candidate.partitionGeneration.length === 0 ||
			!Array.isArray(candidate.splitRounds) ||
			candidate.splitRounds.length === 0 ||
			candidate.splitRounds.some(
				(round) =>
					!Array.isArray(round) ||
					round.length === 0 ||
					round.some((cellId) => typeof cellId !== 'string' || cellId.length === 0),
			)
		)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-partition-refinement',
				message:
					'WS6 partition refinement requires a positive base cell edge, ordered split rounds and a partition generation.',
			});
		const seenIds = new Set<string>();
		for (const round of candidate.splitRounds)
			for (const cellId of round) {
				if (seenIds.has(cellId))
					return freezeContract({
						ok: false as const,
						reason: 'duplicate-partition-split',
						message: `WS6 partition refinement repeats split cell ${cellId}.`,
					});
				seenIds.add(cellId);
			}
		partitionRefinement = freezeContract({
			baseCellSizeM: candidate.baseCellSizeM,
			...(candidate.coarserAreas?.length
				? {
						coarserAreas: freezeContract(
							candidate.coarserAreas.map(([area, size]) => freezeContract([area, size] as const)),
						),
					}
				: {}),
			splitRounds: freezeContract(candidate.splitRounds.map((round) => freezeContract([...round]))),
			partitionGeneration: candidate.partitionGeneration,
		});
	}
	yield;
	let terminalTargets: Ws6SealedTerminalTargets | undefined;
	if (input.terminalTargets) {
		const sealed = yield* sealWs6TerminalTargetsSteps(input.terminalTargets);
		if (!sealed)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-terminal-targets',
				message: 'WS6 terminal targets need finite nonnegative scales on known leaves.',
			});
		terminalTargets = sealed;
	}
	if (
		input.terminalTargets &&
		!sameWs6Sources(
			input.terminalTargets.sourceIds,
			planSources.map(({ sourceId }) => sourceId),
		)
	)
		return freezeContract({
			ok: false as const,
			reason: 'terminal-target-sources-mismatch',
			message: 'WS6 terminal targets must be of exactly the sources of the plan.',
		});
	yield;
	const planKey = ws6PlanKey(
		{ replicateCount, sources: planSources, partitionRefinement, terminalTargets, planReasons },
		input.oneLook ? 'one' : input.twoLooks ? 'two' : 'all',
		Boolean(input.planReasons?.length),
	);
	yield;
	const plan = freezeContract({
		contract: 'g4-ws6-production-plan/v1' as const,
		planKey,
		replicateCount,
		sources: freezeContract(planSources),
		workRoots: planSources.reduce((sum, source) => sum + source.targetRoots, 0),
		milestones: freezeContract(milestones),
		unresolvedFlags: freezeContract(unresolvedFlags),
		planReasons: freezeContract(planReasons),
		deterministicZeroSources: freezeContract(
			[...(input.deterministicZeroSources ?? [])].sort(compareCodeUnits),
		),
		...(partitionRefinement ? { partitionRefinement } : {}),
	});
	// Sealed targets are bytes, which the digest in the plan key vouches for instead.
	return Object.freeze({
		ok: true as const,
		plan: terminalTargets ? Object.freeze({ ...plan, terminalTargets }) : plan,
	});
}

/**
 * Production allocation: continuous cost relaxation, power-of-two target
 * rounding, 2²⁴ cap with predicted shortfall, sparse caster floor and the
 * canonical production plan.
 */
export function allocateWs6Targets(input: Ws6AllocationInput): Ws6AllocationResult {
	return drainSteps(allocateWs6TargetsSteps(input));
}

/** Objectives handled between two pauses. */
const ALLOCATION_STEP = 32;

export function* allocateWs6TargetsSteps(
	input: Ws6AllocationInput,
): Generator<void, Ws6AllocationResult, void> {
	const replicateCount = input.replicateCount ?? WS6_REPLICATE_COUNT;
	if (!Number.isSafeInteger(replicateCount) || replicateCount < 1)
		return allocationFailure(
			'invalid-replicate-count',
			'WS6 allocation requires a positive replicate count.',
		);
	if (!Array.isArray(input.sources) || input.sources.length === 0)
		return allocationFailure('empty-sources', 'WS6 allocation requires at least one source.');
	const sortedSources = [...input.sources].sort((a, b) => compareCodeUnits(a.sourceId, b.sourceId));
	const sourceById = new Map<string, Ws6AllocationSourceInput>();
	for (const source of sortedSources) {
		if (typeof source.sourceId !== 'string' || source.sourceId.length === 0)
			return allocationFailure('invalid-source', 'WS6 allocation sourceId must be nonempty.');
		if (sourceById.has(source.sourceId))
			return allocationFailure(
				'duplicate-source',
				`Duplicate WS6 allocation source ${source.sourceId}.`,
			);
		if (!(Number.isFinite(source.validationWork) && source.validationWork > 0))
			return allocationFailure(
				'invalid-validation-work',
				`WS6 validation mean work for ${source.sourceId} must be finite and positive.`,
			);
		sourceById.set(source.sourceId, source);
	}
	if (!Array.isArray(input.objectives) || input.objectives.length === 0)
		return allocationFailure('empty-objectives', 'WS6 allocation requires at least one objective.');
	const seenObjective = new Set<string>();
	for (const objective of input.objectives) {
		if (seenObjective.size % ALLOCATION_STEP === ALLOCATION_STEP - 1) yield;
		if (seenObjective.has(objective.objectiveId))
			return allocationFailure(
				'duplicate-objective',
				`Duplicate WS6 allocation objective ${objective.objectiveId}.`,
			);
		seenObjective.add(objective.objectiveId);
		if (!Number.isFinite(objective.target) || objective.target < 0)
			return allocationFailure(
				'invalid-target',
				`WS6 objective ${objective.objectiveId} target is invalid.`,
			);
		for (const source of sortedSources) {
			const v = objective.vBySource[source.sourceId];
			if (v === undefined)
				return allocationFailure(
					'missing-objective-source',
					`WS6 objective ${objective.objectiveId} has no variance entry for source ${source.sourceId}.`,
				);
			if (!(Number.isFinite(v) && v >= 0))
				return allocationFailure(
					'invalid-variance',
					`WS6 objective ${objective.objectiveId} variance for ${source.sourceId} is invalid.`,
				);
		}
	}
	const perSourceDesired = new Map<string, number>();
	const perSourceUnresolved = new Map<string, Set<string>>();
	const perSourceReasons = new Map<string, Set<string>>();
	const perSourceSparse = new Map<string, boolean>();
	const perSourceZeroOnly = new Map<string, boolean>();
	for (const source of sortedSources) {
		perSourceDesired.set(source.sourceId, WS6_BASE_ROOTS);
		const flags = new Set<string>(source.unresolvedFlags ?? []);
		if (source.sparseCasterSupport === true) {
			flags.add('sparse-caster-support');
			perSourceSparse.set(source.sourceId, true);
		} else {
			perSourceSparse.set(source.sourceId, false);
		}
		if (source.whollyUnobservedActiveSupportNoExclusion === true) {
			flags.add('wholly-unobserved-active-support');
			perSourceSparse.set(source.sourceId, true);
		}
		perSourceUnresolved.set(source.sourceId, flags);
		perSourceReasons.set(source.sourceId, new Set(source.planReasons ?? []));
		perSourceZeroOnly.set(source.sourceId, true);
	}
	let costed = 0;
	const sourceCount = sortedSources.length;
	const ids = sortedSources.map(({ sourceId }) => sourceId);
	const work = sortedSources.map(({ validationWork }) => validationWork);
	const desired = new Array<number>(sourceCount).fill(WS6_BASE_ROOTS);
	const zeroOnly = new Array<boolean>(sourceCount).fill(true);
	const variances = new Array<number>(sourceCount).fill(0);
	for (const objective of input.objectives) {
		if (++costed % ALLOCATION_STEP === 0) yield;
		const T = objective.target;
		const zeroDenominator = T === 0;
		if (objective.sparseRequired) {
			for (const sourceId of objective.sparseSources.length > 0
				? objective.sparseSources
				: sortedSources.map((source) => source.sourceId)) {
				if (sourceById.has(sourceId)) {
					perSourceSparse.set(sourceId, true);
					perSourceUnresolved.get(sourceId)!.add(`sparse-objective:${objective.objectiveId}`);
					for (const reason of objective.sparseReasons)
						perSourceReasons.get(sourceId)!.add(`${reason}:${objective.objectiveId}`);
				}
			}
		}
		if (zeroDenominator) {
			for (const source of sortedSources) {
				const v = objective.vBySource[source.sourceId]!;
				if (v > 0) {
					perSourceSparse.set(source.sourceId, true);
					perSourceUnresolved
						.get(source.sourceId)!
						.add(`zero-denominator:${objective.objectiveId}`);
					perSourceReasons.get(source.sourceId)!.add(`zero-denominator:${objective.objectiveId}`);
				}
				if (v > 0) zeroOnly[ids.indexOf(source.sourceId)] = false;
			}
			continue;
		}
		// Freeze costs from validation mean work, independent of machine time.
		let K = 0;
		for (let i = 0; i < sourceCount; i++) {
			const v = (variances[i] = objective.vBySource[ids[i]!]!);
			K += Math.sqrt(v * work[i]!);
		}
		if (!(Number.isFinite(K) && K >= 0))
			return allocationFailure(
				'numerical-overflow',
				`WS6 objective ${objective.objectiveId} cost-relaxation sum overflowed.`,
			);
		for (let i = 0; i < sourceCount; i++) {
			const v = variances[i]!;
			if (v === 0) continue;
			const n = (Math.sqrt(v / work[i]!) * K) / (T * T);
			if (Number.isNaN(n))
				return allocationFailure(
					'invalid-allocation',
					`WS6 objective ${objective.objectiveId} produced NaN for ${ids[i]}.`,
				);
			if (n > desired[i]! || !Number.isFinite(n)) desired[i] = n;
			zeroOnly[i] = false;
		}
	}
	for (const [i, id] of ids.entries()) {
		perSourceDesired.set(id, desired[i]!);
		perSourceZeroOnly.set(id, zeroOnly[i]!);
	}
	const sourceAllocations: Ws6SourceAllocation[] = [];
	for (const source of sortedSources) {
		yield;
		const desiredRaw = perSourceDesired.get(source.sourceId)!;
		const desiredRoots = desiredRaw < WS6_BASE_ROOTS ? WS6_BASE_ROOTS : desiredRaw;
		const exponentRaw =
			desiredRoots <= WS6_BASE_ROOTS ? 0 : Math.ceil(Math.log2(desiredRoots / WS6_BASE_ROOTS));
		const exponent = Math.max(0, Math.min(9, exponentRaw));
		let targetRoots = WS6_BASE_ROOTS * 2 ** exponent;
		let cappedAt2Pow24 = false;
		let predictedShortfall: Ws6SourceAllocation['predictedShortfall'] = null;
		if (desiredRoots > WS6_TARGET_CAP_ROOTS || !Number.isFinite(desiredRoots)) {
			cappedAt2Pow24 = true;
			targetRoots = WS6_TARGET_CAP_ROOTS;
			const factor = Number.isFinite(desiredRoots)
				? desiredRoots / WS6_TARGET_CAP_ROOTS
				: Number.POSITIVE_INFINITY;
			predictedShortfall = freezeContract({
				desiredRoots,
				cappedRoots: targetRoots,
				factor,
				predictedSeRatio: Number.isFinite(factor) ? Math.sqrt(factor) : Number.POSITIVE_INFINITY,
			});
			perSourceUnresolved.get(source.sourceId)!.add('predicted-target-shortfall');
			perSourceReasons.get(source.sourceId)!.add(`predicted-target-shortfall:${source.sourceId}`);
		}
		let sparseFloorApplied = false;
		const sparse = perSourceSparse.get(source.sourceId) === true;
		let stopLimitedAtSparseFloor = false;
		let sparseShortfall: number | null = null;
		const whollyUnobserved = source.whollyUnobservedActiveSupportNoExclusion === true;
		if (sparse) {
			if (whollyUnobserved) {
				if (targetRoots > WS6_SPARSE_CASTER_FLOOR_ROOTS) {
					sparseShortfall = targetRoots / WS6_SPARSE_CASTER_FLOOR_ROOTS;
				}
				targetRoots = WS6_SPARSE_CASTER_FLOOR_ROOTS;
				stopLimitedAtSparseFloor = true;
				perSourceReasons.get(source.sourceId)!.add('wholly-unobserved-active-support');
				perSourceUnresolved.get(source.sourceId)!.add('wholly-unobserved-active-support');
			} else if (targetRoots < WS6_SPARSE_CASTER_FLOOR_ROOTS) {
				targetRoots = WS6_SPARSE_CASTER_FLOOR_ROOTS;
				sparseFloorApplied = true;
			} else {
				// Already at or above the sparse floor.
				sparseFloorApplied = false;
			}
			perSourceUnresolved.get(source.sourceId)!.add('sparse-caster-support');
		}
		const exponentFromTarget = Math.max(0, Math.round(Math.log2(targetRoots / WS6_BASE_ROOTS)));
		const targetPerReplicate = targetRoots / replicateCount;
		sourceAllocations.push(
			Object.freeze({
				sourceId: source.sourceId,
				targetRoots,
				targetPerReplicate,
				desiredRoots,
				exponent: exponentFromTarget,
				cappedAt2Pow24,
				sparseFloorApplied,
				stopLimitedAtSparseFloor,
				sparseShortfall,
				unresolvedFlags: freezeContract(
					[...perSourceUnresolved.get(source.sourceId)!].sort(compareCodeUnits),
				),
				planReasons: freezeContract(
					[...perSourceReasons.get(source.sourceId)!].sort(compareCodeUnits),
				),
				deterministicZeroOnly: perSourceZeroOnly.get(source.sourceId) === true,
				predictedShortfall,
			}),
		);
	}
	const planRes = createWs6ProductionPlan({
		sources: sourceAllocations.map((allocation) => ({
			sourceId: allocation.sourceId,
			targetRoots: allocation.targetRoots,
			exponent: allocation.exponent,
			sparse:
				allocation.sparseFloorApplied ||
				allocation.stopLimitedAtSparseFloor ||
				allocation.unresolvedFlags.includes('sparse-caster-support'),
			unresolvedFlags: allocation.unresolvedFlags,
			planReasons: allocation.planReasons,
		})),
		replicateCount,
		unresolvedFlags: sourceAllocations.flatMap((allocation) => [...allocation.unresolvedFlags]),
		planReasons: sourceAllocations.flatMap((allocation) => [...allocation.planReasons]),
		deterministicZeroSources: sourceAllocations
			.filter((allocation) => allocation.deterministicZeroOnly)
			.map((allocation) => allocation.sourceId),
	});
	if (!planRes.ok) return allocationFailure(planRes.reason, planRes.message);
	const unresolvedFlags = [
		...new Set(sourceAllocations.flatMap((a) => [...a.unresolvedFlags])),
	].sort(compareCodeUnits);
	return Object.freeze({
		ok: true as const,
		contract: 'g4-ws6-allocation/v1' as const,
		replicateCount,
		sources: Object.freeze(sourceAllocations),
		productionPlan: planRes.plan,
		unresolvedFlags: freezeContract(unresolvedFlags),
		quotaPolicy: freezeContract({
			firstFeasibleStrongVoteReserveFraction: 0.125 as const,
			note: 'Reserve 1/8 of optional split work/bytes for the first feasible strong vote per distinct source/caster/remote component in round-robin code-unit order; release unspent quota.',
		}),
	});
}

export type Ws6ProgressState = 'first' | 'refining' | 'settled' | 'limited';

export type Ws6Progress = {
	readonly state: Ws6ProgressState;
	readonly reason: readonly string[];
	readonly step: number;
	readonly continuationId?: string;
	readonly realizationKey: string;
	readonly completeRoots: readonly number[];
	readonly pilotRoots: readonly number[];
	readonly droppedCandidates: number;
	readonly unresolvedStrata: number;
	readonly coverageKey: string;
	readonly progressKey: string;
};

export type Ws6TerminalLinearSeCheck = {
	readonly objectiveId: string;
	readonly sourceId: string;
	readonly se: number;
	readonly target: number;
	readonly required?: boolean;
};

export type Ws6ProgressInput = {
	readonly plan: Ws6ProductionPlan;
	/** Committed production roots per source, per replicate index. */
	readonly committedBySource: Readonly<Record<string, readonly number[]>>;
	readonly realizationKey: string;
	readonly continuationId?: string;
	readonly pilotRootsBySource?: Readonly<Record<string, number>>;
	readonly droppedCandidates?: number;
	readonly unresolvedStrata?: number;
	readonly coverageKey?: string;
	/** More is to be appended to this plan: whatever is committed of it ends nothing. */
	readonly provisional?: boolean;
	readonly unresolvedDiscovery?: boolean;
	readonly unsupportedUncertainty?: boolean;
	readonly unqualifiedCoverage?: boolean;
	readonly missingSampledStrata?: boolean;
	readonly unboundedTails?: boolean;
	/** The noise of the field over its target, or not measured of this light. */
	readonly openFieldNoise?: 'missed' | 'unresolved';
	/** C15 withheld dispositions; never overwritten by a progress label. */
	readonly failedPhysicalLaw?: boolean;
	readonly invalidSolver?: boolean;
	readonly inadmissibleGeneration?: boolean;
	readonly terminalLinearSeChecks?: readonly Ws6TerminalLinearSeCheck[];
};

export type Ws6ProgressResult =
	| {
			readonly ok: true;
			readonly disposition: 'withheld';
			readonly reasons: readonly string[];
	  }
	| {
			readonly ok: true;
			readonly disposition: 'publication';
			readonly progress: Ws6Progress;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * Terminal observation and progress state. One frozen work target; never stops
 * early for small SE and never adds samples for an observed peak. Only the
 * label changes at the final barrier.
 */
export function evaluateWs6Progress(input: Ws6ProgressInput): Ws6ProgressResult {
	const plan = input.plan;
	if (!plan || plan.contract !== 'g4-ws6-production-plan/v1')
		return freezeContract({
			ok: false as const,
			reason: 'invalid-plan',
			message: 'WS6 progress requires an immutable production plan.',
		});
	if (typeof input.realizationKey !== 'string' || input.realizationKey.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-realization-key',
			message: 'WS6 progress requires a nonempty realizationKey.',
		});
	const withheldReasons: string[] = [];
	if (input.failedPhysicalLaw === true) withheldReasons.push('failed-physical-law');
	if (input.invalidSolver === true) withheldReasons.push('invalid-solver');
	if (input.inadmissibleGeneration === true) withheldReasons.push('inadmissible-generation');
	if (withheldReasons.length > 0)
		return freezeContract({
			ok: true as const,
			disposition: 'withheld' as const,
			reasons: freezeContract(withheldReasons.sort(compareCodeUnits)),
		});
	const completeRoots: number[] = [];
	const pilotRoots: number[] = [];
	let anyCommitted = false;
	let allTargetsMet = true;
	for (const source of plan.sources) {
		const committed = input.committedBySource[source.sourceId];
		if (!Array.isArray(committed) || committed.length !== plan.replicateCount)
			return freezeContract({
				ok: false as const,
				reason: 'committed-width-mismatch',
				message: `WS6 progress source ${source.sourceId} requires ${plan.replicateCount} replicate counts.`,
			});
		let total = 0;
		for (const count of committed) {
			if (!Number.isSafeInteger(count) || count < 0)
				return freezeContract({
					ok: false as const,
					reason: 'invalid-committed-count',
					message: `WS6 progress source ${source.sourceId} has an invalid committed count.`,
				});
			if (count > source.targetPerReplicate)
				return freezeContract({
					ok: false as const,
					reason: 'committed-exceeds-target',
					message: `WS6 progress source ${source.sourceId} committed more roots than its frozen target.`,
				});
			total += count;
			if (!Number.isSafeInteger(total))
				return freezeContract({
					ok: false as const,
					reason: 'numerical-overflow',
					message: `WS6 progress source ${source.sourceId} root sum overflowed.`,
				});
		}
		completeRoots.push(total);
		if (total > 0) anyCommitted = true;
		if (committed.some((count) => count < source.targetPerReplicate)) allTargetsMet = false;
		const pilot = input.pilotRootsBySource?.[source.sourceId] ?? 0;
		if (!Number.isSafeInteger(pilot) || pilot < 0)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-pilot-roots',
				message: `WS6 progress pilot roots for ${source.sourceId} must be a nonnegative safe integer.`,
			});
		pilotRoots.push(pilot);
	}
	const droppedCandidates = input.droppedCandidates ?? 0;
	const unresolvedStrata = input.unresolvedStrata ?? 0;
	if (!Number.isSafeInteger(droppedCandidates) || droppedCandidates < 0)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-dropped-candidates',
			message: 'WS6 progress droppedCandidates must be a nonnegative safe integer.',
		});
	if (!Number.isSafeInteger(unresolvedStrata) || unresolvedStrata < 0)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-unresolved-strata',
			message: 'WS6 progress unresolvedStrata must be a nonnegative safe integer.',
		});
	const coverageKey = input.coverageKey ?? plan.planKey;
	if (typeof coverageKey !== 'string' || coverageKey.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-coverage-key',
			message: 'WS6 progress coverageKey must be nonempty.',
		});
	// Step = number of fully completed milestones across every source/replicate.
	let step = 0;
	for (const milestone of plan.milestones) {
		let completed = true;
		for (const source of plan.sources) {
			const committed = input.committedBySource[source.sourceId]!;
			const entry = milestone.sources.find((s) => s.sourceId === source.sourceId);
			const requiredPerReplicate = entry?.cumulativePerReplicate ?? source.targetPerReplicate;
			if (committed.some((count) => count < requiredPerReplicate)) {
				completed = false;
				break;
			}
		}
		if (completed) step += 1;
		else break;
	}
	let state: Ws6ProgressState;
	const reasons: string[] = [];
	if (!anyCommitted) {
		state = 'first';
	} else if (!allTargetsMet || input.provisional === true) {
		state = 'refining';
	} else {
		// Final barrier: evaluate terminal limited reasons from frozen targets.
		if (input.unresolvedDiscovery === true) reasons.push('unresolved-discovery');
		if (input.unsupportedUncertainty === true) reasons.push('unsupported-uncertainty');
		if (input.unqualifiedCoverage === true) reasons.push('unqualified-coverage');
		if (input.missingSampledStrata === true) reasons.push('missing-sampled-strata');
		if (input.unboundedTails === true) reasons.push('unbounded-tails');
		if (input.openFieldNoise) reasons.push(`field-noise-${input.openFieldNoise}`);
		// Plan reasons already include every source's own.
		reasons.push(...plan.planReasons);
		for (const check of input.terminalLinearSeChecks ?? []) {
			if (typeof check.objectiveId !== 'string' || typeof check.sourceId !== 'string') {
				reasons.push('terminal-linear-se-invalid');
				continue;
			}
			if (check.required === false) continue;
			if (!(Number.isFinite(check.target) && check.target > 0)) {
				reasons.push(`terminal-linear-se-unsupported:${check.objectiveId}:${check.sourceId}`);
				continue;
			}
			if (!Number.isFinite(check.se) || check.se < 0) {
				reasons.push(`terminal-linear-se-invalid:${check.objectiveId}:${check.sourceId}`);
				continue;
			}
			if (check.se > check.target)
				reasons.push(`terminal-linear-se-missed:${check.objectiveId}:${check.sourceId}`);
		}
		const uniqueReasons = [...new Set(reasons)].sort(compareCodeUnits);
		state = uniqueReasons.length > 0 ? 'limited' : 'settled';
		reasons.length = 0;
		reasons.push(...uniqueReasons);
	}
	const progressKey = encodeCanonicalTuple([
		'g4-ws6-progress/v1',
		input.realizationKey,
		state,
		reasons,
		step,
		input.continuationId ?? null,
		completeRoots,
		pilotRoots,
		droppedCandidates,
		unresolvedStrata,
		coverageKey,
	]);
	return freezeContract({
		ok: true as const,
		disposition: 'publication' as const,
		progress: freezeContract({
			state,
			reason: freezeContract(reasons),
			step,
			...(input.continuationId !== undefined ? { continuationId: input.continuationId } : {}),
			realizationKey: input.realizationKey,
			completeRoots: freezeContract(completeRoots),
			pilotRoots: freezeContract(pilotRoots),
			droppedCandidates,
			unresolvedStrata,
			coverageKey,
			progressKey,
		}),
	});
}

export type Ws6SparseScreenResult = {
	readonly ok: boolean;
	readonly sparse: boolean;
	readonly reasons: readonly string[];
	readonly replicates: readonly {
		readonly replicateIndex: number;
		readonly positiveRoots: number;
		readonly rootCount: number;
		readonly absoluteTotal: number;
		readonly maxRootFraction: number;
		readonly sparse: boolean;
	}[];
};

/**
 * Statistical sparse screen on a required caster's integrated downstream root
 * sums: sparse when any replicate has fewer than 32 positive roots or one
 * root exceeds 1% of the absolute total.
 */
export function applyWs6SparseScreen(
	replicateRootSums: readonly (readonly number[] | Readonly<Ws6SparseReplicateSums>)[],
): Ws6SparseScreenResult {
	const replicates: {
		replicateIndex: number;
		positiveRoots: number;
		rootCount: number;
		absoluteTotal: number;
		maxRootFraction: number;
		sparse: boolean;
	}[] = [];
	const reasons: string[] = [];
	if (!Array.isArray(replicateRootSums) || replicateRootSums.length === 0)
		return freezeContract({
			ok: false as const,
			sparse: true,
			reasons: freezeContract(['empty-replicates']),
			replicates: freezeContract(replicates),
		});
	let anySparse = false;
	for (let r = 0; r < replicateRootSums.length; r++) {
		const own = replicateRootSums[r];
		const added = own && 'positiveRoots' in own ? own : null;
		const sums = added ? [] : (own as readonly number[] | undefined);
		if (!sums || typeof sums.length !== 'number')
			return freezeContract({
				ok: false as const,
				sparse: true,
				reasons: freezeContract(['invalid-replicate-sums']),
				replicates: freezeContract(replicates),
			});
		let positiveRoots = added?.positiveRoots ?? 0;
		let absTotal = added?.absoluteTotal ?? 0;
		let maxAbs = added?.maxAbsolute ?? 0;
		for (let i = 0; i < sums.length; i++) {
			const value = sums[i]!;
			if (!Number.isFinite(value))
				return freezeContract({
					ok: false as const,
					sparse: true,
					reasons: freezeContract(['nonfinite-root-sum']),
					replicates: freezeContract(replicates),
				});
			if (value > 0) positiveRoots += 1;
			const abs = Math.abs(value);
			absTotal += abs;
			if (abs > maxAbs) maxAbs = abs;
		}
		const verdict = ws6SparseReplicateVerdict(
			{ positiveRoots, absoluteTotal: absTotal, maxAbsolute: maxAbs },
			r,
		);
		const { maxFraction } = verdict;
		const sparse = verdict.reasons.length > 0;
		if (sparse) anySparse = true;
		reasons.push(...verdict.reasons);
		replicates.push(
			freezeContract({
				replicateIndex: r,
				positiveRoots,
				rootCount: added ? positiveRoots : sums.length,
				absoluteTotal: absTotal,
				maxRootFraction: maxFraction,
				sparse,
			}),
		);
	}
	return freezeContract({
		ok: true as const,
		sparse: anySparse,
		reasons: freezeContract([...new Set(reasons)].sort(compareCodeUnits)),
		replicates: freezeContract(replicates),
	});
}

/** Milestone append counts for a plan source at a given step (qualification helper). */
export function ws6MilestoneCumulativePerReplicate(
	plan: Ws6ProductionPlan,
	sourceId: string,
	step: number,
): number | null {
	const source = plan.sources.find((s) => s.sourceId === sourceId);
	if (!source || !Number.isInteger(step) || step < 0) return null;
	if (step >= source.milestones.length) return source.targetPerReplicate;
	return source.milestones[step]!.cumulativePerReplicate;
}

export type Ws6PlanVerdict = { readonly ok: boolean; readonly issues: readonly string[] };

/** Names the seal of the terminal targets in a plan key. */
const TARGETS_IN_KEY = 'g4-ws6-terminal-targets/v1';

type PlanLooks = 'all' | 'one' | 'two';
const LOOKS_IN_KEY = {
	all: [],
	one: [['g4-ws6-one-look/v1']],
	two: [['g4-ws6-two-looks/v1']],
} satisfies Record<PlanLooks, readonly unknown[]>;

/** The key that names a plan: all that it says, and what was asked for by name when it was made. */
export function ws6PlanKey(
	{
		replicateCount,
		sources,
		partitionRefinement: partition,
		terminalTargets,
		planReasons,
	}: Pick<
		Ws6ProductionPlan,
		'replicateCount' | 'sources' | 'partitionRefinement' | 'terminalTargets' | 'planReasons'
	>,
	looks: PlanLooks = 'all',
	withReasons = false,
): string {
	return encodeCanonicalTuple([
		'g4-ws6-production-plan/v1',
		replicateCount,
		sources.map((source) => [
			source.sourceId,
			source.targetRoots,
			source.capRoots,
			source.exponent,
			source.sparse,
			source.unresolvedFlags,
			source.planReasons,
			...(source.aims ? [['g4-path-budget/v1', source.aims]] : []),
		]),
		...(partition
			? [
					[
						'g4-ws6-partition/v1',
						partition.baseCellSizeM,
						...(partition.coarserAreas ? [partition.coarserAreas] : []),
						partition.splitRounds,
						partition.partitionGeneration,
					],
				]
			: []),
		...(terminalTargets ? [[TARGETS_IN_KEY, terminalTargets.digest]] : []),
		...LOOKS_IN_KEY[looks],
		...(withReasons ? [['g4-ws6-plan-reasons/v1', planReasons]] : []),
	]);
}

/**
 * Whether a plan has the key that names it, letter for letter. It does not keep how many looks were
 * asked for, or whether its reasons were given with it, so the end of the key says which to compare.
 */
function hasOwnKey(plan: Ws6ProductionPlan): boolean {
	const { planKey, milestones, planReasons } = plan;
	const ends = (parts: readonly unknown[]) =>
		parts.length > 0 && planKey.endsWith(`,${parts.map(encodeCanonicalElement).join(',')}]]`);
	const reasons = [['g4-ws6-plan-reasons/v1', planReasons]];
	const withReasons = ends(reasons);
	const looks = (['one', 'two'] as const).find((own) =>
		ends([...LOOKS_IN_KEY[own], ...(withReasons ? reasons : [])]),
	);
	if ((looks === 'one' && milestones.length > 1) || (looks === 'two' && milestones.length > 2))
		return false;
	return planKey === ws6PlanKey(plan, looks, withReasons);
}

/** Whether both name the same sources, each once, in whatever order. */
export const sameWs6Sources = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && new Set(a).size === a.length && a.every((id) => b.includes(id));

/**
 * What a glance at a plan tells: canonical commits are 256-aligned per replicate, and its targets are the
 * ones that its key names, of its own sources. Whoever solves by it verifies the bytes as well.
 */
export function verifyWs6PlanForm(plan: Ws6ProductionPlan): Ws6PlanVerdict {
	const issues: string[] = [];
	if (!plan || plan.contract !== 'g4-ws6-production-plan/v1') {
		return { ok: false, issues: ['invalid-plan'] };
	}
	if (!Number.isSafeInteger(plan.replicateCount) || plan.replicateCount < 1)
		issues.push('invalid-replicate-count');
	else issues.push(...ws6CommitmentIssues(plan, WS6_CANONICAL_COMMIT_ROOTS));
	for (const source of plan.sources) {
		if (source.targetRoots !== source.targetPerReplicate * plan.replicateCount)
			issues.push(`target-replicate-mismatch:${source.sourceId}`);
		if (source.targetPerReplicate % WS6_CANONICAL_COMMIT_ROOTS !== 0)
			issues.push(`target-block-misaligned:${source.sourceId}`);
		if (source.aims && !validPlannedAims(source.aims))
			issues.push(`invalid-aims:${source.sourceId}`);
		let expectedCumulative = 0;
		for (const milestone of source.milestones) {
			if (milestone.cumulativePerReplicate % WS6_CANONICAL_COMMIT_ROOTS !== 0)
				issues.push(`milestone-block-misaligned:${source.sourceId}:${milestone.step}`);
			if (milestone.cumulativePerReplicate !== expectedCumulative + milestone.appendPerReplicate)
				issues.push(`milestone-append-mismatch:${source.sourceId}:${milestone.step}`);
			expectedCumulative = milestone.cumulativePerReplicate;
		}
		if (expectedCumulative !== source.targetPerReplicate)
			issues.push(`milestone-target-mismatch:${source.sourceId}`);
	}
	if (plan.partitionRefinement !== undefined) {
		const refinement = plan.partitionRefinement;
		if (!(Number.isFinite(refinement.baseCellSizeM) && refinement.baseCellSizeM > 0))
			issues.push('invalid-partition-base-cell-size');
		if (!validCoarserAreas(refinement)) issues.push('invalid-partition-coarser-areas');
		if (!Array.isArray(refinement.splitRounds) || refinement.splitRounds.length === 0)
			issues.push('invalid-partition-split-rounds');
		else {
			const seen = new Set<string>();
			for (const round of refinement.splitRounds) {
				if (!Array.isArray(round) || round.length === 0)
					issues.push('invalid-partition-split-round');
				else
					for (const cellId of round) {
						if (typeof cellId !== 'string' || cellId.length === 0 || seen.has(cellId))
							issues.push(`invalid-partition-split-cell:${String(cellId)}`);
						seen.add(cellId);
					}
			}
		}
		if (
			typeof refinement.partitionGeneration !== 'string' ||
			refinement.partitionGeneration.length === 0
		)
			issues.push('invalid-partition-generation');
	}
	const targets = plan.terminalTargets;
	/** Says more of a key that is not the plan's own; what the key holds never vouches for it. */
	const named = (part: unknown) => plan.planKey.includes(encodeCanonicalElement(part));
	if (targets === undefined) {
		if (named(TARGETS_IN_KEY)) issues.push('missing-terminal-targets');
	} else if (!validWs6SealedTerminalTargets(targets)) issues.push('invalid-terminal-targets');
	else {
		if (!named([TARGETS_IN_KEY, targets.digest])) issues.push('terminal-targets-of-another-plan');
		const sourceIds = ws6SealedTargetSources(targets);
		if (
			!sourceIds ||
			!sameWs6Sources(
				sourceIds,
				plan.sources.map(({ sourceId }) => sourceId),
			)
		)
			issues.push('terminal-target-sources-mismatch');
	}
	if (issues.length === 0 && !hasOwnKey(plan)) issues.push('plan-key-mismatch');
	return { ok: issues.length === 0, issues };
}

/** Everything about a plan, with the bytes of its targets against their seal, in small steps. */
export function* verifyWs6ProductionPlanSteps(
	plan: Ws6ProductionPlan,
): Generator<void, Ws6PlanVerdict, void> {
	const form = verifyWs6PlanForm(plan);
	if (!form.ok || !plan.terminalTargets) return form;
	return (yield* intactWs6SealedTerminalTargetsSteps(plan.terminalTargets))
		? form
		: { ok: false, issues: ['terminal-targets-seal-broken'] };
}

export const verifyWs6ProductionPlan = (plan: Ws6ProductionPlan): Ws6PlanVerdict =>
	drainSteps(verifyWs6ProductionPlanSteps(plan));
