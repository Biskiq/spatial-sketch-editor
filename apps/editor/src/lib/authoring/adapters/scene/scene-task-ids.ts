/**
 * The Scene adapter's contributed task identities.
 *
 * Shared by the contribution projections (which advertise the tasks), the
 * placement binding (which arms, reopens and closes them) and the adapter
 * (which dispatches on them). One spelling, no module owns another's constant.
 */

export const SCENE_PLACE_TASK = 'scene-place';
/** The `taskKind` the Place task and its Find entries carry. */
export const SCENE_PLACE_KIND = 'place-object';
/**
 * The bounded composition surface: uniform Resize, duplicate and
 * delete of the selected entity. One task, three scoped commands; the three
 * Find entries all open it so each command is discoverable by name.
 */
export const SCENE_COMPOSE_TASK = 'scene-compose';
/**
 * The `creator-import@1` procedure: choose, read, review, approve and
 * arm one of the creator's own models. Library and Head Find invoke it; there is
 * no permanent pointer tool for Import.
 */
export const SCENE_IMPORT_TASK = 'scene-import';
export const SCENE_IMPORT_KIND = 'import-model';
/**
 * The native form's generator revision: existing anchors, their smooth flag and
 * the extrusion extent, reviewed as one pending candidate. Object Studio opens
 * it from the scoped root's Card.
 */
export const SCENE_PROFILE_REVISION_TASK = 'scene-profile-revision';
export const SCENE_PROFILE_REVISION_KIND = 'revise-form-profile';
/** The Card action that opens it; the Studio scope admits this root action. */
export const SCENE_PROFILE_REVISION_ACTION = 'scene-object-edit-outline';
/** The native form's revolve revision: keyed meridian, local axis and seam. */
export const SCENE_REVOLVE_REVISION_TASK = 'scene-revolve-revision';
export const SCENE_REVOLVE_REVISION_KIND = 'revise-form-revolve';
export const SCENE_REVOLVE_REVISION_ACTION = 'scene-object-edit-revolve';
/** Parametric assembly tasks in Object Studio. */
export const SCENE_PARAMETERS_TASK = 'scene-parameters';
export const SCENE_PARAMETERS_KIND = 'edit-assembly-parameters';
export const SCENE_REPEAT_TASK = 'scene-repeat';
export const SCENE_REPEAT_KIND = 'edit-assembly-repeat';

export function sceneParametricTaskEntries<T>(targetRef: T) {
	return [
		{
			id: SCENE_REVOLVE_REVISION_TASK,
			taskKind: SCENE_REVOLVE_REVISION_KIND,
			label: 'Edit revolve',
			targetRef,
			order: 6.5,
		},
		{
			id: SCENE_PARAMETERS_TASK,
			taskKind: SCENE_PARAMETERS_KIND,
			label: 'Parameters',
			targetRef,
			order: 7,
		},
		{ id: SCENE_REPEAT_TASK, taskKind: SCENE_REPEAT_KIND, label: 'Repeat', targetRef, order: 8 },
	];
}
