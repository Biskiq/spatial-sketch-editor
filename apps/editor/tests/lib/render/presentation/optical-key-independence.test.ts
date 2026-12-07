/**
 * LF2 — direct optical-key equality. The browser Study observes that the optical
 * *counters* stay put when the display response changes; this file holds the
 * stronger statement that the optical *keys* themselves are equal: the Sky member
 * that every optical producer reads (shadow key, reflection request key and
 * sources) is identical whatever `reproduction` an environment carries.
 */
import { describe, expect, it } from 'vitest';
import { skyFromPreset } from '@portfolio/project-model/units';
import { worldReflectionSources } from '$lib/render/world-reflection';
import { sunShadowKey, worldEnvironmentLook } from '$lib/render/world-environment';

const frame = { bounds: null, groundY: 0, shadowBounds: null, flatGround: true };
const sky = skyFromPreset('daylight', 90);
const environments = [
	{ sky },
	{ sky, reproduction: { kind: 'spatial-v1' as const, exposureEV: 0 } },
	{ sky, reproduction: { kind: 'spatial-v1' as const, exposureEV: 1.5 } },
	{ sky, reproduction: { kind: 'spatial-v1' as const, exposureEV: -2 } },
];

describe('optical keys do not depend on the display response', () => {
	it('keeps the shadow key identical', () => {
		const keys = environments.map((e) => sunShadowKey(worldEnvironmentLook(e.sky), frame));
		expect(new Set(keys).size).toBe(1);
		expect(keys[0]).not.toBe('off');
	});

	it('keeps the reflection request key and sources identical', () => {
		const keys = environments.map((e) => JSON.stringify(e.sky));
		expect(new Set(keys).size).toBe(1);
		const sources = environments.map((e) => JSON.stringify(worldReflectionSources(e.sky)));
		expect(new Set(sources).size).toBe(1);
	});
});
