/**
 * **Unroll the room**: the Room's own Card action.
 *
 * A reading, not an edit: it builds the strip from the accepted revision and
 * opens the session, or puts the live one away. Nothing here writes the
 * document, history, Save or the Camera; the route's camera port owns the one
 * entry fit and the exact return.
 *
 * The start Wall is the one the creator already selected when they came from a
 * Wall, and the first boundary Wall otherwise. That is the approved ordering
 * rule, and it is the same call either way.
 */
import {
	buildRoomUnrollStrip,
	isRoomUnrollStrip,
	type RoomUnrollBuild,
} from '$lib/layout/room-unroll';
import { roomUnroll } from '$lib/authoring/layout/room-unroll-store.svelte';
import { stageLayout, wallBaseY } from '$lib/authoring/stage/stage-adapter-host';
import type {
	StageAdapterServices,
	StageCardAction,
} from '$lib/authoring/stage/stage-adapter-host';

/**
 * The one Room Unroll action, shared by the Room Card and the Wall Card.
 *
 * `startWallId` is the Wall the strip begins on: a Wall's own Card passes
 * itself; a Room's Card passes `null`, which is the first boundary Wall.
 */
export function roomUnrollCardAction(input: {
	readonly services: StageAdapterServices;
	readonly roomId: string;
	readonly roomName: string;
	readonly startWallId: string | null;
}): StageCardAction {
	const active = roomUnroll.isActive(input.roomId);
	return {
		id: 'layout-room-unroll',
		label: active ? 'Put back' : 'Unroll the room',
		detail: active
			? `Folds ${input.roomName}'s strip away. The view stays exactly where it is; frame a Wall from the Face actions when you want a new one.`
			: `Shows ${input.roomName}'s Walls as one developed strip, Room side showing. Open sides read as labelled gaps. Nothing in the document changes.`,
		run: async () => {
			if (roomUnroll.isActive(input.roomId)) {
				// One notification, after the strip has dropped.
				roomUnroll.exit(() => input.services.stage.notifySurfaceChange());
				return { kind: 'accepted' };
			}
			const snapshot = input.services.stage.snapshot();
			let document: ReturnType<typeof stageLayout>;
			try {
				document = stageLayout(snapshot);
			} catch {
				return { kind: 'refused', message: 'That Space is no longer in the project.' };
			}
			const built: RoomUnrollBuild = buildRoomUnrollStrip({
				layout: document,
				geometry: snapshot.domain.geometry,
				roomId: input.roomId,
				startWallId: input.startWallId,
				baseYOf: (wallId) => wallBaseY(snapshot.domain, wallId),
			});
			if (!isRoomUnrollStrip(built)) return { kind: 'refused', message: built.message };
			roomUnroll.enter(built);
			input.services.stage.notifySurfaceChange();
			return { kind: 'accepted' };
		},
	};
}

/** The first Room whose boundary references this Wall, in document order. */
export function roomBoundingWall(input: {
	readonly document: ReturnType<typeof stageLayout>;
	readonly wallId: string;
}): { readonly id: string; readonly name: string } | null {
	for (const room of input.document.rooms) {
		if (room.boundary.some((ref) => ref.wallId === input.wallId)) {
			return { id: room.id, name: room.name };
		}
	}
	return null;
}
