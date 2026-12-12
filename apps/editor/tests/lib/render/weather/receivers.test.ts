import { expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import {
	MAX_RECEIVER_CELLS,
	receiverCell,
	receiverReflections,
} from '$lib/render/weather/receivers';
import { worldReflectionSources } from '$lib/render/world-reflection';
import { resolveGeographicOpticalProduct } from '$lib/render/geographic-environment';

const layer = {
	base: 400,
	top: 650,
	originX: 7,
	originZ: 15,
	phaseX: 30,
	phaseZ: -51,
	seed: 14,
	coverage: 0.5,
	opticalDepth: 4,
	precipitation: 0,
};
const sky = geographicSkyFrom({
	site: { latitude: 43, longitude: -79, elevation: 70, northBearing: 0 },
	instant: { utcSeconds: Date.UTC(2025, 5, 21, 17) / 1000, offsetMinutes: -240 },
	clouds: layer,
});

it('quantizes receivers to the cloud miss footprint', () => {
	expect(receiverCell([15.9, 1.9, -16.1])).toEqual([0, 0, -32]);
	expect(receiverCell([16.1, 2.1, 47])).toEqual([32, 4, 32]);
});

it('binds each receiver footprint, never the viewer, and bounds residency', () => {
	const pool = receiverReflections({ sky: () => sky, renderer: () => null, onInstall: () => {} });
	const a = pool.bindingAt([1, 0, 1]);
	expect(pool.bindingAt([3, 1, -2])).toBe(a);
	const b = pool.bindingAt([200, 0, 0]);
	expect(b).not.toBe(a);
	for (let i = 2; i < MAX_RECEIVER_CELLS; i++) pool.bindingAt([0, 0, 200 * i]);
	expect(pool.stats().cells).toHaveLength(MAX_RECEIVER_CELLS);
	// Full and every resident cell current: the next receiver coalesces, counted.
	expect(pool.bindingAt([210, 0, 30])).toBe(b);
	expect(pool.stats().coalesced).toBe(1);
	// After receivers move, a stale cell yields its residency to a new footprint.
	expect(pool.regenerate()).toBe(true);
	pool.bindingAt([1, 0, 1]);
	const c = pool.bindingAt([5000, 0, 0]);
	expect(c).not.toBe(a);
	expect(pool.stats()).toMatchObject({ evicted: 1, coalesced: 1 });
	expect(pool.stats().cells).toContainEqual([4992, 0, 0]);
	expect(pool.stats().cells).toContainEqual([0, 0, 0]);
	pool.dispose();
});

it('evaluates the reflected cloud layer at the receiver footprint', () => {
	resolveGeographicOpticalProduct(sky, 'coarse');
	const at = (origin: readonly [number, number, number]) => {
		const exterior = worldReflectionSources(sky, undefined, {
			origin: receiverCell(origin),
		})!.exterior;
		if (exterior.recipe !== 'exterior-sky/2') throw Error('geographic source');
		return exterior;
	};
	// Two receivers inside one footprint share a field; one 1 km away does not.
	expect(at([3, 0, 4]).key).toBe(at([-5, 1, 9]).key);
	const near = at([0, 0, 0]),
		far = at([1024, 0, 0]);
	expect(near.key).not.toBe(far.key);
	expect(near.field.sample([0, 1, 0])).not.toEqual(far.field.sample([0, 1, 0]));
	// Translating the cloud phase by the receiver offset reproduces the far field.
	const shifted = worldReflectionSources(
		{ ...sky, clouds: { ...layer, phaseX: layer.phaseX - 1024 } },
		undefined,
		{ origin: [0, 0, 0] },
	)!.exterior;
	if (shifted.recipe !== 'exterior-sky/2') throw Error('geographic source');
	expect(shifted.field.sample([0, 1, 0])[1]).toBeCloseTo(far.field.sample([0, 1, 0])[1], 6);
}, 30000);
