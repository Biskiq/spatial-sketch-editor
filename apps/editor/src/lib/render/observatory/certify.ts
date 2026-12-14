/**
 * E3 forward certification of one candidate second.
 *
 * Every accepted proposal reads the same authorities as the World:
 * - LF4 `topocentricSun` for the geometric direction, altitude and distance;
 * - E1 `worldTransmittance` for the actual spectral direct path, with the
 *   visible-disc average and the planet block;
 * - E2 `shadow` for the authored cloud layer at the receiver;
 * - V1 `queryOpticalScene` for the finite aperture path and the Moon-free
 *   environment escape of each sampled Sun-disc direction;
 * - G1 `sampleEmitter` with a cone emitter for the disc footprint, never a
 *   private disc integral.
 *
 * Geometric reachability (angular error, horizon, forward projection) is
 * kept separate from occlusion, heavy cloud attenuation and approximation.
 * A partial disc is sampled and reports its clear fraction with the count of
 * uncertain V1 directions; a certified negative is never reported as
 * unreachable.
 */

import type { CloudLayer, SceneGeographicSky } from '@portfolio/project-model/units';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import {
	angularRadiusDegrees as bodyAngularRadiusDegrees,
	horizontalDirection,
	rec709Luminance,
	resolveCelestialBody,
	siteFrame,
	worldColumnOptics,
	worldTransmittance,
	type CelestialBodyState,
	type LocalFrame,
	type ResolvedCelestialBody,
	type Rgb,
	type Vec3,
} from '../atmosphere';
import { earthRecipeOf } from '../geographic-environment';
import { topocentricSun } from '../environment/ephemeris';
import { coneSolidAngle, sampleEmitter, type ConeEmitter } from '../emitters/sampling';
import { shadow } from '../weather/clouds';
import {
	projectApertureBeam,
	projectedDiscFootprint,
	receiverNormal,
	receiverPoint,
	type Projection,
	type Receiver,
} from './receiver';

const DEGREES = Math.PI / 180;
const RADIANS = 180 / Math.PI;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

export type SunlightCause =
	| 'geometric-reachability'
	| 'below-horizon'
	| 'partial-horizon'
	| 'missed-receiver'
	| 'metric-outside-tolerance'
	| 'angular-outside-tolerance'
	| 'occlusion'
	| 'partial-disc'
	| 'atmospheric-attenuation'
	| 'grazing-sensitivity'
	| 'no-visibility-model'
	| 'indeterminate';

export type CertificateStatus =
	| 'visible'
	| 'below-horizon'
	| 'missed-receiver'
	| 'out-of-tolerance'
	| 'occluded'
	| 'partial-disc'
	| 'atmospheric'
	| 'approximate'
	| 'indeterminate';

export type DiscCertificate = {
	readonly fraction: number;
	readonly samples: number;
	readonly visible: number;
	readonly blocked: number;
	readonly uncertain: number;
	/** Mean V1 transmission luminance over the visible samples. */
	readonly meanTransmission: number;
	readonly threshold: number;
	readonly passed: boolean;
	/** False when no V1 scene was supplied and only the horizon fraction is known. */
	readonly qualified: boolean;
};

export type ApertureCertificate =
	| { readonly status: 'clear'; readonly transmission: number }
	| { readonly status: 'blocked'; readonly reason: 'surface' | 'opaque-sheet' }
	| { readonly status: 'uncertain'; readonly reason: string }
	| { readonly status: 'unqualified' };

export type SunlightCertificate = {
	readonly utcSeconds: number;
	readonly direction: Vec3;
	readonly altitudeDegrees: number;
	readonly azimuthDegrees: number;
	readonly declinationDegrees: number;
	readonly angularRadiusDegrees: number;
	readonly geometricVisibleDiscFraction: number;
	readonly angularErrorDegrees: number;
	readonly projection: Projection;
	readonly metric: {
		readonly missMeters: number;
		readonly discFootprintMeters: number;
		readonly limitMeters: number;
		readonly passed: boolean;
	};
	readonly aperture: ApertureCertificate;
	readonly disc: DiscCertificate;
	readonly atmosphere: {
		readonly blockedByPlanet: boolean;
		readonly transmittance: Rgb;
		readonly cloudTransmission: number;
		readonly directNormalIlluminanceLux: number;
		readonly effectiveNormalIlluminanceLux: number;
		readonly heavyCloud: boolean;
	};
	readonly grazing: {
		/** Ground displacement per 0.1° of Sun-altitude error, metres. */
		readonly perTenthDegreeMeters: number;
		/** `H csc² h`, metres per radian. */
		readonly perRadianMeters: number;
		readonly sensitive: boolean;
	};
	readonly causes: readonly SunlightCause[];
	readonly status: CertificateStatus;
	readonly definitive: boolean;
	readonly quality: 'natural' | 'artistic';
	/** V1 work this certificate spent (one ray per aperture and disc sample). */
	readonly work: { readonly rays: number; readonly triangles: number };
};

export type CertificationRequest = {
	readonly sky: SceneGeographicSky;
	readonly frame?: LocalFrame;
	readonly scene?: OpticalScene;
	readonly aperture: Vec3;
	readonly receiver: Receiver;
	/** The authored receiver point; defaults to the receiver's own point. */
	readonly receiverPoint?: Vec3;
	readonly target: Vec3;
	readonly utcSeconds: number;
	readonly angularToleranceDegrees: number;
	readonly metricToleranceMeters: number;
	readonly clearFraction: number;
	readonly discSamples: number;
	/** A G1 sample below this transmission luminance does not count as visible. */
	readonly sampleTransmission?: number;
	/** E2 cloud transmittance below this value reports `atmospheric-attenuation`. */
	readonly minCloudTransmission?: number;
	/** Effective direct normal illuminance below this value is heavy attenuation. */
	readonly minIlluminanceLux?: number;
	/** V1 restart offset for a receiver point on a surface; 2× must stay ≤ 1e-6 m. */
	readonly positionError?: number;
	/** An Artistic pin uses this direction instead of the ephemeris Sun. */
	readonly pinnedDirection?: Vec3;
};

const opticsCache = new WeakMap<SceneGeographicSky, ReturnType<typeof worldColumnOptics>>();

function opticsFor(sky: SceneGeographicSky) {
	let optics = opticsCache.get(sky);
	if (!optics) {
		optics = worldColumnOptics(earthRecipeOf(sky));
		opticsCache.set(sky, optics);
	}
	return optics;
}

function directionAngles(
	direction: Vec3,
	frame: LocalFrame,
): { azimuth: number; altitude: number } {
	const altitude = Math.asin(Math.min(1, Math.max(-1, dot(direction, frame.up)))) * RADIANS;
	let azimuth = Math.atan2(dot(direction, frame.east), dot(direction, frame.north)) * RADIANS;
	if (azimuth < 0) azimuth += 360;
	return { azimuth, altitude };
}

type Trace =
	| { readonly status: 'clear'; readonly transmission: Rgb }
	| { readonly status: 'blocked'; readonly reason: 'surface' | 'opaque-sheet' }
	| { readonly status: 'uncertain'; readonly reason: string };

function trace(
	scene: OpticalScene,
	origin: Vec3,
	normal: Vec3,
	direction: Vec3,
	positionError: number,
	work: { rays: number; triangles: number },
	far?: number,
): Trace {
	const side = dot(normal, direction) >= 0 ? 1 : -1;
	const shift = 2 * positionError * side;
	const start: Vec3 = [
		origin[0] + normal[0] * shift,
		origin[1] + normal[1] * shift,
		origin[2] + normal[2] * shift,
	];
	const result = queryOpticalScene(scene, {
		kind: 'incident',
		ray: {
			origin: start,
			direction,
			mip: 0,
			blockBackfaces: true,
			...(far === undefined ? {} : { far }),
		},
	});
	work.rays++;
	work.triangles += result.work.triangles;
	if (result.status === 'uncertain') return { status: 'uncertain', reason: result.reason };
	if (result.status !== 'incident')
		return { status: 'uncertain', reason: `unexpected-${result.status}` };
	if (result.termination === 'surface') return { status: 'blocked', reason: 'surface' };
	const luminance = rec709Luminance(result.transmission);
	return luminance > 0
		? { status: 'clear', transmission: result.transmission }
		: { status: 'blocked', reason: 'opaque-sheet' };
}

function discSamplesOf(count: number): { side: number; total: number } {
	const side = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, Math.floor(count)))));
	return { side, total: side * side };
}

function certifyDisc(
	request: CertificationRequest,
	authoredPoint: Vec3,
	frame: LocalFrame,
	sunDirection: Vec3,
	angularRadiusRadians: number,
	aperture: ApertureCertificate,
	geometricFraction: number,
	work: { rays: number; triangles: number },
): DiscCertificate {
	const sampleCount = discSamplesOf(request.discSamples);
	const threshold = Math.min(1, Math.max(0, request.clearFraction));
	const sampleTransmission = request.sampleTransmission ?? 0.01;
	const receiverSide = receiverNormal(request.receiver);
	let visible = 0;
	let blocked = 0;
	let uncertain = 0;
	let transmissionSum = 0;
	if (request.scene) {
		const emitter: ConeEmitter = {
			kind: 'cone',
			direction: sunDirection,
			angularRadius: angularRadiusRadians,
		};
		for (let y = 0; y < sampleCount.side; y++) {
			for (let x = 0; x < sampleCount.side; x++) {
				const sample = sampleEmitter(
					emitter,
					authoredPoint,
					(x + 0.5) / sampleCount.side,
					(y + 0.5) / sampleCount.side,
				);
				if (!sample) {
					blocked++;
					continue;
				}
				if (dot(sample.direction, frame.up) <= 0) {
					blocked++;
					continue;
				}
				const result = trace(
					request.scene,
					authoredPoint,
					receiverSide,
					sample.direction,
					request.positionError ?? 1e-7,
					work,
				);
				if (result.status === 'clear') {
					const luminance = rec709Luminance(result.transmission);
					if (luminance >= sampleTransmission) {
						visible++;
						transmissionSum += luminance;
					} else blocked++;
				} else if (result.status === 'blocked') blocked++;
				else uncertain++;
			}
		}
	}
	const apertureClear = aperture.status !== 'blocked' && aperture.status !== 'uncertain';
	const fraction = request.scene
		? visible / sampleCount.total
		: geometricFraction *
			(apertureClear ? (aperture.status === 'clear' ? aperture.transmission : 1) : 0);
	const passed = fraction >= threshold - 1e-12;
	return {
		fraction,
		samples: request.scene ? sampleCount.total : 0,
		visible,
		blocked,
		uncertain,
		meanTransmission: visible > 0 ? transmissionSum / visible : 0,
		threshold,
		passed,
		qualified: request.scene !== undefined,
	};
}

function verdictOf(input: {
	readonly request: CertificationRequest;
	readonly belowHorizon: boolean;
	readonly geometricFraction: number;
	readonly projection: Projection;
	readonly metricPassed: boolean;
	readonly metricLimit: number;
	readonly angularErrorDegrees: number;
	readonly aperture: ApertureCertificate;
	readonly disc: DiscCertificate;
	readonly heavyCloud: boolean;
	readonly sensitive: boolean;
}): { causes: SunlightCause[]; status: CertificateStatus; definitive: boolean } {
	const { request, belowHorizon, geometricFraction, projection, metricPassed, metricLimit, disc } =
		input;
	const causes: SunlightCause[] = [];
	const outsideAngle = input.angularErrorDegrees > request.angularToleranceDegrees;
	if (projection.status === 'hit' && !belowHorizon && !outsideAngle)
		causes.push('geometric-reachability');
	if (belowHorizon) causes.push('below-horizon');
	else if (geometricFraction < 1 - 1e-9) causes.push('partial-horizon');
	if (projection.status === 'miss') causes.push('missed-receiver');
	else if (projection.missMeters > metricLimit) causes.push('metric-outside-tolerance');
	else if (outsideAngle) causes.push('angular-outside-tolerance');
	if (input.aperture.status === 'blocked') causes.push('occlusion');
	if (input.aperture.status === 'uncertain') causes.push('indeterminate');
	if (!disc.passed) causes.push(disc.visible > 0 ? 'partial-disc' : 'occlusion');
	else if (disc.fraction > 0 && disc.fraction < 1 - 1e-9) causes.push('partial-disc');
	if (input.heavyCloud) causes.push('atmospheric-attenuation');
	if (input.sensitive) causes.push('grazing-sensitivity');
	if (!request.scene) causes.push('no-visibility-model');
	if (disc.uncertain > 0 && disc.passed) causes.push('indeterminate');

	const needed = Math.ceil(disc.threshold * disc.samples);
	const couldFlipToPass =
		request.scene !== undefined && !disc.passed && disc.visible + disc.uncertain >= needed;
	const couldFlipToFail =
		request.scene !== undefined && disc.passed && disc.visible - disc.uncertain < needed;
	const indeterminate =
		input.aperture.status === 'uncertain' ||
		(disc.uncertain > 0 && (couldFlipToPass || couldFlipToFail));

	let status: CertificateStatus;
	if (belowHorizon) status = 'below-horizon';
	else if (projection.status === 'miss' || !metricPassed) status = 'missed-receiver';
	else if (outsideAngle) status = 'out-of-tolerance';
	else if (input.aperture.status === 'blocked') status = 'occluded';
	else if (indeterminate) status = 'indeterminate';
	else if (!disc.passed) status = disc.visible > 0 ? 'partial-disc' : 'occluded';
	else if (input.heavyCloud) status = 'atmospheric';
	else if (!request.scene) status = 'approximate';
	else status = 'visible';

	const definitive =
		!indeterminate &&
		request.scene !== undefined &&
		(status === 'visible' ||
			status === 'below-horizon' ||
			status === 'missed-receiver' ||
			status === 'out-of-tolerance' ||
			status === 'occluded' ||
			status === 'partial-disc' ||
			status === 'atmospheric');
	return { causes: [...new Set(causes)], status, definitive };
}

/**
 * Certify one second against the actual Sun, E1/E2 attenuation, V1 occlusion
 * and the G1 finite disc. The result states each cause separately.
 */
export function certifySunlightAt(request: CertificationRequest): SunlightCertificate {
	const frame = request.frame ?? siteFrame(request.sky.site.northBearing);
	const ephemeris = topocentricSun(request.sky.site, request.utcSeconds);
	const pinned = request.pinnedDirection;
	let direction: Vec3;
	let state: CelestialBodyState;
	if (pinned !== undefined) {
		direction = pinned;
		const angles = directionAngles(pinned, frame);
		state = {
			kind: 'sun',
			azimuthDegrees: angles.azimuth,
			geometricAltitudeDegrees: angles.altitude,
			distanceMeters: ephemeris.distanceMeters,
		};
	} else {
		direction = horizontalDirection(
			ephemeris.azimuthDegrees,
			ephemeris.geometricAltitudeDegrees,
			frame,
		);
		state = ephemeris;
	}
	const optics = opticsFor(request.sky);
	const angles = directionAngles(direction, frame);
	const angularRadiusDegrees = bodyAngularRadiusDegrees('sun', state.distanceMeters);
	const angularRadiusRadians = angularRadiusDegrees * DEGREES;
	const resolved: ResolvedCelestialBody = resolveCelestialBody(state, frame, {
		transmittance: (unit, angularRadius) => worldTransmittance(optics, unit, angularRadius),
	});
	const sunDirection = resolved.geometricDirection;
	const authoredPoint = request.receiverPoint ?? receiverPoint(request.receiver);
	const target = request.target;
	const angularErrorDegrees =
		Math.atan2(
			length([
				sunDirection[1] * target[2] - sunDirection[2] * target[1],
				sunDirection[2] * target[0] - sunDirection[0] * target[2],
				sunDirection[0] * target[1] - sunDirection[1] * target[0],
			]),
			Math.min(1, Math.max(-1, dot(sunDirection, target))),
		) * RADIANS;

	const projection = projectApertureBeam(
		request.receiver,
		request.aperture,
		sunDirection,
		authoredPoint,
	);
	const apertureDistance = length(sub(request.aperture, authoredPoint));
	const distance = projection.status === 'hit' ? projection.distance : apertureDistance;
	const receiverSide = receiverNormal(request.receiver);
	const incidence =
		projection.status === 'hit' ? projection.incidence : Math.abs(dot(sunDirection, receiverSide));
	const footprint = projectedDiscFootprint(distance, angularRadiusRadians, incidence);
	const metricLimit = Math.max(0.01, request.metricToleranceMeters, footprint);
	const missMeters =
		projection.status === 'hit'
			? projection.missMeters
			: (projection.nearest?.missMeters ?? apertureDistance);
	const metricPassed =
		projection.status === 'hit' &&
		projection.missMeters <= metricLimit &&
		angularErrorDegrees <= request.angularToleranceDegrees;

	// The restart offset is one-sided from the authored side. Keep 2× inside
	// the V1 surface-clearance contract of 1e-6 m.
	const positionError = Math.min(5e-7, Math.max(0, request.positionError ?? 1e-7));
	const work = { rays: 0, triangles: 0 };
	let aperture: ApertureCertificate = { status: 'unqualified' };
	if (request.scene) {
		const towardAperture = sub(request.aperture, authoredPoint);
		const apertureDirection =
			length(towardAperture) > 0
				? ([
						towardAperture[0] / length(towardAperture),
						towardAperture[1] / length(towardAperture),
						towardAperture[2] / length(towardAperture),
					] as Vec3)
				: sunDirection;
		const result = trace(
			request.scene,
			authoredPoint,
			receiverSide,
			apertureDirection,
			positionError,
			work,
			length(towardAperture) + 1e-3,
		);
		if (result.status === 'clear')
			aperture = { status: 'clear', transmission: rec709Luminance(result.transmission) };
		else aperture = result;
	}

	const geometricFraction = resolved.geometricVisibleDiscFraction;
	const disc = certifyDisc(
		request,
		authoredPoint,
		frame,
		sunDirection,
		angularRadiusRadians,
		aperture,
		geometricFraction,
		work,
	);

	const cloud = request.sky.clouds;
	const cloudTransmission = cloud ? shadow(cloud as CloudLayer, authoredPoint, sunDirection) : 1;
	const directLux = rec709Luminance(resolved.directNormalIlluminance);
	const effectiveLux = directLux * cloudTransmission;
	// Heavy attenuation is a cloud-layer cause. A clear low Sun is dim by
	// extinction, not overcast, and a zero-coverage layer transmits fully.
	const heavyCloud =
		cloud !== undefined &&
		cloud.coverage > 0 &&
		(cloudTransmission < (request.minCloudTransmission ?? 0.05) ||
			effectiveLux < (request.minIlluminanceLux ?? 1));

	const drop = Math.max(0, request.aperture[1] - authoredPoint[1]);
	const altitudeRad = Math.max(0, angles.altitude * DEGREES);
	const perRadianMeters =
		altitudeRad > 1e-9 ? drop / Math.sin(altitudeRad) ** 2 : Number.POSITIVE_INFINITY;
	const perTenthDegreeMeters = perRadianMeters * 0.1 * DEGREES;
	const sensitive =
		(Number.isFinite(perTenthDegreeMeters) && perTenthDegreeMeters > metricLimit) ||
		incidence < 0.1;

	const belowHorizon = angles.altitude <= 0 || geometricFraction <= 0 || resolved.blockedByPlanet;
	const verdict = verdictOf({
		request,
		belowHorizon,
		geometricFraction,
		projection,
		metricPassed,
		metricLimit,
		angularErrorDegrees,
		aperture,
		disc,
		heavyCloud,
		sensitive,
	});

	return {
		utcSeconds: request.utcSeconds,
		direction: sunDirection,
		altitudeDegrees: angles.altitude,
		azimuthDegrees: angles.azimuth,
		declinationDegrees:
			Math.asin(
				Math.min(
					1,
					Math.max(
						-1,
						Math.sin(request.sky.site.latitude * DEGREES) * Math.sin(angles.altitude * DEGREES) +
							Math.cos(request.sky.site.latitude * DEGREES) *
								Math.cos(angles.altitude * DEGREES) *
								Math.cos(angles.azimuth * DEGREES),
					),
				),
			) * RADIANS,
		angularRadiusDegrees,
		geometricVisibleDiscFraction: geometricFraction,
		angularErrorDegrees,
		projection,
		metric: {
			missMeters,
			discFootprintMeters: footprint,
			limitMeters: metricLimit,
			passed: metricPassed,
		},
		aperture,
		disc,
		atmosphere: {
			blockedByPlanet: resolved.blockedByPlanet,
			transmittance: resolved.transmittance,
			cloudTransmission,
			directNormalIlluminanceLux: directLux,
			effectiveNormalIlluminanceLux: effectiveLux,
			heavyCloud,
		},
		grazing: { perTenthDegreeMeters, perRadianMeters, sensitive },
		causes: verdict.causes,
		status: verdict.status,
		definitive: verdict.definitive,
		quality: request.pinnedDirection === undefined ? 'natural' : 'artistic',
		work,
	};
}

/** Exported for a caller that only needs the angular radius of the current Sun. */
export function sunAngularRadiusRadians(
	utcSeconds: number,
	site: SceneGeographicSky['site'],
): number {
	const state = topocentricSun(site, utcSeconds);
	return bodyAngularRadiusDegrees('sun', state.distanceMeters) * DEGREES;
}

/** Exported for tests and reporting: the exact cone solid angle the sampler uses. */
export function discSolidAngle(angularRadiusRadians: number): number {
	return coneSolidAngle(angularRadiusRadians);
}
