/**
 * X2 presentation choices. Architectural scale is k = 1 with zero aperture
 * (exact blur identity); named starts and patches stay inside Scene 27 bounds.
 * Pure record selection; every write runs through the acceptance host.
 */
import type { ScenePresentation, ScenePresentationMiniature } from '@portfolio/project-model/units';
import { STYLE_PRESETS, stylePresentationOfRecipe } from '$lib/render/presentation/style/recipe';

export type PresentationChoice =
	| 'physical'
	| 'architectural'
	| 'miniature'
	| 'illustrated'
	| 'painterly';

/** Architectural scale: k = 1 with zero aperture is exact blur identity. */
export const ARCHITECTURAL_PRESENTATION: ScenePresentationMiniature = {
	kind: 'miniature',
	lookScale: 1,
	aperture: 0,
	halo: 0,
};

/** Named miniature starting point; all values are inside the Scene 27 bounds. */
export const MINIATURE_PRESENTATION: ScenePresentationMiniature = {
	kind: 'miniature',
	lookScale: 0.125,
	aperture: 2.8,
	halo: 0.35,
};

/** Architectural presentation: k = 1 with zero aperture, halo and defaults. */
export function isArchitecturalPresentation(
	presentation: ScenePresentation | null | undefined,
): boolean {
	return (
		presentation?.kind === 'miniature' &&
		presentation.lookScale === ARCHITECTURAL_PRESENTATION.lookScale &&
		(presentation.aperture ?? 0) === 0 &&
		presentation.halo === 0 &&
		presentation.focusMeters === undefined &&
		presentation.sourceAngularScale === undefined
	);
}

/** Pure presentation choice resolution; the write runs inside createLookAuthoring. */
export function presentationForChoice(
	choice: PresentationChoice,
	current: ScenePresentation | undefined,
): ScenePresentation | null {
	if (choice === 'physical') return null;
	if (choice === 'illustrated' || choice === 'painterly') {
		return stylePresentationOfRecipe(STYLE_PRESETS[choice]);
	}
	if (choice === 'architectural') return ARCHITECTURAL_PRESENTATION;
	if (current?.kind !== 'miniature') return MINIATURE_PRESENTATION;
	return isArchitecturalPresentation(current) ? MINIATURE_PRESENTATION : current;
}

export function miniatureWithPatch(
	current: ScenePresentation | undefined,
	patch: Partial<Omit<ScenePresentationMiniature, 'kind'>>,
): ScenePresentationMiniature | null {
	if (current?.kind !== 'miniature') return null;
	const focusMeters = 'focusMeters' in patch ? patch.focusMeters : current.focusMeters;
	const aperture = 'aperture' in patch ? patch.aperture : current.aperture;
	const sourceAngularScale =
		'sourceAngularScale' in patch ? patch.sourceAngularScale : current.sourceAngularScale;
	return {
		kind: 'miniature',
		lookScale: patch.lookScale ?? current.lookScale,
		halo: patch.halo ?? current.halo,
		...(focusMeters === undefined ? {} : { focusMeters }),
		...(aperture === undefined ? {} : { aperture }),
		...(sourceAngularScale === undefined ? {} : { sourceAngularScale }),
	};
}

/** Bind presentation selection to one acceptance-backed commit. */
export function presentationWrites(
	current: () => ScenePresentation | undefined,
	commit: (presentation: ScenePresentation | null) => Promise<boolean>,
) {
	return {
		setPresentation(choice: PresentationChoice): Promise<boolean> {
			return commit(presentationForChoice(choice, current()));
		},
		updateMiniature(patch: Partial<Omit<ScenePresentationMiniature, 'kind'>>): Promise<boolean> {
			const next = miniatureWithPatch(current(), patch);
			return next === null ? Promise.resolve(false) : commit(next);
		},
	};
}
