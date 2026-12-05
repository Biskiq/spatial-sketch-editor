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
import type { RoomUnrollStrip } from '$lib/layout/room-unroll';
import { wallUnfold } from './wall-unfold-store.svelte';

export type RoomUnrollState = {
	readonly roomId: string;
	readonly strip: RoomUnrollStrip;
};

export type RoomUnrollInvalidation =
	| { readonly kind: 'valid' }
	| { readonly kind: 'invalidated'; readonly reason: 'room-removed' | 'document-replaced' };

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
