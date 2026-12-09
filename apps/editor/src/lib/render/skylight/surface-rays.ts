import type { Vec3 } from '../atmosphere/types';
import { readCoverage } from './surface-coverage';
import type { SurfaceTriangle } from './surface-meshes';

type Triangle = SurfaceTriangle & { u: Vec3; v: Vec3; centre: Vec3 };
type Node = {
	min: Vec3;
	max: Vec3;
	low?: Node;
	high?: Node;
	triangles?: Triangle[];
};

const difference = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const EPSILON = 0.0001;

function tree(triangles: Triangle[]): Node {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const { a, b, c } of triangles) {
		for (let axis = 0; axis < 3; axis++) {
			min[axis] = Math.min(min[axis]!, a[axis]!, b[axis]!, c[axis]!);
			max[axis] = Math.max(max[axis]!, a[axis]!, b[axis]!, c[axis]!);
		}
	}
	const node = { min: min as unknown as Vec3, max: max as unknown as Vec3 };
	if (triangles.length <= 8) return { ...node, triangles };
	const spans = max.map((hi, axis) => hi - min[axis]!);
	const axis = spans.indexOf(Math.max(...spans));
	triangles.sort((a, b) => a.centre[axis]! - b.centre[axis]!);
	const half = triangles.length >> 1;
	return {
		...node,
		low: tree(triangles.slice(0, half)),
		high: tree(triangles.slice(half)),
	};
}

/** Ray distance to a covered triangle point, or -1. */
function intersect(triangle: Triangle, origin: Vec3, ray: Vec3): number {
	const { a, u, v } = triangle;
	const px = ray[1] * v[2] - ray[2] * v[1];
	const py = ray[2] * v[0] - ray[0] * v[2];
	const pz = ray[0] * v[1] - ray[1] * v[0];
	const det = u[0] * px + u[1] * py + u[2] * pz;
	if (Math.abs(det) < 1e-11) return -1;
	const inv = 1 / det;
	const x = origin[0] - a[0];
	const y = origin[1] - a[1];
	const z = origin[2] - a[2];
	const s = (x * px + y * py + z * pz) * inv;
	if (s < -1e-9 || s > 1 + 1e-9) return -1;
	const qx = y * u[2] - z * u[1];
	const qy = z * u[0] - x * u[2];
	const qz = x * u[1] - y * u[0];
	const t = (ray[0] * qx + ray[1] * qy + ray[2] * qz) * inv;
	if (t < -1e-9 || s + t > 1 + 1e-9) return -1;
	const distance = (v[0] * qx + v[1] * qy + v[2] * qz) * inv;
	if (distance <= EPSILON) return -1;
	const { coverage, mapUv, alphaUv, vertexAlpha } = triangle;
	if (coverage === null) return distance;
	const r = 1 - s - t;
	let opacity = coverage.opacity;
	if (coverage.vertex && vertexAlpha)
		opacity *= r * vertexAlpha[0] + s * vertexAlpha[1] + t * vertexAlpha[2];
	if (coverage.map && mapUv)
		opacity *= readCoverage(
			coverage.map,
			r * mapUv[0][0] + s * mapUv[1][0] + t * mapUv[2][0],
			r * mapUv[0][1] + s * mapUv[1][1] + t * mapUv[2][1],
		);
	if (coverage.alpha && alphaUv)
		opacity *= readCoverage(
			coverage.alpha,
			r * alphaUv[0][0] + s * alphaUv[1][0] + t * alphaUv[2][0],
			r * alphaUv[0][1] + s * alphaUv[1][1] + t * alphaUv[2][1],
		);
	return opacity > coverage.cutoff ? distance : -1;
}

const hit = (triangle: Triangle, origin: Vec3, ray: Vec3) => intersect(triangle, origin, ray) > 0;

function entry(node: Node, origin: Vec3, ray: Vec3, inverse: Vec3, limit: number): number {
	let near = EPSILON;
	let far = limit;
	for (let axis = 0; axis < 3; axis++) {
		const coordinate = origin[axis]!;
		const min = node.min[axis]! - 1e-8;
		const max = node.max[axis]! + 1e-8;
		if (ray[axis] === 0) {
			if (coordinate < min || coordinate > max) return Infinity;
		} else {
			const t0 = (min - coordinate) * inverse[axis]!;
			const t1 = (max - coordinate) * inverse[axis]!;
			near = Math.max(near, Math.min(t0, t1));
			far = Math.min(far, Math.max(t0, t1));
			if (far < near) return Infinity;
		}
	}
	return near;
}

/** Nearest covered hit as a signed distance: positive for the triangle's front
 * (the side LF5's capture reports as front-facing), negative for its back. */
function nearest(
	node: Node,
	origin: Vec3,
	ray: Vec3,
	inverse: Vec3,
	best: { t: number; triangle: Triangle | null },
) {
	if (entry(node, origin, ray, inverse, best.t) === Infinity) return;
	if (node.triangles) {
		for (const triangle of node.triangles) {
			const t = intersect(triangle, origin, ray);
			if (t > 0 && t < best.t) {
				best.t = t;
				best.triangle = triangle;
			}
		}
		return;
	}
	const low = entry(node.low!, origin, ray, inverse, best.t);
	const high = entry(node.high!, origin, ray, inverse, best.t);
	const [first, second] = low <= high ? [node.low!, node.high!] : [node.high!, node.low!];
	nearest(first, origin, ray, inverse, best);
	nearest(second, origin, ray, inverse, best);
}

function trace(node: Node, origin: Vec3, ray: Vec3, inverse: Vec3): boolean {
	let near = EPSILON;
	let far = Infinity;
	for (let axis = 0; axis < 3; axis++) {
		const coordinate = origin[axis]!;
		const min = node.min[axis]! - 1e-8;
		const max = node.max[axis]! + 1e-8;
		if (ray[axis] === 0) {
			if (coordinate < min || coordinate > max) return false;
		} else {
			const t0 = (min - coordinate) * inverse[axis]!;
			const t1 = (max - coordinate) * inverse[axis]!;
			near = Math.max(near, Math.min(t0, t1));
			far = Math.min(far, Math.max(t0, t1));
			if (far < near) return false;
		}
	}
	if (node.triangles) {
		for (const triangle of node.triangles) if (hit(triangle, origin, ray)) return true;
		return false;
	}
	return trace(node.low!, origin, ray, inverse) || trace(node.high!, origin, ray, inverse);
}

export type TriangleVisit = (
	min: Vec3,
	max: Vec3,
	visitor: (triangle: SurfaceTriangle) => boolean,
) => void;

function visitBounds(
	node: Node,
	min: Vec3,
	max: Vec3,
	visitor: Parameters<TriangleVisit>[2],
): boolean {
	for (let axis = 0; axis < 3; axis++) {
		if (node.min[axis]! > max[axis]! || node.max[axis]! < min[axis]!) return true;
	}
	if (node.triangles) return node.triangles.every(visitor);
	return visitBounds(node.low!, min, max, visitor) && visitBounds(node.high!, min, max, visitor);
}

export function createSurfaceOcclusion(source: readonly SurfaceTriangle[]) {
	if (source.length === 0)
		return {
			blocked: () => false,
			closest: (_o: Vec3, _r: Vec3, _i: Vec3, _f?: Vec3) => 0,
			visit: (() => {}) as TriangleVisit,
		};
	const root = tree(
		source.map((triangle) => {
			const { a, b, c } = triangle;
			return {
				...triangle,
				u: difference(b, a),
				v: difference(c, a),
				centre: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3],
			};
		}),
	);
	return {
		blocked: (origin: Vec3, ray: Vec3, inverse: Vec3) => trace(root, origin, ray, inverse),
		/** Signed nearest distance (negative = back face, 0 = escape). `facing`
		 * receives the hit plane's unit normal on the origin's side. */
		closest(origin: Vec3, ray: Vec3, inverse: Vec3, facing?: [number, number, number]): number {
			const best = { t: Infinity, triangle: null as Triangle | null };
			nearest(root, origin, ray, inverse, best);
			const triangle = best.triangle;
			if (triangle === null) return 0;
			const { u, v } = triangle;
			const nx = u[1] * v[2] - u[2] * v[1];
			const ny = u[2] * v[0] - u[0] * v[2];
			const nz = u[0] * v[1] - u[1] * v[0];
			const side = ray[0] * nx + ray[1] * ny + ray[2] * nz;
			if (facing) {
				const scale = (side < 0 ? 1 : -1) / Math.hypot(nx, ny, nz);
				facing[0] = nx * scale;
				facing[1] = ny * scale;
				facing[2] = nz * scale;
			}
			return side < 0 ? best.t : -best.t;
		},
		visit: ((min, max, visitor) => {
			visitBounds(root, min, max, visitor);
		}) as TriangleVisit,
	};
}
