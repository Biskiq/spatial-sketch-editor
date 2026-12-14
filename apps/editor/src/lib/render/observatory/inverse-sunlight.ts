/**
 * E3 · Put sunlight at an authored point: one transient, forward-certified
 * inverse query over the accepted geographic World.
 *
 * The target is the body-centre direction `u = normalize(a − p)` from an
 * authored receiver point `p` through a selected covered point `a` of an
 * architectural aperture. The query searches a bounded civil-date interval for
 * every interval in which the actual LF4 Sun passes within the agreed angular
 * tolerance, certifies each second with E1, E2, V1 and G1, and returns ranked
 * natural proposals. It writes nothing and persists no constraint.
 *
 * A proposal is accepted only through the existing `scene-geographic-sky-update`
 * planner, as one patch: the UTC second for Natural, or `artistic.sunDirection`
 * for an explicit Artistic pin. Undo is the existing history. An unreachable,
 * occluded, atmospheric or indeterminate result leaves the accepted source
 * untouched.
 *
 * Distinctions are kept, never folded together:
 * - geometric reachability (angular error, horizon, forward projection);
 * - occlusion (V1 aperture path and per-disc-sample escape);
 * - atmospheric visibility (E1 transit, E2 cloud attenuation);
 * - approximation (no V1 visibility model, or a partial disc above threshold);
 * - indeterminate (uncertain V1 directions or an unresolved bounded search).
 */

import type { SceneGeographicSky } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import { certifySunlightAt, type SunlightCertificate } from './certify';
import type { ApertureReference } from './aperture';
import {
	pinnedCandidateIdentity,
	sunlightProvenance,
	type SunlightBinding,
} from './sunlight-binding';
import { certifyBranches, type SunlightBranch } from './sunlight-branches';
import {
	civilDateKey,
	DEFAULT_ANGULAR_RATE_DEGREES_PER_SECOND,
	searchSunlight,
	type SeasonalSeeds,
	type SearchCost,
} from './search';
import { receiverIssue, receiverNormal, receiverPoint, type Receiver } from './receiver';
import { domainOf, type SunlightDomain } from './sunlight-domain';
import {
	candidateOf,
	compareCandidates,
	normalizeDirection,
	type SunlightCandidate,
} from './sunlight-candidate';
import type { SunlightLocks } from './sunlight-acceptance';

export { clearArtisticSunlight, sunlightAcceptance } from './sunlight-acceptance';
export type {
	SunlightAcceptance,
	SunlightAcceptanceContext,
	SunlightLocks,
} from './sunlight-acceptance';
export type { SunlightCandidate } from './sunlight-candidate';
export { retainSunlightCandidate } from './sunlight-retention';
export type { SunlightRetention } from './sunlight-retention';
export type { SunlightBinding, SunlightProvenance } from './sunlight-binding';
export type { SunlightBranch } from './sunlight-branches';
export { apertureKey } from './aperture';
export type {
	ApertureEvaluation,
	ApertureReference,
	EvaluatedAperture,
} from './aperture';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

export const DEFAULT_ANGULAR_TOLERANCE_DEGREES = 0.05;
export const DEFAULT_METRIC_TOLERANCE_METERS = 0.01;
/**
 * Default majority of the finite disc. A definitive pass needs the resolved
 * clear samples to meet this fraction; any unresolved sample keeps the result
 * non-definitive even when the current count cannot change that verdict.
 */
export const DEFAULT_CLEAR_FRACTION = 0.5;
export const DEFAULT_DISC_SAMPLES = 64;
export const DEFAULT_MAX_CERTIFICATIONS = 20_000;

export type SunlightCalendar =
	| { readonly kind: 'day' }
	| { readonly kind: 'date'; readonly date: string }
	| {
			readonly kind: 'interval';
			readonly startDate: string;
			readonly endDate: string;
	  };

export type InverseSunlightRequest = {
	readonly sky: SceneGeographicSky;
	readonly calendar?: SunlightCalendar;
	readonly locks?: SunlightLocks;
	readonly aperture: ApertureReference;
	/** The accepted source the proposal is bound to; absence is non-acceptable. */
	readonly binding?: SunlightBinding;
	readonly receiver: Receiver;
	/** The authored receiver point; defaults to the receiver's own point. */
	readonly receiverPoint?: Vec3;
	readonly angularToleranceDegrees?: number;
	readonly metricToleranceMeters?: number;
	readonly clearFraction?: number;
	readonly discSamples?: number;
	readonly scene?: OpticalScene;
	readonly maxNodes?: number;
	readonly maxCertifications?: number;
	readonly angularRateDegreesPerSecond?: number;
};

export type InverseSunlightStatus =
	| 'certified'
	| 'approximate'
	| 'indeterminate'
	| 'unreachable'
	| 'occluded'
	| 'atmospheric'
	| 'partial-disc'
	| 'below-horizon'
	| 'missed-receiver'
	| 'out-of-tolerance'
	| 'invalid'
	| 'artistic-pin';

export type VisibilityCost = {
	readonly seconds: number;
	readonly rays: number;
	readonly triangles: number;
	readonly elapsedMilliseconds: number;
};

export type InverseSunlightResult = {
	readonly status: InverseSunlightStatus;
	readonly reason: string;
	/** Accept-eligible proposals, ranked. */
	readonly candidates: readonly SunlightCandidate[];
	/** Every later proposal, including other seasons and dates. */
	readonly alternates: readonly SunlightCandidate[];
	/** Closest tested witness for each non-visible cause; never used as a proposal. */
	readonly rejected: readonly SunlightCandidate[];
	/** The closest tested Sun direction, whether or not it is within tolerance. */
	readonly closest: SunlightCandidate | null;
	readonly branches: readonly SunlightBranch[];
	readonly searchCost: SearchCost;
	readonly visibilityCost: VisibilityCost;
	readonly domain: {
		readonly startUtc: number;
		readonly endUtc: number;
		readonly civilStart: string;
		readonly civilEnd: string;
		readonly days: number;
	} | null;
	readonly tolerance: {
		readonly angularDegrees: number;
		readonly metricMeters: number;
		readonly clearFraction: number;
	};
	readonly seeds: SeasonalSeeds | null;
	/** Every integer second in the domain was enumerated or pruned by proof. */
	readonly temporalComplete: boolean;
	/** Every branch second selected by the temporal result was certified. */
	readonly opticalComplete: boolean;
	/** The certification evaluation budget ran out before that completion. */
	readonly budgetExhausted: boolean;
	/** Every tested branch second reached a resolved optical visibility decision. */
	readonly opticalResolved: boolean;
	/**
	 * The best unresolved visibility witness of each branch. It is never a
	 * proposal and never a negative: an unresolved decision stays visible even
	 * when a better-ranked rejected witness exists.
	 */
	readonly unresolved: readonly SunlightCandidate[];
	readonly pinnedDirection?: Vec3;
};

function emptyResult(
	status: InverseSunlightStatus,
	reason: string,
	tolerance: InverseSunlightResult['tolerance'],
): InverseSunlightResult {
	return {
		status,
		reason,
		candidates: [],
		alternates: [],
		rejected: [],
		closest: null,
		branches: [],
		searchCost: {
			days: 0,
			nodes: 0,
			evaluations: 0,
			pruned: 0,
			unresolvedSeconds: 0,
			seeded: 0,
			exhausted: false,
		},
		visibilityCost: { seconds: 0, rays: 0, triangles: 0, elapsedMilliseconds: 0 },
		domain: null,
		tolerance,
		seeds: null,
		temporalComplete: false,
		opticalComplete: false,
		budgetExhausted: false,
		opticalResolved: true,
		unresolved: [],
	};
}

function pinnedResult(
	request: InverseSunlightRequest,
	target: Vec3,
	tolerance: InverseSunlightResult['tolerance'],
	discSamples: number,
	domain: SunlightDomain,
): InverseSunlightResult {
	const p = request.receiverPoint ?? receiverPoint(request.receiver);
	const direction = normalizeDirection(request.sky.artistic!.sunDirection!);
	const certificate = direction
		? certifySunlightAt({
				sky: request.sky,
				scene: request.scene,
				aperture: request.aperture,
				receiver: request.receiver,
				receiverPoint: p,
				target,
				utcSeconds: request.sky.instant.utcSeconds,
				angularToleranceDegrees: tolerance.angularDegrees,
				metricToleranceMeters: tolerance.metricMeters,
				clearFraction: tolerance.clearFraction,
				discSamples,
				pinnedDirection: direction,
			})
		: null;
	return {
		...emptyResult('artistic-pin', 'artistic-sun-direction-overrides-ephemeris', tolerance),
		closest: certificate
			? candidateOf(
					certificate,
					'artistic',
					request.sky,
					request.sky.instant.utcSeconds,
					certificate.utcSeconds,
					certificate.utcSeconds,
					'turning',
					pinnedCandidateIdentity(
						sunlightProvenance(request.sky, request.aperture, request.scene, request.binding),
					),
				)
			: null,
		domain: {
			startUtc: domain.startUtc,
			endUtc: domain.endUtc,
			civilStart: civilDateKey(domain.days[0]!),
			civilEnd: civilDateKey(domain.days[domain.days.length - 1]!),
			days: domain.days.length,
		},
		temporalComplete: true,
		opticalComplete: true,
		...(direction ? { pinnedDirection: direction } : {}),
	};
}

export type SunlightOutcomeInput = {
	readonly candidates: readonly SunlightCandidate[];
	readonly rejected: readonly SunlightCandidate[];
	/** Tested seconds whose visibility decision stayed unresolved. */
	readonly unresolved: readonly SunlightCandidate[];
	readonly closest: SunlightCandidate | null;
	readonly temporalComplete: boolean;
	readonly opticalComplete: boolean;
	readonly branchCount: number;
};

export type SunlightOutcome = { readonly status: InverseSunlightStatus; readonly reason: string };

export function sunlightOutcome(input: SunlightOutcomeInput): SunlightOutcome {
	const { candidates, rejected, unresolved, closest } = input;
	const { temporalComplete, opticalComplete, branchCount } = input;
	const definitive = candidates.filter((candidate) => candidate.certificate.definitive);
	if (definitive.length > 0)
		return {
			status: 'certified',
			reason: `${definitive.length} certified sun placement${definitive.length === 1 ? '' : 's'}`,
		};
	if (candidates.length > 0)
		return { status: 'approximate', reason: 'no-qualified-visibility-model' };
	// Temporal and optical completion are separate statements. A complete
	// temporal enumeration with an exhausted certification budget is still
	// indeterminate, not a negative result.
	if (!temporalComplete) return { status: 'indeterminate', reason: 'bounded-search-unresolved' };
	if (!opticalComplete) return { status: 'indeterminate', reason: 'visibility-budget-exhausted' };
	// Completion is not resolution. A tested second whose visibility decision
	// stayed unresolved keeps the result indeterminate even when every requested
	// evaluation ran, and even when another rejected witness ranks first.
	if (unresolved.length > 0) return { status: 'indeterminate', reason: 'visibility-uncertainty' };
	if (branchCount === 0)
		return { status: 'unreachable', reason: 'no-sun-within-tolerance-in-the-requested-calendar' };
	const witness = rejected[0] ?? closest;
	const status: InverseSunlightStatus =
		witness?.certificate.status === 'invalid-aperture'
			? 'invalid'
			: witness?.certificate.status === 'below-horizon'
				? 'below-horizon'
				: witness?.certificate.status === 'atmospheric'
					? 'atmospheric'
					: witness?.certificate.status === 'partial-disc'
						? 'partial-disc'
						: witness?.certificate.status === 'missed-receiver'
							? 'missed-receiver'
							: witness?.certificate.status === 'out-of-tolerance'
								? 'out-of-tolerance'
								: witness?.certificate.status === 'indeterminate'
									? 'indeterminate'
									: 'occluded';
	const reason =
		status === 'atmospheric'
			? 'cloud-attenuation-below-threshold'
			: status === 'partial-disc'
				? 'disc-clear-fraction-below-threshold'
				: status === 'below-horizon'
					? 'sun-below-effective-horizon'
					: status === 'missed-receiver'
						? 'beam-misses-the-intended-receiver'
						: status === 'out-of-tolerance'
							? 'angular-or-metric-tolerance-not-reached'
							: status === 'indeterminate'
								? 'visibility-uncertainty'
								: status === 'invalid'
									? 'selected-opening-not-qualified'
									: 'aperture-or-disc-occluded';
	return { status, reason };
}

/**
 * The complete transient query. It performs no write, creates no persistent
 * constraint and never uses a camera or a time-zone database.
 */
const toleranceOf = (request: InverseSunlightRequest): InverseSunlightResult['tolerance'] => ({
	angularDegrees: request.angularToleranceDegrees ?? DEFAULT_ANGULAR_TOLERANCE_DEGREES,
	metricMeters: request.metricToleranceMeters ?? DEFAULT_METRIC_TOLERANCE_METERS,
	clearFraction: request.clearFraction ?? DEFAULT_CLEAR_FRACTION,
});

export function inverseSunlight(request: InverseSunlightRequest): InverseSunlightResult {
	const tolerance = toleranceOf(request);
	if (!(tolerance.angularDegrees > 0) || tolerance.angularDegrees > 5)
		return emptyResult('invalid', 'angular-tolerance-out-of-range', tolerance);
	if (!(tolerance.metricMeters >= 0) || !Number.isFinite(tolerance.metricMeters))
		return emptyResult('invalid', 'metric-tolerance-out-of-range', tolerance);
	if (!(tolerance.clearFraction > 0) || tolerance.clearFraction > 1)
		return emptyResult('invalid', 'clear-fraction-out-of-range', tolerance);
	if (
		request.angularRateDegreesPerSecond !== undefined &&
		(!(request.angularRateDegreesPerSecond > 0) ||
			!Number.isFinite(request.angularRateDegreesPerSecond))
	)
		return emptyResult('invalid', 'angular-rate-bound-out-of-range', tolerance);
	// A caller may spend more than the proven bound but cannot lower it and
	// still receive a complete search. `searchSunlight` keeps its explicit
	// qualification-only override; this public operation does not.
	if (
		request.angularRateDegreesPerSecond !== undefined &&
		request.angularRateDegreesPerSecond < DEFAULT_ANGULAR_RATE_DEGREES_PER_SECOND
	)
		return emptyResult('invalid', 'angular-rate-bound-unsafe', tolerance);
	const discSamples = Math.round(request.discSamples ?? DEFAULT_DISC_SAMPLES);
	if (discSamples < 4 || discSamples > 4096)
		return emptyResult('invalid', 'disc-samples-out-of-range', tolerance);
	const receiverIssueText = receiverIssue(request.receiver);
	if (receiverIssueText) return emptyResult('invalid', receiverIssueText, tolerance);
	if (!request.aperture.point.every(Number.isFinite))
		return emptyResult('invalid', 'non-finite-aperture-point', tolerance);
	const locks = request.locks ?? {};
	if (locks.environment === false) return emptyResult('invalid', 'environment-locked', tolerance);
	const p = request.receiverPoint ?? receiverPoint(request.receiver);
	const toward = sub(request.aperture.point, p);
	const distance = length(toward);
	if (!(distance > 1e-6))
		return emptyResult('invalid', 'coincident-aperture-and-receiver', tolerance);
	const target: Vec3 = [toward[0] / distance, toward[1] / distance, toward[2] / distance];
	if (dot(target, receiverNormal(request.receiver)) <= 0)
		return emptyResult('invalid', 'backwards-target', tolerance);
	if (target[1] <= 0)
		return {
			...emptyResult('unreachable', 'target-below-horizon', tolerance),
			temporalComplete: true,
			opticalComplete: true,
		};
	const calendar = request.calendar ?? { kind: 'day' };
	const domain = domainOf(request.sky, calendar, locks);
	if (typeof domain === 'string') return emptyResult('invalid', domain, tolerance);
	const startedAt = performance.now();
	const source = sunlightProvenance(request.sky, request.aperture, request.scene, request.binding);

	// An Artistic direction overrides the ephemeris. A natural time search has
	// no authority while it is pinned; report the pin's predicted certificate
	// and let the creator clear the pin explicitly.
	if (request.sky.artistic?.sunDirection)
		return pinnedResult(request, target, tolerance, discSamples, domain);

	const search = searchSunlight({
		site: request.sky.site,
		target,
		offsetMinutes: request.sky.instant.offsetMinutes,
		startUtc: domain.startUtc,
		endUtc: domain.endUtc,
		angularToleranceDegrees: tolerance.angularDegrees,
		...(request.angularRateDegreesPerSecond === undefined
			? {}
			: { angularRateDegreesPerSecond: request.angularRateDegreesPerSecond }),
		...(request.maxNodes === undefined ? {} : { maxNodes: request.maxNodes }),
		seedTimes: [request.sky.instant.utcSeconds],
	});

	const maxCertifications = Math.max(
		1,
		Math.floor(request.maxCertifications ?? DEFAULT_MAX_CERTIFICATIONS),
	);
	const certificates = new Map<number, SunlightCertificate>();
	let certificationCount = 0;
	let visibilityRays = 0;
	let visibilityTriangles = 0;
	let certificationComplete = true;
	const certify = (utcSeconds: number): SunlightCertificate | null => {
		const cached = certificates.get(utcSeconds);
		if (cached) return cached;
		if (certificationCount >= maxCertifications) {
			certificationComplete = false;
			return null;
		}
		const certificate = certifySunlightAt({
			sky: request.sky,
			scene: request.scene,
			aperture: request.aperture,
			receiver: request.receiver,
			receiverPoint: p,
			target,
			utcSeconds,
			angularToleranceDegrees: tolerance.angularDegrees,
			metricToleranceMeters: tolerance.metricMeters,
			clearFraction: tolerance.clearFraction,
			discSamples,
		});
		certificates.set(utcSeconds, certificate);
		certificationCount++;
		visibilityRays += certificate.work.rays;
		visibilityTriangles += certificate.work.triangles;
		return certificate;
	};

	const { candidates, rejected, unresolved, branches } = certifyBranches(
		search,
		request.sky,
		request.sky.instant.utcSeconds,
		source,
		certify,
		() => certificationComplete,
	);

	candidates.sort(compareCandidates);
	rejected.sort(compareCandidates);
	const closestCertificate = search.closest ? certify(search.closest.utcSeconds) : null;
	const closest = closestCertificate
		? candidateOf(
				closestCertificate,
				'natural',
				request.sky,
				request.sky.instant.utcSeconds,
				closestCertificate.utcSeconds,
				closestCertificate.utcSeconds,
				'turning',
				pinnedCandidateIdentity(source),
			)
		: null;
	const temporalComplete = search.complete;
	const opticalComplete = certificationComplete;
	const budgetExhausted = !certificationComplete;
	const opticalResolved = unresolved.length === 0;
	const { status, reason } = sunlightOutcome({
		candidates,
		rejected,
		unresolved,
		closest,
		temporalComplete,
		opticalComplete,
		branchCount: search.branches.length,
	});

	return {
		status,
		reason,
		candidates,
		alternates: candidates.slice(1),
		rejected,
		closest,
		branches,
		searchCost: search.cost,
		visibilityCost: {
			seconds: certificationCount,
			rays: visibilityRays,
			triangles: visibilityTriangles,
			elapsedMilliseconds: performance.now() - startedAt,
		},
		domain: {
			startUtc: domain.startUtc,
			endUtc: domain.endUtc,
			civilStart: civilDateKey(domain.days[0]!),
			civilEnd: civilDateKey(domain.days[domain.days.length - 1]!),
			days: domain.days.length,
		},
		tolerance,
		seeds: search.seeds,
		temporalComplete,
		opticalComplete,
		budgetExhausted,
		opticalResolved,
		unresolved,
	};
}

export type ArtisticSunlightRequest = {
	readonly sky: SceneGeographicSky;
	readonly aperture: ApertureReference;
	readonly binding?: SunlightBinding;
	readonly receiver: Receiver;
	readonly receiverPoint?: Vec3;
	/** The explicit Artistic direction; defaults to the aperture-beam target. */
	readonly direction?: Vec3;
	readonly clearFraction?: number;
	readonly discSamples?: number;
	readonly scene?: OpticalScene;
	readonly angularToleranceDegrees?: number;
	readonly metricToleranceMeters?: number;
};

/**
 * Predict one explicit Artistic Sun direction. It is never a natural proposal:
 * the caller chooses the pin, and the physical recipe still has to pass V1.
 * An opaque wall therefore refuses it exactly as it refuses the natural beam.
 */
export function proposeArtisticSunlight(
	request: ArtisticSunlightRequest,
): SunlightCandidate | null {
	const p = request.receiverPoint ?? receiverPoint(request.receiver);
	const toward = sub(request.aperture.point, p);
	const distance = length(toward);
	if (!(distance > 1e-6)) return null;
	const target: Vec3 = [toward[0] / distance, toward[1] / distance, toward[2] / distance];
	const direction = request.direction ? normalizeDirection(request.direction) : target;
	if (!direction) return null;
	const certificate = certifySunlightAt({
		sky: request.sky,
		scene: request.scene,
		aperture: request.aperture,
		receiver: request.receiver,
		receiverPoint: p,
		target,
		utcSeconds: request.sky.instant.utcSeconds,
		angularToleranceDegrees: request.angularToleranceDegrees ?? DEFAULT_ANGULAR_TOLERANCE_DEGREES,
		metricToleranceMeters: request.metricToleranceMeters ?? DEFAULT_METRIC_TOLERANCE_METERS,
		clearFraction: request.clearFraction ?? DEFAULT_CLEAR_FRACTION,
		discSamples: request.discSamples ?? DEFAULT_DISC_SAMPLES,
		pinnedDirection: direction,
	});
	return candidateOf(
		certificate,
		'artistic',
		request.sky,
		request.sky.instant.utcSeconds,
		certificate.utcSeconds,
		certificate.utcSeconds,
		'turning',
		pinnedCandidateIdentity(
			sunlightProvenance(request.sky, request.aperture, request.scene, request.binding),
		),
	);
}

/** Resolve the requested direction for a caller that only has an aperture and receiver. */
export function apertureBeamTarget(
	aperture: Vec3,
	receiver: Vec3,
): { readonly target: Vec3; readonly distance: number } | null {
	const delta = sub(aperture, receiver);
	const distance = length(delta);
	if (!(distance > 1e-6) || !Number.isFinite(distance)) return null;
	return { target: [delta[0] / distance, delta[1] / distance, delta[2] / distance], distance };
}
