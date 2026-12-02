import {
	normalizeLayoutSurfaceLineage,
	splitWallSurfaceLineage,
} from '../../plan/surface-reference';
import type { LayoutSurfaceLineage } from '../../plan/surface-reference';
import type { LayoutDocumentWallFirst } from '../../wall/types';

/**
 * Normalize the split lineage for a released round Room. Path B moves the
 * survivor's chainage origin to split2, so its chart shift is explicit.
 */
export function normalizeReleaseLineage(
	beforeLayout: LayoutDocumentWallFirst,
	afterLayout: LayoutDocumentWallFirst,
	wallId: string,
	secondWallId: string,
	splitDistanceMeters: number,
	survivorShiftMeters?: number,
): LayoutSurfaceLineage | null {
	const norm = normalizeLayoutSurfaceLineage({
		beforeLayout,
		afterLayout,
		lineage: splitWallSurfaceLineage(wallId, secondWallId, {
			splitDistanceMeters,
			...(survivorShiftMeters === undefined ? {} : { survivorShiftMeters }),
		}),
	});
	return norm.kind === 'ready' ? norm.lineage : null;
}

/** Bind the released Wall and its split partner once; pass each candidate after. */
export function releaseLineageFor(
	beforeLayout: LayoutDocumentWallFirst,
	wallId: string,
	secondWallId: string,
) {
	return (afterLayout: LayoutDocumentWallFirst, splitDistance: number, survivorShift?: number) =>
		normalizeReleaseLineage(
			beforeLayout,
			afterLayout,
			wallId,
			secondWallId,
			splitDistance,
			survivorShift,
		);
}
