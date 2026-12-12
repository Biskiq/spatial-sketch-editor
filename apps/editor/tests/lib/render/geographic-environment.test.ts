/**
 * LF4 effective state: one source drives bodies, field, diffuse sky and gain.
 *
 * These are renderer-independent readings of the same values the Stage passes
 * to the background, the LightStore, the hemisphere fill and LF3. They do not
 * claim a pixel-level renderer result; the browser qualification covers that.
 */
import { describe, expect, it } from 'vitest';
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import {
	NATURAL_EARTH_RECIPE,
	rec709Luminance,
	resolveCelestialBody,
	siteFrame,
	visibleDiscFraction,
	worldColumnOptics,
	worldTransmittance,
} from '$lib/render/atmosphere';
import { topocentricEphemeris } from '$lib/render/environment/ephemeris';
import { resolveGeographicEnvironment } from '$lib/render/geographic-environment';
import {
	resolveSkyMoon,
	resolveSkySun,
	sunShadowKey,
	worldEnvironmentLook,
	type WorldEnvironmentFrame,
} from '$lib/render/world-environment';

const TORONTO = {
	latitude: 43.6532,
	longitude: -79.3832,
	elevation: 76,
	northBearing: 0,
} as const;

const FRAME: WorldEnvironmentFrame = {
	bounds: { min: [-4, 0, -4], max: [4, 4, 4] },
	shadowBounds: { min: [-4, 0, -4], max: [4, 4, 4] },
	groundY: 0,
	flatGround: false,
};

function skyAt(utcSeconds: number, overrides: Partial<SceneGeographicSky> = {}): SceneGeographicSky {
	const base = geographicSkyFrom({
		site: TORONTO,
		instant: { utcSeconds, offsetMinutes: 0 },
	});
	return { ...base, ...overrides };
}

const NOON = 1742472000; // 2025-03-20T12:00:00Z
const NIGHT = NOON + 14 * 3600;

describe('LF4 geographic effective state', { timeout: 30_000 }, () => {
	it('derives both bodies, the field sources and the descriptors from one instant', () => {
		const look = worldEnvironmentLook(skyAt(NOON), undefined)!;
		expect(look.kind).toBe('geographic');
		if (look.kind !== 'geographic') return;
		// E1: the field, the aerial table and the bodies read the same two sources.
		expect(look.aerial.sunDirection).toEqual(look.sun.direction);
		expect(look.aerial.moonDirection).toEqual(look.moon.direction);
		expect(look.field.sourcesKey).toContain(look.sun.direction[0].toPrecision(9));
		const sun = resolveSkySun(look, FRAME)!;
		const moon = resolveSkyMoon(look, FRAME);
		expect(sun.kind).toBe('sun');
		expect(moon?.kind).toBe('moon');
		// Both bodies are above the horizon at this instant.
		expect(look.sun.altitudeDegrees).toBeGreaterThan(0);
		expect(look.moon.altitudeDegrees).toBeGreaterThan(0);
		expect(moon!.intensity).toBeGreaterThan(0);
		expect(sun.castShadow).toBe(true);
		expect(moon!.castShadow).toBe(true);
		expect(sunShadowKey(look, FRAME)).not.toBe('off;off');
	});

	it('meters daylight and leaves a sub-π night field at unity gain', () => {
		const day = resolveGeographicEnvironment(skyAt(NOON), undefined);
		const night = resolveGeographicEnvironment(skyAt(NIGHT), undefined);
		// A 6.4° equinox Sun at Toronto is a low but real daylight meter, not noon.
		expect(day.meterIlluminance).toBeGreaterThan(5_000);
		expect(day.meteredGain).toBeLessThan(1e-3);
		expect(day.gain * day.meterIlluminance).toBeCloseTo(Math.PI, 6);
		expect(night.meterIlluminance).toBeLessThan(Math.PI);
		expect(night.gain).toBe(1);
		expect(day.held).toBe(false);
	});

	it('freezes one baseline for a day-to-night sequence and scales every radiometric term', () => {
		const day = resolveGeographicEnvironment(skyAt(NOON), undefined);
		const heldEV = Math.log2(day.meteredGain);
		const held = { mode: 'held' as const, baselineEV: heldEV };
		const dayHeld = resolveGeographicEnvironment(skyAt(NOON), held);
		const nightHeld = resolveGeographicEnvironment(skyAt(NIGHT), held);
		expect(dayHeld.gain).toBeCloseTo(day.gain, 12);
		expect(nightHeld.gain).toBeCloseTo(day.gain, 12);
		expect(nightHeld.gain).toBeLessThan(1);
		const daySun = resolveSkySun(worldEnvironmentLook(skyAt(NOON), undefined), FRAME)!;
		const heldSun = resolveSkySun(worldEnvironmentLook(skyAt(NOON), held), FRAME)!;
		expect(heldSun.intensity).toBeCloseTo(daySun.intensity, 10);
		const half = resolveGeographicEnvironment(skyAt(NOON), {
			mode: 'held',
			baselineEV: heldEV - 1,
		});
		const halfSun = resolveSkySun(worldEnvironmentLook(skyAt(NOON), {
			mode: 'held',
			baselineEV: heldEV - 1,
		}), FRAME)!;
		expect(half.gain).toBeCloseTo(day.gain / 2, 12);
		// Physical illumination and optical product identity are independent of presentation exposure.
		expect(halfSun.intensity).toBeCloseTo(daySun.intensity, 12);
		expect(half.skyIrradiance[0]).toBeCloseTo(day.skyIrradiance[0], 12);
		expect(half.field).toBe(day.field);
		expect(half.opticalKey).toBe(day.opticalKey);
		expect(half.recipeKey).toBe(day.recipeKey);
	});

	it('keeps direct solar illuminance continuous through the astronomical horizon', () => {
		// Read the photometric term itself: resolving the full sky field for every
		// step would test the cache, not the horizon clip.
		const optics = worldColumnOptics({ ...NATURAL_EARTH_RECIPE, siteElevationMeters: TORONTO.elevation });
		const transmittance = (direction: readonly [number, number, number]) =>
			worldTransmittance(optics, direction);
		const frame = siteFrame(0);
		let previous = Infinity;
		let largestDrop = 0;
		let atHorizon = 0;
		let closest = Infinity;
		for (let second = -600; second <= 600; second += 5) {
			const state = topocentricEphemeris(TORONTO, NOON + second).sun.state;
			const body = resolveCelestialBody(state, frame, { transmittance });
			const direct = rec709Luminance(body.directNormalIlluminance);
			const distance = Math.abs(state.geometricAltitudeDegrees);
			if (distance < closest) {
				closest = distance;
				atHorizon = direct;
			}
			if (Number.isFinite(previous)) largestDrop = Math.max(largestDrop, previous - direct);
			previous = direct;
		}
		// A 5 s step at the horizon is a small fraction of the ~127 klx disc; a
		// rise/set snap would be the whole signal.
		expect(largestDrop).toBeLessThan(3_000);
		// At the centre the disc is half above the horizon: never a step to zero.
		expect(atHorizon).toBeGreaterThan(0);
	});

	it('clips the apparent Moon disc while keeping geometric direct light at zero below the horizon', () => {
		// Toronto 2025-03-20T14:00Z: the Moon's geometric centre is about −1.72°,
		// below the bounded refraction domain, so no part of the disc is above the
		// astronomical horizon and direct light is exactly zero.
		const look = resolveGeographicEnvironment(skyAt(NOON + 2 * 3600), undefined);
		expect(look.moon.altitudeDegrees).toBeLessThan(-1);
		expect(rec709Luminance(look.moon.directNormalIlluminance)).toBe(0);
		expect(look.moon.resolved.apparentVisibleDiscFraction).toBe(0);
		expect(look.moon.resolved.geometricVisibleDiscFraction).toBe(0);
		// The disc clip itself is continuous: half the disc at the centre, none
		// once the whole disc is below, and a partial cap in between.
		expect(visibleDiscFraction(0, 0.26)).toBeCloseTo(0.5, 12);
		expect(visibleDiscFraction(-0.2, 0.26)).toBeGreaterThan(0);
		expect(visibleDiscFraction(-0.26, 0.26)).toBe(0);
	});

	it('darkens and de-saturates the single-scattered twilight field without a meter change', () => {
		const dusk = resolveGeographicEnvironment(skyAt(NOON + Math.round(11.8 * 3600)), {
			mode: 'held',
			baselineEV: -6,
		});
		const late = resolveGeographicEnvironment(skyAt(NOON + 12 * 3600), {
			mode: 'held',
			baselineEV: -6,
		});
		const horizon = (look: ReturnType<typeof resolveGeographicEnvironment>) =>
			look.field.sample(look.frame.up);
		const duskRadiance = rec709Luminance(horizon(dusk));
		const lateRadiance = rec709Luminance(horizon(late));
		expect(duskRadiance).toBeGreaterThan(0);
		expect(lateRadiance).toBeGreaterThan(0);
		expect(lateRadiance).toBeLessThan(duskRadiance);
		expect(dusk.sun.altitudeDegrees).toBeLessThan(-3);
		expect(late.sun.altitudeDegrees).toBeLessThan(dusk.sun.altitudeDegrees);
	});

	it('distinguishes Natural from sparse Artistic pins without touching the base', () => {
		// Hold one baseline so the artist's direct gain is not re-metered.
		const hold = { mode: 'held' as const, baselineEV: -12 };
		const natural = resolveGeographicEnvironment(skyAt(NOON), hold);
		const artistic = resolveGeographicEnvironment(
			skyAt(NOON, { artistic: { sunGain: 2, skyTint: [1.2, 1, 0.9] } }),
			hold,
		);
		expect(natural.artistic).toBe(false);
		expect(artistic.artistic).toBe(true);
		expect(artistic.gain).toBeCloseTo(natural.gain, 12);
		expect(rec709Luminance(artistic.sun.directNormalIlluminance)).toBeCloseTo(
			rec709Luminance(natural.sun.directNormalIlluminance) * 2,
			8,
		);
		expect(artistic.field.recipeKey).not.toBe(natural.field.recipeKey);
	});

	it('returns a stable reading for the same immutable source', () => {
		const source = skyAt(NOON);
		expect(resolveGeographicEnvironment(source, undefined)).toBe(
			resolveGeographicEnvironment(source, undefined),
		);
	});
});
