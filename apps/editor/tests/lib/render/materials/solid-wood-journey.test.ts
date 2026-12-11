/**
 * C1 · Focused production authoring journey for `solid-wood/v1`.
 *
 * Exercises real unit admission, F4 acceptance coordinator with Finish and Scene
 * planners, material-frame assignment, Finish overrides and unsupported-override
 * refusal, live preview + Cancel, Form geometry revision + exact Undo, cold JSON
 * reopen, Library recipe transfer, detached Preview, and preservation of existing
 * opaque PBR and calibrated Artwork items.
 */
import { describe, expect, it } from 'vitest';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import {
	composeFinishLibraryRecipe,
	readMaterialLibraryPayload,
} from '@portfolio/project-model/library';
import {
	DEFAULT_SOLID_WOOD_RECIPE,
	MATERIAL_SOLID_WOOD_CAPABILITY,
	recipeHash,
	SHIPPED_MATERIAL_IMAGES,
	type MaterialDigestProof,
} from '@portfolio/project-model/materials';
import type { SemanticReference } from '@portfolio/project-model/references';
import type { SceneArtworkEntity, SceneEntity } from '@portfolio/project-model/scene';
import {
	createFinishPlanners,
	createScenePlanners,
	SCENE_FINISH_PATCH,
	SCENE_MATERIAL_FRAME_SET,
	usersOfFinish,
	withFinishInstancePreview,
} from '@portfolio/project-model/scene-planning';
import {
	materialRuntimeIndexOf,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	validateProjectEnvelope,
	type ProjectEnvelope,
	type RuntimeScene,
	type ScenePaletteSlot,
} from '@portfolio/project-model/units';
import { createMaterialProofRegistry } from '$lib/authoring/material-proof';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { getMaterial, materialById } from '$lib/content/materials';
import { materialTreatmentFacts } from '$lib/content/material-presentation';
import { resolveSceneSurfaceLook } from '$lib/render/layout/scene-surface-look';
import { materialKey } from '$lib/render/resources/material-descriptor';
import { describeSceneRender, type SceneFormSupport } from '$lib/render/scene-render-description';
import type { MaterialId } from '$lib/types/materials';
import {
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject,
	unitRevision,
} from '../../authoring/__fixtures__/unit-envelope-fixtures';

const ACCENT: ScenePaletteSlot = { id: 'accent', name: 'Teak Tint', color: '#4f738a' };
const ARTWORK_ASSET = '00000000-0000-4000-8000-000000000001';
const labelForMaterial = (id: MaterialId): string => (materialById.has(id) ? getMaterial(id).label : id);
const treatmentFacts = materialTreatmentFacts(labelForMaterial);

const FORM_SUPPORT: SceneFormSupport = {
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

function runtimeSceneOf(envelope: ProjectEnvelope): RuntimeScene {
	const index = materialRuntimeIndexOf(envelope.units.resources.data);
	return {
		...envelope.units.scene.data,
		...(index === undefined ? {} : { materialIndex: index }),
	} as unknown as RuntimeScene;
}

describe('C1 · Solid-wood production authoring journey', () => {
	it('covers frame assignment, overrides, preview Cancel, geometry revision + Undo, cold reopen, Library transfer, and detached Preview', async () => {
		const woodRecipe = {
			...DEFAULT_SOLID_WOOD_RECIPE,
			distortion: { ...DEFAULT_SOLID_WOOD_RECIPE.distortion, bevelRadiusMeters: 0.01 },
		};
		const hash = await recipeHash(woodRecipe);

		const layout = createEmptyWallFirstLayoutDocument();
		layout.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
		layout.junctions = [
			{ id: 'j-start', point: [0, 0] },
			{ id: 'j-end', point: [4, 4] },
		];
		layout.walls = [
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

		const formPlank: SceneEntity = {
			kind: 'form',
			id: 'form-plank',
			name: 'Oak Plank',
			position: [1, 0, 1],
			rotation: [0, 0, 0],
			materialId: 'wood-walnut',
			materialInstanceId: 'fin-wood',
			castShadow: true,
			receiveShadow: true,
			form: {
				generator: {
					kind: 'extrude',
					plane: 'plan',
					extent: 0.08,
					outline: [
						{ key: 1, u: 0, v: 0, smooth: false },
						{ key: 2, u: 0.8, v: 0, smooth: false },
						{ key: 3, u: 0.8, v: 0.25, smooth: false },
						{ key: 4, u: 0, v: 0.25, smooth: false },
					],
					holes: [],
				},
				scale: [1, 1, 1],
				nextKey: 5,
			},
		};
		const primBlock: SceneEntity = {
			kind: 'primitive',
			id: 'prim-block',
			name: 'Wood Block',
			primitive: 'box',
			dimensions: { width: 0.3, height: 0.2, depth: 0.4 },
			position: [-1, 0.1, 1],
			rotation: [0, 0, 0],
			materialId: 'wood-walnut',
			materialInstanceId: 'fin-wood',
			castShadow: true,
			receiveShadow: true,
		};
		const primPlaster: SceneEntity = {
			kind: 'primitive',
			id: 'prim-plaster',
			name: 'Plaster Block',
			primitive: 'box',
			dimensions: { width: 0.5, height: 0.5, depth: 0.5 },
			position: [3, 0.25, 1],
			rotation: [0, 0, 0],
			materialId: 'plaster-warm',
			castShadow: true,
			receiveShadow: true,
		};
		const artwork: SceneArtworkEntity = {
			kind: 'artwork',
			id: 'art-1',
			name: 'Study Print',
			position: [2, 1.4, 2.2],
			rotation: [0, 0, 0],
			source: { kind: 'image', assetId: ARTWORK_ASSET, pixelWidth: 800, pixelHeight: 600 },
			widthMeters: 0.8,
			frame: { style: 'gallery', mat: true, color: 'walnut' },
		};

		const resources: ProjectEnvelope['units']['resources']['data'] = {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			resources: [
				{
					kind: 'material',
					id: hash,
					contentRevision: hash,
					pin: null,
					unresolved: null,
					material: { recipe: woodRecipe, images: [] },
				},
			],
		};

		const project = await createUnitProject({
			id: 'project-c1-journey',
			name: 'C1 Journey',
			layout,
			scene: {
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				textures: [],
				palette: [ACCENT],
				materials: [{ id: 'fin-wood', name: 'Walnut Craft', base: { material: hash } }],
				artworkLibrary: [
					{
						name: 'Study Print',
						assetId: ARTWORK_ASSET,
						pixelWidth: 800,
						pixelHeight: 600,
					},
				],
				entities: [formPlank, primBlock, primPlaster, artwork],
				surfaceFinishes: [
					{
						surface: { kind: 'wall-side', wallId: 'wall-rot', side: 'left' },
						finish: { materialInstanceId: 'fin-wood' },
					},
				],
			},
			resources,
		});
		const locked: ProjectEnvelope = {
			...project,
			dependencyLock: {
				...project.dependencyLock,
				entries: [
					...project.dependencyLock.entries,
					{
						domain: 'resource:material',
						subjectKind: 'resource',
						subjectId: hash,
						instancePath: [],
						contentRevision: hash,
						requiredCapabilities: [MATERIAL_SOLID_WOOD_CAPABILITY],
						pin: null,
					},
				],
			},
		};

		const baselineDesc = describeSceneRender(runtimeSceneOf(locked), FORM_SUPPORT);
		const baselinePlaster = baselineDesc.items.find((i) => i.id === 'prim-plaster')!;
		const baselineArtwork = baselineDesc.artworks.find((a) => a.id === 'art-1')!;

		const revision = unitRevision(locked.id);
		const admitted = await admitUnitProject(locked, revision);
		expect(admitted.kind).toBe('admitted');
		if (admitted.kind !== 'admitted') return;

		const materialProofs = createMaterialProofRegistry();
		const coordinator = await createUnitCoordinator({
			baseline: {
				revision,
				source: admitted.project,
				canonicalJson: admitted.canonicalJson,
				sourceContentId: admitted.sourceContentId,
			},
			planners: [
				...createFinishPlanners({
					labelForMaterial,
					treatmentFacts,
					materialProof: (): MaterialDigestProof => materialProofs.proof() as MaterialDigestProof,
					targetAnalysis: (requests) =>
						requests.map((request) => ({
							subject: request.subject,
							geometryRevision: request.expectedGeometryRevision,
							metricBasis: { uvMeters: [1, 1], surfaceMeters: [1, 1] },
							draws: [{ drawKey: String(request.subject), uvSets: [0], normalFrameSets: [0] }],
						})) as never,
				}),
				...createScenePlanners(),
			],
			mintRevisionId: (ordinal) => `revision-${ordinal + 1}`,
		});

		let opCounter = 0;
		const makeIntent = (
			kind: string,
			payload: unknown,
			targets: SemanticReference[] = [],
		): AuthoringIntent => ({
			version: 1,
			kind,
			operationId: `c1-op-${++opCounter}`,
			expectedRevision: coordinator.acceptedRevision(),
			targets,
			payload: payload as AuthoringIntent['payload'],
			capturedInputs: [],
			allocatedIds: [],
		});

		const entityTarget = (id: string): SemanticReference => ({
			version: 1,
			domain: 'scene',
			revision: { kind: 'exact', contentRevision: coordinator.current().source.units.scene.header.contentRevision },
			subject: { kind: 'entity', id },
			instancePath: [],
			location: { kind: 'project-root' },
			componentId: null,
			capabilityId: null,
		});
		const wallTarget = (wallId: string, side: 'left' | 'right'): SemanticReference => ({
			version: 1,
			domain: 'layout',
			revision: { kind: 'exact', contentRevision: coordinator.current().source.units.layout.header.contentRevision },
			subject: { kind: 'wall', id: wallId },
			instancePath: [],
			location: { kind: 'layout-location', levelId: 'floor', structureInstancePath: [] },
			componentId: `side:${side}`,
			capabilityId: null,
		});

		// 1. Assign material frames across Form, Box primitive, and 45-degree rotated Wall
		const formFrameRes = await coordinator.accept(
			makeIntent(
				SCENE_MATERIAL_FRAME_SET,
				{
					entityIds: ['form-plank'],
					materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
				},
				[entityTarget('form-plank')],
			),
		);
		if (formFrameRes.kind !== 'accepted') throw new Error(`formFrameRes: ${JSON.stringify(formFrameRes)}`);
		expect(formFrameRes.kind).toBe('accepted');

		const boxFrameRes = await coordinator.accept(
			makeIntent(
				SCENE_MATERIAL_FRAME_SET,
				{
					entityIds: ['prim-block'],
					materialFrame: {
						mode: 'rigid-local',
						originMeters: [0, 0, 0],
						rotation: [0, 0.35, 0],
						sharedStockId: 'shop-bench-stock',
					},
				},
				[entityTarget('prim-block')],
			),
		);
		expect(boxFrameRes.kind).toBe('accepted');

		const wallFrameRes = await coordinator.accept(
			makeIntent(
				SCENE_MATERIAL_FRAME_SET,
				{
					surfaces: [{ kind: 'wall-side', wallId: 'wall-rot', side: 'left' }],
					materialFrame: { mode: 'construction-axis', axis: 'chainage' },
				},
				[wallTarget('wall-rot', 'left')],
			),
		);
		expect(wallFrameRes.kind).toBe('accepted');

		// 2. Apply Finish overrides (palette colour + roughness) and verify unsupported override refusal
		const expectedUsers = ['entity:form-plank', 'entity:prim-block', 'surface:["wall-side","wall-rot","left"]'];
		const patchRes = await coordinator.accept(
			makeIntent(SCENE_FINISH_PATCH, {
				finish: { project: 'fin-wood' },
				mode: 'all',
				selectedUsers: expectedUsers,
				expectedUsers,
				edits: [
					{ field: 'color', op: 'set', value: { slot: 'accent' } },
					{ field: 'roughness', op: 'set', value: 0.24 },
				],
			}),
		);
		if (patchRes.kind !== 'accepted') throw new Error(`patchRes: ${JSON.stringify(patchRes)}`);
		expect(patchRes.kind).toBe('accepted');

		const refusedPatch = await coordinator.accept(
			makeIntent(SCENE_FINISH_PATCH, {
				finish: { project: 'fin-wood' },
				mode: 'all',
				selectedUsers: expectedUsers,
				expectedUsers,
				edits: [{ field: 'metalness', op: 'set', value: 0.85 }],
			}),
		);
		expect(refusedPatch.kind).toBe('rejected');

		// 3. Preview + Cancel leaves accepted units byte-identical
		const beforePreviewBytes = JSON.stringify(coordinator.current().source.units);
		const acceptedScene = runtimeSceneOf(coordinator.current().source);
		const previewScene = withFinishInstancePreview(acceptedScene, {
			users: ['entity:form-plank'],
			instance: {
				id: 'preview-finish',
				name: 'Preview',
				base: { material: hash },
				overrides: { color: '#9c2d1f', roughness: 0.14 },
			},
			materialFrame: {
				mode: 'rigid-local',
				originMeters: [0, 0, 0],
				rotation: [0, 1.2, 0],
			},
		}) as unknown as RuntimeScene;
		const previewForm = describeSceneRender(previewScene, FORM_SUPPORT).items.find((i) => i.id === 'form-plank')!;
		const acceptedForm = describeSceneRender(acceptedScene, FORM_SUPPORT).items.find((i) => i.id === 'form-plank')!;
		expect(materialKey(previewForm.material)).not.toBe(materialKey(acceptedForm.material));

		const canceledScene = withFinishInstancePreview(acceptedScene, null);
		expect(canceledScene).toBe(acceptedScene);
		expect(JSON.stringify(coordinator.current().source.units)).toBe(beforePreviewBytes);

		// 4. Geometry revision (`set-form-size`) + exact Undo
		const preEditUnitsJson = JSON.stringify({
			layout: coordinator.current().source.units.layout.data,
			scene: coordinator.current().source.units.scene.data,
			resources: coordinator.current().source.units.resources.data,
		});
		const preEditDesc = describeSceneRender(runtimeSceneOf(coordinator.current().source), FORM_SUPPORT);
		const preEditFormKey = materialKey(preEditDesc.items.find((i) => i.id === 'form-plank')!.material);

		const resizeRes = await coordinator.accept(
			makeIntent(
				'set-form-size',
				{
					entityId: 'form-plank',
					scale: [1.4, 2.0, 1.0],
				},
				[entityTarget('form-plank')],
			),
		);
		if (resizeRes.kind !== 'accepted') throw new Error(`resizeRes: ${JSON.stringify(resizeRes)}`);
		expect(resizeRes.kind).toBe('accepted');
		const resizedDesc = describeSceneRender(runtimeSceneOf(coordinator.current().source), FORM_SUPPORT);
		const resizedForm = resizedDesc.items.find((i) => i.id === 'form-plank')!;
		expect(materialKey(resizedForm.material)).not.toBe(preEditFormKey);

		const undoRes = await coordinator.undo();
		expect(undoRes.kind).toBe('restored');
		const postUndoUnitsJson = JSON.stringify({
			layout: coordinator.current().source.units.layout.data,
			scene: coordinator.current().source.units.scene.data,
			resources: coordinator.current().source.units.resources.data,
		});
		expect(postUndoUnitsJson).toBe(preEditUnitsJson);
		const postUndoFormKey = materialKey(
			describeSceneRender(runtimeSceneOf(coordinator.current().source), FORM_SUPPORT)
				.items.find((i) => i.id === 'form-plank')!.material,
		);
		expect(postUndoFormKey).toBe(preEditFormKey);

		// Re-apply geometry revision before cold reopen so edited state persists cleanly
		const redoResize = await coordinator.accept(
			makeIntent(
				'set-form-size',
				{
					entityId: 'form-plank',
					scale: [1.4, 2.0, 1.0],
				},
				[entityTarget('form-plank')],
			),
		);
		expect(redoResize.kind).toBe('accepted');

		// 5. Cold reopen via JSON round-trip + validateProjectEnvelope + admitSource
		const serialized = JSON.stringify(coordinator.current().source);
		expect(serialized).not.toContain('evaluatedMesh');
		expect(serialized).not.toContain('invBasis');
		const parsedJson = JSON.parse(serialized);
		const validated = validateProjectEnvelope(parsedJson);
		expect(validated.success).toBe(true);
		if (!validated.success) return;

		const coldAdmitted = await admitSource(validated.envelope, {
			acceptedRevision: unitRevision(validated.envelope.id),
			sessionEpoch: 'cold-reopen',
		});
		expect(coldAdmitted.kind).toBe('admitted');
		if (coldAdmitted.kind !== 'admitted') return;

		const liveGeom = compileWallFirstLayoutGeometry(coordinator.current().source.units.layout.data).geometry;
		const coldGeom = compileWallFirstLayoutGeometry(validated.envelope.units.layout.data).geometry;
		const liveWallLook = resolveSceneSurfaceLook(
			runtimeSceneOf(coordinator.current().source),
			{ kind: 'wall-side', wallId: 'wall-rot', side: 'left' },
			undefined,
			undefined,
			liveGeom,
		)!;
		const coldWallLook = resolveSceneSurfaceLook(
			runtimeSceneOf(validated.envelope),
			{ kind: 'wall-side', wallId: 'wall-rot', side: 'left' },
			undefined,
			undefined,
			coldGeom,
		)!;
		expect(coldWallLook.issues).toEqual([]);
		expect(coldWallLook.material.solidWood).toEqual(liveWallLook.material.solidWood);
		expect(materialKey(coldWallLook.material)).toBe(materialKey(liveWallLook.material));

		// 6. Library transfer to second independent project
		const exportedInstance = validated.envelope.units.scene.data.materials.find((m) => m.id === 'fin-wood')!;
		const libComposed = composeFinishLibraryRecipe({
			name: exportedInstance.name,
			base: { material: woodRecipe },
			overrides: exportedInstance.overrides,
			palette: validated.envelope.units.scene.data.palette,
			imageIndex: {
				images: SHIPPED_MATERIAL_IMAGES.map((img) => ({
					hash: img.hash,
					uri: img.uri,
					sizeBytes: img.sizeBytes,
					kind: 'shipped',
				})),
			},
		});
		expect(libComposed.ok).toBe(true);
		if (!libComposed.ok) return;
		expect(libComposed.capturedFollowers.length).toBeGreaterThan(0);

		const libPayloadParsed = readMaterialLibraryPayload(JSON.parse(JSON.stringify(libComposed.payload)));
		expect(libPayloadParsed.success).toBe(true);
		if (!libPayloadParsed.success) return;

		const importedRecipe = libPayloadParsed.payload.recipe;
		expect(importedRecipe.profile).toBe('solid-wood/v1');
		const importedHash = await recipeHash(importedRecipe);
		const secondProject = await createUnitProject({
			id: 'project-second-target',
			name: 'Target Project',
			scene: {
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				textures: [],
				palette: [{ id: 'accent', name: 'Accent', color: '#4f738a' }],
				materials: [
					{
						id: 'fin-imported',
						name: libPayloadParsed.payload.name,
						base: { material: importedHash },
					},
				],
				entities: [
					{
						kind: 'primitive',
						id: 'imported-box',
						name: 'Imported Box',
						primitive: 'box',
						dimensions: { width: 0.4, height: 0.2, depth: 0.4 },
						position: [0, 0, 0],
						rotation: [0, 0, 0],
						materialId: 'wood-walnut',
						materialInstanceId: 'fin-imported',
						castShadow: true,
						receiveShadow: true,
					},
				],
			},
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{
						kind: 'material',
						id: importedHash,
						contentRevision: importedHash,
						pin: null,
						unresolved: null,
						material: {
							recipe: importedRecipe,
							images: [],
						},
					},
				],
			},
		});
		const importedDesc = describeSceneRender(runtimeSceneOf(secondProject), FORM_SUPPORT);
		const importedItem = importedDesc.items.find((i) => i.id === 'imported-box')!;
		expect(importedItem.material.solidWood!.roughness[0]).toBeLessThan(0.35);
		expect(importedItem.material.solidWood!.earlywoodColor).not.toEqual(woodRecipe.earlywoodColor);

		// 7. Detached Preview & preservation of existing PBR and calibrated Artwork
		const detachedDesc = describeSceneRender(runtimeSceneOf(validated.envelope), FORM_SUPPORT);
		const detachedPlaster = detachedDesc.items.find((i) => i.id === 'prim-plaster')!;
		const detachedArtwork = detachedDesc.artworks.find((a) => a.id === 'art-1')!;
		expect(detachedPlaster).toEqual(baselinePlaster);
		expect(detachedArtwork).toEqual(baselineArtwork);
	});
});
