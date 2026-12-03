/**
 * T2 P7 — linked Glow as a per-fixture uniform, through the real store.
 *
 * The emitter's colour and candela are a *value*, never an identity. These
 * witnesses pin the consequences:
 *
 * - an emission edit keeps the same material key and the same instance;
 * - two fixtures with different emitters never share one material;
 * - a linked receiver emits on its exact pinned primitive while every other
 *   primitive keeps its authored material;
 * - a receiver whose roles do not realize contributes no emission and reports
 *   one diagnostic.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { linkedGlowFor, linkedGlowEmission } from '$lib/render/materials/finish-glow';
import { creatureFreeRuntimeScene } from './linked-glow-production.fixture';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { materialKey } from '$lib/render/resources/material-descriptor';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { realizeModel } from '$lib/render/models/model-realization';
import { MODEL_PART_USER_DATA_KEY } from '$lib/render/models/model-parts';

function descriptor(overrides: Partial<StandardMaterialDescriptor> = {}): StandardMaterialDescriptor {
	return {
		kind: 'standard',
		color: '#c4b4a0',
		roughness: 0.6,
		metalness: 0.1,
		...overrides,
	};
}

function stamped(key: string, material: MeshStandardMaterial): Mesh {
	const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
	(mesh.userData as Record<string, unknown>)[MODEL_PART_USER_DATA_KEY] = key;
	return mesh;
}

/** The two pinned primitives of the hanging fixture, in template order. */
function fixtureTemplate(): Group {
	const group = new Group();
	group.add(stamped('0:0:0', new MeshStandardMaterial({ color: 0x333333 })));
	group.add(stamped('0:0:1', new MeshStandardMaterial({ color: 0x777777 })));
	return group;
}

const PARTS = {
	kind: 'qualified' as const,
	roles: new Map([
		['0:0:0', 'caster' as const],
		['0:0:1', 'noncaster' as const],
	]),
};

function receiver(root: Object3D, index: number): MeshStandardMaterial {
	return (root.children[index] as Mesh).material as MeshStandardMaterial;
}

describe('linked Glow — retention and independence', () => {
	it('keeps one key and one instance across an emission edit', () => {
		const first = descriptor({ glowKey: 'fixture:e', emissiveLinear: [0.1, 0.05, 0.02] });
		const second = descriptor({ glowKey: 'fixture:e', emissiveLinear: [0.4, 0.2, 0.1] });
		expect(materialKey(first)).toBe(materialKey(second));
		expect(materialKey(first)).toContain('glow=fixture%3Ae');

		const store = createMaterialStore();
		const a = store.acquire(first);
		const b = store.acquire(second);
		expect(b.material).toBe(a.material);
		expect(store.stats().created).toBe(1);
		const material = a.material as MeshStandardMaterial;
		expect(material.emissive.r).toBeCloseTo(0.4, 12);
		expect(material.emissive.g).toBeCloseTo(0.2, 12);
		b.release();
		a.release();
	});

	it('gives two fixtures independent uniforms and leaves the other bound', () => {
		const store = createMaterialStore();
		const a = store.acquire(
			descriptor({ glowKey: 'fixture:e-a', emissiveLinear: [0.5, 0.25, 0.125] }),
		);
		const b = store.acquire(
			descriptor({ glowKey: 'fixture:e-b', emissiveLinear: [0.05, 0.025, 0.0125] }),
		);
		expect(a.material).not.toBe(b.material);
		a.release();
		const live = b.material as MeshStandardMaterial;
		expect(live.emissive.r).toBeCloseTo(0.05, 12);
		b.release();
	});

	it('keeps an unlinked descriptor key byte for byte', () => {
		expect(materialKey(descriptor())).toBe(materialKey({ ...descriptor(), emissiveLinear: undefined }));
	});
});

describe('linked Glow — exact receiver primitive', () => {
	it('emits on the pinned primitive only and updates it in place', () => {
		const store = createMaterialStore();
		const model = realizeModel(fixtureTemplate(), {
			asset: 'fixture.glb',
			assetId: 'fixture-hanging-industrial',
			store,
			parts: PARTS,
			look: null,
			glow: { identity: 'fixture:e', receiver: 'fixture', linear: [0.2, 0.1, 0.05] },
			wireframe: false,
			castShadow: true,
			receiveShadow: false,
		});
		const caster = receiver(model.root, 0);
		const emitter = receiver(model.root, 1);
		expect(caster.emissive.r).toBe(0);
		expect(emitter.emissive.r).toBeCloseTo(0.2, 12);
		expect(emitter).not.toBe(caster);

		const created = store.stats().created;
		model.setGlow([0.3, 0.15, 0.075]);
		expect(store.stats().created).toBe(created);
		expect(emitter.emissive.r).toBeCloseTo(0.3, 12);
		expect(receiver(model.root, 1)).toBe(emitter);
		model.release();
	});

	it('gives two placed copies independent emission', () => {
		const store = createMaterialStore();
		const make = (emitter: string, linear: readonly [number, number, number]) =>
			realizeModel(fixtureTemplate(), {
				asset: 'fixture.glb',
				assetId: 'fixture-hanging-industrial',
				store,
				parts: PARTS,
				look: null,
				glow: { identity: emitter, receiver: 'fixture', linear },
				wireframe: false,
				castShadow: true,
				receiveShadow: false,
			});
		const a = make('fixture:e-a', [0.4, 0.2, 0.1]);
		const b = make('fixture:e-b', [0.1, 0.05, 0.025]);
		expect(receiver(a.root, 1)).not.toBe(receiver(b.root, 1));
		expect(receiver(a.root, 1).emissive.r).toBeCloseTo(0.4, 12);
		expect(receiver(b.root, 1).emissive.r).toBeCloseTo(0.1, 12);
		a.release();
		expect(receiver(b.root, 1).emissive.r).toBeCloseTo(0.1, 12);
		b.release();
	});

	it('contributes nothing and reports one diagnostic when the roles do not realize', () => {
		const refused: string[] = [];
		const store = createMaterialStore();
		const model = realizeModel(fixtureTemplate(), {
			asset: 'fixture.glb',
			assetId: 'fixture-hanging-industrial',
			store,
			parts: { kind: 'unqualified' },
			look: null,
			glow: { identity: 'fixture:e', receiver: 'fixture', linear: [0.2, 0.1, 0.05] },
			wireframe: false,
			castShadow: true,
			receiveShadow: false,
			onGlowRefused: (reason) => refused.push(reason),
		});
		expect(refused).toEqual(['glow-receiver-unqualified']);
		expect(receiver(model.root, 0).emissive.r).toBe(0);
		expect(receiver(model.root, 1).emissive.r).toBe(0);
		model.release();
	});

	it('lights every primitive for an authored Glow Finish', () => {
		const store = createMaterialStore();
		const model = realizeModel(fixtureTemplate(), {
			asset: 'plain.glb',
			store,
			look: null,
			glow: { identity: 'project:glow-1', receiver: 'model', linear: [0.2, 0.1, 0.05] },
			wireframe: false,
			castShadow: true,
			receiveShadow: false,
		});
		expect(receiver(model.root, 0).emissive.r).toBeCloseTo(0.2, 12);
		expect(receiver(model.root, 1).emissive.r).toBeCloseTo(0.2, 12);
		model.release();
	});
});

describe('linked Glow — evaluation', () => {
	it('resolves the shipped fixture link without any assigned Finish', () => {
		const scene = creatureFreeRuntimeScene();
		const entity = scene.entities.find((candidate) => candidate.id === 'body');
		if (entity === undefined || entity.kind !== 'model') throw new Error('fixture missing');
		const glow = linkedGlowFor(scene, entity);
		expect(glow).toEqual({
			identity: 'fixture:emitter',
			linear: linkedGlowEmission('#ffd6a5', Math.PI),
		});
	});

	it('refuses a receiver that is not an admitted pinned fixture', () => {
		const scene = creatureFreeRuntimeScene();
		const entity = scene.entities.find((candidate) => candidate.id === 'body');
		if (entity === undefined || entity.kind !== 'model') throw new Error('fixture missing');
		expect(linkedGlowFor(scene, { ...entity, assetId: 'paris-salon-chair' })).toBeNull();
	});

	it('clears the value under a Flat/Clay Treatment but keeps the owner', () => {
		const scene = creatureFreeRuntimeScene({ treatment: 'clay' });
		const entity = scene.entities.find((candidate) => candidate.id === 'body');
		if (entity === undefined || entity.kind !== 'model') throw new Error('fixture missing');
		expect(linkedGlowFor(scene, entity)).toEqual({
			identity: 'fixture:emitter',
			linear: [0, 0, 0],
		});
	});
});
