/**
 * Choosing one placement source retires the others.
 *
 * A saved group is armed from My Objects while the Place session may still hold
 * a My Objects copy or a catalogue/creator model, and the Objects panel may
 * still name a shape tile. Each of those is an existing arm with an existing
 * owner, so this is a seam across them, not a fourth authority: the group arm
 * store, the pending model arm and the tile arm are cleared here, and the live
 * placement session — found through the registry the instrument publishes — is
 * asked to drop the copy it holds.
 *
 * Clearing the group arm also advances its generation, which is what makes a
 * group read still loading unable to arm once another source has been chosen.
 */
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';

import { clearArmedGroupCopy, groupCopyArmGeneration } from './group-copy-arm';
import { clearArmedModel } from './import/definitions';
import { sceneSurfaceFor } from './scene-placement-support';
import { armTile } from './shape/armed-tile';

/**
 * Whether a catalogue read that started at `generation` may still arm.
 *
 * Choosing a saved group retires the other arms at the click, so the generation
 * moves while that group's own read is still pending. A catalogue request that
 * finishes in that window is superseded even though no group is armed yet — the
 * presence of an arm is the wrong question, and it answers “nothing is armed”.
 */
export function catalogueArmStillCurrent(projectId: string, generation: number): boolean {
	return groupCopyArmGeneration(projectId) === generation;
}

/**
 * Retire every other placement source this project still has armed.
 *
 * `services` is read only for the live placement surface; a Stage that has not
 * evaluated a reading yet has no session to clear, and the project's stored arms
 * are still retired.
 */
export function retireCompetingArms(services: StageAdapterServices, projectId: string): void {
	const evaluation = services.stage.evaluation?.() ?? null;
	const surface =
		evaluation === null ? null : sceneSurfaceFor(services.stage.snapshot(), evaluation);
	surface?.session.setArmedFormCopy(null);
	surface?.session.setArmedAssemblyCopy(null);
	surface?.session.setArmedModel(null);
	clearArmedModel(projectId);
	armTile(projectId, null);
	clearArmedGroupCopy(projectId);
}
