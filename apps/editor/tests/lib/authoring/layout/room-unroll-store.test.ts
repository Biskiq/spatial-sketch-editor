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
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';

import {
	applyRoomUnrollRebuild,
	roomUnroll,
	roomUnrollRebuild,
} from '$lib/authoring/layout/room-unroll-store.svelte';
import { buildRoomUnrollStrip, isRoomUnrollStrip } from '$lib/layout/room-unroll';

import { pressRoomUnroll } from '$lib/authoring/stage/route/room-unroll-press';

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
		const wallLess: LayoutDocumentFields = {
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

describe('Room Unroll press routing', () => {
	it('passes the press through when no strip is open', () => {
		roomUnroll.clear();
		const select = vi.fn();
		const refuse = vi.fn();

		const handled = pressRoomUnroll(
			{ selectSubject: select, press: { refuse } },
			{} as PointerEvent,
			{} as never,
		);

		expect(handled).toBe(false);
		expect(select).not.toHaveBeenCalled();
		expect(refuse).not.toHaveBeenCalled();
	});

	it('passes the press through in Plan, where the strip draws nothing', () => {
		// The reading survives a 2D/3D switch, so a live strip can exist behind a
		// Plan frame. An invisible band must never take the Plan's pick.
		roomUnroll.enter({ roomId: 'room', strip: { panels: [] } } as never);
		const select = vi.fn();
		const refuse = vi.fn();

		const handled = pressRoomUnroll(
			{ selectSubject: select, press: { refuse } },
			{} as PointerEvent,
			{ settledReading: 'plan' } as never,
		);

		expect(handled).toBe(false);
		expect(select).not.toHaveBeenCalled();
		expect(refuse).not.toHaveBeenCalled();
		roomUnroll.clear();
	});
});
