/**
 * Duplicate lineage: copies inherit only the paintable faces' identities.
 *
 * A duplicate is a rigid copy, not a topology change. Its Wall sides therefore
 * carry an **explicit zero** chart witness: the copied local adjustment keeps
 * its own datum and phase, and the stricter missing-witness policy must not
 * mistake a supported copy for unsupported evidence.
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
		for (const entry of splitWallSurfaceLineage(sourceWallId, createdWallId)) {
			// A rigid copy has no split distance; state its zero shift explicitly
			// instead of leaving an ambiguous absent witness.
			result.push(entry.chartShift === undefined ? { ...entry, chartShift: [0, 0] } : entry);
		}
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
