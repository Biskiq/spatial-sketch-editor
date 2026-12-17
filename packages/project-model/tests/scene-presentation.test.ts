/**
 * Scene 27 · persisted expressive presentation (`environment.presentation`).
 *
 * Absence is Physical. The record is authored Scene data: it participates in
 * validation, Save/reopen, Undo/Redo and the planner lifecycle; Scene 26
 * documents migrate without changing authored meaning or appearance, and may
 * carry X1 colour presentations but not the Scene 27 miniature presentation.
 */
import { describe, expect, it } from 'vitest';
import type { AcceptedSnapshot, AuthoringIntent } from '@portfolio/project-model/f4';
import {
	SCENE_UNIT_FORMAT_VERSION,
	SCENE_PRESENTATION_BOUNCE_GAIN_MAX,
	SCENE_PRESENTATION_COLOUR_KINDS,
	SCENE_PRESENTATION_KINDS,
	SCENE_PRESENTATION_LOOK_SCALE_MAX,
	SCENE_PRESENTATION_LOOK_SCALE_MIN,
	SCENE_PRESENTATION_PALETTES,
	LEGACY_SCENE_UNIT_FORMAT_VERSION,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	skyFromPreset,
	validateCameraFreeScenePayload,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
	type SceneEnvironment,
	type ScenePresentation,
} from '@portfolio/project-model/units';
import {
	SCENE_PRESENTATION_SET_KIND,
	createScenePresentationSetPlanner,
} from '@portfolio/project-model/units/planning';
import { ShapeReader } from '../src/strict-shape';
import { readUnitHeader } from '../src/units/validate/payload';
import { validateScenePresentation } from '../src/units/validate';
import { createUnitProject } from './__fixtures__/unit-envelope';

const PRESENTATION: ScenePresentation = {
	kind: 'painterly',
	seed: 11417,
	markMeters: 0.28,
	edge: 0.28,
	tone: 0.3,
	palette: 'warm-cool',
	bounce: { kind: 'artistic', firstDiffuse: 1.35, higherDiffuse: 1.6 },
};

const sceneWith = (environment?: SceneEnvironment): CameraFreeSceneDocument => ({
	formatVersion: SCENE_UNIT_FORMAT_VERSION,
	textures: [],
	materials: [],
	entities: [],
	...(environment === undefined ? {} : { environment }),
});

describe('Scene 27 presentation validation', () => {
	it('uses Scene 27 and keeps Scene 26 as the admitted legacy version', () => {
		expect(SCENE_UNIT_FORMAT_VERSION).toBe(27);
		expect(LEGACY_SCENE_UNIT_FORMAT_VERSION).toBe(26);
		expect(SCENE_PRESENTATION_COLOUR_KINDS).toEqual(['illustrated', 'painterly']);
		expect(SCENE_PRESENTATION_KINDS).toEqual(['illustrated', 'painterly', 'miniature']);
		expect(SCENE_PRESENTATION_PALETTES).toEqual(['literal', 'warm-cool', 'limited']);
	});

	it('accepts absence as Physical and validates the bounded record', () => {
		expect(validateCameraFreeScenePayload(sceneWith()).success).toBe(true);
		expect(validateScenePresentation(PRESENTATION, '$.presentation').success).toBe(true);
		const withIt = validateCameraFreeScenePayload(sceneWith({ presentation: PRESENTATION }));
		expect(withIt.success).toBe(true);
		if (withIt.success) expect(withIt.value.environment?.presentation).toEqual(PRESENTATION);
	});

	it.each([
		['unknown kind', { ...PRESENTATION, kind: 'ink' }],
		['unknown palette', { ...PRESENTATION, palette: 'vivid' }],
		['negative seed', { ...PRESENTATION, seed: -1 }],
		['fractional seed', { ...PRESENTATION, seed: 1.5 }],
		['non-finite edge', { ...PRESENTATION, edge: Number.NaN }],
		['out of range tone', { ...PRESENTATION, tone: 1.01 }],
		['small mark', { ...PRESENTATION, markMeters: 0.001 }],
		['unknown bounce kind', { ...PRESENTATION, bounce: { kind: 'physical', firstDiffuse: 1, higherDiffuse: 1 } }],
		[
			'over range gain',
			{ ...PRESENTATION, bounce: { kind: 'artistic', firstDiffuse: SCENE_PRESENTATION_BOUNCE_GAIN_MAX + 0.01, higherDiffuse: 1 } },
		],
		['extra member', { ...PRESENTATION, comparison: true }],
		['not an object', 'painterly'],
	])('refuses %s', (_name, presentation) => {
		const result = validateCameraFreeScenePayload(sceneWith({ presentation } as never));
		expect(result.success).toBe(false);
	});

	it('migrates a Scene 26 document with an X1 presentation, preserving authored meaning', () => {
		const sky = skyFromPreset('dusk', 40);
		const legacy = {
			formatVersion: 26,
			textures: [],
			materials: [],
			entities: [],
			environment: { sky, treatment: 'clay', reproduction: { kind: 'spatial-v1', exposureEV: 0.5 }, presentation: PRESENTATION },
		};
		const result = validateCameraFreeScenePayload(legacy);
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.value.formatVersion).toBe(27);
		expect(result.value.environment).toEqual(legacy.environment);
	});

	it('rejects a Scene 26 document carrying the miniature presentation', () => {
		const miniature = { kind: 'miniature', lookScale: 0.1, halo: 0.3 };
		const legacy = {
			formatVersion: 26,
			textures: [],
			materials: [],
			entities: [],
			environment: { presentation: miniature },
		};
		const result = validateCameraFreeScenePayload(legacy);
		expect(result.success).toBe(false);
		if (!result.success) expect(result.issues.map((issue) => issue.code)).toContain('invalid_value');
	});

	it('accepts and validates the bounded Scene 27 miniature record', () => {
		const miniature: ScenePresentation = {
			kind: 'miniature',
			lookScale: 0.125,
			focusMeters: 2.4,
			aperture: 2.8,
			halo: 0.4,
			sourceAngularScale: { kind: 'artistic', scale: 1.8 },
		};
		const ok = validateCameraFreeScenePayload(sceneWith({ presentation: miniature }));
		expect(ok.success).toBe(true);
		if (ok.success) expect(ok.value.environment?.presentation).toEqual(miniature);
		const minimal = validateCameraFreeScenePayload(sceneWith({ presentation: { kind: 'miniature', lookScale: 1, halo: 0 } }));
		expect(minimal.success).toBe(true);
	});

	it.each([
		['lookScale below range', { kind: 'miniature', lookScale: SCENE_PRESENTATION_LOOK_SCALE_MIN - 0.001, halo: 0 }],
		['lookScale above range', { kind: 'miniature', lookScale: SCENE_PRESENTATION_LOOK_SCALE_MAX + 0.001, halo: 0 }],
		['non-finite lookScale', { kind: 'miniature', lookScale: Number.NaN, halo: 0 }],
		['missing halo', { kind: 'miniature', lookScale: 0.1 }],
		['halo out of range', { kind: 'miniature', lookScale: 0.1, halo: 1.1 }],
		['focus too close', { kind: 'miniature', lookScale: 0.1, halo: 0, focusMeters: 0.01 }],
		['focus too far', { kind: 'miniature', lookScale: 0.1, halo: 0, focusMeters: 10000 }],
		['aperture negative', { kind: 'miniature', lookScale: 0.1, halo: 0, aperture: -0.1 }],
		['aperture too large', { kind: 'miniature', lookScale: 0.1, halo: 0, aperture: 40 }],
		['bad angular scale kind', { kind: 'miniature', lookScale: 0.1, halo: 0, sourceAngularScale: { kind: 'physical', scale: 1 } }],
		['angular scale out of range', { kind: 'miniature', lookScale: 0.1, halo: 0, sourceAngularScale: { kind: 'artistic', scale: 10 } }],
		['extra miniature member', { kind: 'miniature', lookScale: 0.1, halo: 0, bloom: 0.2 }],
	])('refuses miniature record with %s', (_name, presentation) => {
		const result = validateCameraFreeScenePayload(sceneWith({ presentation } as never));
		expect(result.success).toBe(false);
	});

	it('refuses Scene 25 now that the admitted legacy version is 26', () => {
		const result = validateCameraFreeScenePayload({ ...sceneWith(), formatVersion: 25 });
		expect(result.success).toBe(false);
		if (!result.success) expect(result.issues.map((issue) => issue.code)).toContain('unsupported_format_version');
	});

	it('normalizes a legacy 26 header to the admitted 27 format', () => {
		const reader = new ShapeReader();
		const header = readUnitHeader(reader, {
			domain: 'scene',
			unitId: 'p-x1:scene',
			formatVersion: 26,
			contentRevision: `sha256-${'a'.repeat(64)}`,
		}, '$.header', 'scene');
		expect(reader.issues).toEqual([]);
		expect(header?.formatVersion).toBe(27);
	});
});

async function run(
	planner: unknown,
	kind: string,
	payload: unknown,
	environment?: SceneEnvironment,
): Promise<{ kind: string; code?: string; candidate?: { source: ProjectEnvelope; changes: unknown[] } }> {
	const project = await createUnitProject({ id: 'p-x1', name: 'X1', scene: sceneWith(environment) });
	const intent: AuthoringIntent = {
		version: 1,
		kind,
		operationId: `${kind}-1`,
		expectedRevision: { projectId: project.id, revisionId: 'revision-1' },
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
	return (planner as { prepare(request: unknown): never }).prepare({
		snapshot,
		intent,
		capturedInputs: [],
		allocatedIds: [],
	});
}

describe('scene-presentation-set lifecycle', () => {
	const sky = skyFromPreset('studio', 33);
	const base: SceneEnvironment = {
		sky,
		treatment: 'clay',
		reproduction: { kind: 'spatial-v1', exposureEV: 0.5 },
	};

	it('writes only the presentation and carries every sibling environment member', async () => {
		const out = await run(createScenePresentationSetPlanner(), SCENE_PRESENTATION_SET_KIND, {
			presentation: PRESENTATION,
		}, base);
		expect(out.kind).toBe('prepared');
		expect(out.candidate!.source.units.scene.data.environment).toEqual({ ...base, presentation: PRESENTATION });
		expect(out.candidate!.source.units.scene.data.formatVersion).toBe(27);
		expect(out.candidate!.changes).toEqual([
			{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] },
		]);
	});

	it('clears to Physical and Undo-equivalent reselect is byte-identical', async () => {
		const planner = createScenePresentationSetPlanner();
		const selected = await run(planner, SCENE_PRESENTATION_SET_KIND, { presentation: PRESENTATION }, base);
		const canonical = selected.candidate!.source.units.scene.data.environment!;
		const cleared = await run(planner, SCENE_PRESENTATION_SET_KIND, { presentation: null }, canonical);
		expect(cleared.kind).toBe('prepared');
		const physical = cleared.candidate!.source.units.scene.data.environment!;
		expect(physical).toEqual(base);
		expect('presentation' in physical).toBe(false);
		const restored = await run(planner, SCENE_PRESENTATION_SET_KIND, { presentation: PRESENTATION }, physical);
		expect(JSON.stringify(restored.candidate!.source.units.scene.data.environment)).toBe(JSON.stringify(canonical));
	});

	it('refuses no-op, invalid records and targeted writes', async () => {
		const planner = createScenePresentationSetPlanner();
		const same = await run(planner, SCENE_PRESENTATION_SET_KIND, { presentation: PRESENTATION }, {
			...base,
			presentation: PRESENTATION,
		});
		expect(same.code).toBe('no-change');
		const invalid = await run(planner, SCENE_PRESENTATION_SET_KIND, { presentation: { kind: 'ink' } }, base);
		expect(invalid.code).toBe('invalid-payload');
		const missing = await run(planner, SCENE_PRESENTATION_SET_KIND, {}, base);
		expect(missing.code).toBe('invalid-payload');
	});

	it('is canonical through serialization and cold validation', async () => {
		const out = await run(createScenePresentationSetPlanner(), SCENE_PRESENTATION_SET_KIND, {
			presentation: PRESENTATION,
		}, base);
		const scene = out.candidate!.source.units.scene.data;
		const roundTrip = JSON.parse(JSON.stringify(scene));
		const validated = validateCameraFreeScenePayload(roundTrip);
		expect(validated.success).toBe(true);
		if (validated.success) expect(validated.value.environment?.presentation).toEqual(PRESENTATION);
	});

	it('sibling environment writers preserve an accepted presentation', async () => {
		const env: SceneEnvironment = { ...base, presentation: PRESENTATION };
		const { createSceneTreatmentSetPlanner, SCENE_TREATMENT_SET_KIND } = await import(
			'@portfolio/project-model/units/planning'
		);
		const { createSceneReproductionSetPlanner, SCENE_REPRODUCTION_SET_KIND } = await import(
			'@portfolio/project-model/units/planning'
		);
		const treated = await run(createSceneTreatmentSetPlanner(), SCENE_TREATMENT_SET_KIND, { treatment: 'flat-colour' }, env);
		expect(treated.candidate!.source.units.scene.data.environment?.presentation).toEqual(PRESENTATION);
		const reproduced = await run(createSceneReproductionSetPlanner(), SCENE_REPRODUCTION_SET_KIND, {
			kind: 'spatial-v1',
			exposureEV: -1,
		}, env);
		expect(reproduced.candidate!.source.units.scene.data.environment?.presentation).toEqual(PRESENTATION);
	});
});
