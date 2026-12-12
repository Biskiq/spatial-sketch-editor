/**
 * E1 aerial texture layout: levels share the depth axis with the azimuth
 * columns, so every admitted table shape fits the 256-texel axis floor, and
 * each level's block carries its own wrap columns; the height blend between
 * levels is geometric.
 */
import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import { AERIAL_TILES, aerialHeightQualified, type AerialTable } from '$lib/render/atmosphere';
import {
	AERIAL_DEFAULTS,
	AERIAL_LEVELS_METERS,
	aerialLevelBlend,
} from '$lib/render/atmosphere/spectral/aerial';
import { WORLD_ATMOSPHERE_QUALITY } from '$lib/render/atmosphere/spectral/world';
import { AERIAL_TEXTURE_AXIS_LIMIT, aerialTexture } from '$lib/render/aerial-perspective';

const CELL = AERIAL_TILES * 3;

function syntheticTable(shape: {
	levels: readonly number[];
	elevationCount: number;
	azimuthCount: number;
	distanceCount: number;
}): AerialTable {
	const { levels, elevationCount: E, azimuthCount: N, distanceCount: D } = shape;
	const data = new Float32Array(levels.length * E * N * D * CELL);
	// Small integers stay exact in half float: level·100 + azimuth column.
	for (let level = 0; level < levels.length; level += 1)
		for (let e = 0; e < E; e += 1)
			for (let a = 0; a < N; a += 1)
				for (let k = 0; k < D; k += 1) {
					const base = (((level * E + e) * N + a) * D + k) * CELL;
					for (let c = 0; c < CELL; c += 1) data[base + c] = level * 100 + a;
				}
	return {
		key: 'synthetic',
		levels,
		azimuthCount: N,
		elevationCount: E,
		distanceCount: D,
		maxDistanceMeters: 200_000,
		distanceScaleMeters: 20,
		sunDirection: [0, 1, 0],
		moonDirection: [0, -1, 0],
		azimuthOrigin: 0,
		aerosolAsymmetry: 0.8,
		tint: [1, 1, 1],
		data,
	};
}

const shapes = {
	full: { ...AERIAL_DEFAULTS, levels: AERIAL_LEVELS_METERS },
	coarse: { ...AERIAL_DEFAULTS, ...WORLD_ATMOSPHERE_QUALITY.coarse.aerial },
} as const;

describe('E1 aerial texture layout', () => {
	for (const [name, shape] of Object.entries(shapes)) {
		it(`keeps every ${name} axis within the 3D-texture floor and wraps per level`, () => {
			const table = syntheticTable(shape as Parameters<typeof syntheticTable>[0]);
			const texture = aerialTexture(table, 0);
			const { width, height, depth } = texture.image;
			const L = table.levels.length;
			const N = table.azimuthCount;
			expect(Math.max(width, height, depth)).toBeLessThanOrEqual(AERIAL_TEXTURE_AXIS_LIMIT);
			expect([width, height, depth]).toEqual([AERIAL_TILES * table.distanceCount, table.elevationCount, L * (N + 2)]);
			const texels = texture.image.data as Uint16Array;
			const at = (z: number) => DataUtils.fromHalfFloat(texels[(z * height * width + 3 * width + 5) * 4]!);
			for (let level = 0; level < L; level += 1) {
				const block = level * (N + 2);
				expect(at(block)).toBe(level * 100 + N - 1);
				for (let a = 0; a < N; a += 1) expect(at(block + 1 + a)).toBe(level * 100 + a);
				expect(at(block + N + 1)).toBe(level * 100);
			}
			texture.dispose();
		});
	}

	it('declares camera heights above the top level outside the envelope', () => {
		const table = { levels: AERIAL_LEVELS_METERS };
		expect(aerialHeightQualified(table, 0)).toBe(true);
		expect(aerialHeightQualified(table, 8_000)).toBe(true);
		expect(aerialHeightQualified(table, 8_001)).toBe(false);
		expect(aerialHeightQualified({ levels: shapes.coarse.levels! }, 8_000)).toBe(true);
	});
});

describe('E1 aerial height blend', () => {
	it('reproduces an exponential profile between levels and stays linear across a vanishing tile', () => {
		const density = (h: number) => Math.exp(-h / 1_200);
		const blended = aerialLevelBlend(density(5_000), density(8_000), 0.5);
		expect(blended / density(6_500) - 1).toBeCloseTo(0, 12);
		expect(aerialLevelBlend(0, 2, 0.25)).toBe(0.5);
		expect(aerialLevelBlend(3, 3, 0.7)).toBeCloseTo(3, 12);
		expect(aerialLevelBlend(1, 4, 0)).toBe(1);
		expect(aerialLevelBlend(1, 4, 1)).toBe(4);
	});
});
