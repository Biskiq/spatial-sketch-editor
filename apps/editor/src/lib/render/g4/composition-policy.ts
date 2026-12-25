/**
 * G4 Stage 3c · composition policy and exclusive pixel ownership.
 *
 * One producer writes each pixel: a pixel G3 owns is replaced whole by the
 * tile (ordinary path radiance plus, when bound, the Stage 3b eye sample);
 * every other pixel keeps the raster and D1's settled diffuse suffix. The
 * linear terms stay separate (`ordinary`, `retainedQ`, `explicitU`,
 * `combined`) so attribution is physical and independent of grading, X1
 * marks and the presentation shoulder.
 *
 * Fog belongs to the path integrators: both `tracePathSample` and
 * `traceEyePathSample` already apply it along their own segments. Composition
 * never multiplies transmittance again. Every omission, refusal, provisional
 * diagnostic and dispersive RGB-boundary suffix has an explicit label and a
 * `qualified` flag; no coverage is claimed by default.
 */
import type { Rgb } from '../diffuse/types';
import type { EyePathSample } from './eye-transport';
import {
	projectDisplayNonNegative,
	type NonNegativeDisplayProjection,
} from './spectral-projection';

export const COMPOSITION_POLICY_VERSION = 'g4-composition-policy/v1' as const;
export const ADDITIVE_TOLERANCE = 1e-12;

/** Fog is applied once inside each path integrator; composition adds no factor. */
export const COMPOSITION_FOG_POLICY = Object.freeze({
	appliedBy: 'path-integrator',
	atComposition: 'identity',
	perTermFactor: 1,
});

export type CausticLinearTerm = 'ordinary' | 'retainedQ' | 'explicitU';
export type CausticLinearChannels = {
	readonly ordinary: Rgb;
	readonly retainedQ: Rgb;
	readonly explicitU: Rgb;
	readonly combined: Rgb;
};

export type AdditiveChannelCheck = {
	readonly ok: boolean;
	readonly maxError: number;
};

const zero = (): Rgb => [0, 0, 0];
const copy = (rgb: readonly number[]): Rgb => [rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0];
const sum3 = (a: Rgb, b: Rgb, c: Rgb): Rgb => [
	a[0] + b[0] + c[0],
	a[1] + b[1] + c[1],
	a[2] + b[2] + c[2],
];

function maxComponentError(channels: CausticLinearChannels): number {
	let error = 0;
	for (let i = 0; i < 3; i++) {
		const lhs = channels.ordinary[i]! + channels.retainedQ[i]! + channels.explicitU[i]!;
		error = Math.max(error, Math.abs(lhs - channels.combined[i]!));
		if (
			![
				channels.ordinary[i],
				channels.retainedQ[i],
				channels.explicitU[i],
				channels.combined[i],
			].every(Number.isFinite)
		)
			return Number.POSITIVE_INFINITY;
	}
	return error;
}

/** `ordinary + retainedQ + explicitU === combined` per channel within `tolerance`. */
export function checkAdditiveChannels(
	channels: CausticLinearChannels,
	tolerance = ADDITIVE_TOLERANCE,
): AdditiveChannelCheck {
	const maxError = maxComponentError(channels);
	return {
		ok: Number.isFinite(tolerance) && tolerance >= 0 && maxError <= tolerance,
		maxError,
	};
}

export type CausticCoverage = {
	readonly noD1: boolean;
	readonly closureMiss: boolean;
	readonly g3OnlyFallback: boolean;
	readonly noG4: boolean;
	readonly refusedPath: boolean;
	readonly provisionalQDiagnostic: boolean;
	readonly dispersiveRgbBoundary: boolean;
	/** The published pixel may claim qualified coverage. */
	readonly qualified: boolean;
	/** The caustic terms themselves are qualified. */
	readonly causticQualified: boolean;
	readonly labels: readonly string[];
};

/** Labeled E2 display projection applied only to display output in spectral-first mode. */
export type CausticDisplayProjection = {
	readonly kind: 'display-projection-e2';
	readonly mode: 'spectral-first';
	readonly linearChannelsSigned: true;
	readonly projection: NonNegativeDisplayProjection;
	readonly displayRgb: Rgb | null;
	readonly labels: readonly string[];
};

export type CausticCompositionInput = {
	readonly ordinary: Rgb;
	readonly ordinaryQualified?: boolean;
	/** Null means no G4 caustic sample was requested or produced. */
	readonly eye: EyePathSample | null;
	readonly d1: 'available' | 'missing';
	readonly closureMiss?: boolean;
	readonly refusedPath?: boolean;
	/** Explicit diagnostic opt-in: accepts provisional Q but never qualifies it. */
	readonly diagnosticOptIn?: boolean;
	/**
	 * Stage 4c: keep signed linear spectral-projected channels during accumulation
	 * and attach a labeled E2 display projection only at display output.
	 */
	readonly spectralFirst?: boolean;
};

export type CausticCompositionResult = {
	readonly channels: CausticLinearChannels;
	readonly coverage: CausticCoverage;
	readonly qualified: boolean;
	readonly causticQualified: boolean;
	readonly diagnostic: boolean;
	readonly fallback: 'none' | 'g3-only-fallback' | 'ordinary-only';
	readonly additive: AdditiveChannelCheck;
	readonly fog: typeof COMPOSITION_FOG_POLICY;
	readonly display?: CausticDisplayProjection;
};

function uniqueSorted(labels: Set<string>): readonly string[] {
	return [...labels].sort();
}

function ordinaryOnly(
	ordinary: Rgb,
	labels: Set<string>,
	coverage: Pick<
		CausticCoverage,
		| 'noD1'
		| 'closureMiss'
		| 'g3OnlyFallback'
		| 'noG4'
		| 'refusedPath'
		| 'provisionalQDiagnostic'
		| 'dispersiveRgbBoundary'
	>,
	fallback: CausticCompositionResult['fallback'],
	ordinaryQualified: boolean,
): CausticCompositionResult {
	const channels: CausticLinearChannels = {
		ordinary: copy(ordinary),
		retainedQ: zero(),
		explicitU: zero(),
		combined: copy(ordinary),
	};
	const additive = checkAdditiveChannels(channels);
	return {
		channels,
		coverage: {
			...coverage,
			qualified: ordinaryQualified && additive.ok,
			causticQualified: false,
			labels: uniqueSorted(labels),
		},
		qualified: ordinaryQualified && additive.ok,
		causticQualified: false,
		diagnostic: false,
		fallback,
		additive,
		fog: COMPOSITION_FOG_POLICY,
	};
}

/**
 * Compose one owned pixel. The caller owns whole pixels only; this function
 * never blends with the raster and never attenuates for fog.
 */
export function composeCausticSample(input: CausticCompositionInput): CausticCompositionResult {
	const result = composeCausticSampleBase(input);
	if (input.spectralFirst !== true) return result;
	const labels = new Set(result.coverage.labels);
	labels.add('linear-spectral-first');
	const termsSentinel: readonly (readonly number[])[] = [
		result.channels.ordinary,
		result.channels.retainedQ,
		result.channels.explicitU,
		result.channels.combined,
	];
	const signed = termsSentinel.some((rgb) => rgb.some((value) => value < 0));
	if (signed) labels.add('signed-negative-lobe-preserved');
	const projection = projectDisplayNonNegative(
		{ dual: result.channels.combined },
		'rec709-display',
	);
	labels.add('display-projection-e2');
	if (projection.status !== 'feasible') labels.add('display-projection-withheld');
	const displayLabels: string[] = ['linear-spectral-first', 'display-projection-e2'];
	if (signed) displayLabels.push('signed-negative-lobe-preserved');
	if (projection.status !== 'feasible') displayLabels.push('display-projection-withheld');
	return {
		...result,
		coverage: { ...result.coverage, labels: uniqueSorted(labels) },
		display: {
			kind: 'display-projection-e2',
			mode: 'spectral-first',
			linearChannelsSigned: true,
			projection,
			displayRgb:
				projection.status === 'feasible'
					? [projection.projectedRgb[0], projection.projectedRgb[1], projection.projectedRgb[2]]
					: null,
			labels: displayLabels,
		},
	};
}

function composeCausticSampleBase(input: CausticCompositionInput): CausticCompositionResult {
	const ordinaryQualified = input.ordinaryQualified !== false;
	const labels = new Set<string>();
	const d1Missing = input.d1 === 'missing';
	const closureMiss = input.closureMiss === true || d1Missing;
	if (d1Missing) labels.add('no-d1');
	if (closureMiss) labels.add('closure-miss');
	if (input.refusedPath) labels.add('refused-path');
	// WS4a explicit studio/no-D1 route: the Q first-response field is composed
	// under the no-d1/closure-miss labels while G3's explicit integrator owns
	// subsequent diffuse bounces. Generic missing D1 without this proof still
	// falls back to ordinary radiance.
	const explicitStudioRoute =
		d1Missing &&
		input.eye !== null &&
		input.eye.labels.includes('studio-no-d1') &&
		input.eye.labels.includes('explicit-diffuse-route');
	if (explicitStudioRoute) {
		labels.add('studio-no-d1');
		labels.add('explicit-diffuse-route');
	}

	const baseCoverage = {
		noD1: d1Missing,
		closureMiss,
		g3OnlyFallback: false,
		noG4: false,
		refusedPath: input.refusedPath === true,
		provisionalQDiagnostic: false,
		dispersiveRgbBoundary: false,
	};
	const eye = input.eye;
	if (!eye && input.refusedPath) {
		return ordinaryOnly(
			input.ordinary,
			labels,
			{ ...baseCoverage, refusedPath: true },
			'ordinary-only',
			false,
		);
	}
	if (!eye || eye.mode === 'g3-only-fallback') {
		labels.add('g3-only-fallback');
		labels.add('no-g4');
		if (eye) for (const label of eye.labels) labels.add(label);
		return ordinaryOnly(
			input.ordinary,
			labels,
			{
				...baseCoverage,
				g3OnlyFallback: true,
				noG4: true,
			},
			'g3-only-fallback',
			ordinaryQualified,
		);
	}

	for (const label of eye.labels) labels.add(label);
	const provisional =
		labelSetHas(eye.labels, 'caustic-provisional-diagnostic') ||
		labelSetHas(eye.labels, 'provisional-diagnostic');
	if (provisional) labels.add('caustic-provisional-diagnostic');
	const boundaryFail =
		labelSetHas(eye.labels, 'spectral-eye-suffix-rgb-boundary') ||
		labelSetHas(eye.labels, 'dispersive-eye-suffix-replay-required');
	const replayedDispersive =
		!boundaryFail &&
		labelSetHas(eye.labels, 'dispersive-eye-suffix-replayed') &&
		labelSetHas(eye.labels, 'single-dual-projection');
	const dispersive = boundaryFail;
	if (dispersive) labels.add('spectral-eye-suffix-rgb-boundary');
	if (replayedDispersive) {
		labels.add('dispersive-eye-suffix-replayed');
		labels.add('single-dual-projection');
	}
	if (provisional) labels.add('provisional-q-diagnostic');

	const terminalFallback = eye.fallback.terminal || eye.termination.terminalApproximation;
	// WS8: spectral-first production keeps the accepted Stage 4c terminal
	// approximation as an explicitly labelled, unqualified contribution instead
	// of discarding it. The legacy Stage 3c path remains fail-closed.
	const terminalAccepted = input.spectralFirst === true && terminalFallback;
	if (terminalAccepted) {
		labels.add('terminal-fallback');
		labels.add('terminal-approximation-composed');
	}
	const fatalEyeFailure =
		eye.omissions.length > 0 ||
		(terminalFallback && !terminalAccepted) ||
		eye.stats.shadingLeak > 0 ||
		eye.stats.stackMismatch > 0 ||
		eye.stats.stackOverflow > 0 ||
		!eye.radiance.every(Number.isFinite) ||
		!eye.ownership.retainedQ.every(Number.isFinite) ||
		!eye.ownership.explicitU.every(Number.isFinite) ||
		labelSetHas(eye.labels, 'unresolved-uncertain') ||
		labelSetHas(eye.labels, 'missing-shading') ||
		labelSetHas(eye.labels, 'non-finite-throughput') ||
		(provisional && input.diagnosticOptIn !== true);
	const diagnosticOnly =
		(dispersive || (provisional && input.diagnosticOptIn === true)) && !fatalEyeFailure;
	const refused =
		input.refusedPath === true ||
		fatalEyeFailure ||
		(!eye.qualified && !diagnosticOnly && !terminalAccepted);
	if (refused) labels.add('refused-path');

	if (refused) {
		const coverage = {
			...baseCoverage,
			refusedPath: true,
			provisionalQDiagnostic: provisional,
			dispersiveRgbBoundary: dispersive,
		};
		return ordinaryOnly(input.ordinary, labels, coverage, 'ordinary-only', false);
	}
	if ((d1Missing || closureMiss) && !explicitStudioRoute) {
		const coverage = {
			...baseCoverage,
			provisionalQDiagnostic: provisional,
			dispersiveRgbBoundary: dispersive,
		};
		return ordinaryOnly(input.ordinary, labels, coverage, 'ordinary-only', false);
	}

	const retainedQ = copy(eye.ownership.retainedQ);
	const explicitU = copy(eye.ownership.explicitU);
	const combined = sum3(input.ordinary, retainedQ, explicitU);
	const channels: CausticLinearChannels = {
		ordinary: copy(input.ordinary),
		retainedQ,
		explicitU,
		combined,
	};
	const additive = checkAdditiveChannels(channels);
	if (!additive.ok) labels.add('composition-additive-mismatch');
	const causticQualified = eye.qualified && additive.ok && !terminalAccepted;
	const explicitRouteWithoutClosure = explicitStudioRoute && (d1Missing || closureMiss);
	const qualified =
		ordinaryQualified &&
		causticQualified &&
		!provisional &&
		!dispersive &&
		!terminalAccepted &&
		!explicitRouteWithoutClosure;
	if (!qualified) labels.add('qualified-false');
	if (dispersive) addOnce(labels, 'dispersive-rgb-boundary-unqualified');
	const coverage: CausticCoverage = {
		...baseCoverage,
		provisionalQDiagnostic: provisional,
		dispersiveRgbBoundary: dispersive,
		qualified,
		causticQualified,
		labels: uniqueSorted(labels),
	};
	return {
		channels,
		coverage,
		qualified,
		causticQualified,
		diagnostic: provisional,
		fallback: 'none',
		additive,
		fog: COMPOSITION_FOG_POLICY,
	};
}

function labelSetHas(labels: readonly string[], target: string): boolean {
	return labels.includes(target);
}

function addOnce(labels: Set<string>, label: string): void {
	if (!labels.has(label)) labels.add(label);
}

/** Whether a G3 tile replaces the D1 raster diffuse suffix at this pixel. */
export function tileReplacesRasterSuffix(ownedAlpha: number): boolean {
	return ownedAlpha > 0.5;
}

export type OwnershipProbeResult = 'owned' | 'raster' | 'unresolved' | 'refused';
export type OwnershipFilterMode = 'native-2x2' | 'capped-5x5';

/** Native 2×2 probes any owned sample; capped 5/5 owns only strictly interior texels. */
export const OWNERSHIP_PROBES: Readonly<
	Record<OwnershipFilterMode, readonly (readonly [number, number])[]>
> = Object.freeze({
	'native-2x2': [
		[0.25, 0.25],
		[0.75, 0.25],
		[0.25, 0.75],
		[0.75, 0.75],
	] as const,
	'capped-5x5': [
		[0.5, 0.5],
		[0.25, 0.25],
		[0.75, 0.25],
		[0.25, 0.75],
		[0.75, 0.75],
	] as const,
});

export type PixelOwnershipDecision = {
	readonly owned: boolean;
	readonly unresolved: boolean;
	readonly deferredPartial: boolean;
	readonly labels: readonly string[];
};

export function resolvePixelOwnership(
	mode: OwnershipFilterMode,
	probes: readonly OwnershipProbeResult[],
): PixelOwnershipDecision {
	if (probes.some((probe) => probe === 'unresolved'))
		return { owned: false, unresolved: true, deferredPartial: false, labels: [] };
	const ownedHits = probes.filter((probe) => probe === 'owned').length;
	if (mode === 'native-2x2')
		return { owned: ownedHits > 0, unresolved: false, deferredPartial: false, labels: [] };
	const owned = probes.length > 0 && ownedHits === probes.length;
	const deferredPartial = ownedHits > 0 && !owned;
	return {
		owned,
		unresolved: false,
		deferredPartial,
		labels: deferredPartial ? ['mixed-resolution-conservative-ownership'] : [],
	};
}

export type CompositionFilterSample = {
	/** Filter weight (for example one of the four bilinear weights). */
	readonly weight: number;
	/** Coverage of this sample in [0, 1]; 0 means the raster keeps the pixel. */
	readonly alpha: number;
	readonly channels: CausticLinearChannels;
	readonly surfaceId?: string;
	readonly foregroundOccluder?: boolean;
};

export type FractionalFilterOptions = {
	/** Reject samples from another receiver surface across a sharp boundary. */
	readonly centerSurfaceId?: string;
	/** Reject foreground slat samples so background caustics do not bleed over them. */
	readonly excludeForegroundOccluders?: boolean;
};

export type FractionalFilterResult = {
	/** Premultiplied linear channels: sum(weight · alpha · channel). */
	readonly channels: CausticLinearChannels;
	/** Total surviving coverage: sum(weight · alpha). */
	readonly alpha: number;
	readonly additive: AdditiveChannelCheck;
	readonly excluded: {
		readonly surfaceBoundary: number;
		readonly foregroundOccluder: number;
		readonly zeroCoverage: number;
		readonly invalid: number;
	};
	readonly labels: readonly string[];
};

/**
 * Fractional pixel filtering over owned samples. Uncovered, surface-mismatched
 * and foreground-occluded samples contribute zero coverage; the filter is never
 * renormalized, so the native raster shows through at edges and occluders.
 */
export function filterFractionalComposition(
	samples: readonly CompositionFilterSample[],
	options: FractionalFilterOptions = {},
): FractionalFilterResult {
	const labels = new Set<string>();
	const excluded = { surfaceBoundary: 0, foregroundOccluder: 0, zeroCoverage: 0, invalid: 0 };
	const acc = {
		ordinary: zero(),
		retainedQ: zero(),
		explicitU: zero(),
		combined: zero(),
	};
	let alpha = 0;
	let sampleError = 0;
	for (const sample of samples) {
		const weight = sample.weight;
		if (!Number.isFinite(weight) || weight < 0 || !Number.isFinite(sample.alpha)) {
			excluded.invalid++;
			labels.add('invalid-filter-sample');
			continue;
		}
		const coverage = Math.min(1, Math.max(0, sample.alpha));
		if (coverage === 0) {
			excluded.zeroCoverage++;
			continue;
		}
		if (
			options.excludeForegroundOccluders === true &&
			sample.foregroundOccluder === true &&
			(options.centerSurfaceId === undefined || sample.surfaceId !== options.centerSurfaceId)
		) {
			excluded.foregroundOccluder++;
			continue;
		}
		if (
			options.centerSurfaceId !== undefined &&
			sample.surfaceId !== undefined &&
			sample.surfaceId !== options.centerSurfaceId
		) {
			excluded.surfaceBoundary++;
			labels.add('surface-boundary-excluded');
			continue;
		}
		const k = weight * coverage;
		if (k === 0) continue;
		alpha += k;
		sampleError = Math.max(sampleError, checkAdditiveChannels(sample.channels).maxError);
		for (const term of ['ordinary', 'retainedQ', 'explicitU', 'combined'] as const) {
			const source = sample.channels[term];
			acc[term][0] += k * source[0];
			acc[term][1] += k * source[1];
			acc[term][2] += k * source[2];
		}
	}
	if (excluded.foregroundOccluder > 0) labels.add('foreground-occluder-excluded');
	const channels: CausticLinearChannels = {
		ordinary: acc.ordinary,
		retainedQ: acc.retainedQ,
		explicitU: acc.explicitU,
		// Additive inputs filter to an exact sum; a mismatched input keeps its own total and fails.
		combined:
			sampleError <= ADDITIVE_TOLERANCE
				? sum3(acc.ordinary, acc.retainedQ, acc.explicitU)
				: acc.combined,
	};
	const additive = checkAdditiveChannels(channels);
	if (!additive.ok) labels.add('composition-additive-mismatch');
	return {
		channels,
		alpha: Math.min(1, alpha),
		additive,
		excluded,
		labels: uniqueSorted(labels),
	};
}
