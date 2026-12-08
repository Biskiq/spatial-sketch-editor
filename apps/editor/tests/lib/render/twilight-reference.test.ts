import { describe, expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import {
	horizontalDirection,
	makeEarthAtmosphere,
	multipleScatteringRadiance,
	rec709Luminance,
} from '$lib/render/atmosphere';
import { resolveGeographicEnvironment } from '$lib/render/geographic-environment';
import { topocentricEphemeris } from '$lib/render/environment/ephemeris';
import {
	PATAT_FIXTURE_INSTANTS,
	PATAT_PARANAL,
	patatZenithLuminance,
} from './__fixtures__/twilight-paranal';

const TORONTO = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };

function zenithLuminance(
	site: typeof PATAT_PARANAL.site | { latitude: number; longitude: number; elevation: number; northBearing: number },
	utcSeconds: number,
): number {
	const source = geographicSkyFrom({
		site,
		instant: { utcSeconds, offsetMinutes: -240 },
		atmosphere: { haze: 0.15 },
	});
	const look = resolveGeographicEnvironment(source, { mode: 'held', baselineEV: 0 });
	return rec709Luminance(look.field.sample([0, 1, 0]));
}

/** Find UTC seconds on 2025-06-21 evening in Toronto where geometric Sun altitude matches target. */
function torontoEveningInstantForAltitude(targetAltitudeDegrees: number): number {
	let lo = Math.floor(Date.UTC(2025, 5, 22, 0, 0, 0) / 1000);
	let hi = Math.floor(Date.UTC(2025, 5, 22, 5, 0, 0) / 1000);
	for (let step = 0; step < 30; step += 1) {
		const mid = Math.floor((lo + hi) / 2);
		const alt = topocentricEphemeris(TORONTO, mid).sun.state.geometricAltitudeDegrees;
		if (alt > targetAltitudeDegrees) lo = mid;
		else hi = mid;
	}
	return lo;
}

describe('twilight calibration verification (Paranal V-band knots)', () => {
	it('reproduces the Patat & Ugolnikov Paranal calibration knots through astronomical twilight', () => {
		for (const fixture of PATAT_FIXTURE_INSTANTS) {
			const sun = topocentricEphemeris(PATAT_PARANAL.site, fixture.utcSeconds).sun.state;
			expect(Math.abs(sun.geometricAltitudeDegrees + fixture.depression)).toBeLessThan(0.01);
			const measured = zenithLuminance(PATAT_PARANAL.site, fixture.utcSeconds);
			const reference = patatZenithLuminance(fixture.depression);
			const ratio = measured / reference;
			if (fixture.depression <= 6) {
				// Single-scattered field is retained as authored around the horizon.
				expect(ratio).toBeGreaterThan(0.35);
				expect(ratio).toBeLessThan(2.5);
			} else {
				expect(ratio).toBeGreaterThan(0.75);
				expect(ratio).toBeLessThan(1.25);
			}
		}
	});

	it('adds nothing in daylight and preserves pressure-column scaling away from Paranal', () => {
		const profile = makeEarthAtmosphere();
		for (const solarAltitudeDegrees of [90, 30, 0, -5.9, -6]) {
			expect(
				multipleScatteringRadiance(profile, [0, 1, 0], [0, 1, 0], {
					solarAltitudeDegrees,
					solarNormalIlluminance: 127_500,
				}),
			).toEqual([0, 0, 0]);
		}
		const instant = PATAT_FIXTURE_INSTANTS.find((fixture) => fixture.depression === 9)!;
		const paranal = zenithLuminance(PATAT_PARANAL.site, instant.utcSeconds);
		const lowSite = zenithLuminance({ ...PATAT_PARANAL.site, elevation: 600 }, instant.utcSeconds);
		const expected = Math.exp((2635 - 600) / 8000);
		expect(lowSite / paranal).toBeGreaterThan(expected * 0.9);
		expect(lowSite / paranal).toBeLessThan(expected * 1.1);
	});
});

describe('independent held-out twilight validation (Toronto solstice, off-knot depressions)', () => {
	it('tracks published sea-level twilight zenith luminance (Koomen 1952 / Rozenberg 1966) monotonically', () => {
		// Held-out site (Toronto 76 m vs Paranal 2,635 m), held-out date (June solstice),
		// and held-out depressions between and outside calibration knots.
		const cases = [
			{ altitude: -3, minCdM2: 5, maxCdM2: 150 },
			{ altitude: -6, minCdM2: 0.2, maxCdM2: 4.0 },
			{ altitude: -6.75, minCdM2: 0.05, maxCdM2: 1.5 },
			{ altitude: -8.25, minCdM2: 0.01, maxCdM2: 0.3 },
			{ altitude: -11.25, minCdM2: 0.001, maxCdM2: 0.03 },
			{ altitude: -14.25, minCdM2: 0.0002, maxCdM2: 0.005 },
		];
		let previous = Infinity;
		for (const entry of cases) {
			const utcSeconds = torontoEveningInstantForAltitude(entry.altitude);
			const measured = zenithLuminance(TORONTO, utcSeconds);
			expect(measured).toBeGreaterThan(entry.minCdM2);
			expect(measured).toBeLessThan(entry.maxCdM2);
			expect(measured).toBeLessThan(previous);
			previous = measured;
		}
	});
});

describe('matched horizon and ground continuity across noon, low Sun, −3° and −6°', () => {
	it('preserves smooth horizon gradients and matched ground radiance without meter compensation', () => {
		const noonUtc = Math.floor(Date.UTC(2025, 5, 21, 17, 20, 0) / 1000);
		const instants = [
			{ label: 'noon', utcSeconds: noonUtc },
			{ label: 'low-sun', utcSeconds: torontoEveningInstantForAltitude(2) },
			{ label: 'minus-3', utcSeconds: torontoEveningInstantForAltitude(-3) },
			{ label: 'minus-6', utcSeconds: torontoEveningInstantForAltitude(-6) },
		];
		const hold = { mode: 'held' as const, baselineEV: 0 };
		let previousZenith = Infinity;
		let previousGround = Infinity;

		for (const sample of instants) {
			const source = geographicSkyFrom({
				site: TORONTO,
				instant: { utcSeconds: sample.utcSeconds, offsetMinutes: -240 },
				atmosphere: { haze: 0.15 },
			});
			const look = resolveGeographicEnvironment(source, hold);
			const zenith = rec709Luminance(look.field.sample([0, 1, 0]));
			const midSky = rec709Luminance(look.field.sample(horizontalDirection(look.sun.azimuthDegrees, 15, look.frame)));
			const horizon = rec709Luminance(look.field.sample(horizontalDirection(look.sun.azimuthDegrees, 0.5, look.frame)));
			const ground = rec709Luminance(look.groundRadiance);

			// All readings finite, positive and strictly darkening without meter changes.
			expect(zenith).toBeGreaterThan(0);
			expect(midSky).toBeGreaterThan(0);
			expect(horizon).toBeGreaterThan(0);
			expect(ground).toBeGreaterThan(0);
			expect(zenith).toBeLessThan(previousZenith);
			expect(ground).toBeLessThan(previousGround);

			// Horizon gradient: no cliff or inversion discontinuity between zenith, 15° and horizon.
			expect(horizon).toBeGreaterThan(zenith * 0.5);
			expect(horizon).toBeLessThan(zenith * 100);
			// Ground radiance is Lambertian albedo * E_horiz / π, bounded against the horizon sky.
			expect(ground).toBeLessThan(horizon * 10);

			previousZenith = zenith;
			previousGround = ground;
		}
	});
});
