/**
 * `slab-clip.ts` — clipping by the four affine half-planes of the Section slab.
 *
 * ```text
 * u + L <= 0      L - u <= 0      w - ε <= 0      D - w <= 0
 * ```
 *
 * Convex subjects use Sutherland–Hodgman: convex ∩ convex is one convex piece,
 * so S–H is exact for them and cannot bridge. Concave subjects take the existing
 * exact `form-partition.ts` path — ear-clip into convex pieces, split each piece
 * at one level of an affine field, merge the kept pieces back into maximal simple
 * loops. That is what keeps a disconnected slab intersection as several simple
 * loops instead of one ring joined by zero-width bridges.
 *
 * Edge provenance is explicit: an output edge is clip-generated iff it is not
 * part of an original edge and lies on a clip line. It is never drawn.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import {
	boundaryLoops,
	convexPiecesOf,
	splitAtLevel,
	type LevelField,
} from '../../room/region/form-partition';
import { SECTION_STATION_EPSILON } from './frame';

/** `value = a·x + b·y + c`; the kept side is `value <= 0`. */
export type ClipField = {
	readonly a: number;
	readonly b: number;
	readonly c: number;
	readonly tag: string;
};

export type ClipEdgeFlags = readonly boolean[];

function value(field: ClipField, point: LayoutVec2): number {
	return field.a * point[0] + field.b * point[1] + field.c;
}

function dedupeConsecutive(points: readonly LayoutVec2[]): LayoutVec2[] {
	const out: LayoutVec2[] = [];
	for (const point of points) {
		const last = out[out.length - 1];
		if (
			last !== undefined &&
			Math.abs(last[0] - point[0]) <= SECTION_STATION_EPSILON &&
			Math.abs(last[1] - point[1]) <= SECTION_STATION_EPSILON
		) {
			continue;
		}
		out.push([point[0], point[1]]);
	}
	if (out.length > 1) {
		const first = out[0]!;
		const last = out[out.length - 1]!;
		if (
			Math.abs(first[0] - last[0]) <= SECTION_STATION_EPSILON &&
			Math.abs(first[1] - last[1]) <= SECTION_STATION_EPSILON
		) {
			out.pop();
		}
	}
	return out;
}

/** Sutherland–Hodgman for a convex subject. Returns `[]` when nothing is kept. */
export function clipConvex2(
	points: readonly LayoutVec2[],
	fields: readonly ClipField[],
): LayoutVec2[] {
	let current = dedupeConsecutive(points);
	for (const field of fields) {
		if (current.length < 3) return [];
		const next: LayoutVec2[] = [];
		for (let index = 0; index < current.length; index++) {
			const a = current[index]!;
			const b = current[(index + 1) % current.length]!;
			const va = value(field, a);
			const vb = value(field, b);
			if (va <= 0) next.push(a);
			if (va < 0 !== vb < 0) {
				const amount = va / (va - vb);
				next.push([a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount]);
			}
		}
		current = dedupeConsecutive(next);
	}
	return current.length >= 3 ? current : [];
}

/**
 * The exact concave clip: one simple loop per connected component, with no
 * bridge, no zero-area piece and no dropped component.
 */
export function clipConcave2(
	points: readonly LayoutVec2[],
	fields: readonly ClipField[],
): LayoutVec2[][] {
	// The partition entry point needs a CCW ring. The caller's 2D frame may flip
	// orientation (the `(u, w)` chart is left-handed), so normalise here.
	const ring = loopArea(points) < 0 ? [...points].reverse() : points;
	const built = convexPiecesOf(ring);
	if (built === null) return [];
	const field: LevelField = {
		point: new Map(built.field.point),
		value: new Map(built.field.value),
	};
	let pieces = built.pieces.map((piece) => [...piece]);
	for (const clip of fields) {
		if (pieces.length === 0) return [];
		for (const [key, point] of field.point) {
			field.value.set(key, clip.a * point[0] + clip.b * point[1] + clip.c);
		}
		pieces = splitAtLevel(field, pieces, 0, clip.tag).below;
	}
	if (pieces.length === 0) return [];
	const loops = boundaryLoops(pieces);
	if (loops === null) return [];
	const out: LayoutVec2[][] = [];
	for (const loop of loops) {
		const ring = loop.map((key) => field.point.get(key)!);
		const cleaned = dedupeConsecutive(ring);
		if (cleaned.length >= 3) out.push(cleaned);
	}
	return out;
}

function pointLineDistance(point: LayoutVec2, a: LayoutVec2, b: LayoutVec2): number {
	const dx = b[0] - a[0];
	const dz = b[1] - a[1];
	const length = Math.hypot(dx, dz);
	if (!(length > 0)) return Math.hypot(point[0] - a[0], point[1] - a[1]);
	return Math.abs((point[0] - a[0]) * dz - (point[1] - a[1]) * dx) / length;
}

function withinSegment(point: LayoutVec2, a: LayoutVec2, b: LayoutVec2): boolean {
	const dx = b[0] - a[0];
	const dz = b[1] - a[1];
	const squared = dx * dx + dz * dz;
	if (!(squared > 0)) {
		return Math.hypot(point[0] - a[0], point[1] - a[1]) <= SECTION_STATION_EPSILON;
	}
	const amount = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / squared;
	return amount >= -1e-6 && amount <= 1 + 1e-6;
}

/** Whether `a -> b` is a subsegment of one edge of `ring`. */
function onOriginalEdge(a: LayoutVec2, b: LayoutVec2, ring: readonly LayoutVec2[]): boolean {
	for (let index = 0; index < ring.length; index++) {
		const from = ring[index]!;
		const to = ring[(index + 1) % ring.length]!;
		if (pointLineDistance(a, from, to) > 1e-7) continue;
		if (pointLineDistance(b, from, to) > 1e-7) continue;
		if (!withinSegment(a, from, to) || !withinSegment(b, from, to)) continue;
		return true;
	}
	return false;
}

function onClipLine(a: LayoutVec2, b: LayoutVec2, fields: readonly ClipField[]): boolean {
	for (const field of fields) {
		if (Math.abs(value(field, a)) <= 1e-7 && Math.abs(value(field, b)) <= 1e-7) {
			return true;
		}
	}
	return false;
}

/**
 * `clipEdges[i]` for the edge `points[i] -> points[i + 1]`.
 *
 * An original edge lying exactly on a clip line stays a feature edge: original
 * provenance wins over "on a clip line".
 */
export function markClipEdges(
	points: readonly LayoutVec2[],
	original: readonly LayoutVec2[],
	fields: readonly ClipField[],
): boolean[] {
	const flags: boolean[] = [];
	for (let index = 0; index < points.length; index++) {
		const a = points[index]!;
		const b = points[(index + 1) % points.length]!;
		flags.push(!onOriginalEdge(a, b, original) && onClipLine(a, b, fields));
	}
	return flags;
}

/** Signed area of a 2D loop. */
export function loopArea(points: readonly LayoutVec2[]): number {
	let sum = 0;
	for (let index = 0; index < points.length; index++) {
		const a = points[index]!;
		const b = points[(index + 1) % points.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return sum / 2;
}
