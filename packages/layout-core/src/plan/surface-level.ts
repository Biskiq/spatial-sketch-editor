/**
 * The authored Level a Layout surface belongs to.
 *
 * A Wall names its Level directly; a Room's and an Opening's Level are derived
 * from their owning Walls (the document gate keeps one Level per Room boundary);
 * a Region names its own. This is the reader a qualification check uses, so a
 * surface target can never be accepted on another Level's location.
 */
import type { LayoutDocumentWallFirst } from '../wall/types';
import { roomLevelOf } from '../wall/junction-ownership';
import type { LayoutSurfaceRef } from './surface-reference';

export function surfaceLevelId(
	layout: LayoutDocumentWallFirst,
	surface: LayoutSurfaceRef,
): string | null {
	switch (surface.kind) {
		case 'wall-side':
			return layout.walls.find((wall) => wall.id === surface.wallId)?.levelId ?? null;
		case 'room-floor':
		case 'room-lid': {
			const room = layout.rooms.find((candidate) => candidate.id === surface.roomId);
			if (room === undefined) return null;
			const wallLevelById = new Map(layout.walls.map((wall) => [wall.id, wall.levelId] as const));
			const regionLevelById = new Map(
				layout.regions.map((region) => [region.id, region.levelId] as const),
			);
			return roomLevelOf(room, wallLevelById, regionLevelById) ?? null;
		}
		case 'region-face':
			return layout.regions.find((region) => region.id === surface.regionId)?.levelId ?? null;
	}
}
