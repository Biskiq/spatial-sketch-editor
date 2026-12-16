/**
 * LF2 — the Scene display-response recipe (`environment.reproduction`).
 *
 * A recipe is presentation: it is strict, finite, bounded, and writing it carries
 * every other environment member through untouched. Calibrated is the absence of
 * the recipe, so there is exactly one stored representation of it.
 */
import { describe, expect, it } from 'vitest';
import type { AcceptedSnapshot, AuthoringIntent } from '@portfolio/project-model/f4';
import {
	SCENE_REPRODUCTION_EV_MAX,
	SCENE_REPRODUCTION_EV_MIN,
	SCENE_UNIT_FORMAT_VERSION,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	skyFromPreset,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
	type SceneEnvironment,
} from '@portfolio/project-model/units';
import {
	SCENE_REPRODUCTION_SET_KIND,
	SCENE_LOOK_APPLY_KIND,
	SCENE_TREATMENT_SET_KIND,
	createSceneLookApplyPlanner,
	createSceneReproductionSetPlanner,
	createSceneTreatmentSetPlanner,
} from '@portfolio/project-model/units/planning';
import { validateCameraFreeScenePayload } from '../src/units';
import { createUnitProject } from './__fixtures__/unit-envelope';

const sceneWith = (environment?: SceneEnvironment): CameraFreeSceneDocument => ({
	formatVersion: SCENE_UNIT_FORMAT_VERSION,
	textures: [],
	materials: [],
	entities: [],
	...(environment === undefined ? {} : { environment }),
});

describe('format version', () => {
	it('is 27, admits legacy 26, and refuses every other version', () => {
		expect(SCENE_UNIT_FORMAT_VERSION).toBe(27);
		for (const formatVersion of [21, 22, 23, 24, 25, 28, 0]) {
			const result = validateCameraFreeScenePayload({ ...sceneWith(), formatVersion });
			expect(result.success).toBe(false);
			if (result.success) continue;
			expect(result.issues.map((i) => i.code)).toContain('unsupported_format_version');
		}
		expect(validateCameraFreeScenePayload(sceneWith()).success).toBe(true);
		const legacy = validateCameraFreeScenePayload({ ...sceneWith(), formatVersion: 26 });
		expect(legacy.success).toBe(true);
		if (legacy.success) expect(legacy.value.formatVersion).toBe(27);
	});
});

describe('validation', () => {
	const sky = skyFromPreset('dusk', 0);
	const withRecipe = (reproduction: unknown) =>
		validateCameraFreeScenePayload(sceneWith({ sky, reproduction } as never));

	it('accepts the selected shoulder across the whole finite range', () => {
		for (const exposureEV of [SCENE_REPRODUCTION_EV_MIN, -1.5, 0, 0.25, SCENE_REPRODUCTION_EV_MAX]) {
			expect(withRecipe({ kind: 'spatial-v1', exposureEV }).success).toBe(true);
		}
	});

	it.each([
		['non-finite', { kind: 'spatial-v1', exposureEV: Number.NaN }],
		['infinite', { kind: 'spatial-v1', exposureEV: Number.POSITIVE_INFINITY }],
		['above range', { kind: 'spatial-v1', exposureEV: SCENE_REPRODUCTION_EV_MAX + 0.01 }],
		['below range', { kind: 'spatial-v1', exposureEV: SCENE_REPRODUCTION_EV_MIN - 0.01 }],
		['string EV', { kind: 'spatial-v1', exposureEV: '1' }],
		['missing EV', { kind: 'spatial-v1' }],
		['unknown kind', { kind: 'filmic', exposureEV: 0 }],
		['calibrated is absence, never stored', { kind: 'calibrated' }],
		['extra member', { kind: 'spatial-v1', exposureEV: 0, knee: 0.5 }],
		['not an object', 'spatial-v1'],
	])('refuses %s', (_name, recipe) => {
		expect(withRecipe(recipe).success).toBe(false);
	});

	it('refuses a recipe next to unknown environment members', () => {
		const result = validateCameraFreeScenePayload(
			sceneWith({ sky, reproduction: { kind: 'spatial-v1', exposureEV: 0 }, directional: true } as never),
		);
		expect(result.success).toBe(false);
	});
});

async function run(planner: unknown, kind: string, payload: unknown, environment?: SceneEnvironment) {
	const project = await createUnitProject({ id: 'p-lf2', name: 'LF2', scene: sceneWith(environment) });
	const intent: AuthoringIntent = {
		version: 1,
		kind,
		operationId: `${kind}-1`,
		expectedRevision: { projectId: project.id, revisionId: 'r1' },
		targets: [],
		payload: payload as AuthoringIntent['payload'],
		capturedInputs: [],
		allocatedIds: [],
	};
	const snapshot = {
		domain: { source: project },
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
	} as unknown as AcceptedSnapshot<ProjectEnvelope>;
	return (planner as { prepare(r: unknown): { kind: string; code?: string; candidate?: { source: ProjectEnvelope; changes: unknown[] } } }).prepare({
		snapshot,
		intent,
		capturedInputs: [],
		allocatedIds: [],
	});
}

describe('scene-reproduction-set', () => {
	const sky = skyFromPreset('dusk', 90);
	const base: SceneEnvironment = { sky, treatment: 'clay' };

	it('writes only the recipe and carries Sky and Treatment through', async () => {
		const out = await run(createSceneReproductionSetPlanner(), SCENE_REPRODUCTION_SET_KIND, { kind: 'spatial-v1', exposureEV: 1.5 }, base);
		expect(out.kind).toBe('prepared');
		expect(out.candidate!.source.units.scene.data.environment).toEqual({
			...base,
			reproduction: { kind: 'spatial-v1', exposureEV: 1.5 },
		});
		expect(out.candidate!.changes).toEqual([{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] }]);
	});

	it('Calibrated removes the recipe and Undo-equivalent re-set is byte-identical', async () => {
		const set = createSceneReproductionSetPlanner();
		const first = await run(set, SCENE_REPRODUCTION_SET_KIND, { kind: 'spatial-v1', exposureEV: -2 }, base);
		const canonical = first.candidate!.source.units.scene.data.environment!;
		const off = await run(set, SCENE_REPRODUCTION_SET_KIND, { kind: 'calibrated' }, canonical);
		expect(off.kind).toBe('prepared');
		const environment = off.candidate!.source.units.scene.data.environment;
		expect(environment).toEqual(base);
		expect('reproduction' in environment!).toBe(false);
		const back = await run(set, SCENE_REPRODUCTION_SET_KIND, { kind: 'spatial-v1', exposureEV: -2 }, environment);
		expect(JSON.stringify(back.candidate!.source.units.scene.data.environment)).toBe(JSON.stringify(canonical));
	});

	it('refuses a no-op, invalid payloads and any target', async () => {
		const planner = createSceneReproductionSetPlanner();
		expect((await run(planner, SCENE_REPRODUCTION_SET_KIND, { kind: 'calibrated' }, base)).code).toBe('no-change');
		expect((await run(planner, SCENE_REPRODUCTION_SET_KIND, { kind: 'spatial-v1', exposureEV: 99 }, base)).code).toBe('invalid-payload');
		expect((await run(planner, SCENE_REPRODUCTION_SET_KIND, { kind: 'calibrated', exposureEV: 0 }, base)).code).toBe('invalid-payload');
		expect((await run(planner, SCENE_REPRODUCTION_SET_KIND, { kind: 'nope' }, base)).code).toBe('invalid-payload');
	});

	it('Treatment and Look writers preserve an existing recipe', async () => {
		const spatial: SceneEnvironment = { ...base, reproduction: { kind: 'spatial-v1', exposureEV: 0.5 } };
		const treated = await run(createSceneTreatmentSetPlanner(), SCENE_TREATMENT_SET_KIND, { treatment: 'flat-colour' }, spatial);
		expect(treated.candidate!.source.units.scene.data.environment?.reproduction).toEqual(spatial.reproduction);
		const looked = await run(createSceneLookApplyPlanner(), SCENE_LOOK_APPLY_KIND, { look: 'clay' }, spatial);
		expect(looked.candidate!.source.units.scene.data.environment?.reproduction).toEqual(spatial.reproduction);
	});
});
