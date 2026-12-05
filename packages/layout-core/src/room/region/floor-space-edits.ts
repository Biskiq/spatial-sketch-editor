/**
 * SP3 · the two operations that create a floor-backed Space (§8).
 *
 * **Terrace** births a floor Region and the Space following it from one
 * capture, one candidate, one gate run. **Make a space** names an existing
 * floor. No other operation creates a floor-backed Space.
 */
import type { LayoutIdCapture } from '../../plan/id-capture';
import {
	LayoutIdCollisionError,
	allocateCapturedId,
	isLayoutIdCapture,
} from '../../plan/id-capture';
import type { LayoutDocumentWallFirst, LayoutWallFirstRoom } from '../../wall/types';
import { floorRegionLabel, nextSpaceName, spaceFollowingRegion } from '../floor-space';
import type { RegionCreateIntent, RegionPlan } from './contracts';
import { planCreateRegion } from './edits';
import { finalizeRegionCandidate, findRegion, layoutIds, reject } from './shared';

/** The seed every floor-backed Space id derives from, with the operation's nonce. */
const FLOOR_SPACE_ID_SEED = 'room.floor';

function floorSpaceRecord(id: string, name: string, floorRegionId: string): LayoutWallFirstRoom {
	return { id, name, boundary: [], virtualEdges: [], overhead: 'open-to-sky', floorRegionId };
}

/**
 * Terrace: one floor Region and one Space following it. The Space is named the
 * next unused "Terrace", "Terrace 2" …; nothing is finished yet, so the
 * operation carries no lineage.
 */
export function planCreateTerrace(input: {
	baseline: LayoutDocumentWallFirst;
	capture: LayoutIdCapture;
	intent: Omit<RegionCreateIntent, 'role' | 'form' | 'name'>;
}): RegionPlan {
	const region = planCreateRegion({
		baseline: input.baseline,
		capture: input.capture,
		intent: { ...input.intent, role: 'floor' },
	});
	if (region.kind === 'rejected') return region;
	const regionId = region.createdRegionId!;
	try {
		const roomId = allocateCapturedId(
			layoutIds(region.document),
			FLOOR_SPACE_ID_SEED,
			input.capture,
		);
		const name = nextSpaceName(input.baseline, 'Terrace');
		return finalizeRegionCandidate(
			{
				...region.document,
				rooms: [...region.document.rooms, floorSpaceRecord(roomId, name, regionId)],
			},
			'region-terrace',
			regionId,
			{ createdRegionId: regionId, createdRoomId: roomId, surfaceLineage: [] },
		);
	} catch (error) {
		if (error instanceof LayoutIdCollisionError)
			return reject('captured_id_in_use', error.message, [error.id]);
		throw error;
	}
}

/**
 * Make a space on a floor Region's Card. The default name is the Region's
 * authored name when no Space has it, else the next "Open Space n". The top's
 * Finish is copied to the new Space's floor and the top keeps its own (§10).
 */
export function planMakeFloorSpace(
	document: LayoutDocumentWallFirst,
	regionId: string,
	capture: LayoutIdCapture,
): RegionPlan {
	if (!isLayoutIdCapture(capture))
		return reject('invalid_capture', 'The space is missing its identity capture', [regionId]);
	const region = findRegion(document, regionId);
	if (region === undefined)
		return reject('unknown_region', `Region '${regionId}' no longer exists.`, [regionId]);
	if (region.role !== 'floor')
		return reject('space_floor_not_floor', 'Only a floor can carry a space.', [regionId]);
	const existing = spaceFollowingRegion(document, regionId);
	if (existing !== undefined) {
		return reject(
			'space_floor_shared',
			`${floorRegionLabel(region, existing)} already belongs to ${existing.name}.`,
			[regionId, existing.id],
		);
	}
	const named = region.name !== undefined && !document.rooms.some((r) => r.name === region.name);
	const name = named ? region.name! : nextOpenSpaceName(document);
	try {
		const roomId = allocateCapturedId(layoutIds(document), FLOOR_SPACE_ID_SEED, capture);
		return finalizeRegionCandidate(
			{ ...document, rooms: [...document.rooms, floorSpaceRecord(roomId, name, regionId)] },
			'region-make-space',
			regionId,
			{
				createdRoomId: roomId,
				surfaceLineage: [
					{
						to: { kind: 'room-floor', roomId },
						from: [{ kind: 'region-face', regionId, face: 'top' }],
					},
				],
			},
		);
	} catch (error) {
		if (error instanceof LayoutIdCollisionError)
			return reject('captured_id_in_use', error.message, [error.id]);
		throw error;
	}
}

/** "Open Space n", the SP1 open-Space default, continuing its numbering. */
function nextOpenSpaceName(document: Pick<LayoutDocumentWallFirst, 'rooms'>): string {
	const taken = new Set(document.rooms.map((room) => room.name));
	let index = 1;
	while (taken.has(`Open Space ${index}`)) index += 1;
	return `Open Space ${index}`;
}
