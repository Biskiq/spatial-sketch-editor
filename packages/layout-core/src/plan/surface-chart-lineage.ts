/**
 * The Wall split's chart witness, kept beside the surface identity vocabulary.
 *
 * The new fragment's chainage starts where the split landed, so its chart is
 * the source chart shifted by that arc distance: a downstream point at new
 * chainage `u` was at old chainage `u + splitDistance`. When the split also
 * trims the survivor's start, the survivor keeps its identity but moves its own
 * origin; `survivorShift` carries that same-key correspondence. Omitted shifts
 * mean Layout has no witness and a local adjustment must not be guessed.
 */
import type {
	LayoutSurfaceLineage,
	LayoutSurfaceLineageEntry,
	LayoutWallSide,
	LayoutWallSideSurfaceRef,
} from './surface-reference';

function wallSideRef(wallId: string, side: LayoutWallSide): LayoutWallSideSurfaceRef {
	return { kind: 'wall-side', wallId, side };
}

export function splitWallSurfaceLineage(
	wallId: string,
	createdWallId: string,
	options: {
		readonly splitDistanceMeters?: number;
		readonly survivorShiftMeters?: number;
	} = {},
): LayoutSurfaceLineage {
	const splitDistance = options.splitDistanceMeters;
	const survivorShift = options.survivorShiftMeters;
	const createdShift: readonly [number, number] | undefined =
		splitDistance !== undefined && Number.isFinite(splitDistance) && splitDistance !== 0
			? [splitDistance, 0]
			: undefined;
	const survivorChartShift: readonly [number, number] | undefined =
		survivorShift !== undefined && Number.isFinite(survivorShift) && survivorShift !== 0
			? [survivorShift, 0]
			: undefined;
	const lineage: LayoutSurfaceLineageEntry[] = [];
	for (const side of ['left', 'right'] as const) {
		if (survivorChartShift !== undefined) {
			const survivor = wallSideRef(wallId, side);
			lineage.push({ to: survivor, from: [survivor], chartShift: survivorChartShift });
		}
		lineage.push({
			to: wallSideRef(createdWallId, side),
			from: [wallSideRef(wallId, side)],
			...(createdShift === undefined ? {} : { chartShift: createdShift }),
		});
	}
	return lineage;
}

export function splitWallSurfaceLineageAt(
	wallId: string,
	createdWallId: string,
	splitDistanceMeters: number,
): LayoutSurfaceLineage {
	return splitWallSurfaceLineage(wallId, createdWallId, { splitDistanceMeters });
}
