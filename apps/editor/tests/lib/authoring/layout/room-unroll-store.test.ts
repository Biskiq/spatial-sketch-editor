/**
 * T1 R — the Room Unroll session.
 *
 * The session is display state only: it holds the built strip, rebuilds it on a
 * valid accepted edit, and ends when the reading is invalidated or left. It
 * never captures, fits or restores the camera — entering and Put back must
 * leave every standpoint where the creator put it.
 */
import { describe, expect, it } from 'vitest';

import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';

import { roomUnroll } from '$lib/authoring/layout/room-unroll-store.svelte';
import { buildRoomUnrollStrip, isRoomUnrollStrip } from '$lib/layout/room-unroll';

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
		expect(roomUnroll.invalidation({ roomIds: new Set([strip.roomId]) })).toEqual({
			kind: 'valid',
		});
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

	it('ends the reading when its Room disappears or the document is replaced', () => {
		const { strip } = stripForRoom();
		roomUnroll.enter(strip);

		expect(roomUnroll.invalidation({ roomIds: new Set(['another-room']) })).toEqual({
			kind: 'invalidated',
			reason: 'room-removed',
		});
		expect(
			roomUnroll.invalidation({ roomIds: new Set([strip.roomId]), documentReplaced: true }),
		).toEqual({ kind: 'invalidated', reason: 'document-replaced' });
	});

	it('reports a valid reading once nothing is open', () => {
		roomUnroll.clear();
		expect(roomUnroll.invalidation({ roomIds: new Set() })).toEqual({ kind: 'valid' });
	});
});
