import { describe, expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import {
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

describe('independent twilight radiance reference', () => {
	it('matches the Paranal V-band mean law through nautical and astronomical twilight', () => {
		for (const fixture of PATAT_FIXTURE_INSTANTS) {
			const sun = topocentricEphemeris(PATAT_PARANAL.site, fixture.utcSeconds).sun.state;
			expect(Math.abs(sun.geometricAltitudeDegrees + fixture.depression)).toBeLessThan(0.01);
			const measured = zenithLuminance(PATAT_PARANAL.site, fixture.utcSeconds);
			const reference = patatZenithLuminance(fixture.depression);
			const ratio = measured / reference;
			if (fixture.depression <= 6) {
				// The single-scattered field is retained as authored around the
				// horizon: −3° is about half the reference, −6° about 1.2×. The
				// multiple-scattering fill begins where single scattering collapses.
				expect(ratio).toBeGreaterThan(0.35);
				expect(ratio).toBeLessThan(2.5);
			} else {
				expect(ratio).toBeGreaterThan(0.75);
				expect(ratio).toBeLessThan(1.25);
			}
		}
	});

	it('keeps the measured pressure-column scaling between Paranal and a low site', () => {
		const instant = PATAT_FIXTURE_INSTANTS.find((fixture) => fixture.depression === 9)!;
		const paranal = zenithLuminance(PATAT_PARANAL.site, instant.utcSeconds);
		const lowSite = zenithLuminance(
			{ ...PATAT_PARANAL.site, elevation: 600 },
			instant.utcSeconds,
		);
		const expected = Math.exp((2635 - 600) / 8000);
		expect(lowSite / paranal).toBeGreaterThan(expected * 0.9);
		expect(lowSite / paranal).toBeLessThan(expected * 1.1);
	});

	it('adds nothing in daylight and no invented horizon discontinuity', () => {
		const profile = makeEarthAtmosphere();
		for (const solarAltitudeDegrees of [90, 30, 0, -5.9, -6]) {
			expect(
				multipleScatteringRadiance(profile, [0, 1, 0], [0, 1, 0], {
					solarAltitudeDegrees,
					solarNormalIlluminance: 127_500,
				})
			).toEqual([0, 0, 0]);
		}
		const instant = PATAT_FIXTURE_INSTANTS.find((fixture) => fixture.depression === 9)!;
		const deep = zenithLuminance(PATAT_PARANAL.site, instant.utcSeconds);
		expect(deep).toBeGreaterThan(0);
		const horizon = resolveGeographicEnvironment(
			geographicSkyFrom({
				site: PATAT_PARANAL.site,
				instant: { utcSeconds: instant.utcSeconds, offsetMinutes: -240 },
				atmosphere: { haze: 0.15 },
			}),
			{ mode: 'held', baselineEV: 0 },
		).field.sample([0, 0, -1]);
		expect(rec709Luminance(horizon)).toBeGreaterThan(0);
		expect(rec709Luminance(horizon)).toBeLessThan(deep * 2);
	});
});
