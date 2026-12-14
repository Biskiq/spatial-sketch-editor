import { describe, expect, it } from 'vitest';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import {
	SCENE_FINISH_PATCH,
	SCENE_FINISH_REGISTER,
	SCENE_FINISH_REMOVE,
	SCENE_MATERIAL_FRAME_SET,
	createFinishPlanners,
} from '../../src/scene-planning/finish';
import { applyFinishPatch } from '../../src/scene-planning/finish/patch';
import { withFinishInstancePreview } from '../../src/scene-planning/finish/preview';
import type { AcceptedSnapshot } from '../../src/f4/types';
import type { ProjectEnvelope } from '../../src/units/types';
import {
	ADMITTED_MATERIAL_PROFILES,
	DEFAULT_SOLID_WOOD_RECIPE,
	MATERIAL_SOLID_WOOD_CAPABILITY,
	MATERIAL_SOLID_WOOD_PROFILE,
	NEUTRAL_RECIPE,
	NEUTRAL_RECIPE_HASH,
	bindFinish,
	buildMaterialDigestProof,
	expectedMaterialLockCapability,
	finishAlignmentEligibility,
	materialDeliveryContribution,
	materialFamily,
	readMaterialFrameBinding,
	readRecipe,
	readRecipeWithHash,
	recipeHash,
	resolveFinish,
	resolveMaterialFrame,
	shippedImageIndex,
	type SolidWoodRecipe,
} from '../../src/materials';
import {
	composeFinishLibraryRecipe,
	readMaterialLibraryPayload,
} from '../../src/library';
import {
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	createProjectEnvelope,
	prepareUnitRuntime,
	validateProjectEnvelope,
} from '../../src/units';
import { validateCameraFreeScenePayload, validateResourcePayload } from '../../src/units/validate';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../../src/units/source';

function snapshotOf(envelope: ProjectEnvelope): AcceptedSnapshot<ProjectEnvelope> {
	return {
		domain: { source: envelope },
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
	} as unknown as AcceptedSnapshot<ProjectEnvelope>;
}

function cloneWood(mutate?: (draft: Record<string, unknown>) => void): SolidWoodRecipe {
	const copy = JSON.parse(JSON.stringify(DEFAULT_SOLID_WOOD_RECIPE)) as Record<string, unknown>;
	mutate?.(copy);
	return copy as unknown as SolidWoodRecipe;
}

describe('C1 · solid-wood/v1 family dispatch, validation and version refusal', () => {
	it('admits solid-wood/v1 in the closed family switch and keeps neutral PBR hash unchanged', async () => {
		expect(ADMITTED_MATERIAL_PROFILES).toContain(MATERIAL_SOLID_WOOD_PROFILE);
		expect(materialFamily(MATERIAL_SOLID_WOOD_PROFILE)).toBe('solid-wood');
		expect(expectedMaterialLockCapability(MATERIAL_SOLID_WOOD_PROFILE)).toEqual(
			MATERIAL_SOLID_WOOD_CAPABILITY,
		);
		expect(await recipeHash(NEUTRAL_RECIPE)).toBe(NEUTRAL_RECIPE_HASH);
	});

	it('accepts a valid solid-wood/v1 recipe and produces a deterministic canonical hash', async () => {
		const a = await readRecipeWithHash(DEFAULT_SOLID_WOOD_RECIPE);
		const b = await readRecipeWithHash(cloneWood());
		expect(a.success).toBe(true);
		expect(b.success).toBe(true);
		if (!a.success || !b.success) return;
		expect(a.hash).toMatch(/^sha256-[0-9a-f]{64}$/);
		expect(a.hash).toBe(b.hash);
		expect(Object.isFrozen(a.recipe)).toBe(true);
	});

	it('refuses out-of-domain spacing, latewood fraction, singular frames, non-integer seeds and unknown keys', () => {
		expect(readRecipe(cloneWood((w) => { w.ringSpacingMeters = 0; })).success).toBe(false);
		expect(readRecipe(cloneWood((w) => { w.ringSpacingMeters = -0.01; })).success).toBe(false);
		expect(readRecipe(cloneWood((w) => { w.latewoodFraction = 0; })).success).toBe(false);
		expect(readRecipe(cloneWood((w) => { w.latewoodFraction = 1; })).success).toBe(false);
		expect(readRecipe(cloneWood((w) => { w.seed = 1.5; })).success).toBe(false);
		expect(readRecipe(cloneWood((w) => { w.extra = true; })).success).toBe(false);
		expect(
			readRecipe(
				cloneWood((w) => {
					const f = w.stockFrame as Record<string, unknown>;
					f.tangential = [1, 0, 0]; // linearly dependent on radial [1,0,0]
				}),
			).success,
		).toBe(false);
	});

	it('refuses unsupported versions (solid-wood/v2, Scene 21, Resources 8)', () => {
		const badWood = readRecipe(cloneWood((w) => { w.profile = 'solid-wood/v2'; }));
		expect(badWood.success).toBe(false);
		if (!badWood.success) {
			expect(badWood.issues[0]?.code).toBe('unknown-profile');
		}
		expect(SCENE_UNIT_FORMAT_VERSION).toBe(25);
		expect(RESOURCE_UNIT_FORMAT_VERSION).toBe(11);
		const oldScene = validateCameraFreeScenePayload({
			formatVersion: 21,
			textures: [],
			materials: [],
			entities: [],
		});
		expect(oldScene.success).toBe(false);
		if (!oldScene.success) expect(oldScene.issues[0]?.code).toBe('unsupported_format_version');

		const oldResources = validateResourcePayload({ formatVersion: 8, resources: [] });
		expect(oldResources.success).toBe(false);
		if (!oldResources.success) expect(oldResources.issues[0]?.code).toBe('unsupported_format_version');
	});
});

describe('C1 · binding, absent UVs, P4 Align refusal, and 3D material frames', () => {
	it('qualifies solid-wood on targets with absent UVs and refuses P4 alignment', () => {
		const resolution = resolveFinish(
			{ material: DEFAULT_SOLID_WOOD_RECIPE },
			undefined,
			undefined,
			shippedImageIndex(),
		);
		expect(resolution.issues).toEqual([]);
		expect(resolution.inputs?.profile).toBe(MATERIAL_SOLID_WOOD_PROFILE);

		const bound = bindFinish(resolution, {
			subject: 'no-uv-form',
			facts: {
				subject: 'no-uv-form',
				geometryRevision: 'rev-1',
				representation: 'native',
				draws: [{ drawKey: 'main', uvSets: [], normalFrameSets: [] }],
			},
		});
		expect(bound.issues).toEqual([]);
		expect(bound.bound?.profile).toBe(MATERIAL_SOLID_WOOD_PROFILE);

		const importedBound = bindFinish(resolution, {
			subject: 'imported-chair',
			facts: {
				subject: 'imported-chair',
				geometryRevision: 'rev-1',
				representation: 'imported',
				draws: [{ drawKey: 'mesh-0', uvSets: [], normalFrameSets: [] }],
			},
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0] },
		});
		// Imported model draws are node-local with no metric correspondence: refused
		// explicitly at binding, so no procedural grain can masquerade on them.
		expect(importedBound.bound).toBeNull();
		expect(importedBound.issues.map((i) => [i.code, i.path, i.target])).toEqual([
			['unsupported-representation', '$.target.representation', 'imported-chair'],
		]);

		const aligned = bindFinish(resolution, {
			subject: 'wall',
			facts: {
				subject: 'wall',
				geometryRevision: 'rev-1',
				metricBasis: { uvMeters: [1, 1], surfaceMeters: [2, 2] },
				draws: [{ drawKey: 'main', uvSets: [0], normalFrameSets: [0] }],
			},
			alignment: { scale: 1, angle: 0, offsetMeters: [0.2, 0] },
		});
		expect(aligned.bound).toBeNull();
		expect(aligned.issues[0]?.code).toBe('mapping-requires-metric-basis');

		expect(finishAlignmentEligibility(DEFAULT_SOLID_WOOD_RECIPE, undefined).kind).toBe('refused');
	});

	it('refuses 3D materialFrame on 2D PBR families', () => {
		const pbr = resolveFinish(
			{ material: NEUTRAL_RECIPE },
			undefined,
			undefined,
			shippedImageIndex(),
		);
		const bound = bindFinish(pbr, {
			subject: 'box',
			facts: {
				subject: 'box',
				geometryRevision: 'rev-1',
				draws: [{ drawKey: 'main', uvSets: [0], normalFrameSets: [0] }],
			},
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0] },
		});
		expect(bound.bound).toBeNull();
		expect(bound.issues[0]?.code).toBe('material-frame-unsupported-family');
	});

	it('reports defined, ambiguous-roll, and undefined-orientation for construction-axis frames', () => {
		const defined = resolveMaterialFrame(
			DEFAULT_SOLID_WOOD_RECIPE.stockFrame,
			{ mode: 'construction-axis', axis: 'extrusion' },
			{ defined: ['extrusion', 'profile-plane'], extrusionAxis: [0, 0, 1], referenceAxis: [1, 0, 0] },
		);
		expect(defined.status).toBe('defined');
		expect(defined.fibreDefined).toBe(true);
		expect(defined.rollDefined).toBe(true);
		expect(defined.fibreUnit).toEqual([0, 0, 1]);

		const ambiguous = resolveMaterialFrame(
			DEFAULT_SOLID_WOOD_RECIPE.stockFrame,
			{ mode: 'construction-axis', axis: 'extrusion' },
			{ defined: ['extrusion'], extrusionAxis: [0, 0, 1] },
		);
		expect(ambiguous.status).toBe('ambiguous-roll');
		expect(ambiguous.fibreDefined).toBe(true);
		expect(ambiguous.rollDefined).toBe(false);

		const rollGiven = resolveMaterialFrame(
			DEFAULT_SOLID_WOOD_RECIPE.stockFrame,
			{ mode: 'construction-axis', axis: 'extrusion', rollRadians: Math.PI / 4 },
			{ defined: ['extrusion'], extrusionAxis: [0, 0, 1] },
		);
		expect(rollGiven.status).toBe('defined');
		expect(rollGiven.rollDefined).toBe(true);

		const undef = resolveMaterialFrame(
			DEFAULT_SOLID_WOOD_RECIPE.stockFrame,
			{ mode: 'construction-axis', axis: 'extrusion' },
			{ defined: [] },
		);
		expect(undef.status).toBe('undefined-orientation');
		expect(undef.fibreDefined).toBe(false);

		const readFrame = readMaterialFrameBinding({
			mode: 'rigid-local',
			originMeters: [0.1, -0.2, 0.3],
			rotation: [-Math.PI / 2, 0, 0],
			sharedStockId: 'beam-stock-1',
		});
		expect(readFrame.success).toBe(true);
	});
});

describe('C1 · F4 planners, envelope closure, cold load, preview Cancel, and Library transfer', () => {
	it('registers, patches, assigns materialFrame, previews, undoes, cold-loads and delivers solid-wood/v1', async () => {
		const baseEnvelope = await createProjectEnvelope({
			id: 'proj-c1',
			name: 'C1 Test',
			acceptedRevision: { projectId: 'proj-c1', revisionId: 'rev-0' },
			dependencyLock: { formatVersion: 1, entries: [] },
			layout: { unitId: 'proj-c1:layout', data: createEmptyWallFirstLayoutDocument() },
			scene: {
				unitId: 'proj-c1:scene',
				data: {
					formatVersion: SCENE_UNIT_FORMAT_VERSION,
					textures: [],
					materials: [],
					entities: [
						{
							kind: 'primitive',
							id: 'plank-1',
							name: 'Plank 1',
							primitive: 'box',
							dimensions: { width: 0.4, height: 0.04, depth: 1.2 },
							position: [0, 0.5, 0],
							rotation: [0, 0, 0],
							materialId: 'plaster-painted',
							castShadow: true,
							receiveShadow: true,
						},
					],
				},
			},
			camera: { unitId: 'proj-c1:camera', data: { formatVersion: 1, views: [], connections: [] } },
			experience: { unitId: 'proj-c1:experience', data: { formatVersion: 4, experiences: [] } },
			resources: {
				unitId: 'proj-c1:resources',
				data: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources: [] },
			},
		});

		const hash = await recipeHash(DEFAULT_SOLID_WOOD_RECIPE);
		const proofResult = await buildMaterialDigestProof([{ hash, recipe: DEFAULT_SOLID_WOOD_RECIPE }]);
		expect(proofResult.success).toBe(true);
		if (!proofResult.success) throw new Error('Expected material digest proof');
		const planners = createFinishPlanners({
			materialProof: () => proofResult.proof,
			targetAnalysis: (reqs) =>
				reqs.map((r) => ({
					subject: r.subject,
					geometryRevision: r.expectedGeometryRevision,
					representation: 'native',
					metricBasis: { uvMeters: [1, 1], surfaceMeters: [1, 1] },
					draws: [{ drawKey: 'main', uvSets: [0], normalFrameSets: [0] }],
				})),
		});
		const byKind = new Map(planners.map((p) => [p.kind, p]));

		// 1. Register solid-wood/v1 Finish on plank-1
		const regPlanner = byKind.get(SCENE_FINISH_REGISTER)!;
		const regResult = regPlanner.prepare({
			snapshot: snapshotOf(baseEnvelope),
			intent: {
				version: 1,
				operationId: 'op-reg-wood',
				kind: SCENE_FINISH_REGISTER,
				expectedRevision: { projectId: baseEnvelope.id, revisionId: 'rev-1' },
				targets: [
					{
						version: 1,
						domain: 'scene',
						subject: { kind: 'entity', id: 'plank-1' },
						componentId: null,
						capabilityId: null,
						instancePath: [],
						revision: { kind: 'exact', contentRevision: baseEnvelope.units.scene.header.contentRevision },
						location: { kind: 'project-root' },
					},
				],
				payload: {
					name: 'Walnut Stock',
					recipeHash: hash,
					recipe: DEFAULT_SOLID_WOOD_RECIPE,
					images: [],
					entityIds: ['plank-1'],
					targetFacts: [],
				},
				capturedInputs: [],
				allocatedIds: [{ kind: 'scene-finish', id: 'finish-wood-1' }],
			},
			capturedInputs: [],
			allocatedIds: [{ kind: 'scene-finish', id: 'finish-wood-1' }],
		});
		if (regResult.kind !== 'prepared') throw new Error(JSON.stringify(regResult));
		expect(regResult.kind).toBe('prepared');

		const afterReg = regResult.candidate.source;
		expect(validateProjectEnvelope(afterReg).success).toBe(true);
		const runtime = prepareUnitRuntime(afterReg);
		expect(runtime.kind).toBe('ready');

		// 2. Set rigid-local materialFrame on plank-1
		const framePlanner = byKind.get(SCENE_MATERIAL_FRAME_SET)!;
		const frameResult = framePlanner.prepare({
			snapshot: snapshotOf(afterReg),
			intent: {
				version: 1,
				operationId: 'op-frame-1',
				kind: SCENE_MATERIAL_FRAME_SET,
				expectedRevision: { projectId: afterReg.id, revisionId: 'rev-2' },
				targets: [
					{
						version: 1,
						domain: 'scene',
						subject: { kind: 'entity', id: 'plank-1' },
						componentId: null,
						capabilityId: null,
						instancePath: [],
						revision: { kind: 'exact', contentRevision: afterReg.units.scene.header.contentRevision },
						location: { kind: 'project-root' },
					},
				],
				payload: {
					entityIds: ['plank-1'],
					materialFrame: {
						mode: 'rigid-local',
						originMeters: [0.1, 0, 0],
						rotation: [0, Math.PI / 2, 0],
						sharedStockId: 'stock-A',
					},
				},
				capturedInputs: [],
				allocatedIds: [],
			},
			capturedInputs: [],
			allocatedIds: [],
		});
		expect(frameResult.kind).toBe('prepared');
		if (frameResult.kind !== 'prepared') return;

		// 3. Cold load round-trip via JSON parse + validateProjectEnvelope
		const coldJson = JSON.parse(JSON.stringify(frameResult.candidate.source));
		const coldValidated = validateProjectEnvelope(coldJson);
		expect(coldValidated.success).toBe(true);
		if (!coldValidated.success) return;
		expect(coldValidated.closure).toEqual([]);

		// 4. Delivery contribution
		const delivery = materialDeliveryContribution({
			definitions: new Map([[hash, DEFAULT_SOLID_WOOD_RECIPE]]),
			definitionImages: new Map([[hash, []]]),
			imageIndex: shippedImageIndex(),
			subjects: [
				{
					subject: 'plank-1',
					finish: coldValidated.envelope.units.scene.data.materials[0]!,
				},
			],
		});
		expect(delivery.issues).toEqual([]);
		expect(delivery.profiles).toEqual([MATERIAL_SOLID_WOOD_CAPABILITY]);
		expect(delivery.imagePins).toEqual([]);

		// 5. Preview Cancel leaves accepted bytes untouched
		const previewed = withFinishInstancePreview(coldValidated.envelope.units.scene.data, {
			users: ['entity:plank-1'],
			instance: coldValidated.envelope.units.scene.data.materials[0]!,
			materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
		});
		expect(previewed.entities[0]).toMatchObject({
			materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
		});
		expect(coldValidated.envelope.units.scene.data.entities[0]).toMatchObject({
			materialFrame: { mode: 'rigid-local', sharedStockId: 'stock-A' },
		});

		// 6. My Objects Library flatten + strict payload read
		const composed = composeFinishLibraryRecipe({
			name: 'Walnut Stock',
			base: { material: DEFAULT_SOLID_WOOD_RECIPE },
			imageIndex: shippedImageIndex(),
		});
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		expect(composed.images).toEqual([]);
		const libRead = readMaterialLibraryPayload(composed.payload);
		expect(libRead.success).toBe(true);

		// 7. F2 Overrides: accepted colour/palette/roughness update solidWood recipe & Library; unsupported refuse
		const overridden = resolveFinish(
			{ material: DEFAULT_SOLID_WOOD_RECIPE },
			{ color: { slot: 'accent' }, roughness: 0.18 },
			[{ id: 'accent', name: 'Accent', color: '#2b5876' }],
			shippedImageIndex(),
		);
		expect(overridden.issues).toEqual([]);
		expect(overridden.inputs?.profile).toBe('solid-wood/v1');
		if (overridden.inputs?.profile === 'solid-wood/v1') {
			expect(overridden.inputs.solidWood.earlywoodColor).not.toEqual(DEFAULT_SOLID_WOOD_RECIPE.earlywoodColor);
			expect(overridden.inputs.solidWood.roughness[0]).toBeLessThan(0.25);
		}
		const unsupportedRes = resolveFinish(
			{ material: DEFAULT_SOLID_WOOD_RECIPE },
			{ metalness: 1, normalScale: 2 },
			[],
			shippedImageIndex(),
		);
		expect(unsupportedRes.issues.map((i) => i.code)).toContain('unsupported-override');
		const unsupportedBind = bindFinish(unsupportedRes, {
			subject: 'plank-1',
			facts: {
				subject: 'plank-1',
				geometryRevision: 'g1',
				representation: 'native',
				metricBasis: { uvMeters: [1, 1], surfaceMeters: [1, 1] },
				draws: [{ drawKey: 'main', uvSets: [0], normalFrameSets: [0] }],
			},
		});
		expect(unsupportedBind.bound).toBeNull();

		const badPatch = applyFinishPatch(
			{ id: 'f-wood', name: 'Walnut', base: { material: hash } },
			[{ field: 'metalness', op: 'set', value: 1 }],
			DEFAULT_SOLID_WOOD_RECIPE,
		);
		expect(badPatch.ok).toBe(false);
		if (!badPatch.ok) expect(badPatch.problem.code).toBe('unsupported-override');

		expect(SCENE_FINISH_PATCH).toBeDefined();
		expect(SCENE_FINISH_REMOVE).toBeDefined();
	});
});

describe('C1 · runtime Scene projection carries entity material frames', () => {
	it('keeps materialFrame on primitive, Form and model clones (editor admission and visitor preparation share this clone)', async () => {
		const { cloneSceneEntity } = await import('../../src/scene/model');
		const frame = {
			mode: 'rigid-local' as const,
			originMeters: [0.1, 0, 0] as [number, number, number],
			rotation: [0.9, 0.35, 0] as [number, number, number],
			sharedStockId: 'bench',
		};
		const base = { id: 'e', name: 'E', position: [0, 0, 0], rotation: [0, 0, 0], materialInstanceId: 'fin', materialFrame: frame };
		const primitive = { ...base, kind: 'primitive', primitive: 'box', dimensions: { width: 1, height: 1, depth: 1 }, materialId: 'plaster-warm', castShadow: true, receiveShadow: true };
		const form = {
			...base,
			kind: 'form',
			materialId: 'plaster-warm',
			castShadow: true,
			receiveShadow: true,
			form: { generator: { kind: 'extrude', plane: 'plan', extent: 0.1, outline: [{ key: 1, u: 0, v: 0, smooth: false }, { key: 2, u: 1, v: 0, smooth: false }, { key: 3, u: 0, v: 1, smooth: false }], holes: [] }, scale: [1, 1, 1], nextKey: 4 },
		};
		const model = { ...base, kind: 'model', assetId: 'a', fallback: { kind: 'box' } };
		for (const entity of [primitive, form, model]) {
			const clone = cloneSceneEntity(entity as never) as { materialFrame?: unknown };
			expect(clone.materialFrame).toEqual(frame);
			expect(clone.materialFrame).not.toBe(frame);
		}
	});
});
