/**
 * T1 R — the Room Unroll session.
 *
 * The session is display state: it captures the standpoint entry starts from,
 * performs exactly one bounded fit, and restores the entry through the one
 * camera port only when the Wall's own return rule says the creator has not
 * navigated since. It never writes the document or enters history.
 */
import { describe, expect, it, vi } from 'vitest';

import type { InspectionPose, ViewportCameraState, ViewportReading } from '@portfolio/camera-core/viewport';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';

import { roomUnroll, type RoomUnrollCameraPort, type RoomUnrollEntry } from '$lib/authoring/layout/room-unroll-store.svelte';
import { buildRoomUnrollStrip, isRoomUnrollStrip } from '$lib/layout/room-unroll';
import { roomUnrollBounds } from '$lib/layout/room-unroll-pick';

import { layoutEnclosure } from '../../../kit';

const POINTS = [
	[0, 0],
	[4, 0],
	[4, 3],
	[0, 3],
] as const;

function pose(target: [number, number, number], azimuthRadians = 0.4): InspectionPose {
	return {
		target,
		azimuthRadians,
		elevationRadians: 0.3,
		targetPlaneHeightMeters: 12,
	};
}

function cameraState(
	target: [number, number, number],
	reading: ViewportReading = '3d',
	azimuthRadians = 0.4,
): ViewportCameraState {
	return {
		outputId: 'stage',
		sessionEpoch: 'session',
		sourceRevision: 'revision',
		reading,
		pose: pose(target, azimuthRadians),
		lastReadingElevationRadians: 0.3,
		sceneRadiusMeters: 10,
		displayGroundYMeters: null,
		minimumGroundReachMeters: undefined,
		transition: null,
	};
}

function stripForRoom() {
	const document = layoutEnclosure(POINTS);
	const geometry = compileWallFirstLayoutGeometry(document).geometry;
	const built = buildRoomUnrollStrip({
		layout: document,
		geometry,
		roomId: document.rooms[0]!.id,
		baseYOf: () => 0,
	});
	if (!isRoomUnrollStrip(built)) throw new Error(built.message);
	return { strip: built, document };
}

type Calls = {
	standpoint: number;
	fit: number;
	returnTo: (RoomUnrollEntry | null)[];
};

function port(
	options: {
		readonly standpoint?: ViewportCameraState | null;
		readonly settled?: ViewportCameraState | null;
		readonly current?: ViewportCameraState | null;
	} = {},
): { port: RoomUnrollCameraPort; calls: Calls } {
	const calls: Calls = { standpoint: 0, fit: 0, returnTo: [] };
	const port: RoomUnrollCameraPort = {
		// Entry reads the standpoint it starts from; Put back reads where the
		// creator is now. The live port answers with the session's current state.
		standpoint: () => {
			calls.standpoint += 1;
			return calls.standpoint === 1
				? (options.standpoint ?? null)
				: (options.current ?? options.standpoint ?? null);
		},
		fit: () => {
			calls.fit += 1;
			return options.settled ?? null;
		},
		returnTo: (entry) => {
			calls.returnTo.push(entry);
			return true;
		},
	};
	return { port, calls };
}

describe('T1 R — Room Unroll session', () => {
	it('enters without a camera port and holds only the strip', () => {
		const { strip } = stripForRoom();
		roomUnroll.enter(strip);
		const state = roomUnroll.state!;
		expect(state.roomId).toBe(strip.roomId);
		expect(state.strip).toBe(strip);
		expect(state.entryAdjusted).toBe(false);
		expect(state.settled).toBeNull();
		expect(roomUnroll.isActive(strip.roomId)).toBe(true);
		expect(roomUnroll.isActive(null)).toBe(false);
		roomUnroll.exit();
		expect(roomUnroll.state).toBeNull();
	});

	it('performs one bounded fit and captures the exact entry standpoint', () => {
		const { strip } = stripForRoom();
		const entry = cameraState([1, 1, 1], 'plan');
		const settled = cameraState([2, 2, 2]);
		const { port: cameraPort, calls } = port({ standpoint: entry, settled });
		roomUnroll.setCameraPort(cameraPort);
		roomUnroll.enter(strip);
		expect(calls.fit).toBe(1);
		const state = roomUnroll.state!;
		expect(state.entryAdjusted).toBe(true);
		expect(state.entry).toEqual({ pose: entry.pose, reading: entry.reading });
		expect(state.settled).toEqual({ pose: settled.pose, reading: settled.reading });
		roomUnroll.exit();
	});

	it('fits the strip bounds, not the Room', () => {
		const { strip } = stripForRoom();
		const bounds = roomUnrollBounds(strip);
		const fit = vi.fn(() => null);
		roomUnroll.setCameraPort({
			standpoint: () => cameraState([0, 1, 0]),
			fit,
			returnTo: () => true,
		});
		roomUnroll.enter(strip);
		expect(fit).toHaveBeenCalledTimes(1);
		expect(fit).toHaveBeenCalledWith(bounds);
		expect(roomUnroll.state!.entryAdjusted).toBe(false);
		roomUnroll.exit();
	});

	it('restores the entry exactly when the creator has not navigated', () => {
		const { strip } = stripForRoom();
		const entry = cameraState([1, 1, 1]);
		const settled = cameraState([2, 2, 2]);
		const { port: cameraPort, calls } = port({
			standpoint: entry,
			settled,
			current: settled,
		});
		roomUnroll.setCameraPort(cameraPort);
		roomUnroll.enter(strip);
		roomUnroll.exit();
		expect(calls.returnTo).toHaveLength(1);
		expect(calls.returnTo[0]).toEqual({ pose: entry.pose, reading: entry.reading });
	});

	it('leaves a navigated standpoint alone', () => {
		const { strip } = stripForRoom();
		const entry = cameraState([1, 1, 1]);
		const settled = cameraState([2, 2, 2]);
		const navigated = cameraState([9, 9, 9], '3d', 1.2);
		const { port: cameraPort, calls } = port({
			standpoint: entry,
			settled,
			current: navigated,
		});
		roomUnroll.setCameraPort(cameraPort);
		roomUnroll.enter(strip);
		roomUnroll.exit();
		expect(calls.returnTo).toHaveLength(0);
	});

	it('does not restore when entry never adjusted the standpoint', () => {
		const { strip } = stripForRoom();
		const unchanged = cameraState([1, 1, 1]);
		const { port: cameraPort, calls } = port({
			standpoint: unchanged,
			settled: null,
			current: unchanged,
		});
		roomUnroll.setCameraPort(cameraPort);
		roomUnroll.enter(strip);
		roomUnroll.exit();
		expect(calls.returnTo).toHaveLength(0);
	});

	it('keeps the session and its entry across an accepted rebuild', () => {
		const { strip } = stripForRoom();
		roomUnroll.enter(strip);
		const entry = roomUnroll.state!.entry;
		const rebuilt = { ...strip, lengthMeters: strip.lengthMeters + 1 };
		roomUnroll.sync(rebuilt);
		expect(roomUnroll.state!.strip).toBe(rebuilt);
		expect(roomUnroll.state!.entry).toBe(entry);
		// Another Space never hijacks a live session.
		roomUnroll.sync({ ...strip, roomId: 'other' });
		expect(roomUnroll.state!.strip).toBe(rebuilt);
		roomUnroll.exit();
	});

	it('reports invalidation without guessing a neighbour', () => {
		const { strip } = stripForRoom();
		expect(roomUnroll.invalidation({ roomIds: new Set() })).toEqual({ kind: 'valid' });
		roomUnroll.enter(strip);
		expect(roomUnroll.invalidation({ roomIds: new Set([strip.roomId]) })).toEqual({ kind: 'valid' });
		expect(roomUnroll.invalidation({ roomIds: new Set(), documentReplaced: true })).toEqual({
			kind: 'invalidated',
			reason: 'document-replaced',
		});
		expect(roomUnroll.invalidation({ roomIds: new Set() })).toEqual({
			kind: 'invalidated',
			reason: 'room-removed',
		});
		roomUnroll.exit();
		roomUnroll.setCameraPort(null);
	});
});
