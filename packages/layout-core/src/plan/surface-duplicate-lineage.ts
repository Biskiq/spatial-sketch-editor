/**
 * Duplicate lineage: copies inherit only the paintable faces' identities.
 *
 * A duplicate is a copy, not a topology change, so it carries no chart shift;
 * the copied local adjustment keeps its own datum and phase.
 */
import type { LayoutSurfaceLineage, LayoutSurfaceLineageEntry } from './surface-reference';
import { splitWallSurfaceLineage } from './surface-chart-lineage';

/**
 * Duplicate a Region slab while preserving shared Finish identity. Only the
 * two paintable faces inherit; `edge` is a perimeter strip with no Finish.
 */
export function duplicateRegionSurfaceLineage(
	sourceRegionId: string,
	createdRegionId: string,
): LayoutSurfaceLineage {
	return (['top', 'underside'] as const).map((face) => ({
		to: { kind: 'region-face', regionId: createdRegionId, face },
		from: [{ kind: 'region-face', regionId: sourceRegionId, face }],
	}));
}

/** Duplicate a Room island while preserving shared Finish identity. */
export function duplicateRoomSurfaceLineage(
	wallIdMap: ReadonlyMap<string, string>,
	sourceRoomId: string,
	createdRoomId: string,
): LayoutSurfaceLineage {
	const result: LayoutSurfaceLineageEntry[] = [];
	for (const [sourceWallId, createdWallId] of wallIdMap) {
		result.push(...splitWallSurfaceLineage(sourceWallId, createdWallId));
	}
	result.push(
		{
			to: { kind: 'room-floor', roomId: createdRoomId },
			from: [{ kind: 'room-floor', roomId: sourceRoomId }],
		},
		{
			to: { kind: 'room-lid', roomId: createdRoomId },
			from: [{ kind: 'room-lid', roomId: sourceRoomId }],
		},
	);
	return result;
}
