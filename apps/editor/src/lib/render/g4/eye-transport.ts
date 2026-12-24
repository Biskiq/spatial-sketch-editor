/**
 * G4 Stage 3b · distinct physical eye-path estimator with state-gated
 * suffixes and full explicit fallback.
 *
 * The caustic walk is logically separate from G3: it has its own sampler,
 * throughput, termination, eligibility and statistics, shares only V1
 * intersection work, and never adds ordinary closure, emitter hits, sky,
 * environment, fog source, diffuse NEE or specular NEE. It scores local Q/U
 * radiance at eligible vertices before choosing one physical continuation
 * term and direction, using only the V1/Stage 3a/Stage 4a contracts.
 */
import {
	beerTransmittance,
	ggxAlpha,
	isDispersive,
	sampleDielectric,
} from '@portfolio/project-model/materials';
import type { FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { tangentFrame } from '../emitters/sampling';
import { queryOpticalScene } from '../optics/query';
import type { OpticalHit, QueryResult, SurfaceShading } from '../optics/types';
import type { OpticalScene } from '../optics/scene';
import { sampler as createSampler } from '../transport/random';
import type { Sampler } from '../transport/random';
import { BOUNCE_MIN_BREADTH, type EyeBounce } from '../transport/bounce-filter';
import {
	AIMED_SHARE,
	aimBounce,
	behindSheet,
	resolveAim,
	type Aim,
	type BroadGuide,
} from '../transport/broad-guide';
import { LAMBDA_PDF, projection, sampleWavelength, upsample } from '../transport/spectrum';
import {
	broadShare,
	diffuseClosureScale,
	hasSpecularLobe,
	lobes,
	sampleSurface,
	scatterSurface,
} from '../transport/surface';
import { MAX_STACK } from '../transport/vertex';
import { Band, dot, neg, toLocal, toWorld, type From, type StackEntry } from '../transport/context';
import { fogDepth } from '../weather/bounds';
import type { MediumWorld } from '../weather/media';
import { freezeContract } from './contract';
import {
	resolveEyeDiffuseRoute,
	resolveEyeEstimatorAvailability,
	sheetTransmissionSetsExchangeGap,
	stepEyeWalk,
	type EyeContinuationTerm,
	type EyeWalkMode,
	type ExchangeSheetPolicy,
} from './eye-walk';
import { initForwardMediumStack } from './forward-scattering';
import type { CausticQProvider, CausticQResult } from './q-receiver';
import { listUReceiverSources, queryUReceiver, uReceiverEntryForLeaf } from './u-receiver';
import { supportMatchesPoint } from './u-receiver-geometry';
import { queryTableLeaf } from './u-receiver-eval';
import {
	evaluateUReceiverTableAt,
	findUReceiverTableLeaf,
	type UReceiverTableLeaf,
} from './u-receiver-table';
import { diffuseResponseFamily } from './response-eval';
import { validateUReceiverIdentityMatch } from './u-receiver-validation';
import type {
	UReceiverPoint,
	UReceiverQuery,
	UReceiverQueryFailure,
	UReceiverQuerySuccess,
	UReceiverStore,
	UReceiverStoreIdentity,
} from './u-receiver-types';
import { scatterForwardSheet } from './forward-scattering';
import type { DaylightReader } from './received-daylight';
import {
	replayDispersiveEyeSuffix,
	type CommonNodeSpectralField,
	type CommonNodeSuffixResponse,
	type DispersiveEyeQuadrature,
	type DispersiveEyeSuffixReplay,
} from './spectral-eye-suffix';

/** A safety stop only: roulette ends paths without bias, so this must stay practically unreachable. */
export const EYE_TRANSPORT_DEFAULT_MAX_DEPTH = 256;
export const EYE_TRANSPORT_DEFAULT_TRIANGLE_BUDGET = 4_000_000;
export const EYE_TRANSPORT_DEFAULT_ROULETTE_DEPTH = 3;

export type EyeTransportContext = {
	readonly scene: OpticalScene;
	readonly shading: ReadonlyMap<string, SurfaceShading>;
	readonly fog: readonly FogVolume[];
	readonly medium: MediumWorld | null;
};

/**
 * The caustic light every patch sends out by matte reflection, all further bounces included. A path
 * that has bounced off a broad lobe reads it and stops there, as ordinary paths stop at D1.
 */
export type CausticClosure = {
	/** Mean radiance over the patch and over all directions, or `null` where none is known. */
	radiance(hit: OpticalHit): Rgb | null;
};
export const CAUSTIC_CLOSURE_EMITTER = 'caustic-closure';

/**
 * Opt-in Stage 4c physical dispersive eye-suffix replay data. When supplied at
 * a dispersive interface the stage-4b common-node quadrature replay selects
 * the wavelength and estimator weight, and the contribution is qualified with
 * `dispersive-eye-suffix-replayed` and `single-dual-projection`. Each receiver that
 * kept its spectrum supplies its own light at that wavelength; the payload's field
 * stands in, once per path, only for a receiver that kept none.
 */
export type EyeDispersiveReplayInput = {
	readonly quadrature: DispersiveEyeQuadrature;
	readonly incoming: CommonNodeSpectralField;
	readonly suffix: CommonNodeSuffixResponse;
};

export type EyeTransportInput = {
	readonly ctx: EyeTransportContext;
	readonly origin: Vec3;
	readonly direction: Vec3;
	readonly sampler?: Sampler;
	readonly pixelOwner: string;
	readonly pathTag?: string;
	readonly stratum?: number;
	readonly rotation?: number;
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
	/** The caller reads the result at once and drops it, so it need not be frozen. */
	readonly transient?: boolean;
	/** What the first ray meets, when the ordinary path already asked. */
	readonly first?: QueryResult;
	readonly stack?: readonly StackEntry[];
	readonly qProvider?: CausticQProvider;
	readonly uStore?: UReceiverStore;
	readonly uPointResolver?: (hit: OpticalHit) => UReceiverPoint | null;
	readonly uExpectedIdentity?: UReceiverStoreIdentity;
	readonly exchangePolicy?: ExchangeSheetPolicy;
	readonly maxDepth?: number;
	readonly maxTriangleBudget?: number;
	readonly rouletteDepth?: number;
	/** Where broad bounces find caustic light. Without it the lobe alone draws them. */
	readonly guide?: BroadGuide | null;
	/**
	 * Daylight that receivers gathered, sampled where a path sees it. The cell means of the same
	 * light are then left out. A field that holds such light must be read with this.
	 */
	readonly daylight?: DaylightReader | null;
	/** Without it paths go on until roulette ends them. */
	readonly closure?: CausticClosure | null;
	/** End a path that leaves the first surface in a broad lobe: the caller gathers that light. */
	readonly leaveBroad?: boolean;
	/** The path has left a broad surface with this throughput and has met `first`. */
	readonly resumed?: Rgb;
};

export type EyeContributionOwner = 'retained-Q' | 'explicit-U';

export type EyeContributionAuthority =
	| 'stage-3a-local-q'
	| 'g4-explicit-u'
	| 'g4-gathered-daylight'
	| 'g4-caustic-closure';

export type EyeContributionTag = {
	readonly kind: 'eye-path-contribution';
	readonly pathTag: string;
	readonly pixelOwner: string;
	readonly pathWord: string;
	readonly eyeOrder: number;
	readonly lightOrder: number;
	readonly owner: EyeContributionOwner;
	readonly term: 'Q' | 'U';
	readonly responseClass: 'Q' | 'U';
	readonly authority: EyeContributionAuthority;
	readonly emitter: string;
	readonly sourceId: string | null;
	readonly eventIds: readonly string[];
	readonly side: 'front' | 'back';
	readonly medium: string;
	readonly measure: 'radiance';
	readonly response: Rgb;
	readonly throughput: Rgb;
	readonly rgb: Rgb;
	readonly labels: readonly string[];
	readonly fallbackLabel: string | null;
};

export type EyeContribution = {
	readonly tag: EyeContributionTag;
};

export type EyeTermination = {
	readonly reason: string;
	readonly order: number;
	readonly label: string;
	readonly terminalApproximation: boolean;
	readonly omittedMassBound: number;
};

export type EyeOmission = {
	readonly reason: string;
	readonly label: string;
	readonly eyeOrder: number;
	readonly lightOrder: number;
};

export type EyeTraceStats = {
	readonly vertices: number;
	readonly queries: number;
	readonly triangles: number;
	readonly scoredQ: number;
	readonly scoredU: number;
	readonly qQueries: number;
	readonly uQueries: number;
	readonly roulette: number;
	readonly spectral: number;
	readonly coincident: number;
	readonly stackMismatch: number;
	readonly stackOverflow: number;
	readonly shadingLeak: number;
	readonly depthCaps: number;
	readonly workCaps: number;
};

export type EyeFallbackReport = {
	readonly explicitU: boolean;
	readonly g3Only: boolean;
	readonly terminal: boolean;
	readonly labels: readonly string[];
};

export type EyePathSample = {
	readonly ok: true;
	readonly mode: EyeWalkMode;
	readonly radiance: Rgb;
	readonly contributions: readonly EyeContribution[];
	readonly ownership: {
		readonly retainedQ: Rgb;
		readonly explicitU: Rgb;
		readonly total: Rgb;
		readonly bySource: Readonly<Record<string, Rgb>>;
		readonly byOrder: readonly {
			readonly eyeOrder: number;
			readonly lightOrder: number;
			readonly owner: EyeContributionOwner;
			readonly term: 'Q' | 'U';
			readonly rgb: Rgb;
		}[];
	};
	/** The first matte bounce, when the path has one and carries no single wavelength there. */
	readonly bounce: EyeBounce | null;
	readonly omissions: readonly EyeOmission[];
	readonly termination: EyeTermination;
	readonly labels: readonly string[];
	readonly fallback: EyeFallbackReport;
	readonly pathWord: string;
	readonly pathWordEyeToLight: string;
	readonly qualified: boolean;
	readonly stats: EyeTraceStats;
};

/** Why a path ended when its first bounce was left to the caller. */
export const BOUNCE_LEFT = 'broad-bounce-left';

/** The light of a path that reaches the eye through its first broad bounce: Q, then U. */
export function bouncedLight({
	bounce,
	contributions,
}: Pick<EyePathSample, 'bounce' | 'contributions'>): number[] {
	const [retainedQ, explicitU] = [zeroRgb(), zeroRgb()];
	if (bounce)
		for (const { tag } of contributions)
			if (tag.eyeOrder > bounce.eyeOrder)
				addRgb(tag.owner === 'retained-Q' ? retainedQ : explicitU, tag.rgb);
	return [...retainedQ, ...explicitU];
}

type PendingContribution = {
	readonly eyeOrder: number;
	readonly owner: EyeContributionOwner;
	readonly term: 'Q' | 'U';
	readonly authority: EyeContributionAuthority;
	readonly emitter: string;
	readonly sourceId: string | null;
	readonly eventIds: readonly string[];
	readonly side: 'front' | 'back';
	readonly medium: string;
	readonly response: Rgb;
	readonly throughput: Rgb;
	readonly rgb: Rgb;
	readonly labels: readonly string[];
	readonly fallbackLabel: string | null;
};

type PendingOmission = {
	readonly eyeOrder: number;
	readonly reason: string;
	readonly label: string;
};

type UHitInfo =
	| {
			readonly available: true;
			readonly point: UReceiverPoint;
			readonly family: string;
			readonly sourceIds: readonly string[];
			readonly expectedIdentity: UReceiverStoreIdentity;
			/** Set when exact statistics answer for this leaf. */
			readonly tableLeaf: UReceiverTableLeaf | null;
	  }
	| { readonly available: false; readonly reason: string };

const COINCIDENT_RELATIVE = 1e-7;

/** Deep-freeze freshly built plain result data without clone/validation overhead. */
function freezeTrustedResult<T>(value: T): T {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		const record = value as Record<string, unknown>;
		Object.freeze(record);
		for (const key of Object.keys(record)) freezeTrustedResult(record[key]);
	}
	return value;
}

const EYE_REPLAY_LABELS = [
	'dispersive-eye-suffix-replayed',
	'single-dual-projection',
	'wavelength-continuous-suffix',
] as const;

/** One wavelength reads the light its receiver kept for that part of the spectrum. */
const EYE_BAND_LABELS = ['dispersive-eye-suffix-banded', 'single-dual-projection'] as const;

const EYE_REPLAY_REUSE_LABEL = 'dispersive-eye-suffix-replay-reuse' as const;

export function eyeSpectralBoundaryLabels(
	lambdaNm: number | null,
	replayed = false,
): readonly string[] {
	if (lambdaNm === null) return [];
	if (replayed) return EYE_REPLAY_LABELS;
	return ['spectral-eye-suffix-rgb-boundary', 'dispersive-eye-suffix-replay-required'];
}

function isZeroRgb(rgb: readonly number[]): boolean {
	return rgb[0] === 0 && rgb[1] === 0 && rgb[2] === 0;
}

function maxRgb(beta: Rgb): number {
	return Math.max(beta[0], beta[1], beta[2]);
}

function rgbTuple(value: readonly [number, number, number]): Rgb {
	return [value[0], value[1], value[2]];
}

function zeroRgb(): Rgb {
	return [0, 0, 0];
}

function addRgb(target: Rgb, value: readonly [number, number, number]): void {
	target[0] += value[0];
	target[1] += value[1];
	target[2] += value[2];
}

function scaleBeta(beta: Rgb, factor: readonly [number, number, number], scalar = 1): void {
	beta[0] = beta[0] * factor[0] * scalar;
	beta[1] = beta[1] * factor[1] * scalar;
	beta[2] = beta[2] * factor[2] * scalar;
}

/** Project a band-space RGB response through the current spectral band into RGB. */
function projectBandContribution(
	band: Band,
	beta: Rgb,
	response: readonly [number, number, number],
): { readonly throughput: Rgb; readonly rgb: Rgb } {
	const tinted = band.tint(response);
	const throughput: Rgb = [beta[0], beta[1], beta[2]];
	const scaled: Rgb = [beta[0] * tinted[0], beta[1] * tinted[1], beta[2] * tinted[2]];
	const projected: Rgb = [0, 0, 0];
	band.add(projected, scaled);
	return { throughput, rgb: projected };
}

/** Single dual projection of the replayed spectral payload (no RGB upsample round-trip). */
function replayBandContribution(
	band: Band,
	beta: Rgb,
	replay: DispersiveEyeSuffixReplay,
): { readonly throughput: Rgb; readonly rgb: Rgb } {
	const w = projection(band.lambda!);
	// `beta` already carries the quadrature's weight relative to a uniform wavelength.
	const scalar = (beta[0] * replay.incoming * replay.suffix) / LAMBDA_PDF;
	return {
		throughput: [beta[0], beta[1], beta[2]],
		rgb: [scalar * w[0], scalar * w[1], scalar * w[2]],
	};
}

/** Throughput times light that is already projected. */
function bandedContribution(
	beta: Rgb,
	light: Rgb,
): { readonly throughput: Rgb; readonly rgb: Rgb } {
	return {
		throughput: [beta[0], beta[1], beta[2]],
		rgb: [beta[0] * light[0], beta[1] * light[1], beta[2] * light[2]],
	};
}

function duplicateCrossing(
	lastPath: string | null,
	stack: readonly StackEntry[],
	hit: OpticalHit,
): boolean {
	if (hit.instancePath !== lastPath) return false;
	const inside = stack.some((entry) => entry.path === hit.instancePath);
	if ((hit.side === 'front') !== inside) return false;
	const s = Math.max(
		1,
		Math.abs(hit.position[0]),
		Math.abs(hit.position[1]),
		Math.abs(hit.position[2]),
	);
	return hit.distance <= Math.max(COINCIDENT_RELATIVE * s, 64 * hit.positionError);
}

function resolveUHitInfo(input: EyeTransportInput, hit: OpticalHit): UHitInfo {
	const store = input.uStore;
	if (!store) return { available: false, reason: 'u-store-absent' };
	if (!input.uExpectedIdentity) return { available: false, reason: 'expected-identity-absent' };
	const point = input.uPointResolver ? input.uPointResolver(hit) : null;
	if (!point) return { available: false, reason: 'u-support-unavailable' };
	if (point.side !== hit.side) return { available: false, reason: 'support-mismatch' };
	const entry = uReceiverEntryForLeaf(store, point.leafId);
	if (!entry) {
		const leaf = store.table ? findUReceiverTableLeaf(store.table, point.leafId) : null;
		if (!leaf) return { available: false, reason: 'leaf-missing' };
		if (leaf.side !== point.side) return { available: false, reason: 'support-mismatch' };
		const stale = validateUReceiverIdentityMatch(
			store.identity,
			{ ...input.uExpectedIdentity, leafId: point.leafId },
			point.leafId,
		);
		if (stale) return { available: false, reason: stale };
		return {
			available: true,
			point,
			family: leaf.family,
			sourceIds: store.table!.sourceIds,
			expectedIdentity: input.uExpectedIdentity,
			tableLeaf: leaf,
		};
	}
	if (entry.coverage === 'unavailable') return { available: false, reason: 'coverage-unavailable' };
	if (!supportMatchesPoint(entry.support, point) || entry.side !== point.side)
		return { available: false, reason: 'support-mismatch' };
	const expectedIdentity = input.uExpectedIdentity;
	const mismatch = validateUReceiverIdentityMatch(
		store.identity,
		{ ...expectedIdentity, leafId: point.leafId },
		entry.leafId,
	);
	if (mismatch) return { available: false, reason: mismatch };
	if (!entry.response.incidentEligible || entry.response.class !== 'U')
		return { available: false, reason: 'response-withheld' };
	const sourceIds = listUReceiverSources(store, entry.leafId, entry.response.family);
	if (sourceIds.length === 0) return { available: false, reason: 'evidence-unavailable' };
	return {
		available: true,
		point,
		family: entry.response.family,
		sourceIds,
		expectedIdentity,
		tableLeaf: null,
	};
}

/** The path was aimed at light that it does not reach; other paths count that in. */
const aimedAway = (order: number): EyeTermination => ({
	reason: 'aim-missed',
	order,
	label: 'aim-missed',
	terminalApproximation: false,
	omittedMassBound: 0,
});

export function traceEyePathSample(input: EyeTransportInput): EyePathSample {
	const modeInfo = resolveEyeEstimatorAvailability({
		hasQProvider: Boolean(input.qProvider),
		hasUStore: Boolean(input.uStore),
	});
	const pixelOwner = input.pixelOwner;
	const pathTag = input.pathTag ?? pixelOwner;
	const stats = {
		vertices: 0,
		queries: 0,
		triangles: 0,
		scoredQ: 0,
		scoredU: 0,
		qQueries: 0,
		uQueries: 0,
		roulette: 0,
		spectral: 0,
		coincident: 0,
		stackMismatch: 0,
		stackOverflow: 0,
		shadingLeak: 0,
		depthCaps: 0,
		workCaps: 0,
	};
	const labels = new Set<string>(modeInfo.labels);
	let qualified = true;
	const pendingContributions: PendingContribution[] = [];
	const pendingOmissions: PendingOmission[] = [];
	let explicitUUsed = false;
	let terminalFallback = false;
	const noCaustic =
		modeInfo.mode === 'g3-only-fallback'
			? {
					ok: true as const,
					mode: modeInfo.mode,
					radiance: zeroRgb(),
					contributions: [] as readonly EyeContribution[],
					bounce: null,
					ownership: {
						retainedQ: zeroRgb(),
						explicitU: zeroRgb(),
						total: zeroRgb(),
						bySource: {} as Readonly<Record<string, Rgb>>,
						byOrder: [] as readonly {
							readonly eyeOrder: number;
							readonly lightOrder: number;
							readonly owner: EyeContributionOwner;
							readonly term: 'Q' | 'U';
							readonly rgb: Rgb;
						}[],
					},
					omissions: [] as readonly EyeOmission[],
					termination: {
						reason: modeInfo.reason ?? 'caustic-input-absent',
						order: 0,
						label: 'g3-only-fallback',
						terminalApproximation: false,
						omittedMassBound: 0,
					} satisfies EyeTermination,
					labels: [...labels],
					fallback: {
						explicitU: false,
						g3Only: true,
						terminal: false,
						labels: [...labels],
					} satisfies EyeFallbackReport,
					pathWord: '',
					pathWordEyeToLight: '',
					qualified: true,
					stats,
				}
			: null;
	if (noCaustic) return freezeContract(noCaustic);

	const ctx = input.ctx;
	const sampler = input.sampler ?? createSampler(1, 0, 0);
	const band = new Band();
	const state = {
		beta: (input.resumed ? [...input.resumed] : [1, 1, 1]) as Rgb,
		etaScale: 1,
		origin: input.origin,
		direction: input.direction,
		from: null as From | null,
		stack: [] as StackEntry[],
		lastPath: null as string | null,
		allowQ: true,
		gap: false,
	};
	if (input.stack) {
		state.stack = input.stack.map((entry) => ({ path: entry.path, medium: entry.medium }));
	} else {
		const initialized = initForwardMediumStack(ctx.scene, state.origin);
		stats.queries += initialized.queries;
		stats.triangles += initialized.triangles;
		if (!initialized.ok) {
			qualified = false;
			terminalFallback = true;
			const labelsList = ['unresolved-medium-stack', `medium-stack:${initialized.reason}`];
			for (const label of labelsList) labels.add(label);
			const termination: EyeTermination = {
				reason: `medium-stack:${initialized.reason}`,
				order: 0,
				label: 'unresolved-medium-stack',
				terminalApproximation: false,
				omittedMassBound: maxRgb(state.beta),
			};
			return freezeContract({
				ok: true as const,
				mode: modeInfo.mode,
				radiance: zeroRgb(),
				contributions: [],
				bounce: null,
				ownership: {
					retainedQ: zeroRgb(),
					explicitU: zeroRgb(),
					total: zeroRgb(),
					bySource: {},
					byOrder: [],
				},
				omissions: [],
				termination,
				labels: [...labels],
				fallback: {
					explicitU: false,
					g3Only: false,
					terminal: terminalFallback,
					labels: [...labels],
				},
				pathWord: '',
				pathWordEyeToLight: '',
				qualified,
				stats,
			});
		}
		state.stack = initialized.stack.map((entry) => ({
			path: entry.occurrencePath,
			medium: entry.medium,
		}));
	}

	const maxDepth = input.maxDepth ?? EYE_TRANSPORT_DEFAULT_MAX_DEPTH;
	const maxTriangles = input.maxTriangleBudget ?? EYE_TRANSPORT_DEFAULT_TRIANGLE_BUDGET;
	const rouletteDepth = input.rouletteDepth ?? EYE_TRANSPORT_DEFAULT_ROULETTE_DEPTH;
	const exchangePolicy: ExchangeSheetPolicy = input.exchangePolicy ?? 'stage3a-d1-reject-all';
	const pathLettersEyeToLight: string[] = [];
	let bounced = input.resumed !== undefined;
	let bounce: EyeBounce | null = null;
	let aim: Aim | null = null;
	let termination: EyeTermination | null = null;
	let activeReplay: DispersiveEyeSuffixReplay | null = null;
	let replayConsumed = false;

	const recordOmission = (eyeOrder: number, reason: string, label: string): void => {
		pendingOmissions.push({ eyeOrder, reason, label });
		labels.add(label);
	};

	const recordQ = (
		eyeOrder: number,
		hit: OpticalHit,
		qResult: Extract<CausticQResult, { ok: true }>,
		/** Direct light at the path's wavelength, when it has one and the receiver kept it. */
		banded: Rgb | null,
	): void => {
		const medium = state.stack[state.stack.length - 1]?.path ?? 'air';
		const replayReady = band.lambda !== null && activeReplay !== null && !banded;
		const zeroRadiance = isZeroRgb(qResult.radiance);
		let projectionResult: { readonly throughput: Rgb; readonly rgb: Rgb };
		let boundaryLabels: readonly string[];
		let replayApplied = false;
		let replayReuse = false;
		if (replayReady && zeroRadiance) {
			projectionResult = {
				throughput: [state.beta[0], state.beta[1], state.beta[2]],
				rgb: [0, 0, 0],
			};
			boundaryLabels = [];
		} else if (replayReady && activeReplay) {
			if (replayConsumed) {
				replayReuse = true;
				projectionResult = {
					throughput: [state.beta[0], state.beta[1], state.beta[2]],
					rgb: [0, 0, 0],
				};
				boundaryLabels = [EYE_REPLAY_REUSE_LABEL];
			} else {
				replayApplied = true;
				replayConsumed = true;
				projectionResult = replayBandContribution(band, state.beta, activeReplay);
				boundaryLabels = EYE_REPLAY_LABELS;
			}
		} else if (banded) {
			// D1 holds its bounce in RGB; a spectral path reads that as it reads ordinary bounce.
			projectionResult = bandedContribution(state.beta, banded);
			const { rgb } = projectBandContribution(band, state.beta, [
				qResult.bounceExitance[0] / Math.PI,
				qResult.bounceExitance[1] / Math.PI,
				qResult.bounceExitance[2] / Math.PI,
			]);
			addRgb(projectionResult.rgb, rgb);
			boundaryLabels = activeReplay ? EYE_REPLAY_LABELS : EYE_BAND_LABELS;
		} else {
			projectionResult = projectBandContribution(band, state.beta, qResult.radiance);
			boundaryLabels = eyeSpectralBoundaryLabels(band.lambda, false);
		}
		const contributionLabels = [...qResult.labels, ...boundaryLabels];
		for (const label of qResult.labels) labels.add(label);
		if (replayApplied) for (const label of EYE_REPLAY_LABELS) labels.add(label);
		if (replayReuse) {
			qualified = false;
			labels.add(EYE_REPLAY_REUSE_LABEL);
		}
		if (!qResult.qualified) qualified = false;
		if (band.lambda !== null && !replayReady) {
			if (!banded) qualified = false;
			for (const label of boundaryLabels) labels.add(label);
		}
		pendingContributions.push({
			eyeOrder,
			owner: 'retained-Q',
			term: 'Q',
			authority: 'stage-3a-local-q',
			emitter: 'stage-3a-combined-caustic-q',
			sourceId: null,
			eventIds: [],
			side: hit.side,
			medium,
			response: rgbTuple(qResult.radiance),
			throughput: projectionResult.throughput,
			rgb: projectionResult.rgb,
			labels: contributionLabels,
			fallbackLabel: null,
		});
		stats.scoredQ += 1;
	};

	const recordU = (
		eyeOrder: number,
		hit: OpticalHit,
		result: UReceiverQuerySuccess,
		routeExplicitFallback: boolean,
		/** Light of each contribution at the path's wavelength, when it has one. */
		banded: readonly Rgb[] | null,
	): void => {
		const medium = state.stack[state.stack.length - 1]?.path ?? 'air';
		for (const [index, contribution] of result.contributions.entries()) {
			const light = banded?.[index];
			const replayReady = band.lambda !== null && activeReplay !== null && !light;
			const zeroRadiance = isZeroRgb(contribution.rgb);
			let projectionResult: { readonly throughput: Rgb; readonly rgb: Rgb };
			let boundaryLabels: readonly string[];
			let replayApplied = false;
			let replayReuse = false;
			if (replayReady && zeroRadiance) {
				projectionResult = {
					throughput: [state.beta[0], state.beta[1], state.beta[2]],
					rgb: [0, 0, 0],
				};
				boundaryLabels = [];
			} else if (replayReady && activeReplay) {
				if (replayConsumed) {
					replayReuse = true;
					projectionResult = {
						throughput: [state.beta[0], state.beta[1], state.beta[2]],
						rgb: [0, 0, 0],
					};
					boundaryLabels = [EYE_REPLAY_REUSE_LABEL];
				} else {
					replayApplied = true;
					replayConsumed = true;
					projectionResult = replayBandContribution(band, state.beta, activeReplay);
					boundaryLabels = EYE_REPLAY_LABELS;
				}
			} else if (light) {
				projectionResult = bandedContribution(state.beta, light);
				boundaryLabels = activeReplay ? EYE_REPLAY_LABELS : EYE_BAND_LABELS;
			} else {
				projectionResult = projectBandContribution(band, state.beta, contribution.rgb);
				boundaryLabels = eyeSpectralBoundaryLabels(band.lambda, false);
			}
			const contributionLabels = [...result.labels, ...boundaryLabels];
			for (const label of result.labels) labels.add(label);
			if (replayApplied) for (const label of EYE_REPLAY_LABELS) labels.add(label);
			if (replayReuse) {
				qualified = false;
				labels.add(EYE_REPLAY_REUSE_LABEL);
			}
			if (band.lambda !== null && !replayReady) {
				if (!light) qualified = false;
				for (const label of boundaryLabels) labels.add(label);
			}
			const fallbackLabel = routeExplicitFallback ? 'explicit-u-fallback' : null;
			if (fallbackLabel) labels.add(fallbackLabel);
			if (result.sampledZero) labels.add('sampled-zero');
			pendingContributions.push({
				eyeOrder,
				owner: 'explicit-U',
				term: 'U',
				authority: 'g4-explicit-u',
				emitter: contribution.sourceId,
				sourceId: contribution.sourceId,
				eventIds: contribution.tag.eventIds,
				side: hit.side,
				medium,
				response: rgbTuple(contribution.rgb),
				throughput: projectionResult.throughput,
				rgb: projectionResult.rgb,
				labels: contributionLabels,
				fallbackLabel,
			});
			stats.scoredU += 1;
		}
		if (routeExplicitFallback) explicitUUsed = true;
	};

	const applySegmentTransmittance = (far: number): void => {
		const top = state.stack[state.stack.length - 1] ?? null;
		if (top) {
			const sigma = band.sigma(top.medium);
			for (let c = 0; c < 3; c++)
				state.beta[c] = state.beta[c]! * beerTransmittance(sigma[c]!, far);
			return;
		}
		if (ctx.fog.length > 0) {
			const tau = Math.exp(-fogDepth(ctx.fog, state.origin, state.direction, far));
			for (let c = 0; c < 3; c++) state.beta[c] = state.beta[c]! * tau;
		}
	};

	let step = 0;
	for (;;) {
		if (step >= maxDepth) {
			stats.depthCaps += 1;
			terminalFallback = true;
			qualified = false;
			labels.add('terminal-depth-cap');
			termination = {
				reason: 'max-depth',
				order: step,
				label: 'terminal-depth-cap',
				terminalApproximation: true,
				omittedMassBound: maxRgb(state.beta),
			};
			break;
		}
		const known = step === 0 ? input.first : undefined;
		const result =
			known ??
			queryOpticalScene(ctx.scene, {
				kind: 'nearest',
				ray: {
					origin: state.origin,
					direction: state.direction,
					mip: 0,
					...(state.from ? { from: state.from } : {}),
				},
			});
		if (!known) stats.queries += 1;
		stats.triangles += result.work.triangles;
		if (stats.triangles > maxTriangles) {
			stats.workCaps += 1;
			terminalFallback = true;
			qualified = false;
			labels.add('terminal-work-cap');
			termination = {
				reason: 'max-triangles',
				order: step,
				label: 'terminal-work-cap',
				terminalApproximation: true,
				omittedMassBound: maxRgb(state.beta),
			};
			break;
		}
		if (result.status === 'uncertain') {
			qualified = false;
			labels.add('unresolved-uncertain');
			termination = {
				reason: `uncertain:${result.reason}`,
				order: step,
				label: 'unresolved-uncertain',
				terminalApproximation: false,
				omittedMassBound: maxRgb(state.beta),
			};
			break;
		}
		if (result.status !== 'hit') {
			if (state.stack.length > 0) {
				stats.stackMismatch += 1;
				qualified = false;
				labels.add('stack-mismatch');
				termination = {
					reason: 'stack-mismatch',
					order: step,
					label: 'stack-mismatch',
					terminalApproximation: false,
					omittedMassBound: maxRgb(state.beta),
				};
			} else {
				termination = {
					reason: 'environment',
					order: step,
					label: 'environment-no-emitter',
					terminalApproximation: false,
					omittedMassBound: 0,
				};
			}
			break;
		}
		const hit = result.hit;
		if (bounce && pathLettersEyeToLight.length === bounce.eyeOrder + 1)
			bounce.inverseReach ||= 1 / Math.max(1e-6, bounce.breadth * hit.distance);
		if (aim) {
			let met: OpticalHit | null = hit;
			if (hit.mediumInterface.kind === 'thin-sheet') {
				const behind = behindSheet(ctx.scene, hit, state.direction);
				aim.travelled = hit.distance;
				met = behind && { ...behind.hit, distance: behind.distance };
			}
			const factor = resolveAim(input.guide!, aim, state.direction, met);
			aim = null;
			if (!(factor > 0)) {
				termination = aimedAway(step);
				break;
			}
			for (let c = 0; c < 3; c++) state.beta[c] = state.beta[c]! * factor;
			// Aiming must not decide how long a path lives (see `settleAim`).
			state.etaScale /= factor;
		}
		applySegmentTransmittance(hit.distance);
		if (!(state.beta[0] > 0 || state.beta[1] > 0 || state.beta[2] > 0)) {
			termination = {
				reason: 'attenuated-to-zero',
				order: step,
				label: 'attenuated-to-zero',
				terminalApproximation: false,
				omittedMassBound: 0,
			};
			break;
		}
		stats.vertices += 1;
		step += 1;
		const face = hit.mediumInterface;
		if (face.kind === 'thin-sheet') {
			const scatter = scatterForwardSheet(hit, state.direction, band.lambda, sampler.next(), () =>
				sampler.next(),
			);
			if (scatter.outcome === 'absorbed') {
				termination = {
					reason: scatter.reason,
					order: step,
					label: 'sheet-absorbed',
					terminalApproximation: false,
					omittedMassBound: 0,
				};
				break;
			}
			if (scatter.fallbackConstant) labels.add('sheet-constant-fallback');
			if ((face.roughness ?? 0) > 0) labels.add('pane-rough-sheet');
			else labels.add('pane-delta-roughness');
			for (let c = 0; c < 3; c++) state.beta[c] = state.beta[c]! * scatter.weight[c]!;
			// A8: rough-sheet transmission scatters, so it is S like the reflection.
			if (scatter.outcome === 'reflect' || (face.roughness ?? 0) > 0) {
				const walkStep = stepEyeWalk(
					{ allowQ: state.allowQ, gap: state.gap },
					{ kind: 'surface', hasQ: false, hasU: false, continuation: 'S' },
				);
				state.allowQ = walkStep.stateAfter.allowQ;
				state.gap = walkStep.stateAfter.gap;
				pathLettersEyeToLight.push('S');
				state.direction = scatter.outgoingDirection;
				state.origin = hit.position;
				state.from = {
					position: hit.position,
					normal: hit.normal,
					positionError: hit.positionError,
				};
				state.lastPath = hit.instancePath;
				labels.add(scatter.outcome === 'reflect' ? 'sheet-reflection' : 'sheet-rough-transmission');
			} else {
				const physicalBreak = scatter.breaksExchange;
				const gapBreak = sheetTransmissionSetsExchangeGap(exchangePolicy, physicalBreak);
				const walkStep = stepEyeWalk(
					{ allowQ: state.allowQ, gap: state.gap },
					{
						kind: 'sheet-transmission',
						breaksExchange: gapBreak,
					},
				);
				state.allowQ = walkStep.stateAfter.allowQ;
				state.gap = walkStep.stateAfter.gap;
				pathLettersEyeToLight.push('T');
				state.origin = hit.position;
				state.from = {
					position: hit.position,
					normal: hit.normal,
					positionError: hit.positionError,
				};
				state.lastPath = hit.instancePath;
				if (!physicalBreak) labels.add('unit-sheet-transmission');
				else labels.add('sheet-exchange-break-physical');
				if (gapBreak) labels.add('exchange-gap');
			}
		} else if (face.kind === 'dielectric') {
			const medium = face.medium;
			if (duplicateCrossing(state.lastPath, state.stack, hit)) {
				stats.coincident += 1;
				labels.add('identity-connector');
				pathLettersEyeToLight.push('C');
				state.origin = hit.position;
				state.from = {
					position: hit.position,
					normal: hit.normal,
					positionError: hit.positionError,
				};
				state.lastPath = hit.instancePath;
			} else {
				const entering = hit.side === 'front';
				const at = entering
					? -1
					: state.stack.findLastIndex((entry) => entry.path === hit.instancePath);
				if (!entering && at < 0) {
					stats.stackMismatch += 1;
					qualified = false;
					labels.add('stack-mismatch');
					termination = {
						reason: 'stack-mismatch',
						order: step,
						label: 'stack-mismatch',
						terminalApproximation: false,
						omittedMassBound: maxRgb(state.beta),
					};
					break;
				}
				const rest = entering ? state.stack : state.stack.filter((_, index) => index !== at);
				const outside = entering
					? (state.stack[state.stack.length - 1]?.medium ?? null)
					: (rest[rest.length - 1]?.medium ?? null);
				if (
					band.lambda === null &&
					(isDispersive(medium.refraction) ||
						(outside !== null && isDispersive(outside.refraction)))
				) {
					let drivenWavelength: number | null = null;
					if (input.dispersiveReplay) {
						try {
							const replay = replayDispersiveEyeSuffix({
								quadrature: input.dispersiveReplay.quadrature,
								incoming: input.dispersiveReplay.incoming,
								suffix: input.dispersiveReplay.suffix,
								uniform: sampler.next(),
							});
							drivenWavelength = replay.selectedWavelengthNm;
							activeReplay = replay;
						} catch {
							activeReplay = null;
							labels.add('dispersive-eye-suffix-replay-invalid');
						}
					}
					band.lambda =
						drivenWavelength ?? sampleWavelength(input.rotation ?? 0, input.stratum ?? 0);
					const spectralBeta = upsample(state.beta, band.lambda);
					// Every contribution projects as if the wavelength were uniform; the
					// quadrature's own density is corrected here once, for all of them.
					const density = activeReplay ? activeReplay.estimatorWeight * LAMBDA_PDF : 1;
					const weighted = spectralBeta * density;
					state.beta = [weighted, weighted, weighted];
					stats.spectral += 1;
					labels.add('spectral-wavelength-sampled');
				}
				const inner = band.ior(medium);
				const outer = band.ior(outside);
				const surface = {
					eta: entering ? inner / outer : outer / inner,
					roughness: medium.roughness,
				};
				const ns = hit.shading.normal as Vec3;
				const ng = hit.normal as Vec3;
				const wo = neg(state.direction);
				if (dot(wo, ns) <= 0) {
					stats.shadingLeak += 1;
					qualified = false;
					labels.add('shading-leak');
					termination = {
						reason: 'shading-leak',
						order: step,
						label: 'shading-leak',
						terminalApproximation: false,
						omittedMassBound: maxRgb(state.beta),
					};
					break;
				}
				const [tx, bx] = tangentFrame(ns);
				const woL = toLocal(wo, tx, bx, ns);
				const sample = sampleDielectric(
					surface,
					woL,
					sampler.next(),
					sampler.next(),
					sampler.next(),
					'radiance',
				);
				if (!sample) {
					termination = {
						reason: 'dielectric-zero-sample',
						order: step,
						label: 'zero-sample',
						terminalApproximation: false,
						omittedMassBound: maxRgb(state.beta),
					};
					break;
				}
				const wi = toWorld(sample.wi, tx, bx, ns);
				if (dot(wi, ng) * dot(wo, ng) < 0 !== (sample.event === 'transmission')) {
					stats.shadingLeak += 1;
					qualified = false;
					labels.add('shading-leak');
					termination = {
						reason: 'shading-leak',
						order: step,
						label: 'shading-leak',
						terminalApproximation: false,
						omittedMassBound: maxRgb(state.beta),
					};
					break;
				}
				const weight = (sample.f * Math.abs(sample.wi[2])) / sample.pdf;
				if (!Number.isFinite(weight) || weight < 0) {
					qualified = false;
					labels.add('non-finite-throughput');
					termination = {
						reason: 'non-finite-throughput',
						order: step,
						label: 'non-finite-throughput',
						terminalApproximation: false,
						omittedMassBound: maxRgb(state.beta),
					};
					break;
				}
				scaleBeta(state.beta, [1, 1, 1], weight);
				if (sample.event === 'transmission') {
					state.etaScale *= sample.etap * sample.etap;
					if (entering) {
						if (state.stack.length >= MAX_STACK) {
							stats.stackOverflow += 1;
							qualified = false;
							labels.add('stack-overflow');
							termination = {
								reason: 'stack-overflow',
								order: step,
								label: 'stack-overflow',
								terminalApproximation: false,
								omittedMassBound: maxRgb(state.beta),
							};
							break;
						}
						state.stack.push({ path: hit.instancePath, medium });
					} else {
						state.stack = [...rest];
					}
				}
				const walkStep = stepEyeWalk(
					{ allowQ: state.allowQ, gap: state.gap },
					{ kind: 'surface', hasQ: false, hasU: false, continuation: 'S' },
				);
				state.allowQ = walkStep.stateAfter.allowQ;
				state.gap = walkStep.stateAfter.gap;
				pathLettersEyeToLight.push('S');
				labels.add(sample.delta ? 'delta-event' : 'rough-dielectric');
				state.direction = wi;
				state.origin = hit.position;
				state.from = {
					position: hit.position,
					normal: hit.normal,
					positionError: hit.positionError,
				};
				state.lastPath = hit.instancePath;
			}
		} else {
			const shading = ctx.shading.get(hit.materialId);
			if (!shading) {
				qualified = false;
				labels.add('missing-shading');
				termination = {
					reason: 'unshaded-material',
					order: step,
					label: 'missing-shading',
					terminalApproximation: false,
					omittedMassBound: maxRgb(state.beta),
				};
				break;
			}
			if (!hit.receives) {
				termination = {
					reason: 'non-receiving-surface',
					order: step,
					label: 'non-receiving-surface',
					terminalApproximation: false,
					omittedMassBound: maxRgb(state.beta),
				};
				break;
			}
			for (const label of shading.labels) labels.add(label);
			const ns = hit.shading.normal as Vec3;
			const ng = hit.normal as Vec3;
			const wo = neg(state.direction);
			if (dot(wo, ns) <= 0) {
				stats.shadingLeak += 1;
				qualified = false;
				labels.add('shading-leak');
				termination = {
					reason: 'shading-leak',
					order: step,
					label: 'shading-leak',
					terminalApproximation: false,
					omittedMassBound: maxRgb(state.beta),
				};
				break;
			}
			const side = dot(wo, ng) > 0 ? ng : neg(ng);
			const [tx, bx] = tangentFrame(ns);
			const woL = toLocal(wo, tx, bx, ns);
			const eyeOrder: number = pathLettersEyeToLight.length;
			const familyName = shading.rho.some((value) => value > 0)
				? diffuseResponseFamily(shading)
				: null;
			const solved = bounced && familyName !== null ? input.closure?.radiance(hit) : null;
			if (solved) {
				const { scale } = diffuseClosureScale(shading, woL);
				const response = rgbTuple([solved[0] * scale, solved[1] * scale, solved[2] * scale]);
				const matte = familyName === 'lambert-uncoupled' ? 'Q' : 'U';
				labels.add(CAUSTIC_CLOSURE_EMITTER);
				pendingContributions.push({
					eyeOrder,
					owner: matte === 'Q' ? 'retained-Q' : 'explicit-U',
					term: matte,
					authority: 'g4-caustic-closure',
					emitter: CAUSTIC_CLOSURE_EMITTER,
					sourceId: null,
					eventIds: [],
					side: hit.side,
					medium: state.stack[state.stack.length - 1]?.path ?? 'air',
					response,
					...projectBandContribution(band, state.beta, response),
					labels: [CAUSTIC_CLOSURE_EMITTER],
					fallbackLabel: null,
				});
				if (!hasSpecularLobe(shading)) {
					pathLettersEyeToLight.push(matte);
					termination = {
						reason: CAUSTIC_CLOSURE_EMITTER,
						order: step,
						label: CAUSTIC_CLOSURE_EMITTER,
						terminalApproximation: false,
						omittedMassBound: 0,
					};
					break;
				}
			}
			/** Its matte light is still to be found. */
			const hasDiffuse = familyName !== null && !solved;
			const uInfo = hasDiffuse
				? resolveUHitInfo(input, hit)
				: { available: false as const, reason: 'no-diffuse-lobe' };
			let qResult: CausticQResult | null = null;
			const qProvider = input.qProvider;
			// The closure holds D1's bounce of this light too, so each matte surface shows its own alone.
			const prefixEligible = state.allowQ || state.gap || Boolean(input.closure);
			const qEligible =
				prefixEligible &&
				modeInfo.mode === 'gated-hybrid' &&
				familyName === 'lambert-uncoupled' &&
				qProvider !== undefined;
			if (qEligible && qProvider) {
				stats.qQueries += 1;
				qResult = qProvider.query(hit);
				if (!qResult.ok) labels.add(`q-unavailable:${qResult.reason}`);
				else if (input.closure || input.daylight) {
					const { localExitance, daylightExitance, bounceExitance } = qResult;
					const local = rgbTuple(localExitance);
					if (input.daylight) for (let c = 0; c < 3; c++) local[c]! -= daylightExitance[c]!;
					const bounce = input.closure ? zeroRgb() : rgbTuple(bounceExitance);
					const total: Rgb = [local[0] + bounce[0], local[1] + bounce[1], local[2] + bounce[2]];
					qResult = {
						...qResult,
						radiance: [total[0] / Math.PI, total[1] / Math.PI, total[2] / Math.PI],
						localExitance: local,
						bounceExitance: bounce,
						totalExitance: total,
					};
				}
			}
			const route = hasDiffuse
				? resolveEyeDiffuseRoute({
						policy: modeInfo.mode,
						shading,
						family: hasDiffuse ? familyName : null,
						qAvailable: qResult?.ok === true,
						...(qResult && !qResult.ok ? { qFailureReason: qResult.reason } : {}),
						qStateEligible: prefixEligible,
						uAvailable: (candidate) => uInfo.available && uInfo.family === candidate,
					})
				: ({ kind: 'no-diffuse' } as const);
			if (route.kind === 'gated-out') labels.add('q-prefix-closed');
			if (route.kind === 'withheld') {
				qualified = false;
				const label = `missing-response:${route.reason}`;
				recordOmission(eyeOrder, route.reason, label);
				if (!uInfo.available && uInfo.reason !== 'no-diffuse-lobe')
					labels.add(`u-unavailable:${uInfo.reason}`);
			}
			if (route.kind === 'U' && route.explicitFallback) {
				explicitUUsed = true;
				labels.add('explicit-u-fallback');
			}
			if (input.daylight && hasDiffuse && route.kind !== 'gated-out') {
				const seen = input.daylight.at(
					{ hit, side, frame: [tx, bx, ns], wo: woL, shading, lambda: band.lambda },
					() => sampler.next(),
				);
				const matte = familyName === 'lambert-uncoupled' ? 'Q' : 'U';
				for (const { sourceId, radiance } of seen)
					pendingContributions.push({
						eyeOrder,
						owner: matte === 'Q' ? 'retained-Q' : 'explicit-U',
						term: matte,
						authority: 'g4-gathered-daylight',
						emitter: sourceId,
						sourceId,
						eventIds: [],
						side: hit.side,
						medium: state.stack[state.stack.length - 1]?.path ?? 'air',
						response: radiance,
						// The sampler has already projected a single wavelength.
						...bandedContribution(state.beta, radiance),
						labels: ['gathered-daylight'],
						fallbackLabel: null,
					});
				if (seen.length > 0) labels.add('gathered-daylight');
			}
			const lobe = lobes(shading, woL, !hasDiffuse && familyName !== null);
			const share = input.guide ? AIMED_SHARE * broadShare(lobe) : 0;
			const place = share > 0 ? input.guide!.at(hit.position as Vec3, side) : null;
			const aimed = place
				? aimBounce(input.guide!, place, hit.position as Vec3, share, sampler)
				: null;
			const sample = aimed?.direction
				? scatterSurface(lobe, woL, toLocal(aimed.direction, tx, bx, ns), sampler.next())
				: sampleSurface(lobe, woL, sampler.next(), sampler.next(), sampler.next(), sampler.next());
			let chosenTerm: EyeContinuationTerm;
			if (!sample) chosenTerm = 'end';
			else if (sample.lobe === 'specular') chosenTerm = 'S';
			else chosenTerm = route.kind === 'Q' || route.kind === 'gated-out' ? 'Q' : 'U';
			const walkStep = stepEyeWalk(
				{ allowQ: prefixEligible, gap: state.gap },
				{
					kind: 'surface',
					hasQ: route.kind === 'Q',
					hasU: route.kind === 'U',
					continuation: chosenTerm,
				},
			);
			const spectralLight = (sourceIds: readonly string[]): Rgb[] | null => {
				const table = input.uStore?.table;
				if (band.lambda === null || !uInfo.available || !uInfo.tableLeaf || !table) return null;
				const lights: Rgb[] = [];
				for (const id of sourceIds) {
					const light = evaluateUReceiverTableAt(
						table,
						uInfo.tableLeaf.index,
						table.sourceIds.indexOf(id),
						woL,
						band.lambda,
					);
					if (!light) return null;
					lights.push(light);
				}
				return lights;
			};
			if (walkStep.scoreQ && qResult && qResult.ok) {
				const lights = uInfo.available ? spectralLight(uInfo.sourceIds) : null;
				const direct = lights ? zeroRgb() : null;
				if (direct) for (const light of lights!) addRgb(direct, light);
				recordQ(eyeOrder, hit, qResult, direct);
			}
			if (walkStep.scoreU && route.kind === 'U') {
				if (!uInfo.available) {
					qualified = false;
					recordOmission(eyeOrder, uInfo.reason, `missing-response:${uInfo.reason}`);
				} else {
					const expected = {
						...uInfo.expectedIdentity,
						leafId: uInfo.point.leafId,
					};
					const query: UReceiverQuery = {
						contract: 'g4-u-receiver-query/v1',
						point: uInfo.point,
						expected,
						family: route.family,
						sourceIds: uInfo.sourceIds,
						outgoingDirection: woL,
					};
					stats.uQueries += 1;
					const uResult = uInfo.tableLeaf
						? queryTableLeaf(input.uStore!.identity, input.uStore!.table!, uInfo.tableLeaf, query)
						: queryUReceiver(input.uStore, query);
					if (uResult.ok) {
						recordU(
							eyeOrder,
							hit,
							uResult,
							route.explicitFallback,
							spectralLight(uResult.contributions.map((entry) => entry.sourceId)),
						);
					} else {
						qualified = false;
						const failure = uResult as UReceiverQueryFailure;
						recordOmission(eyeOrder, failure.reason, `missing-response:${failure.reason}`);
					}
				}
			}
			const scoredTerm: 'Q' | 'U' | null = walkStep.scoreQ ? 'Q' : walkStep.scoreU ? 'U' : null;
			const pushScoredLetter = (): void => {
				if (!scoredTerm) return;
				pathLettersEyeToLight.push(
					chosenTerm === 'S' || chosenTerm === 'Q' || chosenTerm === 'U' ? chosenTerm : scoredTerm,
				);
			};
			if (!sample) {
				pushScoredLetter();
				if (aimed?.direction) {
					termination = aimedAway(step);
					break;
				}
				labels.add('no-scattering-lobe');
				termination = {
					reason: 'no-scattering-lobe',
					order: step,
					label: 'no-scattering-lobe',
					terminalApproximation: false,
					omittedMassBound: maxRgb(state.beta),
				};
				break;
			}
			const wi = toWorld(sample.wi, tx, bx, ns);
			if (dot(wi, side) <= 0) {
				pushScoredLetter();
				if (aimed?.direction) {
					termination = aimedAway(step);
					break;
				}
				stats.shadingLeak += 1;
				qualified = false;
				labels.add('shading-leak');
				termination = {
					reason: 'shading-leak',
					order: step,
					label: 'shading-leak',
					terminalApproximation: false,
					omittedMassBound: maxRgb(state.beta),
				};
				break;
			}
			if (aimed && place)
				aim = {
					place,
					route: aimed.route,
					share,
					lobePdf: sample.proposal,
					travelled: 0,
					mirror: -1,
					odds: 1,
				};
			const weightRgb = band.tint(sample.f);
			const weightScale = sample.wi[2] / sample.pdf;
			scaleBeta(state.beta, weightRgb, weightScale);
			if (!state.beta.every(Number.isFinite)) {
				pushScoredLetter();
				qualified = false;
				labels.add('non-finite-throughput');
				termination = {
					reason: 'non-finite-throughput',
					order: step,
					label: 'non-finite-throughput',
					terminalApproximation: false,
					omittedMassBound: maxRgb(state.beta),
				};
				break;
			}
			state.allowQ = walkStep.stateAfter.allowQ;
			state.gap = walkStep.stateAfter.gap;
			// How wide the directions fan out: a dull reflection is as smooth as its lobe is wide.
			const breadth = chosenTerm === 'S' ? ggxAlpha(shading.roughness, 0).y : 1;
			if (!bounced && breadth >= BOUNCE_MIN_BREADTH) {
				if (band.lambda === null)
					bounce = {
						surface: `${hit.instancePath}|${hit.materialId}|${chosenTerm === 'S' ? 'S' : 'D'}`,
						position: hit.position as Vec3,
						normal: ns,
						weight: rgbTuple(state.beta),
						eyeOrder,
						breadth,
						inverseReach: 0,
					};
				bounced = true;
			}
			if (input.leaveBroad && step === 1 && breadth >= BOUNCE_MIN_BREADTH) {
				pathLettersEyeToLight.push(chosenTerm);
				termination = {
					reason: BOUNCE_LEFT,
					order: step,
					label: BOUNCE_LEFT,
					terminalApproximation: false,
					omittedMassBound: 0,
				};
				break;
			}
			if (chosenTerm === 'S') {
				pathLettersEyeToLight.push('S');
				labels.add('specular-continuation');
			} else {
				pathLettersEyeToLight.push(chosenTerm === 'Q' ? 'Q' : 'U');
				labels.add('diffuse-continuation');
				if (route.kind === 'U' && route.explicitFallback) labels.add('explicit-u-fallback');
			}
			state.direction = wi;
			state.origin = hit.position;
			state.from = {
				position: hit.position,
				normal: hit.normal,
				positionError: hit.positionError,
			};
			state.lastPath = hit.instancePath;
		}
		if (!(state.beta[0] > 0 || state.beta[1] > 0 || state.beta[2] > 0)) {
			termination = {
				reason: 'zero-throughput',
				order: step,
				label: 'zero-throughput',
				terminalApproximation: false,
				omittedMassBound: 0,
			};
			break;
		}
		if (!state.beta.every(Number.isFinite)) {
			qualified = false;
			labels.add('non-finite-throughput');
			termination = {
				reason: 'non-finite-throughput',
				order: step,
				label: 'non-finite-throughput',
				terminalApproximation: false,
				omittedMassBound: maxRgb(state.beta),
			};
			break;
		}
		if (step >= rouletteDepth) {
			const survival = Math.min(0.95, Math.max(0, maxRgb(state.beta) * state.etaScale));
			if (survival <= 0 || sampler.next() >= survival) {
				stats.roulette += 1;
				labels.add('roulette-tail');
				termination = {
					reason: 'roulette',
					order: step,
					label: 'roulette-tail',
					terminalApproximation: false,
					omittedMassBound: 0,
				};
				break;
			}
			for (let c = 0; c < 3; c++) state.beta[c] = state.beta[c]! / survival;
		}
	}
	const finalTermination: EyeTermination = termination ?? {
		reason: 'max-steps',
		order: step,
		label: 'terminal-depth-cap',
		terminalApproximation: true,
		omittedMassBound: maxRgb(state.beta),
	};
	const pathWordEyeToLight = pathLettersEyeToLight.join('');
	const pathWord = [...pathLettersEyeToLight].reverse().join('');
	const finalLength = pathLettersEyeToLight.length;
	const contributions: EyeContribution[] = pendingContributions.map((entry) => ({
		tag: {
			kind: 'eye-path-contribution' as const,
			pathTag,
			pixelOwner,
			pathWord,
			eyeOrder: entry.eyeOrder,
			lightOrder: Math.max(0, finalLength - 1 - entry.eyeOrder),
			owner: entry.owner,
			term: entry.term,
			responseClass: entry.term,
			authority: entry.authority,
			emitter: entry.emitter,
			sourceId: entry.sourceId,
			eventIds: entry.eventIds,
			side: entry.side,
			medium: entry.medium,
			measure: 'radiance' as const,
			response: entry.response,
			throughput: entry.throughput,
			rgb: entry.rgb,
			labels: entry.labels,
			fallbackLabel: entry.fallbackLabel,
		},
	}));
	const omissions: EyeOmission[] = pendingOmissions.map((entry) => ({
		reason: entry.reason,
		label: entry.label,
		eyeOrder: entry.eyeOrder,
		lightOrder: Math.max(0, finalLength - 1 - entry.eyeOrder),
	}));
	const retainedQ = zeroRgb();
	const explicitU = zeroRgb();
	const bySource: Record<string, Rgb> = {};
	for (const contribution of contributions) {
		if (contribution.tag.owner === 'retained-Q') addRgb(retainedQ, contribution.tag.rgb);
		else addRgb(explicitU, contribution.tag.rgb);
		const sourceKey = contribution.tag.sourceId ?? contribution.tag.emitter;
		if (!bySource[sourceKey]) bySource[sourceKey] = zeroRgb();
		addRgb(bySource[sourceKey]!, contribution.tag.rgb);
	}
	const radiance: Rgb = [
		retainedQ[0] + explicitU[0],
		retainedQ[1] + explicitU[1],
		retainedQ[2] + explicitU[2],
	];
	const byOrder = contributions
		.map((contribution) => ({
			eyeOrder: contribution.tag.eyeOrder,
			lightOrder: contribution.tag.lightOrder,
			owner: contribution.tag.owner,
			term: contribution.tag.term,
			rgb: contribution.tag.rgb,
		}))
		.sort(
			(a, b) =>
				a.lightOrder - b.lightOrder ||
				a.eyeOrder - b.eyeOrder ||
				(a.term === b.term ? 0 : a.term === 'Q' ? -1 : 1),
		);
	const fallbackLabels = [...labels].filter(
		(label) =>
			label === 'explicit-u-fallback' ||
			label === 'g3-only-fallback' ||
			label.startsWith('terminal-') ||
			label.startsWith('missing-response:'),
	);
	const sample: EyePathSample = {
		ok: true as const,
		mode: modeInfo.mode,
		radiance,
		contributions,
		bounce,
		ownership: {
			retainedQ,
			explicitU,
			total: radiance,
			bySource,
			byOrder,
		},
		omissions,
		termination: finalTermination,
		labels: [...labels],
		fallback: {
			explicitU: explicitUUsed,
			g3Only: false,
			terminal: terminalFallback || finalTermination.terminalApproximation,
			labels: fallbackLabels,
		},
		pathWord,
		pathWordEyeToLight,
		qualified: qualified && radiance.every(Number.isFinite),
		stats,
	};
	return input.transient ? sample : freezeTrustedResult(sample);
}
