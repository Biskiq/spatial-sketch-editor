/**
 * `frame.ts` — the Section coordinate frame and line geometry (C.3).
 *
 * ```text
 * u = (p - origin) · along          along the cut
 * w = -(p - origin) · normal        depth behind the cut
 * v = worldY - datumMeters          height on the sheet
 * p(u, w) = origin + along·u - normal·w
 * ```
 *
 * The **evaluated line** is `L_ε: w = ε` with `ε = LAYOUT_SLICE_CONTACT_METERS`,
 * the same plane SL2's caps use. The sheet draws at `w = 0`; the 0.1 mm offset is
 * never drawn and `u` is the same coordinate on both lines.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import { LAYOUT_SLICE_CONTACT_METERS } from '../../room/region-validation';
import type { Vec3 } from '../../kernel/types';
import type { SectionParameters, SectionVec2 } from './types';

/** The evaluated line's depth. */
export const SECTION_CONTACT_METERS = LAYOUT_SLICE_CONTACT_METERS;

/** A station along a line is the same station within this many metres. */
export const SECTION_STATION_EPSILON = 1e-9;

export type SectionFrame = {
	readonly parameters: SectionParameters;
	/** A plan point on the evaluated line `L_ε`. */
	readonly lineOrigin: LayoutVec2;
	u(point: LayoutVec2): number;
	w(point: LayoutVec2): number;
	v(y: number): number;
	/** Plan point at `(u, w)`. */
	planAt(u: number, w: number): LayoutVec2;
	/** World point at `(u, w, v)`. */
	pointAt(u: number, w: number, v: number): Vec3;
	/** Section point of a world point. */
	sectionPoint(point: Vec3): SectionVec2;
	/** Depth of a world point on the Section plane. */
	depth(point: Vec3): number;
};

export function createSectionFrame(parameters: SectionParameters): SectionFrame {
	const [ox, oz] = parameters.origin;
	const [ax, az] = parameters.along;
	const [nx, nz] = parameters.normal;
	const lineOrigin: LayoutVec2 = [
		ox - nx * SECTION_CONTACT_METERS,
		oz - nz * SECTION_CONTACT_METERS,
	];
	const u = (point: LayoutVec2): number => (point[0] - ox) * ax + (point[1] - oz) * az;
	const w = (point: LayoutVec2): number => -((point[0] - ox) * nx + (point[1] - oz) * nz);
	return {
		parameters,
		lineOrigin,
		u,
		w,
		v: (y: number): number => y - parameters.datumMeters,
		planAt: (atU: number, atW: number): LayoutVec2 => [
			ox + ax * atU - nx * atW,
			oz + az * atU - nz * atW,
		],
		pointAt: (atU: number, atW: number, atV: number): Vec3 => [
			ox + ax * atU - nx * atW,
			parameters.datumMeters + atV,
			oz + az * atU - nz * atW,
		],
		sectionPoint: (point: Vec3): SectionVec2 => [
			(point[0] - ox) * ax + (point[2] - oz) * az,
			point[1] - parameters.datumMeters,
		],
		depth: (point: Vec3): number => -((point[0] - ox) * nx + (point[2] - oz) * nz),
	};
}

/** The left normal of a plan direction, used for signed distance to a line. */
function leftNormal(direction: LayoutVec2): LayoutVec2 {
	return [-direction[1], direction[0]];
}

function dot(left: LayoutVec2, right: LayoutVec2): number {
	return left[0] * right[0] + left[1] * right[1];
}

/**
 * The point-in-polygon test used between critical stations. The midpoint is
 * never on a boundary by construction (critical stations include every edge
 * crossing and every collinear edge endpoint); a plain even-odd test is exact.
 */
export function pointInsideRing(point: LayoutVec2, ring: readonly LayoutVec2[]): boolean {
	let inside = false;
	for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
		const current = ring[index]!;
		const before = ring[previous]!;
		if (
			current[1] > point[1] !== before[1] > point[1] &&
			point[0] <
				((before[0] - current[0]) * (point[1] - current[1])) / (before[1] - current[1]) + current[0]
		) {
			inside = !inside;
		}
	}
	return inside;
}

export type LineInterval = { readonly start: number; readonly end: number };

/**
 * The sorted intervals of the infinite line `origin + t·along` covered by a
 * simple ring.
 *
 * Critical stations are the line's crossings with the ring's edges (including
 * a collinear edge's endpoints, and a vertex the line passes through). Each gap
 * between two consecutive stations is admitted by testing its own midpoint, and
 * adjacent covered gaps are merged. A gap across a real void is never bridged;
 * an interval that only touches another at a vertex stays one connected interval
 * exactly because its own midpoint is covered.
 */
export function lineIntervalsInRing(
	ring: readonly LayoutVec2[],
	origin: LayoutVec2,
	along: LayoutVec2,
): LineInterval[] {
	if (ring.length < 3) return [];
	const perpendicular = leftNormal(along);
	const stations: number[] = [];
	const stationOf = (point: LayoutVec2): number =>
		(point[0] - origin[0]) * along[0] + (point[1] - origin[1]) * along[1];
	for (let index = 0; index < ring.length; index++) {
		const a = ring[index]!;
		const b = ring[(index + 1) % ring.length]!;
		const da = dot([a[0] - origin[0], a[1] - origin[1]], perpendicular);
		const db = dot([b[0] - origin[0], b[1] - origin[1]], perpendicular);
		const ua = stationOf(a);
		const ub = stationOf(b);
		const onA = Math.abs(da) <= SECTION_STATION_EPSILON;
		const onB = Math.abs(db) <= SECTION_STATION_EPSILON;
		if (onA && onB) {
			stations.push(ua, ub);
			continue;
		}
		if (onA) {
			stations.push(ua);
			continue;
		}
		if (onB) {
			stations.push(ub);
			continue;
		}
		if (da < 0 !== db < 0) {
			const amount = da / (da - db);
			stations.push(ua + (ub - ua) * amount);
		}
	}
	if (stations.length < 2) return [];
	stations.sort((left, right) => left - right);
	const unique: number[] = [];
	for (const station of stations) {
		if (unique.length === 0 || station - unique[unique.length - 1]! > SECTION_STATION_EPSILON) {
			unique.push(station);
		}
	}
	const covered: boolean[] = [];
	for (let index = 0; index + 1 < unique.length; index++) {
		const start = unique[index]!;
		const end = unique[index + 1]!;
		if (!(end - start > SECTION_STATION_EPSILON)) {
			covered.push(false);
			continue;
		}
		const mid = (start + end) / 2;
		covered.push(pointInsideRing([origin[0] + along[0] * mid, origin[1] + along[1] * mid], ring));
	}
	const intervals: Array<{ start: number; end: number }> = [];
	for (let index = 0; index < covered.length; index++) {
		if (!covered[index]) continue;
		const start = unique[index]!;
		const end = unique[index + 1]!;
		const last = intervals[intervals.length - 1];
		if (last !== undefined && Math.abs(last.end - start) <= SECTION_STATION_EPSILON) {
			intervals[intervals.length - 1] = { start: last.start, end };
		} else {
			intervals.push({ start, end });
		}
	}
	return intervals;
}

/** Clip sorted line intervals to `[-halfLength, halfLength]`. */
export function clipIntervalsToCrop(
	intervals: readonly LineInterval[],
	halfLength: number,
): LineInterval[] {
	const limit = halfLength + SECTION_STATION_EPSILON;
	const clipped: LineInterval[] = [];
	for (const interval of intervals) {
		const start = Math.max(interval.start, -limit);
		const end = Math.min(interval.end, limit);
		if (end - start > SECTION_STATION_EPSILON) clipped.push({ start, end });
	}
	return clipped;
}

export type SegmentLineHit = {
	/** Parameter along `a -> b`, in `[0, 1]`. */
	readonly t: number;
	/** Parameter along the infinite line, `u`. */
	readonly u: number;
	readonly point: LayoutVec2;
};

/** Where the segment `a -> b` meets the infinite line `origin + t·along`. */
export function segmentLineHit(
	a: LayoutVec2,
	b: LayoutVec2,
	origin: LayoutVec2,
	along: LayoutVec2,
): SegmentLineHit | null {
	const perpendicular = leftNormal(along);
	const da = (a[0] - origin[0]) * perpendicular[0] + (a[1] - origin[1]) * perpendicular[1];
	const db = (b[0] - origin[0]) * perpendicular[0] + (b[1] - origin[1]) * perpendicular[1];
	const edgeX = b[0] - a[0];
	const edgeZ = b[1] - a[1];
	const denominator = edgeX * perpendicular[0] + edgeZ * perpendicular[1];
	if (Math.abs(denominator) <= SECTION_STATION_EPSILON) return null;
	const t = -da / denominator;
	if (t < -SECTION_STATION_EPSILON || t > 1 + SECTION_STATION_EPSILON) return null;
	if (Math.abs(da) > SECTION_STATION_EPSILON && Math.abs(db) > SECTION_STATION_EPSILON) {
		if (da < 0 === db < 0) return null;
	}
	const point: LayoutVec2 = [a[0] + edgeX * t, a[1] + edgeZ * t];
	return {
		t,
		u: (point[0] - origin[0]) * along[0] + (point[1] - origin[1]) * along[1],
		point,
	};
}

/** Plan length of the perpendicular distance from a point to an infinite line. */
export function distanceToLine(point: LayoutVec2, origin: LayoutVec2, along: LayoutVec2): number {
	const perpendicular = leftNormal(along);
	return Math.abs(
		(point[0] - origin[0]) * perpendicular[0] + (point[1] - origin[1]) * perpendicular[1],
	);
}

/** Signed area of a 2D loop; positive is counter-clockwise in `(u, v)`. */
export function signedArea(points: readonly SectionVec2[]): number {
	let sum = 0;
	for (let index = 0; index < points.length; index++) {
		const a = points[index]!;
		const b = points[(index + 1) % points.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return sum / 2;
}

/** The same loop wound counter-clockwise, preserving all points. */
export function counterClockwise(points: readonly SectionVec2[]): SectionVec2[] {
	return signedArea(points) >= 0 ? [...points] : [...points].reverse();
}
