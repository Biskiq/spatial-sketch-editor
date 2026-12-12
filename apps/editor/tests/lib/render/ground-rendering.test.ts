/**
 * LF ground rendering repair (docs/qa/lf-ground-rendering).
 *
 * Reflectance, irradiance, outgoing radiance and presentation exposure each have
 * one owner: the source owns albedo, the optical product owns irradiance and the
 * ground's outgoing radiance, and the presenter applies the view gain once. These
 * pin the inputs every ground surface draws from; the final-canvas qualification
 * pins what reaches the screen.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	Color,
	DataUtils,
	LinearToneMapping,
	MeshBasicMaterial,
	MeshLambertMaterial,
	NoToneMapping,
	type Material,
} from 'three';
import { geographicSkyFrom, skyFromPreset } from '@portfolio/project-model/units';
import {
	attachGeographicPresentation,
	getGeographicProducerStats,
	resolveGeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import { rec709Luminance } from '$lib/render/atmosphere';
import {
	createGeographicSkyBackground,
	GEOGRAPHIC_SKY_HEIGHT,
	GEOGRAPHIC_SKY_WIDTH,
} from '$lib/render/sky-background';
import {
	decorateGeographicLook,
	resolveSkySun,
	worldEnvironmentCastsShadow,
	worldEnvironmentLook,
	worldEnvironmentPlate,
	worldEnvironmentPlateRadiance,
} from '$lib/render/world-environment';
import { presentationOutputState } from '$lib/render/presentation/frame-presenter';
import { CALIBRATED_RESPONSE, displayGain } from '$lib/render/presentation/reproduction';
import { SPATIAL_TONE_MAPPING } from '$lib/render/presentation/spatial-shoulder';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { materialKey } from '$lib/render/resources/material-descriptor';
import { createSkylightReceiver, bindSkylightMaterial } from '$lib/render/skylight/receiver';

const TORONTO = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const NOON = Math.floor(Date.UTC(2025, 2, 20, 16, 20, 0) / 1000);
const GOLDEN = Math.floor(Date.UTC(2025, 2, 20, 22, 30, 0) / 1000);
const CIVIL_DUSK = Math.floor(Date.UTC(2025, 2, 20, 23, 35, 0) / 1000);

function source(utcSeconds: number, albedo: readonly [number, number, number] = [0.2, 0.2, 0.2]) {
	return geographicSkyFrom({
		site: TORONTO,
		instant: { utcSeconds, offsetMinutes: -240 },
		ground: { albedo: [...albedo] as [number, number, number] },
	});
}

describe('ground inputs are scene-linear and exposure-independent', { timeout: 30_000 }, () => {
	it('draws the ground and plate from un-gained radiance and the source albedo under any hold', () => {
		const product = resolveGeographicOpticalProduct(source(NOON));
		const before = getGeographicProducerStats();
		const metered = decorateGeographicLook(attachGeographicPresentation(product, undefined));
		const held = decorateGeographicLook(
			attachGeographicPresentation(product, { mode: 'held', baselineEV: -3 }),
		);
		const after = getGeographicProducerStats();
		expect(after.fullBuilds).toBe(before.fullBuilds);
		expect(after.coarseBuilds).toBe(before.coarseBuilds);

		expect(metered.gain).not.toBe(held.gain);
		for (const look of [metered, held]) {
			expect(look.ground).toEqual(product.groundRadiance);
			expect(worldEnvironmentPlateRadiance(look)).toEqual(product.groundRadiance);
			// The flat Stage disc stays at open-ground radiance out to its rim.
			expect(look.groundFar).toEqual(product.groundRadiance);
			expect(look.albedo).toEqual([0.2, 0.2, 0.2]);
		}
		expect(held.groundFar).toEqual(metered.groundFar);
		expect('plate' in metered).toBe(false);
	});

	it('grades the metered open ground to its albedo once, at every daylight instant', () => {
		for (const instant of [NOON, GOLDEN, CIVIL_DUSK]) {
			const look = decorateGeographicLook(
				attachGeographicPresentation(resolveGeographicOpticalProduct(source(instant)), undefined),
			);
			// The meter reads the open ground's own irradiance (sky + bodies + its
			// bounce), so one grade of L_g = ρ/π·E lands near ρ, never ρ·gain.
			const graded = rec709Luminance(look.ground) * look.gain;
			if (look.meterIlluminance > Math.PI) expect(graded).toBeGreaterThan(0.15);
			expect(graded).toBeLessThan(0.25);
			// The lit ground's reflectance and open-sky irradiance reproduce the same radiance.
			const sun = look.sun.directNormalIlluminance;
			const moon = look.moon.directNormalIlluminance;
			const sunCos = Math.max(0, look.sun.direction[1]);
			const moonCos = Math.max(0, look.moon.direction[1]);
			for (let channel = 0; channel < 3; channel += 1) {
				const lit =
					(look.albedo[channel]! / Math.PI) *
					(look.skyIrradiance[channel]! + sun[channel]! * sunCos + moon[channel]! * moonCos);
				expect(lit).toBeCloseTo(look.ground[channel]!, 6);
			}
		}
	});

	it('lights with the full direct illuminance per channel, warm Sun included', () => {
		for (const instant of [NOON, GOLDEN]) {
			const look = decorateGeographicLook(
				attachGeographicPresentation(resolveGeographicOpticalProduct(source(instant)), undefined),
			);
			const light = resolveSkySun(look, { bounds: null, shadowBounds: null, groundY: 0, flatGround: false })!;
			const color = new Color(light.color);
			const direct = look.sun.directNormalIlluminance;
			expect(direct[0]).toBeGreaterThan(rec709Luminance(direct));
			[color.r, color.g, color.b].forEach((channel, index) => {
				// Within the 8-bit hex colour's quantization (≤1%).
				expect(Math.abs(channel * light.intensity - direct[index]!)).toBeLessThan(0.01 * direct[index]!);
			});
		}
	});

	it('keeps the stylized plate on the look ground (control)', () => {
		const look = worldEnvironmentLook(skyFromPreset('daylight', 0))!;
		expect(look.kind).toBe('stylized');
		expect(worldEnvironmentPlateRadiance(look)).toEqual(look.ground);
	});
});

describe('Stage plate shadow catcher', { timeout: 30_000 }, () => {
	const frame = { bounds: null, shadowBounds: null, groundY: 0, flatGround: true } as const;
	const geographic = (utcSeconds: number) =>
		decorateGeographicLook(attachGeographicPresentation(resolveGeographicOpticalProduct(source(utcSeconds)), undefined));

	it('catches shadows only while a shadow-casting Sun or Moon exists', () => {
		const noon = geographic(NOON);
		expect(worldEnvironmentPlate(noon, frame)).toEqual({ radiance: noon.ground, catchShadows: true });
		expect(worldEnvironmentCastsShadow(worldEnvironmentLook(skyFromPreset('daylight', 0)), frame)).toBe(true);
	});

	it('catches nothing with both bodies below the horizon, so the plate equals the disc', () => {
		// A catcher with no shadow light reads every fragment as shadowed: at civil
		// dusk the shown plate was 0.8× the disc (docs/qa/lf-ground-rendering).
		const dusk = geographic(CIVIL_DUSK);
		expect(resolveSkySun(dusk, frame)).toBeNull();
		expect(worldEnvironmentPlate(dusk, frame)).toEqual({ radiance: dusk.ground, catchShadows: false });
	});
});

describe('geographic background lower hemisphere', { timeout: 30_000 }, () => {
	it('shows the Earth-intersected ground below the horizon and the field above it', () => {
		const look = attachGeographicPresentation(resolveGeographicOpticalProduct(source(NOON)), undefined);
		const background = createGeographicSkyBackground(look);
		const data = background.texture.image.data as Uint16Array;
		const scale = 2 ** look.storageExponent;
		const read = (row: number, column: number) => {
			const offset = (row * GEOGRAPHIC_SKY_WIDTH + column) * 4;
			return [0, 1, 2].map((channel) => DataUtils.fromHalfFloat(data[offset + channel]!) / scale);
		};
		// E1: the lower hemisphere is the transport's ground seen through the
		// atmosphere. Straight down it is the open ground itself (to the transport's
		// quadrature); toward the horizon distant ground fades into in-scattered haze.
		const nadir = read(0, 37);
		for (let channel = 0; channel < 3; channel += 1)
			expect(Math.abs(nadir[channel]! / look.groundRadiance[channel]! - 1)).toBeLessThan(0.03);
		for (const row of [10, GEOGRAPHIC_SKY_HEIGHT / 2 - 1]) {
			expect(Math.min(...read(row, 37))).toBeGreaterThan(0);
		}
		const above = read(GEOGRAPHIC_SKY_HEIGHT / 2 + 5, 37);
		expect(above).not.toEqual(read(GEOGRAPHIC_SKY_HEIGHT / 2 - 1, 37));
	});

	it('installs a new texture when only the ground albedo changes', () => {
		const dark = attachGeographicPresentation(resolveGeographicOpticalProduct(source(NOON)), undefined);
		const light = attachGeographicPresentation(
			resolveGeographicOpticalProduct(source(NOON, [0.5, 0.5, 0.5])),
			undefined,
		);
		const background = createGeographicSkyBackground(dark);
		const first = background.texture;
		expect(background.update(dark)).toBe(first);
		expect(background.update(light)).not.toBe(first);
	});
});

describe('presentation output transform', { timeout: 30_000 }, () => {
	it('applies the view gain once for Calibrated and Spatial', () => {
		expect(presentationOutputState(CALIBRATED_RESPONSE, 1)).toEqual({
			toneMapping: NoToneMapping,
			toneMappingExposure: 1,
		});
		expect(presentationOutputState(CALIBRATED_RESPONSE, 3e-5)).toEqual({
			toneMapping: LinearToneMapping,
			toneMappingExposure: 3e-5,
		});
		const spatial = { kind: 'spatial-v1', exposureEV: 1 } as const;
		const state = presentationOutputState(spatial, 3e-5);
		expect(state.toneMapping).toBe(SPATIAL_TONE_MAPPING);
		expect(state.toneMappingExposure).toBeCloseTo(displayGain(spatial) * 3e-5, 12);
	});
});

describe('exterior ground skylight binding', { timeout: 30_000 }, () => {
	it('binds only the declared exterior ground among unclipped surfaces', () => {
		const roles: string[] = [];
		const store = createMaterialStore({
			bindSkylight: (material: Material, _content: string, role) => {
				roles.push(`${material.type}:${role}`);
				return material;
			},
		});
		store.acquire({ kind: 'basic', color: 0xffffff, vertexColors: true, depthWrite: false, clip: false });
		store.acquire({ kind: 'lambert', vertexColors: true, clip: false });
		store.acquire({ kind: 'lambert', vertexColors: true, clip: false, skylight: 'exterior-ground' });
		store.acquire({ kind: 'lambert', color: '#e2e5de' });
		expect(roles).toEqual(['MeshLambertMaterial:exterior-ground', 'MeshLambertMaterial:surface']);
		expect(
			materialKey({ kind: 'lambert', vertexColors: true, clip: false, skylight: 'exterior-ground' }),
		).not.toBe(materialKey({ kind: 'lambert', vertexColors: true, clip: false }));
		store.dispose();
	});

	it('marks every receiving material for a per-draw refresh', () => {
		// three r187 refreshes per-object uniforms only for materials with a node
		// property; without it a still Sun froze the receiver at its detached zero.
		const receiver = createSkylightReceiver();
		const hasNode = (material: Material | null) =>
			material !== null && Object.values(material).some((value) => (value as { isNode?: boolean })?.isNode === true);
		const surface = bindSkylightMaterial(new MeshLambertMaterial(), receiver, 'surface');
		const ground = bindSkylightMaterial(new MeshLambertMaterial(), receiver, 'ground', 'exterior-ground');
		expect(hasNode(surface)).toBe(true);
		expect(hasNode(ground)).toBe(true);
		expect(hasNode(receiver.captureVariant(surface))).toBe(true);
		expect(hasNode(receiver.hitVariant(surface))).toBe(true);
		surface.dispose();
		ground.dispose();
	});

	it('never gives the exterior ground an LF6 capture or hit variant', () => {
		const receiver = createSkylightReceiver();
		const ground = bindSkylightMaterial(
			new MeshLambertMaterial({ vertexColors: true }),
			receiver,
			'ground',
			'exterior-ground',
		);
		const surface = bindSkylightMaterial(new MeshLambertMaterial(), receiver, 'surface');
		expect(ground).not.toBeInstanceOf(MeshBasicMaterial);
		expect(receiver.contentKey(ground)).toBeUndefined();
		expect(receiver.captureVariant(ground)).toBeNull();
		expect(receiver.hitVariant(ground)).toBeNull();
		expect(receiver.contentKey(surface)).toBe('surface');
		const spy = vi.fn();
		ground.addEventListener('dispose', spy);
		ground.dispose();
		surface.dispose();
		receiver.dispose();
	});
});
