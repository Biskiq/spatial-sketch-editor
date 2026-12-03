/**
 * The shell-state wiring module.
 *
 * Paint's one Finish intent stays here with the shell's state: the host supplies
 * the selection command and the Finish service, and the module keeps the
 * construction literal and the painted-one hand-off out of the host body.
 */
import { createStageShellState } from '../../../stage/route/stage-shell-state.svelte';

type ShellInput = Parameters<typeof createStageShellState>[0];

export type StageShellStateWiring = Omit<ShellInput, 'onPaintedOne' | 'navigateHorizon'> & {
	readonly selectSource: (id: string) => void;
	/**
	 * The camera owner is constructed after the shell (it needs the shell's
	 * reduced-motion read), so the shell receives a deferred read instead of the
	 * function. Navigation calls happen after mount, never during construction.
	 */
	readonly horizonNavigation: () => ShellInput['navigateHorizon'];
	/** The route's explicit Level navigation, wired after the camera exists. */
	readonly levelNavigation: () => { readonly navigate: (levelId: string) => void } | null;
};

export function wireStageShellState(input: StageShellStateWiring) {
	return createStageShellState({
		session: input.session,
		facade: input.facade,
		evaluation: input.evaluation,
		rect: input.rect,
		measure: input.measure,
		previewing: input.previewing,
		lens: input.lens,
		selection: input.selection,
		finishes: input.finishes,
		navigateHorizon: (target, kind) => input.horizonNavigation()?.(target, kind),
		navigateLevel: (levelId) => input.levelNavigation()?.navigate(levelId),
		onPaintedOne: (target) => {
			// A Paint click selects what it painted and opens that Finish; Paint stays
			// armed. The stroke's hit names the pre-write revision, so the subject is
			// selected by id against the source the write just installed.
			input.selectSource(target.entityId ?? target.hit.sourceId);
			const surface = target.assignmentSurfaces[0] ?? target.surface;
			if (target.entityId !== null)
				input.finishes()?.card.requestOpen({ kind: 'entity', entityId: target.entityId });
			else if (surface !== null) input.finishes()?.card.requestOpen({ kind: 'surface', surface });
		},
	});
}
