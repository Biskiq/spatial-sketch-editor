/** World-space quadrature and regular-grid addressing, shared by capture and reconstruction. */
import type { Vec3 } from '../atmosphere/types';

export const FACE_SIZE = 16;
export const FACE_COUNT = 6;
export const DIRECTION_COUNT = FACE_COUNT * FACE_SIZE ** 2;
export const MAX_SITES = 256;
export const COARSE_SITES = 12;
export const IRRADIANCE_SIZE = 6;
export const MOMENT_SIZE = 14;
export const ATLAS_COLUMNS = 16;

export function atlasDimensions(count: number, stride: number): [number, number] {
	return [ATLAS_COLUMNS * stride, Math.ceil(count / ATLAS_COLUMNS) * stride];
}

/** Face direction and up for an ordinary positive-FOV 2D camera. */
export const FACE_FRAMES = [
	{ axis: [1, 0, 0], up: [0, 1, 0], right: [0, 0, 1] },
	{ axis: [-1, 0, 0], up: [0, 1, 0], right: [0, 0, -1] },
	{ axis: [0, 1, 0], up: [0, 0, -1], right: [-1, 0, 0] },
	{ axis: [0, -1, 0], up: [0, 0, 1], right: [-1, 0, 0] },
	{ axis: [0, 0, 1], up: [0, 1, 0], right: [-1, 0, 0] },
	{ axis: [0, 0, -1], up: [0, 1, 0], right: [1, 0, 0] },
] as const;

export function unit([x, y, z]: Vec3): Vec3 {
	const length = Math.hypot(x, y, z);
	return [x / length, y / length, z / length];
}

export function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cubeArea(x: number, y: number): number {
	return Math.atan2(x * y, Math.hypot(1, x, y));
}

function faceSample(face: (typeof FACE_FRAMES)[number], row: number, column: number) {
	const step = 2 / FACE_SIZE;
	const left = column * step - 1;
	const bottom = row * step - 1;
	const x = left + step / 2;
	const y = bottom + step / 2;
	const { axis, up, right } = face;
	return {
		direction: unit([
			axis[0] + right[0] * x + up[0] * y,
			axis[1] + right[1] * x + up[1] * y,
			axis[2] + right[2] * x + up[2] * y,
		]),
		omega:
			cubeArea(left + step, bottom + step) -
			cubeArea(left, bottom + step) -
			cubeArea(left + step, bottom) +
			cubeArea(left, bottom),
	};
}

/** Face-major, then bottom to top and left to right on each face. */
export const directions = FACE_FRAMES.flatMap((face) =>
	Array.from({ length: FACE_SIZE ** 2 }, (_, index) =>
		faceSample(face, Math.floor(index / FACE_SIZE), index % FACE_SIZE),
	),
);

export function octDirection(x: number, y: number): Vec3 {
	const z = 1 - Math.abs(x) - Math.abs(y);
	return z >= 0
		? unit([x, y, z])
		: unit([(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1), z]);
}

/** Reproject the outer texel ring across each octahedral seam. */
export function paddedOctTile(size: number): Vec3[] {
	const stride = size + 2;
	return Array.from({ length: stride ** 2 }, (_, index) => {
		let u = ((index % stride) - 0.5) / size;
		let v = (Math.floor(index / stride) - 0.5) / size;
		if (u < 0 || u > 1) {
			u = u < 0 ? -u : 2 - u;
			v = 1 - v;
		}
		if (v < 0 || v > 1) {
			v = v < 0 ? -v : 2 - v;
			u = 1 - u;
		}
		return octDirection(2 * u - 1, 2 * v - 1);
	});
}

export type OccupiedBounds = { readonly min: Vec3; readonly max: Vec3 };
export type SiteGrid = {
	readonly origin: Vec3;
	readonly dimensions: Vec3;
	readonly spacing: number;
	readonly count: number;
	readonly bounds: OccupiedBounds;
	readonly far: number;
};

export function siteGrid(bounds: OccupiedBounds, budget = MAX_SITES): SiteGrid {
	// Trilinear support for a receiver inside the occupied bounds never reads
	// a site beyond its two bracketing lattice planes. Retain the metre-snapped
	// origin and omit padding sites whose basis is zero across the occupied box.
	const anchor: Vec3 = [
		Math.floor(bounds.min[0]),
		Math.floor(bounds.min[1]),
		Math.floor(bounds.min[2]),
	];
	const span = anchor.map((value, axis) => bounds.max[axis]! - value);
	if (span.some((length) => !Number.isFinite(length) || length < 0) || budget < 8) {
		throw new RangeError(
			'Spatial skylight requires finite occupied bounds and at least eight sites',
		);
	}
	const dimensionsAt = (spacing: number): Vec3 => [
		Math.ceil(span[0]! / spacing) + 1,
		Math.ceil(span[1]! / spacing) + 1,
		Math.ceil(span[2]! / spacing) + 1,
	];
	let lower = 1;
	let upper = Math.max(1, Math.ceil(Math.max(...span)));
	while (lower < upper) {
		const middle = Math.floor((lower + upper) / 2);
		const [x, y, z] = dimensionsAt(middle);
		if (x * y * z <= budget) upper = middle;
		else lower = middle + 1;
	}
	const dimensions = dimensionsAt(lower);
	const count = dimensions[0] * dimensions[1] * dimensions[2];
	const far = Math.hypot(...dimensions.map((n) => n * lower)) + 1;
	return { bounds, origin: anchor, dimensions, spacing: lower, count, far };
}

export function sitePosition(grid: SiteGrid, index: number): Vec3 {
	const [width, height] = grid.dimensions;
	const x = index % width;
	const y = Math.floor(index / width) % height;
	const z = Math.floor(index / (width * height));
	return [
		grid.origin[0] + x * grid.spacing,
		grid.origin[1] + y * grid.spacing,
		grid.origin[2] + z * grid.spacing,
	];
}

/** Receiver segment distance in the same normalized units as its moments. */
export function momentVisibility(d: number, mean: number, second: number): number {
	const delta = d - mean;
	if (delta <= 0) return 1;
	const variance = Math.max(0, second - mean * mean);
	return variance / (variance + delta * delta);
}
