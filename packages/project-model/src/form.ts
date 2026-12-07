/**
 * Scene-native form evaluation for pure planners.
 *
 * The Scene planner never stores generated geometry. Support, contact and the
 * extent checks all read one canonical evaluation of the authored source, so a
 * form's floor behaviour and its rendered body cannot disagree. Authored holes
 * are part of that source; the outer outline and every inner loop are evaluated
 * by the one geometry-core contract.
 */
import {
	evaluatePiercedProfile,
	evaluateProfile,
	extrudeProfile,
	revolveProfile,
	type EvaluatedProfile,
	type FormMesh,
} from '@portfolio/geometry-core';
import type { SceneFormSource } from './scene';

/** Evaluate one form source's profile, including its authored holes. */
export function evaluateSceneFormProfile(source: SceneFormSource): EvaluatedProfile {
	if (source.generator.kind === 'revolve') {
		return evaluateProfile(source.generator.outline);
	}
	return evaluatePiercedProfile({
		outer: source.generator.outline,
		holes: source.generator.holes,
	});
}

/** Evaluate one form source at its stored generator parameters and per-axis scale. */
export function evaluateSceneForm(source: SceneFormSource): FormMesh {
	if (source.generator.kind === 'revolve') {
		return revolveProfile({
			profile: evaluateProfile(source.generator.outline),
			axis: source.generator.axis,
			seam: source.generator.seam,
			scale: source.scale,
		});
	}
	return extrudeProfile({
		profile: evaluateSceneFormProfile(source),
		extent: source.generator.extent,
		scale: source.scale,
		plane: source.generator.plane,
	});
}

/**
 * The form's floor contact at its stored scale, or `null` when the authored
 * source cannot evaluate. Admission has already validated the source, so
 * `null` is a defensive answer for corrupt in-memory data, not a repair path.
 */
export function sceneFormContactMinY(source: SceneFormSource): number | null {
	try {
		const contact = evaluateSceneForm(source).contactMinY;
		return Number.isFinite(contact) ? contact : null;
	} catch {
		return null;
	}
}
