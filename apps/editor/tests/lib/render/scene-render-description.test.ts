/**
 * E7/R4 — the resolved Scene description.
 *
 * The description is where identity is decided: one look produces one canonical
 * descriptor, one shape produces one geometry key, and one Scene identity
 * produces one description object. Those are the properties the representation
 * relies on to do nothing when nothing changed, so they are tested directly.
 */
import { describe, expect, it } from 'vitest';
import type { SceneEntity, SceneTextureAsset, SceneMaterialInstance } from '@portfolio/project-model/scene';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import { materialKey } from '$lib/render/resources/material-key';
import { describeSceneRender, type SceneFormSupport } from '$lib/render/scene-render-description';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { startStageCounting } from '../../helpers/stage-counts';

const LOOK_SHARED = 'look-shared';
const LOOK_SECOND = 'look-second';
/** A marble catalogue base carries no texture slots: the one untextured look. */
const LOOK_PLAIN = 'look-plain';
const LOOK_TEXTURED = 'look-textured';
const TEXTURE_ID = 'texture-one';
const TEXTURE_HASH = `sha256-${'4'.repeat(64)}`;

function primitive(
	id: string,
	primitiveKind: 'box' | 'plane' | 'cylinder' | 'sphere',
	position: [number, number, number],
	look: string | null,
	overrides: Partial<{ scale: number; castShadow: boolean; receiveShadow: boolean }> = {}
): SceneEntity {
	const dimensions =
		primitiveKind === 'box'
			? { width: 0.6, height: 0.8, depth: 0.6 }
			: primitiveKind === 'sphere'
				? { radius: 0.3 }
				: primitiveKind === 'cylinder'
					? { radius: 0.25, height: 0.9 }
					: { width: 0.6, height: 0.6 };
	return {
		kind: 'primitive',
		primitive: primitiveKind,
		id,
		name: id,
		dimensions,
		materialId: 'plaster-warm',
		materialInstanceId: look,
		castShadow: overrides.castShadow ?? true,
		receiveShadow: overrides.receiveShadow ?? true,
		position,
		rotation: [0, 0, 0],
		...(overrides.scale === undefined ? {} : { scale: overrides.scale })
	} as SceneEntity;
}

const FORM_ENTITY: SceneEntity = {
	kind: 'form',
	id: 'form-1',
	name: 'form-1',
	position: [1, 0, 2],
	rotation: [0, 0.5, 0],
	materialId: 'plaster-warm',
	materialInstanceId: LOOK_SHARED,
	castShadow: true,
	receiveShadow: true,
	form: {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			extent: 0.2,
			outline: [
				{ key: 1, u: 0, v: 0, smooth: false },
				{ key: 2, u: 1, v: 0, smooth: false },
				{ key: 3, u: 1, v: 0.5, smooth: false },
				{ key: 4, u: 0, v: 0.5, smooth: false }
			],
			holes: []
			},
		scale: [1, 1, 1],
		nextKey: 5
	}
} as SceneEntity;

const TEXTURES: SceneTextureAsset[] = [{ id: TEXTURE_ID, name: 'One', uri: '/textures/one.png' }];
const MATERIALS: SceneMaterialInstance[] = [
	{ id: LOOK_SHARED, name: 'Shared', base: { catalogue: 'plaster-warm' }, overrides: { roughness: 0.85, metalness: 0 } },
	{ id: LOOK_SECOND, name: 'Second', base: { catalogue: 'plaster-warm' }, overrides: { roughness: 0.4, metalness: 0 } },
	{ id: LOOK_PLAIN, name: 'Plain', base: { catalogue: 'marble-light' }, overrides: { roughness: 0.5, metalness: 0 } },
	{ id: LOOK_TEXTURED, name: 'Textured', base: { catalogue: 'plaster-warm' }, overrides: { maps: { color: { image: { textureId: TEXTURE_ID } } }, roughness: 0.65, metalness: 0 } }
];

function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
	}
	return value;
}

function scene(entities: SceneEntity[]): RuntimeScene {
	return {
		entities,
		materials: MATERIALS,
		textures: TEXTURES,
		materialIndex: {
			definitions: new Map(),
			definitionImages: new Map(),
			images: [{ hash: TEXTURE_HASH, source: { textureId: TEXTURE_ID } }]
		}
	} as unknown as RuntimeScene;
}

const FORM_SUPPORT: SceneFormSupport = {
	evaluate: (form) => {
		const mesh = evaluateFormMesh(form);
		return mesh === null ? null : { evaluationKey: 'form-key-1', mesh, plane: form.generator.kind === "revolve" ? "plan" : form.generator.plane };
	}
};

describe('E7/R4 — resolved Scene description', () => {
	it('memoises by Scene identity: an unrelated accept converts nothing again', () => {
		const counting = startStageCounting();
		try {
			const entities = [
				primitive('box-a', 'box', [0, 0, 0], LOOK_SHARED),
				primitive('box-b', 'box', [2, 0, 0], LOOK_SHARED)
			];
			const value = scene(entities);
			const first = describeSceneRender(value);
			expect(first.items).toHaveLength(2);
			const resolutions = counting.count('material:resolve');
			expect(resolutions).toBe(2);

			const second = describeSceneRender(value);
			expect(second).toBe(first);
			expect(counting.count('material:resolve')).toBe(resolutions);

			// A new Scene identity is a new conversion, even with equal content.
			const rebuilt = describeSceneRender(scene(entities));
			expect(rebuilt).not.toBe(first);
			expect(rebuilt.items.map((item) => item.key)).toEqual(first.items.map((item) => item.key));
		} finally {
			counting.stop();
		}
	});

	it('gives equal looks one descriptor and distinct looks another', () => {
		const value = scene([
			primitive('box-a', 'box', [0, 0, 0], LOOK_SHARED),
			primitive('plane-b', 'plane', [2, 0, 0], LOOK_SHARED),
			primitive('sphere-c', 'sphere', [4, 0, 0], LOOK_SECOND)
		]);
		const { items } = describeSceneRender(value);
		expect(items).toHaveLength(3);
		expect(items[0]!.material).toEqual(items[1]!.material);
		expect(materialKey(items[0]!.material)).toBe(materialKey(items[1]!.material));
		expect(materialKey(items[0]!.material)).not.toBe(materialKey(items[2]!.material));
		// Identity, not deep equality: the representation keys its store by it.
		expect(items[0]!.material).not.toBe(items[1]!.material);
	});

	it('carries the authored transform, the unit geometry scale and the shadow flags', () => {
		const sceneValue = scene([
			primitive('box-a', 'box', [1, 2, 3], LOOK_SHARED, { scale: 2, receiveShadow: false }),
			primitive('cylinder-b', 'cylinder', [0, 0, 0], LOOK_SHARED),
			primitive('plane-c', 'plane', [0, 0, 0], LOOK_SHARED),
			primitive('sphere-d', 'sphere', [0, 0, 0], LOOK_SHARED)
		]);
		const { items } = describeSceneRender(sceneValue);
		expect(items[0]).toMatchObject({
			geometry: { kind: 'unit', shape: 'box' },
			geometryScale: [0.6, 0.8, 0.6],
			transform: { position: [1, 2, 3], rotation: [0, 0, 0], scale: [2, 2, 2] },
			castShadow: true,
			receiveShadow: false
		});
		expect(items[1]).toMatchObject({
			geometry: { kind: 'unit', shape: 'cylinder', radialSegments: 32 },
			geometryScale: [0.5, 0.9, 0.5]
		});
		expect(items[2]).toMatchObject({
			geometry: { kind: 'unit', shape: 'plane' },
			geometryScale: [0.6, 0.6, 1]
		});
		expect(items[3]).toMatchObject({
			geometry: { kind: 'unit', shape: 'sphere', widthSegments: 32, heightSegments: 24 },
			geometryScale: [0.6, 0.6, 0.6]
		});
	});

	it('tells another body from the same one elsewhere', () => {
		const base = [primitive('box-a', 'box', [0, 0, 0], LOOK_SHARED), primitive('box-b', 'box', [1, 0, 0], LOOK_SHARED)];
		const before = describeSceneRender(scene(base)).items;
		const moved = describeSceneRender(
			scene([{ ...base[0]!, position: [0.5, 0, 0] } as SceneEntity, base[1]!])
		).items;
		expect(moved[0]!.key).toBe(before[0]!.key);
		expect(moved[0]!.placementKey).not.toBe(before[0]!.placementKey);
		expect(moved[1]!.placementKey).toBe(before[1]!.placementKey);
		// The untouched entity's key is the same string: a representation keeps it.
		expect(moved[1]!.key).toBe(before[1]!.key);

		const lookChanged = describeSceneRender(
			scene([
				{ ...base[0]!, materialInstanceId: LOOK_SECOND } as SceneEntity,
				base[1]!
			])
		).items;
		expect(lookChanged[0]!.key).not.toBe(before[0]!.key);
		expect(lookChanged[1]!.key).toBe(before[1]!.key);

		const shadowsChanged = describeSceneRender(
			scene([{ ...base[0]!, castShadow: false } as SceneEntity, base[1]!])
		).items;
		expect(shadowsChanged[0]!.key).not.toBe(before[0]!.key);
	});

	it('resolves a textured look to a variant and the surface repeat, and an untextured one to none', () => {
		const { items } = describeSceneRender(
			scene([
				primitive('box-textured', 'box', [0, 0, 0], LOOK_TEXTURED),
				primitive('box-plain', 'box', [1, 0, 0], LOOK_PLAIN)
			])
		);
		expect(items[0]!.textures).not.toBeNull();
		expect(items[0]!.textures!.slotUris).toMatchObject({ map: '/textures/one.png' });
		expect(items[0]!.material.textures).toBeUndefined();
		// `plaster-warm` tiles every 2 m, so a 0.6 m box surface repeats 0.3 times.
		expect(items[0]!.textures!.repeat).toEqual([0.3, 0.3]);
		expect(items[1]!.textures).toBeNull();
	});

	it('D1 — a primitive’s texture repeat follows its object scale, not just its authored size', () => {
		const unscaled = describeSceneRender(
			scene([primitive('box-textured', 'box', [0, 0, 0], LOOK_TEXTURED)])
		).items[0]!;
		const scaled = describeSceneRender(
			scene([primitive('box-textured', 'box', [0, 0, 0], LOOK_TEXTURED, { scale: 2 })])
		).items[0]!;
		// 0.6 m box × 2 = 1.2 m surface; the 2 m plaster tile repeats 0.6 times.
		expect(scaled.textures!.repeat).toEqual([0.6, 0.6]);
		expect(scaled.transform.scale).toEqual([2, 2, 2]);
		expect(scaled.key).not.toBe(unscaled.key);
		// An absent scale is 1: this golden pins the S2/S4a appearance for every
		// unscaled primitive, so the only change D1 introduces is the scaled case.
		expect(unscaled.textures!.repeat).toEqual([0.3, 0.3]);
	});

	it('scales a plane’s repeat by object scale and leaves a mapped tile size authoritative', () => {
		// `mapping.tileMeters` divides the already-scaled surface: one tile is
		// 0.5 m, so a 1.2 m plane (0.6 × 2) repeats 2.4 times.
		const mapped: SceneMaterialInstance = { id: 'look-mapped', name: 'Mapped', base: { catalogue: 'plaster-warm' }, overrides: { maps: { color: { image: { textureId: TEXTURE_ID } } }, mapping: { kind: 'target', metric: { tileMeters: [0.5, 0.5], rotation: 0, offset: [0, 0] } } } };
		const value = {
			entities: [
				primitive('plane-scaled', 'plane', [0, 0, 0], 'look-mapped', { scale: 2 })
			],
			materials: [...MATERIALS, mapped],
			textures: TEXTURES
		} as unknown as RuntimeScene;
		const item = describeSceneRender(value).items[0]!;
		expect(item.textures!.repeat[0]).toBeCloseTo(2.4, 10);
		expect(item.textures!.repeat[1]).toBeCloseTo(2.4, 10);
	});

	it('omits Forms until the lazy kernel arrives, then carries the kernel mesh', () => {
		const value = scene([primitive('box-a', 'box', [0, 0, 0], LOOK_SHARED), FORM_ENTITY]);
		const before = describeSceneRender(value);
		expect(before.items.map((item) => item.id)).toEqual(['box-a']);

		const arrived = describeSceneRender(value, FORM_SUPPORT);
		expect(arrived).not.toBe(before);
		expect(arrived.items.map((item) => item.id)).toEqual(['box-a', 'form-1']);
		const form = arrived.items[1]!;
		expect(form.geometry.kind).toBe('form');
		expect(form.geometryScale).toEqual([1, 1, 1]);
		expect(form.transform).toMatchObject({ position: [1, 0, 2], rotation: [0, 0.5, 0], scale: [1, 1, 1] });
		if (form.geometry.kind === 'form') {
			expect(form.geometry.evaluationKey).toBe('form-key-1');
			expect(form.geometry.mesh.indices.length).toBeGreaterThan(0);
		}

		// The support is part of the memo identity: the same Scene and support memoise.
		expect(describeSceneRender(value, FORM_SUPPORT)).toBe(arrived);
		// A support that cannot evaluate keeps the Form omitted.
		expect(describeSceneRender(value, { evaluate: () => null }).items.map((item) => item.id)).toEqual(['box-a']);
	});

	it('P6 — a qualified fixture shade casts only while its exact emitter casts', () => {
		const ANCHOR = [0, -1.07433720549196, 0] as const;
		const body = (): SceneEntity => ({
			kind: 'model',
			id: 'fixture-body',
			name: 'Hanging Industrial Lamp',
			assetId: 'fixture-hanging-industrial',
			fallback: 'lamp',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
		}) as SceneEntity;
		const emitter = (castShadow: boolean): SceneEntity => ({
			kind: 'light',
			id: 'emitter',
			name: 'Emitter',
			light: 'point',
			position: [ANCHOR[0], ANCHOR[1], ANCHOR[2]],
			rotation: [0, 0, 0],
			color: '#ffd6a5',
			intensity: Math.PI,
			range: 6,
			castShadow,
		}) as SceneEntity;

		const on = describeSceneRender(scene([body(), emitter(true)])).models[0]!;
		expect(on.castShadow).toBe(true);
		expect(on.receiveShadow).toBe(false);

		// The shipped default is Shadow off: the catalogue body stays shadow-off and
		// its pixels are exactly what they were before P6.
		const off = describeSceneRender(scene([body(), emitter(false)])).models[0]!;
		expect(off.castShadow).toBe(false);
		expect(off.styleKey).not.toBe(on.styleKey);

		// A body without its exact emitter keeps the catalogue behaviour.
		const alone = describeSceneRender(scene([body()])).models[0]!;
		expect(alone.castShadow).toBe(false);
	});

	it('P7 — a linked fixture glows without an assigned Finish, and an emission edit changes no style key', () => {
		const ANCHOR = [0, -1.07433720549196, 0] as const;
		const body = (): SceneEntity => ({
			kind: 'model',
			id: 'fixture-body',
			name: 'Hanging Industrial Lamp',
			assetId: 'fixture-hanging-industrial',
			fallback: 'lamp',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			fixtureGlow: { emitterId: 'emitter' },
		}) as SceneEntity;
		const emitter = (intensity: number): SceneEntity => ({
			kind: 'light',
			id: 'emitter',
			name: 'Emitter',
			light: 'point',
			position: [ANCHOR[0], ANCHOR[1], ANCHOR[2]],
			rotation: [0, 0, 0],
			color: '#ffd6a5',
			intensity,
			range: 6,
			castShadow: false,
		}) as SceneEntity;

		const nominal = describeSceneRender(scene([body(), emitter(Math.PI)])).models[0]!;
		// No material instance: the shipped fixture keeps its GLB materials, and
		// the link still lights its exact emitting primitive.
		expect(nominal.look).toBeNull();
		expect(nominal.glow).toMatchObject({ identity: 'fixture:emitter', receiver: 'fixture' });
		expect(nominal.glow!.linear[0]).toBeGreaterThan(0);

		const dimmer = describeSceneRender(scene([body(), emitter(Math.PI / 4)])).models[0]!;
		// The owner is identity; the value is a uniform, so the drawn style does not
		// change and no material is reacquired on an emitter edit.
		expect(dimmer.styleKey).toBe(nominal.styleKey);
		expect(dimmer.glow!.linear[0]).toBeLessThan(nominal.glow!.linear[0]);
	});

	it('resolves one RuntimeScene identically for the Stage and visitor, with and without Treatment', () => {
		const entities = [
			primitive('box-a', 'box', [0, 0, 0], LOOK_TEXTURED),
			primitive('sphere-b', 'sphere', [2, 0, 0], LOOK_SECOND)
		];
		const source: RuntimeScene = {
			...scene(entities),
			palette: [{ id: 'accent', name: 'Accent', color: '#445566' }],
			environment: {}
		};

		// The Stage and the cold visitor bundle each hold their own RuntimeScene
		// value for the same stored unit; the description is a function of content,
		// so two independent, deep-frozen copies carry equal keys, descriptors and
		// texture specs, and resolving them mutates neither.
		const stage = describeSceneRender(deepFreeze(structuredClone(source)));
		const visitorSource = deepFreeze(structuredClone(source));
		const visitor = describeSceneRender(visitorSource);
		expect(visitor).not.toBe(stage);
		expect(visitor.items.map((item) => item.key)).toEqual(stage.items.map((item) => item.key));
		expect(visitor.items).toEqual(stage.items);
		expect(visitorSource).toEqual(source);

		const treatedSource = deepFreeze(structuredClone({ ...source, environment: { treatment: 'clay' as const } }));
		const treated = describeSceneRender(treatedSource);
		expect(describeSceneRender(deepFreeze(structuredClone(treatedSource))).items).toEqual(treated.items);
		expect(treated.items).toHaveLength(stage.items.length);
		for (const item of treated.items) {
			expect(item.material.color).toBe('#d6d3cd');
			expect(item.material.roughness).toBe(0.9);
			expect(item.textures).toBeNull();
		}
		expect(treated.items[0]!.key).not.toBe(stage.items[0]!.key);
	});
	it('remaps a model to the Finish look, keeping its normal strength and flip but ignoring mapping', () => {
		const normalId = 'texture-normal';
		const normalHash = `sha256-${'5'.repeat(64)}`;
		const finish: SceneMaterialInstance = { id: 'look-model', name: 'Model', base: { catalogue: 'plaster-warm' }, overrides: { maps: { normal: { image: { textureId: normalId }, convention: '-Y' } }, mapping: { kind: 'target', metric: { tileMeters: [0.5, 0.5], rotation: 0.5, offset: [0.25, 0] } }, normalScale: 0.5 } };
		const model = {
			kind: 'model',
			id: 'model-a',
			name: 'model-a',
			assetId: 'creator-model',
			fallback: 'generic',
			materialInstanceId: finish.id,
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			scale: 1
		} as unknown as SceneEntity;
		const value = {
			entities: [model],
			materials: [finish],
			textures: [...TEXTURES, { id: normalId, name: 'Normal', uri: '/textures/normal.png' }],
			materialIndex: {
				definitions: new Map(),
				definitionImages: new Map(),
				images: [
					{ hash: TEXTURE_HASH, source: { textureId: TEXTURE_ID } },
					{ hash: normalHash, source: { textureId: normalId } }
				]
			},
			objects: [],
			modelFootprints: new Map([['creator-model', { width: 1, depth: 1 }]])
		} as unknown as RuntimeScene;
		const look = describeSceneRender(value).models[0]?.look;
		expect(look).not.toBeNull();
		expect(look!.normalScale).toEqual([0.5, -0.5]);
		expect(look!.slotUris).toMatchObject({ normalMap: '/textures/normal.png' });
		// A remap keeps the model's own UVs: no mapping field reaches the look.
		expect(look).not.toHaveProperty('rotation');
		expect(look).not.toHaveProperty('offset');
		expect(look).not.toHaveProperty('defaultTileSizeMeters');
	});
});
