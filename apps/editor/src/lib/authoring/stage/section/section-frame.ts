/**
 * The Section frame (SL3c, D.1).
 *
 * A Section is in world metres on the cut plane: `u` along the cut and
 * `v` = world Y above the level datum. The frame's basis is
 * `X = along`, `Y = normal` (toward the eye on the removed side) and
 * `Z = X × Y = −up`, so a local point is `(u, 0, −v)` and its world point is
 * `origin + u·along + v·up`.
 *
 * This module is pure: no Three, no Svelte, no editor state. The mounted sheet
 * and the pick path both read it, so the drawing and the ray can never use two
 * frames, and N16 proves `+u` is screen-right through Camera's own projection.
 */
import type { Vec3 } from '@portfolio/camera-core/camera';
import type { SectionParameters } from '@portfolio/layout-core/world';

/** The one frame a drawn Section is evaluated and drawn in. */
export type SectionFrame = {
	/** The plan origin on the cut line. */
	readonly origin: readonly [number, number];
	readonly datumMeters: number;
	/** Plan `+u`, screen-right when faced. */
	readonly along: readonly [number, number];
	/** Plan normal, toward the removed side (the eye). */
	readonly normal: readonly [number, number];
};

/** The sheet's own extent in `(u, v)`: the crop × the Layout's vertical range. */
export type SectionFaceRect = {
	readonly uMin: number;
	readonly uMax: number;
	readonly vMin: number;
	readonly vMax: number;
};

export type SectionRay = {
	readonly origin: Vec3;
	readonly direction: Vec3;
};

export type SectionSheetRayHit = {
	readonly u: number;
	readonly v: number;
	/** Distance along the pointer's own ray. */
	readonly depthMeters: number;
	/** The ray arrives from the removed side, the side the sheet is read from. */
	readonly frontSide: boolean;
};

/** A boundary or a ray within this of the plane still reads as on it. */
export const SECTION_FRAME_EPSILON = 1e-9;

export function sectionFrameOf(parameters: SectionParameters): SectionFrame {
	return {
		origin: parameters.origin,
		datumMeters: parameters.datumMeters,
		along: parameters.along,
		normal: parameters.normal,
	};
}

/** The local point `(u, v)` in world metres. */
export function sectionWorldPoint(frame: SectionFrame, u: number, v: number): Vec3 {
	return [
		frame.origin[0] + u * frame.along[0],
		frame.datumMeters + v,
		frame.origin[1] + u * frame.along[1],
	];
}

/** A world point's `(u, v)`; the plan distance from the cut plane is dropped. */
export function sectionLocalPoint(frame: SectionFrame, point: Vec3): readonly [number, number] {
	const u =
		(point[0] - frame.origin[0]) * frame.along[0] + (point[2] - frame.origin[1]) * frame.along[1];
	return [u, point[1] - frame.datumMeters];
}

/**
 * The frame's basis, as world vectors. `z` is `X × Y`, which is `−up` for the
 * Section's right-handed frame; its determinant is +1 by construction.
 */
export function sectionBasis(frame: SectionFrame): {
	readonly x: Vec3;
	readonly y: Vec3;
	readonly z: Vec3;
} {
	const x: Vec3 = [frame.along[0], 0, frame.along[1]];
	const y: Vec3 = [frame.normal[0], 0, frame.normal[1]];
	return { x, y, z: [0, -1, 0] };
}

/**
 * The group matrix in Three's column-major order. Local `(u, 0, −v)` maps to
 * the world point above; `y` is the normal, so elevation 0 sits on the sheet.
 */
export function sectionMatrixElements(frame: SectionFrame): readonly number[] {
	return [
		frame.along[0],
		0,
		frame.along[1],
		0,
		frame.normal[0],
		0,
		frame.normal[1],
		0,
		0,
		-1,
		0,
		0,
		frame.origin[0],
		frame.datumMeters,
		frame.origin[1],
		1,
	];
}

/**
 * The sheet's face rectangle: the full drawn crop, and the Layout's vertical
 * range widened to include the datum. With no compiled range the cut's own
 * length stands in for a World, exactly as Face does.
 */
export function sectionFaceOf(
	parameters: SectionParameters,
	verticalRange: { readonly min: number; readonly max: number } | null,
): SectionFaceRect {
	const datum = parameters.datumMeters;
	let min = datum;
	let max = datum + 2 * parameters.halfLength;
	if (verticalRange !== null) {
		min = Math.min(verticalRange.min, datum);
		max = Math.max(verticalRange.max, datum);
	}
	if (!(max > min)) max = min + 2 * parameters.halfLength;
	return {
		uMin: -parameters.halfLength,
		uMax: parameters.halfLength,
		vMin: min - datum,
		vMax: max - datum,
	};
}

/** Whether a local `(u, v)` lies on the sheet, inclusive at its edge. */
export function sectionSheetContains(
	face: SectionFaceRect,
	u: number,
	v: number,
	epsilon = SECTION_FRAME_EPSILON,
): boolean {
	return (
		u >= face.uMin - epsilon &&
		u <= face.uMax + epsilon &&
		v >= face.vMin - epsilon &&
		v <= face.vMax + epsilon
	);
}

/**
 * One ray against the sheet plane, in `(u, v)`.
 *
 * `frontSide` is the ray travelling against the frame's normal: the eye is on
 * the removed side, so a back-side ray passes through the sheet (B.9). The
 * plane is unbounded; the caller applies the face rect with
 * `sectionSheetContains`.
 */
export function sectionRayOnPlane(frame: SectionFrame, ray: SectionRay): SectionSheetRayHit | null {
	const n: Vec3 = [frame.normal[0], 0, frame.normal[1]];
	const denominator = ray.direction[0] * n[0] + ray.direction[1] * n[1] + ray.direction[2] * n[2];
	if (Math.abs(denominator) <= SECTION_FRAME_EPSILON) return null;
	const originPoint: Vec3 = [frame.origin[0], frame.datumMeters, frame.origin[1]];
	const toPlane =
		(originPoint[0] - ray.origin[0]) * n[0] +
		(originPoint[1] - ray.origin[1]) * n[1] +
		(originPoint[2] - ray.origin[2]) * n[2];
	const depthMeters = toPlane / denominator;
	if (!(depthMeters > SECTION_FRAME_EPSILON) || !Number.isFinite(depthMeters)) return null;
	const point: Vec3 = [
		ray.origin[0] + ray.direction[0] * depthMeters,
		ray.origin[1] + ray.direction[1] * depthMeters,
		ray.origin[2] + ray.direction[2] * depthMeters,
	];
	const [u, v] = sectionLocalPoint(frame, point);
	return { u, v, depthMeters, frontSide: denominator < 0 };
}

/** A ray that meets the sheet's face rect, or null when it misses the plane or the face. */
export function sectionRayOnSheet(
	frame: SectionFrame,
	face: SectionFaceRect,
	ray: SectionRay,
): SectionSheetRayHit | null {
	const hit = sectionRayOnPlane(frame, ray);
	if (hit === null) return null;
	if (!sectionSheetContains(face, hit.u, hit.v)) return null;
	return hit;
}
