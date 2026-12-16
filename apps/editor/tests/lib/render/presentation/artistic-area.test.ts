/**
 * X2 · artistic G1 area source angular size and physical optical protection.
 *
 * An artistic departure changes the raster rectangle and luminance (same flux)
 * and keys a new artistic light descriptor, while the retained physical source
 * gives identical D1 transport inputs and settled bounce keys.
 */
import { describe, expect, it } from 'vitest';
import { Scene } from 'three';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import type { SceneLightEntity } from '@portfolio/project-model/scene';
import { describeSceneLights, resolveSceneLight } from '$lib/render/scene-light-description';
import {
	lightKey,
	physicalLightKey,
} from '$lib/render/resources/light-descriptor';
import { createLightStore } from '$lib/render/resources/light-store';
import { punctualSources } from '$lib/render/diffuse/binding';
import { bounceKey } from '$lib/render/skylight/bounce-key';

const AREA: Extract<SceneLightEntity, { light: 'area' }> = {
	kind: 'light',
	light: 'area',
	id: 'panel',
	name: 'Panel',
	color: '#fff4e0',
	width: 1.2,
	height: 0.6,
	flux: { unit: 'lm', value: 3600 },
	castShadow: true,
	position: [0, 2.7, 0],
	rotation: [-Math.PI / 2, 0, 0],
};

function sceneWith(presentation: unknown, treatment?: 'clay'): RuntimeScene {
	return {
		textures: [],
		materials: [],
		entities: [AREA],
		objects: [],
		environment: {
			...(presentation === undefined ? {} : { presentation }),
			...(treatment === undefined ? {} : { treatment }),
		},
	} as unknown as RuntimeScene;
}

const MINIATURE_SOURCE = {
	kind: 'miniature',
	lookScale: 0.1,
	halo: 0.2,
	sourceAngularScale: { kind: 'artistic', scale: 2 },
};

describe('X2 artistic G1 area source angular size', () => {
	it('keeps resolveAreaLight physical and applies tagged artistic size only to the resolved description', () => {
		const physicalEntity = resolveSceneLight(AREA);
		const physicalItem = describeSceneLights(sceneWith(undefined)).items[0]!;
		const artisticScene = sceneWith(MINIATURE_SOURCE);
		const artisticItem = describeSceneLights(artisticScene).items[0]!;
		const artistic = artisticItem.light;
		expect(physicalEntity.kind).toBe('area');
		expect(physicalItem.light).toEqual(physicalEntity);
		expect(artistic.kind).toBe('area');
		if (physicalEntity.kind !== 'area' || artistic.kind !== 'area') return;
		expect(artistic.width).toBeCloseTo(2.4, 12);
		expect(artistic.height).toBeCloseTo(1.2, 12);
		expect(artistic.luminance).toBeCloseTo(physicalEntity.luminance / 4, 12);
		// Total flux is preserved: L' × 4A = L × A.
		expect(artistic.luminance * artistic.width * artistic.height).toBeCloseTo(
			physicalEntity.luminance * physicalEntity.width * physicalEntity.height,
			10,
		);
		expect(artistic.artistic).toEqual({
			kind: 'artistic',
			scale: 2,
			physical: {
				width: physicalEntity.width,
				height: physicalEntity.height,
				luminance: physicalEntity.luminance,
			},
		});
		expect(artistic.panel).not.toEqual(physicalEntity.panel);
		// The artistic key is distinct; the physical key is identical.
		expect(artisticItem.key).not.toBe(physicalItem.key);
		expect(lightKey(artistic)).not.toBe(lightKey(physicalItem.light));
		expect(physicalLightKey(artistic)).toBe(physicalLightKey(physicalItem.light));
	});

	it('returns the physical descriptor when scale is 1, absent, or an inspection treatment wins', () => {
		const physical = describeSceneLights(sceneWith(undefined)).items[0]!;
		expect(describeSceneLights(sceneWith({ kind: 'miniature', lookScale: 0.1, halo: 0 })).items[0]!.key).toBe(
			physical.key,
		);
		expect(
			describeSceneLights(
				sceneWith({ ...MINIATURE_SOURCE, sourceAngularScale: { kind: 'artistic', scale: 1 } }),
			).items[0]!.key,
		).toBe(physical.key);
		expect(describeSceneLights(sceneWith(MINIATURE_SOURCE, 'clay')).items[0]!.key).toBe(physical.key);
	});

	it('retains physical source values in the light store, D1 sources and bounce key', () => {
		const physical = describeSceneLights(sceneWith(undefined)).items[0]!;
		const artistic = describeSceneLights(sceneWith(MINIATURE_SOURCE)).items[0]!;
		const store = createLightStore();
		const physicalLease = store.acquire(physical.light);
		const artisticLease = store.acquire(artistic.light);
		expect(artisticLease.key).not.toBe(physicalLease.key);
		const artisticArea = artisticLease.light as unknown as {
			width: number;
			height: number;
			intensity: number;
			userData: Record<string, unknown>;
		};
		expect(artisticArea.width).toBeCloseTo(2.4, 12);
		expect(artisticArea.height).toBeCloseTo(1.2, 12);
		expect(artisticArea.userData.physicalArea).toEqual({
			width: 1.2,
			height: 0.6,
			luminance: (physical.light as { luminance: number }).luminance,
		});
		// Place both realized lights in separate scenes with the same placement.
		const physicalScene = new Scene();
		physicalLease.light.position.set(0, 2.7, 0);
		physicalLease.light.rotation.set(-Math.PI / 2, 0, 0);
		physicalLease.light.updateMatrixWorld(true);
		physicalScene.add(physicalLease.light);
		const artisticScene = new Scene();
		artisticLease.light.position.set(0, 2.7, 0);
		artisticLease.light.rotation.set(-Math.PI / 2, 0, 0);
		artisticLease.light.updateMatrixWorld(true);
		artisticScene.add(artisticLease.light);
		expect(punctualSources(artisticScene).key).toBe(punctualSources(physicalScene).key);
		expect(bounceKey([], artisticScene, () => undefined)).toBe(
			bounceKey([], physicalScene, () => undefined),
		);
		physicalLease.release();
		artisticLease.release();
	});
});
