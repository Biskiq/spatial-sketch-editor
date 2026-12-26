/** WS8 · a lamp indoors keeps its light, and little noise, however strong the sun outside is. */
import { describe, expect, it } from 'vitest';
import type { DiffuseLight, DiffuseSources } from '$lib/render/diffuse/types';
import { createLightSet } from '$lib/render/transport/lights';

const lamp = (key: string, x: number, power: number): DiffuseLight => ({
	kind: 'point',
	key,
	position: [x, 2, 0],
	intensity: [power, power, power],
	range: 0,
	decay: 2,
	shadow: true,
}) as DiffuseLight;
const sun: DiffuseLight = {
	kind: 'distant',
	key: 'sun',
	direction: [0, 1, 0],
	irradiance: [1e5, 1e5, 1e5],
} as DiffuseLight;
const set = (...lights: DiffuseLight[]) =>
	createLightSet({ lights, key: 'k' } as unknown as DiffuseSources);

describe('near and far lights', () => {
	it('samples a lamp every time beside a sun', () => {
		const lights = set(sun, lamp('a', 0, 1));
		const sample = lights.sampleNear([0, 0, 0], 0.5, 0.5, 0.5)!;
		expect(sample.selection).toBe(1);
		expect(sample.value[0]).toBeCloseTo(1 / 4, 6);
		expect(lights.lights[lights.sampleFar([0, 0, 0], 0.5, 0.5, 0.5)!.light]!.kind).toBe('distant');
	});

	it('gives the sum of the lamps from any draw when nothing blocks them', () => {
		const lights = set(lamp('a', 0, 1), lamp('b', 3, 8), lamp('c', -6, 40));
		const expected = 1 / 4 + 8 / 13 + 40 / 40;
		for (const u of [0, 0.1, 0.4, 0.7, 0.999999]) {
			const sample = lights.sampleNear([0, 0, 0], u, 0.5, 0.5)!;
			expect(sample.value[0]! / sample.selection).toBeCloseTo(expected, 6);
		}
	});

	it('has no near set without a lamp', () => {
		const lights = set(sun);
		expect([lights.hasFar, lights.hasNear]).toEqual([true, false]);
		expect(lights.sampleNear([0, 0, 0], 0.5, 0.5, 0.5)).toBeNull();
	});
});
