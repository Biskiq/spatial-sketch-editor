import { convexPiecesOf } from '../../room/region/form-partition';
import type { LayoutVec2 } from '../coordinates';
import { orientXZ } from '../robust-orientation';

const MIN_PIECE_AREA = 1e-12;

export function signedArea(ring: readonly LayoutVec2[]): number {
	const origin = ring[0];
	if (!origin) return 0;
	let area = 0;
	for (let i = 1; i + 1 < ring.length; i++) {
		area += orientXZ(origin, ring[i]!, ring[i + 1]!);
	}
	return area / 2;
}

export function convexRings(ring: LayoutVec2[]): LayoutVec2[][] {
	if (ring.length < 3) return [];
	const ccw = signedArea(ring) < 0 ? [...ring].reverse() : ring;
	// Preserve a convex boundary and its authored stations. Ear clipping is
	// required only for rings a half-plane may split into several components.
	if (
		ccw.every((a, i) => orientXZ(a, ccw[(i + 1) % ccw.length]!, ccw[(i + 2) % ccw.length]!) >= 0)
	) {
		return signedArea(ccw) >= MIN_PIECE_AREA ? [ccw] : [];
	}
	const convex = convexPiecesOf(ccw);
	return (
		convex?.pieces
			.map((piece) => piece.map((key) => convex.field.point.get(key)!))
			.filter((piece) => signedArea(piece) >= MIN_PIECE_AREA) ?? []
	);
}

function samePoint(a: LayoutVec2, b: LayoutVec2): boolean {
	return a[0] === b[0] && a[1] === b[1];
}

/** Classify by exact orientation; calculate crossings in float64. */
function halfPlane(
	ring: LayoutVec2[],
	a: LayoutVec2,
	b: LayoutVec2,
	sign: 1 | -1,
): LayoutVec2[] | null {
	const distances = ring.map((p) => sign * orientXZ(a, b, p));
	if (distances.every((d) => d >= 0)) return ring;
	if (distances.every((d) => d <= 0)) return null;
	const out: LayoutVec2[] = [];
	for (let i = 0; i < ring.length; i++) {
		const j = (i + 1) % ring.length;
		const p = ring[i]!;
		const q = ring[j]!;
		const dp = distances[i]!;
		const dq = distances[j]!;
		if (dp >= 0) out.push(p);
		if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
			// Use the same endpoint order on either side of a shared edge.
			const forward = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]);
			const [start, end, d0, d1] = forward ? [p, q, dp, dq] : [q, p, dq, dp];
			const t = d0 / (d0 - d1);
			out.push([
				a[0] === b[0] ? a[0] : start[0] + (end[0] - start[0]) * t,
				a[1] === b[1] ? a[1] : start[1] + (end[1] - start[1]) * t,
			]);
		}
	}
	const unique = out.filter((point, i) => !samePoint(point, out[(i + 1) % out.length]!));
	return unique.length >= 3 && signedArea(unique) >= MIN_PIECE_AREA ? unique : null;
}

type Box = readonly [number, number, number, number];
const boxes = new WeakMap<readonly LayoutVec2[], Box>();
function boxOf(ring: readonly LayoutVec2[]): Box {
	let box = boxes.get(ring);
	if (box) return box;
	let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const [x, z] of ring) {
		x0 = Math.min(x0, x);
		z0 = Math.min(z0, z);
		x1 = Math.max(x1, x);
		z1 = Math.max(z1, z);
	}
	boxes.set(ring, (box = [x0, z0, x1, z1]));
	return box;
}

/** Boxes meeting in at most an edge cannot share interior area. */
function interiorsMayMeet(a: readonly LayoutVec2[], b: readonly LayoutVec2[]): boolean {
	const p = boxOf(a);
	const q = boxOf(b);
	return p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];
}

function intersectConvex(subject: LayoutVec2[], cutter: LayoutVec2[]): LayoutVec2[] | null {
	if (!interiorsMayMeet(subject, cutter)) return null;
	let kept: LayoutVec2[] | null = subject;
	for (let i = 0; i < cutter.length && kept; i++) {
		kept = halfPlane(kept, cutter[i]!, cutter[(i + 1) % cutter.length]!, 1);
	}
	return kept;
}

export function intersectRings(subjects: LayoutVec2[][], cutters: LayoutVec2[][]): LayoutVec2[][] {
	return subjects.flatMap((subject) =>
		cutters.flatMap((cutter) => {
			const ring = intersectConvex(subject, cutter);
			return ring ? [ring] : [];
		}),
	);
}

/** Subtract a union of convex rings; pieces with no interior intersection stay whole. */
export function subtractRings(subjects: LayoutVec2[][], cutters: LayoutVec2[][]): LayoutVec2[][] {
	let remaining = subjects;
	for (const cutter of cutters) {
		remaining = remaining.flatMap((subject) => {
			if (!intersectConvex(subject, cutter)) return [subject];
			const outside: LayoutVec2[][] = [];
			let inside: LayoutVec2[] | null = subject;
			for (let i = 0; i < cutter.length && inside; i++) {
				const a = cutter[i]!;
				const b = cutter[(i + 1) % cutter.length]!;
				const piece = halfPlane(inside, a, b, -1);
				if (piece) outside.push(piece);
				inside = halfPlane(inside, a, b, 1);
			}
			return outside;
		});
	}
	return remaining;
}
