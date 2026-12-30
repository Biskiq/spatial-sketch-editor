import { describe, expect, it } from 'vitest';
import type { SkyRadianceMapData } from '$lib/render/atmosphere/spectral/field';
import { SKY_TURNS } from '$lib/render/live-light/caustic-wgsl';
import { PARTS, sideToward, skyParts, skyTable, wayOf } from '$lib/render/live-light/sky-parts';

const frame = { east: [1, 0, 0], up: [0, 1, 0], north: [0, 0, 1] };
/** A sky that is 1 above the horizon, 0 below it, and 500 around one place. */
function sky(): SkyRadianceMapData {
	const [width, height] = [128, 64];
	const data = new Float32Array(3 * width * height);
	for (let y = height / 2; y < height; y++)
		for (let x = 0; x < width; x++)
			data.fill(x < 6 && y > 48 && y < 54 ? 500 : 1, 3 * (y * width + x), 3 * (y * width + x) + 3);
	return { width, height, data, frame } as unknown as SkyRadianceMapData;
}
const pane = { center: [0, 0, 0], radius: 2, half: [0.01, 1, 1.5] } as const;
const orb = { center: [0, 0, 0], radius: 0.5, half: null } as const;

describe('light from the sky that is sent at a body', () => {
	it('comes in over the side that the body shows', () => {
		expect(sideToward(orb, [0, 1, 0])).toBeCloseTo(Math.PI / 4);
		expect(sideToward(pane, [1, 0, 0])).toBeCloseTo(6);
		expect(sideToward(pane, [0, 0, 1])).toBeCloseTo(0.04);
		const s = Math.SQRT1_2;
		expect(sideToward(pane, [-s, s, 0])).toBeCloseTo(s * (6 + 0.06));
	});

	it('is asked for most where it is bright, and nowhere never', () => {
		const parts = skyParts(sky());
		for (const ball of [pane, orb]) {
			const { table } = skyTable(parts, ball);
			expect(table).toHaveLength(PARTS);
			expect(table[PARTS - 1]).toBe(1);
			const shares = Array.from(table, (v, i) => v - (i ? table[i - 1]! : 0));
			expect(Math.min(...shares)).toBeGreaterThan(0.04 / PARTS);
			const brightest = parts.indexOf(Math.max(...parts));
			expect(shares[brightest]!).toBeGreaterThan(20 / PARTS);
		}
	});

	it('adds up to the light that arrives, whatever is asked more often', () => {
		const parts = skyParts(sky());
		for (const ball of [pane, orb]) {
			const { table, power } = skyTable(parts, ball);
			let [sum, squares, evenly] = [0, 0, 0];
			for (const [i, own] of parts.entries()) {
				const share = table[i]! - (i ? table[i - 1]! : 0);
				const way = wayOf(Math.floor(i / SKY_TURNS) + 0.5, (i % SKY_TURNS) + 0.5);
				const one = ((4 * Math.PI) / PARTS / share) * own * sideToward(ball, way);
				sum += share * one;
				squares += share * one * one;
				evenly += PARTS * (share * one) ** 2;
			}
			expect(sum / power).toBeCloseTo(1, 4);
			// Photons are much more alike than if the sky were asked everywhere alike.
			expect(squares / sum ** 2 - 1).toBeLessThan(0.2);
			expect(evenly / sum ** 2 - 1).toBeGreaterThan(5);
		}
	});

	it('has a table where the sky is dark', () => {
		const { table, power } = skyTable(new Float64Array(PARTS), pane);
		expect(power).toBe(0);
		expect(table.every(Number.isFinite)).toBe(true);
	});
});
