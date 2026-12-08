/**
 * LF4 topocentric ephemeris boundary.
 *
 * This is the only module that imports Astronomy Engine. It converts the
 * accepted geographic source into topocentric geometric body states in the
 * units the atmosphere evaluator consumes:
 *
 * - azimuth clockwise from site north, degrees
 * - geometric altitude of the disc centre, degrees, no refraction
 * - topocentric distance, metres
 * - lunar phase angle, degrees, 0° at full
 *
 * `Equator(..., ofdate = true, aberration = true)` plus `Horizon` without
 * refraction is the convention checked against JPL Horizons observer quantity
 * 4 (airless apparent azimuth/elevation). Refraction is applied later, only to
 * the displayed disc; scattering and direct photometry use the geometric
 * altitude. `SearchRiseSet` is deliberately not used: it includes refraction
 * and the body radius, so it cannot certify a geometric horizon crossing.
 *
 * The date is constructed from integer Unix seconds, never from the device
 * zone. Astronomy Engine receives a real UTC `Date`.
 */

import { Body, Equator, Horizon, Illumination, Observer, SearchRiseSet } from 'astronomy-engine';
import {
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_UTC_MIN,
	type SceneGeographicSite,
} from '@portfolio/project-model/units';
import { ASTRONOMICAL_UNIT_METERS } from '$lib/render/atmosphere';
import type { CelestialBodyState } from '$lib/render/atmosphere';
import { siteFrame } from '$lib/render/atmosphere';

export type EphemerisBodyState = {
	readonly state: CelestialBodyState;
	/** Right ascension of date, sidereal hours. Diagnostic only. */
	readonly rightAscensionHours: number;
	/** Declination of date, degrees. Diagnostic only. */
	readonly declinationDegrees: number;
	/** Topocentric distance in AU, as supplied by the library. */
	readonly distanceAu: number;
	/** Illuminated fraction of the visible disc, `(1 + cos α) / 2`. */
	readonly illuminatedFraction: number;
};

export type TopocentricEphemeris = {
	readonly utcSeconds: number;
	readonly site: SceneGeographicSite;
	readonly sun: EphemerisBodyState;
	readonly moon: EphemerisBodyState;
};

function assertInstant(utcSeconds: number): void {
	if (
		!Number.isInteger(utcSeconds) ||
		utcSeconds < SCENE_GEOGRAPHIC_UTC_MIN ||
		utcSeconds > SCENE_GEOGRAPHIC_UTC_MAX
	) {
		throw new RangeError(
			`utcSeconds must be an integer within [${SCENE_GEOGRAPHIC_UTC_MIN}, ${SCENE_GEOGRAPHIC_UTC_MAX}]`,
		);
	}
}

function utcDate(utcSeconds: number): Date {
	return new Date(utcSeconds * 1000);
}

function bodyState(
	kind: 'sun' | 'moon',
	body: Body,
	date: Date,
	observer: Observer,
): EphemerisBodyState {
	const equatorial = Equator(body, date, observer, true, true);
	// `Horizon` without a refraction argument is the airless geometric transform.
	const horizontal = Horizon(date, observer, equatorial.ra, equatorial.dec);
	const distanceMeters = equatorial.dist * ASTRONOMICAL_UNIT_METERS;
	// Sun illumination is not used by the dial or the environment; skipping it
	// keeps the annual band's dense sampling cheap. The Moon still needs its
	// phase for the visible disc and flux.
	const illumination = kind === 'moon' ? Illumination(body, date) : null;
	const phaseAngle = illumination?.phase_angle ?? 0;
	return {
		state: {
			kind,
			azimuthDegrees: horizontal.azimuth,
			geometricAltitudeDegrees: horizontal.altitude,
			distanceMeters,
			...(kind === 'moon' ? { phaseAngleDegrees: phaseAngle } : {}),
		},
		rightAscensionHours: equatorial.ra,
		declinationDegrees: equatorial.dec,
		distanceAu: equatorial.dist,
		illuminatedFraction: illumination?.phase_fraction ?? 1,
	};
}

/**
 * Topocentric Sun and Moon for one accepted observer and UTC instant.
 *
 * The two bodies are evaluated for exactly the same instant, so a returned
 * pair may never come from two different seconds. The site's elevation is the
 * observer height the library expects (metres above sea level).
 */
export function topocentricEphemeris(
	site: SceneGeographicSite,
	utcSeconds: number,
): TopocentricEphemeris {
	assertInstant(utcSeconds);
	const date = utcDate(utcSeconds);
	const observer = new Observer(site.latitude, site.longitude, site.elevation);
	return {
		utcSeconds,
		site,
		sun: bodyState('sun', Body.Sun, date, observer),
		moon: bodyState('moon', Body.Moon, date, observer),
	};
}

/**
 * The Sun alone, for the annual dial's dense date/time sampling. It keeps the
 * same topocentric convention as `topocentricEphemeris` but avoids evaluating
 * the Moon and illumination for every pointer sample.
 */
export function topocentricSun(site: SceneGeographicSite, utcSeconds: number): CelestialBodyState {
	assertInstant(utcSeconds);
	return bodyState(
		'sun',
		Body.Sun,
		utcDate(utcSeconds),
		new Observer(site.latitude, site.longitude, site.elevation),
	).state;
}

/**
 * The local horizontal frame for the site: World +Y up, north at the authored
 * bearing clockwise from world −Z. Kept here so callers never reconstruct the
 * convention independently.
 */
export function ephemerisFrame(site: SceneGeographicSite) {
	return siteFrame(site.northBearing);
}

/**
 * Whether the library finds a rise or set event in the next `days`.
 *
 * This is the **apparent upper-limb** event search (it includes refraction and
 * the body radius), so it is used only to prove the absence of a polar event,
 * never as a geometric horizon oracle. A geometric twilight or direct-light
 * decision uses the airless altitude above.
 */
export function riseOrSetEvents(
	site: SceneGeographicSite,
	utcSeconds: number,
	kind: 'sun' | 'moon' = 'sun',
	days = 2,
): { readonly rise: boolean; readonly set: boolean } {
	assertInstant(utcSeconds);
	if (!Number.isFinite(days) || days <= 0 || days > 366) {
		throw new RangeError('days must be within (0, 366]');
	}
	const observer = new Observer(site.latitude, site.longitude, site.elevation);
	const start = utcDate(utcSeconds);
	const body = kind === 'sun' ? Body.Sun : Body.Moon;
	return {
		rise: SearchRiseSet(body, observer, 1, start, days, 0) !== null,
		set: SearchRiseSet(body, observer, -1, start, days, 0) !== null,
	};
}
