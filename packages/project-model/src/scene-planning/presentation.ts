/**
 * `scene-presentation-set` writes only `environment.presentation` (Scene 26).
 *
 * Absence is Physical: `{ presentation: null }` clears the record. The Sky,
 * Treatment, display response, meter hold, palette and every other Scene member
 * pass through untouched. No optical producer is read or written: marks,
 * optical products and renderer resources are derived from this accepted
 * record, never stored in it.
 */
import { type DomainPlanner } from '../f4/types';
import { type ScenePresentation } from '../scene';
import { ShapeReader } from '../strict-shape';
import { prepared } from '../units/planning/experience/update';
import { envelopeOf, refuse } from '../units/planning/shared';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import { type ProjectEnvelope } from '../units/types';
import { validateScenePresentation } from '../units/validate';
import { sameScenePresentation, sceneWithEnvironment, unitSceneCandidate } from './environment';

export const SCENE_PRESENTATION_SET_KIND = 'scene-presentation-set';

export type ScenePresentationSetPayload = {
	readonly presentation: ScenePresentation | null;
};

export function createScenePresentationSetPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_PRESENTATION_SET_KIND}`,
		kind: SCENE_PRESENTATION_SET_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${SCENE_PRESENTATION_SET_KIND} takes no targets`);
			}
			const scene = envelopeOf(request).units.scene.data;
			const reader = new ShapeReader();
			const payload = reader.object(request.intent.payload, '$.payload', ['presentation']);
			if (payload === null || reader.issues.length !== 0) {
				return refuse(
					'invalid-payload',
					'Supply a presentation or null for Physical',
					reader.issues,
				);
			}
			let next: ScenePresentation | undefined;
			if (payload.presentation !== null) {
				const valid = validateScenePresentation(payload.presentation, '$.payload.presentation');
				if (!valid.success) {
					return refuse('invalid-payload', 'Invalid expressive presentation', valid.issues);
				}
				next = valid.value;
			}
			const previous = scene.environment;
			if (sameScenePresentation(previous?.presentation, next)) {
				return refuse('no-change', 'The World already uses this presentation.');
			}
			const data = sceneWithEnvironment(
				scene,
				previous?.sky ?? null,
				previous?.treatment,
				previous?.reproduction,
				previous?.exposureHold,
				next,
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
