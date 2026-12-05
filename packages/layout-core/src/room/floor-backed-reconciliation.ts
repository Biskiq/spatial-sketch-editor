/**
 * SP3 · floor-backed Spaces never take part in Wall reconciliation (FB6).
 *
 * A floor-backed Space's outline follows a floor Region, not Walls, so no Wall
 * edit can carry, split, merge or retire it. This entry partitions them out of
 * the baseline and candidate Room lists, runs the Wall-composed reconciliation
 * on walled Spaces only, and carries every floor-backed Space through verbatim
 * (listed in `carriedRoomIds`, after the walled carries).
 *
 * The allocator still sees the floor-backed Spaces, so a Room born by the
 * operation can never take one's id or name. Object and portal references to a
 * floor-backed Space are untouched: reconciliation only rewrites references to
 * Spaces it retires, and it never retires one of these.
 */
import { countWork } from '../kernel/work-observer';
import type { LayoutDocumentWallFirst, LayoutWallFirstRoom } from '../wall/types';
import { reconcileWalledRooms } from './reconciliation';
import type { ReconciliationResult, RoomIdAllocator } from './reconciliation-types';

type ReconcileOptions = Parameters<typeof reconcileWalledRooms>[0];

export function reconcileRooms(options: ReconcileOptions): ReconciliationResult {
	const floorBacked = options.baseline.rooms.filter((room) => room.floorRegionId !== undefined);
	if (floorBacked.length === 0 && !options.candidateRooms?.some(isFloorBacked)) {
		return reconcileWalledRooms(options);
	}
	countWork('reconcile:floor-backed-carried', floorBacked.length);
	const floorBackedIds = new Set(floorBacked.map((room) => room.id));
	const walled = (rooms: readonly LayoutWallFirstRoom[]) =>
		rooms.filter((room) => room.floorRegionId === undefined);
	const retireRoomIds = options.spacePolicy?.retireRoomIds?.filter(
		(roomId) => !floorBackedIds.has(roomId),
	);
	const result = reconcileWalledRooms({
		...options,
		baseline: { ...options.baseline, rooms: walled(options.baseline.rooms) },
		// Callers list every baseline Room as a predecessor; a floor-backed Space
		// must never be matched to a Wall face. A component that named only
		// floor-backed Spaces (a geometry edit's per-Room key) claims nothing.
		components: options.components.flatMap((component) => {
			const predecessorRoomIds = component.predecessorRoomIds.filter(
				(id) => !floorBackedIds.has(id),
			);
			if (component.predecessorRoomIds.length > 0 && predecessorRoomIds.length === 0) return [];
			return [{ ...component, predecessorRoomIds }];
		}),
		...(options.candidateRooms ? { candidateRooms: walled(options.candidateRooms) } : {}),
		...(options.spacePolicy
			? {
					spacePolicy: {
						...options.spacePolicy,
						...(retireRoomIds ? { retireRoomIds } : {}),
					},
				}
			: {}),
		allocator: seeingFloorBacked(options.allocator, floorBacked),
	});
	if (!('document' in result)) return result;
	return {
		...result,
		document: {
			...result.document,
			rooms: [...result.document.rooms, ...floorBacked],
		},
		// Carried means preserved verbatim; a floor-backed Space always is.
		carriedRoomIds: [...result.carriedRoomIds, ...floorBackedIds],
	};
}

/**
 * Alias kept for call-site readability: reconciliation with explicit baseline
 * room polygons (temporary overlap evidence derived from pre-edit compiled
 * geometry; never persisted).
 */
export const reconcileRoomsWithGeometry = reconcileRooms;

function isFloorBacked(room: LayoutWallFirstRoom): boolean {
	return room.floorRegionId !== undefined;
}

function seeingFloorBacked(
	allocator: RoomIdAllocator,
	floorBacked: readonly LayoutWallFirstRoom[],
): RoomIdAllocator {
	if (floorBacked.length === 0) return allocator;
	return {
		nextRoomId: (baseDocument: LayoutDocumentWallFirst, faceKey: string) =>
			allocator.nextRoomId(
				{ ...baseDocument, rooms: [...baseDocument.rooms, ...floorBacked] },
				faceKey,
			),
		nextRoomName: (existingNames: readonly string[]) =>
			allocator.nextRoomName([...existingNames, ...floorBacked.map((room) => room.name)]),
	};
}
