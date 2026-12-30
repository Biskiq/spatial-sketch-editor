/**
 * E7/R4 — the retained primitive/Form representation.
 *
 * Everything here is a count or an identity, because that is the packet's
 * contract: one root for the Canvas lifetime, one group/mesh per drawable, a
 * rebuild only for a changed item, leases on the Canvas stores, a pick root per
 * entity, and nothing shared across Canvases.
 */
import { drawableIdOf, nameDrawable } from '$lib/render/optics/drawable-id';
import { createReflectionStore } from '$lib/render/resources/reflection-store';
import { createExactSurfaceAdmission } from '$lib/render/optics/exact-surface-admission';
import { exactSurfaceOf } from '$lib/render/resources/exact-surface-material';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	Mesh,
	type Material,
	MeshStandardMaterial,
	Texture,
	type Object3D
} from 'three';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import {
	createSceneEntityRepresentation,
	type SceneEntityRepresentation
} from '$lib/render/scene-entity-representation';
import type { SceneRenderDescription, SceneRenderItem } from '$lib/render/resources/scene-render-item';
import type { FinishTargetOutcome } from '$lib/render/resources/finish-outcome-sink';
import {
	__resetDefaultSourceLoaderForTests,
	acquireEffectiveVariant,
	deferredTextureReleaseCount,
	flushDeferredTextureReleases,
	loadEffectiveTextures,
	releaseEffectiveVariant,
	resetTextureCachesForTests,
	setDefaultTextureSourceLoader
} from '$lib/render/resources/texture-store';

afterEach(() => {
	resetTextureCachesForTests();
	__resetDefaultSourceLoaderForTests();
	flushDeferredTextureReleases();
});

const SURFACE = { kind: 'standard', color: '#c4b4a0', roughness: 0.5, metalness: 0, toneMapped: true } as const;

function item(id: string, overrides: Partial<SceneRenderItem> = {}): SceneRenderItem {
	return {
		id,
		key: id,
		placementKey: JSON.stringify(overrides.transform ?? 'here'),
		geometry: { kind: 'unit', shape: 'box' },
		geometryScale: [1, 1, 1],
		material: SURFACE,
		textures: null,
		transform: { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
		castShadow: true,
		receiveShadow: true,
		...overrides
	};
}

function description(...items: SceneRenderItem[]): SceneRenderDescription {
	return { items, artworks: [], models: [] };
}

function bodyOf(representation: SceneEntityRepresentation, id: string): Mesh {
	const root = representation.objectOf(id);
	if (root === null) throw new Error(`no root for ${id}`);
	const mesh = root.children.find((child) => child instanceof Mesh);
	if (mesh === undefined) throw new Error(`no mesh for ${id}`);
	return mesh as Mesh;
}

function setup(onRoot?: (id: string, root: Object3D) => (() => void) | void) {
	const store = createMaterialStore();
	const geometry = createGeometryStore();
	const representation = createSceneEntityRepresentation({ store, geometry, onRoot });
	return { store, geometry, representation };
}

describe('E7/R4 — retained Scene entities', () => {
	it('builds one root and body per item and shares equal materials and buffers', () => {
		const { store, geometry, representation } = setup();
		const stats = representation.update(
			description(item('box-a'), item('box-b'), item('sphere-c', {
				geometry: { kind: 'unit', shape: 'sphere', widthSegments: 32, heightSegments: 24 },
				geometryScale: [0.6, 0.6, 0.6]
			}))
		);
		expect(stats).toMatchObject({ items: 3, built: 3, retained: 0, released: 0, textured: 0 });
		// One group per item, beside the artwork (E9) and model (E8) family roots.
		expect(representation.object3d.children.filter((child) => child.name !== 'SceneArtworks' && child.name !== 'SceneModels')).toHaveLength(3);

		const a = bodyOf(representation, 'box-a');
		const b = bodyOf(representation, 'box-b');
		const c = bodyOf(representation, 'sphere-c');
		expect(a.material).toBe(b.material);
		expect(a.geometry).toBe(b.geometry);
		expect(c.geometry).not.toBe(a.geometry);
		expect(store.stats()).toMatchObject({ live: 1, created: 1 });
		expect(geometry.stats()).toMatchObject({ live: 2, created: 2 });
		representation.dispose();
	});

	it('does nothing for an unchanged description', () => {
		const { store, geometry, representation } = setup();
		const stable = description(item('box-a'), item('box-b'));
		representation.update(stable);
		const before = ['box-a', 'box-b'].map((id) => ({
			root: representation.objectOf(id)!,
			body: bodyOf(representation, id)
		}));
		const acquired = { materials: store.stats().acquired, geometry: geometry.stats().acquired };

		const stats = representation.update(stable);
		expect(stats).toMatchObject({ built: 0, retained: 2, released: 0 });
		for (const [index, id] of ['box-a', 'box-b'].entries()) {
			expect(representation.objectOf(id)).toBe(before[index]!.root);
			expect(bodyOf(representation, id)).toBe(before[index]!.body);
		}
		// No lease, construction or patch happened on the unchanged pass.
		expect(store.stats().acquired).toBe(acquired.materials);
		expect(geometry.stats().acquired).toBe(acquired.geometry);
		representation.dispose();
	});

	it('updates a retained Glow emission on the drawn material without a lease or rebuild', () => {
		const { store, representation } = setup();
		const glow = (linear: readonly [number, number, number]): SceneRenderItem['material'] => ({
			kind: 'standard',
			color: '#c4b4a0',
			roughness: 0.5,
			metalness: 0,
			glowKey: 'project:glow-a',
			emissiveLinear: linear,
			toneMapped: true
		});
		const key = 'glow-item';
		representation.update(
			description(item('glow-a', { key, material: glow([0.1, 0.05, 0.02]) }))
		);
		const body = bodyOf(representation, 'glow-a');
		const material = body.material as MeshStandardMaterial;
		const geometry = body.geometry;
		const before = store.stats();
		const emitted = material.emissive.clone();

		const stats = representation.update(
			description(item('glow-a', { key, material: glow([0.4, 0.2, 0.1]) }))
		);
		expect(stats).toMatchObject({ built: 0, retained: 1, released: 0 });
		expect(bodyOf(representation, 'glow-a')).toBe(body);
		expect(body.material).toBe(material);
		expect(body.geometry).toBe(geometry);
		expect(store.stats()).toMatchObject({
			created: before.created,
			acquired: before.acquired,
			live: before.live
		});
		expect(material.emissive.r).toBeCloseTo(0.4, 12);
		expect(material.emissive.g).toBeCloseTo(0.2, 12);
		expect(material.emissive.b).toBeCloseTo(0.1, 12);
		expect(material.emissive.getHex()).not.toBe(emitted.getHex());
		representation.dispose();
	});

	it('keeps independently owned Glow surfaces independent across an emission edit', () => {
		const { store, representation } = setup();
		const glow = (owner: string, linear: readonly [number, number, number]): SceneRenderItem['material'] => ({
			kind: 'standard',
			color: '#c4b4a0',
			roughness: 0.5,
			metalness: 0,
			glowKey: owner,
			emissiveLinear: linear,
			toneMapped: true
		});
		representation.update(
			description(
				item('glow-a', { key: 'glow-a', material: glow('project:a', [0.4, 0.2, 0.1]) }),
				item('glow-b', { key: 'glow-b', material: glow('project:b', [0.1, 0.05, 0.02]) })
			)
		);
		const a = bodyOf(representation, 'glow-a').material as MeshStandardMaterial;
		const b = bodyOf(representation, 'glow-b').material as MeshStandardMaterial;
		expect(a).not.toBe(b);
		representation.update(
			description(
				item('glow-a', { key: 'glow-a', material: glow('project:a', [0, 0, 0]) }),
				item('glow-b', { key: 'glow-b', material: glow('project:b', [0.1, 0.05, 0.02]) })
			)
		);
		expect(a.emissive.r).toBe(0);
		expect(b.emissive.r).toBeCloseTo(0.1, 12);
		const before = store.stats();
		expect(before.created).toBe(2);
		representation.dispose();
	});

	it('moves what it has when only the place is another', () => {
		const { store, representation } = setup();
		representation.update(description(item('box-a'), item('box-b')));
		const [root, body] = [representation.objectOf('box-a')!, bodyOf(representation, 'box-a')];
		const { material } = body;
		const there = { position: [2, 0.5, 0], rotation: [0, 1, 0], scale: [1, 2, 1] } as const;
		const stats = representation.update(description(item('box-a', { transform: there }), item('box-b')));
		expect(stats).toMatchObject({ built: 0, moved: 1, retained: 2, released: 0 });
		expect(representation.objectOf('box-a')).toBe(root);
		expect(bodyOf(representation, 'box-a')).toBe(body);
		expect(body.material).toBe(material);
		expect(root.position.toArray()).toEqual(there.position);
		expect(root.rotation.toArray().slice(0, 3)).toEqual(there.rotation);
		expect(root.scale.toArray()).toEqual(there.scale);
		expect(store.stats()).toMatchObject({ created: 1 });
		representation.dispose();
	});

	it('rebuilds only a changed item and keeps every other root and lease', () => {
		const { store, representation } = setup();
		representation.update(description(item('box-a'), item('box-b')));
		const keptRoot = representation.objectOf('box-b');
		const keptBody = bodyOf(representation, 'box-b');
		const keptMaterial = keptBody.material;
		const oldRoot = representation.objectOf('box-a');

		const stats = representation.update(
			description(
				item('box-a', { key: 'box-a-moved', transform: { position: [2, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }),
				item('box-b')
			)
		);
		expect(stats).toMatchObject({ built: 1, retained: 1, released: 0 });
		expect(representation.objectOf('box-a')).not.toBe(oldRoot);
		expect(oldRoot!.parent).toBeNull();
		expect(representation.objectOf('box-b')).toBe(keptRoot);
		expect(bodyOf(representation, 'box-b')).toBe(keptBody);
		expect(keptBody.material).toBe(keptMaterial);
		expect(store.stats()).toMatchObject({ live: 1, created: 1 });
		representation.dispose();
	});

	it('releases a removed item and its pick registration in the same update', () => {
		const unregisterA = vi.fn();
		const unregisterB = vi.fn();
		const { representation } = setup((id) => (id === 'box-a' ? unregisterA : unregisterB));
		representation.update(description(item('box-a'), item('box-b')));
		expect(representation.objectOf('box-a')).not.toBeNull();

		const stats = representation.update(description(item('box-b')));
		expect(stats).toMatchObject({ built: 0, retained: 1, released: 1 });
		expect(representation.objectOf('box-a')).toBeNull();
		expect(unregisterA).toHaveBeenCalledTimes(1);
		expect(unregisterB).not.toHaveBeenCalled();
		expect(representation.objectOf('box-b')).not.toBeNull();
		representation.dispose();
		expect(unregisterB).toHaveBeenCalledTimes(1);
	});

	it('tears down every item, lease and buffer, once', () => {
		const { store, geometry, representation } = setup();
		representation.update(description(item('box-a'), item('box-b')));
		representation.dispose();
		expect(representation.object3d.children).toHaveLength(0);
		expect(store.stats()).toMatchObject({ live: 0, disposed: 1 });
		expect(geometry.stats()).toMatchObject({ live: 0, disposed: 1 });
		representation.dispose();
		expect(store.stats().disposed).toBe(1);
		expect(geometry.stats().disposed).toBe(1);
		expect(() => representation.update(description(item('box-a')))).toThrow(/disposed/);
	});

	it('switches one sphere between triangles and its exact surface, and tells shadows', () => {
		const events: string[] = [];
		const store = createMaterialStore();
		const drawn = vi.fn();
		const representation = createSceneEntityRepresentation({
			store,
			geometry: createGeometryStore(),
			onItemDrawn: drawn,
			casters: {
				publish: (event) => events.push(`${event.kind}:${event.entity}`),
				subscribe: () => () => {},
				playing: () => 0,
				dispose() {}
			}
		});
		const sphere = (id: string, x: number, metalness = 1) =>
			item(id, {
				key: `${id}|${metalness}`,
				geometry: { kind: 'unit', shape: 'sphere', widthSegments: 32, heightSegments: 24 },
				geometryScale: [0.6, 0.6, 0.6],
				transform: { position: [x, 5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
				material: { kind: 'standard', color: '#ffffff', roughness: 0.1, metalness }
			});
		representation.update(description(sphere('a', 0), sphere('b', 3), item('box')));
		const admission = createExactSurfaceAdmission(() => true);
		const [a, b] = [bodyOf(representation, 'a'), bodyOf(representation, 'b')];
		const triangles = a.material;
		expect(admission.sync([representation.object3d])).toEqual([a, b]);
		expect(exactSurfaceOf(a.material as Material)?.scale).toBeGreaterThan(1);
		// One exact look, one material; the triangle look is released.
		expect(a.material).toBe(b.material);
		expect(a.material).not.toBe(triangles);
		expect(events).toEqual(['changed:a', 'changed:b']);
		expect(drawn).toHaveBeenCalledTimes(2);
		expect(store.stats().live).toBe(2);
		// An edited item is a new body: it is decided afresh, and the old one is withdrawn.
		representation.update(description(sphere('a', 0, 0.5), item('box')));
		expect(admission.sync([representation.object3d])).toEqual([]);
		expect(exactSurfaceOf(bodyOf(representation, 'a').material as Material)).toBeNull();
		representation.dispose();
		expect(store.stats().live).toBe(0);
	});

	it('reports an untextured Finish ready so an old incident cannot outlive it', () => {
		const outcomes: FinishTargetOutcome[] = [];
		const store = createMaterialStore();
		const representation = createSceneEntityRepresentation({
			store,
			geometry: createGeometryStore(),
			onFinishOutcome: (outcome) => outcomes.push(outcome)
		});
		representation.update(
			description(item('box-a', { finishKey: 'project:finish-a', textures: null }))
		);
		expect(outcomes).toContainEqual(
			expect.objectContaining({
				targetKey: 'entity:box-a',
				finishKey: 'project:finish-a',
				state: 'ready',
				sampledPins: []
			})
		);
		representation.dispose();
		store.dispose();
	});

	it('keeps two Canvases’ materials and buffers separate', () => {
		const first = setup();
		const second = setup();
		first.representation.update(description(item('box-a')));
		second.representation.update(description(item('box-a')));
		expect(bodyOf(first.representation, 'box-a').material).not.toBe(
			bodyOf(second.representation, 'box-a').material
		);
		expect(bodyOf(first.representation, 'box-a').geometry).not.toBe(
			bodyOf(second.representation, 'box-a').geometry
		);
		first.representation.dispose();
		expect(bodyOf(second.representation, 'box-a').material).toBeInstanceOf(MeshStandardMaterial);
		expect(second.store.stats().live).toBe(1);
		second.representation.dispose();
	});

	it('registers a pick root that resolves the entity and stops once released', () => {
		const scenePick = createScenePickSource();
		const scene = { entities: [{ id: 'box-a' }, { id: 'box-b' }] } as unknown as RuntimeScene;
		const { representation } = setup((id, root) => scenePick.register(id, root));
		representation.update(description(item('box-a'), item('box-b', { transform: { position: [5, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } })));
		scenePick.setSource(scene);
		expect(scenePick.entityObject('box-a')).toBe(representation.objectOf('box-a'));

		const hit = scenePick.pick({ origin: [0, 5, 0], direction: [0, -1, 0] }, scene);
		expect(hit?.entityId).toBe('box-a');
		expect(scenePick.bounds('box-a', scene)).toEqual({
			min: [-0.5, 0, -0.5],
			max: [0.5, 1, 0.5]
		});

		representation.dispose();
		expect(scenePick.entityObject('box-a')).toBeNull();
		expect(scenePick.pick({ origin: [0, 5, 0], direction: [0, -1, 0] }, scene)).toBeNull();
	});
});

describe('E7/R2b — texture variants on a retained Scene item', () => {
	it('binds the loaded maps and shares one material between equal textured looks', async () => {
		setDefaultTextureSourceLoader(async () => new Texture());
		const { store, representation } = setup();
		const textured = item('box-a', {
			textures: {
				variantSeed: 'seed-1',
				slotUris: { map: '/textures/one.png' },
				repeat: [0.6, 0.6],
				rotation: 0,
				offset: [0, 0]
			}
		});
		const stats = representation.update(description(textured, { ...textured, id: 'box-b', key: 'box-b' }));
		expect(stats.textured).toBe(2);
		await representation.idle();

		const a = bodyOf(representation, 'box-a');
		const b = bodyOf(representation, 'box-b');
		expect(a.material).toBe(b.material);
		expect(a.material).toBeInstanceOf(MeshStandardMaterial);
		expect((a.material as MeshStandardMaterial).map).toBeInstanceOf(Texture);
		expect((a.material as MeshStandardMaterial).map).toBe((b.material as MeshStandardMaterial).map);
		expect(deferredTextureReleaseCount()).toBe(0);
		// The untextured leases were handed back: a textured look holds one instance.
		expect(store.stats()).toMatchObject({ live: 1, disposed: 1 });
		representation.dispose();
	});

	it('keeps the untextured surface when a map fails to load', async () => {
		setDefaultTextureSourceLoader(async () => {
			throw new Error('offline');
		});
		const { representation } = setup();
		representation.update(
			description(
				item('box-a', {
					textures: {
					variantSeed: 'seed-1',
					slotUris: { map: '/textures/missing.png' },
					repeat: [1, 1],
					rotation: 0,
					offset: [0, 0]
				}
				})
			)
		);
		await representation.idle();
		expect((bodyOf(representation, 'box-a').material as MeshStandardMaterial).map).toBeNull();
		representation.dispose();
	});

	it('keeps an arrived texture and its place in the solved world when only its reflections change', async () => {
		setDefaultTextureSourceLoader(async () => new Texture());
		const store = createMaterialStore();
		const reflections = createReflectionStore();
		let binding = reflections.createHandle('analytic').binding;
		const onItemDrawn = vi.fn();
		const onReflectionBound = vi.fn();
		const representation = createSceneEntityRepresentation({
			store,
			geometry: createGeometryStore(),
			reflectionAt: () => binding,
			onItemDrawn,
			onReflectionBound
		});
		const brass = () =>
			description(
				item('box-a', {
					material: { ...SURFACE, metalness: 1, roughness: 0.2 } as unknown as typeof SURFACE,
					textures: {
						variantSeed: 'seed-reflection',
						slotUris: { map: '/textures/arrival.png' },
						repeat: [1, 1],
						rotation: 0,
						offset: [0, 0]
					}
				})
			);
		representation.update(brass());
		await representation.idle();
		const body = () => bodyOf(representation, 'box-a').material as MeshStandardMaterial;
		const [first, map, name] = [body(), body().map, drawableIdOf(body())];
		expect(map).not.toBeNull();
		onItemDrawn.mockClear();
		// The scene is described again, and then the capture that the item mirrors changes.
		representation.update(brass());
		binding = reflections.createHandle('analytic').binding;
		expect(representation.refreshReflection()).toBe(1);
		expect(body()).not.toBe(first);
		expect(body().map).toBe(map);
		expect(drawableIdOf(body())).toBe(name);
		expect(onItemDrawn).not.toHaveBeenCalled();
		expect(onReflectionBound).toHaveBeenCalledWith('box-a');
		representation.dispose();
		store.dispose();
		reflections.dispose();
	});

	it('keeps the name that a handed-over world gave a surface when it is drawn with another reflection', () => {
		const store = createMaterialStore();
		const reflections = createReflectionStore();
		const brass = { ...SURFACE, metalness: 1, roughness: 0.2 } as const;
		const [one, other] = [reflections.createHandle('analytic').binding, reflections.createHandle('analytic').binding];
		const look = (reflection: typeof one) => store.acquire(brass, undefined, undefined, undefined, reflection);
		// Two looks of one surface are alive, and only the first of them is drawn when the world changes hands.
		const [drawn, spare] = [look(one), look(other)];
		const steel = store.acquire({ ...brass, roughness: 0.3 }, undefined, undefined, undefined, one);
		expect(spare.material).not.toBe(drawn.material);
		const own = drawableIdOf(drawn.material);
		nameDrawable(drawn.material, 'taken');
		expect(drawableIdOf(spare.material)).toBe('taken');
		// Another material keeps its own name, and so does what is made after.
		expect(drawableIdOf(steel.material)).toBe(steel.material.uuid);
		drawn.release();
		const again = look(reflections.createHandle('analytic').binding);
		expect(drawableIdOf(again.material)).toBe('taken');
		// The other way as well: the one that was made last is renamed.
		nameDrawable(again.material, own);
		expect(drawableIdOf(spare.material)).toBe(own);
		store.dispose();
		reflections.dispose();
	});

	it('notifies the Canvas when an arrived texture look is bound', async () => {
		setDefaultTextureSourceLoader(async () => new Texture());
		const onItemDrawn = vi.fn();
		const store = createMaterialStore();
		const representation = createSceneEntityRepresentation({
			store,
			geometry: createGeometryStore(),
			onItemDrawn
		});
		representation.update(
			description(
				item('box-a', {
					textures: {
						variantSeed: 'seed-arrival',
						slotUris: { map: '/textures/arrival.png' },
						repeat: [1, 1],
						rotation: 0,
						offset: [0, 0]
					}
				})
			)
		);
		await representation.idle();
		expect(onItemDrawn).toHaveBeenCalledWith('box-a');
		representation.dispose();
		store.dispose();
	});

	it('re-acquires a released variant inside one update instead of re-uploading it', async () => {
		setDefaultTextureSourceLoader(async () => new Texture());
		const source = { variantSeed: 'seed-deferred', slotUris: { map: '/textures/one.png' } };
		await loadEffectiveTextures(source);
		const maps = acquireEffectiveVariant(source, 1, 1);
		expect(maps.map).toBeInstanceOf(Texture);
		expect(deferredTextureReleaseCount()).toBe(0);
		releaseEffectiveVariant(source.variantSeed, 1, 1);
		expect(deferredTextureReleaseCount()).toBe(1);
		// The same maps come back and the deferred disposal is cancelled.
		expect(acquireEffectiveVariant(source, 1, 1)).toBe(maps);
		expect(deferredTextureReleaseCount()).toBe(0);
		flushDeferredTextureReleases();
		expect(deferredTextureReleaseCount()).toBe(0);
	});

	it('disposes a released variant at the idle point exactly once', async () => {
		setDefaultTextureSourceLoader(async () => new Texture());
		const source = { variantSeed: 'seed-flush', slotUris: { map: '/textures/one.png' } };
		await loadEffectiveTextures(source);
		const maps = acquireEffectiveVariant(source, 2, 3);
		const texture = maps.map!;
		const dispose = vi.spyOn(texture, 'dispose');
		releaseEffectiveVariant(source.variantSeed, 2, 3);
		expect(dispose).not.toHaveBeenCalled();
		flushDeferredTextureReleases();
		expect(dispose).toHaveBeenCalledTimes(1);
		flushDeferredTextureReleases();
		expect(dispose).toHaveBeenCalledTimes(1);
	});
});
