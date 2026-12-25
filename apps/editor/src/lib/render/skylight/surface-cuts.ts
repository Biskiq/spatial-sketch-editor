import type { Vec3 } from '../atmosphere/types';
import { dot } from './sampling';
import { MAX_CHART_CUTS, SURFACE_ORIGIN_OFFSET, type SurfaceChart } from './surface-layout';
import { cylinderPrism } from '../optics/exact-surface';
import type { TriangleVisit } from './surface-rays';

type Point = readonly [number, number];
export type ChartCut = readonly [number, number, number, number];
const TOLERANCE = 1e-7;
/** Sides of the outline a cylinder cuts from a chart it stands on; a chart holds 16 cuts. */
const CYLINDER_CUTS = 12;

function difference(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function interpolate(a: Vec3, b: Vec3, t: number): Vec3 {
	return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function slice(chart: SurfaceChart, a: Vec3, b: Vec3, c: Vec3): Point[] {
	const points: Point[] = [];
	const plane = (p: Vec3) => dot(difference(p, chart.anchor), chart.normal) - SURFACE_ORIGIN_OFFSET;
	for (const [from, to] of [
		[a, b],
		[b, c],
		[c, a],
	] as const) {
		const d = plane(from);
		const e = plane(to);
		if (d < 0 === e < 0) continue;
		const p = difference(interpolate(from, to, d / (d - e)), chart.anchor);
		points.push([dot(p, chart.inverseU), dot(p, chart.inverseV)]);
	}
	return points;
}

function clip([a, b]: [Point, Point], rectangle: boolean): ChartCut | null {
	const boundaries = rectangle ? [a[0], a[1], 1 - a[0], 1 - a[1]] : [a[0], a[1], 1 - a[0] - a[1]];
	const ends = rectangle ? [b[0], b[1], 1 - b[0], 1 - b[1]] : [b[0], b[1], 1 - b[0] - b[1]];
	let low = 0;
	let high = 1;
	for (const [i, start] of boundaries.entries()) {
		const end = ends[i]!;
		// A cut lying on a chart edge cannot separate its interior taps.
		if (Math.max(start, end) <= TOLERANCE) return null;
		if (start < 0) low = Math.max(low, start / (start - end));
		if (end < 0) high = Math.min(high, start / (start - end));
	}
	if (high - low <= TOLERANCE) return null;
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	if (Math.hypot(dx, dy) * (high - low) <= TOLERANCE) return null;
	return [a[0] + low * dx, a[1] + low * dy, a[0] + high * dx, a[1] + high * dy];
}

function unite(a: ChartCut, b: ChartCut): ChartCut | null {
	const dx = a[2] - a[0];
	const dy = a[3] - a[1];
	const length = Math.hypot(dx, dy);
	const ux = dx / length;
	const uy = dy / length;
	const from = [b[0] - a[0], b[1] - a[1]] as const;
	const to = [b[2] - a[0], b[3] - a[1]] as const;
	const distance = ([x, y]: Point) => Math.abs(ux * y - uy * x);
	if (distance(from) > TOLERANCE || distance(to) > TOLERANCE) return null;
	const t0 = from[0] * ux + from[1] * uy;
	const t1 = to[0] * ux + to[1] * uy;
	if (Math.max(t0, t1) < -TOLERANCE || Math.min(t0, t1) > length + TOLERANCE) return null;
	const low = Math.min(0, t0, t1);
	const high = Math.max(length, t0, t1);
	return [a[0] + low * ux, a[1] + low * uy, a[0] + high * ux, a[1] + high * uy];
}

function append(cuts: ChartCut[], next: ChartCut) {
	// Merge actual contiguous intersections. A gap remains a gap in the chart.
	for (let i = 0; i < cuts.length; ) {
		const merged = unite(cuts[i]!, next);
		if (merged) {
			next = merged;
			cuts.splice(i, 1);
			i = 0;
		} else {
			i++;
		}
	}
	cuts.push(next);
}

/**
 * Intersect actual opaque blockers with the plane of the offset chart taps.
 * A receiver crossed by more blockers than one chart can carry keeps its
 * longest cuts: the chart stays in the complete field, and the short cuts it
 * drops only let interpolation run across those blockers (`trimmed`). Every
 * blocker still occludes the traced samples.
 */
export function chartCuts(
	chart: SurfaceChart,
	visit: TriangleVisit,
): { cuts: ChartCut[]; trimmed: boolean } {
	const { anchor, normal, edgeU, edgeV } = chart;
	const limit = (reduce: typeof Math.min, axis: number) => {
		const shift = anchor[axis]! + normal[axis]! * SURFACE_ORIGIN_OFFSET;
		const u = edgeU[axis]!;
		const v = edgeV[axis]!;
		return shift + reduce(0, u, v, chart.rectangle ? u + v : 0);
	};
	const min = [0, 1, 2].map((i) => limit(Math.min, i) - TOLERANCE) as unknown as Vec3;
	const max = [0, 1, 2].map((i) => limit(Math.max, i) + TOLERANCE) as unknown as Vec3;
	const cuts: ChartCut[] = [];
	const cutBy = (a: Vec3, b: Vec3, c: Vec3) => {
		const points = slice(chart, a, b, c);
		if (points.length !== 2) return;
		const cut = clip([points[0]!, points[1]!], chart.rectangle);
		if (cut) append(cuts, cut);
	};
	visit(min, max, (triangle) => {
		// A curved face is admitted only clear of the tap plane (`SURFACE_CLEARANCE`), but a
		// cylinder may stand on this very surface: its outline there is cut by a prism.
		if (triangle.coverage || triangle.exact?.kind === 'sphere') return true;
		if (triangle.exact) {
			const faces = cylinderPrism(triangle.exact, CYLINDER_CUTS);
			const corner = (at: number): Vec3 => [faces[at]!, faces[at + 1]!, faces[at + 2]!];
			for (let f = 0; f < faces.length; f += 12) cutBy(corner(f), corner(f + 3), corner(f + 6));
			return cuts.length <= 4 * MAX_CHART_CUTS;
		}
		cutBy(triangle.a, triangle.b, triangle.c);
		// Bound the visit; the longest cuts found so far are kept.
		return cuts.length <= 4 * MAX_CHART_CUTS;
	});
	if (cuts.length <= MAX_CHART_CUTS) return { cuts, trimmed: false };
	const length = ([u0, v0, u1, v1]: ChartCut) => {
		const du = u1 - u0;
		const dv = v1 - v0;
		return Math.hypot(
			du * edgeU[0]! + dv * edgeV[0]!,
			du * edgeU[1]! + dv * edgeV[1]!,
			du * edgeU[2]! + dv * edgeV[2]!,
		);
	};
	const kept = cuts
		.map((cut, index) => ({ cut, index, length: length(cut) }))
		.sort((a, b) => b.length - a.length || a.index - b.index)
		.slice(0, MAX_CHART_CUTS)
		.sort((a, b) => a.index - b.index)
		.map(({ cut }) => cut);
	return { cuts: kept, trimmed: true };
}
