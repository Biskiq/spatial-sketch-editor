import { type DomainPlanner, type PlannerRequest } from '../f4/types';
import {
	type SceneEnvironment,
	type SceneExposureHold,
	type ScenePresentation,
	type SceneReproduction,
	type SceneSky,
	type SceneSkySource,
	type SceneTreatment,
} from '../scene';
import { ShapeReader } from '../strict-shape';
import { isGeographicSky, sameSkySource } from '../units/geographic-sky';
import { prepared } from '../units/planning/experience/update';
import { refuse, envelopeOf } from '../units/planning/shared';
import { SCENE_SKY_DEFAULT, skyFromPreset } from '../units/sky-presets';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import {
	SCENE_SKY_PRESETS,
	type SceneEnvironmentChoice,
	type ProjectEnvelope,
} from '../units/types';
import { validateSceneSky } from '../units/validate';

export const SCENE_ENVIRONMENT_SET_KIND = 'scene-environment-set';
export const SCENE_SKY_UPDATE_KIND = 'scene-sky-update';
export const SCENE_ENVIRONMENT_CHOICES: readonly SceneEnvironmentChoice[] = SCENE_SKY_PRESETS;

export type SceneSkyUpdatePayload = Partial<Omit<SceneSky, 'preset' | 'moon'>> & {
	moon?: Partial<SceneSky['moon']>;
};

export function createSceneEnvironmentSetPlanner(): DomainPlanner<ProjectEnvelope> {
	return createSkyPlanner(SCENE_ENVIRONMENT_SET_KIND);
}

export function createSceneSkyUpdatePlanner(): DomainPlanner<ProjectEnvelope> {
	return createSkyPlanner(SCENE_SKY_UPDATE_KIND);
}

export function createSkyPlanner(
	kind: typeof SCENE_ENVIRONMENT_SET_KIND | typeof SCENE_SKY_UPDATE_KIND,
): DomainPlanner<ProjectEnvelope> {
	const settingPreset = kind === SCENE_ENVIRONMENT_SET_KIND;
	return {
		id: `unit.${kind}`,
		kind,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${kind} takes no targets`);
			}
			const envelope = envelopeOf(request);
			const sceneUnit = envelope.units.scene;
			const { environment, ...scene } = sceneUnit.data;
			const previous = environment?.sky ?? SCENE_SKY_DEFAULT;
			if (!settingPreset && isGeographicSky(previous)) {
				return refuse(
					'unsupported-operation',
					'A geographic Sky is edited with scene-geographic-sky-update',
				);
			}
			const reader = new ShapeReader();
			const payload = reader.object(
				request.intent.payload,
				'$.payload',
				settingPreset
					? ['preset']
					: [
							'time',
							'heading',
							'arcHeight',
							'haze',
							'exposure',
							'softness',
							'sunShadows',
							'moon',
							'skyColor',
							'groundColor',
						],
			);
			if (payload === null || Object.keys(payload).length === 0 || reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Choose a preset or supply a Sky change', reader.issues);
			}

			let next: unknown;
			if (settingPreset) {
				const preset = SCENE_SKY_PRESETS.find((choice) => choice === payload.preset);
				if (preset === undefined) return refuse('invalid-payload', 'Choose one of the Sky presets');
				next = skyFromPreset(preset, isGeographicSky(previous) ? 0 : previous.heading);
			} else {
				if (isGeographicSky(previous)) {
					return refuse(
						'unsupported-operation',
						'A geographic Sky is edited with scene-geographic-sky-update',
					);
				}
				if (previous.preset === 'studio' && Object.keys(payload).some((key) => key !== 'heading')) {
					return refuse('unsupported-operation', 'Studio only accepts a heading change');
				}
				let moon = previous.moon;
				if ('moon' in payload) {
					const patch = reader.object(payload.moon, '$.payload.moon', ['color', 'strength']);
					if (patch === null || Object.keys(patch).length === 0 || reader.issues.length !== 0) {
						return refuse('invalid-payload', 'Supply a Moon colour or strength', reader.issues);
					}
					moon = { ...moon, ...patch };
				}
				next = { ...previous, ...payload, moon };
			}

			const result = validateSceneSky(next);
			if (!result.success) return refuse('invalid-payload', 'Invalid Sky settings', result.issues);
			if (sameSkySource(previous, result.value))
				return refuse('no-change', 'The World already uses this Sky');

			const sky = sameSkySource(result.value, SCENE_SKY_DEFAULT) ? undefined : result.value;
			// Treatment, the display response and the meter hold are siblings of the
			// Sky: a Sky edit replaces only the Sky member.
			const data = sceneWithEnvironment(
				scene,
				sky ?? null,
				environment?.treatment,
				environment?.reproduction,
				environment?.exposureHold,
				environment?.presentation,
			);
			const candidate: ProjectEnvelope = {
				...envelope,
				units: { ...envelope.units, scene: { header: { ...sceneUnit.header }, data } },
			};
			return prepared(
				request,
				candidate,
				[
					{
						kind: 'scene.environment.updated',
						subjectIds: [],
						fields: ['environment'],
					},
				],
				[],
			);
		},
	};
}

export type SceneData = ProjectEnvelope['units']['scene']['data'];

/**
 * Rebuild the environment object from its members. Every writer passes the
 * members it does not own through, so no edit replaces the whole object; an
 * empty environment compacts away.
 */
export function buildEnvironment(
	sky: SceneSkySource | null,
	treatment: SceneTreatment | undefined,
	reproduction?: SceneReproduction,
	exposureHold?: SceneExposureHold,
	presentation?: ScenePresentation,
): SceneEnvironment | undefined {
	if (
		sky === null &&
		treatment === undefined &&
		reproduction === undefined &&
		exposureHold === undefined &&
		presentation === undefined
	)
		return undefined;
	return {
		...(sky === null ? {} : { sky }),
		...(treatment === undefined ? {} : { treatment }),
		...(reproduction === undefined ? {} : { reproduction }),
		...(exposureHold === undefined ? {} : { exposureHold }),
		...(presentation === undefined ? {} : { presentation }),
	};
}

export function sceneWithEnvironment(
	scene: SceneData,
	sky: SceneSkySource | null,
	treatment: SceneTreatment | undefined,
	reproduction?: SceneReproduction,
	exposureHold?: SceneExposureHold,
	presentation?: ScenePresentation,
): SceneData {
	const data: SceneData = { ...scene };
	delete (data as { environment?: unknown }).environment;
	const environment = buildEnvironment(sky, treatment, reproduction, exposureHold, presentation);
	return environment === undefined ? data : { ...data, environment };
}

export function sameEnvironment(
	a: SceneEnvironment | undefined,
	b: SceneEnvironment | undefined,
): boolean {
	if (a === undefined || b === undefined) return a === b;
	if (a.treatment !== b.treatment) return false;
	if (!sameReproduction(a.reproduction, b.reproduction)) return false;
	if (!sameExposureHold(a.exposureHold, b.exposureHold)) return false;
	if (!sameScenePresentation(a.presentation, b.presentation)) return false;
	if (a.sky === undefined || b.sky === undefined) return a.sky === b.sky;
	return sameSkySource(a.sky, b.sky);
}

/** Structural equality of the persisted presentation; absence is Physical. */
export function sameScenePresentation(
	a: ScenePresentation | undefined,
	b: ScenePresentation | undefined,
): boolean {
	if (a === undefined || b === undefined) return a === b;
	if (a.kind !== b.kind) return false;
	if (a.kind === 'miniature') {
		if (b.kind !== 'miniature') return false;
		if (
			a.lookScale !== b.lookScale ||
			a.focusMeters !== b.focusMeters ||
			a.aperture !== b.aperture ||
			a.halo !== b.halo
		)
			return false;
		if (a.sourceAngularScale === undefined || b.sourceAngularScale === undefined)
			return a.sourceAngularScale === b.sourceAngularScale;
		return (
			a.sourceAngularScale.kind === b.sourceAngularScale.kind &&
			a.sourceAngularScale.scale === b.sourceAngularScale.scale
		);
	}
	if (b.kind === 'miniature') return false;
	if (
		a.seed !== b.seed ||
		a.markMeters !== b.markMeters ||
		a.edge !== b.edge ||
		a.tone !== b.tone ||
		a.palette !== b.palette
	)
		return false;
	if (a.bounce === undefined || b.bounce === undefined) return a.bounce === b.bounce;
	return (
		a.bounce.kind === b.bounce.kind &&
		a.bounce.firstDiffuse === b.bounce.firstDiffuse &&
		a.bounce.higherDiffuse === b.bounce.higherDiffuse
	);
}

export function sameExposureHold(
	a: SceneExposureHold | undefined,
	b: SceneExposureHold | undefined,
): boolean {
	if (a === undefined || b === undefined) return a === b;
	return a.mode === b.mode && a.baselineEV === b.baselineEV;
}

export function sameReproduction(
	a: SceneReproduction | undefined,
	b: SceneReproduction | undefined,
): boolean {
	if (a === undefined || b === undefined) return a === b;
	return a.kind === b.kind && a.exposureEV === b.exposureEV;
}

export function unitSceneCandidate(
	request: PlannerRequest<ProjectEnvelope>,
	data: SceneData,
): ProjectEnvelope {
	const envelope = envelopeOf(request);
	return {
		...envelope,
		units: {
			...envelope.units,
			scene: { header: { ...envelope.units.scene.header }, data },
		},
	};
}
