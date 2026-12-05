/**
 * SP3 · compile of a floor-backed Space (plan §6).
 *
 * A floor-backed Space has no Walls: its outline is its floor Region's
 * footprint, its floor is that Region's top, and it has no lid. Its compiler
 * source is built here from the Region, never through the Wall composer, and
 * compiled by the shared Room core with the Room's floor lifted to the
 * Region's top. Every footprint segment is a non-Wall segment, so the core
 * emits no Walls, Openings or Wall bounds; the Space states no open sides, so
 * the open-side reading is removed.
 */
import type { LayoutDocumentWallFirst, LayoutRegion, LayoutWallFirstRoom } from '../wall/types';
import type { SampleableSegment, SampledSegment } from './curve';
import type { QueryGeometryBuilder } from './queries';
import type { WallFirstRoomSourceMaps } from './room-objects';
import { buildWallFirstRoomSource, compileRoom } from './rooms';
import type {
	CompiledRoom,
	CompilerFloorSource,
	CompilerRoomSource,
	LayoutGeometryIssue,
} from './types';

/** Stable, non-Wall segment id for one footprint edge of a floor-backed Space. */
export function floorBackedSegmentId(roomId: string, index: number): string {
	return `#floor:${roomId}:${index}`;
}

function floorRegionOf(
	document: Pick<LayoutDocumentWallFirst, 'regions'>,
	room: LayoutWallFirstRoom,
): LayoutRegion | undefined {
	if (room.floorRegionId === undefined) return undefined;
	return document.regions.find((region) => region.id === room.floorRegionId);
}

/**
 * The authored input of a floor-backed Space beyond its own record: its floor
 * Region. Part of the compile retention key, so a footprint or elevation edit
 * recompiles exactly that Space. `undefined` for a walled Space.
 */
export function floorBackedRetentionInput(
	document: Pick<LayoutDocumentWallFirst, 'regions'>,
	room: LayoutWallFirstRoom,
): LayoutRegion | null | undefined {
	if (room.floorRegionId === undefined) return undefined;
	return floorRegionOf(document, room) ?? null;
}

/**
 * One Room's compiler source, for either kind. A walled Space goes through the
 * Wall composer unchanged; a floor-backed Space is built from its Region.
 */
export function buildRoomSource(
	document: LayoutDocumentWallFirst,
	room: LayoutWallFirstRoom,
	maps: WallFirstRoomSourceMaps,
): { source: CompilerRoomSource } | { issue: LayoutGeometryIssue } {
	if (room.floorRegionId === undefined) return buildWallFirstRoomSource(document, room, maps);
	const region = floorRegionOf(document, room);
	if (!region) {
		return {
			issue: {
				path: `rooms.${room.id}.floorRegionId`,
				code: 'missing_reference',
				message: `Space '${room.id}' follows unknown Region '${room.floorRegionId}'`,
				targetId: room.id,
			},
		};
	}
	const points = region.footprint.points;
	const segments: SampleableSegment[] = points.map((start, index) => ({
		id: floorBackedSegmentId(room.id, index),
		kind: 'line',
		start: [start[0], start[1]],
		end: [points[(index + 1) % points.length]![0], points[(index + 1) % points.length]![1]],
	}));
	const floorElevation = document.levels[0]!.elevation + region.elevation;
	return {
		source: {
			room: {
				id: room.id,
				wallThickness: maps.defaultWallThickness,
				overhead: 'open-to-sky',
			},
			boundary: { closed: true, segments },
			openings: [],
			virtualSegmentIds: segments.map((segment) => segment.id),
			ceilingElevation: floorElevation,
			floorRegionId: region.id,
			baseOffset: region.elevation,
		},
	};
}

/**
 * Compile one Room source. A floor-backed source compiles on its Level's Floor
 * lifted to the Region's top, so its floor ring, bounds and query records sit
 * at that height; its compiled identity keeps the Level's Floor id.
 */
export function compileRoomSource(
	roomSource: CompilerRoomSource,
	floor: CompilerFloorSource,
	sampledSegments: SampledSegment[],
	queryBuilder: QueryGeometryBuilder,
	recordMode: 'room' | 'physical-wall',
): CompiledRoom {
	if (roomSource.floorRegionId === undefined) {
		return compileRoom(roomSource, floor, sampledSegments, queryBuilder, recordMode);
	}
	const lifted = {
		...floor,
		elevation: roomSourceFloorElevation(roomSource, floor),
	};
	const { openSides: _openSides, ...compiled } = compileRoom(
		roomSource,
		lifted,
		sampledSegments,
		queryBuilder,
		recordMode,
	);
	return {
		...compiled,
		floorRegionId: roomSource.floorRegionId,
		baseOffset: roomSource.baseOffset ?? 0,
	};
}

/** The Floor elevation a Room source compiles at: the Level datum, or its floor's top. */
export function roomSourceFloorElevation(
	roomSource: CompilerRoomSource,
	floor: CompilerFloorSource,
): number {
	return roomSource.floorRegionId === undefined
		? floor.elevation
		: floor.elevation + (roomSource.baseOffset ?? 0);
}
