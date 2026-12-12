import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import { cubeTexel, integrateAtlas } from '$lib/render/skylight/atlas';
import {
	directions,
	DIRECTION_COUNT,
	dot,
	FACE_SIZE,
	IRRADIANCE_SIZE,
	momentVisibility,
	paddedOctTile,
	siteGrid,
} from '$lib/render/skylight/sampling';

describe('LF5 directional quadrature and retained visibility', () => {
	it('integrates the sphere and inverts every camera face centre', () => {
		expect(directions.reduce((sum, ray) => sum + ray.omega, 0)).toBeCloseTo(4 * Math.PI, 12);
		for (const [i, ray] of directions.entries()) {
			const [face, x, y] = cubeTexel(ray.direction);
			expect(face).toBe(Math.floor(i / FACE_SIZE ** 2));
			expect(x).toBeCloseTo(i % FACE_SIZE, 12);
			expect(y).toBeCloseTo(Math.floor(i / FACE_SIZE) % FACE_SIZE, 12);
		}
	});

	it('integrates constant radiance to pi in every stored irradiance direction', () => {
		const together = paddedOctTile(IRRADIANCE_SIZE);
		const grid = siteGrid({ min: [0, 0, 0], max: [0, 0, 0] });
		const depth = new Float32Array(DIRECTION_COUNT).fill(1);
		const hit = new Uint8Array(DIRECTION_COUNT);
		const sky = {
			field: {
				layout: 'e1-horizon/1' as const,
				width: 2, height: 2, observerHeightMeters: 0,
				frame: { up: [0, 1, 0], east: [1, 0, 0], north: [0, 0, -1] } as const,
				profileKey: '', sourcesKey: '', recipeKey: '', data: new Float32Array(12).fill(1),
			},
		};
		const build = () => integrateAtlas({ grid, sky, sites: [{ origin: [0, 0, 0], active: true, hit, depth }] });
		const { irradiance, exponent } = build();
		const stride = IRRADIANCE_SIZE + 2;
		for (const [texel] of together.entries()) {
			const offset = ((Math.floor(texel / stride) * 16 * stride) + texel % stride) * 4;
			const value = DataUtils.fromHalfFloat(irradiance[offset]!) * 2 ** -exponent;
			expect(Math.abs(value - Math.PI)).toBeLessThan(0.01 * Math.PI);
		}
		hit.fill(1);
		expect(build().irradiance.every((value, index) => index % 4 === 3 || value === 0)).toBe(true);
	});

	it('integrates zero irradiance on the hidden side of a blocked hemisphere', () => {
		const normal = [0, 1, 0] as const;
		const energy = directions.reduce((total, { direction, omega }) =>
			total + (direction[1] < 0 ? Math.max(0, dot(direction, normal)) * omega : 0), 0);
		expect(energy).toBe(0);
	});

	it('does not let zero-variance contacts transmit through blockers', () => {
		expect(momentVisibility(0.5, 0.5, 0.25)).toBe(1);
		expect(momentVisibility(0.51, 0.5, 0.25)).toBe(0);
		expect(momentVisibility(0.75, 0.5, 0.3125)).toBe(0.5);
	});
});
