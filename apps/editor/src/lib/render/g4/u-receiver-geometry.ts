/**
 * G4 · U receiver support-polygon geometry.
 *
 * Support polygons must be finite, simple and nondegenerate. Barycentric
 * support vertices stay inside one original triangle's barycentric domain;
 * S1 chart polygons may cross triangle seams while remaining in one chart.
 */
import { issue, isFiniteNumber, isRecord, type ValidationIssue } from './contract';
import type { UChartPoint } from './u-receiver-types';

const POINT_TOLERANCE = 1e-9;
const AREA_TOLERANCE = 1e-12;
const BARYCENTRIC_TOLERANCE = 1e-6;

function finitePoint(value: unknown): value is UChartPoint {
	return isRecord(value) && isFiniteNumber(value.s) && isFiniteNumber(value.t);
}

function cross(a: UChartPoint, b: UChartPoint, c: UChartPoint): number {
	return (b.s - a.s) * (c.t - a.t) - (b.t - a.t) * (c.s - a.s);
}

function orientation(a: UChartPoint, b: UChartPoint, c: UChartPoint): -1 | 0 | 1 {
	const value = cross(a, b, c);
	const scale = Math.max(1, Math.hypot(b.s - a.s, b.t - a.t) * Math.hypot(c.s - a.s, c.t - a.t));
	if (Math.abs(value) <= POINT_TOLERANCE * scale) return 0;
	return value > 0 ? 1 : -1;
}

function pointOnSegment(a: UChartPoint, b: UChartPoint, p: UChartPoint): boolean {
	if (orientation(a, b, p) !== 0) return false;
	return (
		p.s >= Math.min(a.s, b.s) - POINT_TOLERANCE &&
		p.s <= Math.max(a.s, b.s) + POINT_TOLERANCE &&
		p.t >= Math.min(a.t, b.t) - POINT_TOLERANCE &&
		p.t <= Math.max(a.t, b.t) + POINT_TOLERANCE
	);
}

function segmentsIntersect(
	a: UChartPoint,
	b: UChartPoint,
	c: UChartPoint,
	d: UChartPoint,
): boolean {
	const o1 = orientation(a, b, c);
	const o2 = orientation(a, b, d);
	const o3 = orientation(c, d, a);
	const o4 = orientation(c, d, b);
	if (o1 * o2 < 0 && o3 * o4 < 0) return true;
	if (o1 === 0 && pointOnSegment(a, b, c)) return true;
	if (o2 === 0 && pointOnSegment(a, b, d)) return true;
	if (o3 === 0 && pointOnSegment(c, d, a)) return true;
	return o4 === 0 && pointOnSegment(c, d, b);
}

function consecutiveBacktracks(a: UChartPoint, b: UChartPoint, c: UChartPoint): boolean {
	if (orientation(a, b, c) !== 0) return false;
	const dot = (b.s - a.s) * (c.s - b.s) + (b.t - a.t) * (c.t - b.t);
	return dot < 0;
}

function samePoint(a: UChartPoint, b: UChartPoint): boolean {
	return Math.hypot(a.s - b.s, a.t - b.t) <= POINT_TOLERANCE;
}

function polygonAreaTwice(vertices: readonly UChartPoint[]): number {
	let area = 0;
	for (let i = 0; i < vertices.length; i++) {
		const a = vertices[i]!;
		const b = vertices[(i + 1) % vertices.length]!;
		area += a.s * b.t - b.s * a.t;
	}
	return area;
}

export function validateSupportPolygon(
	vertices: unknown,
	path: string,
	issues: ValidationIssue[],
	barycentric: boolean,
): void {
	if (!Array.isArray(vertices) || vertices.length < 3) {
		issues.push(
			issue(path, 'invalid-support-polygon', 'Support polygon needs at least three vertices.'),
		);
		return;
	}
	const points: UChartPoint[] = [];
	let validShape = true;
	vertices.forEach((raw, index) => {
		if (!finitePoint(raw)) {
			issues.push(
				issue(
					`${path}[${index}]`,
					'invalid-support-vertex',
					'Support vertex needs finite s and t.',
				),
			);
			validShape = false;
			return;
		}
		if (
			barycentric &&
			(raw.s < -BARYCENTRIC_TOLERANCE ||
				raw.t < -BARYCENTRIC_TOLERANCE ||
				raw.s + raw.t > 1 + BARYCENTRIC_TOLERANCE)
		) {
			issues.push(
				issue(
					`${path}[${index}]`,
					'invalid-barycentric-support-vertex',
					'Barycentric support vertices must lie inside the original triangle domain.',
				),
			);
		}
		points.push({ s: raw.s, t: raw.t });
	});
	if (!validShape) return;
	for (let i = 0; i < points.length; i++) {
		for (let j = i + 1; j < points.length; j++) {
			if (samePoint(points[i]!, points[j]!)) {
				issues.push(
					issue(path, 'duplicate-support-vertex', 'Support polygon vertices must be distinct.'),
				);
				return;
			}
		}
	}
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		for (let j = i + 2; j < points.length; j++) {
			if (i === 0 && j === points.length - 1) continue;
			const c = points[j]!;
			const d = points[(j + 1) % points.length]!;
			if (segmentsIntersect(a, b, c, d)) {
				issues.push(
					issue(
						path,
						'self-intersecting-support-polygon',
						'Support polygon must be simple and cannot self-intersect.',
					),
				);
				return;
			}
		}
	}
	const area = Math.abs(polygonAreaTwice(points));
	const extent = Math.max(
		...points.map((point) => Math.max(point.s, point.t)),
		Math.max(...points.map((point) => -Math.min(point.s, point.t))),
		1,
	);
	if (area <= AREA_TOLERANCE * extent * extent) {
		issues.push(
			issue(path, 'degenerate-support-polygon', 'Support polygon has zero or negligible area.'),
		);
		return;
	}
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		const c = points[(i + 2) % points.length]!;
		if (consecutiveBacktracks(a, b, c)) {
			issues.push(
				issue(path, 'self-intersecting-support-polygon', 'Support polygon edges cannot backtrack.'),
			);
			return;
		}
	}
}

export function polygonContainsPoint(
	vertices: readonly UChartPoint[],
	point: UChartPoint,
): boolean {
	for (let i = 0; i < vertices.length; i++) {
		if (pointOnSegment(vertices[i]!, vertices[(i + 1) % vertices.length]!, point)) return true;
	}
	let inside = false;
	for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
		const a = vertices[i]!;
		const b = vertices[j]!;
		const crosses = a.t > point.t !== b.t > point.t;
		if (crosses && point.s < ((b.s - a.s) * (point.t - a.t)) / (b.t - a.t) + a.s) inside = !inside;
	}
	return inside;
}
