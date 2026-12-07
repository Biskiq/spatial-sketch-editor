/**
 * LF3 · a loaded model's measured extent replaces the authored envelope.
 *
 * A creator-model fallback is an approximate pre-arrival envelope. Reflection
 * admission must use the drawn template's own bounds once the bytes exist, so a
 * model that leaves the qualified Room cannot keep a local binding by its
 * anchor or its small fallback box.
 */
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createCasterChannel } from '$lib/render/resources/caster-channel';
import {
	createSceneModelRepresentation,
	type ModelTemplate,
	type SceneModelContext,
	type SceneModelSupport,
} from '$lib/render/scene-model-representation';
import { createModelTemplateLoader, sceneModelSupport } from '$lib/render/models/scene-model-support';
import { describeSceneModel } from '$lib/render/scene-render-description';
import type { LocalBounds3 } from '$lib/render/reflection/local-reflection-geometry';
import type { ReflectionBinding } from '$lib/render/resources/reflection-store';

function template(width: number): Group {
	const scene = new Group();
	const mesh = new Mesh(new BoxGeometry(width, 1, 1), new MeshStandardMaterial());
	mesh.position.y = 0.5;
	scene.add(mesh);
	return scene;
}

function fakeFetch() {
	const waiting = new Map<string, { resolve(value: ModelTemplate): void; reject(error: Error): void }>();
	return {
		fetch: (url: string) =>
			new Promise<ModelTemplate>((resolve, reject) => waiting.set(url, { resolve, reject })),
		deliver(url: string, next: Object3D): void {
			waiting.get(url)?.resolve({ template: next, animationNames: [] });
			waiting.delete(url);
		},
	};
}

async function settle(): Promise<void> {
	for (let index = 0; index < 8; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

const ITEM = describeSceneModel({
	id: 'imported-extent',
	assetId: 'creator-extent',
	fallback: 'generic',
	footprint: { width: 1, depth: 1 },
	position: [0, 0, 0],
	rotation: [0, 0, 0],
	scale: 1,
	look: null,
});

function harness() {
	const fetcher = fakeFetch();
	const support: SceneModelSupport = {
		...sceneModelSupport,
		createLoader: () => createModelTemplateLoader(fetcher.fetch),
	};
	const seen: LocalBounds3[] = [];
	const binding: ReflectionBinding = {
		id: 7,
		kind: 'local',
		subscribe: () => () => {},
	};
	const models = createSceneModelRepresentation({
		store: createMaterialStore(),
		geometry: createGeometryStore(),
		casters: createCasterChannel(),
	});
	const context = (): SceneModelContext => ({
		support,
		urls: null,
		scope: null,
		reflectionLayout: {} as never,
		reflectionAt: (_anchor, _layout, bounds) => {
			if (bounds !== undefined) seen.push(bounds);
			return bounds !== undefined && bounds.max[0] <= 2 ? binding : null;
		},
	});
	return { fetcher, models, context, seen, binding };
}

describe('LF3 loaded model reflection admission', () => {
	it('uses the measured whole extent after arrival and withdraws local membership', async () => {
		const h = harness();
		const url = 'https://assets.test/extent.glb';
		h.models.update([ITEM], { ...h.context(), urls: new Map([[ITEM.assetId, url]]) });
		const before = h.seen.at(-1)!;
		expect(before.max[0] - before.min[0]).toBeLessThan(2);

		h.fetcher.deliver(url, template(8));
		await settle();
		expect(h.models.stateOf(ITEM.id)?.status).toBe('ready');
		const after = h.seen.at(-1)!;
		expect(after.max[0] - after.min[0]).toBeCloseTo(8, 5);
		// The drawn instance is outside the Room, so it has no local binding even
		// though the small fallback envelope was inside.
		expect(h.models.stateOf(ITEM.id)?.status).toBe('ready');
		expect(h.binding.id).toBe(7);
		expect(after.max[0]).toBeGreaterThan(2);
	});

	it('keeps a model whose measured extent is inside the Room', async () => {
		const h = harness();
		const url = 'https://assets.test/small.glb';
		h.models.update([ITEM], { ...h.context(), urls: new Map([[ITEM.assetId, url]]) });
		h.fetcher.deliver(url, template(1.4));
		await settle();
		expect(h.seen.at(-1)!.max[0] - h.seen.at(-1)!.min[0]).toBeCloseTo(1.4, 5);
		expect(h.seen.at(-1)!.max[0]).toBeLessThanOrEqual(2);
	});

	it('re-admits from measured bounds after a placement change', async () => {
		const h = harness();
		const url = 'https://assets.test/moved.glb';
		h.models.update([ITEM], { ...h.context(), urls: new Map([[ITEM.assetId, url]]) });
		h.fetcher.deliver(url, template(1.4));
		await settle();
		const moved = { ...ITEM, transform: { ...ITEM.transform, position: [4, 0, 0] as const } };
		h.models.update([moved], { ...h.context(), urls: new Map([[ITEM.assetId, url]]) });
		const after = h.seen.at(-1)!;
		expect(after.min[0]).toBeCloseTo(3.3, 5);
		expect(after.max[0]).toBeCloseTo(4.7, 5);
	});
});
