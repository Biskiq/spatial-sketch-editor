/**
 * The one live **Room Unroll** reading.
 *
 * A session reading, exactly like the Wall's: it holds the built strip and
 * nothing else. It never holds a pose, never asks the Camera for an intent and
 * never touches the document, history or Save; entering and leaving change no
 * camera standpoint, and framing stays an explicit action through the Stage's
 * own viewing intents. Preview and a release never see it.
 *
 * The route rebuilds it on an accepted revision ({@link sync}) and ends it when
 * the Space disappears or its boundary stops composing — a refusal always ends
 * the reading rather than leaving the last strip pickable.
 */
import {
	isRoomUnrollStrip,
	type RoomUnrollBuild,
	type RoomUnrollStrip,
} from '$lib/layout/room-unroll';
import { wallUnfold } from './wall-unfold-store.svelte';

export type RoomUnrollState = {
	readonly roomId: string;
	readonly strip: RoomUnrollStrip;
};

export type RoomUnrollInvalidation =
	| { readonly kind: 'valid' }
	| { readonly kind: 'invalidated'; readonly reason: 'room-removed' | 'document-replaced' };

export type RoomUnrollRebuild =
	| { readonly kind: 'idle' }
	| { readonly kind: 'sync'; readonly strip: RoomUnrollStrip }
	| {
			readonly kind: 'end';
			readonly reason: 'room-removed' | 'document-replaced' | 'unreadable' | 'not-a-strip';
	  };

/**
 * The whole rebuild decision, pure and outside the effect: an open session either
 * follows the accepted revision or ends. A Room that disappeared, a replaced
 * document, a layout that cannot be read and a build that is no longer a strip
 * all end it, so no caller can keep the last accepted strip pickable; a valid
 * build syncs the session and keeps it.
 */
export function roomUnrollRebuild(input: {
	readonly state: RoomUnrollState | null;
	readonly invalidation: RoomUnrollInvalidation;
	readonly read: () => RoomUnrollBuild;
}): RoomUnrollRebuild {
	if (input.state === null) return { kind: 'idle' };
	if (input.invalidation.kind === 'invalidated') {
		return { kind: 'end', reason: input.invalidation.reason };
	}
	let built: RoomUnrollBuild;
	try {
		built = input.read();
	} catch {
		return { kind: 'end', reason: 'unreadable' };
	}
	if (!isRoomUnrollStrip(built)) return { kind: 'end', reason: 'not-a-strip' };
	return { kind: 'sync', strip: built };
}

class RoomUnrollStore {
	state = $state<RoomUnrollState | null>(null);

	isActive(roomId: string | null | undefined): boolean {
		return roomId !== null && roomId !== undefined && this.state?.roomId === roomId;
	}

	/**
	 * Enter one Room's strip. Entering a Room ends a Wall Unroll: the two
	 * readings replace the same wall bodies and cannot both be addressed.
	 */
	enter(strip: RoomUnrollStrip): void {
		if (wallUnfold.state !== null) wallUnfold.exit();
		this.state = { roomId: strip.roomId, strip };
	}

	/** Rebuild the strip after an accepted edit; the session stands. */
	sync(strip: RoomUnrollStrip): void {
		if (this.state === null || this.state.roomId !== strip.roomId) return;
		this.state = { ...this.state, strip };
	}

	/**
	 * Drop the reading without touching the Camera: the shell is leaving the
	 * Stage, or another reading has taken the surface.
	 */
	clear(): void {
		this.state = null;
	}

	/**
	 * End the reading. `onSettled` runs once the state is gone, so a caller that
	 * must re-read a Stage contribution notifies after the strip has dropped.
	 */
	exit(onSettled?: () => void): void {
		this.state = null;
		onSettled?.();
	}

	/** Whether the subject still exists, without guessing a neighbour. */
	invalidation(input: {
		readonly roomIds: ReadonlySet<string>;
		readonly documentReplaced?: boolean;
	}): RoomUnrollInvalidation {
		if (this.state === null) return { kind: 'valid' };
		if (input.documentReplaced === true)
			return { kind: 'invalidated', reason: 'document-replaced' };
		if (!input.roomIds.has(this.state.roomId))
			return { kind: 'invalidated', reason: 'room-removed' };
		return { kind: 'valid' };
	}
}

export const roomUnroll = new RoomUnrollStore();
