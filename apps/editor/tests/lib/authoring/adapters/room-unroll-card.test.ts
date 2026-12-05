/**
 * T1 R — the Card's one Room Unroll action.
 *
 * The Room Card starts the strip on the first boundary Wall; the Wall Card
 * starts it on the Wall the creator was reading. Both are the same action, and
 * its label is the live session state.
 */
import { describe, expect, it } from 'vitest';

import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';

import { roomBoundingWall, roomUnrollCardAction } from '$lib/authoring/adapters/layout/room-unroll-action';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { roomUnroll } from '$lib/authoring/layout/room-unroll-store.svelte';
import { buildRoomUnrollStrip, isRoomUnrollStrip } from '$lib/layout/room-unroll';

import { layoutEnclosure } from '../../../kit';

const POINTS = [
	[0, 0],
	[4, 0],
	[4, 3],
	[0, 3],
] as const;

// The action's label is built without touching the Stage; `run` is exercised
// through the live Stage in the browser pass and through the strip tests.
const services = {
	stage: {
		notifySurfaceChange: () => undefined,
		snapshot: () => ({}),
	},
} as unknown as StageAdapterServices;

describe('T1 R — Room Unroll Card action', () => {
	it('names the first Room that references the Wall, and nothing else', () => {
		const document = layoutEnclosure(POINTS);
		const room = document.rooms[0]!;
		for (const ref of room.boundary.slice(0, 2)) {
			expect(roomBoundingWall({ document, wallId: ref.wallId })).toEqual({
				id: room.id,
				name: room.name,
			});
		}
		expect(roomBoundingWall({ document, wallId: 'not-a-wall' })).toBeNull();
	});

	it('offers Unroll the room, then Put back while the strip is open', () => {
		const document = layoutEnclosure(POINTS);
		const room = document.rooms[0]!;
		const built = buildRoomUnrollStrip({
			layout: document,
			geometry: compileWallFirstLayoutGeometry(document).geometry,
			roomId: room.id,
			baseYOf: () => 0,
		});
		if (!isRoomUnrollStrip(built)) throw new Error(built.message);
		const action = roomUnrollCardAction({
			services,
			roomId: room.id,
			roomName: room.name,
			startWallId: null,
		});
		expect(action.id).toBe('layout-room-unroll');
		expect(action.label).toBe('Unroll the room');
		expect(action.detail).toContain(room.name);
		expect(action.detail).toContain('Nothing in the document changes');
		expect(action.destructive).toBeUndefined();
		roomUnroll.enter(built);
		const active = roomUnrollCardAction({
			services,
			roomId: room.id,
			roomName: room.name,
			startWallId: null,
		});
		expect(active.label).toBe('Put back');
		expect(active.detail).toContain('returns to the view Unroll started from');
		roomUnroll.exit();
		roomUnroll.setCameraPort(null);
	});

	it('offers nothing for a Space whose Walls do not bound it', () => {
		const document = layoutEnclosure(POINTS);
		const room = document.rooms[0]!;
		// A Wall the Room does not reference has no Room to start.
		const wallId = document.walls.find(
			(wall) => !room.boundary.some((ref) => ref.wallId === wall.id),
		)?.id;
		if (wallId === undefined) return;
		expect(roomBoundingWall({ document, wallId })).toBeNull();
	});
});
