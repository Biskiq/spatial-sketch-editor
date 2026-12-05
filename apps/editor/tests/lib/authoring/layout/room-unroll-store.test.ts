/**
 * T1 R — the Room Unroll session.
 *
 * The session is display state only: it holds the built strip, rebuilds it on a
 * valid accepted edit, and ends when the reading is invalidated or left. It
 * never captures, fits or restores the camera — entering and Put back must
 * leave every standpoint where the creator put it.
 */
import { describe, expect, it, vi } from 'vitest';

import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';

import { roomUnroll, roomUnrollRebuild } from '$lib/authoring/layout/room-unroll-store.svelte';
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

describe('Room Unroll rebuild decision', () => {
	it('stays idle when no session is open', () => {
		const { strip } = stripForRoom();
		const read = vi.fn(() => strip);

		expect(roomUnrollRebuild({ state: null, invalidation: { kind: 'valid' }, read })).toEqual({
			kind: 'idle',
		});
		expect(read).not.toHaveBeenCalled();
	});

	it('ends on the invalidation before reading the layout again', () => {
		const { strip } = stripForRoom();
		const state = { roomId: strip.roomId, strip };
		const read = vi.fn(() => strip);

		expect(
			roomUnrollRebuild({
				state,
				invalidation: { kind: 'invalidated', reason: 'room-removed' },
				read,
			}),
		).toEqual({ kind: 'end', reason: 'room-removed' });
		expect(
			roomUnrollRebuild({
				state,
				invalidation: { kind: 'invalidated', reason: 'document-replaced' },
				read,
			}),
		).toEqual({ kind: 'end', reason: 'document-replaced' });
		expect(read).not.toHaveBeenCalled();
	});

	it('ends when the accepted layout can no longer be read', () => {
		const { strip } = stripForRoom();
		const state = { roomId: strip.roomId, strip };
		const read = () => {
			throw new Error('the document was replaced');
		};

		expect(roomUnrollRebuild({ state, invalidation: { kind: 'valid' }, read })).toEqual({
			kind: 'end',
			reason: 'unreadable',
		});
	});

	it('ends when the rebuilt boundary is no longer a strip', () => {
		const { strip, document } = stripForRoom();
		const state = { roomId: strip.roomId, strip };
		const geometry = compileWallFirstLayoutGeometry(document).geometry;

		const decision = roomUnrollRebuild({
			state,
			invalidation: { kind: 'valid' },
			read: () =>
				buildRoomUnrollStrip({
					layout: document,
					geometry,
					roomId: 'another-room',
					baseYOf: () => 0,
				}),
		});

		expect(decision).toEqual({ kind: 'end', reason: 'not-a-strip' });
	});

	it('syncs a valid rebuilt strip and keeps the session id', () => {
		const { strip } = stripForRoom();
		const state = { roomId: strip.roomId, strip };
		const rebuilt = stripForRoom().strip;

		expect(
			roomUnrollRebuild({ state, invalidation: { kind: 'valid' }, read: () => rebuilt }),
		).toEqual({ kind: 'sync', strip: rebuilt });
	});
});
