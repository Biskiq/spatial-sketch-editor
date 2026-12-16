import { type DomainPlanner } from '../f4/types';
import { type SceneReproduction } from '../scene';
import { ShapeReader } from '../strict-shape';
import { prepared } from '../units/planning/experience/update';
import { envelopeOf, refuse } from '../units/planning/shared';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import { type ProjectEnvelope } from '../units/types';
import { validateSceneReproduction } from '../units/validate';
import { sameReproduction, sceneWithEnvironment, unitSceneCandidate } from './environment';

export const SCENE_REPRODUCTION_SET_KIND = 'scene-reproduction-set';

/**
 * `calibrated` removes the recipe (the absence is Calibrated); `spatial-v1`
 * carries finite display exposure in stops.
 */
export type SceneReproductionSetPayload =
	| { readonly kind: 'calibrated' }
	| { readonly kind: 'spatial-v1'; readonly exposureEV: number };

/**
 * `scene-reproduction-set` writes only `environment.reproduction`. The Sky,
 * Treatment, palette and every other Scene member are carried through, and no
 * optical producer is read or written: this is a display recipe.
 */
export function createSceneReproductionSetPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_REPRODUCTION_SET_KIND}`,
		kind: SCENE_REPRODUCTION_SET_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${SCENE_REPRODUCTION_SET_KIND} takes no targets`);
			}
			const scene = envelopeOf(request).units.scene.data;
			const raw = request.intent.payload;
			const reader = new ShapeReader();
			let next: SceneReproduction | undefined;
			const probe = reader.object(raw, '$.payload', ['kind', 'exposureEV']);
			if (probe === null || reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Choose Calibrated or Spatial', reader.issues);
			}
			if (probe.kind === 'calibrated') {
				if ('exposureEV' in probe) {
					return refuse('invalid-payload', 'Calibrated carries no exposure');
				}
				next = undefined;
			} else {
				const valid = validateSceneReproduction(raw, '$.payload');
				if (!valid.success) {
					return refuse('invalid-payload', 'Invalid display response', valid.issues);
				}
				next = valid.value;
			}
			const previous = scene.environment;
			if (sameReproduction(previous?.reproduction, next)) {
				return refuse('no-change', 'The World already uses this display response.');
			}
			const data = sceneWithEnvironment(
				scene,
				previous?.sky ?? null,
				previous?.treatment,
				next,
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
