import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, Mesh, MeshStandardNodeMaterial } from 'three/webgpu';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	wallCubicChain,
	type LayoutDocumentFields,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry, deriveChainSpans, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	bakeSolidWoodMipChain,
	DEFAULT_SOLID_WOOD_RECIPE,
	recipeHash,
	resolveMaterialFrame,
	type SolidWoodRecipe,
} from '@portfolio/project-model/materials';
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';
import { RESOURCE_UNIT_FORMAT_VERSION, SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { constructionFrameHintsFromSurfaceAnswer, resolveSurfaceMaterialFrame } from '$lib/render/correspondence/material-frame';
import type { SurfaceAnswer } from '$lib/render/correspondence/trace-correspondence';
import { resolveSceneSurfaceLook } from '$lib/render/layout/scene-surface-look';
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
import { type StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { materialKey } from '$lib/render/resources/material-key';
import { admitsLocalReflection, runtimeLocalSurface } from '$lib/render/resources/reflection-material';
import { describeSceneRender, type SceneFormSupport } from '$lib/render/scene-render-description';
import type { SceneSurfaceRef } from '$lib/render/layout/surface-look';
import { createCaptureVariant, diffuseQualified } from '$lib/render/skylight/bounce-material';
import { admittedReflectance, participantReflectance } from '$lib/render/diffuse/binding';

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

	it('F1: integrates live S1 construction info across rotated/curved Walls, Forms, and unsupported bindings', async () => {
		const hash = await recipeHash(DEFAULT_SOLID_WOOD_RECIPE);
		const formSupport: SceneFormSupport = {
			evaluate: (form) => {
				const mesh = evaluateFormMesh(form);
				return mesh === null
					? null
					: {
							evaluationKey: JSON.stringify(form),
							mesh,
							plane: form.generator.kind === 'revolve' ? 'plan' : form.generator.plane,
						};
			},
		};

		// 1. Straight 45-degree rotated Wall compiled from layout-core
		const rotatedLayout = createEmptyWallFirstLayoutDocument();
		rotatedLayout.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
		rotatedLayout.junctions = [
			{ id: 'j-start', point: [0, 0] },
			{ id: 'j-end', point: [4, 4] },
		];
		rotatedLayout.walls = [
			{
				id: 'wall-rot',
				levelId: 'floor',
				startJunctionId: 'j-start',
				endJunctionId: 'j-end',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: { kind: 'line' },
			} as LayoutWall,
		];
		const rotatedGeom = compileWallFirstLayoutGeometry(rotatedLayout).geometry;

		const wallScene = (
			materialFrame: NonNullable<RuntimeScene['surfaceFinishes']>[number]['materialFrame'],
			surface: SceneSurfaceRef = { kind: 'wall-side', wallId: 'wall-rot', side: 'left' },
		): RuntimeScene =>
			({
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				materials: [{ id: 'fin-wood', name: 'Walnut', base: { material: hash } }],
				textures: [],
				entities: [],
				surfaceFinishes: [{ surface, finish: { materialInstanceId: 'fin-wood' }, materialFrame }],
				materialIndex: {
					formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
					definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
					definitionImages: new Map([[hash, []]]),
				},
			}) as unknown as RuntimeScene;

		const rotLook = resolveSceneSurfaceLook(
			wallScene({ mode: 'construction-axis', axis: 'chainage' }),
			{ kind: 'wall-side', wallId: 'wall-rot', side: 'left' },
			undefined,
			undefined,
			rotatedGeom,
		);
		expect(rotLook).not.toBeNull();
		expect(rotLook!.issues).toEqual([]);
		const rotWood = rotLook!.material.solidWood!;
		expect(rotWood.orientationStatus).toBe('defined');
		expect(rotWood.coordinateMode).toBe('euclidean');
		// Wall bevels are withheld (T5 owns geometric edges; no qualified Wall edge model).
		expect(rotWood.bevelShape).toBeUndefined();
		// InvBasis column 2 maps world vector -> stock z (fibre axis).
		// Wait: invBasis row/col dot: q.z = rel.x * m[2] + rel.y * m[5] + rel.z * m[8].
		// Wall runs along (1, 0, -1)/sqrt(2) or (1, 0, 1)/sqrt(2) (X/Z horizontal plane): fibre component along X & Z must be equal in magnitude (~0.707), not [1,0,0].
		expect(Math.abs(rotWood.invBasis[2])).toBeGreaterThan(0.69);
		expect(Math.abs(rotWood.invBasis[8])).toBeGreaterThan(0.69);
		expect(Math.abs(rotWood.invBasis[5])).toBeLessThan(1e-5);

		// 2. Curved arc Wall
		const curvedLayout: LayoutDocumentFields = createEmptyWallFirstLayoutDocument();
		curvedLayout.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
		curvedLayout.junctions = [
			{ id: 'j-a', point: [0, 0] },
			{ id: 'j-b', point: [6, 0] },
		];
		const midKnot: LayoutVec2 = [3, 1.8];
		curvedLayout.walls = [
			{
				id: 'wall-curved',
				levelId: 'floor',
				startJunctionId: 'j-a',
				endJunctionId: 'j-b',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: wallCubicChain([{ id: 'k-1', point: midKnot }], deriveChainSpans([[0, 0], midKnot, [6, 0]])),
			} as LayoutWall,
		];
		const curvedGeom = compileWallFirstLayoutGeometry(curvedLayout).geometry;
		const curvedTarget = { kind: 'wall-side' as const, wallId: 'wall-curved', side: 'left' as const };

		const curvedChainage = resolveSceneSurfaceLook(
			wallScene({ mode: 'construction-axis', axis: 'chainage' }, curvedTarget),
			curvedTarget,
			undefined,
			undefined,
			curvedGeom,
		)!;
		expect(curvedChainage.issues).toEqual([]);
		expect(curvedChainage.material.solidWood!.orientationStatus).toBe('defined');
		expect(curvedChainage.material.solidWood!.coordinateMode).toBe('wall-development');
		expect([1, -1]).toContain(curvedChainage.material.solidWood!.chainageSign);

		const curvedBadAxis = resolveSceneSurfaceLook(
			wallScene({ mode: 'construction-axis', axis: 'extrusion' }, curvedTarget),
			curvedTarget,
			undefined,
			undefined,
			curvedGeom,
		)!;
		// Undefined orientation refuses the procedural plan; the representative appearance stands.
		expect(curvedBadAxis.material.solidWood).toBeUndefined();
		expect(curvedBadAxis.issues.some((i) => i.code === 'undefined-construction-axis')).toBe(true);

		const curvedRigid = resolveSceneSurfaceLook(
			wallScene(
				{ mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'curved-stock' },
				curvedTarget,
			),
			curvedTarget,
			undefined,
			undefined,
			curvedGeom,
		)!;
		expect(curvedRigid.material.solidWood!.orientationStatus).toBe('defined');
		expect(curvedRigid.material.solidWood!.coordinateMode).toBe('euclidean');

		// 3. Room floor horizontal surface rejects wall chainage binding cleanly
		const roomFloor = resolveSceneSurfaceLook(
			wallScene({ mode: 'construction-axis', axis: 'chainage' }, { kind: 'room-floor', roomId: 'room-1' }),
			{ kind: 'room-floor', roomId: 'room-1' },
			undefined,
			undefined,
			rotatedGeom,
		)!;
		expect(roomFloor.material.solidWood).toBeUndefined();
		expect(roomFloor.issues.some((i) => i.code === 'undefined-construction-axis')).toBe(true);

		// 4. Native Forms (plan vs elevation, edited extent, revolved) + Primitive & Model unsupported bindings
		const squareOutline = [
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.8, v: 0, smooth: false },
			{ key: 3, u: 0.8, v: 0.4, smooth: false },
			{ key: 4, u: 0, v: 0.4, smooth: false },
		];
		const baseEntities: SceneEntity[] = [
			{
				kind: 'form',
				id: 'form-plan',
				name: 'Plan',
				position: [0, 0, 0],
				rotation: [0, 0, 0],
				materialId: 'wood-walnut',
				materialInstanceId: 'fin-wood',
				materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
				castShadow: true,
				receiveShadow: true,
				form: {
					generator: { kind: 'extrude', plane: 'plan', extent: 0.4, outline: squareOutline, holes: [] },
					scale: [1, 1, 1],
					nextKey: 5,
				},
			},
			{
				kind: 'form',
				id: 'form-elev',
				name: 'Elevation',
				position: [2, 0, 0],
				rotation: [0, 0, 0],
				materialId: 'wood-walnut',
				materialInstanceId: 'fin-wood',
				materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
				castShadow: true,
				receiveShadow: true,
				form: {
					generator: { kind: 'extrude', plane: 'elevation', extent: 0.4, outline: squareOutline, holes: [] },
					scale: [1, 1, 1],
					nextKey: 5,
				},
			},
			{
				kind: 'form',
				id: 'form-revolve',
				name: 'Revolve',
				position: [4, 0, 0],
				rotation: [0, 0, 0],
				materialId: 'wood-walnut',
				materialInstanceId: 'fin-wood',
				materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
				castShadow: true,
				receiveShadow: true,
				form: {
					generator: {
						kind: 'revolve',
						axis: 'y',
						seam: 0,
						outline: [
							{ key: 1, u: 0, v: 0, smooth: false },
							{ key: 2, u: 0.25, v: 0, smooth: false },
							{ key: 3, u: 0.25, v: 0.5, smooth: false },
							{ key: 4, u: 0, v: 0.5, smooth: false },
						],
					},
					scale: [1, 1, 1],
					nextKey: 5,
				},
			},
			{
				kind: 'primitive',
				id: 'prim-unsupported',
				name: 'Box',
				primitive: 'box',
				dimensions: { width: 0.5, height: 0.3, depth: 0.2 },
				position: [-2, 0, 0],
				rotation: [0, 0, 0],
				materialId: 'wood-walnut',
				materialInstanceId: 'fin-wood',
				materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
				castShadow: true,
				receiveShadow: true,
			},
			{
				kind: 'model',
				id: 'model-unsupported',
				name: 'Model',
				assetId: 'paris-salon-chair',
				fallback: 'chair',
				position: [-4, 0, 0],
				rotation: [0, 0, 0],
				materialId: 'wood-walnut',
				materialInstanceId: 'fin-wood',
				materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
			} as unknown as SceneEntity,
		];

		const makeFormScene = (entities: SceneEntity[]): RuntimeScene =>
			({
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				materials: [{ id: 'fin-wood', name: 'Walnut', base: { material: hash } }],
				textures: [],
				entities,
				materialIndex: {
					formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
					definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
					definitionImages: new Map([[hash, []]]),
				},
			}) as unknown as RuntimeScene;

		const desc = describeSceneRender(makeFormScene(baseEntities), formSupport);
		const planItem = desc.items.find((i) => i.id === 'form-plan')!;
		const elevItem = desc.items.find((i) => i.id === 'form-elev')!;
		const revItem = desc.items.find((i) => i.id === 'form-revolve')!;
		const primItem = desc.items.find((i) => i.id === 'prim-unsupported')!;
		const modelItem = desc.models.find((m) => m.id === 'model-unsupported')!;

		expect(planItem.material.solidWood!.orientationStatus).toBe('defined');
		expect(elevItem.material.solidWood!.orientationStatus).toBe('defined');
		expect(planItem.material.solidWood!.invBasis).not.toEqual(elevItem.material.solidWood!.invBasis);
		// An axis-aligned rectangular extrusion with no holes is a qualified cuboid.
		expect(planItem.material.solidWood!.bevelShape?.kind).toBe('box');

		// Revolved Forms (S2), primitives without construction hints and imported
		// models are refused rather than drawn with a fallback frame.
		expect(revItem.material.solidWood).toBeUndefined();
		expect(primItem.material.solidWood).toBeUndefined();
		expect(modelItem.look).not.toHaveProperty('solidWood');
		expect(JSON.stringify(modelItem)).not.toContain('solidWood');

		// Geometry revision on Form updates bevelShape & render item key
		const editedEntities = baseEntities.map((e) =>
			e.id === 'form-plan' && e.kind === 'form'
				? {
						...e,
						form: {
							...e.form,
							generator: { ...e.form.generator, extent: 1.1 },
						},
					}
				: e,
		) as SceneEntity[];
		const editedDesc = describeSceneRender(makeFormScene(editedEntities), formSupport);
		const editedPlanItem = editedDesc.items.find((i) => i.id === 'form-plan')!;
		expect(editedPlanItem.material.solidWood!.bevelShape).not.toEqual(planItem.material.solidWood!.bevelShape);
		expect(materialKey(editedPlanItem.material)).not.toBe(materialKey(planItem.material));
	});

	it('F2: applies literal/palette/roughness Finish overrides and rejects unsupported overrides', async () => {
		const hash = await recipeHash(DEFAULT_SOLID_WOOD_RECIPE);
		const store = createMaterialStore();
		const mkDoc = (
			overrides: Record<string, unknown> | undefined,
			paletteColor = '#3a6e8c',
		): LookSource =>
			({
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				palette: [{ id: 'accent', name: 'Accent', color: paletteColor }],
				materials: [
					{
						id: 'fin-wood',
						name: 'Walnut',
						base: { material: hash },
						...(overrides ? { overrides } : {}),
					},
				],
				textures: [],
				entities: [],
				materialIndex: {
					formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
					definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
					definitionImages: new Map([[hash, []]]),
				},
				environment: {},
			}) as unknown as LookSource;

		const metric = { kind: 'metric' as const, uvMeters: [1, 1] as const, surfaceMeters: [1, 1] as const };
		const baseLook = sceneFinishFor(mkDoc(undefined), { materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' }, metric);
		const literalLook = sceneFinishFor(
			mkDoc({ color: '#3a6e8c', roughness: 0.2 }),
			{ materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' },
			metric,
		);
		expect(literalLook.issues).toEqual([]);
		expect(literalLook.material.solidWood!.earlywoodColor).not.toEqual(baseLook.material.solidWood!.earlywoodColor);
		expect(literalLook.material.solidWood!.roughness[0]).toBeLessThan(baseLook.material.solidWood!.roughness[0]);
		expect(materialKey(literalLook.material)).not.toBe(materialKey(baseLook.material));

		const lBase = store.acquire(baseLook.material);
		const lLit = store.acquire(literalLook.material);
		expect(lBase.material).not.toBe(lLit.material);

		const palA = sceneFinishFor(
			mkDoc({ color: { slot: 'accent' } }, '#3a6e8c'),
			{ materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' },
			metric,
		);
		const palB = sceneFinishFor(
			mkDoc({ color: { slot: 'accent' } }, '#b0422e'),
			{ materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' },
			metric,
		);
		expect(palA.issues).toEqual([]);
		expect(palA.material.solidWood!.earlywoodColor).toEqual(
			sceneFinishFor(mkDoc({ color: '#3a6e8c' }), { materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' }, metric)
				.material.solidWood!.earlywoodColor,
		);
		expect(palA.material.solidWood!.earlywoodColor).not.toEqual(palB.material.solidWood!.earlywoodColor);

		const badMetal = sceneFinishFor(
			mkDoc({ metalness: 0.8 }),
			{ materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' },
			metric,
		);
		expect(badMetal.issues.some((i) => i.code === 'unsupported-override')).toBe(true);

		const badNormalScale = sceneFinishFor(
			mkDoc({ normalScale: 2.0 }),
			{ materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' },
			metric,
		);
		expect(badNormalScale.issues.some((i) => i.code === 'unsupported-override')).toBe(true);

		lBase.release();
		lLit.release();
		store.dispose();
	});

	it('F4 & F5: reconciles sharedStockId bake/raster seed parity and metric bevel without geometry change', async () => {
		const perMemberRecipe: SolidWoodRecipe = {
			...DEFAULT_SOLID_WOOD_RECIPE,
			distortion: { ...DEFAULT_SOLID_WOOD_RECIPE.distortion, bevelRadiusMeters: 0.014 },
			variation: { perMember: true, phaseJitter: 0.4, colorJitter: 0.1, roughnessJitter: 0.05 },
		};
		const frame = resolveMaterialFrame(perMemberRecipe.stockFrame, {
			mode: 'rigid-local',
			originMeters: [0, 0, 0],
			rotation: [0, 0, 0],
			sharedStockId: 'shared-beam',
		});
		const rasterA = buildSolidWoodMaterialPlan({
			recipe: perMemberRecipe,
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'shared-beam' },
			memberKey: 'beam-a',
		});
		const rasterB = buildSolidWoodMaterialPlan({
			recipe: perMemberRecipe,
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'shared-beam' },
			memberKey: 'beam-b',
		});
		const bakeA = bakeSolidWoodMipChain({
			recipe: perMemberRecipe,
			frame,
			memberKey: 'beam-a',
			baseSize: 16,
			origin: [0, 0, 0],
			uAxisMeters: [0.2, 0, 0],
			vAxisMeters: [0, 0.2, 0],
			normal: [0, 0, 1],
		});
		const bakeB = bakeSolidWoodMipChain({
			recipe: perMemberRecipe,
			frame,
			memberKey: 'beam-b',
			baseSize: 16,
			origin: [0, 0, 0],
			uAxisMeters: [0.2, 0, 0],
			vAxisMeters: [0, 0.2, 0],
			normal: [0, 0, 1],
		});
		expect(rasterA.phaseOffset).toBe(rasterB.phaseOffset);
		expect(bakeA.key).toBe(bakeB.key);

		const bakeShifted = bakeSolidWoodMipChain({
			recipe: perMemberRecipe,
			frame,
			memberKey: 'beam-a',
			baseSize: 16,
			origin: [0.05, 0, 0],
			uAxisMeters: [0.2, 0, 0],
			vAxisMeters: [0, 0.2, 0],
			normal: [0, 0, 1],
		});
		expect(bakeShifted.key).not.toBe(bakeA.key);

		// F5: Bevel changes material plan/key without mutating primitive geometry dimensions
		const noBevelRecipe: SolidWoodRecipe = {
			...DEFAULT_SOLID_WOOD_RECIPE,
			distortion: { ...DEFAULT_SOLID_WOOD_RECIPE.distortion, bevelRadiusMeters: 0 },
		};
		const withBevelRecipe: SolidWoodRecipe = {
			...DEFAULT_SOLID_WOOD_RECIPE,
			distortion: { ...DEFAULT_SOLID_WOOD_RECIPE.distortion, bevelRadiusMeters: 0.012 },
		};
		const hash0 = await recipeHash(noBevelRecipe);
		const hash1 = await recipeHash(withBevelRecipe);
		const mkPrimScene = (hash: string, recipe: SolidWoodRecipe): RuntimeScene =>
			({
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				materials: [{ id: 'fin-wood', name: 'Walnut', base: { material: hash } }],
				textures: [],
				entities: [
					{
						kind: 'primitive',
						id: 'box-bevel',
						name: 'Box',
						primitive: 'box',
						dimensions: { width: 0.6, height: 0.3, depth: 0.2 },
						position: [0, 0, 0],
						rotation: [0, 0, 0],
						materialId: 'wood-walnut',
						materialInstanceId: 'fin-wood',
						castShadow: true,
						receiveShadow: true,
					},
					{
						kind: 'primitive',
						id: 'cyl-bevel',
						name: 'Cyl',
						primitive: 'cylinder',
						dimensions: { radius: 0.15, height: 0.4 },
						position: [1, 0, 0],
						rotation: [0, 0, 0],
						materialId: 'wood-walnut',
						materialInstanceId: 'fin-wood',
						castShadow: true,
						receiveShadow: true,
					},
				],
				materialIndex: {
					formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
					definitions: new Map([[hash, recipe]]),
					definitionImages: new Map([[hash, []]]),
				},
			}) as unknown as RuntimeScene;

		const desc0 = describeSceneRender(mkPrimScene(hash0, noBevelRecipe));
		const desc1 = describeSceneRender(mkPrimScene(hash1, withBevelRecipe));
		const box0 = desc0.items.find((i) => i.id === 'box-bevel')!;
		const box1 = desc1.items.find((i) => i.id === 'box-bevel')!;
		const cyl1 = desc1.items.find((i) => i.id === 'cyl-bevel')!;
		expect(box1.geometry).toEqual(box0.geometry);
		expect(box1.material.solidWood!.bevelShape).toEqual({ kind: 'box', halfExtents: [0.3, 0.15, 0.1] });
		expect(cyl1.material.solidWood!.bevelShape).toEqual({ kind: 'cylinder', radiusMeters: 0.15, halfHeightMeters: 0.2 });
		expect(box1.material.solidWood!.bevelRadiusMeters).toBe(0.012);
		expect(materialKey(box1.material)).not.toBe(materialKey(box0.material));
	});

	it('LF6: fails closed in bounce capture while preserving standard PBR qualification', async () => {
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
			{ materialInstanceId: 'fin-wood', fallbackCatalogueId: 'wood-walnut' },
			{ kind: 'metric', uvMeters: [1, 1], surfaceMeters: [1, 1] },
		);
		const store = createMaterialStore();
		const lease = store.acquire(look.material);
		const woodMat = lease.material as MeshStandardNodeMaterial;
		const pbrMat = new MeshStandardNodeMaterial({ color: 0xc4b4a0, roughness: 0.85, metalness: 0.02 });

		expect(diffuseQualified(woodMat)).toBe(false);
		expect(createCaptureVariant(woodMat, (() => null) as never, false)).toBeNull();
		expect(createCaptureVariant(woodMat, (() => null) as never, true)).toBeNull();

		// D1 admits under the same contract: no uniform reflectance from procedural wood.
		const wood = admittedReflectance(woodMat);
		expect(wood.rho).toEqual([0, 0, 0]);
		expect(wood.labels).toContain('procedural-reflectance');
		const { table } = participantReflectance([
			{ mesh: new Mesh(), source: [woodMat, pbrMat], uncertain: false },
		] as never);
		expect(new Map(table).get(woodMat.uuid)?.labels).toContain('procedural-reflectance');
		expect(new Map(table).get(pbrMat.uuid)?.labels).not.toContain('procedural-reflectance');
		expect(new Map(table).get(pbrMat.uuid)!.rho[0]).toBeGreaterThan(0);

		expect(diffuseQualified(pbrMat)).toBe(true);
		const pbrCapture = createCaptureVariant(pbrMat, (() => null) as never, false);
		expect(pbrCapture).not.toBeNull();

		pbrCapture?.dispose();
		pbrMat.dispose();
		lease.release();
		store.dispose();
	});
});
