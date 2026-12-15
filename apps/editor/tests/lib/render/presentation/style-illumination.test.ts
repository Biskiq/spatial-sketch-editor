/**
 * X1 · scene-relative linear illumination: the tonal and bounce models are
 * production consumers, not detached vocabulary.
 */
import { describe, expect, it } from 'vitest';
import type { RuntimeScene, SceneLightEntity } from '@portfolio/project-model/scene';
import { createStyleLighting } from '$lib/render/presentation/style/illumination';
import { STYLE_PRESETS } from '$lib/render/presentation/style/recipe';

const fixture = (lights: SceneLightEntity[]): RuntimeScene => ({
	textures: [],
	materials: [],
	entities: lights,
	objects: []
});

const spot: SceneLightEntity = {
	kind: 'light',
	light: 'spot',
	id: 'key',
	name: 'Key',
	position: [0, 2, 0],
	rotation: [-Math.PI / 2, 0, 0],
	color: '#ffe2c4',
	intensity: 40,
	angle: 0.7,
	penumbra: 0.2,
	castShadow: false
};

const point: SceneLightEntity = {
	kind: 'light',
	light: 'point',
	id: 'fill',
	name: 'Fill',
	position: [0, 1, -2],
	rotation: [0, 0, 0],
	color: '#cfe0ff',
	intensity: 8,
	castShadow: false
};

describe('X1 · scene-relative illumination', () => {
	it('samples the actual lights and returns a normalized tint', () => {
		const lighting = createStyleLighting(fixture([spot, point]));
		expect(lighting).not.toBeNull();
		expect(lighting!.lights).toBe(2);
		// Inverse-square falloff: the same normal close to the fill is brighter.
		const near = lighting!.sample([0, 1.2, 0], [0, 0, -1] as [number, number, number]);
		const far = lighting!.sample([4, 1.2, 0], [0, 0, -1] as [number, number, number]);
		expect(near.luminance).toBeGreaterThan(far.luminance);
		expect(near.luminance).toBeGreaterThan(0);
		// The tint is a normalized chroma: luminance weights sum to one.
		const tintLuma = 0.2126 * near.tint[0] + 0.7152 * near.tint[1] + 0.0722 * near.tint[2];
		expect(tintLuma).toBeCloseTo(1, 6);
	});

	it('applies the artistic bounce gains once, on separately retained groups', () => {
		const physical = createStyleLighting(fixture([point]));
		const emphasised = createStyleLighting(fixture([point]), STYLE_PRESETS.painterly.bounce);
		const normal: [number, number, number] = [0, 1, 0];
		const a = physical!.sample([0, 1.2, 0], normal).luminance;
		const b = emphasised!.sample([0, 1.2, 0], normal).luminance;
		// The point belongs to first diffuse; a gain above 1 raises it.
		expect(b).toBeGreaterThan(a);
		expect(emphasised!.key).not.toBe(physical!.key);
	});

	it('refuses a scene with no usable light', () => {
		expect(createStyleLighting(fixture([]))).toBeNull();
		expect(createStyleLighting(null)).toBeNull();
	});
});
