/** G4 · the least that clouds take from a whole World, by which the light of its sun is counted. */
import { expect, it } from 'vitest';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { shadow, shadowMost } from '$lib/render/weather/clouds';

const layer = (over = {}) => ({
	base: 900,
	top: 1600,
	coverage: 0.4,
	opticalDepth: 6,
	seed: 7,
	originX: 0,
	originZ: 0,
	phaseX: 310,
	phaseZ: -120,
	precipitation: 0,
	...over,
});

it('is never below the shadow of any place or direction that it speaks for', () => {
	let tight = 0;
	for (const seed of [1, 7, 4096])
		for (const coverage of [0.1, 0.5, 0.9, 1])
			for (const elevation of [0.15, 0.6, 1.2, 1.57])
				for (const [radius, angle] of [
					[12, 0.0046],
					[80, 0.03],
				] as const) {
					const c = layer({ seed, coverage });
					const toward = (up: number, turn: number): Vec3 => [
						Math.cos(up) * Math.cos(turn),
						Math.sin(up),
						Math.cos(up) * Math.sin(turn),
					];
					const o: Vec3 = [40, 2, -700];
					const most = shadowMost(c, o, toward(elevation, 1), radius, angle);
					for (let k = 0; k < 12; k++) {
						const at = (k * Math.PI) / 6;
						const place: Vec3 = [o[0] + radius * Math.cos(at), o[1], o[2] + radius * Math.sin(at)];
						const up = elevation + angle * 0.99 * Math.sin(5 * at);
						const d = toward(up, 1 + (angle * 0.7 * Math.cos(3 * at)) / Math.max(0.2, Math.cos(up)));
						expect(shadow(c, place, d)).toBeLessThanOrEqual(most * (1 + 1e-9));
					}
					if (most < 0.1) tight++;
				}
	expect(tight).toBeGreaterThan(20);
});

it('says nothing where a place may be within the clouds or the light comes from the horizon', () => {
	expect(shadowMost(layer(), [0, 895, 0], [0, 1, 0], 20, 0.01)).toBe(1);
	expect(shadowMost(layer(), [0, 0, 0], [1, 0.01, 0], 20, 0.01)).toBe(1);
});
