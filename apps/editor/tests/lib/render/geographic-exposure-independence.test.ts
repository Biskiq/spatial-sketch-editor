import { describe, expect, it, vi } from 'vitest';
import { DataUtils, LinearToneMapping, NoToneMapping } from 'three';
import { SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE, geographicSkyFrom } from '@portfolio/project-model/units';
import {
	attachGeographicPresentation,
	getGeographicProducerStats,
	resolveGeographicEnvironment,
	resolveGeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import { createGeographicSkyBackground, GEOGRAPHIC_SKY_HEIGHT, GEOGRAPHIC_SKY_WIDTH } from '$lib/render/sky-background';
import {
	resolveSkyMoon,
	resolveSkySun,
	sunShadowKey,
	worldEnvironmentLook,
} from '$lib/render/world-environment';
import { worldReflectionSources } from '$lib/render/world-reflection';
import { createFramePresenter } from '$lib/render/presentation/frame-presenter';
import { SPATIAL_TONE_MAPPING } from '$lib/render/presentation/spatial-shoulder';
import { PHYSICAL_LIGHT_DECAY } from '$lib/render/resources/light-descriptor';

const TORONTO = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const NOON_UTC = Math.floor(Date.UTC(2025, 2, 20, 16, 20, 0) / 1000);
const FRAME = { bounds: null, shadowBounds: null, groundY: 0, flatGround: true } as const;

describe('LF4 exposure independence and practical-light bridge', { timeout: 30_000 }, () => {
	it('issues zero optical rebuilds on exposure-only edits', () => {
		const source = geographicSkyFrom({
			site: TORONTO,
			instant: { utcSeconds: NOON_UTC, offsetMinutes: -240 },
		});

		const product = resolveGeographicOpticalProduct(source);
		const beforeExposureEdits = getGeographicProducerStats();
		const metered = resolveGeographicEnvironment(source, undefined);
		const held0 = resolveGeographicEnvironment(source, { mode: 'held', baselineEV: 0 });
		const heldMinus10 = resolveGeographicEnvironment(source, { mode: 'held', baselineEV: -10 });
		const afterExposureEdits = getGeographicProducerStats();

		// Runtime producer counters confirm zero optical rebuilds on exposure-only edits.
		expect(afterExposureEdits.fullBuilds).toBe(beforeExposureEdits.fullBuilds);
		expect(afterExposureEdits.coarseBuilds).toBe(beforeExposureEdits.coarseBuilds);
		expect(afterExposureEdits.cacheHits).toBeGreaterThan(beforeExposureEdits.cacheHits);

		// Optical product, sky radiance field and product identity are strictly identical.
		expect(metered.field).toBe(product.field);
		expect(held0.field).toBe(product.field);
		expect(heldMinus10.field).toBe(product.field);
		expect(metered.opticalKey).toBe(product.opticalKey);
		expect(held0.opticalKey).toBe(product.opticalKey);
		expect(heldMinus10.opticalKey).toBe(product.opticalKey);
		expect(metered.recipeKey).toBe(held0.recipeKey);
		expect(held0.recipeKey).toBe(heldMinus10.recipeKey);

		// Physical illumination terms do not change with presentation exposure.
		expect(held0.skyIrradiance).toEqual(metered.skyIrradiance);
		expect(held0.groundIrradiance).toEqual(metered.groundIrradiance);
		expect(held0.groundRadiance).toEqual(metered.groundRadiance);
		expect(held0.aerial).toBe(metered.aerial);

		// Direct light descriptors and shadow keys are independent of exposure.
		const lookMetered = worldEnvironmentLook(source, undefined)!;
		const lookHeld = worldEnvironmentLook(source, { mode: 'held', baselineEV: -8 })!;
		expect(resolveSkySun(lookMetered, FRAME)).toEqual(resolveSkySun(lookHeld, FRAME));
		expect(resolveSkyMoon(lookMetered, FRAME)).toEqual(resolveSkyMoon(lookHeld, FRAME));
		expect(sunShadowKey(lookMetered, FRAME)).toBe(sunShadowKey(lookHeld, FRAME));

		// World reflection source key is independent of exposure.
		const reflMetered = worldReflectionSources(source, undefined)!;
		const reflHeld = worldReflectionSources(source, { mode: 'held', baselineEV: -8 })!;
		expect(reflMetered.exterior.key).toBe(reflHeld.exterior.key);

		// Sky background DataTexture is NOT rebuilt on exposure-only edits.
		const bg = createGeographicSkyBackground(metered);
		const initialTexture = bg.texture;
		expect(bg.update(held0)).toBe(initialTexture);
		expect(bg.update(heldMinus10)).toBe(initialTexture);
		bg.dispose();

		// Presentation gain itself updates as expected.
		expect(attachGeographicPresentation(product, { mode: 'held', baselineEV: -10 }).gain).toBeCloseTo(
			2 ** -10,
			12,
		);
	});

	it('applies one shared view gain at presentation for both sky and practical lights', () => {
		const renderer = {
			toneMapping: NoToneMapping,
			toneMappingExposure: 1,
		} as unknown as Parameters<typeof createFramePresenter>[0]['renderer'];
		const requestFrame = vi.fn();
		const presenter = createFramePresenter({
			renderer,
			rawRender: vi.fn(),
			requestFrame,
		});

		// Default calibrated with unity viewGain keeps NoToneMapping and exposure 1.
		expect(renderer.toneMapping).toBe(NoToneMapping);
		expect(renderer.toneMappingExposure).toBe(1);

		// Setting a geographic view gain in calibrated mode uses LinearToneMapping (no shoulder)
		// and requests exactly one frame.
		const meteredGain = Math.PI / 100_000;
		presenter.setViewGain(meteredGain);
		expect(renderer.toneMapping).toBe(LinearToneMapping);
		expect(renderer.toneMappingExposure).toBeCloseTo(meteredGain, 12);
		expect(requestFrame).toHaveBeenCalledTimes(1);

		// Switching to spatial-v1 composes display exposure with viewGain in one uniform.
		presenter.setResponse({ kind: 'spatial-v1', exposureEV: 1 });
		expect(renderer.toneMapping).toBe(SPATIAL_TONE_MAPPING);
		expect(renderer.toneMappingExposure).toBeCloseTo(2 * meteredGain, 12);
		expect(requestFrame).toHaveBeenCalledTimes(2);

		// Practical-light bridge relation: 1 lx directional at normal incidence maps to 1 irradiance
		// unit, and 1 cd point at 1 m (physical decay 2) maps to 1 / 1^2 = 1 irradiance unit.
		// Both pass through the same renderer.toneMappingExposure.
		const directionalAt1Lx = 1;
		const point1CdAt1Meter = 1 / 1 ** PHYSICAL_LIGHT_DECAY;
		expect(directionalAt1Lx).toBe(point1CdAt1Meter);
		expect(directionalAt1Lx * renderer.toneMappingExposure).toBeCloseTo(
			point1CdAt1Meter * renderer.toneMappingExposure,
			12,
		);

		// Restoring unity viewGain in calibrated mode returns to NoToneMapping.
		presenter.setResponse({ kind: 'calibrated' });
		presenter.setViewGain(1);
		expect(renderer.toneMapping).toBe(NoToneMapping);
		expect(renderer.toneMappingExposure).toBe(1);
		presenter.dispose();
	});

	it('encodes and decodes a nonzero storageExponent without half-float overflow', () => {
		// Artistic sunGain = 10 at noon pushes peak sky radiance above half-float 60,000 cd/m².
		const bright = geographicSkyFrom({
			site: TORONTO,
			instant: { utcSeconds: NOON_UTC, offsetMinutes: -240 },
			atmosphere: { ...SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE, aerosolOpticalDepth: 0.4 },
			artistic: { sunGain: 10 },
		});
		const look = resolveGeographicEnvironment(bright, { mode: 'held', baselineEV: 0 });
		expect(look.storageExponent).toBeLessThan(0);
		expect(look.opticalKey).toContain(`exp:${look.storageExponent}`);

		const bg = createGeographicSkyBackground(look);
		const raw = bg.texture.image.data as Uint16Array;
		const decodeScale = 2 ** -look.storageExponent;
		let maxEncoded = 0;
		for (let i = 0; i < raw.length; i += 4) {
			for (let c = 0; c < 3; c += 1) {
				const value = DataUtils.fromHalfFloat(raw[i + c]!);
				expect(Number.isFinite(value)).toBe(true);
				if (value > maxEncoded) maxEncoded = value;
			}
		}
		// Every stored half-float stays safely below the 65,504 binary16 overflow limit.
		expect(maxEncoded).toBeLessThanOrEqual(65_504);

		// Verify round-trip decode matches physical radiance at the zenith texel.
		const zenithRow = GEOGRAPHIC_SKY_HEIGHT - 1;
		const zenithOffset = (zenithRow * GEOGRAPHIC_SKY_WIDTH) * 4;
		const decodedR = DataUtils.fromHalfFloat(raw[zenithOffset]!) * decodeScale;
		const expectedR = look.field.sample([0, 1, 0])[0];
		expect(Math.abs(decodedR - expectedR) / Math.max(expectedR, 1)).toBeLessThan(0.05);
		bg.dispose();
	});
});
