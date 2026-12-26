// @vitest-environment node
import { DirectionalLight, Group, PointLight, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { punctualSources } from '$lib/render/diffuse/binding';

function sceneOf(order: readonly number[], unnamed = false) {
	const sun = new DirectionalLight(0xffffff, 3);
	sun.name = 'sun';
	sun.position.set(1, 2, 3);
	const lamps = [1, 2].map((x) => {
		const lamp = new PointLight(0xffeecc, 10 * x);
		if (!unnamed) lamp.userData.sourceId = `lamp-${x}`;
		lamp.position.set(x, 2, 0);
		return new Group().add(lamp);
	});
	const scene = new Scene();
	const all = [sun, ...lamps];
	for (const index of order) scene.add(all[index]!);
	scene.updateMatrixWorld(true);
	return scene;
}

describe('the lights that solved light is kept by', () => {
	it.each([false, true])('do not depend on the order they were added in (unnamed: %s)', (unnamed) => {
		const first = punctualSources(sceneOf([0, 1, 2], unnamed));
		const again = punctualSources(sceneOf([2, 1, 0], unnamed));
		expect(again.key).toBe(first.key);
		expect(again.lights).toEqual(first.lights);
		expect(first.lights.map((light) => light.kind)).toEqual(['distant', 'point', 'point']);
	});
});
