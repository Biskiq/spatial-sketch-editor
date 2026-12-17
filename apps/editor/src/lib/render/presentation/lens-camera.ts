/**
 * X2 presentation plumbing: one evaluated Camera sample for the lens, and the
 * World-presentation predicate shared by Stage and Preview. Never a second pose.
 */
import { fovYDegreesOf, type ViewportEvaluation } from '@portfolio/camera-core/viewport';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import {
	isGeographicSky,
	type ScenePresentation,
	type SceneReproduction,
	type SceneSkySource,
} from '@portfolio/project-model/units';
import type { LensCameraSample } from './optics/thin-lens';
import { resolveDisplayResponse } from './reproduction';

export function worldPresentation(scene: RuntimeScene, enabled: boolean): ScenePresentation | null {
	return enabled && scene.environment?.treatment === undefined
		? (scene.environment?.presentation ?? null)
		: null;
}

export function previewWorldShown(sky: SceneSkySource | null): boolean {
	return sky !== null && (isGeographicSky(sky) || sky.preset !== 'studio');
}

export function previewWorldPresentation(
	scene: RuntimeScene,
	sky: SceneSkySource | null,
): ScenePresentation | null {
	return previewWorldShown(sky) ? worldPresentation(scene, true) : null;
}

export function stageLensSample(evaluation: ViewportEvaluation | null): LensCameraSample | null {
	if (evaluation === null) return null;
	const projection =
		evaluation.projectionKind === 'plan-orthographic'
			? 'orthographic'
			: evaluation.projectionKind === 'projective-transition'
				? 'projective-transition'
				: 'perspective';
	const dx = evaluation.target[0] - evaluation.eye[0];
	const dy = evaluation.target[1] - evaluation.eye[1];
	const dz = evaluation.target[2] - evaluation.eye[2];
	return {
		projection,
		verticalFovDegrees: fovYDegreesOf(evaluation.pose),
		focusDistanceMeters: Math.hypot(dx, dy, dz),
		nearMeters: evaluation.near,
		farMeters: evaluation.far,
	};
}

export function stageDisplayResponse(
	scene: RuntimeScene,
	reproduction: SceneReproduction | undefined,
	worldShown: boolean,
) {
	return resolveDisplayResponse(
		{ reproduction, treatment: scene.environment?.treatment },
		{ worldShown },
	);
}
