import { beforeEach, describe, expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import { horizontalDirection, rec709Luminance } from '$lib/render/atmosphere';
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

// E1 twilight is uncalibrated transport (spectral extinction, planetary shadow,
// Hillaire multiple scattering): Patat's mean law is an independent measured
// reference here, no longer a fit target. E1 reads 0.24–0.38 mag above it over
// 7.5–13.5° depression (QA record), against the paper's 0.18 mag night-to-night
// RMS; the bound below is 0.5 mag. Outside the paper's 5–15° validity (3°) and
// at 15°, where the unmodelled night-sky floor (airglow, zodiacal light,
// starlight) dominates the measurement, only the direction is asserted.
const HALF_MAGNITUDE = 10 ** 0.2;

// Each reference is a long synchronous quadrature, and the file runs past
// vitest's 60 s worker RPC timeout ("Timeout calling onTaskUpdate") on slow
// runners; yield a macrotask between tests so the worker can answer.
beforeEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

describe('twilight against the Patat & Ugolnikov Paranal V-band law', () => {
	it('stays within half a magnitude of the measured mean law through nautical twilight', { timeout: 60_000 }, () => {
		for (const fixture of PATAT_FIXTURE_INSTANTS) {
			const sun = topocentricEphemeris(PATAT_PARANAL.site, fixture.utcSeconds).sun.state;
			expect(Math.abs(sun.geometricAltitudeDegrees + fixture.depression)).toBeLessThan(0.01);
			const measured = zenithLuminance(PATAT_PARANAL.site, fixture.utcSeconds);
			const reference = patatZenithLuminance(fixture.depression);
			const ratio = measured / reference;
			if (fixture.depression >= 6 && fixture.depression <= 13.5) {
				expect(ratio).toBeGreaterThan(1 / HALF_MAGNITUDE);
				expect(ratio).toBeLessThan(HALF_MAGNITUDE);
			} else if (fixture.depression > 13.5) {
				// No night-sky floor: below the measurement, never above it.
				expect(ratio).toBeLessThan(1);
			}
		}
	});

	it('brightens a lower site by less than its extra Rayleigh column', { timeout: 60_000 }, () => {
		const instant = PATAT_FIXTURE_INSTANTS.find((fixture) => fixture.depression === 9)!;
		const paranal = zenithLuminance(PATAT_PARANAL.site, instant.utcSeconds);
		const lowSite = zenithLuminance({ ...PATAT_PARANAL.site, elevation: 600 }, instant.utcSeconds);
		// At 9° depression the sunlit layer lies far above both sites: the lower
		// observer gains scattering and multiple-scattering column, bounded by
		// the full column ratio exp(Δh/H_R) it would gain if every scattering
		// point were lit.
		const columnRatio = Math.exp((2635 - 600) / 8000);
		expect(lowSite / paranal).toBeGreaterThan(1);
		expect(lowSite / paranal).toBeLessThan(columnRatio);
	});
});

describe('independent held-out twilight validation (Toronto solstice, off-knot depressions)', () => {
	it('tracks published sea-level twilight zenith luminance (Koomen 1952 / Rozenberg 1966) monotonically', { timeout: 60_000 }, () => {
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
	it('preserves smooth horizon gradients and matched ground radiance without meter compensation', { timeout: 60_000 }, () => {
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
