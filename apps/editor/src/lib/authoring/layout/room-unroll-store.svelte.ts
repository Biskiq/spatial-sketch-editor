/**
 * The one live **Room Unroll** reading.
 *
 * A session reading, exactly like the Wall's: it holds the built strip, the
 * exact standpoint entry started from, the settled standpoint the entry fit
 * produced and whether that fit happened. It never holds a pose computation,
 * never touches the document, history or Save, and is never seen by Preview or
 * a release.
 *
 * **Entry is one bounded `fit`** on the strip, because the strip is longer than
 * the Room and would otherwise open out of frame. **Put back** restores the
 * entry exactly when the creator has not navigated since: the rule is the Wall's
 * own `wallUnfoldShouldReturn`, not a second one.
 *
 * The route installs the camera port, so this store never reaches the Camera
 * authority and never invents a transition time.
 */
import type {
	InspectionPose,
	ViewportReading,
	ViewportCameraState,
} from '@portfolio/camera-core/viewport';

import { wallUnfoldShouldReturn } from '$lib/layout/wall-unfold';
import type { RoomUnrollStrip } from '$lib/layout/room-unroll';
import { roomUnrollBounds } from '$lib/layout/room-unroll-pick';
import { wallUnfold } from './wall-unfold-store.svelte';

export type RoomUnrollEntry = {
	readonly pose: InspectionPose;
	readonly reading: ViewportReading;
};

export type RoomUnrollCameraRequest =
	| {
			readonly kind: 'fit';
			readonly bounds: {
				readonly min: [number, number, number];
				readonly max: [number, number, number];
			};
	  }
	| {
			readonly kind: 'return';
			readonly pose: InspectionPose;
			readonly reading: ViewportReading;
			readonly entryAdjusted: boolean;
			readonly settled: RoomUnrollEntry | null;
	  };

export type RoomUnrollCameraPort = {
	/** Capture the settled standpoint entry starts from. */
	standpoint(): ViewportCameraState | null;
	/** One bounded fit; the accepted settled state, or `null` when refused. */
	fit(bounds: {
		readonly min: [number, number, number];
		readonly max: [number, number, number];
	}): RoomUnrollCameraState | null;
	/** Restore a captured standpoint through the one camera session. */
	returnTo(entry: RoomUnrollEntry): boolean;
};

type RoomUnrollCameraState = {
	readonly pose: InspectionPose;
	readonly reading: ViewportReading;
};

export type RoomUnrollState = {
	readonly roomId: string;
	readonly strip: RoomUnrollStrip;
	readonly entry: RoomUnrollEntry;
	/** Whether entry asked for the bounded fit the reading depends on. */
	readonly entryAdjusted: boolean;
	/** The settled standpoint the entry fit produced, or `null` when it made none. */
	readonly settled: RoomUnrollEntry | null;
};

export type RoomUnrollInvalidation =
	| { readonly kind: 'valid' }
	| { readonly kind: 'invalidated'; readonly reason: 'room-removed' | 'document-replaced' };

class RoomUnrollStore {
	state = $state<RoomUnrollState | null>(null);
	#port: RoomUnrollCameraPort | null = null;

	setCameraPort(port: RoomUnrollCameraPort | null): void {
		this.#port = port;
	}

	isActive(roomId: string | null | undefined): boolean {
		return roomId !== null && roomId !== undefined && this.state?.roomId === roomId;
	}

	/**
	 * Enter one Room's strip. Entering a Room ends a Wall Unroll: the two
	 * readings replace the same wall bodies and cannot both be addressed.
	 */
	enter(strip: RoomUnrollStrip): void {
		if (wallUnfold.state !== null) wallUnfold.exit();
		const port = this.#port;
		const standpoint = port?.standpoint() ?? null;
		const bounds = roomUnrollBounds(strip);
		const fitted = port === null ? null : port.fit(bounds);
		// The session stores the standpoint, not the port's wider camera state.
		const settled = fitted === null ? null : { pose: fitted.pose, reading: fitted.reading };
		const fallback: RoomUnrollEntry = {
			pose: {
				target: [
					(bounds.min[0] + bounds.max[0]) / 2,
					(bounds.min[1] + bounds.max[1]) / 2,
					(bounds.min[2] + bounds.max[2]) / 2,
				],
				azimuthRadians: 0,
				elevationRadians: Math.PI / 4,
				targetPlaneHeightMeters: 12,
			},
			reading: '3d',
		};
		this.state = {
			roomId: strip.roomId,
			strip,
			entry:
				standpoint === null ? fallback : { pose: standpoint.pose, reading: standpoint.reading },
			entryAdjusted: settled !== null,
			settled,
		};
	}

	/** Rebuild the strip after an accepted edit; the session and its entry stand. */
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
	 * must re-read a Stage contribution notifies after the sheet has dropped.
	 */
	exit(onSettled?: () => void): void {
		const state = this.state;
		this.state = null;
		if (state !== null) this.#requestReturn(state);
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

	#requestReturn(state: RoomUnrollState): void {
		const port = this.#port;
		if (port === null) return;
		const current = port.standpoint();
		if (current === null) return;
		if (
			!wallUnfoldShouldReturn({
				entryAdjusted: state.entryAdjusted,
				settled: state.settled,
				current: { pose: current.pose, reading: current.reading },
			})
		)
			return;
		port.returnTo(state.entry);
	}
}

export const roomUnroll = new RoomUnrollStore();
