/**
 * E1 bounded residency: GPU aerial tables (rewritten in place; at most
 * the current and one retired across a change of shape), the per-realm optical product cache (count and bytes) and the
 * directional table cache.
 */
import { describe, expect, it, vi } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import { Data3DTexture } from 'three';
import { siteFrame } from '$lib/render/atmosphere';
import { NATURAL_EARTH_RECIPE } from '$lib/render/atmosphere/spectral/medium';
import {
	buildWorldAtmosphere,
	DIRECTIONAL_CACHE_MAX,
	installWorldDirectional,
	worldDirectionalResidency,
	worldRecipeTables,
} from '$lib/render/atmosphere/spectral/world';
import type { MsTable } from '$lib/render/atmosphere/spectral/ms-field';
import { aerialTexture, createAerialPerspective } from '$lib/render/aerial-perspective';
import {
	geographicProductResidency,
	installGeographicOpticalProduct,
	PRODUCT_CACHE_BYTES,
	type GeographicOpticalProduct,
} from '$lib/render/geographic-environment';

const moon = { direction: [0, -1, 0] as [number, number, number], aboveLux: 0 };

function aerialAt(altitude: number) {
	const a = (altitude * Math.PI) / 180;
	const world = buildWorldAtmosphere(
		worldRecipeTables(NATURAL_EARTH_RECIPE, 'coarse'),
		siteFrame(0),
		{ direction: [0, Math.sin(a), -Math.cos(a)], aboveLux: 127_500 },
		moon,
		{ quality: 'coarse', sourcesKey: `residency-${altitude}` },
	);
	return {
		table: world.aerial,
		storageExponent: 0,
		groundRadiance: [0.1, 0.1, 0.1] as const,
		siteElevationMeters: 0,
	};
}

describe('E1 bounded atmospheric residency', { timeout: 30_000 }, () => {
	it('rewrites one aerial texture in place, so an object Three does not refresh keeps a live table', () => {
		const dispose = vi.spyOn(Data3DTexture.prototype, 'dispose');
		const uploads = vi.spyOn(Data3DTexture.prototype, 'needsUpdate', 'set');
		const states = [10, 20, 30, 40, 50].map(aerialAt);
		const aerial = createAerialPerspective(states[0]!);
		const fog = aerial.fogNode;
		for (const state of states.slice(1))
			expect(aerial.update(state)).toEqual({ rebuilt: false, uploaded: true });
		expect(aerial.fogNode).toBe(fog);
		expect(dispose).not.toHaveBeenCalled();
		expect(new Set(uploads.mock.contexts).size).toBe(1);
		const texture = uploads.mock.contexts[0] as unknown as Data3DTexture;
		expect(texture.image.data).toEqual(aerialTexture(states[4]!.table, 0).image.data);
		aerial.dispose();
		expect(dispose).toHaveBeenCalledTimes(1);
		uploads.mockRestore();
		dispose.mockRestore();
	});

	it('keeps at most the current and one retired texture when the table changes shape', () => {
		const dispose = vi.spyOn(Data3DTexture.prototype, 'dispose');
		const state = aerialAt(30);
		const reshaped = (key: string, maxDistanceMeters: number) => ({
			...state,
			table: { ...state.table, key, maxDistanceMeters },
		});
		const aerial = createAerialPerspective(state);
		for (const next of [reshaped('a', 1e5), reshaped('b', 2e5 + 1), reshaped('c', 3e5)])
			expect(aerial.update(next)).toEqual({ rebuilt: true, uploaded: true });
		expect(dispose).toHaveBeenCalledTimes(2);
		aerial.dispose();
		expect(dispose).toHaveBeenCalledTimes(4);
		dispose.mockRestore();
	});

	it('reuses the uploaded aerial texture when only uniforms change (an exposure edit)', () => {
		const dispose = vi.spyOn(Data3DTexture.prototype, 'dispose');
		const state = aerialAt(30);
		const aerial = createAerialPerspective(state);
		const fog = aerial.fogNode;
		const reused = aerial.update({ ...state, groundRadiance: [0.2, 0.2, 0.2] });
		expect(reused).toEqual({ rebuilt: false, uploaded: false });
		expect(aerial.fogNode).toBe(fog);
		expect(dispose).not.toHaveBeenCalled();
		// A new storage exponent re-encodes the table.
		expect(aerial.update({ ...state, storageExponent: -3 }).uploaded).toBe(true);
		aerial.dispose();
		dispose.mockRestore();
	});

	it('bounds the optical product cache by bytes as well as count', () => {
		const sky = (minute: number) =>
			geographicSkyFrom({
				site: { latitude: 10, longitude: 20, elevation: 0, northBearing: 0 },
				instant: { utcSeconds: 1_700_000_000 + minute * 60, offsetMinutes: 0 },
			});
		const fullBytes = 10 * 1024 * 1024;
		for (let minute = 0; minute < 12; minute += 1)
			installGeographicOpticalProduct({
				source: sky(minute),
				quality: 'full',
				validity: { transport: 'directional' },
				field: { data: new Float32Array(1) },
				aerial: { data: { byteLength: fullBytes } },
			} as unknown as GeographicOpticalProduct);
		const residency = geographicProductResidency();
		expect(residency.bytes).toBeLessThanOrEqual(PRODUCT_CACHE_BYTES);
		expect(residency.products).toBe(Math.floor(PRODUCT_CACHE_BYTES / (fullBytes + 4)));
	});

	it('holds at most two directional tables, replacing by recipe', () => {
		const table = (aod: number) =>
			({
				recipeKey: `recipe-${aod}`,
				rayleigh: new Float32Array(4),
				aerosol: new Float32Array(8),
				groundDiffuse: { data: new Float32Array(2) },
			}) as unknown as MsTable;
		for (const aod of [0.1, 0.2, 0.3, 0.3]) installWorldDirectional(table(aod));
		expect(worldDirectionalResidency()).toEqual({
			tables: DIRECTIONAL_CACHE_MAX,
			bytes: DIRECTIONAL_CACHE_MAX * (16 + 32 + 8),
		});
	});
});
