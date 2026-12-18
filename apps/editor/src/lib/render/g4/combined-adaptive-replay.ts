/**
 * G4 Stage 5c · combined adaptive replay orchestration & matched evaluation.
 *
 * Pure, runtime-safe orchestration layer that composes:
 * - Stage 5a sampling contracts (Owen-scrambled Sobol RQMC, defensive mixtures,
 *   stratification, variance-balanced allocation, correlation-guarded splitting,
 *   Student-t / paired bootstrap / covariance inference),
 * - Stage 2b conservative reconstruction operators (Neumann diffusion,
 *   symmetric Sinkhorn, identity control) and operator-law verification,
 * - Stage 4c accepted covariance/gain-transform parity helpers,
 * - real GGX microfacet rough-dielectric transmission for measuring actual
 *   path correlations on rough curved glass interfaces.
 *
 * Not auto-activated in production; Stage 6a owns worker/options wiring.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	createIdentityOperator,
	createNeumannOperator,
	createSymmetricSinkhornOperator,
	verifyReconstructionOperatorLaws,
	type FiniteVolumeGraph,
	type OperatorApplyResult,
	type ReconstructionLawCheck,
	type ReconstructionOperator,
} from './receiver-reconstruction';
import {
	meanConfidenceInterval95,
	pairedBootstrapMeanInterval,
	type MeanConfidenceInterval95,
	type PairedBootstrapInterval,
} from './sampling-inference';
import { createSobolOwenSampler } from './sampling-rqmc';
import { selectSplitFanout, type SplitFanoutDecision } from './sampling-splitting';
import { transformCovarianceWithParity } from './spectral-integration';

export const COMBINED_ADAPTIVE_REPLAY_CONTRACT = 'g4-combined-adaptive-replay/v1' as const;

export type CombinedSamplingArm =
	| 'iid'
	| 'rqmc-only'
	| 'mixture-only'
	| 'adaptive-5a'
	| 'learned-guide-defensive';

export type CombinedReconstructionArm = 'neumann' | 'sinkhorn-1hop' | 'sinkhorn-2hop' | 'identity';

export type CombinedPropagationArm =
	| 'uniform-base'
	| 'uniform-matched'
	| 'adaptive-combined'
	| 'nearest-cell-control';

export const CANONICAL_U2_GATES = {
	peakRelativeErrorMax: 0.05,
	fwhmRelativeErrorMax: 0.08,
	shapeL1RelativeMax: 0.08,
	massRelativeErrorMax: 0.01,
	lawErrorMax: 1e-8,
	fp64ConservationMax: 1e-9,
} as const;

export type CombinedReconstructionEval = {
	readonly arm: CombinedReconstructionArm;
	readonly operator: ReconstructionOperator;
	readonly applyResult: OperatorApplyResult;
	readonly laws: ReconstructionLawCheck;
	readonly buildMs: number;
	readonly applyMs: number;
	readonly operatorEntries: number;
	/** Peak dense qualification matrix bytes (`n × n × 8`), not retained runtime memory. */
	readonly denseLawMatrixBytes: number;
	/** In-memory sparse operator estimate (`operatorEntries × 16` for index + FP64 value). */
	readonly sparseOperatorBytes: number;
	/** In-memory field typed-array bytes (`n × 8` for Float64Array). */
	readonly fieldTypedArrayBytes: number;
	/** UTF-8 JSON payload size kept strictly separate from memory footprint. */
	readonly fieldSerializationBytes: number;
	readonly fallbackUsed: boolean;
};

export type FwhmApplicability = 'applicable' | 'not-applicable';
export type FwhmStatus = 'pass' | 'fail' | 'not-applicable' | 'unavailable';

export type CombinedFieldMetrics = {
	readonly peakValue: number;
	readonly referencePeak: number;
	readonly peakRelativeError: number;
	readonly fwhmApplicability: FwhmApplicability;
	readonly fwhmStatus: FwhmStatus;
	readonly fwhmRadiusM: number | null;
	readonly referenceFwhmRadiusM: number | null;
	readonly fwhmRelativeError: number | null;
	readonly shapeL1Relative: number;
	readonly massBefore: number;
	readonly massAfter: number;
	readonly referenceMass: number;
	readonly massRelativeError: number;
	readonly minValue: number;
	readonly maxValue: number;
	readonly nonnegative: boolean;
	readonly constantRightError: number;
	readonly weightedLeftError: number;
	readonly crossComponentTransfer: number;
	readonly gates: {
		readonly peak: boolean;
		readonly fwhm: boolean;
		readonly shapeL1: boolean;
		readonly mass: boolean;
		readonly positivity: boolean;
		readonly laws: boolean;
		readonly noCrossComponent: boolean;
		readonly passed: boolean;
	};
};

export type PairedObservation = {
	readonly pairIndex: number;
	readonly order: 'AB' | 'BA';
	readonly baseline: number;
	readonly candidate: number;
};

export type H5Disposition = 'confirmed-savings' | 'confirmed-regression' | 'inconclusive';

export type PairedH5Comparison = {
	readonly id: string;
	readonly unit: string;
	readonly pairCount: number;
	readonly baselineMean: number;
	readonly candidateMean: number;
	readonly baselineMedian: number;
	readonly candidateMedian: number;
	/** Candidate minus baseline; negative means candidate is cheaper/faster. */
	readonly meanDifference: number;
	readonly relativeSavings: number;
	readonly studentT95: MeanConfidenceInterval95;
	readonly bootstrap95: PairedBootstrapInterval;
	readonly worstPairRelativeRegression: number;
	/** Explicit H5 disposition derived from both 95% CIs and worst-pair regression. */
	readonly disposition: H5Disposition;
	/** True strictly when `disposition === 'confirmed-savings'`. */
	readonly savingsConfirmed: boolean;
	readonly noWorstCaseRegression: boolean;
	readonly observations: readonly PairedObservation[];
};

export type CombinedCostBreakdown = {
	readonly modeledWorkUnits: {
		readonly setup: number;
		readonly pilot: number;
		readonly guideFit: number;
		readonly trace: number;
		readonly splitChildren: number;
		readonly reconstructionBuild: number;
		readonly reconstructionApply: number;
		readonly exchange: number;
		readonly solveSweeps: number;
		readonly total: number;
	};
	readonly measuredWallMs: {
		readonly setup: number;
		readonly pilot: number;
		readonly trace: number;
		readonly reconstruction: number;
		readonly exchangeSetup: number;
		readonly solve: number;
		readonly total: number;
	};
	/** In-memory retained typed-array / sparse operator byte footprint. */
	readonly retainedMemoryBytes: {
		readonly operatorSparse: number;
		readonly fieldTypedArray: number;
		readonly guide: number;
		readonly exchange: number;
		readonly total: number;
	};
	/** Peak qualification-only bytes (e.g., dense n×n×8 law matrix when materialized). */
	readonly peakQualificationBytes: {
		readonly denseLawMatrix: number;
		readonly total: number;
	};
	/** UTF-8 JSON serialization size kept separate from in-memory footprint. */
	readonly serializationBytes: {
		readonly fieldJson: number;
		readonly total: number;
	};
};

export type RoughInterfaceSplittingReport = {
	readonly roughness: number;
	readonly childCount: number;
	readonly trialCount: number;
	/** Unconditional intraclass correlation (includes shared launch-point prefix variance). */
	readonly measuredSharedCorrelation: number;
	readonly measuredDecorrelatedCorrelation: number;
	/** Conditional inter-child correlation after removing launch-point prefix variance. */
	readonly conditionalSharedCorrelation: number;
	readonly conditionalDecorrelatedCorrelation: number;
	readonly measuredPrefixVariance: number;
	readonly measuredConditionalVarianceShared: number;
	readonly measuredConditionalVarianceDecorrelated: number;
	readonly parentVarianceShared: number;
	readonly averageChildVarianceShared: number;
	readonly parentVarianceDecorrelated: number;
	readonly averageChildVarianceDecorrelated: number;
	readonly decisionShared: SplitFanoutDecision;
	readonly decisionDecorrelated: SplitFanoutDecision;
	readonly naiveSharedMseRatioVsUnsplit: number;
	readonly selectedSharedMseRatioVsUnsplit: number;
	readonly decorrelatedMseRatioVsUnsplit: number;
	readonly selectedDecorrelatedMseRatioVsUnsplit: number;
	readonly guardPreventedInflation: boolean;
	readonly decorrelatedSplitImproved: boolean;
};

export type ReplicateCovarianceSummary = {
	readonly replicates: number;
	readonly channels: 3;
	readonly mean: readonly [number, number, number];
	readonly covarianceUpper: readonly number[];
	readonly channelCorrelationRG: number;
	readonly channelCorrelationRB: number;
	readonly channelCorrelationGB: number;
	readonly linearContrastFullVariance: number;
	readonly linearContrastDiagonalVariance: number;
	readonly fullOverDiagonalRatio: number;
	readonly gain: readonly [number, number, number];
	readonly gainTransformParityError: number;
	readonly essDiagnostic: number;
	readonly sampleCountClaimedIndependent: false;
};

const nowMs = (): number =>
	typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();

function median(values: readonly number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	return sorted.length % 2 === 1 ? sorted[mid]! : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

function hashSeed(text: string): number {
	let h = 0x811c9dc5 >>> 0;
	for (let i = 0; i < text.length; i += 1) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h >>> 0;
}

function createMulberry32(seed: number): () => number {
	let s = seed >>> 0 || 0x9e3779b9;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function estimateOperatorNonzeros(
	operator: ReconstructionOperator,
	laws: ReconstructionLawCheck,
): number {
	let nonzeros = 0;
	for (const row of laws.matrix) {
		for (const value of row) {
			if (Math.abs(value) > 0) nonzeros += 1;
		}
	}
	if (operator.metadata.affinityEntries !== undefined && operator.method === 'symmetric-sinkhorn') {
		return operator.metadata.affinityEntries;
	}
	return nonzeros;
}

export type PreparedCombinedReconstruction = {
	readonly arm: CombinedReconstructionArm;
	readonly operator: ReconstructionOperator;
	readonly laws: ReconstructionLawCheck;
	readonly buildMs: number;
	readonly operatorEntries: number;
	/** Peak dense qualification matrix bytes (`n × n × 8`). */
	readonly denseLawMatrixBytes: number;
	/** In-memory sparse operator byte estimate (`operatorEntries × 16`). */
	readonly sparseOperatorBytes: number;
	/** In-memory field typed-array bytes (`n × 8`). */
	readonly fieldTypedArrayBytes: number;
};

/**
 * Build one Stage 2b reconstruction operator and verify its conservation and
 * operator laws once per `(graph, arm)` so repeated replicate applications
 * reuse the verified operator without redundant matrix materializations.
 */
export function prepareCombinedReconstruction(input: {
	readonly graph: FiniteVolumeGraph;
	readonly arm: CombinedReconstructionArm;
	readonly bandwidthRadiusByCell: Readonly<Record<string, number>>;
	readonly neumannSteps?: number;
	readonly sinkhornMaxIterations?: number;
	readonly sinkhornTolerance?: number;
	readonly lawTolerance?: number;
}): PreparedCombinedReconstruction {
	const { graph, arm, bandwidthRadiusByCell } = input;
	const n = graph.cells.length;
	const tBuild0 = nowMs();
	let operator: ReconstructionOperator;
	if (arm === 'neumann') {
		operator = createNeumannOperator(graph, {
			steps: input.neumannSteps ?? 4,
			relativeTolerance: 1e-12,
			absoluteTolerance: 1e-14,
			maxIterations: 2000,
			residualGuard: 1e-8,
		});
	} else if (arm === 'sinkhorn-1hop') {
		operator = createSymmetricSinkhornOperator(graph, bandwidthRadiusByCell, {
			maxHops: 1,
			maxIterations: input.sinkhornMaxIterations ?? 4000,
			tolerance: input.sinkhornTolerance ?? 1e-12,
		});
	} else if (arm === 'sinkhorn-2hop') {
		operator = createSymmetricSinkhornOperator(graph, bandwidthRadiusByCell, {
			maxHops: 2,
			maxIterations: input.sinkhornMaxIterations ?? 4000,
			tolerance: input.sinkhornTolerance ?? 1e-12,
		});
	} else {
		operator = createIdentityOperator(graph);
	}
	const buildMs = nowMs() - tBuild0;
	const laws = verifyReconstructionOperatorLaws(
		operator,
		graph,
		input.lawTolerance ?? CANONICAL_U2_GATES.lawErrorMax,
	);
	const operatorEntries = estimateOperatorNonzeros(operator, laws);
	return {
		arm,
		operator,
		laws,
		buildMs,
		operatorEntries,
		denseLawMatrixBytes: n * n * 8,
		sparseOperatorBytes: arm === 'identity' ? 0 : operatorEntries * 16,
		fieldTypedArrayBytes: n * 8,
	};
}

/**
 * Build (or reuse) and apply one Stage 2b reconstruction operator on a registered
 * `FiniteVolumeGraph`, verifying conservation and operator laws and measuring
 * deterministic footprint plus single-process build/apply timings.
 */
export function applyCombinedReconstruction(input: {
	readonly graph: FiniteVolumeGraph;
	readonly arm: CombinedReconstructionArm;
	readonly rawValues: readonly number[];
	readonly bandwidthRadiusByCell: Readonly<Record<string, number>>;
	readonly neumannSteps?: number;
	readonly sinkhornMaxIterations?: number;
	readonly sinkhornTolerance?: number;
	readonly lawTolerance?: number;
	readonly prepared?: PreparedCombinedReconstruction;
}): CombinedReconstructionEval {
	const prepared =
		input.prepared ??
		prepareCombinedReconstruction({
			graph: input.graph,
			arm: input.arm,
			bandwidthRadiusByCell: input.bandwidthRadiusByCell,
			neumannSteps: input.neumannSteps,
			sinkhornMaxIterations: input.sinkhornMaxIterations,
			sinkhornTolerance: input.sinkhornTolerance,
			lawTolerance: input.lawTolerance,
		});

	const tApply0 = nowMs();
	const applyResult = prepared.operator.apply(input.rawValues);
	const applyMs = nowMs() - tApply0;

	const fieldSerializationBytes = JSON.stringify(applyResult.values).length;
	return {
		arm: prepared.arm,
		operator: prepared.operator,
		applyResult,
		laws: prepared.laws,
		buildMs: prepared.buildMs,
		applyMs,
		operatorEntries: prepared.operatorEntries,
		denseLawMatrixBytes: prepared.denseLawMatrixBytes,
		sparseOperatorBytes: prepared.sparseOperatorBytes,
		fieldTypedArrayBytes: prepared.fieldTypedArrayBytes,
		fieldSerializationBytes,
		fallbackUsed: prepared.operator.metadata.fallbackUsed,
	};
}

/**
 * Estimate radial FWHM (half-maximum radius) around a 2D chart center by
 * monotonic radial-bin averaging, matching the Stage 2b U2 protocol.
 */
export function estimateRadialFwhmM(
	graph: FiniteVolumeGraph,
	values: readonly number[],
	center: readonly [number, number],
	peak: number,
): number | null {
	if (!(peak > 0)) return null;
	const half = 0.5 * peak;
	const rings = new Map<number, { sum: number; weight: number; radius: number }>();
	for (let i = 0; i < graph.cells.length; i += 1) {
		const cell = graph.cells[i]!;
		const r = Math.hypot(cell.centroidChart[0] - center[0], cell.centroidChart[1] - center[1]);
		const bucket = Math.round(r * 400);
		const entry = rings.get(bucket) ?? { sum: 0, weight: 0, radius: 0 };
		entry.sum += cell.areaM2 * values[i]!;
		entry.weight += cell.areaM2;
		entry.radius += cell.areaM2 * r;
		rings.set(bucket, entry);
	}
	const profile = [...rings.values()]
		.filter((e) => e.weight > 0)
		.map((e) => ({ r: e.radius / e.weight, v: e.sum / e.weight }))
		.sort((a, b) => a.r - b.r);
	if (profile.length < 2) return null;
	for (let i = 1; i < profile.length; i += 1) {
		const prev = profile[i - 1]!;
		const curr = profile[i]!;
		if (prev.v >= half && curr.v <= half && prev.v > curr.v) {
			const t = (prev.v - half) / (prev.v - curr.v);
			return prev.r + t * (curr.r - prev.r);
		}
	}
	return null;
}

/**
 * Score a reconstructed density vector against an independent FP64 reference
 * using the canonical Stage 2b / Stage 5c U2 acceptance gates.
 */
export function evaluateCombinedFieldMetrics(input: {
	readonly graph: FiniteVolumeGraph;
	readonly rawValues: readonly number[];
	readonly reconstructedValues: readonly number[];
	readonly referenceValues: readonly number[];
	readonly laws: ReconstructionLawCheck;
	readonly fwhmCenter?: readonly [number, number] | null;
	readonly fwhmApplicability?: FwhmApplicability;
	readonly referencePeakOverride?: number;
	readonly referenceFwhmOverride?: number | null;
	readonly gates?: Partial<typeof CANONICAL_U2_GATES>;
}): CombinedFieldMetrics {
	const gates = { ...CANONICAL_U2_GATES, ...input.gates };
	const { graph, rawValues, reconstructedValues, referenceValues, laws } = input;
	const n = graph.cells.length;
	let massBefore = 0;
	let massAfter = 0;
	let referenceMass = 0;
	let l1Error = 0;
	let peakValue = Number.NEGATIVE_INFINITY;
	let referencePeak = Number.NEGATIVE_INFINITY;
	let minValue = Number.POSITIVE_INFINITY;
	let maxValue = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < n; i += 1) {
		const area = graph.cells[i]!.areaM2;
		const raw = rawValues[i]!;
		const val = reconstructedValues[i]!;
		const ref = referenceValues[i]!;
		massBefore += area * raw;
		massAfter += area * val;
		referenceMass += area * ref;
		l1Error += area * Math.abs(val - ref);
		if (val > peakValue) peakValue = val;
		if (ref > referencePeak) referencePeak = ref;
		if (val < minValue) minValue = val;
		if (val > maxValue) maxValue = val;
	}
	const refPeak = input.referencePeakOverride ?? referencePeak;
	const peakRelativeError = refPeak > 0 ? (peakValue - refPeak) / refPeak : 0;
	const shapeL1Relative = referenceMass > 0 ? l1Error / referenceMass : 0;
	const massRelativeError =
		massBefore > 0
			? Math.abs(massAfter - massBefore) / massBefore
			: Math.abs(massAfter - massBefore);

	const fwhmCenter = input.fwhmCenter ?? null;
	const fwhmApplicability: FwhmApplicability =
		input.fwhmApplicability ?? (fwhmCenter !== null ? 'applicable' : 'not-applicable');
	const referenceFwhmRadiusM =
		fwhmApplicability === 'not-applicable'
			? null
			: input.referenceFwhmOverride !== undefined
				? input.referenceFwhmOverride
				: fwhmCenter
					? estimateRadialFwhmM(graph, referenceValues, fwhmCenter, refPeak)
					: null;
	const fwhmRadiusM =
		fwhmApplicability === 'not-applicable' || !fwhmCenter
			? null
			: estimateRadialFwhmM(graph, reconstructedValues, fwhmCenter, peakValue);
	const fwhmRelativeError =
		fwhmApplicability === 'applicable' &&
		referenceFwhmRadiusM !== null &&
		referenceFwhmRadiusM > 0 &&
		fwhmRadiusM !== null
			? (fwhmRadiusM - referenceFwhmRadiusM) / referenceFwhmRadiusM
			: null;

	// Fail closed: only explicit `not-applicable` waives the FWHM gate.
	let fwhmStatus: FwhmStatus;
	let fwhmOk: boolean;
	if (fwhmApplicability === 'not-applicable') {
		fwhmStatus = 'not-applicable';
		fwhmOk = true;
	} else if (fwhmRelativeError === null || !Number.isFinite(fwhmRelativeError)) {
		fwhmStatus = 'unavailable';
		fwhmOk = false;
	} else if (Math.abs(fwhmRelativeError) <= gates.fwhmRelativeErrorMax) {
		fwhmStatus = 'pass';
		fwhmOk = true;
	} else {
		fwhmStatus = 'fail';
		fwhmOk = false;
	}

	const peakOk = Math.abs(peakRelativeError) <= gates.peakRelativeErrorMax;
	const shapeOk = shapeL1Relative <= gates.shapeL1RelativeMax;
	const massOk = massRelativeError <= gates.massRelativeErrorMax;
	const positivityOk = minValue >= -1e-12;
	const lawsOk =
		laws.constantRightError <= gates.lawErrorMax && laws.weightedLeftError <= gates.lawErrorMax;
	const noCrossOk = laws.forbiddenCrossComponentTransfer <= gates.lawErrorMax;

	return {
		peakValue,
		referencePeak: refPeak,
		peakRelativeError,
		fwhmApplicability,
		fwhmStatus,
		fwhmRadiusM,
		referenceFwhmRadiusM,
		fwhmRelativeError,
		shapeL1Relative,
		massBefore,
		massAfter,
		referenceMass,
		massRelativeError,
		minValue,
		maxValue,
		nonnegative: positivityOk,
		constantRightError: laws.constantRightError,
		weightedLeftError: laws.weightedLeftError,
		crossComponentTransfer: laws.forbiddenCrossComponentTransfer,
		gates: {
			peak: peakOk,
			fwhm: fwhmOk,
			shapeL1: shapeOk,
			mass: massOk,
			positivity: positivityOk,
			laws: lawsOk,
			noCrossComponent: noCrossOk,
			passed: peakOk && fwhmOk && shapeOk && massOk && positivityOk && lawsOk && noCrossOk,
		},
	};
}

/**
 * Evaluate H5 paired comparison with AB/BA interleaved observations, Student-t
 * and paired bootstrap 95% confidence intervals, and worst-case regression checks.
 */
export function measurePairedComparison(input: {
	readonly id: string;
	readonly unit: string;
	readonly pairCount: number;
	readonly runBaseline: (pairIndex: number) => number;
	readonly runCandidate: (pairIndex: number) => number;
	readonly bootstrapSeed?: number;
	readonly maxWorstCaseRegression?: number;
}): PairedH5Comparison {
	const pairCount = Math.max(2, input.pairCount);
	const observations: PairedObservation[] = [];
	const baselines: number[] = [];
	const candidates: number[] = [];
	const diffs: number[] = [];
	let worstPairRelativeRegression = 0;

	for (let p = 0; p < pairCount; p += 1) {
		const order: 'AB' | 'BA' = p % 2 === 0 ? 'AB' : 'BA';
		let baseline: number;
		let candidate: number;
		if (order === 'AB') {
			baseline = input.runBaseline(p);
			candidate = input.runCandidate(p);
		} else {
			candidate = input.runCandidate(p);
			baseline = input.runBaseline(p);
		}
		observations.push({ pairIndex: p, order, baseline, candidate });
		baselines.push(baseline);
		candidates.push(candidate);
		diffs.push(candidate - baseline);
		const rel = baseline > 0 ? (candidate - baseline) / baseline : 0;
		if (rel > worstPairRelativeRegression) worstPairRelativeRegression = rel;
	}

	const baselineMean = baselines.reduce((s, v) => s + v, 0) / pairCount;
	const candidateMean = candidates.reduce((s, v) => s + v, 0) / pairCount;
	const meanDifference = candidateMean - baselineMean;
	const relativeSavings = baselineMean > 0 ? (baselineMean - candidateMean) / baselineMean : 0;
	const studentT95 = meanConfidenceInterval95(diffs);
	const bootstrap95 = pairedBootstrapMeanInterval(candidates, baselines, {
		seed: input.bootstrapSeed ?? hashSeed(input.id),
		resamples: 2000,
	});
	const maxRegression = input.maxWorstCaseRegression ?? 0.25;
	const noWorstCaseRegression = worstPairRelativeRegression <= maxRegression;
	let disposition: H5Disposition;
	if (bootstrap95.upper < 0 && studentT95.upper < 0 && noWorstCaseRegression) {
		disposition = 'confirmed-savings';
	} else if (bootstrap95.lower > 0 && studentT95.lower > 0) {
		disposition = 'confirmed-regression';
	} else {
		disposition = 'inconclusive';
	}
	const savingsConfirmed = disposition === 'confirmed-savings';

	return {
		id: input.id,
		unit: input.unit,
		pairCount,
		baselineMean,
		candidateMean,
		baselineMedian: median(baselines),
		candidateMedian: median(candidates),
		meanDifference,
		relativeSavings,
		studentT95,
		bootstrap95,
		worstPairRelativeRegression,
		disposition,
		savingsConfirmed,
		noWorstCaseRegression,
		observations,
	};
}

function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function addScaled3(a: Vec3, b: Vec3, s: number): Vec3 {
	return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize3(v: Vec3): Vec3 {
	const len = Math.hypot(v[0], v[1], v[2]) || 1;
	return [v[0] / len, v[1] / len, v[2] / len];
}

function orthoBasis(d: Vec3): [Vec3, Vec3] {
	const ref: Vec3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
	const u = normalize3(cross3(ref, d));
	const v = normalize3(cross3(d, u));
	return [u, v];
}

function fresnelDielectric(cosI: number, etaI: number, etaT: number): number {
	const cI = Math.min(1, Math.max(0, cosI));
	const sinT2 = (etaI / etaT) ** 2 * (1 - cI * cI);
	if (sinT2 >= 1) return 1;
	const cT = Math.sqrt(Math.max(0, 1 - sinT2));
	const rs = (etaI * cI - etaT * cT) / (etaI * cI + etaT * cT);
	const rp = (etaT * cI - etaI * cT) / (etaT * cI + etaI * cT);
	return 0.5 * (rs * rs + rp * rp);
}

function refract3(I: Vec3, N: Vec3, eta: number): Vec3 | null {
	const cosI = -dot3(I, N);
	const k = 1 - eta * eta * (1 - cosI * cosI);
	if (k < 0) return null;
	const c = Math.sqrt(k);
	return normalize3([
		eta * I[0] + (eta * cosI - c) * N[0],
		eta * I[1] + (eta * cosI - c) * N[1],
		eta * I[2] + (eta * cosI - c) * N[2],
	]);
}

/**
 * Sample an isotropic GGX microfacet half-vector around macro normal `N` with
 * roughness `alpha = max(1e-3, roughness * roughness)`.
 */
export function sampleGgxMicrofacetNormal(
	N: Vec3,
	roughness: number,
	u1: number,
	u2: number,
): Vec3 {
	const alpha = Math.max(1e-4, roughness * roughness);
	const phi = 2 * Math.PI * u1;
	const clampedU2 = Math.min(0.999999, Math.max(0, u2));
	const tanTheta2 = (alpha * alpha * clampedU2) / Math.max(1e-9, 1 - clampedU2);
	const cosTheta = 1 / Math.sqrt(1 + tanTheta2);
	const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
	const [t, b] = orthoBasis(N);
	return normalize3([
		t[0] * sinTheta * Math.cos(phi) + b[0] * sinTheta * Math.sin(phi) + N[0] * cosTheta,
		t[1] * sinTheta * Math.cos(phi) + b[1] * sinTheta * Math.sin(phi) + N[1] * cosTheta,
		t[2] * sinTheta * Math.cos(phi) + b[2] * sinTheta * Math.sin(phi) + N[2] * cosTheta,
	]);
}

export type RoughSphereSpec = {
	readonly center: Vec3;
	readonly radius: number;
	readonly ior: number;
	readonly roughness: number;
	readonly floorY: number;
	readonly floorHalf: number;
	readonly sunDir: Vec3;
	readonly sunIrradiance: readonly [number, number, number];
};

export type RoughSphereRayHit = {
	readonly floorPoint: Vec3;
	readonly transmittance: number;
};

/**
 * Trace one collimated ray through a rough GGX dielectric sphere onto `y = floorY`.
 * `uEntry1/2` and `uExit1/2` perturb the entry and exit microfacet normals; when
 * roughness is very small this reduces continuously to exact Snell/Fresnel.
 */
export function traceRoughSphereCausticRay(
	diskU: number,
	diskV: number,
	uAxis: Vec3,
	vAxis: Vec3,
	rayDir: Vec3,
	sphere: RoughSphereSpec,
	uEntry1: number,
	uEntry2: number,
	uExit1: number,
	uExit2: number,
): RoughSphereRayHit | null {
	const r2 = diskU * diskU + diskV * diskV;
	const R = sphere.radius;
	if (r2 >= R * R) return null;
	const zEntry = -Math.sqrt(R * R - r2);
	const pEntry: Vec3 = [
		sphere.center[0] + uAxis[0] * diskU + vAxis[0] * diskV + rayDir[0] * zEntry,
		sphere.center[1] + uAxis[1] * diskU + vAxis[1] * diskV + rayDir[1] * zEntry,
		sphere.center[2] + uAxis[2] * diskU + vAxis[2] * diskV + rayDir[2] * zEntry,
	];
	const macroEntry = normalize3(sub3(pEntry, sphere.center));
	const mEntry =
		sphere.roughness > 1e-4
			? sampleGgxMicrofacetNormal(macroEntry, sphere.roughness, uEntry1, uEntry2)
			: macroEntry;
	const cosI1 = -dot3(rayDir, mEntry);
	if (cosI1 <= 0) return null;
	const f1 = fresnelDielectric(cosI1, 1.0, sphere.ior);
	const dirIn = refract3(rayDir, mEntry, 1.0 / sphere.ior);
	if (!dirIn) return null;
	const oc = sub3(pEntry, sphere.center);
	const b = dot3(oc, dirIn);
	const c = dot3(oc, oc) - R * R;
	const disc = b * b - c;
	if (disc <= 0) return null;
	const tExit = -b + Math.sqrt(disc);
	if (!(tExit > 1e-6)) return null;
	const pExit = addScaled3(pEntry, dirIn, tExit);
	const macroExitInward = normalize3(sub3(sphere.center, pExit));
	const mExitInward =
		sphere.roughness > 1e-4
			? sampleGgxMicrofacetNormal(macroExitInward, sphere.roughness, uExit1, uExit2)
			: macroExitInward;
	const cosI2 = -dot3(dirIn, mExitInward);
	if (cosI2 <= 0) return null;
	const f2 = fresnelDielectric(cosI2, sphere.ior, 1.0);
	const dirOut = refract3(dirIn, mExitInward, sphere.ior / 1.0);
	if (!dirOut || dirOut[1] >= -1e-4) return null;
	const tFloor = (sphere.floorY - pExit[1]) / dirOut[1];
	if (!(tFloor > 0)) return null;
	const floorPoint = addScaled3(pExit, dirOut, tFloor);
	if (Math.abs(floorPoint[0]) > sphere.floorHalf || Math.abs(floorPoint[2]) > sphere.floorHalf) {
		return null;
	}
	return { floorPoint, transmittance: (1 - f1) * (1 - f2) };
}

function sampleMeanPairCorrelation(matrix: readonly (readonly number[])[]): {
	readonly avgRho: number;
	readonly avgCov: number;
	readonly parentVar: number;
	readonly childVar: number;
} {
	const trials = matrix.length;
	const k = matrix[0]?.length ?? 0;
	if (trials < 2 || k < 2) return { avgRho: 0, avgCov: 0, parentVar: 0, childVar: 0 };
	const childMeans = new Array<number>(k).fill(0);
	const childVars = new Array<number>(k).fill(0);
	const avgByTrial = new Array<number>(trials).fill(0);
	for (let t = 0; t < trials; t += 1) {
		let sum = 0;
		for (let c = 0; c < k; c += 1) {
			const v = matrix[t]![c]!;
			childMeans[c] = childMeans[c]! + v;
			sum += v;
		}
		avgByTrial[t] = sum / k;
	}
	for (let c = 0; c < k; c += 1) childMeans[c] = childMeans[c]! / trials;
	for (let t = 0; t < trials; t += 1) {
		for (let c = 0; c < k; c += 1) {
			const d = matrix[t]![c]! - childMeans[c]!;
			childVars[c] = childVars[c]! + d * d;
		}
	}
	for (let c = 0; c < k; c += 1) childVars[c] = childVars[c]! / (trials - 1);
	const childVar = childVars.reduce((s, v) => s + v, 0) / k;

	let pairRhoSum = 0;
	let pairCovSum = 0;
	let pairCount = 0;
	for (let i = 0; i < k; i += 1) {
		for (let j = i + 1; j < k; j += 1) {
			const vi = childVars[i]!;
			const vj = childVars[j]!;
			if (!(vi > 0 && vj > 0)) continue;
			let cov = 0;
			for (let t = 0; t < trials; t += 1) {
				cov += (matrix[t]![i]! - childMeans[i]!) * (matrix[t]![j]! - childMeans[j]!);
			}
			cov /= trials - 1;
			pairCovSum += cov;
			pairRhoSum += cov / Math.sqrt(vi * vj);
			pairCount += 1;
		}
	}
	const avgRho = pairCount > 0 ? pairRhoSum / pairCount : 0;
	const avgCov = pairCount > 0 ? pairCovSum / pairCount : 0;
	const avgMean = avgByTrial.reduce((s, v) => s + v, 0) / trials;
	let parentVar = 0;
	for (let t = 0; t < trials; t += 1) {
		const d = avgByTrial[t]! - avgMean;
		parentVar += d * d;
	}
	parentVar /= trials - 1;
	return { avgRho, avgCov, parentVar, childVar };
}

/**
 * Resolve Stage 5a/5b handoff: measure ACTUAL child-ray correlation on a real
 * rough GGX dielectric sphere rather than declaring equicorrelated literals.
 * Compares shared-randomness children (which trigger the correlation guard to
 * force `K=1`) against decorrelated microfacet children (where `K>1` lowers
 * matched-cost MSE).
 */
export function evaluateRoughInterfaceSplittingGuard(input: {
	readonly sphere: RoughSphereSpec;
	readonly targetCenter: readonly [number, number];
	readonly targetRadiusM: number;
	readonly trials?: number;
	readonly childCount?: number;
	readonly seed?: string;
}): RoughInterfaceSplittingReport {
	const trials = input.trials ?? 128;
	const childCount = input.childCount ?? 8;
	const rayDir = normalize3([
		-input.sphere.sunDir[0],
		-input.sphere.sunDir[1],
		-input.sphere.sunDir[2],
	]);
	const [uAxis, vAxis] = orthoBasis(rayDir);
	const R = input.sphere.radius;
	const sharedMatrix: number[][] = [];
	const decorrelatedMatrix: number[][] = [];

	const indicator = (hit: RoughSphereRayHit | null): number => {
		if (!hit) return 0;
		const dist = Math.hypot(
			hit.floorPoint[0] - input.targetCenter[0],
			hit.floorPoint[2] - input.targetCenter[1],
		);
		return dist <= input.targetRadiusM ? hit.transmittance : 0;
	};

	const rng = createMulberry32(hashSeed(input.seed ?? 'rough-split-guard'));
	for (let t = 0; t < trials; t += 1) {
		// Stratified aperture launch point per root.
		const a = rng();
		const b = rng();
		const rr = R * Math.sqrt(a);
		const th = 2 * Math.PI * b;
		const du = rr * Math.cos(th);
		const dv = rr * Math.sin(th);

		// Shared-randomness children reuse microfacet jitter strongly correlated across children.
		const baseE1 = rng();
		const baseE2 = rng();
		const baseX1 = rng();
		const baseX2 = rng();
		const sharedRow: number[] = [];
		const decRow: number[] = [];
		for (let c = 0; c < childCount; c += 1) {
			const eps = 0.015;
			const sE1 = (baseE1 + (rng() - 0.5) * eps + 1) % 1;
			const sE2 = (baseE2 + (rng() - 0.5) * eps + 1) % 1;
			const sX1 = (baseX1 + (rng() - 0.5) * eps + 1) % 1;
			const sX2 = (baseX2 + (rng() - 0.5) * eps + 1) % 1;
			sharedRow.push(
				indicator(
					traceRoughSphereCausticRay(
						du,
						dv,
						uAxis,
						vAxis,
						rayDir,
						input.sphere,
						sE1,
						sE2,
						sX1,
						sX2,
					),
				),
			);
			decRow.push(
				indicator(
					traceRoughSphereCausticRay(
						du,
						dv,
						uAxis,
						vAxis,
						rayDir,
						input.sphere,
						rng(),
						rng(),
						rng(),
						rng(),
					),
				),
			);
		}
		sharedMatrix.push(sharedRow);
		decorrelatedMatrix.push(decRow);
	}

	const sharedStats = sampleMeanPairCorrelation(sharedMatrix);
	const decStats = sampleMeanPairCorrelation(decorrelatedMatrix);

	// Unbiased ANOVA decomposition from the conditionally independent decorrelated trials:
	//   V1_dec = prefixVar + condVar_dec
	//   VK_dec = prefixVar + condVar_dec / K
	//   => condVar_dec = (K / (K - 1)) * (V1_dec - VK_dec)
	//   => prefixVar   = max(0, V1_dec - condVar_dec)
	const parentCost = 1.0;
	const childCost = 0.25;
	const v1Dec = decStats.childVar;
	const vKDec = decStats.parentVar;
	const v1Shared = sharedStats.childVar;
	const vKShared = sharedStats.parentVar;
	const rawCondVarDec = childCount > 1 ? (childCount / (childCount - 1)) * (v1Dec - vKDec) : v1Dec;
	const measuredCondVarDec = Math.max(0, rawCondVarDec);
	const measuredPrefixVar = Math.max(0, v1Dec - measuredCondVarDec);
	const measuredCondVarShared = Math.max(0, v1Shared - measuredPrefixVar);

	// Conditional inter-child correlation after subtracting shared launch-point prefix variance.
	const clampRho = (v: number) => Math.max(0, Math.min(0.999, v));
	const conditionalSharedCorrelation =
		measuredCondVarShared > 1e-12
			? clampRho((sharedStats.avgCov - measuredPrefixVar) / measuredCondVarShared)
			: 0;
	const conditionalDecorrelatedCorrelation =
		measuredCondVarDec > 1e-12
			? clampRho((decStats.avgCov - measuredPrefixVar) / measuredCondVarDec)
			: 0;

	const decisionShared = selectSplitFanout({
		prefixVariance: measuredPrefixVar,
		conditionalVariance: Math.max(1e-12, measuredCondVarShared),
		baseCost: parentCost,
		childCost,
		correlation: conditionalSharedCorrelation,
		maxFanout: childCount,
	});
	const decisionDecorrelated = selectSplitFanout({
		prefixVariance: measuredPrefixVar,
		conditionalVariance: Math.max(1e-12, measuredCondVarDec),
		baseCost: parentCost,
		childCost,
		correlation: conditionalDecorrelatedCorrelation,
		maxFanout: childCount,
	});

	// Empirical matched-cost MSE ratio directly from measured V1 and VK (no double-counting prefixVar).
	const empiricalMeanVarFor = (matrix: readonly (readonly number[])[], fanout: number): number => {
		const trialsCount = matrix.length;
		if (trialsCount < 2) return 0;
		const means = new Array<number>(trialsCount);
		let sumMeans = 0;
		for (let t = 0; t < trialsCount; t += 1) {
			let s = 0;
			for (let c = 0; c < fanout; c += 1) s += matrix[t]![c]!;
			const m = s / fanout;
			means[t] = m;
			sumMeans += m;
		}
		const grand = sumMeans / trialsCount;
		let sq = 0;
		for (let t = 0; t < trialsCount; t += 1) {
			const d = means[t]! - grand;
			sq += d * d;
		}
		return sq / (trialsCount - 1);
	};
	const cost1 = parentCost + childCost;
	const matchedCostRatio = (fanout: number, vK: number, v1: number): number =>
		v1 > 0 ? ((parentCost + fanout * childCost) * vK) / (cost1 * v1) : 1;

	const naiveSharedMseRatioVsUnsplit = matchedCostRatio(childCount, vKShared, v1Shared);
	const selectedSharedMseRatioVsUnsplit =
		decisionShared.selectedFanout === 1
			? 1
			: matchedCostRatio(
					decisionShared.selectedFanout,
					empiricalMeanVarFor(sharedMatrix, decisionShared.selectedFanout),
					v1Shared,
				);
	const decorrelatedMseRatioVsUnsplit = matchedCostRatio(childCount, vKDec, v1Dec);
	const selectedDecorrelatedMseRatioVsUnsplit =
		decisionDecorrelated.selectedFanout === 1
			? 1
			: matchedCostRatio(
					decisionDecorrelated.selectedFanout,
					empiricalMeanVarFor(decorrelatedMatrix, decisionDecorrelated.selectedFanout),
					v1Dec,
				);

	return {
		roughness: input.sphere.roughness,
		childCount,
		trialCount: trials,
		measuredSharedCorrelation: sharedStats.avgRho,
		measuredDecorrelatedCorrelation: decStats.avgRho,
		conditionalSharedCorrelation,
		conditionalDecorrelatedCorrelation,
		measuredPrefixVariance: measuredPrefixVar,
		measuredConditionalVarianceShared: measuredCondVarShared,
		measuredConditionalVarianceDecorrelated: measuredCondVarDec,
		parentVarianceShared: vKShared,
		averageChildVarianceShared: v1Shared,
		parentVarianceDecorrelated: vKDec,
		averageChildVarianceDecorrelated: v1Dec,
		decisionShared,
		decisionDecorrelated,
		naiveSharedMseRatioVsUnsplit,
		selectedSharedMseRatioVsUnsplit,
		decorrelatedMseRatioVsUnsplit,
		selectedDecorrelatedMseRatioVsUnsplit,
		guardPreventedInflation:
			decisionShared.selectedFanout < decisionDecorrelated.selectedFanout ||
			decisionShared.selectedFanout === 1,
		decorrelatedSplitImproved:
			decisionDecorrelated.selectedFanout > 1 && selectedDecorrelatedMseRatioVsUnsplit < 1,
	};
}

/**
 * Re-measure full 3-channel replicate covariance on real replicate totals and
 * verify exact `G Σ Gᵀ` gain-transform parity via the accepted Stage 4c helper.
 */
export function summarizeReplicateCovariance(
	replicates: readonly (readonly [number, number, number])[],
	gain: readonly [number, number, number] = [1.8, 0.75, 1.35],
): ReplicateCovarianceSummary {
	const r = replicates.length;
	if (r < 2) throw new Error('Replicate covariance requires at least 2 independent replicates.');
	const mean: [number, number, number] = [0, 0, 0];
	for (const row of replicates) {
		mean[0] += row[0];
		mean[1] += row[1];
		mean[2] += row[2];
	}
	mean[0] /= r;
	mean[1] /= r;
	mean[2] /= r;

	const cov = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	for (const row of replicates) {
		const d0 = row[0] - mean[0];
		const d1 = row[1] - mean[1];
		const d2 = row[2] - mean[2];
		const d = [d0, d1, d2];
		for (let i = 0; i < 3; i += 1) {
			for (let j = 0; j < 3; j += 1) {
				cov[i]![j] = cov[i]![j]! + d[i]! * d[j]!;
			}
		}
	}
	for (let i = 0; i < 3; i += 1) {
		for (let j = 0; j < 3; j += 1) cov[i]![j] = cov[i]![j]! / (r - 1);
	}
	const corr = (i: number, j: number): number => {
		const denom = Math.sqrt(Math.max(0, cov[i]![i]! * cov[j]![j]!));
		return denom > 0 ? cov[i]![j]! / denom : 0;
	};
	const upper = [cov[0]![0]!, cov[0]![1]!, cov[0]![2]!, cov[1]![1]!, cov[1]![2]!, cov[2]![2]!];
	// Contrast vector c = [1, -1, 0]: measures covariance cancellation across channels.
	const w: readonly [number, number, number] = [1, -1, 0];
	let fullVar = 0;
	let diagVar = 0;
	for (let i = 0; i < 3; i += 1) {
		diagVar += w[i]! * w[i]! * cov[i]![i]!;
		for (let j = 0; j < 3; j += 1) {
			fullVar += w[i]! * cov[i]![j]! * w[j]!;
		}
	}
	const gainMatrix: readonly (readonly number[])[] = [
		[gain[0], 0, 0],
		[0, gain[1], 0],
		[0, 0, gain[2]],
	];
	const report = transformCovarianceWithParity(upper, 3, gainMatrix);
	const gainTransformParityError = report.ok ? report.maxParityError : Number.POSITIVE_INFINITY;

	return {
		replicates: r,
		channels: 3,
		mean: [mean[0], mean[1], mean[2]],
		covarianceUpper: upper,
		channelCorrelationRG: corr(0, 1),
		channelCorrelationRB: corr(0, 2),
		channelCorrelationGB: corr(1, 2),
		linearContrastFullVariance: fullVar,
		linearContrastDiagonalVariance: diagVar,
		fullOverDiagonalRatio: diagVar > 0 ? fullVar / diagVar : 1,
		gain: [gain[0], gain[1], gain[2]],
		gainTransformParityError,
		essDiagnostic: r,
		sampleCountClaimedIndependent: false,
	};
}

/**
 * Sample a 2D point on `[0, 1)²` from either IID PRNG or Owen-scrambled Sobol
 * RQMC inside an optional `grid×grid` stratification cell.
 */
export function drawStratified2d(input: {
	readonly sampling: CombinedSamplingArm;
	readonly replicateIndex: number;
	readonly rootIndex: number;
	readonly grid: number;
	readonly rng: () => number;
	readonly rqmcSampler: ReturnType<typeof createSobolOwenSampler> | null;
	readonly dimOffset?: number;
}): readonly [number, number] {
	const d0 = input.dimOffset ?? 0;
	if (input.sampling === 'iid' || input.sampling === 'mixture-only') {
		return [input.rng(), input.rng()];
	}
	const sampler = input.rqmcSampler!;
	if (input.sampling === 'adaptive-5a' || input.sampling === 'learned-guide-defensive') {
		const g = Math.max(1, input.grid);
		const cells = g * g;
		const stratum = input.rootIndex % cells;
		const localIndex = Math.floor(input.rootIndex / cells);
		const sx = stratum % g;
		const sy = Math.floor(stratum / g);
		return [
			(sx + sampler.sample(localIndex, d0)) / g,
			(sy + sampler.sample(localIndex, d0 + 1)) / g,
		];
	}
	return [sampler.sample(input.rootIndex, d0), sampler.sample(input.rootIndex, d0 + 1)];
}
