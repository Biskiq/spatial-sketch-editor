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
import {
	civilDateKey,
	searchSunlight,
	type SeasonalSeeds,
	type SearchCost,
	type SunlightSearch,
	type SunSeason,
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
export type { SunlightAcceptance, SunlightLocks } from './sunlight-acceptance';
export type { SunlightCandidate } from './sunlight-candidate';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

export const DEFAULT_ANGULAR_TOLERANCE_DEGREES = 0.05;
export const DEFAULT_METRIC_TOLERANCE_METERS = 0.01;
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
	readonly aperture: { readonly id: string; readonly point: Vec3 };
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

export type SunlightBranch = {
	readonly startUtc: number;
	readonly endUtc: number;
	readonly bestUtc: number;
	readonly season: SunSeason;
	readonly visibleFromUtc: number | null;
	readonly visibleToUtc: number | null;
	readonly testedSeconds: number;
};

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
	readonly complete: boolean;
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
		complete: false,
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
				aperture: request.aperture.point,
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
				)
			: null,
		domain: {
			startUtc: domain.startUtc,
			endUtc: domain.endUtc,
			civilStart: civilDateKey(domain.days[0]!),
			civilEnd: civilDateKey(domain.days[domain.days.length - 1]!),
			days: domain.days.length,
		},
		complete: true,
		...(direction ? { pinnedDirection: direction } : {}),
	};
}

function outcomeOf(
	candidates: readonly SunlightCandidate[],
	rejected: readonly SunlightCandidate[],
	closest: SunlightCandidate | null,
	complete: boolean,
	searchComplete: boolean,
	branchCount: number,
): { status: InverseSunlightStatus; reason: string } {
	const definitive = candidates.filter((candidate) => candidate.certificate.definitive);
	if (definitive.length > 0)
		return {
			status: 'certified',
			reason: `${definitive.length} certified sun placement${definitive.length === 1 ? '' : 's'}`,
		};
	if (candidates.length > 0)
		return { status: 'approximate', reason: 'no-qualified-visibility-model' };
	if (!complete)
		return {
			status: 'indeterminate',
			reason: searchComplete ? 'visibility-budget-exhausted' : 'bounded-search-unresolved',
		};
	if (branchCount === 0)
		return { status: 'unreachable', reason: 'no-sun-within-tolerance-in-the-requested-calendar' };
	const witness = rejected[0] ?? closest;
	const status: InverseSunlightStatus =
		witness?.certificate.status === 'below-horizon'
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

function certifyBranches(
	search: SunlightSearch,
	sky: SceneGeographicSky,
	baseUtc: number,
	certify: (utc: number) => SunlightCertificate | null,
	complete: () => boolean,
): {
	candidates: SunlightCandidate[];
	rejected: SunlightCandidate[];
	branches: SunlightBranch[];
} {
	const candidates: SunlightCandidate[] = [];
	const rejected: SunlightCandidate[] = [];
	const branches: SunlightBranch[] = [];
	for (const branch of search.branches) {
		let tested = 0;
		let visibleFrom: number | null = null;
		let visibleTo: number | null = null;
		let runFrom: number | null = null;
		let runTo: number | null = null;
		let runBest: SunlightCertificate | null = null;
		let rejectedBest: SunlightCertificate | null = null;
		const flushRun = () => {
			if (runFrom === null || runTo === null || runBest === null) return;
			if (visibleFrom === null) visibleFrom = runFrom;
			visibleTo = runTo;
			candidates.push(candidateOf(runBest, 'natural', sky, baseUtc, runFrom, runTo, branch.season));
			runFrom = null;
			runTo = null;
			runBest = null;
		};
		for (let seconds = branch.startUtc; seconds <= branch.endUtc; seconds++) {
			const certificate = certify(seconds);
			if (!certificate) break;
			tested++;
			if (certificate.status === 'visible' || certificate.status === 'approximate') {
				if (runFrom === null) runFrom = seconds;
				runTo = seconds;
				if (!runBest || certificate.angularErrorDegrees < runBest.angularErrorDegrees)
					runBest = certificate;
			} else {
				flushRun();
				if (!rejectedBest || certificate.angularErrorDegrees < rejectedBest.angularErrorDegrees)
					rejectedBest = certificate;
			}
		}
		flushRun();
		if (rejectedBest)
			rejected.push(
				candidateOf(
					rejectedBest,
					'natural',
					sky,
					baseUtc,
					rejectedBest.utcSeconds,
					rejectedBest.utcSeconds,
					branch.season,
				),
			);
		branches.push({
			startUtc: branch.startUtc,
			endUtc: branch.endUtc,
			bestUtc: branch.bestUtc,
			season: branch.season,
			visibleFromUtc: visibleFrom,
			visibleToUtc: visibleTo,
			testedSeconds: tested,
		});
		if (!complete()) break;
	}
	return { candidates, rejected, branches };
}

export function inverseSunlight(request: InverseSunlightRequest): InverseSunlightResult {
	const tolerance = toleranceOf(request);
	if (!(tolerance.angularDegrees > 0) || tolerance.angularDegrees > 5)
		return emptyResult('invalid', 'angular-tolerance-out-of-range', tolerance);
	if (!(tolerance.metricMeters >= 0) || !Number.isFinite(tolerance.metricMeters))
		return emptyResult('invalid', 'metric-tolerance-out-of-range', tolerance);
	if (!(tolerance.clearFraction >= 0) || tolerance.clearFraction > 1)
		return emptyResult('invalid', 'clear-fraction-out-of-range', tolerance);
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
		return { ...emptyResult('unreachable', 'target-below-horizon', tolerance), complete: true };
	const calendar = request.calendar ?? { kind: 'day' };
	const domain = domainOf(request.sky, calendar, locks);
	if (typeof domain === 'string') return emptyResult('invalid', domain, tolerance);
	const startedAt = performance.now();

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
			aperture: request.aperture.point,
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

	const { candidates, rejected, branches } = certifyBranches(
		search,
		request.sky,
		request.sky.instant.utcSeconds,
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
			)
		: null;
	const complete = search.complete && certificationComplete;
	const { status, reason } = outcomeOf(
		candidates,
		rejected,
		closest,
		complete,
		search.complete,
		search.branches.length,
	);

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
		complete,
	};
}

export type ArtisticSunlightRequest = {
	readonly sky: SceneGeographicSky;
	readonly aperture: { readonly id: string; readonly point: Vec3 };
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
		aperture: request.aperture.point,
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
