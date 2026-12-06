/**
 * Lift on a Space's Card (V1b): a reading of the overhead, never an edit.
 */
import { interiorLift } from '$lib/authoring/layout/interior-lift-store.svelte';
import type {
	StageAdapterServices,
	StageCardAction,
} from '$lib/authoring/stage/stage-adapter-host';

/**
 * Lift is a **reading, not an edit**.
 *
 * The action changes only the shell's temporary scope: no document value, no
 * history entry, no Camera intent. It is a Room action because a generated lid
 * has no subject of its own and is selected through its Room. Running it while
 * Lift is on with another scope narrows to this Space; while it is off, it
 * starts here. The label follows the live scope, so the same button offers the
 * way back.
 */
export function roomLiftAction(
	services: StageAdapterServices,
	roomId: string,
	roomName: string,
): StageCardAction {
	const scope = interiorLift.reading?.scope ?? null;
	const liftedHere = scope?.kind === 'space' && scope.roomId === roomId;
	return {
		id: 'layout-room-lift',
		label: liftedHere ? 'Put back' : 'Lift',
		detail: liftedHere
			? `Puts ${roomName}'s overhead back. Nothing in the document changes.`
			: `Lifts ${roomName}'s overhead to read inside. Nothing in the document changes.`,
		run: async () => {
			if (liftedHere) interiorLift.putBack();
			else interiorLift.lift({ kind: 'space', roomId });
			services.stage.notifySurfaceChange();
			return { kind: 'accepted' };
		},
	};
}
