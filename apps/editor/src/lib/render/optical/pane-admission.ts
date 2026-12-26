/**
 * G2 · the one evaluated pane-admission decision.
 *
 * Playback (`frame-optics.ts`) and the V1 producer (`optics/capture.ts`) call
 * this module on the same **evaluated world triangles**, so a pane cannot be
 * admitted by one consumer and refused by another. The decision is geometric
 * only: a qualified pane is planar within 1 mm, one interface thick, and does
 * not overlap another qualified pane on the same plane. Camera-dependent
 * usability (near clip, edge-on) belongs to playback and is reported there,
 * never folded into this answer.
 *
 * A refusal is not a silent omission. Playback keeps the pane's authored opaque
 * response and reports a stable reason; V1 emits an `unsupported` surface with
 * the same reason, so D1 labels every receiver behind it instead of inventing
 * transmission.
 *
 * The module is three-free: plain arrays in, plain data out. The triangles
 * themselves come from `pane-geometry.ts`.
 */

export type Vec3 = readonly [number, number, number];

export type PaneRefusal = 'nonplanar' | 'thick' | 'overlapping' | 'multi-material';

export type PanePlane = {
	/** Unit normal, canonically oriented so parallel panes share one basis. */
	readonly normal: Vec3;
	/** `normal · p` for every point on the plane. */
	readonly constant: number;
};

/** A pane's rectangle in its own canonical plane basis, with world corners. */
export type PaneFootprint = {
	readonly u: Vec3;
	readonly v: Vec3;
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
	readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
};

export type PaneQualified = {
	readonly status: 'qualified';
	readonly plane: PanePlane;
	/** Summed world area of the accepted triangles, m². */
	readonly area: number;
	readonly footprint: PaneFootprint;
};

export type PaneRefused = {
	readonly status: 'refused';
	readonly reason: PaneRefusal;
};

export type PaneAdmission = PaneQualified | PaneRefused;

/** A second parallel layer at least this share of the area is a slab, not a sheet. */
const SECOND_LAYER_AREA = 0.05;
/** A parallel layer is distinct once it is this far from the dominant one, m. */
const LAYER_SEPARATION = 1e-3;
/** Every accepted vertex lies this close to its layer's plane, m. */
const PLANE_TOLERANCE = 1e-3;
/** Triangles deviating more than this from the fitted normal are not coplanar. */
const PARALLEL_COSINE = 0.9995;
const DEGENERATE_AREA = 1e-12;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 | null => {
	const l = length(a);
	if (!(l > 0) || !Number.isFinite(l)) return null;
	return [a[0] / l, a[1] / l, a[2] / l];
};

/** Canonical normal sign: the first non-zero component of x, y, z is positive. */
function canonical(normal: Vec3, constant: number): { normal: Vec3; constant: number } {
	for (const value of normal) {
		if (Math.abs(value) > 1e-12) {
			return value < 0
				? { normal: [-normal[0], -normal[1], -normal[2]], constant: -constant }
				: { normal, constant };
		}
	}
	return { normal, constant };
}

function basisOf(normal: Vec3): { u: Vec3; v: Vec3 } {
	const axes: Vec3[] = [
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
	let axis = axes[0]!;
	for (const candidate of axes)
		if (Math.abs(dot(candidate, normal)) < Math.abs(dot(axis, normal))) axis = candidate;
	const u = unit(cross(normal, axis))!;
	return { u, v: cross(normal, u) };
}

/**
 * Evaluate one occurrence's evaluated world triangles.
 *
 * Acceptance: one parallel layer holding at least 95 % of the area, every
 * accepted vertex within 1 mm of that layer's plane, and a positive area.
 * Two or more parallel layers each holding at least 5 % are `thick` (the
 * interface is not a sheet); any larger deviation from the fitted normal or
 * from the layer plane is `nonplanar`. A degenerate surface is `nonplanar`.
 */
export function evaluatePaneGeometry(
	points: readonly number[] | Float32Array,
	triangles: readonly number[] | Uint32Array,
): PaneAdmission {
	const vertexCount = Math.floor(points.length / 3);
	let totalArea = 0;
	type Triangle = {
		a: Vec3;
		b: Vec3;
		c: Vec3;
		normal: Vec3;
		area: number;
	};
	const faces: Triangle[] = [];
	for (let t = 0; t + 2 < triangles.length; t += 3) {
		const ia = triangles[t]!;
		const ib = triangles[t + 1]!;
		const ic = triangles[t + 2]!;
		if (ia >= vertexCount || ib >= vertexCount || ic >= vertexCount) continue;
		const a: Vec3 = [points[ia * 3]!, points[ia * 3 + 1]!, points[ia * 3 + 2]!];
		const b: Vec3 = [points[ib * 3]!, points[ib * 3 + 1]!, points[ib * 3 + 2]!];
		const c: Vec3 = [points[ic * 3]!, points[ic * 3 + 1]!, points[ic * 3 + 2]!];
		if (![...a, ...b, ...c].every(Number.isFinite))
			return { status: 'refused', reason: 'nonplanar' };
		const normal = cross(sub(b, a), sub(c, a));
		const area = length(normal) / 2;
		if (!(area > DEGENERATE_AREA)) continue;
		const unitNormal = unit(normal);
		if (unitNormal === null) return { status: 'refused', reason: 'nonplanar' };
		faces.push({ a, b, c, normal: unitNormal, area });
		totalArea += area;
	}
	if (!(totalArea > DEGENERATE_AREA) || faces.length === 0)
		return { status: 'refused', reason: 'nonplanar' };
	// Fit the plane from the largest triangle's normal, aligning every other
	// normal to it. Summing raw normals would cancel on a double-sided interface
	// (two parallel faces with opposite winding) and call a slab degenerate.
	const anchor = faces.reduce((largest, face) => (face.area > largest.area ? face : largest));
	const sum: [number, number, number] = [0, 0, 0];
	for (const face of faces) {
		const sign = dot(face.normal, anchor.normal) < 0 ? -1 : 1;
		for (let axis = 0; axis < 3; axis += 1) sum[axis]! += face.normal[axis]! * face.area * sign;
	}
	const fitted = unit(sum);
	if (fitted === null) return { status: 'refused', reason: 'nonplanar' };
	const canonicalFit = canonical(fitted, 0);
	const normal = canonicalFit.normal;

	const parallel = faces.filter((face) => Math.abs(dot(face.normal, normal)) >= PARALLEL_COSINE);
	const nonParallelArea = totalArea - parallel.reduce((total, face) => total + face.area, 0);
	// A plane's normals agree to floating-point noise; a real fold does not.
	if (nonParallelArea > totalArea * 1e-3) return { status: 'refused', reason: 'nonplanar' };

	// Cluster the parallel triangles by their plane offset. A slab has two large
	// clusters; a warped sheet has one cluster whose vertices leave its plane.
	const samples = parallel
		.map((face) => {
			const centroid: Vec3 = [
				(face.a[0] + face.b[0] + face.c[0]) / 3,
				(face.a[1] + face.b[1] + face.c[1]) / 3,
				(face.a[2] + face.b[2] + face.c[2]) / 3,
			];
			return { face, offset: dot(normal, centroid), area: face.area };
		})
		.sort((a, b) => a.offset - b.offset);
	const clusters: { offset: number; area: number; members: typeof samples }[] = [];
	for (const sample of samples) {
		const last = clusters[clusters.length - 1];
		if (last && sample.offset - last.offset <= LAYER_SEPARATION) {
			last.area += sample.area;
			last.members.push(sample);
			// The cluster centroid stays on the dominant layer: a running mean
			// weighted by area. It is only used to choose the plane, never to
			// admit a vertex, so a small drift cannot hide a second layer.
			last.offset += ((sample.offset - last.offset) * sample.area) / last.area;
		} else clusters.push({ offset: sample.offset, area: sample.area, members: [sample] });
	}
	clusters.sort((a, b) => b.area - a.area);
	const dominant = clusters[0]!;
	const significant = clusters.filter((cluster) => cluster.area >= totalArea * SECOND_LAYER_AREA);
	if (significant.length > 1) return { status: 'refused', reason: 'thick' };
	// Any second parallel layer, however small, is a second interface.
	if (clusters.some((cluster) => Math.abs(cluster.offset - dominant.offset) > LAYER_SEPARATION))
		return { status: 'refused', reason: 'thick' };
	if (dominant.area < totalArea * (1 - SECOND_LAYER_AREA))
		return { status: 'refused', reason: 'nonplanar' };

	// Every vertex of the accepted triangles must sit on the one layer plane.
	let layerOffset = 0;
	let layerArea = 0;
	for (const face of parallel) {
		const centroid: Vec3 = [
			(face.a[0] + face.b[0] + face.c[0]) / 3,
			(face.a[1] + face.b[1] + face.c[1]) / 3,
			(face.a[2] + face.b[2] + face.c[2]) / 3,
		];
		layerOffset += dot(normal, centroid) * face.area;
		layerArea += face.area;
	}
	layerOffset /= layerArea;
	for (const face of parallel)
		for (const vertex of [face.a, face.b, face.c])
			if (Math.abs(dot(normal, vertex) - layerOffset) > PLANE_TOLERANCE)
				return { status: 'refused', reason: 'nonplanar' };

	// The shared plane convention is `normal · x + constant = 0` (mirror-geometry.ts),
	// so the layer's signed offset appears with the opposite sign.
	const plane = { normal, constant: -layerOffset };
	const { u, v } = basisOf(normal);
	let minU = Infinity;
	let maxU = -Infinity;
	let minV = Infinity;
	let maxV = -Infinity;
	const project = (point: Vec3): [number, number] => [dot(point, u), dot(point, v)];
	for (const face of parallel)
		for (const vertex of [face.a, face.b, face.c]) {
			const [cu, cv] = project(vertex);
			minU = Math.min(minU, cu);
			maxU = Math.max(maxU, cu);
			minV = Math.min(minV, cv);
			maxV = Math.max(maxV, cv);
		}
	if (![minU, maxU, minV, maxV].every(Number.isFinite))
		return { status: 'refused', reason: 'nonplanar' };
	const at = (cu: number, cv: number): Vec3 => [
		u[0] * cu + v[0] * cv - normal[0] * plane.constant,
		u[1] * cu + v[1] * cv - normal[1] * plane.constant,
		u[2] * cu + v[2] * cv - normal[2] * plane.constant,
	];
	return {
		status: 'qualified',
		plane,
		area: layerArea,
		footprint: {
			u,
			v,
			minU,
			maxU,
			minV,
			maxV,
			corners: [at(minU, minV), at(maxU, minV), at(maxU, maxV), at(minU, maxV)],
		},
	};
}

/** Two qualified panes lie on the same plane within the admission tolerance. */
export function panesCoplanar(a: PaneQualified, b: PaneQualified): boolean {
	const cosine = 1 - 1e-6;
	return (
		dot(a.plane.normal, b.plane.normal) >= cosine &&
		Math.abs(a.plane.constant - b.plane.constant) <= 1e-3
	);
}

/**
 * Find coplanar pane pairs whose footprints overlap. Both panes are refused:
 * on one plane the raster and a query cannot agree which sheet a ray crossed,
 * so no transmission may be fabricated for either.
 *
 * Two panes on distinct planes, however close, are two interfaces and stay
 * qualified; each composes its own attenuation exactly once.
 */
export function findPaneOverlaps(panes: readonly (PaneQualified | null)[]): Set<number> {
	const refused = new Set<number>();
	for (let i = 0; i < panes.length; i += 1) {
		const a = panes[i];
		if (!a) continue;
		for (let j = i + 1; j < panes.length; j += 1) {
			const b = panes[j];
			if (!b || !panesCoplanar(a, b)) continue;
			// Both footprints are expressed in the same canonical basis when the
			// normals agree; project B's corners into A's basis to be exact even
			// for floating-point basis drift.
			let minU = Infinity;
			let maxU = -Infinity;
			let minV = Infinity;
			let maxV = -Infinity;
			for (const corner of b.footprint.corners) {
				const cu = dot(corner, a.footprint.u);
				const cv = dot(corner, a.footprint.v);
				minU = Math.min(minU, cu);
				maxU = Math.max(maxU, cu);
				minV = Math.min(minV, cv);
				maxV = Math.max(maxV, cv);
			}
			const overlap =
				minU < a.footprint.maxU - 1e-6 &&
				maxU > a.footprint.minU + 1e-6 &&
				minV < a.footprint.maxV - 1e-6 &&
				maxV > a.footprint.minV + 1e-6;
			if (overlap) {
				refused.add(i);
				refused.add(j);
			}
		}
	}
	return refused;
}

/**
 * Whether two qualified panes' projected footprints overlap on screen.
 *
 * This is the camera-dependent single-interface boundary: the frame stage draws
 * one sheet per pixel, so two panes on **distinct planes** whose projections
 * overlap would show one sheet's transmission where a ray crosses two. Playback
 * refuses both occurrences and reports the reason; V1 still evaluates the
 * physical multi-interface path. G3's ray traversal is the eventual answer.
 *
 * `viewProjection` is the camera's column-major `projection · view` matrix
 * (Three's `Matrix4.elements`). Corners behind the camera are clipped against
 * `w = ε`, then the two convex screen polygons are separated with SAT.
 */
export function projectedPaneOverlap(
	viewProjection: ArrayLike<number>,
	a: PaneQualified,
	b: PaneQualified,
): boolean {
	// Coplanar pairs are the admission's business, not the single-interface
	// playback boundary; a ray crosses one plane at most once.
	if (panesCoplanar(a, b)) return false;
	const project = (footprint: PaneFootprint) => clipToScreen(viewProjection, footprint.corners);
	const left = project(a.footprint);
	const right = project(b.footprint);
	if (left.length < 3 || right.length < 3) return false;
	const screen: readonly ScreenPoint[] = [
		[-1, -1],
		[1, -1],
		[1, 1],
		[-1, 1],
	];
	return convexOverlap(left, screen) && convexOverlap(right, screen) && convexOverlap(left, right);
}

/**
 * The part of the screen a qualified pane covers, in clip coordinates and with `margin` on every
 * side: `[left, bottom, right, top]` within ±1, or `null` when none of it is on the screen.
 */
export function projectedPaneBounds(
	viewProjection: ArrayLike<number>,
	{ footprint }: PaneQualified,
	margin: readonly [number, number],
): readonly [number, number, number, number] | null {
	const points = clipToScreen(viewProjection, footprint.corners);
	const along = (axis: 0 | 1) => points.map((point) => point[axis]);
	const [left, right] = [Math.min(...along(0)) - margin[0], Math.max(...along(0)) + margin[0]];
	const [bottom, top] = [Math.min(...along(1)) - margin[1], Math.max(...along(1)) + margin[1]];
	if (!(left < 1 && right > -1 && bottom < 1 && top > -1)) return null;
	return [Math.max(-1, left), Math.max(-1, bottom), Math.min(1, right), Math.min(1, top)];
}

type ScreenPoint = readonly [number, number];
/** Clip in homogeneous space so a pane that crosses the camera plane is safe. */
const NEAR_W = 1e-6;

function clipToScreen(viewProjection: ArrayLike<number>, corners: readonly Vec3[]): ScreenPoint[] {
	const m = viewProjection;
	const homogeneous = corners.map((corner): [number, number, number, number] => {
		const [x, y, z] = corner;
		return [
			m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
			m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
			m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
			m[3]! * x + m[7]! * y + m[11]! * z + m[15]!,
		];
	});
	const clipped: [number, number, number, number][] = [];
	for (let i = 0; i < homogeneous.length; i += 1) {
		const current = homogeneous[i]!;
		const next = homogeneous[(i + 1) % homogeneous.length]!;
		const currentIn = current[3] >= NEAR_W;
		const nextIn = next[3] >= NEAR_W;
		if (currentIn) clipped.push(current);
		if (currentIn !== nextIn) {
			const t = (NEAR_W - current[3]) / (next[3] - current[3]);
			clipped.push([
				current[0] + t * (next[0] - current[0]),
				current[1] + t * (next[1] - current[1]),
				current[2] + t * (next[2] - current[2]),
				NEAR_W,
			]);
		}
	}
	return clipped.map(([x, y, , w]) => [x / w, y / w] as const);
}

/** Strict SAT overlap of two convex polygons; touching edges do not overlap. */
function convexOverlap(a: readonly ScreenPoint[], b: readonly ScreenPoint[]): boolean {
	const eps = 1e-9;
	for (const polygon of [a, b]) {
		for (let i = 0; i < polygon.length; i += 1) {
			const p = polygon[i]!;
			const q = polygon[(i + 1) % polygon.length]!;
			const nx = -(q[1] - p[1]);
			const ny = q[0] - p[0];
			const project = (points: readonly ScreenPoint[]) => {
				let min = Infinity;
				let max = -Infinity;
				for (const [x, y] of points) {
					const value = x * nx + y * ny;
					min = Math.min(min, value);
					max = Math.max(max, value);
				}
				return [min, max] as const;
			};
			const [minA, maxA] = project(a);
			const [minB, maxB] = project(b);
			if (maxA <= minB + eps || maxB <= minA + eps) return false;
		}
	}
	return true;
}
