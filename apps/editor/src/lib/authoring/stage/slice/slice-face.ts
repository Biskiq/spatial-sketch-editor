/**
 * SL3a — the **Face** frame of the drawn cut.
 *
 * Face is A6's one Look reading: the owning domain supplies a world **bounds**
 * and a horizontal **look** direction, and `camera-core` derives the eye, the
 * target and the lens. Nothing here builds a pose, a second Camera or a
 * transition; the Slice only supplies the cut's own extent and the direction
 * into the slab.
 *
 * The frame is the **cut** being faced, not the building:
 *
 * - `look = −hiddenNormal`, so the eye sits on the removed side and looks into
 *   the slab at whatever heading the segment was drawn;
 * - plan x/z is the AABB of the segment's endpoints. A zero-thickness box is
 *   legal to the Camera, so a cardinal cut frames exactly, while a cut with **no
 *   length at all** is not a surface and is refused rather than framed;
 * - world y is the compiled Layout's own range widened to include the datum,
 *   and with no compiled bounds the cut's own length stands in for a World.
 *
 * The reading is keyed `SLICE_FACE_KEY`, so a Wall, a floor or a Region Section
 * replacing it is A6's ordinary "one Face at a time", and the Slice's Put back
 * never restores a standpoint another reading now owns.
 */
import type { Vec3 } from '@portfolio/camera-core/camera';
import type { CompiledLayoutGeometry, LayoutBounds3 } from '@portfolio/layout-core/geometry';

import type { WallFaceFrame } from '$lib/layout/wall-face';

import type { DrawnResolvedSlice } from './slice-cut';

/** The one Face reading a drawn Slice owns, as a Wall id is A6's. */
export const SLICE_FACE_KEY = 'slice:drawn';

/** A faced vertical range in world metres. */
export type SliceVerticalRange = { readonly min: number; readonly max: number };

function finiteBounds(bounds: LayoutBounds3 | null | undefined): LayoutBounds3 | null {
	if (bounds === null || bounds === undefined) return null;
	if (![...bounds.min, ...bounds.max].every((value) => Number.isFinite(value))) return null;
	return bounds;
}

/**
 * The compiled Layout's vertical extent, widened to include the datum so the
 * cut can never be framed without its own floor level. Without bounds — an
 * empty World, or one with no compiled geometry — there is no range to read:
 * the caller frames the cut's own length instead.
 *
 * A range with no height is not a face either, so it is treated as absent.
 */
export function sliceVerticalRange(
	geometry: Pick<CompiledLayoutGeometry, 'bounds'> | null,
	datumMeters: number,
): SliceVerticalRange | null {
	const bounds = finiteBounds(geometry?.bounds ?? null);
	if (bounds === null) return null;
	const datum = Number.isFinite(datumMeters) ? datumMeters : 0;
	const min = Math.min(bounds.min[1], datum);
	const max = Math.max(bounds.max[1], datum);
	return max > min ? { min, max } : null;
}

/**
 * A6's one `face` frame for the drawn cut. A degenerate or non-finite cut
 * refuses with `null` rather than handing the Camera a point.
 */
export function sliceFaceFrame(
	resolved: DrawnResolvedSlice,
	range: SliceVerticalRange | null,
): WallFaceFrame | null {
	// A cut with no extent is not a surface. An undersized segment resolves to a
	// zero half-length and hides nothing, and no reading may hand the Camera a
	// negative or non-finite one: refusing here is what keeps a degenerate cut from
	// becoming a Camera operation.
	const halfLength = resolved.halfLength;
	if (!(Number.isFinite(halfLength) && halfLength > 0)) return null;
	const datum = resolved.origin[1];
	const minY = range === null ? datum : range.min;
	const maxY = range === null ? datum + 2 * halfLength : range.max;
	const min: Vec3 = [
		Math.min(resolved.start[0], resolved.end[0]),
		minY,
		Math.min(resolved.start[2], resolved.end[2]),
	];
	const max: Vec3 = [
		Math.max(resolved.start[0], resolved.end[0]),
		maxY,
		Math.max(resolved.start[2], resolved.end[2]),
	];
	if (![...min, ...max, datum].every((value) => Number.isFinite(value))) return null;
	// Zero is normalised so a cardinal cut never carries `-0` into a pose.
	const x = resolved.hiddenNormal[0] === 0 ? 0 : -resolved.hiddenNormal[0];
	const z = resolved.hiddenNormal[2] === 0 ? 0 : -resolved.hiddenNormal[2];
	return { bounds: { min, max }, look: [x, 0, z] };
}
