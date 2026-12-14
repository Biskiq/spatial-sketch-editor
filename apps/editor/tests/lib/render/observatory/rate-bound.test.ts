/**
 * E3 angular-rate and integer-interval qualification.
 *
 * The search prunes with a declared 0.005°/s bound. This suite measures the
 * actual topocentric geometric Sun over the admitted LF4 UTC range, derives
 * the bound from its physical components, and exercises the odd-span midpoint
 * defect directly at a 601-second interval.
 */
import { describe, expect, it } from 'vitest';
import {
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_UTC_MIN,
} from '@portfolio/project-model/units';
import { horizontalDirection, siteFrame } from '$lib/render/atmosphere';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { topocentricSun } from '$lib/render/environment/ephemeris';
import {
	angularDistance,
	DEFAULT_ANGULAR_RATE_DEGREES_PER_SECOND,
	intervalAngularBounds,
	searchSunlight,
} from '$lib/render/observatory/search';

const DEGREES = 180 / Math.PI;
const RATE = DEFAULT_ANGULAR_RATE_DEGREES_PER_SECOND;
const DAY = 86_400;

function directionAt(
	site: { latitude: number; longitude: number; elevation: number; northBearing: number },
	utcSeconds: number,
): Vec3 {
	const state = topocentricSun(site, utcSeconds);
	return horizontalDirection(
		state.azimuthDegrees,
		state.geometricAltitudeDegrees,
		siteFrame(site.northBearing),
	);
}

type SampleSite = {
	readonly latitude: number;
	readonly longitude: number;
	readonly elevation: number;
	readonly northBearing: number;
};

/**
 * Physical bound, degrees per second:
 * - sidereal rotation carries the horizontal frame once per sidereal day;
 * - the Sun's annual apparent motion along the ecliptic adds at most ~0.9856°/day;
 * - annual aberration (~20.5″) and diurnal aberration (~0.32″) are sinusoidal
 *   and contribute at most amplitude × 2π / period;
 * - topocentric parallax (~8.79″) has the same sidereal period and is similarly
 *   bounded by amplitude × 2π / sidereal day.
 * Nutation, precession and the equation of time are smaller. The declared
 * 0.005°/s therefore has real margin; it is not a fitted value.
 */
function physicalBoundDegreesPerSecond(): {
	readonly sidereal: number;
	readonly annual: number;
	readonly aberration: number;
	readonly parallax: number;
	readonly total: number;
} {
	const sidereal = 360.98564736629 / 86_400;
	const annual = 0.9856 / 86_400;
	const arcsecond = (value: number) => value / 3600;
	const annualAberration = arcsecond(20.495) * ((2 * Math.PI) / (365.25 * DAY));
	const diurnalAberration = arcsecond(0.32) * ((2 * Math.PI) / 86_164);
	const parallax = arcsecond(8.794) * ((2 * Math.PI) / 86_164);
	const aberration = annualAberration + diurnalAberration;
	return {
		sidereal,
		annual,
		aberration,
		parallax,
		total: sidereal + annual + aberration + parallax,
	};
}

describe('E3 angular-rate domain', () => {
	it('keeps the measured adjacent-second rate inside the physical bound', () => {
		const sites: SampleSite[] = [
			{ latitude: -89.9, longitude: 0, elevation: 0, northBearing: 0 },
			{ latitude: -45, longitude: 90, elevation: 2500, northBearing: 0 },
			{ latitude: 0, longitude: 0, elevation: 0, northBearing: 0 },
			{ latitude: 45, longitude: 180, elevation: 0, northBearing: 37 },
			{ latitude: 89.9, longitude: -90, elevation: 0, northBearing: 0 },
		];
		const months = [0, 2, 5, 8, 11];
		const hours = [0, 6, 12, 18];
		let samples = 0;
		let maximum = 0;
		let at: { site: SampleSite; utc: number } | null = null;

		for (let year = 1900; year <= 2100; year += 1) {
			for (const month of months) {
				const day = Date.UTC(year, month, 21);
				for (const hour of hours) {
					const utc = Math.floor(day / 1000) + hour * 3600;
					if (utc < SCENE_GEOGRAPHIC_UTC_MIN || utc >= SCENE_GEOGRAPHIC_UTC_MAX) continue;
					for (const site of sites) {
						const before = directionAt(site, utc);
						const after = directionAt(site, utc + 1);
						const rate = angularDistance(before, after) * DEGREES;
						samples++;
						if (rate > maximum) {
							maximum = rate;
							at = { site, utc };
						}
					}
				}
			}
		}

		// Integer boundaries at both admitted ends, where a date constructor
		// must not silently clamp or wrap.
		for (const utc of [SCENE_GEOGRAPHIC_UTC_MIN, SCENE_GEOGRAPHIC_UTC_MAX - 1]) {
			for (const site of sites) {
				const rate =
					angularDistance(directionAt(site, utc), directionAt(site, utc + 1)) * DEGREES;
				samples++;
				if (rate > maximum) {
					maximum = rate;
					at = { site, utc };
				}
			}
		}

		const physical = physicalBoundDegreesPerSecond();
		expect(samples).toBeGreaterThan(20_000);
		expect(maximum).toBeGreaterThan(0.004);
		expect(at).not.toBeNull();
		expect(maximum).toBeLessThan(physical.total);
		expect(maximum).toBeLessThan(RATE);
		expect(physical.total).toBeLessThan(RATE);
		// The sampled maximum is around 0.00417°/s; the fixture asserts it,
		// rather than fitting the declared bound to one machine or date.
	});

	it('finds the branch in a 601-second interval whose floored midpoint is asymmetric', () => {
		const site = {
			latitude: 43.6532,
			longitude: -79.3832,
			elevation: 76,
			northBearing: 0,
		};
		const startUtc = Math.floor(Date.UTC(2026, 5, 21, 16, 0, 0) / 1000);
		const endUtc = startUtc + 601;
		const middle = startUtc + 300;
		const target = directionAt(site, endUtc);
		const middleError = angularDistance(directionAt(site, middle), target) * DEGREES;
		// The buggy half-span is 300.5 s; the true farther endpoint is 301 s.
		// Assert the corrected helper uses 301 and has the smaller slack. At
		// the declared 0.005°/s bound the extra 0.0025° cannot itself prune a
		// real solution, because the bound already exceeds the measured solar
		// rate by ~20%; the direct helper assertion is what exposes the defect.
		const corrected = intervalAngularBounds(middleError + 2, 301, RATE);
		const buggy = intervalAngularBounds(middleError + 2, 300.5, RATE);
		expect(corrected.slackDegrees).toBeGreaterThan(buggy.slackDegrees);
		expect(corrected.slackDegrees - buggy.slackDegrees).toBeCloseTo(RATE * 0.5, 12);
		expect(corrected.lowerDegrees).toBeLessThan(buggy.lowerDegrees);
		const tolerance = 1e-6;

		const search = searchSunlight({
			site,
			target,
			offsetMinutes: 0,
			startUtc,
			endUtc,
			angularToleranceDegrees: tolerance,
			coarseSeconds: 601,
			seedTimes: [startUtc, endUtc],
		});
		expect(search.complete).toBe(true);
		expect(search.branches.length).toBeGreaterThan(0);
		expect(
			search.branches.some((branch) => branch.startUtc <= endUtc && endUtc <= branch.endUtc),
		).toBe(true);
		expect(search.closest?.utcSeconds).toBe(endUtc);
	});

	it('does not let the half-span lower bound prune a minimal odd interval', () => {
		// A two-second interval makes the defect unambiguous. The floored
		// midpoint is the first second, one second from the target; the old
		// half-span was 0.5 s. At a rate just above the measured maximum, the
		// old lower bound is outside tolerance and prunes the real endpoint.
		const site = { latitude: 0, longitude: 0, elevation: 0, northBearing: 0 };
		const endUtc = Math.floor(Date.UTC(2026, 2, 20, 12, 0, 0) / 1000);
		const startUtc = endUtc - 1;
		const target = directionAt(site, endUtc);
		const middleError = angularDistance(directionAt(site, startUtc), target) * DEGREES;
		const rate = 0.00417;
		const tolerance = 1e-9;

		const measured =
			angularDistance(directionAt(site, startUtc), directionAt(site, endUtc)) * DEGREES;
		expect(measured).toBeLessThan(rate);

		const corrected = intervalAngularBounds(middleError, 1, rate);
		const buggy = intervalAngularBounds(middleError, 0.5, rate);
		expect(corrected.lowerDegrees).toBeLessThanOrEqual(tolerance);
		expect(buggy.lowerDegrees).toBeGreaterThan(tolerance);

		const search = searchSunlight({
			site,
			target,
			offsetMinutes: 0,
			startUtc,
			endUtc,
			angularToleranceDegrees: tolerance,
			angularRateDegreesPerSecond: rate,
			coarseSeconds: 2,
			seedTimes: [endUtc],
		});
		expect(search.complete).toBe(true);
		expect(search.branches).toEqual([
			expect.objectContaining({ startUtc: endUtc, endUtc }),
		]);
		expect(search.closest?.utcSeconds).toBe(endUtc);
	});

	it('keeps an even 600-second control and every certified integer second sound', () => {
		const site = {
			latitude: -33.8688,
			longitude: 151.2093,
			elevation: 10,
			northBearing: 0,
		};
		const startUtc = Math.floor(Date.UTC(2026, 8, 21, 0, 0, 0) / 1000);
		const endUtc = startUtc + 600;
		const target = directionAt(site, endUtc);
		const tolerance = 0.01;

		const search = searchSunlight({
			site,
			target,
			offsetMinutes: 0,
			startUtc,
			endUtc,
			angularToleranceDegrees: tolerance,
			coarseSeconds: 600,
			seedTimes: [endUtc],
		});
		expect(search.complete).toBe(true);
		expect(search.branches.length).toBeGreaterThan(0);
		for (const branch of search.branches) {
			expect(branch.rank).toBeGreaterThanOrEqual(0);
			for (let utc = branch.startUtc; utc <= branch.endUtc; utc++) {
				const error = angularDistance(directionAt(site, utc), target) * DEGREES;
				expect(error).toBeLessThanOrEqual(tolerance + 1e-9);
			}
		}
	});
});
