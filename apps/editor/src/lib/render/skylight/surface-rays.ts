import type { Vec3 } from '../atmosphere/types';
import { readCoverage } from './surface-coverage';
import { intersectSurface, surfacePoint, type WorldSurface } from '../optics/exact-surface';
import type { SurfaceTriangle } from './surface-meshes';

type Triangle = SurfaceTriangle & { u: Vec3; v: Vec3; centre: Vec3; index: number };
type Node = {
	min: Vec3;
	max: Vec3;
	low?: Node;
	high?: Node;
	triangles?: Triangle[];
};

const difference = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const EPSILON = 0.0001;

/** Beyond this depth splits fall back to the median, bounding recursion. */
const SAH_DEPTH = 40;

function tree(triangles: Triangle[], depth = 0): Node {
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
	const split = depth < SAH_DEPTH ? surfaceAreaSplit(triangles) : null;
	if (split === null) {
		const spans = max.map((hi, axis) => hi - min[axis]!);
		const axis = spans.indexOf(Math.max(...spans));
		triangles.sort((a, b) => a.centre[axis]! - b.centre[axis]!);
		const half = triangles.length >> 1;
		return {
			...node,
			low: tree(triangles.slice(0, half), depth + 1),
			high: tree(triangles.slice(half), depth + 1),
		};
	}
	return { ...node, low: tree(split[0], depth + 1), high: tree(split[1], depth + 1) };
}

const BINS = 16;

function area(min: number[], max: number[]): number {
	const x = max[0]! - min[0]!;
	const y = max[1]! - min[1]!;
	const z = max[2]! - min[2]!;
	return x < 0 ? 0 : x * y + y * z + z * x;
}

/** Binned surface-area split over triangle centres, which keeps the nearest-hit
 * search from descending into wide nodes that merely overlap a wall. */
function surfaceAreaSplit(triangles: Triangle[]): [Triangle[], Triangle[]] | null {
	const lo = [Infinity, Infinity, Infinity];
	const hi = [-Infinity, -Infinity, -Infinity];
	for (const { centre } of triangles) {
		for (let axis = 0; axis < 3; axis++) {
			lo[axis] = Math.min(lo[axis]!, centre[axis]!);
			hi[axis] = Math.max(hi[axis]!, centre[axis]!);
		}
	}
	let best = Infinity;
	let bestAxis = -1;
	let bestBin = 0;
	for (let axis = 0; axis < 3; axis++) {
		const extent = hi[axis]! - lo[axis]!;
		if (extent < 1e-9) continue;
		const counts = new Array<number>(BINS).fill(0);
		const boxes = Array.from({ length: BINS }, () => ({
			min: [Infinity, Infinity, Infinity],
			max: [-Infinity, -Infinity, -Infinity],
		}));
		for (const triangle of triangles) {
			const bin = Math.min(
				BINS - 1,
				Math.floor(((triangle.centre[axis]! - lo[axis]!) / extent) * BINS),
			);
			counts[bin]!++;
			const box = boxes[bin]!;
			for (const point of [triangle.a, triangle.b, triangle.c]) {
				for (let k = 0; k < 3; k++) {
					box.min[k] = Math.min(box.min[k]!, point[k]!);
					box.max[k] = Math.max(box.max[k]!, point[k]!);
				}
			}
		}
		const rightArea = new Array<number>(BINS).fill(0);
		const rightCount = new Array<number>(BINS).fill(0);
		const accMin = [Infinity, Infinity, Infinity];
		const accMax = [-Infinity, -Infinity, -Infinity];
		let count = 0;
		for (let bin = BINS - 1; bin > 0; bin--) {
			count += counts[bin]!;
			for (let k = 0; k < 3; k++) {
				accMin[k] = Math.min(accMin[k]!, boxes[bin]!.min[k]!);
				accMax[k] = Math.max(accMax[k]!, boxes[bin]!.max[k]!);
			}
			rightArea[bin] = area(accMin, accMax);
			rightCount[bin] = count;
		}
		accMin.fill(Infinity);
		accMax.fill(-Infinity);
		count = 0;
		for (let bin = 0; bin < BINS - 1; bin++) {
			count += counts[bin]!;
			for (let k = 0; k < 3; k++) {
				accMin[k] = Math.min(accMin[k]!, boxes[bin]!.min[k]!);
				accMax[k] = Math.max(accMax[k]!, boxes[bin]!.max[k]!);
			}
			if (count === 0 || rightCount[bin + 1] === 0) continue;
			const cost = area(accMin, accMax) * count + rightArea[bin + 1]! * rightCount[bin + 1]!;
			if (cost < best) {
				best = cost;
				bestAxis = axis;
				bestBin = bin;
			}
		}
	}
	if (bestAxis < 0) return null;
	const extent = hi[bestAxis]! - lo[bestAxis]!;
	const low: Triangle[] = [];
	const high: Triangle[] = [];
	for (const triangle of triangles) {
		const bin = Math.min(
			BINS - 1,
			Math.floor(((triangle.centre[bestAxis]! - lo[bestAxis]!) / extent) * BINS),
		);
		(bin <= bestBin ? low : high).push(triangle);
	}
	return low.length === 0 || high.length === 0 ? null : [low, high];
}

/** Ray distance to a covered triangle point, or -1. Coverage is not read for
 * a point at or beyond `limit`. */
function intersect(triangle: Triangle, origin: Vec3, ray: Vec3, limit = Infinity): number {
	if (triangle.exact) {
		for (const { distance } of intersectSurface(origin, ray, triangle.exact) ?? [])
			if (distance > EPSILON) return distance < limit ? distance : -1;
		return -1;
	}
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
	if (distance <= EPSILON || distance >= limit) return -1;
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

/** Traversal stack of nodes and their entry distances, reused across rays. */
const stackNodes: Node[] = [];
let stackEntries = new Float64Array(64);

/** Nearest covered hit, front to back: a node is skipped once its entry lies
 * beyond the best hit found so far. */
function nearest(
	root: Node,
	origin: Vec3,
	ray: Vec3,
	inverse: Vec3,
	best: { t: number; triangle: Triangle | null },
) {
	let top = 0;
	const rootEntry = entry(root, origin, ray, inverse, Infinity);
	if (rootEntry === Infinity) return;
	stackNodes[top] = root;
	stackEntries[top++] = rootEntry;
	while (top > 0) {
		const node = stackNodes[--top]!;
		if (stackEntries[top]! >= best.t) continue;
		if (node.triangles) {
			for (const triangle of node.triangles) {
				const t = intersect(triangle, origin, ray, best.t);
				if (t > 0 && t < best.t) {
					best.t = t;
					best.triangle = triangle;
				}
			}
			continue;
		}
		const low = entry(node.low!, origin, ray, inverse, best.t);
		const high = entry(node.high!, origin, ray, inverse, best.t);
		if (top + 2 > stackEntries.length) {
			const grown = new Float64Array(2 * stackEntries.length);
			grown.set(stackEntries);
			stackEntries = grown;
		}
		// Push the farther child first so the nearer one is visited next.
		const lowFirst = low <= high;
		const farEntry = lowFirst ? high : low;
		const nearEntry = lowFirst ? low : high;
		if (farEntry !== Infinity) {
			stackNodes[top] = lowFirst ? node.high! : node.low!;
			stackEntries[top++] = farEntry;
		}
		if (nearEntry !== Infinity) {
			stackNodes[top] = lowFirst ? node.low! : node.high!;
			stackEntries[top++] = nearEntry;
		}
	}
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

/** The outward normal where a ray meets an exact surface at `distance`, one of its roots. */
function exactNormal(surface: WorldSurface, origin: Vec3, ray: Vec3, distance: number): Vec3 {
	const roots = intersectSurface(origin, ray, surface);
	const root = roots?.find((candidate) => candidate.distance === distance);
	const at: Vec3 = [
		origin[0] + distance * ray[0],
		origin[1] + distance * ray[1],
		origin[2] + distance * ray[2],
	];
	return (root && surfacePoint(surface, root.part, at)?.normal) ?? [-ray[0], -ray[1], -ray[2]];
}

export function createSurfaceOcclusion(source: readonly SurfaceTriangle[]) {
	if (source.length === 0)
		return {
			blocked: () => false,
			closest: (_o: Vec3, _r: Vec3, _i: Vec3, _f?: Vec3, _p?: { index: number }) => 0,
			visit: (() => {}) as TriangleVisit,
		};
	const root = tree(
		source.map((triangle, index) => {
			const { a, b, c } = triangle;
			return {
				...triangle,
				index,
				u: difference(b, a),
				v: difference(c, a),
				centre: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3],
			};
		}),
	);
	return {
		blocked: (origin: Vec3, ray: Vec3, inverse: Vec3) => trace(root, origin, ray, inverse),
		/** Signed nearest distance (negative = back face, 0 = escape). `facing`
		 * receives the hit plane's unit normal on the origin's side and
		 * `primitive.index` the hit triangle's index in `source`. */
		closest(
			origin: Vec3,
			ray: Vec3,
			inverse: Vec3,
			facing?: [number, number, number],
			primitive?: { index: number },
		): number {
			const best = { t: Infinity, triangle: null as Triangle | null };
			nearest(root, origin, ray, inverse, best);
			const triangle = best.triangle;
			if (triangle === null) return 0;
			if (primitive) primitive.index = triangle.index;
			const { u, v, exact } = triangle;
			const outward = exact ? exactNormal(exact, origin, ray, best.t) : null;
			const nx = outward ? outward[0] : u[1] * v[2] - u[2] * v[1];
			const ny = outward ? outward[1] : u[2] * v[0] - u[0] * v[2];
			const nz = outward ? outward[2] : u[0] * v[1] - u[1] * v[0];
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
