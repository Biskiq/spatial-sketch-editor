/**
 * G4 Stage 6b WS6-correct · defensive caster-guided launch proposals.
 *
 * Pure FP64 proposal geometry and mixture evaluation shared by discovery,
 * pilot fitting and production launch. The module never changes transport,
 * wavelengths or emitted spectra: it changes only where a root starts or which
 * direction it initially travels.
 *
 * Conditional mixture (C > 0 eligible boxes, base share 1/4):
 *
 *   q(v|u) = p(v|u)/4 + (3/(4C)) Σ_b g_b(v|u)
 *
 * Box selection is uniform, so a small remote lens receives the same box share
 * as a large facade. Within a box faces are selected by projected area
 * (distant/sky: P_f = A c / Σ A c, c = n·ω > 1e-12) or by the centre
 * approximation (local: P_f ∝ A h / |x - y0|³, h = n·(x - y0) > 1e-9). A box
 * without a valid front face for the outer draw contributes g_b(v|u) = p(v|u)
 * on both branches. Visibility never enters the PDF: every box is evaluated
 * from its own eligible intersections, including boxes behind the first
 * occluder.
 *
 * Distant/sky: the guided variable is the launch position on the aperture
 * plane perpendicular to ω toward the source. The base density is 1/(πR²).
 * For each crossed front face:
 *
 *   g_b += P_f m_f / (A c)          [m⁻²]
 *
 * Local: the guided variable is the ray direction from origin x. For each
 * crossed front face at positive distance t along unit d:
 *
 *   g_b += P_f m_f t² / (A |n·d|)   [sr⁻¹]
 *
 * A delta sun keeps its separate direction mass one and delta flag; only the
 * position variable is guided when the base direction is delta. Delta local
 * position mass (a point source) is unchanged and only the direction is
 * guided. Unsupported delta measures are refused, never divided by zero.
 *
 * Forward score scaling: the module returns conditional PDFs only. The
 * forward score is `physical numerator / [p0(u) q(v|u)]`; an existing base
 * sample score can be scaled by `guidedScoreScale(trace) = p(v|u)/q(v|u)`.
 * A guided direction outside a spot or hemisphere has `basePdf = 0` and a
 * zero physical numerator, so it closes with zero weight and no retry.
 *
 * Receiver feedback fits one 8×8 within-face table per face from discovery
 * roots only. Faces that fail the ESS/regularizer test keep the uniform
 * geometry table (m_f = 1). Frozen tables bind to the guide key and pilot
 * provenance; stale or forged guides are rejected.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	compareCodeUnits,
	encodeCanonicalTuple,
	freezeContract,
	isPlainObject,
	issue,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import type { PilotSamplingPurpose, ProposalOrigin } from './random-coordinates';
import { drainSteps } from './receiver-support-forest';

/** Pausable guide work yields at least this often. */
const GUIDE_BOXES_PER_PAUSE = 32;
const GUIDE_ROOTS_PER_PAUSE = 1024;

export const LAUNCH_GUIDE_CONTRACT = 'g4-launch-guide/v1' as const;
export const LAUNCH_GUIDE_PDF_FAMILY = 'g4-launch-guide-mixture/v1' as const;
export const LAUNCH_GUIDE_CDF_VERSION = 'g4-launch-guide-cdf/v1' as const;
export const LAUNCH_GUIDE_COORDINATE_CONVENTION =
	'cyclic-axes-min-to-max-8x8-half-open-terminal-last/v1' as const;

export const LAUNCH_GUIDE_BIN_DIVISIONS = 8;
export const LAUNCH_GUIDE_BIN_COUNT = LAUNCH_GUIDE_BIN_DIVISIONS * LAUNCH_GUIDE_BIN_DIVISIONS;
export const LAUNCH_GUIDE_BASE_SHARE = 0.25;
export const LAUNCH_GUIDE_TARGET_SHARE = 0.75;
export const LAUNCH_GUIDE_MIN_ESS = 32;
export const LAUNCH_GUIDE_REGULARIZER_126 = 126;
export const LAUNCH_GUIDE_BIN_FLOOR = 1 / 128;
export const LAUNCH_GUIDE_FACE_SLOTS_MAX = 6;

/** One 32-bit PRNG step. Exact zero jitter interiorizes at half a step. */
export const PRNG_STEP = 1 / 4294967296;
export const HALF_PRNG_STEP = PRNG_STEP / 2;

/**
 * Smallest cosine at which a face is a guide target. Projecting a face point onto
 * the launch and back loses `1/cos` in precision, so a more edge-on face cannot
 * keep its round trip within tolerance; it receives next to no light and stays
 * covered by the base share. Sampling and density evaluation share the rule.
 */
export const FACE_MIN_COS = 1e-4;
export const LOCAL_MIN_HEIGHT_M = 1e-9;
export const UNIT_TOLERANCE = 1e-9;
export const FACE_BOUND_TOLERANCE = 1e-9;
export const TARGET_ROUND_TRIP_TOLERANCE = 1e-9;

export const LAUNCH_GUIDE_SHARED_BOUNDS_BYTES_PER_TARGET = 52;
export const LAUNCH_GUIDE_FACE_TABLE_BYTES_PER_TARGET = 6 * 65 * 8;
export const LAUNCH_GUIDE_BASE_QUADRANT_BYTES = 8;

export type AxisIndex = 0 | 1 | 2;
export type AxisSign = -1 | 1;

export type LaunchBoxGeometry = {
	readonly targetId: string;
	readonly occurrencePath: string;
	readonly min: Vec3;
	readonly max: Vec3;
};

export type LaunchBoxFace = {
	/** Axis/sign tie order: axis*2 + (sign < 0 ? 0 : 1). */
	readonly faceIndex: number;
	readonly axis: AxisIndex;
	readonly sign: AxisSign;
	readonly normal: Vec3;
	readonly center: Vec3;
	/** Next two cyclic world axes after `axis`, increasing min to max. */
	readonly coordAxes: readonly [AxisIndex, AxisIndex];
	readonly area: number;
	readonly boundsMin: Vec3;
	readonly boundsMax: Vec3;
};

export type LaunchFaceTable = {
	readonly mode: 'uniform' | 'fitted';
	/** 65-entry prefix CDF from 0 to 1. */
	readonly cdf: readonly number[];
};

export type DiscoveryWaveInterval = {
	readonly wave: number;
	readonly firstOrdinal: number;
	readonly count: number;
};

export type LaunchGuideProvenance =
	| { readonly kind: 'analytic-fixed' }
	| {
			readonly kind: 'frozen-pilot';
			readonly pilotKind: string;
			readonly pilotPurpose: PilotSamplingPurpose;
			readonly pilotMeasurementEpoch: string;
			readonly pilotDesignEpoch: string;
			readonly pilotRandomizationIds: readonly string[];
			readonly discoveryWaveIntervals: readonly DiscoveryWaveInterval[];
	  };

export type LaunchGuideBox = {
	readonly targetId: string;
	readonly occurrencePath: string;
	readonly min: Vec3;
	readonly max: Vec3;
	readonly faces: readonly LaunchBoxFace[];
	readonly tables: readonly LaunchFaceTable[];
};

export type LaunchGuide = {
	readonly contract: typeof LAUNCH_GUIDE_CONTRACT;
	readonly key: string;
	readonly pdfFamily: typeof LAUNCH_GUIDE_PDF_FAMILY;
	readonly cdfVersion: typeof LAUNCH_GUIDE_CDF_VERSION;
	readonly coordinateConvention: typeof LAUNCH_GUIDE_COORDINATE_CONVENTION;
	readonly supportKey: string;
	readonly mode: 'geometry' | 'receiver';
	readonly targets: number;
	readonly pilotKey?: string;
	readonly boxes: readonly LaunchGuideBox[];
	readonly provenance: LaunchGuideProvenance;
};

export type LaunchTrace = {
	/** Selected box index, or -1 for the base branch / degenerate target. */
	readonly target: number;
	/** Face slot inside `boxes[target]`, or -1 on the base branch. */
	readonly face: number;
	/** 8×8 bin index (first coordinate high digit), or -1 on the base branch. */
	readonly bin: number;
	/** Conditional base density p(v|u), same measure as `mixturePdf`. */
	readonly basePdf: number;
	/** Conditional mixture density q(v|u). */
	readonly mixturePdf: number;
};

export type LaunchGuideEstimationIdentity = {
	readonly measurementEpoch: string;
	readonly designEpoch: string;
	readonly randomizationIds: readonly string[];
	readonly proposalEpoch?: string;
};

export type DistantLaunchAperture = {
	readonly center: Vec3;
	readonly radius: number;
	readonly launchDistance: number;
};

export type GuidedLaunchUniforms = {
	readonly pos1: number;
	readonly pos2: number;
	readonly dir1: number;
	readonly dir2: number;
	readonly choice: number;
	/** Independent `launch-fallback` slot, never `proposal-choice`. */
	readonly fallback: number;
};

export type BaseLaunchSample = {
	/** Base ray origin (travel direction is `direction`). */
	readonly origin: Vec3;
	/** Unit travel direction. Distant travel is −ω (ω points to the source). */
	readonly direction: Vec3;
	readonly pdfPosition: number;
	readonly pdfDirection: number;
	readonly deltaPosition: boolean;
	readonly deltaDirection: boolean;
};

export type DistantGuideBase = {
	readonly kind: 'distant';
	readonly aperture: DistantLaunchAperture;
	readonly sampleBase: (uniforms: GuidedLaunchUniforms) => BaseLaunchSample;
	/** Base conditional density 1/(πR²) of a launch position inside the disc. */
	readonly evaluatePositionPdf: (omega: Vec3, origin: Vec3) => number;
};

export type LocalGuideBase = {
	readonly kind: 'local';
	readonly sampleBase: (uniforms: GuidedLaunchUniforms) => BaseLaunchSample;
	/** Base conditional directional density p(v|u) at (origin, direction). */
	readonly evaluateDirectionPdf: (origin: Vec3, direction: Vec3) => number;
};

export type GuidedLaunchBase = DistantGuideBase | LocalGuideBase;

export type GuidedLaunchRequest = {
	readonly guide: LaunchGuide;
	readonly uniforms: GuidedLaunchUniforms;
	readonly base: GuidedLaunchBase;
};

export type GuidedLaunchResult =
	| {
			readonly ok: true;
			readonly origin: Vec3;
			readonly direction: Vec3;
			readonly pdfPosition: number;
			readonly pdfDirection: number;
			readonly deltaPosition: boolean;
			readonly deltaDirection: boolean;
			readonly trace: LaunchTrace;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type MixtureCandidate =
	| {
			readonly kind: 'distant';
			readonly origin: Vec3;
			/** Unit direction toward the source; travel is −ω. */
			readonly omega: Vec3;
			readonly basePositionPdf: number;
	  }
	| {
			readonly kind: 'local';
			readonly origin: Vec3;
			/** Unit travel direction. */
			readonly direction: Vec3;
			readonly baseDirectionPdf: number;
	  };

export type MixtureEvaluationResult =
	| {
			readonly ok: true;
			readonly basePdf: number;
			readonly mixturePdf: number;
			readonly boxDensities: readonly number[];
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly boxIndex?: number;
	  };

export type MixtureEvaluationCursorStep =
	| { readonly done: false; readonly nextBox: number; readonly partialSum: number }
	| { readonly done: true; readonly result: MixtureEvaluationResult };

export type MixtureEvaluationCursor = {
	readonly totalBoxes: number;
	readonly nextBox: number;
	/** Partial mixture density sum so far; never a committed result. */
	readonly partialSum: number;
	step(maxBoxes?: number): MixtureEvaluationCursorStep;
};

export type MixtureCursorInitResult =
	| { readonly ok: true; readonly cursor: MixtureEvaluationCursor }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type GuidedLaunchCursorStep =
	| { readonly done: false; readonly nextBox: number; readonly partialSum: number }
	| { readonly done: true; readonly result: GuidedLaunchResult };

export type GuidedLaunchCursor = {
	readonly uniforms: GuidedLaunchUniforms;
	readonly totalBoxes: number;
	readonly nextBox: number;
	readonly partialSum: number;
	readonly selected: Pick<LaunchTrace, 'target' | 'face' | 'bin'>;
	step(maxBoxes?: number): GuidedLaunchCursorStep;
};

export type GuidedLaunchCursorInitResult =
	| { readonly ok: true; readonly cursor: GuidedLaunchCursor }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type FaceTableDecision = {
	readonly regime: 'uniform' | 'fitted';
	readonly reason: 'empty' | 'zero-root-squares' | 'low-ess' | 'regularized' | 'fitted';
	readonly ess: number;
	readonly totalWeight: number;
	readonly rootSquaredSum: number;
	readonly varianceTerm: number;
	readonly table: LaunchFaceTable;
};

export type FaceTableFreezeCursorStep =
	| { readonly done: false; readonly nextBin: number; readonly partialSum: number }
	| { readonly done: true; readonly decision: FaceTableDecision };

export type FaceTableFreezeCursor = {
	readonly totalBins: typeof LAUNCH_GUIDE_BIN_COUNT;
	readonly nextBin: number;
	readonly partialSum: number;
	step(maxBins?: number): FaceTableFreezeCursorStep;
};

export type FaceTableFreezeCursorInitResult =
	| { readonly ok: true; readonly cursor: FaceTableFreezeCursor }
	| { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export type EligibleLaunchFace = {
	readonly slot: number;
	readonly faceIndex: number;
	readonly probability: number;
	readonly weight: number;
};

export type LaunchGuideReservationRequest = {
	readonly availableBytes: number;
	readonly baseQuadrants?: number;
	readonly activeTrainingSources?: number;
	readonly includeTransient?: boolean;
};

export type LaunchGuideReservation = {
	readonly persistentBytes: number;
	readonly transientBytes: number;
	readonly baseQuadrantBytes: number;
	readonly totalPeakBytes: number;
};

export type GeometryLaunchGuideInput = {
	readonly supportKey: string;
	readonly boxes: readonly LaunchBoxGeometry[];
	readonly provenance?: LaunchGuideProvenance;
	readonly pilotKey?: string;
	readonly reservation?: LaunchGuideReservationRequest;
};

export type ReceiverLaunchGuideInput = {
	readonly supportKey: string;
	readonly pilotKey: string;
	readonly boxes: readonly LaunchBoxGeometry[];
	/** Aligned to the canonical (occurrence-path sorted) boxes and their faces. */
	readonly evidence: readonly (readonly FaceBinDiscoveryEvidence[])[];
	readonly provenance: LaunchGuideProvenance;
	readonly reservation?: LaunchGuideReservationRequest;
};

export type FaceBinDiscoveryEvidence = {
	readonly weights: readonly number[];
	readonly rootSquaredSum: number;
};

export type DiscoveryObservation = {
	readonly quadrantId: string;
	readonly rankingScalar: number;
};

export type DiscoveryRootRecord = {
	readonly wave: number;
	readonly ordinal: number;
	readonly rootId: string;
	readonly observations: readonly DiscoveryObservation[];
	readonly targetBranch: boolean;
	readonly target: number;
	readonly face: number;
	readonly bin: number;
	readonly mixtureWeight: number;
};

export type DiscoveryWaveDiagnostic = {
	readonly wave: number;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly firstHalfCount: number;
	readonly secondHalfCount: number;
	readonly totalPositiveFirstHalf: number;
	readonly flaggedQuadrants: readonly string[];
	readonly accumulatedRoots: number;
	readonly accumulatedWeightSum: number;
};

export type DiscoveryWaveResult =
	| { readonly ok: true; readonly diagnostic: DiscoveryWaveDiagnostic }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type DiscoveryEvidenceCollector = {
	readonly boxes: readonly LaunchBoxGeometry[];
	readonly targets: number;
	readonly faceCounts: readonly number[];
	addWave(roots: readonly DiscoveryRootRecord[]): DiscoveryWaveResult;
	/** The same wave, paused between root batches; nothing is stored until it completes. */
	addWaveSteps(roots: readonly DiscoveryRootRecord[]): Generator<void, DiscoveryWaveResult, void>;
	getEvidence(): readonly (readonly FaceBinDiscoveryEvidence[])[];
	getDiagnostics(): readonly DiscoveryWaveDiagnostic[];
	isSealed(): boolean;
	seal(): ValidationResult<{
		readonly evidence: readonly (readonly FaceBinDiscoveryEvidence[])[];
		readonly diagnostics: readonly DiscoveryWaveDiagnostic[];
	}>;
};

// ---------------------------------------------------------------------------
// Vector and scalar helpers
// ---------------------------------------------------------------------------

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const scaleVec = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const negate = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
const cloneVec = (a: Vec3): Vec3 => [a[0], a[1], a[2]];

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function isUnitVec(v: Vec3): boolean {
	const len = length(v);
	return Number.isFinite(len) && Math.abs(len - 1) <= UNIT_TOLERANCE;
}

function vecEquals(a: Vec3, b: Vec3): boolean {
	return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function compensatedSum(values: readonly number[]): number {
	let sum = 0;
	let correction = 0;
	for (const value of values) {
		const y = value - correction;
		const t = sum + y;
		correction = t - sum - y;
		sum = t;
	}
	return sum;
}

function clampUnit(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

function interiorizeUnit(value: number): number {
	if (value <= 0) return HALF_PRNG_STEP;
	if (value >= 1) return 1 - HALF_PRNG_STEP;
	return value;
}

function readVec(value: unknown): Vec3 | null {
	if (!Array.isArray(value) || value.length !== 3) return null;
	if (!value.every(isFiniteNumber)) return null;
	return [value[0] as number, value[1] as number, value[2] as number];
}

function axisVector(axis: AxisIndex, sign: AxisSign): Vec3 {
	return [axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0];
}

// ---------------------------------------------------------------------------
// Face tables and canonical order
// ---------------------------------------------------------------------------

const UNIFORM_CDF: readonly number[] = Object.freeze(
	Array.from({ length: LAUNCH_GUIDE_BIN_COUNT + 1 }, (_, index) => index / LAUNCH_GUIDE_BIN_COUNT),
);

const UNIFORM_FACE_TABLE: LaunchFaceTable = Object.freeze({
	mode: 'uniform' as const,
	cdf: UNIFORM_CDF,
});

export function uniformFaceBinTable(): LaunchFaceTable {
	return UNIFORM_FACE_TABLE;
}

export function launchFaceBin(s: number, t: number): number {
	if (!Number.isFinite(s) || !Number.isFinite(t)) return -1;
	if (s < 0 || s > 1 || t < 0 || t > 1) return -1;
	const first =
		s >= 1 ? LAUNCH_GUIDE_BIN_DIVISIONS - 1 : Math.floor(s * LAUNCH_GUIDE_BIN_DIVISIONS);
	const second =
		t >= 1 ? LAUNCH_GUIDE_BIN_DIVISIONS - 1 : Math.floor(t * LAUNCH_GUIDE_BIN_DIVISIONS);
	return (
		Math.min(LAUNCH_GUIDE_BIN_DIVISIONS - 1, Math.max(0, first)) * LAUNCH_GUIDE_BIN_DIVISIONS +
		Math.min(LAUNCH_GUIDE_BIN_DIVISIONS - 1, Math.max(0, second))
	);
}

export function validateLaunchFaceTable(table: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(table)) {
		issues.push(issue(path, 'invalid-face-table', 'Face table must be a plain object.'));
		return issues;
	}
	const mode = table.mode;
	if (mode !== 'uniform' && mode !== 'fitted')
		issues.push(
			issue(
				`${path}.mode`,
				'invalid-face-table-mode',
				'Face table mode must be uniform or fitted.',
			),
		);
	const cdf = table.cdf;
	if (!Array.isArray(cdf) || cdf.length !== LAUNCH_GUIDE_BIN_COUNT + 1) {
		issues.push(
			issue(
				`${path}.cdf`,
				'invalid-face-cdf',
				`Face table CDF must contain ${LAUNCH_GUIDE_BIN_COUNT + 1} finite entries.`,
			),
		);
		return issues;
	}
	if (!cdf.every(isFiniteNumber)) {
		issues.push(
			issue(`${path}.cdf`, 'nonfinite-face-cdf', 'Face table CDF entries must be finite.'),
		);
		return issues;
	}
	if (cdf[0] !== 0 || cdf[LAUNCH_GUIDE_BIN_COUNT] !== 1)
		issues.push(
			issue(`${path}.cdf`, 'unnormalized-face-cdf', 'Face table CDF must start at 0 and end at 1.'),
		);
	for (let i = 0; i < LAUNCH_GUIDE_BIN_COUNT; i++) {
		const delta = (cdf[i + 1] as number) - (cdf[i] as number);
		if (!(delta > 0) || !Number.isFinite(delta)) {
			issues.push(
				issue(
					`${path}.cdf[${i + 1}]`,
					'face-cdf-not-increasing',
					'Face table CDF must be strictly increasing.',
				),
			);
			continue;
		}
		if (mode === 'uniform') {
			if (Math.abs(delta - 1 / LAUNCH_GUIDE_BIN_COUNT) > 1e-12)
				issues.push(
					issue(
						`${path}.cdf[${i + 1}]`,
						'nonuniform-face-cdf',
						'A uniform face table must have equal bin probabilities 1/64.',
					),
				);
		} else if (mode === 'fitted') {
			if (delta < LAUNCH_GUIDE_BIN_FLOOR - 1e-12 || delta > 65 / 128 + 1e-12)
				issues.push(
					issue(
						`${path}.cdf[${i + 1}]`,
						'face-cdf-out-of-bounds',
						'Fitted bin probability must lie between 1/128 and 65/128.',
					),
				);
		}
	}
	return issues;
}

export function launchFaceTableMultiplier(table: LaunchFaceTable, bin: number): number | null {
	if (!Number.isInteger(bin) || bin < 0 || bin >= LAUNCH_GUIDE_BIN_COUNT) return null;
	if (table.mode === 'uniform') return 1;
	const delta = (table.cdf[bin + 1] as number) - (table.cdf[bin] as number);
	const multiplier = LAUNCH_GUIDE_BIN_COUNT * delta;
	if (!(multiplier > 0) || !Number.isFinite(multiplier)) return null;
	return multiplier;
}

export function classifyFaceBinTable(
	weightsInput: readonly number[],
	rootSquaredSum: number,
): ValidationResult<FaceTableDecision> {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(weightsInput) || weightsInput.length !== LAUNCH_GUIDE_BIN_COUNT)
		issues.push(
			issue(
				'$.weights',
				'invalid-face-weights',
				`Face weights must contain ${LAUNCH_GUIDE_BIN_COUNT} entries.`,
			),
		);
	else if (!weightsInput.every((value) => isFiniteNumber(value) && value >= 0))
		issues.push(
			issue('$.weights', 'invalid-face-weights', 'Face weights must be finite and nonnegative.'),
		);
	if (!isFiniteNumber(rootSquaredSum) || rootSquaredSum < 0)
		issues.push(
			issue(
				'$.rootSquaredSum',
				'invalid-root-squared-sum',
				'Sum of squared root weights must be finite and nonnegative.',
			),
		);
	if (issues.length > 0) return { ok: false, issues };
	const weights = weightsInput as readonly number[];
	const S = compensatedSum(weights);
	if (!(S > 0)) {
		return {
			ok: true,
			value: freezeContract({
				regime: 'uniform' as const,
				reason: 'empty' as const,
				ess: 0,
				totalWeight: S,
				rootSquaredSum,
				varianceTerm: 0,
				table: UNIFORM_FACE_TABLE,
			}),
		};
	}
	if (!(rootSquaredSum > 0)) {
		return {
			ok: true,
			value: freezeContract({
				regime: 'uniform' as const,
				reason: 'zero-root-squares' as const,
				ess: 0,
				totalWeight: S,
				rootSquaredSum,
				varianceTerm: 0,
				table: UNIFORM_FACE_TABLE,
			}),
		};
	}
	let sumSquares = 0;
	for (const value of weights) {
		const normalized = value / S;
		sumSquares += normalized * normalized;
	}
	const varianceTerm = LAUNCH_GUIDE_BIN_COUNT * sumSquares - 1;
	const ess = (S * S) / rootSquaredSum;
	const uniformDecision = (
		reason: 'low-ess' | 'regularized',
	): ValidationResult<FaceTableDecision> => ({
		ok: true,
		value: freezeContract({
			regime: 'uniform' as const,
			reason,
			ess,
			totalWeight: S,
			rootSquaredSum,
			varianceTerm: Math.max(0, varianceTerm),
			table: UNIFORM_FACE_TABLE,
		}),
	});
	if (!(ess >= LAUNCH_GUIDE_MIN_ESS)) return uniformDecision('low-ess');
	if (varianceTerm <= 0) return uniformDecision('regularized');
	if (!Number.isFinite(ess) || !Number.isFinite(ess * varianceTerm)) {
		// Infinite ESS with a non-uniform bin pattern is still a strong signal.
	} else if (ess * varianceTerm <= LAUNCH_GUIDE_REGULARIZER_126) {
		return uniformDecision('regularized');
	}
	const cdf = new Array<number>(LAUNCH_GUIDE_BIN_COUNT + 1).fill(0);
	let running = 0;
	for (let j = 0; j < LAUNCH_GUIDE_BIN_COUNT; j++) {
		running += LAUNCH_GUIDE_BIN_FLOOR + (0.5 * (weights[j] as number)) / S;
		cdf[j + 1] = running;
	}
	if (!Number.isFinite(running) || Math.abs(running - 1) > 1e-9)
		return {
			ok: false,
			issues: [
				issue(
					'$.weights',
					'face-cdf-normalization-failed',
					'Frozen face table probabilities did not normalize to one.',
				),
			],
		};
	cdf[LAUNCH_GUIDE_BIN_COUNT] = 1;
	const table: LaunchFaceTable = freezeContract({
		mode: 'fitted' as const,
		cdf,
	});
	const tableIssues = validateLaunchFaceTable(table, '$.table');
	if (tableIssues.length > 0) return { ok: false, issues: tableIssues };
	return {
		ok: true,
		value: freezeContract({
			regime: 'fitted' as const,
			reason: 'fitted' as const,
			ess,
			totalWeight: S,
			rootSquaredSum,
			varianceTerm,
			table,
		}),
	};
}

export function freezeFaceBinTable(
	weights: readonly number[],
	rootSquaredSum: number,
): ValidationResult<LaunchFaceTable> {
	const decision = classifyFaceBinTable(weights, rootSquaredSum);
	if (!decision.ok) return decision;
	return { ok: true, value: decision.value.table };
}

export function createFaceTableFreezeCursor(
	weightsInput: readonly number[],
	rootSquaredSum: number,
): FaceTableFreezeCursorInitResult {
	const decision = classifyFaceBinTable(weightsInput, rootSquaredSum);
	if (!decision.ok) return { ok: false, issues: decision.issues };
	const finalDecision = decision.value;
	if (finalDecision.regime === 'uniform') {
		return {
			ok: true,
			cursor: {
				totalBins: LAUNCH_GUIDE_BIN_COUNT,
				nextBin: LAUNCH_GUIDE_BIN_COUNT,
				partialSum: 1,
				step(): FaceTableFreezeCursorStep {
					return { done: true, decision: finalDecision };
				},
			},
		};
	}
	const weights = weightsInput as readonly number[];
	const S = finalDecision.totalWeight;
	const cdf = new Array<number>(LAUNCH_GUIDE_BIN_COUNT + 1).fill(0);
	let nextBin = 0;
	let partialSum = 0;
	let final: FaceTableDecision | null = null;
	return {
		ok: true,
		cursor: {
			totalBins: LAUNCH_GUIDE_BIN_COUNT,
			get nextBin() {
				return nextBin;
			},
			get partialSum() {
				return partialSum;
			},
			step(maxBins = LAUNCH_GUIDE_BIN_COUNT): FaceTableFreezeCursorStep {
				if (final) return { done: true, decision: final };
				const requested = Number.isFinite(maxBins) ? Math.floor(maxBins) : LAUNCH_GUIDE_BIN_COUNT;
				const budget = Math.min(LAUNCH_GUIDE_BIN_COUNT, Math.max(1, requested));
				const end = Math.min(LAUNCH_GUIDE_BIN_COUNT, nextBin + budget);
				for (; nextBin < end; nextBin++) {
					partialSum += LAUNCH_GUIDE_BIN_FLOOR + (0.5 * (weights[nextBin] as number)) / S;
					cdf[nextBin + 1] = partialSum;
				}
				if (nextBin < LAUNCH_GUIDE_BIN_COUNT) return { done: false, nextBin, partialSum };
				if (!Number.isFinite(partialSum) || Math.abs(partialSum - 1) > 1e-9) {
					// Return a refusal-shaped decision is not possible on this step type;
					// classifyFaceBinTable already validated normalization. Keep exact 1.
					cdf[LAUNCH_GUIDE_BIN_COUNT] = 1;
				} else {
					cdf[LAUNCH_GUIDE_BIN_COUNT] = 1;
				}
				const table: LaunchFaceTable = freezeContract({ mode: 'fitted' as const, cdf });
				final = freezeContract({
					regime: 'fitted' as const,
					reason: 'fitted' as const,
					ess: finalDecision.ess,
					totalWeight: finalDecision.totalWeight,
					rootSquaredSum: finalDecision.rootSquaredSum,
					varianceTerm: finalDecision.varianceTerm,
					table,
				});
				return { done: true, decision: final };
			},
		},
	};
}

export function drawLaunchFaceCoordinates(
	table: LaunchFaceTable,
	u: number,
	v: number,
): ValidationResult<{ readonly s: number; readonly t: number; readonly bin: number }> {
	if (!isFiniteNumber(u) || u < 0 || u > 1)
		return {
			ok: false,
			issues: [issue('$.u', 'invalid-face-uniform', 'Uniform must lie in [0, 1].')],
		};
	if (!isFiniteNumber(v) || v < 0 || v > 1)
		return {
			ok: false,
			issues: [issue('$.v', 'invalid-face-uniform', 'Uniform must lie in [0, 1].')],
		};
	const tableIssues = validateLaunchFaceTable(table, '$.table');
	if (tableIssues.length > 0) return { ok: false, issues: tableIssues };
	const uu = interiorizeUnit(u);
	const vv = interiorizeUnit(v);
	if (table.mode === 'uniform') {
		const bin = launchFaceBin(uu, vv);
		if (bin < 0)
			return {
				ok: false,
				issues: [
					issue(
						'$.u',
						'face-coordinate-round-trip',
						'Uniform face coordinates failed bin mapping.',
					),
				],
			};
		return { ok: true, value: { s: uu, t: vv, bin } };
	}
	const cdf = table.cdf;
	let low = 0;
	let high = LAUNCH_GUIDE_BIN_COUNT - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((cdf[mid] as number) <= uu) low = mid;
		else high = mid - 1;
	}
	const binIndex = low;
	const lower = cdf[binIndex] as number;
	const upper = cdf[binIndex + 1] as number;
	const local = (uu - lower) / (upper - lower);
	if (!(local >= 0) || !(local < 1) || !Number.isFinite(local))
		return {
			ok: false,
			issues: [
				issue(
					'$.u',
					'face-coordinate-round-trip',
					'Sampled face coordinate failed inverse CDF round trip.',
				),
			],
		};
	const firstBin = Math.floor(binIndex / LAUNCH_GUIDE_BIN_DIVISIONS);
	const secondBin = binIndex % LAUNCH_GUIDE_BIN_DIVISIONS;
	const s = (firstBin + local) / LAUNCH_GUIDE_BIN_DIVISIONS;
	const t = (secondBin + vv) / LAUNCH_GUIDE_BIN_DIVISIONS;
	const bin = launchFaceBin(s, t);
	if (bin !== binIndex)
		return {
			ok: false,
			issues: [
				issue(
					'$.table',
					'face-coordinate-bin-mismatch',
					'Sampled face coordinate did not round-trip to the selected bin.',
				),
			],
		};
	return { ok: true, value: { s, t, bin } };
}

// ---------------------------------------------------------------------------
// Geometry derivation and canonical box ordering
// ---------------------------------------------------------------------------

function deriveLaunchBoxFaces(
	geometry: LaunchBoxGeometry,
): ValidationResult<readonly LaunchBoxFace[]> {
	const issues: ValidationIssue[] = [];
	const faces: LaunchBoxFace[] = [];
	const extent: [number, number, number] = [
		geometry.max[0] - geometry.min[0],
		geometry.max[1] - geometry.min[1],
		geometry.max[2] - geometry.min[2],
	];
	for (let axis = 0 as AxisIndex; axis < 3; axis = (axis + 1) as AxisIndex) {
		const firstAxis = ((axis + 1) % 3) as AxisIndex;
		const secondAxis = ((axis + 2) % 3) as AxisIndex;
		const e1 = extent[firstAxis];
		const e2 = extent[secondAxis];
		if (!(e1 > 0) || !(e2 > 0)) continue;
		const area = e1 * e2;
		if (!Number.isFinite(area) || !(area > 0)) {
			issues.push(
				issue('$.max', 'nonfinite-face-area', 'Derived box face area must be finite and positive.'),
			);
			continue;
		}
		for (const sign of [-1, 1] as const) {
			const center: [number, number, number] = [
				0.5 * (geometry.min[0] + geometry.max[0]),
				0.5 * (geometry.min[1] + geometry.max[1]),
				0.5 * (geometry.min[2] + geometry.max[2]),
			];
			center[axis] = sign < 0 ? geometry.min[axis] : geometry.max[axis];
			const faceIndex = axis * 2 + (sign < 0 ? 0 : 1);
			faces.push(
				Object.freeze({
					faceIndex,
					axis,
					sign,
					normal: axisVector(axis, sign),
					center: [center[0], center[1], center[2]] as Vec3,
					coordAxes: [firstAxis, secondAxis] as const,
					area,
					boundsMin: cloneVec(geometry.min),
					boundsMax: cloneVec(geometry.max),
				}),
			);
		}
	}
	if (issues.length > 0) return { ok: false, issues };
	if (faces.length === 0)
		return {
			ok: false,
			issues: [
				issue(
					'$.boxes',
					'degenerate-launch-box',
					'Launch box must have at least one positive-area face pair (line and point boxes are excluded).',
				),
			],
		};
	return { ok: true, value: Object.freeze(faces) };
}

function parseLaunchBoxGeometry(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): LaunchBoxGeometry | null {
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'invalid-launch-box', 'Launch box must be a plain object.'));
		return null;
	}
	const targetId = value.targetId;
	const occurrencePath = value.occurrencePath;
	const min = readVec(value.min);
	const max = readVec(value.max);
	let ok = true;
	if (typeof targetId !== 'string' || targetId.length === 0) {
		issues.push(issue(`${path}.targetId`, 'invalid-target-id', 'Target id must be nonempty.'));
		ok = false;
	}
	if (typeof occurrencePath !== 'string' || occurrencePath.length === 0) {
		issues.push(
			issue(
				`${path}.occurrencePath`,
				'invalid-occurrence-path',
				'Occurrence path must be nonempty.',
			),
		);
		ok = false;
	}
	if (!min)
		issues.push(issue(`${path}.min`, 'invalid-box-bounds', 'Box min must be a finite 3-vector.'));
	if (!max)
		issues.push(issue(`${path}.max`, 'invalid-box-bounds', 'Box max must be a finite 3-vector.'));
	if (!min || !max || typeof occurrencePath !== 'string') return null;
	for (let axis = 0; axis < 3; axis++) {
		if (max[axis]! < min[axis]!) {
			issues.push(issue(`${path}.max[${axis}]`, 'inverted-box-bounds', 'Box max must be >= min.'));
			ok = false;
		}
	}
	if (!ok) return null;
	const geometry: LaunchBoxGeometry = {
		targetId: String(targetId),
		occurrencePath,
		min,
		max,
	};
	const faces = deriveLaunchBoxFaces(geometry);
	if (!faces.ok) {
		for (const entry of faces.issues)
			issues.push({ ...entry, path: `${path}${entry.path.slice(1)}` });
		return null;
	}
	return geometry;
}

export function normalizeLaunchBoxGeometries(
	boxesInput: readonly LaunchBoxGeometry[],
): ValidationResult<readonly LaunchBoxGeometry[]> {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(boxesInput))
		return {
			ok: false,
			issues: [issue('$.boxes', 'invalid-launch-boxes', 'Boxes must be an array.')],
		};
	const parsed: LaunchBoxGeometry[] = [];
	boxesInput.forEach((entry, index) => {
		const path = `$.boxes[${index}]`;
		const geometry = parseLaunchBoxGeometry(entry, path, issues);
		if (geometry) parsed.push(geometry);
	});
	const seen = new Set<string>();
	for (const geometry of parsed) {
		if (seen.has(geometry.occurrencePath)) {
			issues.push(
				issue(
					'$.boxes',
					'duplicate-occurrence-path',
					`Occurrence path "${geometry.occurrencePath}" appears more than once.`,
				),
			);
			continue;
		}
		seen.add(geometry.occurrencePath);
	}
	if (issues.length > 0) return { ok: false, issues };
	parsed.sort(
		(a, b) =>
			compareCodeUnits(a.occurrencePath, b.occurrencePath) ||
			compareCodeUnits(a.targetId, b.targetId),
	);
	return { ok: true, value: freezeContract(parsed) };
}

function facePoint(
	box: Pick<LaunchGuideBox, 'min' | 'max'>,
	face: Pick<LaunchBoxFace, 'axis' | 'sign' | 'coordAxes'>,
	s: number,
	t: number,
): Vec3 | null {
	if (!isFiniteNumber(s) || !isFiniteNumber(t) || s < 0 || s > 1 || t < 0 || t > 1) return null;
	const point: [number, number, number] = [0, 0, 0];
	const axis = face.axis;
	point[axis] = face.sign < 0 ? box.min[axis] : box.max[axis];
	const firstAxis = face.coordAxes[0];
	const secondAxis = face.coordAxes[1];
	point[firstAxis] = box.min[firstAxis] + s * (box.max[firstAxis] - box.min[firstAxis]);
	point[secondAxis] = box.min[secondAxis] + t * (box.max[secondAxis] - box.min[secondAxis]);
	if (!point.every(Number.isFinite)) return null;
	return [point[0], point[1], point[2]];
}

function faceCoordinatesIfInside(
	min: Vec3,
	max: Vec3,
	face: Pick<LaunchBoxFace, 'coordAxes'>,
	point: Vec3,
): { readonly s: number; readonly t: number } | null {
	const firstAxis = face.coordAxes[0];
	const secondAxis = face.coordAxes[1];
	const extentFirst = max[firstAxis] - min[firstAxis];
	const extentSecond = max[secondAxis] - min[secondAxis];
	if (!(extentFirst > 0) || !(extentSecond > 0)) return null;
	const sRaw = (point[firstAxis] - min[firstAxis]) / extentFirst;
	const tRaw = (point[secondAxis] - min[secondAxis]) / extentSecond;
	if (!Number.isFinite(sRaw) || !Number.isFinite(tRaw)) return null;
	if (
		sRaw < -FACE_BOUND_TOLERANCE ||
		sRaw > 1 + FACE_BOUND_TOLERANCE ||
		tRaw < -FACE_BOUND_TOLERANCE ||
		tRaw > 1 + FACE_BOUND_TOLERANCE
	)
		return null;
	return { s: clampUnit(sRaw), t: clampUnit(tRaw) };
}

// ---------------------------------------------------------------------------
// Guide provenance and validation
// ---------------------------------------------------------------------------

export function frozenPilotProvenance(input: {
	readonly pilotKind: string;
	readonly pilotMeasurementEpoch: string;
	readonly pilotDesignEpoch: string;
	readonly pilotRandomizationIds: readonly string[];
	readonly discoveryWaveIntervals: readonly DiscoveryWaveInterval[];
}): LaunchGuideProvenance {
	return freezeContract({
		kind: 'frozen-pilot' as const,
		pilotKind: input.pilotKind,
		pilotPurpose: 'discovery' as const,
		pilotMeasurementEpoch: input.pilotMeasurementEpoch,
		pilotDesignEpoch: input.pilotDesignEpoch,
		pilotRandomizationIds: input.pilotRandomizationIds,
		discoveryWaveIntervals: input.discoveryWaveIntervals,
	});
}

export function proposalOriginFromLaunchGuide(guide: LaunchGuide): ProposalOrigin {
	if (guide.provenance.kind === 'analytic-fixed') return { kind: 'analytic-fixed' };
	return {
		kind: 'frozen-pilot',
		pilotPurpose: 'discovery',
		pilotMeasurementEpoch: guide.provenance.pilotMeasurementEpoch,
		pilotDesignEpoch: guide.provenance.pilotDesignEpoch,
		pilotRandomizationIds: [...guide.provenance.pilotRandomizationIds],
	};
}

function validateProvenanceShape(provenance: unknown, path: string): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(provenance)) {
		issues.push(issue(path, 'invalid-provenance', 'Provenance must be a plain object.'));
		return issues;
	}
	if (provenance.kind === 'analytic-fixed') return issues;
	if (provenance.kind !== 'frozen-pilot') {
		issues.push(
			issue(
				`${path}.kind`,
				'unknown-provenance',
				'Provenance kind must be analytic-fixed or frozen-pilot.',
			),
		);
		return issues;
	}
	if (typeof provenance.pilotKind !== 'string' || provenance.pilotKind.length === 0)
		issues.push(issue(`${path}.pilotKind`, 'invalid-pilot-kind', 'pilotKind must be nonempty.'));
	const purpose = provenance.pilotPurpose;
	if (purpose !== 'discovery')
		issues.push(
			issue(
				`${path}.pilotPurpose`,
				'invalid-pilot-purpose',
				'Frozen pilot provenance must bind discovery purpose.',
			),
		);
	if (
		typeof provenance.pilotMeasurementEpoch !== 'string' ||
		provenance.pilotMeasurementEpoch.length === 0
	)
		issues.push(
			issue(
				`${path}.pilotMeasurementEpoch`,
				'invalid-pilot-epoch',
				'pilotMeasurementEpoch must be nonempty.',
			),
		);
	if (typeof provenance.pilotDesignEpoch !== 'string' || provenance.pilotDesignEpoch.length === 0)
		issues.push(
			issue(
				`${path}.pilotDesignEpoch`,
				'invalid-pilot-epoch',
				'pilotDesignEpoch must be nonempty.',
			),
		);
	const rids = provenance.pilotRandomizationIds;
	if (
		!Array.isArray(rids) ||
		rids.length === 0 ||
		!rids.every((rid) => typeof rid === 'string' && rid.length > 0)
	) {
		issues.push(
			issue(
				`${path}.pilotRandomizationIds`,
				'invalid-pilot-randomizations',
				'pilotRandomizationIds must be a nonempty array of nonempty strings.',
			),
		);
	} else {
		const seen = new Set<string>();
		for (const rid of rids as readonly string[]) {
			if (seen.has(rid))
				issues.push(
					issue(
						`${path}.pilotRandomizationIds`,
						'duplicate-pilot-randomization',
						`Pilot randomization "${rid}" repeats.`,
					),
				);
			seen.add(rid);
		}
	}
	const intervals = provenance.discoveryWaveIntervals;
	if (!Array.isArray(intervals) || intervals.length === 0) {
		issues.push(
			issue(
				`${path}.discoveryWaveIntervals`,
				'invalid-discovery-waves',
				'discoveryWaveIntervals must bind at least one discovery wave.',
			),
		);
	} else {
		let previousWave = -1;
		for (let index = 0; index < intervals.length; index++) {
			const entry = intervals[index];
			const base = `${path}.discoveryWaveIntervals[${index}]`;
			if (!isPlainObject(entry)) {
				issues.push(
					issue(base, 'invalid-discovery-wave', 'Discovery wave interval must be a plain object.'),
				);
				continue;
			}
			const wave = entry.wave;
			const firstOrdinal = entry.firstOrdinal;
			const count = entry.count;
			let ok = true;
			if (!Number.isSafeInteger(wave) || (wave as number) < 0) {
				issues.push(
					issue(
						`${base}.wave`,
						'invalid-discovery-wave',
						'Wave index must be a nonnegative integer.',
					),
				);
				ok = false;
			}
			if (!Number.isSafeInteger(firstOrdinal) || (firstOrdinal as number) < 0) {
				issues.push(
					issue(
						`${base}.firstOrdinal`,
						'invalid-discovery-wave',
						'firstOrdinal must be a nonnegative integer.',
					),
				);
				ok = false;
			}
			if (!Number.isSafeInteger(count) || (count as number) <= 0) {
				issues.push(
					issue(
						`${base}.count`,
						'invalid-discovery-wave',
						'Wave count must be a positive integer.',
					),
				);
				ok = false;
			}
			if (!ok) continue;
			const waveIndex = wave as number;
			if (!Number.isSafeInteger((firstOrdinal as number) + (count as number))) {
				issues.push(
					issue(
						`${base}.count`,
						'invalid-discovery-wave',
						'Discovery wave interval overflows safe integers.',
					),
				);
			}
			if (waveIndex <= previousWave)
				issues.push(
					issue(
						`${base}.wave`,
						'discovery-waves-not-ordered',
						'Discovery wave intervals must have strictly increasing, unique wave indices.',
					),
				);
			previousWave = waveIndex;
		}
	}
	return issues;
}

function computeLaunchGuideKey(input: {
	readonly supportKey: string;
	readonly mode: 'geometry' | 'receiver';
	readonly targets: number;
	readonly pilotKey?: string;
	readonly boxes: readonly LaunchGuideBox[];
	readonly provenance: LaunchGuideProvenance;
}): string {
	return encodeCanonicalTuple([
		LAUNCH_GUIDE_CONTRACT,
		LAUNCH_GUIDE_PDF_FAMILY,
		LAUNCH_GUIDE_CDF_VERSION,
		LAUNCH_GUIDE_COORDINATE_CONVENTION,
		LAUNCH_GUIDE_BASE_SHARE,
		LAUNCH_GUIDE_TARGET_SHARE,
		LAUNCH_GUIDE_BIN_DIVISIONS,
		input.supportKey,
		input.mode,
		input.targets,
		input.pilotKey ?? null,
		input.boxes.map((box) => [
			box.targetId,
			box.occurrencePath,
			box.min,
			box.max,
			box.faces.map((face) => [
				face.faceIndex,
				face.axis,
				face.sign,
				face.normal,
				face.center,
				face.coordAxes,
				face.area,
			]),
			box.tables.map((table) => [table.mode, table.cdf]),
		]),
		input.provenance,
	]);
}

function facesMatchDerived(
	storedInput: unknown,
	derived: readonly LaunchBoxFace[],
	path: string,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(storedInput)) {
		issues.push(issue(path, 'invalid-guide-faces', 'Guide box faces must be an array.'));
		return issues;
	}
	if (storedInput.length !== derived.length) {
		issues.push(
			issue(
				path,
				'forged-guide-faces',
				'Guide box faces do not match the derived bounds geometry.',
			),
		);
		return issues;
	}
	for (let index = 0; index < derived.length; index++) {
		const stored = storedInput[index];
		const expected = derived[index] as LaunchBoxFace;
		const base = `${path}[${index}]`;
		if (!isPlainObject(stored)) {
			issues.push(issue(base, 'forged-guide-faces', 'Face entry must be a plain object.'));
			continue;
		}
		const normal = readVec(stored.normal);
		const center = readVec(stored.center);
		const boundsMin = readVec(stored.boundsMin);
		const boundsMax = readVec(stored.boundsMax);
		const coordAxes = stored.coordAxes;
		const matches =
			stored.faceIndex === expected.faceIndex &&
			stored.axis === expected.axis &&
			stored.sign === expected.sign &&
			normal !== null &&
			vecEquals(normal, expected.normal) &&
			center !== null &&
			vecEquals(center, expected.center) &&
			Array.isArray(coordAxes) &&
			coordAxes.length === 2 &&
			coordAxes[0] === expected.coordAxes[0] &&
			coordAxes[1] === expected.coordAxes[1] &&
			stored.area === expected.area &&
			boundsMin !== null &&
			vecEquals(boundsMin, expected.boundsMin) &&
			boundsMax !== null &&
			vecEquals(boundsMax, expected.boundsMax);
		if (!matches)
			issues.push(
				issue(base, 'forged-guide-faces', 'Face does not match its derived bounds geometry.'),
			);
	}
	return issues;
}

export function validateLaunchGuide(value: unknown): readonly ValidationIssue[] {
	return drainSteps(launchGuideValidationSteps(value));
}

function* launchGuideValidationSteps(
	value: unknown,
): Generator<void, readonly ValidationIssue[], void> {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		return [issue('$', 'invalid-launch-guide', 'Launch guide must be a plain object.')];
	}
	if (value.contract !== LAUNCH_GUIDE_CONTRACT)
		issues.push(issue('$.contract', 'invalid-launch-guide', 'Unknown launch guide contract.'));
	if (value.pdfFamily !== LAUNCH_GUIDE_PDF_FAMILY)
		issues.push(issue('$.pdfFamily', 'invalid-launch-guide', 'Unknown launch guide PDF family.'));
	if (value.cdfVersion !== LAUNCH_GUIDE_CDF_VERSION)
		issues.push(issue('$.cdfVersion', 'invalid-launch-guide', 'Unknown launch guide CDF version.'));
	if (value.coordinateConvention !== LAUNCH_GUIDE_COORDINATE_CONVENTION)
		issues.push(
			issue(
				'$.coordinateConvention',
				'invalid-launch-guide',
				'Unknown launch guide coordinate convention.',
			),
		);
	if (typeof value.key !== 'string' || value.key.length === 0)
		issues.push(issue('$.key', 'invalid-guide-key', 'Guide key must be nonempty.'));
	if (typeof value.supportKey !== 'string' || value.supportKey.length === 0)
		issues.push(issue('$.supportKey', 'invalid-support-key', 'Support key must be nonempty.'));
	const mode = value.mode;
	if (mode !== 'geometry' && mode !== 'receiver')
		issues.push(issue('$.mode', 'invalid-guide-mode', 'Guide mode must be geometry or receiver.'));
	const targets = value.targets;
	if (!Number.isSafeInteger(targets) || (targets as number) < 0)
		issues.push(
			issue('$.targets', 'invalid-target-count', 'Guide targets must be a nonnegative integer.'),
		);
	const pilotKey = value.pilotKey;
	if (pilotKey !== undefined && (typeof pilotKey !== 'string' || pilotKey.length === 0))
		issues.push(
			issue('$.pilotKey', 'invalid-pilot-key', 'pilotKey must be nonempty when present.'),
		);
	const guideMode = mode === 'geometry' || mode === 'receiver' ? mode : null;
	const targetCount =
		typeof targets === 'number' && Number.isSafeInteger(targets) && targets >= 0 ? targets : null;
	if (guideMode === 'receiver' && (typeof pilotKey !== 'string' || pilotKey.length === 0))
		issues.push(
			issue('$.pilotKey', 'missing-pilot-key', 'Receiver-informed guides require a pilot key.'),
		);
	const boxesInput = value.boxes;
	if (!Array.isArray(boxesInput)) {
		issues.push(issue('$.boxes', 'invalid-guide-boxes', 'Guide boxes must be an array.'));
		return issues;
	}
	if (targetCount !== null && targetCount !== boxesInput.length)
		issues.push(
			issue(
				'$.targets',
				'target-count-mismatch',
				'Guide target count must equal the number of boxes.',
			),
		);
	const provenanceIssues = validateProvenanceShape(value.provenance, '$.provenance');
	issues.push(...provenanceIssues);
	if (
		guideMode === 'receiver' &&
		isPlainObject(value.provenance) &&
		value.provenance.kind !== 'frozen-pilot'
	)
		issues.push(
			issue(
				'$.provenance',
				'receiver-guide-requires-frozen-pilot',
				'Receiver launch guide requires frozen-pilot provenance.',
			),
		);
	let previousOccurrence: string | null = null;
	let boxesValid = true;
	for (let index = 0; index < boxesInput.length; index++) {
		if (index % GUIDE_BOXES_PER_PAUSE === 0) yield;
		const boxPath = `$.boxes[${index}]`;
		const box = boxesInput[index];
		if (!isPlainObject(box)) {
			issues.push(issue(boxPath, 'invalid-guide-box', 'Guide box must be a plain object.'));
			boxesValid = false;
			continue;
		}
		const targetId = box.targetId;
		const occurrencePath = box.occurrencePath;
		const min = readVec(box.min);
		const max = readVec(box.max);
		if (
			typeof targetId !== 'string' ||
			targetId.length === 0 ||
			typeof occurrencePath !== 'string' ||
			occurrencePath.length === 0 ||
			!min ||
			!max
		) {
			issues.push(issue(boxPath, 'invalid-guide-box', 'Guide box identity or bounds are invalid.'));
			boxesValid = false;
			continue;
		}
		if (previousOccurrence !== null && compareCodeUnits(previousOccurrence, occurrencePath) >= 0) {
			issues.push(
				issue(
					`${boxPath}.occurrencePath`,
					'guide-boxes-not-canonical-order',
					'Guide boxes must be sorted by unique occurrence path in code-unit order.',
				),
			);
			boxesValid = false;
		}
		previousOccurrence = occurrencePath;
		let boundsOk = true;
		for (let axis = 0; axis < 3; axis++) {
			if (max[axis]! < min[axis]!) {
				issues.push(
					issue(`${boxPath}.max[${axis}]`, 'inverted-box-bounds', 'Box max must be >= min.'),
				);
				boundsOk = false;
			}
		}
		if (!boundsOk) {
			boxesValid = false;
			continue;
		}
		const geometry: LaunchBoxGeometry = { targetId, occurrencePath, min, max };
		const derived = deriveLaunchBoxFaces(geometry);
		if (!derived.ok) {
			issues.push(...derived.issues);
			boxesValid = false;
			continue;
		}
		const faceIssues = facesMatchDerived(box.faces, derived.value, `${boxPath}.faces`);
		issues.push(...faceIssues);
		if (faceIssues.length > 0) boxesValid = false;
		const tables = box.tables;
		if (!Array.isArray(tables) || tables.length !== derived.value.length) {
			issues.push(
				issue(
					`${boxPath}.tables`,
					'invalid-guide-tables',
					'Guide box must carry one table per derived face.',
				),
			);
			boxesValid = false;
			continue;
		}
		for (let faceIndex = 0; faceIndex < tables.length; faceIndex++) {
			const table = tables[faceIndex];
			const tableIssues = validateLaunchFaceTable(table, `${boxPath}.tables[${faceIndex}]`);
			issues.push(...tableIssues);
			if (tableIssues.length > 0) boxesValid = false;
			if (guideMode === 'geometry' && isPlainObject(table) && table.mode !== 'uniform') {
				issues.push(
					issue(
						`${boxPath}.tables[${faceIndex}].mode`,
						'geometry-guide-nonuniform-table',
						'Geometry launch guide tables must be uniform.',
					),
				);
				boxesValid = false;
			}
		}
	}
	if (
		issues.length === 0 &&
		boxesValid &&
		guideMode !== null &&
		targetCount !== null &&
		typeof value.supportKey === 'string' &&
		typeof value.key === 'string'
	) {
		yield;
		const expectedKey = computeLaunchGuideKey({
			supportKey: value.supportKey,
			mode: guideMode,
			targets: targetCount,
			...(typeof pilotKey === 'string' ? { pilotKey } : {}),
			boxes: boxesInput as readonly LaunchGuideBox[],
			provenance: value.provenance as LaunchGuideProvenance,
		});
		if (value.key !== expectedKey)
			issues.push(
				issue(
					'$.key',
					'launch-guide-key-mismatch',
					'Guide key does not match its canonical contents.',
				),
			);
	}
	return issues;
}

export function validateLaunchGuideProvenance(
	guide: LaunchGuide,
	estimation: LaunchGuideEstimationIdentity,
): readonly ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(guide)) {
		return [issue('$', 'invalid-launch-guide', 'Launch guide must be a plain object.')];
	}
	issues.push(...validateProvenanceShape(guide.provenance, '$.provenance'));
	if (issues.length > 0) return issues;
	const provenance = guide.provenance;
	if (provenance.kind === 'analytic-fixed') return issues;
	if (!isPlainObject(estimation)) {
		return [
			issue('$.estimation', 'invalid-estimation-identity', 'Estimation identity is required.'),
		];
	}
	const measurementEpoch = estimation.measurementEpoch;
	const designEpoch = estimation.designEpoch;
	const rids = estimation.randomizationIds;
	let estimationValid = true;
	if (typeof measurementEpoch !== 'string' || measurementEpoch.length === 0) {
		issues.push(
			issue(
				'$.estimation.measurementEpoch',
				'invalid-estimation-identity',
				'Estimation measurementEpoch must be nonempty.',
			),
		);
		estimationValid = false;
	}
	if (typeof designEpoch !== 'string' || designEpoch.length === 0) {
		issues.push(
			issue(
				'$.estimation.designEpoch',
				'invalid-estimation-identity',
				'Estimation designEpoch must be nonempty.',
			),
		);
		estimationValid = false;
	}
	if (!Array.isArray(rids) || !rids.every((rid) => typeof rid === 'string' && rid.length > 0)) {
		issues.push(
			issue(
				'$.estimation.randomizationIds',
				'invalid-estimation-identity',
				'Estimation randomizationIds must be nonempty strings.',
			),
		);
		estimationValid = false;
	}
	if (!estimationValid) return issues;
	const estimationRandomizations = new Set(rids as readonly string[]);
	if (provenance.pilotMeasurementEpoch === measurementEpoch)
		issues.push(
			issue(
				'$.provenance.pilotMeasurementEpoch',
				'shared-measurement-epoch',
				'Frozen pilot measurementEpoch cannot equal reported estimation measurementEpoch.',
			),
		);
	if (provenance.pilotDesignEpoch === designEpoch)
		issues.push(
			issue(
				'$.provenance.pilotDesignEpoch',
				'shared-design-epoch',
				'Frozen pilot designEpoch cannot equal reported estimation designEpoch.',
			),
		);
	if (estimation.proposalEpoch !== undefined) {
		if (typeof estimation.proposalEpoch !== 'string' || estimation.proposalEpoch.length === 0)
			issues.push(
				issue(
					'$.estimation.proposalEpoch',
					'invalid-estimation-identity',
					'Estimation proposalEpoch must be nonempty when provided.',
				),
			);
		else if (
			provenance.pilotMeasurementEpoch === estimation.proposalEpoch ||
			provenance.pilotDesignEpoch === estimation.proposalEpoch
		)
			issues.push(
				issue(
					'$.estimation.proposalEpoch',
					'shared-proposal-epoch',
					'Estimation proposalEpoch cannot reuse a frozen pilot epoch.',
				),
			);
	}
	for (const rid of provenance.pilotRandomizationIds) {
		if (estimationRandomizations.has(rid))
			issues.push(
				issue(
					'$.provenance.pilotRandomizationIds',
					'shared-pilot-randomization',
					`Pilot randomization "${rid}" cannot be reused for reported estimation.`,
				),
			);
	}
	if (typeof guide.pilotKey === 'string' && guide.pilotKey.length > 0) {
		const conflictsWithEpoch =
			guide.pilotKey === measurementEpoch ||
			guide.pilotKey === designEpoch ||
			(estimation.proposalEpoch !== undefined && guide.pilotKey === estimation.proposalEpoch) ||
			estimationRandomizations.has(guide.pilotKey);
		if (conflictsWithEpoch)
			issues.push(
				issue(
					'$.pilotKey',
					'shared-pilot-key',
					'Guide pilotKey collides with the reported estimation identity.',
				),
			);
	}
	return issues;
}

export function validateLaunchGuideAgainstEstimation(
	guide: LaunchGuide,
	estimation: LaunchGuideEstimationIdentity,
): readonly ValidationIssue[] {
	return [...validateLaunchGuide(guide), ...validateLaunchGuideProvenance(guide, estimation)];
}

export function validateLaunchGuideForAperture(
	guide: LaunchGuide,
	aperture: { readonly center: Vec3; readonly radius: number; readonly launchDistance?: number },
): readonly ValidationIssue[] {
	const issues = [...validateLaunchGuide(guide)];
	if (issues.length > 0) return issues;
	const center = readVec(aperture?.center);
	if (!center || !isFiniteNumber(aperture.radius) || !(aperture.radius > 0)) {
		issues.push(
			issue('$.aperture', 'invalid-aperture', 'Aperture center and positive radius are required.'),
		);
		return issues;
	}
	if (
		aperture.launchDistance !== undefined &&
		(!isFiniteNumber(aperture.launchDistance) || !(aperture.launchDistance > 0))
	) {
		issues.push(
			issue(
				'$.aperture.launchDistance',
				'invalid-aperture',
				'Aperture launchDistance must be positive and finite.',
			),
		);
		return issues;
	}
	const tolerance = UNIT_TOLERANCE * Math.max(1, aperture.radius);
	for (let boxIndex = 0; boxIndex < guide.boxes.length; boxIndex++) {
		const box = guide.boxes[boxIndex]!;
		let enclosed = true;
		for (let mask = 0; mask < 8; mask++) {
			const corner: [number, number, number] = [
				mask & 1 ? box.max[0] : box.min[0],
				mask & 2 ? box.max[1] : box.min[1],
				mask & 4 ? box.max[2] : box.min[2],
			];
			const distance = length(sub([corner[0], corner[1], corner[2]], center));
			if (!Number.isFinite(distance) || distance > aperture.radius + tolerance) {
				enclosed = false;
				break;
			}
		}
		if (!enclosed)
			issues.push(
				issue(
					`$.boxes[${boxIndex}]`,
					'face-projection-outside-aperture',
					'Box corners must lie inside the certified aperture sphere so every face projection fits the launch disc.',
				),
			);
	}
	return issues;
}

export function estimateLaunchGuideReservationBytes(input: {
	readonly targets: number;
	readonly baseQuadrants?: number;
	readonly activeTrainingSources?: number;
}): LaunchGuideReservation {
	const targets = input.targets;
	const baseQuadrants = input.baseQuadrants ?? 0;
	const activeTrainingSources = input.activeTrainingSources ?? 0;
	if (!Number.isSafeInteger(targets) || targets < 0)
		throw new RangeError('Launch guide targets must be a nonnegative safe integer.');
	if (!Number.isSafeInteger(baseQuadrants) || baseQuadrants < 0)
		throw new RangeError('baseQuadrants must be a nonnegative safe integer.');
	if (!Number.isSafeInteger(activeTrainingSources) || activeTrainingSources < 0)
		throw new RangeError('activeTrainingSources must be a nonnegative safe integer.');
	const sharedBoundsBytes = LAUNCH_GUIDE_SHARED_BOUNDS_BYTES_PER_TARGET * targets;
	const cdfBytes = LAUNCH_GUIDE_FACE_TABLE_BYTES_PER_TARGET * targets;
	const persistentBytes = sharedBoundsBytes + cdfBytes;
	const baseQuadrantBytes =
		LAUNCH_GUIDE_BASE_QUADRANT_BYTES * baseQuadrants * activeTrainingSources;
	const transientBytes = cdfBytes + baseQuadrantBytes;
	const totalPeakBytes = persistentBytes + transientBytes;
	if (
		![
			sharedBoundsBytes,
			cdfBytes,
			persistentBytes,
			baseQuadrantBytes,
			transientBytes,
			totalPeakBytes,
		].every(Number.isSafeInteger)
	)
		throw new RangeError('Launch guide reservation exceeds safe integer bytes.');
	return Object.freeze({
		persistentBytes,
		transientBytes,
		baseQuadrantBytes,
		totalPeakBytes,
	});
}

export function launchGuidePayloadBytes(guide: LaunchGuide): {
	readonly cdfBytes: number;
	readonly sharedBoundsBytes: number;
	readonly totalPayloadBytes: number;
} {
	let faceCount = 0;
	for (const box of guide.boxes) faceCount += box.tables.length;
	const cdfBytes = faceCount * 65 * 8;
	const sharedBoundsBytes = LAUNCH_GUIDE_SHARED_BOUNDS_BYTES_PER_TARGET * guide.targets;
	return Object.freeze({
		cdfBytes,
		sharedBoundsBytes,
		totalPayloadBytes: cdfBytes + sharedBoundsBytes,
	});
}

type RuntimeFace = {
	readonly slot: number;
	readonly faceIndex: number;
	readonly axis: AxisIndex;
	readonly sign: AxisSign;
	readonly normal: Vec3;
	readonly center: Vec3;
	readonly coordAxes: readonly [AxisIndex, AxisIndex];
	readonly area: number;
	readonly boundsMin: Vec3;
	readonly boundsMax: Vec3;
	readonly cdf: Float64Array | null;
};

type RuntimeBox = {
	readonly geometry: LaunchGuideBox;
	readonly faces: readonly RuntimeFace[];
};

type GuideRuntime = {
	readonly mode: 'geometry' | 'receiver';
	readonly targets: number;
	readonly boxes: readonly RuntimeBox[];
};

const GUIDE_RUNTIME = new WeakMap<LaunchGuide, GuideRuntime>();

export function isRegisteredLaunchGuide(value: unknown): value is LaunchGuide {
	return typeof value === 'object' && value !== null && GUIDE_RUNTIME.has(value as LaunchGuide);
}

function registerRuntime(guide: LaunchGuide): GuideRuntime {
	const boxes: RuntimeBox[] = guide.boxes.map((geometry) => ({
		geometry,
		faces: geometry.faces.map((face, slot) => {
			const table = geometry.tables[slot]!;
			return {
				slot,
				faceIndex: face.faceIndex,
				axis: face.axis,
				sign: face.sign,
				normal: face.normal,
				center: face.center,
				coordAxes: face.coordAxes,
				area: face.area,
				boundsMin: face.boundsMin,
				boundsMax: face.boundsMax,
				cdf: table.mode === 'fitted' ? Float64Array.from(table.cdf) : null,
			};
		}),
	}));
	const runtime: GuideRuntime = {
		mode: guide.mode,
		targets: guide.targets,
		boxes: Object.freeze(boxes),
	};
	GUIDE_RUNTIME.set(guide, runtime);
	return runtime;
}

function runtimeOf(guide: LaunchGuide): GuideRuntime | null {
	return GUIDE_RUNTIME.get(guide) ?? null;
}

function reservationIssue(
	reservation: LaunchGuideReservationRequest | undefined,
	targets: number,
): ValidationIssue | null {
	if (reservation === undefined) return null;
	if (
		!isPlainObject(reservation) ||
		!isFiniteNumber(reservation.availableBytes) ||
		reservation.availableBytes < 0
	)
		return issue(
			'$.reservation',
			'invalid-reservation',
			'Reservation availableBytes must be finite and nonnegative.',
		);
	const baseQuadrants = reservation.baseQuadrants ?? 0;
	const activeTrainingSources = reservation.activeTrainingSources ?? 0;
	if (
		!Number.isSafeInteger(baseQuadrants) ||
		baseQuadrants < 0 ||
		!Number.isSafeInteger(activeTrainingSources) ||
		activeTrainingSources < 0
	)
		return issue(
			'$.reservation',
			'invalid-reservation',
			'Reservation quadrant and source counts must be nonnegative integers.',
		);
	const required = estimateLaunchGuideReservationBytes({
		targets,
		baseQuadrants,
		activeTrainingSources,
	});
	const needed =
		reservation.includeTransient === false ? required.persistentBytes : required.totalPeakBytes;
	if (reservation.availableBytes < needed)
		return issue(
			'$.reservation',
			'insufficient-guide-capacity',
			`Launch guide requires ${needed} bytes but only ${reservation.availableBytes} bytes are admitted.`,
		);
	return null;
}

function* finalizeGuideSteps(input: {
	readonly supportKey: string;
	readonly mode: 'geometry' | 'receiver';
	readonly boxes: readonly LaunchBoxGeometry[];
	readonly tablesByBox: readonly (readonly LaunchFaceTable[])[];
	readonly provenance: LaunchGuideProvenance;
	readonly pilotKey?: string;
}): Generator<void, ValidationResult<LaunchGuide>, void> {
	const guideBoxes: LaunchGuideBox[] = [];
	for (let index = 0; index < input.boxes.length; index++) {
		if (index % GUIDE_BOXES_PER_PAUSE === 0) yield;
		const geometry = input.boxes[index]!;
		const derived = deriveLaunchBoxFaces(geometry);
		if (!derived.ok) return { ok: false, issues: derived.issues };
		const tables = input.tablesByBox[index];
		if (!tables || tables.length !== derived.value.length)
			return {
				ok: false,
				issues: [
					issue('$.tables', 'invalid-guide-tables', 'Table count must match derived faces.'),
				],
			};
		guideBoxes.push({
			targetId: geometry.targetId,
			occurrencePath: geometry.occurrencePath,
			min: cloneVec(geometry.min),
			max: cloneVec(geometry.max),
			faces: derived.value,
			tables: tables.map((table) => (table.mode === 'uniform' ? UNIFORM_FACE_TABLE : table)),
		});
	}
	yield;
	const key = computeLaunchGuideKey({
		supportKey: input.supportKey,
		mode: input.mode,
		targets: guideBoxes.length,
		...(input.pilotKey !== undefined ? { pilotKey: input.pilotKey } : {}),
		boxes: guideBoxes,
		provenance: input.provenance,
	});
	yield;
	const guide: LaunchGuide = freezeContract({
		contract: LAUNCH_GUIDE_CONTRACT,
		key,
		pdfFamily: LAUNCH_GUIDE_PDF_FAMILY,
		cdfVersion: LAUNCH_GUIDE_CDF_VERSION,
		coordinateConvention: LAUNCH_GUIDE_COORDINATE_CONVENTION,
		supportKey: input.supportKey,
		mode: input.mode,
		targets: guideBoxes.length,
		...(input.pilotKey !== undefined ? { pilotKey: input.pilotKey } : {}),
		boxes: guideBoxes,
		provenance: input.provenance,
	});
	const issues = yield* launchGuideValidationSteps(guide);
	if (issues.length > 0) return { ok: false, issues };
	yield;
	registerRuntime(guide);
	return { ok: true, value: guide };
}

export function createGeometryLaunchGuide(
	input: GeometryLaunchGuideInput,
): ValidationResult<LaunchGuide> {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(input))
		return {
			ok: false,
			issues: [issue('$', 'invalid-guide-input', 'Guide input must be a plain object.')],
		};
	if (typeof input.supportKey !== 'string' || input.supportKey.length === 0)
		issues.push(issue('$.supportKey', 'invalid-support-key', 'Support key must be nonempty.'));
	if (
		input.pilotKey !== undefined &&
		(typeof input.pilotKey !== 'string' || input.pilotKey.length === 0)
	)
		issues.push(
			issue('$.pilotKey', 'invalid-pilot-key', 'pilotKey must be nonempty when present.'),
		);
	const provenance = input.provenance ?? { kind: 'analytic-fixed' as const };
	issues.push(...validateProvenanceShape(provenance, '$.provenance'));
	const normalized = normalizeLaunchBoxGeometries(input.boxes);
	if (!normalized.ok) issues.push(...normalized.issues);
	if (issues.length > 0) return { ok: false, issues };
	const boxes = normalized.ok ? normalized.value : [];
	const reservation = reservationIssue(input.reservation, boxes.length);
	if (reservation) return { ok: false, issues: [reservation] };
	const tablesByBox: LaunchFaceTable[][] = [];
	for (const geometry of boxes) {
		const derived = deriveLaunchBoxFaces(geometry);
		if (!derived.ok) return { ok: false, issues: derived.issues };
		tablesByBox.push(derived.value.map(() => UNIFORM_FACE_TABLE));
	}
	return drainSteps(
		finalizeGuideSteps({
			supportKey: input.supportKey,
			mode: 'geometry',
			boxes,
			tablesByBox,
			provenance: freezeContract(provenance),
			...(input.pilotKey !== undefined ? { pilotKey: input.pilotKey } : {}),
		}),
	);
}

export function createReceiverLaunchGuide(
	input: ReceiverLaunchGuideInput,
): ValidationResult<LaunchGuide> {
	return drainSteps(receiverLaunchGuideSteps(input));
}

/** The same fit, paused between boxes. */
export function* receiverLaunchGuideSteps(
	input: ReceiverLaunchGuideInput,
): Generator<void, ValidationResult<LaunchGuide>, void> {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(input))
		return {
			ok: false,
			issues: [issue('$', 'invalid-guide-input', 'Guide input must be a plain object.')],
		};
	if (typeof input.supportKey !== 'string' || input.supportKey.length === 0)
		issues.push(issue('$.supportKey', 'invalid-support-key', 'Support key must be nonempty.'));
	if (typeof input.pilotKey !== 'string' || input.pilotKey.length === 0)
		issues.push(
			issue('$.pilotKey', 'invalid-pilot-key', 'Receiver guide requires a nonempty pilotKey.'),
		);
	issues.push(...validateProvenanceShape(input.provenance, '$.provenance'));
	if (isPlainObject(input.provenance) && input.provenance.kind !== 'frozen-pilot')
		issues.push(
			issue(
				'$.provenance',
				'receiver-guide-requires-frozen-pilot',
				'Receiver launch guide requires frozen-pilot provenance.',
			),
		);
	if (!Array.isArray(input.boxes) || input.boxes.length === 0)
		issues.push(
			issue(
				'$.boxes',
				'empty-receiver-targets',
				'Receiver guide requires at least one target box.',
			),
		);
	const normalized = normalizeLaunchBoxGeometries(input.boxes);
	if (!normalized.ok) issues.push(...normalized.issues);
	if (issues.length > 0 || !normalized.ok) return { ok: false, issues };
	const boxes = normalized.value;
	const faceCounts: number[] = [];
	for (const geometry of boxes) {
		const derived = deriveLaunchBoxFaces(geometry);
		if (!derived.ok) return { ok: false, issues: derived.issues };
		faceCounts.push(derived.value.length);
	}
	const evidence = input.evidence;
	if (!Array.isArray(evidence) || evidence.length !== boxes.length) {
		issues.push(
			issue(
				'$.evidence',
				'invalid-guide-evidence',
				'Evidence must be aligned with the canonical sorted boxes.',
			),
		);
		return { ok: false, issues };
	}
	for (let boxIndex = 0; boxIndex < boxes.length; boxIndex++) {
		if (boxIndex % GUIDE_BOXES_PER_PAUSE === 0) yield;
		const perBox = evidence[boxIndex];
		if (!Array.isArray(perBox) || perBox.length !== faceCounts[boxIndex]) {
			issues.push(
				issue(
					`$.evidence[${boxIndex}]`,
					'invalid-guide-evidence',
					'Evidence must provide one entry per derived face.',
				),
			);
			continue;
		}
		for (let faceIndex = 0; faceIndex < perBox.length; faceIndex++) {
			const entry = perBox[faceIndex];
			const base = `$.evidence[${boxIndex}][${faceIndex}]`;
			if (!isPlainObject(entry)) {
				issues.push(issue(base, 'invalid-guide-evidence', 'Face evidence must be a plain object.'));
				continue;
			}
			const weights = entry.weights;
			if (
				!Array.isArray(weights) ||
				weights.length !== LAUNCH_GUIDE_BIN_COUNT ||
				!weights.every((value) => isFiniteNumber(value) && value >= 0)
			)
				issues.push(
					issue(
						`${base}.weights`,
						'invalid-guide-evidence',
						'Face weights must contain 64 finite nonnegative numbers.',
					),
				);
			if (!isFiniteNumber(entry.rootSquaredSum) || entry.rootSquaredSum < 0)
				issues.push(
					issue(
						`${base}.rootSquaredSum`,
						'invalid-guide-evidence',
						'Face rootSquaredSum must be finite and nonnegative.',
					),
				);
		}
	}
	if (issues.length > 0) return { ok: false, issues };
	const reservation = reservationIssue(input.reservation, boxes.length);
	if (reservation) return { ok: false, issues: [reservation] };
	const tablesByBox: LaunchFaceTable[][] = [];
	for (let boxIndex = 0; boxIndex < boxes.length; boxIndex++) {
		if (boxIndex % GUIDE_BOXES_PER_PAUSE === 0) yield;
		const perBox = evidence[boxIndex]!;
		const tables: LaunchFaceTable[] = [];
		for (let faceIndex = 0; faceIndex < perBox.length; faceIndex++) {
			const entry = perBox[faceIndex]!;
			const table = freezeFaceBinTable(entry.weights, entry.rootSquaredSum);
			if (!table.ok) {
				for (const entryIssue of table.issues)
					issues.push({
						...entryIssue,
						path: `$.evidence[${boxIndex}][${faceIndex}]${entryIssue.path.slice(1)}`,
					});
				continue;
			}
			tables.push(table.value);
		}
		if (tables.length !== faceCounts[boxIndex]) return { ok: false, issues };
		tablesByBox.push(tables);
	}
	if (issues.length > 0) return { ok: false, issues };
	return yield* finalizeGuideSteps({
		supportKey: input.supportKey,
		mode: 'receiver',
		boxes,
		tablesByBox,
		provenance: freezeContract(input.provenance),
		pilotKey: input.pilotKey,
	});
}

export type FreezeLaunchGuideInput = {
	readonly mode: 'geometry' | 'receiver';
	/** Canonical target boxes; sorted internally by occurrence path. */
	readonly targets: readonly LaunchBoxGeometry[];
	readonly supportKey: string;
	/** Per-target, per-face evidence aligned to the canonical sorted boxes. */
	readonly fittedEvidence?: readonly (readonly FaceBinDiscoveryEvidence[])[];
	readonly provenance: LaunchGuideProvenance;
	readonly pilotKey?: string;
	readonly reservation?: LaunchGuideReservationRequest;
};

/**
 * Unified guide freezer for geometry-only and receiver-fitted modes. Geometry
 * mode uses uniform tables (ignoring evidence); receiver mode requires frozen
 * pilot provenance and fitted evidence. Normalized CDFs, geometry and the
 * canonical key are validated before registration.
 */
export function freezeLaunchGuide(input: FreezeLaunchGuideInput): ValidationResult<LaunchGuide> {
	if (!isPlainObject(input))
		return {
			ok: false,
			issues: [issue('$', 'invalid-guide-input', 'Guide input must be a plain object.')],
		};
	if (input.mode === 'geometry')
		return createGeometryLaunchGuide({
			supportKey: input.supportKey,
			boxes: input.targets,
			provenance: input.provenance,
			...(input.pilotKey !== undefined ? { pilotKey: input.pilotKey } : {}),
			...(input.reservation !== undefined ? { reservation: input.reservation } : {}),
		});
	if (input.mode !== 'receiver')
		return {
			ok: false,
			issues: [issue('$.mode', 'invalid-guide-mode', 'Guide mode must be geometry or receiver.')],
		};
	if (!Array.isArray(input.fittedEvidence))
		return {
			ok: false,
			issues: [
				issue(
					'$.fittedEvidence',
					'invalid-guide-evidence',
					'Receiver guide freeze requires fitted evidence per face.',
				),
			],
		};
	let pilotKey = input.pilotKey;
	if (pilotKey === undefined && isPlainObject(input.provenance)) {
		const provenance = input.provenance;
		if (
			provenance.kind === 'frozen-pilot' &&
			typeof provenance.pilotKind === 'string' &&
			typeof provenance.pilotMeasurementEpoch === 'string' &&
			typeof provenance.pilotDesignEpoch === 'string' &&
			Array.isArray(provenance.pilotRandomizationIds)
		)
			pilotKey = encodeCanonicalTuple([
				'g4-launch-guide-pilot/v1',
				provenance.pilotKind,
				provenance.pilotMeasurementEpoch,
				provenance.pilotDesignEpoch,
				provenance.pilotRandomizationIds,
			]);
	}
	return createReceiverLaunchGuide({
		supportKey: input.supportKey,
		pilotKey: pilotKey as string,
		boxes: input.targets,
		evidence: input.fittedEvidence,
		provenance: input.provenance,
		...(input.reservation !== undefined ? { reservation: input.reservation } : {}),
	});
}

// ---------------------------------------------------------------------------
// Public geometry helpers
// ---------------------------------------------------------------------------

export function launchFacePoint(
	box: Pick<LaunchGuideBox, 'min' | 'max'>,
	face: Pick<LaunchBoxFace, 'axis' | 'sign' | 'coordAxes'>,
	s: number,
	t: number,
): Vec3 | null {
	return facePoint(box, face, s, t);
}

export function launchFaceCoordinatesIfInside(
	box: Pick<LaunchGuideBox, 'min' | 'max'>,
	face: Pick<LaunchBoxFace, 'coordAxes'>,
	point: Vec3,
): { readonly s: number; readonly t: number } | null {
	return faceCoordinatesIfInside(box.min, box.max, face, point);
}

/** Upper bound on the distance from a face centre to any of its points. */
function faceSpan(face: Pick<LaunchBoxFace, 'coordAxes' | 'boundsMin' | 'boundsMax'>): number {
	const [a, b] = face.coordAxes;
	return 0.5 * (face.boundsMax[a] - face.boundsMin[a] + face.boundsMax[b] - face.boundsMin[b]);
}

export function distantEligibleLaunchFaces(
	box: LaunchGuideBox,
	omega: Vec3,
): readonly EligibleLaunchFace[] {
	if (!isUnitVec(omega)) return [];
	const candidates: { slot: number; faceIndex: number; weight: number }[] = [];
	let total = 0;
	for (let slot = 0; slot < box.faces.length; slot++) {
		const face = box.faces[slot]!;
		const c = dot(face.normal, omega);
		if (!(c > FACE_MIN_COS)) continue;
		const weight = face.area * c;
		if (!Number.isFinite(weight) || !(weight > 0)) return [];
		total += weight;
		candidates.push({ slot, faceIndex: face.faceIndex, weight });
	}
	if (!(total > 0) || !Number.isFinite(total)) return [];
	return candidates.map((entry) => ({
		slot: entry.slot,
		faceIndex: entry.faceIndex,
		weight: entry.weight,
		probability: entry.weight / total,
	}));
}

export function localEligibleLaunchFaces(
	box: LaunchGuideBox,
	origin: Vec3,
): readonly EligibleLaunchFace[] {
	const candidates: { slot: number; faceIndex: number; weight: number }[] = [];
	let total = 0;
	for (let slot = 0; slot < box.faces.length; slot++) {
		const face = box.faces[slot]!;
		const delta = sub(origin, face.center);
		const h = dot(face.normal, delta);
		if (!(h > LOCAL_MIN_HEIGHT_M)) continue;
		const distance = Math.hypot(delta[0], delta[1], delta[2]);
		if (!(distance > 0) || !Number.isFinite(distance)) continue;
		if (!(h > FACE_MIN_COS * (distance + faceSpan(face)))) continue;
		const weight = (face.area * h) / (distance * distance * distance);
		if (!Number.isFinite(weight) || !(weight > 0)) return [];
		total += weight;
		candidates.push({ slot, faceIndex: face.faceIndex, weight });
	}
	if (!(total > 0) || !Number.isFinite(total)) return [];
	return candidates.map((entry) => ({
		slot: entry.slot,
		faceIndex: entry.faceIndex,
		weight: entry.weight,
		probability: entry.weight / total,
	}));
}

/** Conditional proposal ratio p(v|u)/q(v|u); at most 4 whenever basePdf > 0. */
export function conditionalProposalRatio(
	trace: Pick<LaunchTrace, 'basePdf' | 'mixturePdf'>,
): number {
	if (!Number.isFinite(trace.basePdf) || trace.basePdf < 0) return Number.NaN;
	if (!Number.isFinite(trace.mixturePdf) || !(trace.mixturePdf > 0)) return Number.NaN;
	return trace.basePdf / trace.mixturePdf;
}

/**
 * Scale for an existing base-sample physical numerator score. The production
 * score is `physical numerator / [p0(u) q(v|u)]`, so a base score already
 * divided by `p0(u) p(v|u)` (direction or position measure) is multiplied by
 * `p(v|u) / q(v|u)`. A guided direction outside the physical support has
 * `basePdf = 0` and a zero physical numerator: close the root with zero weight.
 */
export function guidedScoreScale(trace: Pick<LaunchTrace, 'basePdf' | 'mixturePdf'>): number {
	return conditionalProposalRatio(trace);
}

// ---------------------------------------------------------------------------
// Mixture PDF evaluation
// ---------------------------------------------------------------------------

type InternalFaceCandidate = {
	readonly slot: number;
	readonly face: RuntimeFace;
	readonly weight: number;
	readonly probability: number;
};

type InternalFaceCandidateResult =
	| { readonly ok: true; readonly candidates: readonly InternalFaceCandidate[] }
	| { readonly ok: false; readonly reason: string };

function distantRuntimeCandidates(
	runtimeBox: RuntimeBox,
	omega: Vec3,
): InternalFaceCandidateResult {
	const partial: { slot: number; face: RuntimeFace; weight: number }[] = [];
	let total = 0;
	for (let slot = 0; slot < runtimeBox.faces.length; slot++) {
		const face = runtimeBox.faces[slot]!;
		const c = dot(face.normal, omega);
		if (!(c > FACE_MIN_COS)) continue;
		const weight = face.area * c;
		if (!Number.isFinite(weight) || !(weight > 0))
			return { ok: false, reason: 'invalid-face-weight' };
		total += weight;
		if (!Number.isFinite(total)) return { ok: false, reason: 'invalid-face-weight' };
		partial.push({ slot, face, weight });
	}
	if (partial.length === 0) return { ok: true, candidates: [] };
	if (!(total > 0)) return { ok: false, reason: 'invalid-face-weight' };
	return {
		ok: true,
		candidates: partial.map((entry) => ({ ...entry, probability: entry.weight / total })),
	};
}

function localRuntimeCandidates(runtimeBox: RuntimeBox, origin: Vec3): InternalFaceCandidateResult {
	const partial: { slot: number; face: RuntimeFace; weight: number }[] = [];
	let total = 0;
	for (let slot = 0; slot < runtimeBox.faces.length; slot++) {
		const face = runtimeBox.faces[slot]!;
		const delta = sub(origin, face.center);
		const h = dot(face.normal, delta);
		if (!(h > LOCAL_MIN_HEIGHT_M)) continue;
		const distance = Math.hypot(delta[0], delta[1], delta[2]);
		if (!(distance > 0) || !Number.isFinite(distance)) continue;
		if (!(h > FACE_MIN_COS * (distance + faceSpan(face)))) continue;
		const weight = (face.area * h) / (distance * distance * distance);
		if (!Number.isFinite(weight) || !(weight > 0))
			return { ok: false, reason: 'invalid-face-weight' };
		total += weight;
		if (!Number.isFinite(total)) return { ok: false, reason: 'invalid-face-weight' };
		partial.push({ slot, face, weight });
	}
	if (partial.length === 0) return { ok: true, candidates: [] };
	if (!(total > 0)) return { ok: false, reason: 'invalid-face-weight' };
	return {
		ok: true,
		candidates: partial.map((entry) => ({ ...entry, probability: entry.weight / total })),
	};
}

function runtimeMultiplier(face: RuntimeFace, bin: number): number | null {
	if (!Number.isInteger(bin) || bin < 0 || bin >= LAUNCH_GUIDE_BIN_COUNT) return null;
	if (!face.cdf) return 1;
	const delta = face.cdf[bin + 1]! - face.cdf[bin]!;
	const multiplier = LAUNCH_GUIDE_BIN_COUNT * delta;
	if (!(multiplier > 0) || !Number.isFinite(multiplier)) return null;
	return multiplier;
}

type BoxDensityResult =
	| { readonly ok: true; readonly value: number }
	| { readonly ok: false; readonly reason: string };

function evaluateBoxDensityDistant(
	runtimeBox: RuntimeBox,
	origin: Vec3,
	omega: Vec3,
	basePdf: number,
): BoxDensityResult {
	const candidateResult = distantRuntimeCandidates(runtimeBox, omega);
	if (!candidateResult.ok) return { ok: false, reason: candidateResult.reason };
	const candidates = candidateResult.candidates;
	if (candidates.length === 0) return { ok: true, value: basePdf };
	let sum = 0;
	for (const candidate of candidates) {
		const face = candidate.face;
		const c = dot(face.normal, omega);
		const t = dot(face.normal, sub(origin, face.center)) / c;
		if (!(t > 0) || !Number.isFinite(t)) continue;
		const hit: Vec3 = [
			origin[0] - t * omega[0],
			origin[1] - t * omega[1],
			origin[2] - t * omega[2],
		];
		const coords = faceCoordinatesIfInside(
			runtimeBox.geometry.min,
			runtimeBox.geometry.max,
			face,
			hit,
		);
		if (!coords) continue;
		const bin = launchFaceBin(coords.s, coords.t);
		if (bin < 0) return { ok: false, reason: 'face-coordinate-bin-mismatch' };
		const multiplier = runtimeMultiplier(face, bin);
		if (multiplier === null) return { ok: false, reason: 'invalid-face-table-multiplier' };
		const contribution = (candidate.probability * multiplier) / (face.area * c);
		if (!Number.isFinite(contribution) || contribution < 0)
			return { ok: false, reason: 'invalid-face-contribution' };
		sum += contribution;
		if (!Number.isFinite(sum)) return { ok: false, reason: 'nonfinite-box-density' };
	}
	return { ok: true, value: sum };
}

function evaluateBoxDensityLocal(
	runtimeBox: RuntimeBox,
	origin: Vec3,
	direction: Vec3,
	basePdf: number,
): BoxDensityResult {
	const candidateResult = localRuntimeCandidates(runtimeBox, origin);
	if (!candidateResult.ok) return { ok: false, reason: candidateResult.reason };
	const candidates = candidateResult.candidates;
	if (candidates.length === 0) return { ok: true, value: basePdf };
	let sum = 0;
	for (const candidate of candidates) {
		const face = candidate.face;
		const h = dot(face.normal, sub(origin, face.center));
		const normalDot = dot(face.normal, direction);
		if (!(normalDot < 0) || !Number.isFinite(normalDot)) continue;
		const t = -h / normalDot;
		if (!(t > 0) || !Number.isFinite(t)) continue;
		const hit: Vec3 = [
			origin[0] + t * direction[0],
			origin[1] + t * direction[1],
			origin[2] + t * direction[2],
		];
		const coords = faceCoordinatesIfInside(
			runtimeBox.geometry.min,
			runtimeBox.geometry.max,
			face,
			hit,
		);
		if (!coords) continue;
		const bin = launchFaceBin(coords.s, coords.t);
		if (bin < 0) return { ok: false, reason: 'face-coordinate-bin-mismatch' };
		const multiplier = runtimeMultiplier(face, bin);
		if (multiplier === null) return { ok: false, reason: 'invalid-face-table-multiplier' };
		const contribution =
			(candidate.probability * multiplier * t * t) / (face.area * Math.abs(normalDot));
		if (!Number.isFinite(contribution) || contribution < 0)
			return { ok: false, reason: 'invalid-face-contribution' };
		sum += contribution;
		if (!Number.isFinite(sum)) return { ok: false, reason: 'nonfinite-box-density' };
	}
	return { ok: true, value: sum };
}

function validateMixtureCandidate(
	candidate: MixtureCandidate,
):
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	if (!isPlainObject(candidate))
		return {
			ok: false,
			reason: 'invalid-candidate',
			message: 'Mixture candidate must be a plain object.',
		};
	const origin = readVec(candidate.origin);
	if (!origin)
		return { ok: false, reason: 'invalid-candidate', message: 'Candidate origin must be finite.' };
	if (candidate.kind === 'distant') {
		const omega = readVec(candidate.omega);
		if (!omega || !isUnitVec(omega))
			return {
				ok: false,
				reason: 'invalid-candidate',
				message: 'Distant omega must be a finite unit vector.',
			};
		if (!isFiniteNumber(candidate.basePositionPdf) || candidate.basePositionPdf < 0)
			return {
				ok: false,
				reason: 'invalid-base-pdf',
				message: 'Base position PDF must be finite and nonnegative.',
			};
		return { ok: true };
	}
	if (candidate.kind === 'local') {
		const direction = readVec(candidate.direction);
		if (!direction || !isUnitVec(direction))
			return {
				ok: false,
				reason: 'invalid-candidate',
				message: 'Local direction must be a finite unit vector.',
			};
		if (!isFiniteNumber(candidate.baseDirectionPdf) || candidate.baseDirectionPdf < 0)
			return {
				ok: false,
				reason: 'invalid-base-pdf',
				message: 'Base direction PDF must be finite and nonnegative.',
			};
		return { ok: true };
	}
	return { ok: false, reason: 'invalid-candidate', message: 'Unknown mixture candidate kind.' };
}

function candidateOriginAndBasePdf(candidate: MixtureCandidate): {
	readonly origin: Vec3;
	readonly basePdf: number;
} {
	return {
		origin: readVec(candidate.origin) as Vec3,
		basePdf: candidate.kind === 'distant' ? candidate.basePositionPdf : candidate.baseDirectionPdf,
	};
}

export function createMixtureEvaluationCursor(
	guide: LaunchGuide,
	candidate: MixtureCandidate,
): MixtureCursorInitResult {
	if (!isRegisteredLaunchGuide(guide))
		return {
			ok: false,
			reason: 'unregistered-guide',
			message: 'Mixture evaluation requires a registered launch guide.',
		};
	const runtime = runtimeOf(guide);
	if (!runtime)
		return {
			ok: false,
			reason: 'unregistered-guide',
			message: 'Launch guide runtime is unavailable.',
		};
	const candidateCheck = validateMixtureCandidate(candidate);
	if (!candidateCheck.ok) return candidateCheck;
	const { origin, basePdf } = candidateOriginAndBasePdf(candidate);
	const targets = runtime.targets;
	if (targets === 0) {
		let doneResult: MixtureEvaluationResult | null = null;
		return {
			ok: true,
			cursor: {
				totalBoxes: 0,
				nextBox: 0,
				partialSum: basePdf,
				step(): MixtureEvaluationCursorStep {
					if (doneResult) return { done: true, result: doneResult };
					doneResult =
						basePdf > 0 && Number.isFinite(basePdf)
							? { ok: true, basePdf, mixturePdf: basePdf, boxDensities: Object.freeze([]) }
							: {
									ok: false,
									reason: basePdf === 0 ? 'nonpositive-mixture-pdf' : 'nonfinite-mixture-pdf',
									message: 'Base-only mixture PDF must be finite and positive.',
								};
					return { done: true, result: doneResult };
				},
			},
		};
	}
	const boxDensities = new Array<number>(targets).fill(0);
	let nextBox = 0;
	let boxSum = 0;
	let partialSum = basePdf * LAUNCH_GUIDE_BASE_SHARE;
	let finalResult: MixtureEvaluationResult | null = null;
	return {
		ok: true,
		cursor: {
			totalBoxes: targets,
			get nextBox() {
				return nextBox;
			},
			get partialSum() {
				return partialSum;
			},
			step(maxBoxes = 32): MixtureEvaluationCursorStep {
				if (finalResult) return { done: true, result: finalResult };
				const requested = Number.isFinite(maxBoxes) ? Math.floor(maxBoxes) : 32;
				const budget = Math.min(32, Math.max(1, requested));
				const end = Math.min(targets, nextBox + budget);
				for (; nextBox < end; nextBox++) {
					const box = runtime.boxes[nextBox]!;
					const densityResult =
						candidate.kind === 'distant'
							? evaluateBoxDensityDistant(box, origin, readVec(candidate.omega) as Vec3, basePdf)
							: evaluateBoxDensityLocal(box, origin, readVec(candidate.direction) as Vec3, basePdf);
					if (!densityResult.ok) {
						finalResult = {
							ok: false,
							reason: densityResult.reason,
							message: `Mixture box ${nextBox} evaluation failed: ${densityResult.reason}.`,
							boxIndex: nextBox,
						};
						return { done: true, result: finalResult };
					}
					boxDensities[nextBox] = densityResult.value;
					boxSum += densityResult.value;
					partialSum =
						basePdf * LAUNCH_GUIDE_BASE_SHARE + (LAUNCH_GUIDE_TARGET_SHARE / targets) * boxSum;
					if (!Number.isFinite(partialSum)) {
						finalResult = {
							ok: false,
							reason: 'nonfinite-mixture-pdf',
							message: 'Mixture PDF overflowed finite range.',
							boxIndex: nextBox,
						};
						return { done: true, result: finalResult };
					}
				}
				if (nextBox < targets) return { done: false, nextBox, partialSum };
				if (!(partialSum > 0)) {
					finalResult = {
						ok: false,
						reason: 'nonpositive-mixture-pdf',
						message: 'Sampled mixture PDF must be finite and positive.',
					};
				} else {
					finalResult = {
						ok: true,
						basePdf,
						mixturePdf: partialSum,
						boxDensities: Object.freeze(boxDensities.slice()),
					};
				}
				return { done: true, result: finalResult };
			},
		},
	};
}

export function evaluateMixturePdf(
	guide: LaunchGuide,
	candidate: MixtureCandidate,
): MixtureEvaluationResult {
	const init = createMixtureEvaluationCursor(guide, candidate);
	if (!init.ok) return { ok: false, reason: init.reason, message: init.message };
	let step = init.cursor.step(32);
	while (!step.done) step = init.cursor.step(32);
	return step.result;
}

// ---------------------------------------------------------------------------
// Guided launch sampling
// ---------------------------------------------------------------------------

type FailureResult = { readonly ok: false; readonly reason: string; readonly message: string };

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function validateGuidedBase(
	baseInput: unknown,
): { readonly ok: true; readonly base: GuidedLaunchBase } | FailureResult {
	if (!isPlainObject(baseInput))
		return { ok: false, reason: 'invalid-base', message: 'Launch base must be a plain object.' };
	const kind = baseInput.kind;
	if (kind !== 'distant' && kind !== 'local')
		return {
			ok: false,
			reason: 'invalid-base',
			message: 'Launch base kind must be distant or local.',
		};
	if (typeof baseInput.sampleBase !== 'function')
		return { ok: false, reason: 'invalid-base', message: 'Launch base must provide sampleBase.' };
	if (kind === 'distant') {
		if (typeof baseInput.evaluatePositionPdf !== 'function')
			return {
				ok: false,
				reason: 'invalid-base',
				message: 'Distant base must provide evaluatePositionPdf.',
			};
		const aperture = baseInput.aperture;
		if (!isPlainObject(aperture) || !readVec(aperture.center))
			return {
				ok: false,
				reason: 'invalid-base',
				message: 'Distant base requires an aperture center.',
			};
		if (!isFiniteNumber(aperture.radius) || !(aperture.radius > 0))
			return {
				ok: false,
				reason: 'invalid-base',
				message: 'Distant aperture radius must be positive and finite.',
			};
		if (!isFiniteNumber(aperture.launchDistance) || !(aperture.launchDistance > 0))
			return {
				ok: false,
				reason: 'invalid-base',
				message: 'Distant aperture launchDistance must be positive and finite.',
			};
		return { ok: true, base: baseInput as unknown as DistantGuideBase };
	}
	if (typeof baseInput.evaluateDirectionPdf !== 'function')
		return {
			ok: false,
			reason: 'invalid-base',
			message: 'Local base must provide evaluateDirectionPdf.',
		};
	return { ok: true, base: baseInput as unknown as LocalGuideBase };
}

function validateGuidedUniforms(
	input: unknown,
): { readonly ok: true; readonly uniforms: GuidedLaunchUniforms } | FailureResult {
	if (!isPlainObject(input))
		return { ok: false, reason: 'invalid-uniforms', message: 'Uniforms must be a plain object.' };
	const fields = ['pos1', 'pos2', 'dir1', 'dir2', 'choice', 'fallback'] as const;
	for (const field of fields) {
		const value = input[field];
		if (!isFiniteNumber(value) || value < 0 || value > 1)
			return {
				ok: false,
				reason: 'invalid-uniform',
				message: `Uniform ${field} must be finite and lie in [0, 1].`,
			};
	}
	const pos1 = input.pos1 as number;
	const pos2 = input.pos2 as number;
	const dir1 = input.dir1 as number;
	const dir2 = input.dir2 as number;
	const choice = input.choice as number;
	const fallback = input.fallback as number;
	if (!(choice < 1) || !(fallback < 1))
		return {
			ok: false,
			reason: 'invalid-uniform',
			message: 'Uniform choice and fallback must lie in [0, 1).',
		};
	return {
		ok: true,
		uniforms: Object.freeze({ pos1, pos2, dir1, dir2, choice, fallback }),
	};
}

function validateBaseSample(
	base: GuidedLaunchBase,
	sampleInput: unknown,
): { readonly ok: true; readonly sample: BaseLaunchSample } | FailureResult {
	if (!isPlainObject(sampleInput))
		return {
			ok: false,
			reason: 'invalid-base-sample',
			message: 'Base sampler must return a plain object.',
		};
	const origin = readVec(sampleInput.origin);
	const direction = readVec(sampleInput.direction);
	if (!origin || !direction || !isUnitVec(direction))
		return {
			ok: false,
			reason: 'invalid-base-sample',
			message: 'Base sample requires a finite origin and unit direction.',
		};
	const pdfPosition = sampleInput.pdfPosition;
	const pdfDirection = sampleInput.pdfDirection;
	const deltaPosition = sampleInput.deltaPosition;
	const deltaDirection = sampleInput.deltaDirection;
	if (
		!isFiniteNumber(pdfPosition) ||
		pdfPosition < 0 ||
		!isFiniteNumber(pdfDirection) ||
		pdfDirection < 0 ||
		typeof deltaPosition !== 'boolean' ||
		typeof deltaDirection !== 'boolean'
	)
		return {
			ok: false,
			reason: 'invalid-base-sample',
			message: 'Base sample PDFs and delta flags are invalid.',
		};
	if (base.kind === 'distant') {
		if (deltaPosition)
			return {
				ok: false,
				reason: 'unsupported-delta-measure',
				message: 'Distant guidance requires a non-delta launch position measure.',
			};
		if (!(pdfPosition > 0))
			return {
				ok: false,
				reason: 'nonpositive-base-pdf',
				message: 'Sampled distant base position density must be positive.',
			};
		if (deltaDirection) {
			if (Math.abs(pdfDirection - 1) > 1e-12)
				return {
					ok: false,
					reason: 'invalid-delta-direction-mass',
					message: 'A delta direction measure must carry unit mass one.',
				};
		} else if (!(pdfDirection > 0)) {
			return {
				ok: false,
				reason: 'nonpositive-base-pdf',
				message: 'Sampled distant base direction density must be positive.',
			};
		}
	} else {
		if (deltaDirection)
			return {
				ok: false,
				reason: 'unsupported-delta-measure',
				message: 'Local guidance requires a non-delta direction measure.',
			};
		if (!(pdfDirection > 0))
			return {
				ok: false,
				reason: 'nonpositive-base-pdf',
				message: 'Sampled local base direction density must be positive.',
			};
		if (deltaPosition) {
			if (Math.abs(pdfPosition - 1) > 1e-12)
				return {
					ok: false,
					reason: 'invalid-delta-position-mass',
					message: 'A delta position measure must carry unit mass one.',
				};
		} else if (!(pdfPosition > 0)) {
			return {
				ok: false,
				reason: 'nonpositive-base-pdf',
				message: 'Sampled local base position density must be positive.',
			};
		}
	}
	return {
		ok: true,
		sample: {
			origin,
			direction,
			pdfPosition,
			pdfDirection,
			deltaPosition,
			deltaDirection,
		},
	};
}

function evaluateBasePosition(base: DistantGuideBase, omega: Vec3, origin: Vec3) {
	try {
		const value = base.evaluatePositionPdf(omega, origin);
		if (!isFiniteNumber(value) || value < 0)
			return {
				ok: false as const,
				reason: 'invalid-base-pdf',
				message: 'Base position PDF must be finite and nonnegative.',
			};
		return { ok: true as const, value };
	} catch (err) {
		return {
			ok: false as const,
			reason: 'base-evaluator-error',
			message: `Base position PDF evaluator failed: ${errorText(err)}`,
		};
	}
}

function evaluateBaseDirection(base: LocalGuideBase, origin: Vec3, direction: Vec3) {
	try {
		const value = base.evaluateDirectionPdf(origin, direction);
		if (!isFiniteNumber(value) || value < 0)
			return {
				ok: false as const,
				reason: 'invalid-base-pdf',
				message: 'Base direction PDF must be finite and nonnegative.',
			};
		return { ok: true as const, value };
	} catch (err) {
		return {
			ok: false as const,
			reason: 'base-evaluator-error',
			message: `Base direction PDF evaluator failed: ${errorText(err)}`,
		};
	}
}

function selectInternalCandidate(
	candidates: readonly InternalFaceCandidate[],
	r: number,
): InternalFaceCandidate | null {
	if (!Number.isFinite(r) || r < 0 || r >= 1) return null;
	let cumulative = 0;
	for (const candidate of candidates) {
		cumulative += candidate.probability;
		if (r < cumulative) return candidate;
	}
	return candidates[candidates.length - 1] ?? null;
}

export function createGuidedLaunchCursor(input: GuidedLaunchRequest): GuidedLaunchCursorInitResult {
	if (!isPlainObject(input))
		return {
			ok: false,
			reason: 'invalid-request',
			message: 'Guided launch request must be a plain object.',
		};
	const guide = input.guide;
	if (!isRegisteredLaunchGuide(guide))
		return {
			ok: false,
			reason: 'unregistered-guide',
			message: 'Guided launch requires a registered launch guide.',
		};
	const runtime = runtimeOf(guide);
	if (!runtime)
		return {
			ok: false,
			reason: 'unregistered-guide',
			message: 'Launch guide runtime is unavailable.',
		};
	const baseResult = validateGuidedBase(input.base);
	if (!baseResult.ok) return baseResult;
	const base = baseResult.base;
	const uniformResult = validateGuidedUniforms(input.uniforms);
	if (!uniformResult.ok) return uniformResult;
	const uniforms = uniformResult.uniforms;
	let baseSampleRaw: BaseLaunchSample;
	try {
		baseSampleRaw = base.sampleBase(uniforms);
	} catch (err) {
		return {
			ok: false,
			reason: 'base-sampler-error',
			message: `Base sampler failed: ${errorText(err)}`,
		};
	}
	const sampleResult = validateBaseSample(base, baseSampleRaw);
	if (!sampleResult.ok) return sampleResult;
	const baseSample = sampleResult.sample;
	const originBase = baseSample.origin;
	const directionBase = baseSample.direction;
	const omegaBase: Vec3 | null = base.kind === 'distant' ? negate(directionBase) : null;
	let basePdfBase: number;
	if (base.kind === 'distant') {
		const evaluated = evaluateBasePosition(base, omegaBase as Vec3, originBase);
		if (!evaluated.ok) return evaluated;
		basePdfBase = evaluated.value;
	} else {
		const evaluated = evaluateBaseDirection(base, originBase, directionBase);
		if (!evaluated.ok) return evaluated;
		basePdfBase = evaluated.value;
	}
	const targets = runtime.targets;
	const baseCandidate = (): MixtureCandidate =>
		base.kind === 'distant'
			? {
					kind: 'distant',
					origin: originBase,
					omega: omegaBase as Vec3,
					basePositionPdf: basePdfBase,
				}
			: {
					kind: 'local',
					origin: originBase,
					direction: directionBase,
					baseDirectionPdf: basePdfBase,
				};
	let candidate: MixtureCandidate = baseCandidate();
	let selectedTarget = -1;
	let selectedFace = -1;
	let selectedBin = -1;
	let basePdfAtCandidate = basePdfBase;
	if (targets === 0 || uniforms.fallback < LAUNCH_GUIDE_BASE_SHARE) {
		if (!(basePdfBase > 0))
			return {
				ok: false,
				reason: 'nonpositive-base-pdf',
				message: 'Sampled base branch density must be positive.',
			};
	} else {
		const scaled =
			(targets * (uniforms.fallback - LAUNCH_GUIDE_BASE_SHARE)) / LAUNCH_GUIDE_TARGET_SHARE;
		let boxIndex = Math.floor(scaled);
		if (!Number.isFinite(scaled) || boxIndex < 0) boxIndex = 0;
		if (boxIndex >= targets) boxIndex = targets - 1;
		let faceFraction = scaled - boxIndex;
		if (!Number.isFinite(faceFraction) || faceFraction < 0) faceFraction = 0;
		if (faceFraction >= 1) faceFraction = 1 - HALF_PRNG_STEP;
		const runtimeBox = runtime.boxes[boxIndex]!;
		const candidateResult =
			base.kind === 'distant'
				? distantRuntimeCandidates(runtimeBox, omegaBase as Vec3)
				: localRuntimeCandidates(runtimeBox, originBase);
		if (!candidateResult.ok)
			return {
				ok: false,
				reason: candidateResult.reason,
				message: `Target box ${boxIndex} failed face weighting.`,
			};
		if (candidateResult.candidates.length === 0) {
			if (!(basePdfBase > 0))
				return {
					ok: false,
					reason: 'nonpositive-base-pdf',
					message: 'Degenerate target base branch density must be positive.',
				};
			candidate = baseCandidate();
			basePdfAtCandidate = basePdfBase;
		} else {
			const selectedFaceCandidate = selectInternalCandidate(
				candidateResult.candidates,
				faceFraction,
			);
			if (!selectedFaceCandidate)
				return {
					ok: false,
					reason: 'face-selection-failed',
					message: 'Inverse face selection failed on a valid candidate list.',
				};
			const guideBox = runtimeBox.geometry;
			const face = selectedFaceCandidate.face;
			const table = guideBox.tables[selectedFaceCandidate.slot]!;
			const pairFirst = base.kind === 'distant' ? uniforms.pos1 : uniforms.dir1;
			const pairSecond = base.kind === 'distant' ? uniforms.pos2 : uniforms.dir2;
			const coordinateResult = drawLaunchFaceCoordinates(table, pairFirst, pairSecond);
			if (!coordinateResult.ok) {
				const firstIssue = coordinateResult.issues[0];
				return {
					ok: false,
					reason: firstIssue?.code ?? 'face-coordinate-failed',
					message: firstIssue?.message ?? 'Face coordinate sampling failed.',
				};
			}
			const { s, t, bin } = coordinateResult.value;
			const y = launchFacePoint(guideBox, face, s, t);
			if (!y)
				return {
					ok: false,
					reason: 'degenerate-face-sample',
					message: 'Face point reconstruction failed.',
				};
			if (base.kind === 'distant') {
				const omega = omegaBase as Vec3;
				const aperture = base.aperture;
				const planeCenter: Vec3 = [
					aperture.center[0] + omega[0] * aperture.launchDistance,
					aperture.center[1] + omega[1] * aperture.launchDistance,
					aperture.center[2] + omega[2] * aperture.launchDistance,
				];
				const offsetAlong = dot(sub(y, aperture.center), omega);
				const originTarget: Vec3 = [
					y[0] + omega[0] * (aperture.launchDistance - offsetAlong),
					y[1] + omega[1] * (aperture.launchDistance - offsetAlong),
					y[2] + omega[2] * (aperture.launchDistance - offsetAlong),
				];
				if (!originTarget.every(Number.isFinite))
					return {
						ok: false,
						reason: 'nonfinite-target-projection',
						message: 'Projected distant target origin is nonfinite.',
					};
				const planeOffset = sub(originTarget, planeCenter);
				const perpendicular = sub(planeOffset, scaleVec(omega, dot(planeOffset, omega)));
				const radial = length(perpendicular);
				if (
					!Number.isFinite(radial) ||
					radial > aperture.radius + UNIT_TOLERANCE * Math.max(1, aperture.radius)
				)
					return {
						ok: false,
						reason: 'target-outside-certified-disc',
						message: 'Projected target origin lies outside the certified aperture disc.',
					};
				const c = dot(face.normal, omega);
				const tBack = dot(face.normal, sub(originTarget, face.center)) / c;
				if (!(tBack > 0) || !Number.isFinite(tBack))
					return {
						ok: false,
						reason: 'target-round-trip-inconsistent',
						message: 'Projected target origin does not intersect its selected front face.',
					};
				const hitBack = sub(originTarget, scaleVec(omega, tBack));
				const magnitude = Math.max(
					1,
					Math.abs(y[0]),
					Math.abs(y[1]),
					Math.abs(y[2]),
					Math.abs(hitBack[0]),
					Math.abs(hitBack[1]),
					Math.abs(hitBack[2]),
				);
				if (!(length(sub(hitBack, y)) <= TARGET_ROUND_TRIP_TOLERANCE * magnitude))
					return {
						ok: false,
						reason: 'target-round-trip-inconsistent',
						message: 'Projected target ray did not return to the sampled face point.',
					};
				const coordsBack = faceCoordinatesIfInside(guideBox.min, guideBox.max, face, hitBack);
				if (!coordsBack || launchFaceBin(coordsBack.s, coordsBack.t) !== bin)
					return {
						ok: false,
						reason: 'target-round-trip-inconsistent',
						message: 'Projected target round trip disagreed with the selected bin.',
					};
				const evaluated = evaluateBasePosition(base, omega, originTarget);
				if (!evaluated.ok) return evaluated;
				basePdfAtCandidate = evaluated.value;
				if (!(basePdfAtCandidate > 0))
					return {
						ok: false,
						reason: 'nonpositive-base-pdf',
						message: 'Guided distant origin lies outside the base disc support.',
					};
				candidate = {
					kind: 'distant',
					origin: originTarget,
					omega,
					basePositionPdf: basePdfAtCandidate,
				};
				selectedTarget = boxIndex;
				selectedFace = selectedFaceCandidate.slot;
				selectedBin = bin;
			} else {
				const delta = sub(y, originBase);
				const distance = length(delta);
				if (!(distance > 0) || !Number.isFinite(distance))
					return {
						ok: false,
						reason: 'degenerate-face-sample',
						message: 'Local target face point coincides with its base origin.',
					};
				const directionTarget = scaleVec(delta, 1 / distance);
				const normalDot = dot(face.normal, directionTarget);
				const height = dot(face.normal, sub(originBase, face.center));
				if (!(normalDot < 0) || !(height > LOCAL_MIN_HEIGHT_M))
					return {
						ok: false,
						reason: 'target-round-trip-inconsistent',
						message: 'Local target direction is not front-facing toward the selected face.',
					};
				const tBack = -height / normalDot;
				if (
					!(tBack > 0) ||
					!Number.isFinite(tBack) ||
					Math.abs(tBack - distance) > TARGET_ROUND_TRIP_TOLERANCE * Math.max(1, distance)
				)
					return {
						ok: false,
						reason: 'target-round-trip-inconsistent',
						message: 'Local target distance disagreed with its face plane intersection.',
					};
				const hitBack: Vec3 = [
					originBase[0] + tBack * directionTarget[0],
					originBase[1] + tBack * directionTarget[1],
					originBase[2] + tBack * directionTarget[2],
				];
				const magnitude = Math.max(
					1,
					Math.abs(y[0]),
					Math.abs(y[1]),
					Math.abs(y[2]),
					Math.abs(hitBack[0]),
					Math.abs(hitBack[1]),
					Math.abs(hitBack[2]),
				);
				if (!(length(sub(hitBack, y)) <= TARGET_ROUND_TRIP_TOLERANCE * magnitude))
					return {
						ok: false,
						reason: 'target-round-trip-inconsistent',
						message: 'Local target ray did not return to the sampled face point.',
					};
				const coordsBack = faceCoordinatesIfInside(guideBox.min, guideBox.max, face, hitBack);
				if (!coordsBack || launchFaceBin(coordsBack.s, coordsBack.t) !== bin)
					return {
						ok: false,
						reason: 'target-round-trip-inconsistent',
						message: 'Local target round trip disagreed with the selected bin.',
					};
				const evaluated = evaluateBaseDirection(base, originBase, directionTarget);
				if (!evaluated.ok) return evaluated;
				basePdfAtCandidate = evaluated.value;
				candidate = {
					kind: 'local',
					origin: originBase,
					direction: directionTarget,
					baseDirectionPdf: basePdfAtCandidate,
				};
				selectedTarget = boxIndex;
				selectedFace = selectedFaceCandidate.slot;
				selectedBin = bin;
			}
		}
	}
	const mixtureInit = createMixtureEvaluationCursor(guide, candidate);
	if (!mixtureInit.ok) return mixtureInit;
	const mixtureCursor = mixtureInit.cursor;
	let finalResult: GuidedLaunchResult | null = null;
	const selected = Object.freeze({ target: selectedTarget, face: selectedFace, bin: selectedBin });
	return {
		ok: true,
		cursor: {
			uniforms,
			totalBoxes: mixtureCursor.totalBoxes,
			get nextBox() {
				return mixtureCursor.nextBox;
			},
			get partialSum() {
				return mixtureCursor.partialSum;
			},
			selected,
			step(maxBoxes = 32): GuidedLaunchCursorStep {
				if (finalResult) return { done: true, result: finalResult };
				const step = mixtureCursor.step(maxBoxes);
				if (!step.done) return step;
				const mixture = step.result;
				if (!mixture.ok) {
					finalResult = { ok: false, reason: mixture.reason, message: mixture.message };
					return { done: true, result: finalResult };
				}
				const trace: LaunchTrace = {
					target: selectedTarget,
					face: selectedFace,
					bin: selectedBin,
					basePdf: mixture.basePdf,
					mixturePdf: mixture.mixturePdf,
				};
				if (base.kind === 'distant') {
					finalResult = {
						ok: true,
						origin: candidateOriginAndBasePdf(candidate).origin,
						direction: directionBase,
						pdfPosition: mixture.mixturePdf,
						pdfDirection: baseSample.pdfDirection,
						deltaPosition: false,
						deltaDirection: baseSample.deltaDirection,
						trace,
					};
				} else {
					const localDirection = candidate.kind === 'local' ? candidate.direction : directionBase;
					finalResult = {
						ok: true,
						origin: originBase,
						direction: localDirection,
						pdfPosition: baseSample.pdfPosition,
						pdfDirection: mixture.mixturePdf,
						deltaPosition: baseSample.deltaPosition,
						deltaDirection: false,
						trace,
					};
				}
				return { done: true, result: finalResult };
			},
		},
	};
}

export function sampleGuidedLaunch(input: GuidedLaunchRequest): GuidedLaunchResult {
	const init = createGuidedLaunchCursor(input);
	if (!init.ok) return { ok: false, reason: init.reason, message: init.message };
	let step = init.cursor.step(32);
	while (!step.done) step = init.cursor.step(32);
	return step.result;
}

// ---------------------------------------------------------------------------
// Discovery evidence and receiver feedback
// ---------------------------------------------------------------------------

export function discoveryWaveIntervalsFromDiagnostics(
	diagnostics: readonly DiscoveryWaveDiagnostic[],
): readonly DiscoveryWaveInterval[] {
	const intervals = diagnostics.map((entry) => ({
		wave: entry.wave,
		firstOrdinal: entry.firstOrdinal,
		count: entry.count,
	}));
	return freezeContract(intervals);
}

export function createDiscoveryEvidenceCollector(input: {
	readonly boxes: readonly LaunchBoxGeometry[];
}): ValidationResult<DiscoveryEvidenceCollector> {
	const normalized = normalizeLaunchBoxGeometries(input?.boxes ?? []);
	if (!normalized.ok) return normalized;
	const boxes = normalized.value;
	if (boxes.length === 0)
		return {
			ok: false,
			issues: [
				issue(
					'$.boxes',
					'empty-discovery-targets',
					'Discovery evidence requires at least one target box.',
				),
			],
		};
	const faceCounts: number[] = [];
	for (const geometry of boxes) {
		const derived = deriveLaunchBoxFaces(geometry);
		if (!derived.ok) return { ok: false, issues: derived.issues };
		faceCounts.push(derived.value.length);
	}
	const weights: number[][][] = boxes.map((_, boxIndex) => {
		const faces: number[][] = [];
		for (let faceIndex = 0; faceIndex < faceCounts[boxIndex]!; faceIndex++)
			faces.push(new Array<number>(LAUNCH_GUIDE_BIN_COUNT).fill(0));
		return faces;
	});
	const rootSquares: number[][] = boxes.map((_, boxIndex) =>
		new Array<number>(faceCounts[boxIndex]!).fill(0),
	);
	const diagnostics: DiscoveryWaveDiagnostic[] = [];
	const seenWaves = new Set<number>();
	let previousWave = -1;
	let sealed = false;
	let sealedSnapshot: {
		readonly evidence: readonly (readonly FaceBinDiscoveryEvidence[])[];
		readonly diagnostics: readonly DiscoveryWaveDiagnostic[];
	} | null = null;

	const snapshotEvidence = (): readonly (readonly FaceBinDiscoveryEvidence[])[] => {
		const evidence = boxes.map((_, boxIndex) => {
			const perFace: FaceBinDiscoveryEvidence[] = [];
			for (let faceIndex = 0; faceIndex < faceCounts[boxIndex]!; faceIndex++) {
				perFace.push({
					weights: [...weights[boxIndex]![faceIndex]!],
					rootSquaredSum: rootSquares[boxIndex]![faceIndex]!,
				});
			}
			return perFace;
		});
		return freezeContract(evidence);
	};

	const collector: DiscoveryEvidenceCollector = {
		boxes,
		targets: boxes.length,
		faceCounts: Object.freeze([...faceCounts]),
		addWave(rootsInput) {
			return drainSteps(collector.addWaveSteps(rootsInput));
		},
		*addWaveSteps(rootsInput) {
			if (sealed)
				return { ok: false, reason: 'collector-sealed', message: 'Discovery collector is sealed.' };
			if (!Array.isArray(rootsInput) || rootsInput.length === 0)
				return {
					ok: false,
					reason: 'empty-discovery-wave',
					message: 'Discovery wave needs roots.',
				};
			interface ParsedRoot {
				readonly wave: number;
				readonly ordinal: number;
				readonly observations: readonly {
					readonly quadrantId: string;
					readonly rankingScalar: number;
				}[];
				readonly targetBranch: boolean;
				readonly target: number;
				readonly face: number;
				readonly bin: number;
				readonly mixtureWeight: number;
			}
			const parsed: ParsedRoot[] = [];
			let wave = -1;
			for (let index = 0; index < rootsInput.length; index++) {
				if (index % GUIDE_ROOTS_PER_PAUSE === 0) yield;
				const raw = rootsInput[index];
				const base = `$.roots[${index}]`;
				if (!isPlainObject(raw))
					return {
						ok: false,
						reason: 'invalid-discovery-root',
						message: `${base} must be a plain object.`,
					};
				const rootWave = raw.wave;
				const ordinal = raw.ordinal;
				const rootId = raw.rootId;
				const observations = raw.observations;
				const targetBranch = raw.targetBranch;
				const target = raw.target;
				const face = raw.face;
				const bin = raw.bin;
				const mixtureWeight = raw.mixtureWeight;
				if (!Number.isSafeInteger(rootWave) || (rootWave as number) < 0)
					return {
						ok: false,
						reason: 'invalid-discovery-root',
						message: `${base}.wave must be a nonnegative integer.`,
					};
				const parsedWave = rootWave as number;
				if (index === 0) wave = parsedWave;
				else if (parsedWave !== wave)
					return {
						ok: false,
						reason: 'mixed-discovery-waves',
						message: `${base}.wave must equal the wave of the batch.`,
					};
				if (!Number.isSafeInteger(ordinal) || (ordinal as number) < 0)
					return {
						ok: false,
						reason: 'invalid-discovery-root',
						message: `${base}.ordinal must be a nonnegative integer.`,
					};
				if (typeof rootId !== 'string' || rootId.length === 0)
					return {
						ok: false,
						reason: 'invalid-discovery-root',
						message: `${base}.rootId must be nonempty.`,
					};
				if (typeof targetBranch !== 'boolean')
					return {
						ok: false,
						reason: 'invalid-discovery-root',
						message: `${base}.targetBranch must be boolean.`,
					};
				if (!isFiniteNumber(mixtureWeight) || mixtureWeight < 0)
					return {
						ok: false,
						reason: 'invalid-mixture-weight',
						message: `${base}.mixtureWeight must be finite and nonnegative.`,
					};
				if (
					!Number.isSafeInteger(target) ||
					!Number.isSafeInteger(face) ||
					!Number.isSafeInteger(bin)
				)
					return {
						ok: false,
						reason: 'invalid-discovery-root',
						message: `${base} target/face/bin must be integers.`,
					};
				const parsedTarget = target as number;
				const parsedFace = face as number;
				const parsedBin = bin as number;
				if (targetBranch) {
					if (parsedTarget < 0 || parsedTarget >= boxes.length)
						return {
							ok: false,
							reason: 'invalid-discovery-root',
							message: `${base}.target is outside the canonical box set.`,
						};
					if (parsedFace < 0 || parsedFace >= faceCounts[parsedTarget]!)
						return {
							ok: false,
							reason: 'invalid-discovery-root',
							message: `${base}.face is outside the target box faces.`,
						};
					if (parsedBin < 0 || parsedBin >= LAUNCH_GUIDE_BIN_COUNT)
						return {
							ok: false,
							reason: 'invalid-discovery-root',
							message: `${base}.bin is outside 0..63.`,
						};
				}
				if (!Array.isArray(observations))
					return {
						ok: false,
						reason: 'invalid-discovery-root',
						message: `${base}.observations must be an array.`,
					};
				const parsedObservations: { quadrantId: string; rankingScalar: number }[] = [];
				for (let obsIndex = 0; obsIndex < observations.length; obsIndex++) {
					const obs = observations[obsIndex];
					if (!isPlainObject(obs))
						return {
							ok: false,
							reason: 'invalid-discovery-observation',
							message: `${base}.observations[${obsIndex}] must be a plain object.`,
						};
					if (typeof obs.quadrantId !== 'string' || obs.quadrantId.length === 0)
						return {
							ok: false,
							reason: 'invalid-discovery-observation',
							message: `${base}.observations[${obsIndex}].quadrantId must be nonempty.`,
						};
					if (!isFiniteNumber(obs.rankingScalar) || obs.rankingScalar < 0)
						return {
							ok: false,
							reason: 'invalid-ranking-scalar',
							message: `${base}.observations[${obsIndex}].rankingScalar must be finite and nonnegative.`,
						};
					parsedObservations.push({ quadrantId: obs.quadrantId, rankingScalar: obs.rankingScalar });
				}
				parsed.push({
					wave: parsedWave,
					ordinal: ordinal as number,
					observations: parsedObservations,
					targetBranch,
					target: parsedTarget,
					face: parsedFace,
					bin: parsedBin,
					mixtureWeight,
				});
			}
			if (seenWaves.has(wave))
				return {
					ok: false,
					reason: 'duplicate-discovery-wave',
					message: `Discovery wave ${wave} was already recorded.`,
				};
			if (wave <= previousWave)
				return {
					ok: false,
					reason: 'out-of-order-discovery-wave',
					message: 'Discovery waves must be added in increasing wave order.',
				};
			parsed.sort((a, b) => a.ordinal - b.ordinal);
			const firstOrdinal = parsed[0]!.ordinal;
			for (let index = 0; index < parsed.length; index++) {
				if (parsed[index]!.ordinal !== firstOrdinal + index)
					return {
						ok: false,
						reason: 'noncontiguous-wave-ordinals',
						message:
							'Discovery wave ordinals must be unique and contiguous from their first ordinal.',
					};
			}
			const count = parsed.length;
			const firstHalfCount = Math.floor(count / 2);
			const quadrantTotals = new Map<string, number>();
			let waveTotal = 0;
			for (let index = 0; index < firstHalfCount; index++) {
				if (index % GUIDE_ROOTS_PER_PAUSE === 0) yield;
				const root = parsed[index]!;
				for (const obs of root.observations) {
					if (!(obs.rankingScalar > 0)) continue;
					waveTotal += obs.rankingScalar;
					if (!Number.isFinite(waveTotal))
						return {
							ok: false,
							reason: 'nonfinite-discovery-total',
							message: 'First-half discovery score total overflowed.',
						};
					quadrantTotals.set(
						obs.quadrantId,
						(quadrantTotals.get(obs.quadrantId) ?? 0) + obs.rankingScalar,
					);
				}
			}
			const flagged = new Set<string>();
			if (waveTotal > 0) {
				for (const [quadrantId, total] of quadrantTotals) {
					if (!Number.isFinite(total)) continue;
					if (total > 0 && total * 64 >= waveTotal) flagged.add(quadrantId);
				}
			}
			const weightDeltas = new Map<number, number>();
			const squareDeltas = new Map<number, number>();
			let accumulatedRoots = 0;
			let accumulatedWeightSum = 0;
			for (let index = firstHalfCount; index < count; index++) {
				if (index % GUIDE_ROOTS_PER_PAUSE === 0) yield;
				const root = parsed[index]!;
				if (!root.targetBranch) continue;
				let scalarSum = 0;
				for (const obs of root.observations) {
					const scalar = obs.rankingScalar * (flagged.has(obs.quadrantId) ? 4 : 1);
					scalarSum += scalar;
					if (!Number.isFinite(scalarSum))
						return {
							ok: false,
							reason: 'nonfinite-discovery-weight',
							message: 'Root discovery weight overflowed.',
						};
				}
				const rootWeight = root.mixtureWeight * scalarSum;
				if (!Number.isFinite(rootWeight) || rootWeight < 0)
					return {
						ok: false,
						reason: 'nonfinite-discovery-weight',
						message: 'Root receiver feedback weight is invalid.',
					};
				const binKey =
					(root.target * LAUNCH_GUIDE_FACE_SLOTS_MAX + root.face) * LAUNCH_GUIDE_BIN_COUNT +
					root.bin;
				const faceKey = root.target * LAUNCH_GUIDE_FACE_SLOTS_MAX + root.face;
				const previousWeight = weightDeltas.get(binKey) ?? 0;
				const nextWeight = previousWeight + rootWeight;
				const previousSquare = squareDeltas.get(faceKey) ?? 0;
				const nextSquare = previousSquare + rootWeight * rootWeight;
				if (!Number.isFinite(nextWeight) || !Number.isFinite(nextSquare))
					return {
						ok: false,
						reason: 'nonfinite-discovery-weight',
						message: 'Accumulated discovery feedback weight overflowed.',
					};
				weightDeltas.set(binKey, nextWeight);
				squareDeltas.set(faceKey, nextSquare);
				accumulatedRoots += 1;
				accumulatedWeightSum += rootWeight;
				if (!Number.isFinite(accumulatedWeightSum))
					return {
						ok: false,
						reason: 'nonfinite-discovery-weight',
						message: 'Accumulated wave feedback weight overflowed.',
					};
			}
			if (sealed || seenWaves.has(wave) || wave <= previousWave)
				return {
					ok: false,
					reason: 'out-of-order-discovery-wave',
					message: 'The collector changed while this wave was paused.',
				};
			for (const [binKey, delta] of weightDeltas) {
				const bin = binKey % LAUNCH_GUIDE_BIN_COUNT;
				const faceCombined = Math.floor(binKey / LAUNCH_GUIDE_BIN_COUNT);
				const face = faceCombined % LAUNCH_GUIDE_FACE_SLOTS_MAX;
				const targetBox = Math.floor(faceCombined / LAUNCH_GUIDE_FACE_SLOTS_MAX);
				const next = weights[targetBox]![face]![bin]! + delta;
				if (!Number.isFinite(next))
					return {
						ok: false,
						reason: 'nonfinite-discovery-weight',
						message: 'Stored discovery bin sum overflowed.',
					};
			}
			for (const [faceKey, delta] of squareDeltas) {
				const face = faceKey % LAUNCH_GUIDE_FACE_SLOTS_MAX;
				const targetBox = Math.floor(faceKey / LAUNCH_GUIDE_FACE_SLOTS_MAX);
				const next = rootSquares[targetBox]![face]! + delta;
				if (!Number.isFinite(next))
					return {
						ok: false,
						reason: 'nonfinite-discovery-weight',
						message: 'Stored discovery root-square sum overflowed.',
					};
			}
			for (const [binKey, delta] of weightDeltas) {
				const bin = binKey % LAUNCH_GUIDE_BIN_COUNT;
				const faceCombined = Math.floor(binKey / LAUNCH_GUIDE_BIN_COUNT);
				const face = faceCombined % LAUNCH_GUIDE_FACE_SLOTS_MAX;
				const targetBox = Math.floor(faceCombined / LAUNCH_GUIDE_FACE_SLOTS_MAX);
				weights[targetBox]![face]![bin] = weights[targetBox]![face]![bin]! + delta;
			}
			for (const [faceKey, delta] of squareDeltas) {
				const face = faceKey % LAUNCH_GUIDE_FACE_SLOTS_MAX;
				const targetBox = Math.floor(faceKey / LAUNCH_GUIDE_FACE_SLOTS_MAX);
				rootSquares[targetBox]![face] = rootSquares[targetBox]![face]! + delta;
			}
			const flaggedSorted = [...flagged].sort(compareCodeUnits);
			const diagnostic: DiscoveryWaveDiagnostic = freezeContract({
				wave,
				firstOrdinal,
				count,
				firstHalfCount,
				secondHalfCount: count - firstHalfCount,
				totalPositiveFirstHalf: waveTotal,
				flaggedQuadrants: flaggedSorted,
				accumulatedRoots,
				accumulatedWeightSum,
			});
			seenWaves.add(wave);
			previousWave = wave;
			diagnostics.push(diagnostic);
			return { ok: true, diagnostic };
		},
		getEvidence() {
			return sealedSnapshot?.evidence ?? snapshotEvidence();
		},
		getDiagnostics() {
			return sealedSnapshot?.diagnostics ?? freezeContract([...diagnostics]);
		},
		isSealed() {
			return sealed;
		},
		seal() {
			if (sealedSnapshot) return { ok: true, value: sealedSnapshot };
			sealed = true;
			sealedSnapshot = freezeContract({
				evidence: boxes.map((_, boxIndex) => {
					const perFace: FaceBinDiscoveryEvidence[] = [];
					for (let faceIndex = 0; faceIndex < faceCounts[boxIndex]!; faceIndex++) {
						perFace.push({
							weights: [...weights[boxIndex]![faceIndex]!],
							rootSquaredSum: rootSquares[boxIndex]![faceIndex]!,
						});
					}
					return perFace;
				}),
				diagnostics,
			});
			return { ok: true, value: sealedSnapshot };
		},
	};
	return { ok: true, value: collector };
}
