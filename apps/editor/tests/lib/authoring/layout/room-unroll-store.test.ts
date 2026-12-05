/**
 * T1 R — the Room Unroll session.
 *
 * The session is display state only: it holds the built strip, follows a valid
 * accepted edit, and ends when the reading is invalidated or left. It never
 * captures, fits or restores the camera — entering and Put back must leave every
 * standpoint where the creator put it.
 */
import { describe, expect, it, vi } from 'vitest';

import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';

import { roomUnrollFaceFrameFor } from '$lib/authoring/adapters/layout/room-unroll-action';
import {
	applyRoomUnrollRebuild,
	roomUnroll,
	roomUnrollRebuild,
} from '$lib/authoring/layout/room-unroll-store.svelte';
import {
	buildRoomUnrollStrip,
	isRoomUnrollStrip,
	type RoomUnrollWallPanel,
} from '$lib/layout/room-unroll';

import { layoutEnclosure } from '../../../kit';

const POINTS = [
	[0, 0],
	[4, 0],
	[4, 3],
	[0, 3],
] as const;

function stripForRoom(document = layoutEnclosure(POINTS)) {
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

describe('Room Unroll session', () => {
	it('holds the built strip and answers for its own Room only', () => {
		const { strip } = stripForRoom();
		roomUnroll.clear();
		roomUnroll.enter(strip);

		expect(roomUnroll.state?.strip).toBe(strip);
		expect(roomUnroll.isActive(strip.roomId)).toBe(true);
		expect(roomUnroll.isActive('another-room')).toBe(false);
		expect(roomUnroll.isActive(null)).toBe(false);
	});

	it('keeps the session through a valid rebuild and replaces only the strip', () => {
		const { strip, document } = stripForRoom();
		// The same accepted revision rebuilt on the next layout change.
		const { strip: rebuilt } = stripForRoom(document);
		roomUnroll.enter(strip);
		roomUnroll.sync(rebuilt);

		expect(roomUnroll.state?.roomId).toBe(strip.roomId);
		expect(roomUnroll.state?.strip).toBe(rebuilt);
	});

	it('refuses a rebuild for another Room rather than stealing the session', () => {
		const { strip } = stripForRoom();
		roomUnroll.enter(strip);
		roomUnroll.sync({ ...strip, roomId: 'another-room' });

		expect(roomUnroll.state?.roomId).toBe(strip.roomId);
	});

	it('ends the reading on exit, notifying after the strip has dropped', () => {
		const { strip } = stripForRoom();
		roomUnroll.enter(strip);
		const seen: (string | undefined)[] = [];
		roomUnroll.exit(() => seen.push(roomUnroll.state?.roomId));

		expect(roomUnroll.state).toBeNull();
		expect(seen).toEqual([undefined]);
	});

	it('drops the reading on clear without notifying a caller', () => {
		const { strip } = stripForRoom();
		roomUnroll.enter(strip);
		roomUnroll.clear();

		expect(roomUnroll.state).toBeNull();
	});
});

describe('Room Unroll rebuild decision', () => {
	it('ends when the Room is gone, before reading the layout again', () => {
		const { strip } = stripForRoom();
		const read = vi.fn(() => strip);

		expect(
			roomUnrollRebuild({ state: { roomId: strip.roomId, strip }, roomIds: new Set(), read }),
		).toEqual({ kind: 'end', reason: 'room-removed' });
		expect(read).not.toHaveBeenCalled();
	});

	it('ends when the accepted layout can no longer be read', () => {
		const { strip } = stripForRoom();
		const read = () => {
			throw new Error('the document was replaced');
		};

		expect(
			roomUnrollRebuild({
				state: { roomId: strip.roomId, strip },
				roomIds: new Set([strip.roomId]),
				read,
			}),
		).toEqual({ kind: 'end', reason: 'unreadable' });
	});

	it('ends when the Space no longer builds a strip', () => {
		const { strip, document } = stripForRoom();
		const room = document.rooms[0]!;
		// The Space still exists, but its boundary was emptied: a real production
		// refusal, not a different Room id.
		const wallLess: LayoutDocumentWallFirst = {
			...document,
			rooms: [{ ...room, boundary: [], virtualEdges: [] }],
		};
		const geometry = compileWallFirstLayoutGeometry(document).geometry;

		const decision = roomUnrollRebuild({
			state: { roomId: strip.roomId, strip },
			roomIds: new Set([strip.roomId]),
			read: () =>
				buildRoomUnrollStrip({
					layout: wallLess,
					geometry,
					roomId: strip.roomId,
					baseYOf: () => 0,
				}),
		});

		expect(decision).toEqual({ kind: 'end', reason: 'not-a-strip' });
	});

	it('syncs a valid rebuilt strip and keeps the session id', () => {
		const { strip, document } = stripForRoom();
		const rebuilt = stripForRoom(document).strip;

		expect(
			roomUnrollRebuild({
				state: { roomId: strip.roomId, strip },
				roomIds: new Set([strip.roomId]),
				read: () => rebuilt,
			}),
		).toEqual({ kind: 'sync', strip: rebuilt });
	});
});

describe('Room Unroll rebuild application', () => {
	it('applies a sync and ends the session on an end decision', () => {
		const { strip, document } = stripForRoom();
		const rebuilt = stripForRoom(document).strip;
		roomUnroll.enter(strip);

		applyRoomUnrollRebuild({ kind: 'sync', strip: rebuilt });
		expect(roomUnroll.state?.strip).toBe(rebuilt);

		applyRoomUnrollRebuild({ kind: 'end', reason: 'not-a-strip' });
		expect(roomUnroll.state).toBeNull();
	});
});

describe('Room Unroll Face frame', () => {
	it('frames the selected Wall on the live strip, never its canonical place', () => {
		const { strip } = stripForRoom();
		roomUnroll.clear();
		expect(roomUnrollFaceFrameFor('whatever', '3d')).toBeNull();

		roomUnroll.enter(strip);
		const panel = strip.panels.find(
			(candidate): candidate is RoomUnrollWallPanel => candidate.kind === 'wall',
		)!;
		const frame = roomUnrollFaceFrameFor(panel.wallId, '3d');
		expect(frame).not.toBeNull();
		// The eye reads the band from the Room side, at `+lateral`, and `look` runs
		// eye -> face, so it is the negative lateral.
		expect(frame!.look).toEqual([-strip.frame.lateral[0], 0, -strip.frame.lateral[1]]);
		// The frame follows the developed panel along the band, not the hidden
		// canonical Wall's own place.
		const along = (point: readonly [number, number, number]) =>
			point[0] * strip.frame.direction[0] + point[2] * strip.frame.direction[1];
		expect((along(frame!.bounds.min) + along(frame!.bounds.max)) / 2).toBeCloseTo(
			panel.stripStart + panel.lengthMeters / 2,
			6,
		);
		expect(roomUnrollFaceFrameFor('another-wall', '3d')).toBeNull();
		// Plan draws no strip, so Face keeps the canonical Wall's place there.
		expect(roomUnrollFaceFrameFor(panel.wallId, 'plan')).toBeNull();
		roomUnroll.clear();
	});
});
