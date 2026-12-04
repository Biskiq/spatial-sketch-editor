/**
 * The approved mount tolerances and the vector arithmetic they are read with.
 *
 * Kept apart from the facet reader and the frame authority so all three share
 * one ruling set without importing one another. Nothing here is tunable per
 * caller: the contact rectangle is expanded by the Layout geometry epsilon
 * (1 µm) on each edge, the mounted body crosses its plane by at most 10 mm,
 * facet normals agree within 5°, numeric comparisons use 1 nm in local metres,
 * and areas use that guard squared.
 */
import { LAYOUT_GEOMETRY_EPSILON } from '../openings';

const ARITHMETIC_METERS = 1e-9;

/** The approved certification tolerances. Owner rulings, not per-call options. */
export const MOUNT_CERTIFICATION = Object.freeze({
	/** Contact rectangle expansion on each edge (the Layout geometry epsilon). */
	marginMeters: LAYOUT_GEOMETRY_EPSILON,
	/** Maximum mounted-body depth on either side of the mount plane. */
	depthMeters: 0.01,
	/** Facet normals must agree with the mount normal within 5°. */
	normalCosine: Math.cos((5 * Math.PI) / 180),
	/** Arithmetic only; never a visible quantity. */
	arithmeticMeters: ARITHMETIC_METERS,
	/** The same arithmetic guard as an area, in square metres; never a length. */
	areaMeters2: ARITHMETIC_METERS * ARITHMETIC_METERS,
});

export type MountVec3 = readonly [number, number, number];

// ---------------------------------------------------------------------------
// Vector helpers. All in metres; `readonly` tuples so a caller cannot write
// the compiled output it was handed.
// ---------------------------------------------------------------------------

export const sub = (a: MountVec3, b: MountVec3): MountVec3 => [
	a[0] - b[0],
	a[1] - b[1],
	a[2] - b[2],
];
export const scale = (a: MountVec3, k: number): MountVec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: MountVec3, b: MountVec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: MountVec3, b: MountVec3): MountVec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];

export function normalize(a: MountVec3): MountVec3 | null {
	const size = Math.sqrt(dot(a, a));
	if (!(size > 0) || !Number.isFinite(size)) return null;
	// A certified pose never publishes a signed zero: its sign would come from
	// the arithmetic that produced it, not from the compiled geometry, so two
	// equivalent poses could compare unequal.
	const clean = (value: number): number => (value === 0 ? 0 : value / size);
	return [clean(a[0]), clean(a[1]), clean(a[2])];
}

export function finite(point: MountVec3): boolean {
	return point.every((value) => Number.isFinite(value));
}

/** The in-plane axis that is right-handed with `normal` and `tangent`. */
export function mountUp(normal: MountVec3, tangent: MountVec3): MountVec3 | null {
	return normalize(cross(normal, tangent));
}

/**
 * The in-plane axis along a Wall's signed tangent: `up × outward`.
 *
 * A canonical left face has `outward` on the left normal, so this axis runs
 * along the Wall's increasing chainage. The right face's outward normal is the
 * opposite one, so its axis runs the other way: the same rule `wallSideAt`
 * uses, applied to the face the fixture actually rests on.
 */
export function mountSideTangent(up: MountVec3, outward: MountVec3): MountVec3 | null {
	return normalize(cross(up, outward));
}
