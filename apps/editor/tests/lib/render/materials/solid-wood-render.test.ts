import { describe, expect, it } from 'vitest';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { BufferAttribute, BufferGeometry } from 'three/webgpu';
import { DEFAULT_SOLID_WOOD_RECIPE, recipeHash } from '@portfolio/project-model/materials';
import { RESOURCE_UNIT_FORMAT_VERSION, SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { constructionFrameHintsFromSurfaceAnswer, resolveSurfaceMaterialFrame } from '$lib/render/correspondence/material-frame';
import type { SurfaceAnswer } from '$lib/render/correspondence/trace-correspondence';
import { buildSolidWoodMaterialPlan } from '$lib/render/materials/solid-wood-plan';
import { sceneFinishFor, type LookSource } from '$lib/render/materials/scene-finish';
import {
	QUERY_VALIDITY_TANGENT,
	QUERY_VALIDITY_UV0,
	QUERY_VALIDITY_UV1,
	buildQueryVertexLayoutFromGeometry,
	compareVertexLayouts,
	triangleBumpGradient,
} from '$lib/render/materials/query-vertex-layout';
import { createMaterialStore } from '$lib/render/resources/material-store';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { admitsLocalReflection, runtimeLocalSurface } from '$lib/render/resources/reflection-material';

function makeFormAnswer(defined: readonly string[], extrusionAxis: readonly [number, number, number] = [0, 1, 0]): SurfaceAnswer {
	return {
		kind: 'persistent',
		owner: 'form',
		entityId: 'form-1',
		revision: 'rev-1',
		surfaceKey: 'form:form-1:side:0',
		position: [0.2, 0.3, 0.4],
		normal: [0, 0, 1],
		chartParity: 1,
		uv: [0.5, 0.5],
		dPda: [1, 0, 0],
		dPdb: [0, 1, 0],
		hints: { defined: [...defined], extrusionAxis },
	} as unknown as SurfaceAnswer;
}

describe('C1 · S1 correspondence bridge, MaterialStore, Treatment, Capture and FP32 vertex layout', () => {
	it('maps S1 SurfaceAnswer to defined, ambiguous-roll, and undefined-orientation material frames', () => {
		const formFull = resolveSurfaceMaterialFrame(
			makeFormAnswer(['extrusion', 'profile-plane']),
			DEFAULT_SOLID_WOOD_RECIPE,
			{ mode: 'construction-axis', axis: 'extrusion' },
		);
		expect(formFull.frame.status).toBe('defined');
		expect(formFull.tangent?.valid).toBe(true);

		const cylPartial = resolveSurfaceMaterialFrame(
			makeFormAnswer(['extrusion']),
			DEFAULT_SOLID_WOOD_RECIPE,
			{ mode: 'construction-axis', axis: 'extrusion' },
		);
		expect(cylPartial.frame.status).toBe('ambiguous-roll');

		const wallPersistent: SurfaceAnswer = {
			kind: 'persistent',
			owner: 'layout',
			chartKind: 'wall-development',
			position: [0, 0, 0],
			normal: [0, 0, 1],
			chartParity: 1,
			dPda: [1, 0, 0],
			dPdb: [0, 1, 0],
			hints: { defined: [] },
		} as unknown as SurfaceAnswer;
		expect(
			resolveSurfaceMaterialFrame(
				wallPersistent,
				DEFAULT_SOLID_WOOD_RECIPE,
				{ mode: 'construction-axis', axis: 'chainage' },
			).frame.status,
		).toBe('defined');

		const wallReveal: SurfaceAnswer = {
			kind: 'revision-local',
			owner: 'layout',
			position: [0, 0, 0],
			normal: [0, 0, 1],
			chartParity: 1,
			hints: { defined: ['extrusion'] },
		} as unknown as SurfaceAnswer;
		expect(
			resolveSurfaceMaterialFrame(
				wallReveal,
				DEFAULT_SOLID_WOOD_RECIPE,
				{ mode: 'construction-axis', axis: 'chainage' },
			).frame.status,
		).toBe('undefined-orientation');

		const importMesh: SurfaceAnswer = {
			kind: 'persistent',
			owner: 'import',
			position: [0, 0, 0],
			normal: [0, 0, 1],
			chartParity: 1,
			hints: { defined: ['extrusion', 'profile-plane'] },
		} as unknown as SurfaceAnswer;
		expect(constructionFrameHintsFromSurfaceAnswer(importMesh).defined).toEqual([]);
		expect(
			resolveSurfaceMaterialFrame(
				importMesh,
				DEFAULT_SOLID_WOOD_RECIPE,
				{ mode: 'construction-axis', axis: 'extrusion' },
			).frame.status,
		).toBe('undefined-orientation');
		expect(
			resolveSurfaceMaterialFrame(
				importMesh,
				DEFAULT_SOLID_WOOD_RECIPE,
				{ mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0] },
			).frame.status,
		).toBe('defined');
	});

	it('isolates perMember variation while sharing sharedStockId phase', () => {
		const perMemberRecipe = {
			...DEFAULT_SOLID_WOOD_RECIPE,
			variation: {
				perMember: true,
				phaseJitter: 0.35,
				colorJitter: 0.08,
				roughnessJitter: 0.05,
			},
		};
		const a = buildSolidWoodMaterialPlan({ recipe: perMemberRecipe, memberKey: 'board-a' });
		const b = buildSolidWoodMaterialPlan({ recipe: perMemberRecipe, memberKey: 'board-b' });
		expect(a.phaseOffset).not.toBe(b.phaseOffset);

		const sharedA = buildSolidWoodMaterialPlan({
			recipe: perMemberRecipe,
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'bench-oak' },
			memberKey: 'board-a',
		});
		const sharedB = buildSolidWoodMaterialPlan({
			recipe: perMemberRecipe,
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'bench-oak' },
			memberKey: 'board-b',
		});
		expect(sharedA.phaseOffset).toBe(sharedB.phaseOffset);
		expect(sharedA.noiseOffset).toEqual(sharedB.noiseOffset);
	});

	it('shares and invalidates MaterialStore entries by solidWood plan key', () => {
		const store = createMaterialStore();
		const perMemberRecipe = {
			...DEFAULT_SOLID_WOOD_RECIPE,
			variation: {
				perMember: true,
				phaseJitter: 0.35,
				colorJitter: 0.08,
				roughnessJitter: 0.05,
			},
		};
		const planA = buildSolidWoodMaterialPlan({ recipe: perMemberRecipe, memberKey: 'm1' });
		const planB = buildSolidWoodMaterialPlan({ recipe: perMemberRecipe, memberKey: 'm2' });

		const descA: StandardMaterialDescriptor = {
			kind: 'standard',
			color: '#ffffff',
			roughness: 0.5,
			metalness: 0,
			solidWood: planA,
		};
		const descB: StandardMaterialDescriptor = { ...descA, solidWood: planB };

		const l1 = store.acquire(descA);
		const l2 = store.acquire({ ...descA });
		const l3 = store.acquire(descB);
		expect(l1.material).toBe(l2.material);
		expect(l1.material).not.toBe(l3.material);
		expect(store.stats().live).toBe(2);

		l1.release();
		l2.release();
		l3.release();
		expect(store.stats().live).toBe(0);
		store.dispose();
	});

	it('projects solid-wood through sceneFinishFor and preserves capture variants', async () => {
		const hash = await recipeHash(DEFAULT_SOLID_WOOD_RECIPE);
		const doc: LookSource = {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			materials: [{ id: 'fin-wood', name: 'Walnut', base: { material: hash } }],
			textures: [],
			entities: [],
			materialIndex: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
				definitionImages: new Map([[hash, []]]),
			},
			environment: {},
		} as unknown as LookSource;

		const look = sceneFinishFor(
			doc,
			{ materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-oak-veneer' },
			{ kind: 'metric', uvMeters: [1, 1], surfaceMeters: [1, 1] },
			undefined,
			'native',
			undefined,
			{ memberKey: 'plank-1' },
		);
		expect(look.issues).toEqual([]);
		expect(look.material.solidWood).toBeDefined();
		const store = createMaterialStore();
		const lease = store.acquire(look.material);
		const matNode = lease.material as MeshStandardNodeMaterial;
		expect(matNode.colorNode).toBeDefined();
		expect(matNode.roughnessNode).toBeDefined();
		expect(matNode.normalNode).toBeDefined();
		expect(admitsLocalReflection({ metalness: 0, roughness: 0.5, roughnessMapped: true })).toBe(true);
		const localSurface = runtimeLocalSurface(look.material, lease.material);
		expect(localSurface === null || localSurface.roughnessMapped === true).toBe(true);
		void MeshStandardNodeMaterial;
		lease.release();
		store.dispose();
	});

	it('retains FP32 query vertex layout with explicit UV channels and guarded bump gradients', () => {
		const geo = new BufferGeometry();
		geo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
		geo.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
		geo.setAttribute('tangent', new BufferAttribute(new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]), 4));
		geo.setAttribute('uv1', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));

		const layout1 = buildQueryVertexLayoutFromGeometry(geo, 1);
		expect(layout1.vertexCount).toBe(3);
		expect(layout1.uvChannel[0]).toBe(1);
		expect(layout1.validityFlags[0]! & QUERY_VALIDITY_UV1).toBeTruthy();
		expect(layout1.validityFlags[0]! & QUERY_VALIDITY_TANGENT).toBeTruthy();

		// Missing uv0 must not silently fall back to uv1.
		const layout0 = buildQueryVertexLayoutFromGeometry(geo, 0);
		expect(layout0.uvChannel[0]).toBe(-1);
		expect(layout0.validityFlags[0]! & QUERY_VALIDITY_UV0).toBe(0);
		geo.dispose();

		const comparison = compareVertexLayouts();
		expect(comparison.every((c) => c.fp32Retained)).toBe(true);
		const grazing = comparison.find((c) => c.swatch === 'grazing-minification')!;
		expect(grazing.maxUvErrorHalf).toBeGreaterThan(0);

		const validBump = triangleBumpGradient(
			[0, 0, 0],
			[1, 0, 0],
			[0, 1, 0],
			[0, 0],
			[1, 0],
			[0, 1],
			[0, 0, 1],
			0.2,
			0.1,
		);
		expect(validBump.valid).toBe(true);
		expect(validBump.perturbedNormal[2]).toBeLessThan(1);

		const degenerateBump = triangleBumpGradient(
			[0, 0, 0],
			[1, 0, 0],
			[0, 1, 0],
			[0, 0],
			[0, 0],
			[0, 0],
			[0, 0, 1],
			0.2,
			0.1,
		);
		expect(degenerateBump.valid).toBe(false);
		expect(degenerateBump.perturbedNormal).toEqual([0, 0, 1]);
	});
});
