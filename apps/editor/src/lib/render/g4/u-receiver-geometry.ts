/**
 * G4 Stage 3b · explicit U support polygon validation and point matching.
 *
 * Support polygons are simple, nondegenerate and non-backtracking. Barycentric
 * polygons stay inside the original triangle domain and bind occurrence,
 * active range, group, triangle and side; S1 chart polygons preserve
 * legitimate same-chart continuity across triangles.
 */
import {
	isFiniteNumber,
	isNonEmptyString,
	isPositiveFinite,
	isPlainObject,
	type ValidationIssue,
} from './contract';
import {
	polygonArea,
	polygonContainsPointHalfOpen,
	isSimplePolygon,
	type Point2,
	type Polygon2,
} from './chart-geometry';
import { issue } from './contract';
import type { UReceiverPoint, UReceiverSupport } from './u-receiver-types';

const DUPLICATE_TOLERANCE = 1e-10;
const MIN_AREA = 1e-10;
const BARYCENTRIC_DOMAIN_EPS = 1e-9;

function near(a: Point2, b: Point2): boolean {
	return (
		Math.abs(a[0] - b[0]) <= DUPLICATE_TOLERANCE && Math.abs(a[1] - b[1]) <= DUPLICATE_TOLERANCE
	);
}

function dot2(a: Point2, b: Point2): number {
	return a[0] * b[0] + a[1] * b[1];
}

/**
 * Detect a collinear edge reversal (backtracking): consecutive edges sharing a
 * vertex point in opposite directions on the same line.
 */
function hasBacktracking(polygon: Polygon2): boolean {
	const n = polygon.length;
	for (let i = 0; i < n; i++) {
		const previous = polygon[(i - 1 + n) % n]!;
		const current = polygon[i]!;
		const next = polygon[(i + 1) % n]!;
		const a: Point2 = [current[0] - previous[0], current[1] - previous[1]];
		const b: Point2 = [next[0] - current[0], next[1] - current[1]];
		const lenA = Math.hypot(a[0], a[1]);
		const lenB = Math.hypot(b[0], b[1]);
		if (lenA <= DUPLICATE_TOLERANCE || lenB <= DUPLICATE_TOLERANCE) continue;
		const sin = Math.abs(a[0] * b[1] - a[1] * b[0]) / (lenA * lenB);
		if (sin > 1e-9) continue;
		if (dot2(a, b) < 0) return true;
	}
	return false;
}

export function validateUSupportPolygon(polygon: unknown, path: string): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(polygon) || polygon.length < 3) {
		issues.push(
			issue(path, 'support-polygon-too-small', 'A support polygon needs at least three vertices.'),
		);
		return issues;
	}
	const points: Point2[] = [];
	for (let i = 0; i < polygon.length; i++) {
		const vertex = polygon[i];
		if (
			!Array.isArray(vertex) ||
			vertex.length !== 2 ||
			!isFiniteNumber(vertex[0]) ||
			!isFiniteNumber(vertex[1])
		) {
			issues.push(
				issue(
					`${path}[${i}]`,
					'invalid-support-vertex',
					'Support vertices must be finite 2D points.',
				),
			);
			continue;
		}
		points.push([vertex[0], vertex[1]]);
	}
	if (issues.length > 0) return issues;
	const n = points.length;
	for (let i = 0; i < n; i++) {
		for (let j = i + 1; j < n; j++) {
			if (near(points[i]!, points[j]!)) {
				issues.push(
					issue(path, 'duplicate-support-vertex', 'Support polygon vertices must be distinct.'),
				);
				return issues;
			}
		}
	}
	if (hasBacktracking(points)) {
		issues.push(
			issue(path, 'support-polygon-backtracking', 'Support polygon edges must not backtrack.'),
		);
		return issues;
	}
	if (!isSimplePolygon(points)) {
		issues.push(
			issue(path, 'self-intersecting-support-polygon', 'Support polygon must be simple.'),
		);
		return issues;
	}
	if (!(polygonArea(points) > MIN_AREA)) {
		issues.push(
			issue(path, 'degenerate-support-polygon', 'Support polygon must have non-negligible area.'),
		);
		return issues;
	}
	return issues;
}

export function validateUSupport(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-support', 'A U support is required.'));
		return issues;
	}
	if (value.kind !== 's1-chart' && value.kind !== 'triangle-barycentric') {
		issues.push(issue(`${path}.kind`, 'unknown-support-kind', 'Unknown U support kind.'));
		return issues;
	}
	issues.push(...validateUSupportPolygon(value.polygon, `${path}.polygon`));
	if (value.kind === 's1-chart') {
		if (!isNonEmptyString(value.chartKey))
			issues.push(
				issue(`${path}.chartKey`, 'invalid-chart-key', 'S1 chart support needs a chart key.'),
			);
		if (value.chartId !== undefined && !isNonEmptyString(value.chartId))
			issues.push(
				issue(`${path}.chartId`, 'invalid-chart-id', 'Chart id must be nonempty when given.'),
			);
		if (!isPositiveFinite(value.chartAreaScaleM2))
			issues.push(
				issue(
					`${path}.chartAreaScaleM2`,
					'invalid-chart-area-scale',
					'Chart area scale must be positive and finite.',
				),
			);
		return issues;
	}
	if (!isNonEmptyString(value.occurrencePath))
		issues.push(
			issue(
				`${path}.occurrencePath`,
				'invalid-occurrence-path',
				'Barycentric support needs an occurrence path.',
			),
		);
	for (const key of ['activeRange', 'group', 'triangle'] as const) {
		const entry = value[key];
		if (!Number.isSafeInteger(entry) || (entry as number) < (key === 'group' ? -1 : 0))
			issues.push(
				issue(`${path}.${key}`, 'invalid-triangle-binding', `${key} identity is invalid.`),
			);
	}
	if (value.side !== 'front' && value.side !== 'back')
		issues.push(issue(`${path}.side`, 'invalid-side', 'Support side must be front or back.'));
	if (issues.length > 0) return issues;
	if (value.chartKey !== undefined && !isNonEmptyString(value.chartKey))
		issues.push(
			issue(`${path}.chartKey`, 'invalid-chart-key', 'Chart key must be nonempty when given.'),
		);
	const polygon = value.polygon as Polygon2;
	for (let i = 0; i < polygon.length; i++) {
		const point = polygon[i]!;
		const b0 = point[0];
		const b1 = point[1];
		const b2 = 1 - b0 - b1;
		if (
			b0 < -BARYCENTRIC_DOMAIN_EPS ||
			b1 < -BARYCENTRIC_DOMAIN_EPS ||
			b2 < -BARYCENTRIC_DOMAIN_EPS
		) {
			issues.push(
				issue(
					`${path}.polygon[${i}]`,
					'barycentric-outside-triangle',
					'Barycentric support polygons must stay inside the original triangle domain.',
				),
			);
		}
	}
	return issues;
}

/** True when the query point lies inside the support polygon in its matching chart. */
export function supportMatchesPoint(support: UReceiverSupport, point: UReceiverPoint): boolean {
	if (support.kind === 's1-chart') {
		if (point.kind !== 's1-chart') return false;
		if (point.chartKey !== support.chartKey) return false;
		if (
			support.chartId !== undefined &&
			point.chartId !== undefined &&
			point.chartId !== support.chartId
		)
			return false;
		return polygonContainsPointHalfOpen(support.polygon, point.point);
	}
	if (point.kind !== 'triangle-barycentric') return false;
	if (point.occurrencePath !== support.occurrencePath) return false;
	if (point.activeRange !== support.activeRange) return false;
	if (point.group !== support.group) return false;
	if (point.triangle !== support.triangle) return false;
	if (point.side !== support.side) return false;
	if (support.chartKey !== undefined && point.chartKey !== support.chartKey) return false;
	const b0 = point.barycentric[0];
	const b1 = point.barycentric[1];
	const b2 = point.barycentric[2];
	if (
		!isFiniteNumber(b0) ||
		!isFiniteNumber(b1) ||
		!isFiniteNumber(b2) ||
		Math.abs(b0 + b1 + b2 - 1) > 1e-6 ||
		b0 < -1e-9 ||
		b1 < -1e-9 ||
		b2 < -1e-9
	)
		return false;
	return polygonContainsPointHalfOpen(support.polygon, [b0, b1]);
}

export function validateUReceiverPoint(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-u-point', 'A U query point is required.'));
		return issues;
	}
	if (value.kind !== 's1-chart' && value.kind !== 'triangle-barycentric') {
		issues.push(issue(`${path}.kind`, 'unknown-point-kind', 'Unknown U point kind.'));
		return issues;
	}
	if (!isNonEmptyString(value.leafId))
		issues.push(issue(`${path}.leafId`, 'invalid-leaf-id', 'Leaf id must be nonempty.'));
	if (value.side !== 'front' && value.side !== 'back')
		issues.push(issue(`${path}.side`, 'invalid-side', 'Point side must be front or back.'));
	if (value.kind === 's1-chart') {
		if (!isNonEmptyString(value.chartKey))
			issues.push(issue(`${path}.chartKey`, 'invalid-chart-key', 'S1 point needs a chart key.'));
		if (value.chartId !== undefined && !isNonEmptyString(value.chartId))
			issues.push(
				issue(`${path}.chartId`, 'invalid-chart-id', 'Chart id must be nonempty when given.'),
			);
		if (
			!Array.isArray(value.point) ||
			value.point.length !== 2 ||
			!isFiniteNumber(value.point[0]) ||
			!isFiniteNumber(value.point[1])
		)
			issues.push(
				issue(`${path}.point`, 'invalid-chart-point', 'Chart point must be a finite pair.'),
			);
		return issues;
	}
	if (!isNonEmptyString(value.occurrencePath))
		issues.push(
			issue(`${path}.occurrencePath`, 'invalid-occurrence-path', 'Occurrence path is required.'),
		);
	for (const key of ['activeRange', 'group', 'triangle'] as const) {
		const entry = value[key];
		if (!Number.isSafeInteger(entry) || (entry as number) < (key === 'group' ? -1 : 0))
			issues.push(
				issue(`${path}.${key}`, 'invalid-triangle-binding', `${key} identity is invalid.`),
			);
	}
	if (
		!Array.isArray(value.barycentric) ||
		value.barycentric.length !== 3 ||
		!value.barycentric.every(isFiniteNumber)
	) {
		issues.push(
			issue(
				`${path}.barycentric`,
				'invalid-barycentric',
				'Barycentric point needs three finite values.',
			),
		);
		return issues;
	}
	const [b0, b1, b2] = value.barycentric as [number, number, number];
	if (Math.abs(b0 + b1 + b2 - 1) > 1e-6)
		issues.push(
			issue(
				`${path}.barycentric`,
				'barycentric-not-normalized',
				'Barycentric coordinates must sum to one.',
			),
		);
	if (b0 < -1e-9 || b1 < -1e-9 || b2 < -1e-9)
		issues.push(
			issue(
				`${path}.barycentric`,
				'barycentric-outside-triangle',
				'Barycentric coordinates must lie inside the triangle domain.',
			),
		);
	return issues;
}
