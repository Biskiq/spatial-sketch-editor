import { type DomainPlanner } from '../f4/types';
import { type SceneSky, type SceneSkySource, type SceneTreatment } from '../scene';
import {
	buildEnvironment,
	sceneWithEnvironment,
	sameEnvironment,
	unitSceneCandidate,
} from './environment';
import { ShapeReader } from '../strict-shape';
import { sceneLookPaletteSlots, sceneLookStart } from '../units/look-presets';
import { prepared } from '../units/planning/experience/update';
import { refuse, envelopeOf } from '../units/planning/shared';
import { isGeographicSky, sameSkySource } from '../units/geographic-sky';
import { SCENE_SKY_DEFAULT } from '../units/sky-presets';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import { SCENE_TREATMENTS, type ProjectEnvelope } from '../units/types';
import { validateSceneSky, validateSceneSkySource } from '../units/validate';

export const SCENE_LOOK_APPLY_KIND = 'scene-look-apply';
export const SCENE_TREATMENT_SET_KIND = 'scene-treatment-set';
export const SCENE_LOOK_RESTORE_KIND = 'scene-look-restore';

export type SceneLookApplyPayload = { readonly look: string };

export type SceneTreatmentSetPayload = {
	readonly treatment: 'natural' | SceneTreatment;
};

export type SceneLookRestorePayload = {
	readonly sky: SceneSkySource | null;
	readonly treatment?: SceneTreatment;
};

/**
 * `scene-look-apply` installs a curated Look as one authored change: the Look's
 * Sky with the World's noon heading kept, its Treatment, and its palette only
 * when the World has no palette yet. It never touches a Finish assignment or a
 * light, so no surface recolours until `scene-palette-adopt` is asked for.
 */
export function createSceneLookApplyPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_LOOK_APPLY_KIND}`,
		kind: SCENE_LOOK_APPLY_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${SCENE_LOOK_APPLY_KIND} takes no targets`);
			}
			const scene = envelopeOf(request).units.scene.data;
			const reader = new ShapeReader();
			const payload = reader.object(request.intent.payload, '$.payload', ['look']);
			const id = payload === null ? null : reader.string(payload.look, '$.payload.look');
			if (payload === null || id === null || reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Choose one of the Looks', reader.issues);
			}
			const look = sceneLookStart(id);
			if (look === null) return refuse('unknown-look', 'That Look is not in this catalogue.');

			const previous = scene.environment;
			const heading =
				previous?.sky === undefined || isGeographicSky(previous.sky)
					? SCENE_SKY_DEFAULT.heading
					: previous.sky.heading;
			const sky: SceneSky = { ...look.atmosphere, heading, moon: { ...look.atmosphere.moon } };
			const valid = validateSceneSky(sky);
			if (!valid.success) {
				return refuse('invalid-payload', 'The Look atmosphere is not a valid Sky', valid.issues);
			}
			const treatment = look.treatment;
			const seedsPalette =
				(scene.palette === undefined || scene.palette.length === 0) && look.palette.length > 0;
			// The display response, meter hold and expressive presentation are not part of a Look.
			const reproduction = previous?.reproduction;
			const exposureHold = previous?.exposureHold;
			const presentation = previous?.presentation;
			if (
				!seedsPalette &&
				sameEnvironment(
					previous,
					buildEnvironment(valid.value, treatment, reproduction, exposureHold, presentation),
				)
			) {
				return refuse('no-change', 'The World already uses this Look.');
			}

			let data = sceneWithEnvironment(
				scene,
				valid.value,
				treatment,
				reproduction,
				exposureHold,
				presentation,
			);
			if (seedsPalette) data = { ...data, palette: [...sceneLookPaletteSlots(look)] };
			return prepared(
				request,
				unitSceneCandidate(request, data),
				[
					{
						kind: 'scene.look.applied',
						subjectIds: [],
						fields: seedsPalette ? ['environment', 'palette'] : ['environment'],
					},
				],
				[],
			);
		},
	};
}

/** `scene-treatment-set` changes only the resolve-time Treatment, keeping the Sky. */
export function createSceneTreatmentSetPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_TREATMENT_SET_KIND}`,
		kind: SCENE_TREATMENT_SET_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${SCENE_TREATMENT_SET_KIND} takes no targets`);
			}
			const scene = envelopeOf(request).units.scene.data;
			const reader = new ShapeReader();
			const payload = reader.object(request.intent.payload, '$.payload', ['treatment']);
			const choice =
				payload === null
					? null
					: reader.tag(payload.treatment, '$.payload.treatment', ['natural', ...SCENE_TREATMENTS]);
			if (payload === null || choice === null || reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Choose Natural, Flat colour or Clay', reader.issues);
			}
			const treatment: SceneTreatment | undefined =
				choice === 'natural' ? undefined : (choice as SceneTreatment);
			const previous = scene.environment;
			if (previous?.treatment === treatment) {
				return refuse('no-change', 'The World already uses this Treatment.');
			}
			const data = sceneWithEnvironment(
				scene,
				previous?.sky ?? null,
				treatment,
				previous?.reproduction,
				previous?.exposureHold,
				previous?.presentation,
			);
			return prepared(
				request,
				unitSceneCandidate(request, data),
				[{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] }],
				[],
			);
		},
	};
}

/** `scene-look-restore` puts back one captured environment for Previous (A/B). */
export function createSceneLookRestorePlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_LOOK_RESTORE_KIND}`,
		kind: SCENE_LOOK_RESTORE_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${SCENE_LOOK_RESTORE_KIND} takes no targets`);
			}
			const scene = envelopeOf(request).units.scene.data;
			const reader = new ShapeReader();
			const payload = reader.object(request.intent.payload, '$.payload', ['sky', 'treatment']);
			if (payload === null)
				return refuse('invalid-payload', 'A saved environment is required', reader.issues);

			let sky: SceneSkySource | null = null;
			if (payload.sky !== null) {
				const valid = validateSceneSkySource(payload.sky);
				if (!valid.success) {
					return refuse('invalid-payload', 'The saved Sky is not valid', valid.issues);
				}
				sky = sameSkySource(valid.value, SCENE_SKY_DEFAULT) ? null : valid.value;
			}
			let treatment: SceneTreatment | undefined;
			if (payload.treatment !== undefined) {
				const tag = reader.tag(payload.treatment, '$.payload.treatment', [...SCENE_TREATMENTS]);
				if (tag === null) {
					return refuse('invalid-payload', 'The saved Treatment is not valid', reader.issues);
				}
				treatment = tag as SceneTreatment;
			}
			if (reader.issues.length !== 0) {
				return refuse('invalid-payload', 'The saved environment is not valid', reader.issues);
			}
			// Previous (A/B) restores the Look; display response, meter hold and
			// expressive presentation stay as chosen.
			const reproduction = scene.environment?.reproduction;
			const exposureHold = scene.environment?.exposureHold;
			const presentation = scene.environment?.presentation;
			const next = buildEnvironment(sky, treatment, reproduction, exposureHold, presentation);
			if (sameEnvironment(scene.environment, next)) {
				return refuse('no-change', 'That Environment is already in place.');
			}
			const data = sceneWithEnvironment(
				scene,
				sky,
				treatment,
				reproduction,
				exposureHold,
				presentation,
			);
			return prepared(
				request,
				unitSceneCandidate(request, data),
				[{ kind: 'scene.look.restored', subjectIds: [], fields: ['environment'] }],
				[],
			);
		},
	};
}
