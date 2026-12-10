/**
 * S1 · conservative validity of one chart domain and of a barycentric query.
 *
 * Positive overlap alone never establishes a bijection. A domain only carries
 * a map when every chart triangle is finite and non-degenerate on both sides
 * (chart and evaluated surface), all chart triangles share one orientation
 * (no fold), and no two triangles cover the same chart interior. Triangles
 * that only share an edge or a vertex are a compatible boundary, not a
 * conflict. Tolerances are declared here and are relative to the local scale.
 */
import { ccw, clipConvex, orient, polygonArea, type Chart2 } from './chart-geometry';

/** A chart or surface triangle is degenerate below this fraction of its squared edge scale. */
export const CHART_DEGENERATE_RELATIVE = 1e-12;
/** Interior overlap below this fraction of the smaller triangle's area is a shared boundary. */
export const CHART_OVERLAP_RELATIVE = 1e-9;
/** A barycentric weight may leave [0, 1] by at most this, and the sum may differ from 1 by it. */
export const BARYCENTRIC_TOLERANCE = 1e-6;

export type ChartDomainDefect =
	| 'nonfinite'
	/** The chart triangle is degenerate but its evaluated surface has area: a collapsed region. */
	| 'collapsed-chart'
	/** The evaluated surface is degenerate under a chart triangle with area. */
	| 'degenerate-surface'
	| 'folded'
	| 'multiply-covered';

type Triangle2 = readonly [Chart2, Chart2, Chart2];
type World = readonly (readonly number[])[];

function edgeScale2(points: readonly (readonly number[])[]): number {
	let scale = 0;
	for (let i = 0; i < points.length; i += 1) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		let length = 0;
		for (let axis = 0; axis < a.length; axis += 1) {
			const delta = b[axis]! - a[axis]!;
			length += delta * delta;
		}
		scale = Math.max(scale, length);
	}
	return scale;
}

/** Twice the area of a world triangle. */
function surfaceArea2(world: World): number {
	const e1 = [0, 1, 2].map((axis) => world[1]![axis]! - world[0]![axis]!);
	const e2 = [0, 1, 2].map((axis) => world[2]![axis]! - world[0]![axis]!);
	const x = e1[1]! * e2[2]! - e1[2]! * e2[1]!;
	const y = e1[2]! * e2[0]! - e1[0]! * e2[2]!;
	const z = e1[0]! * e2[1]! - e1[1]! * e2[0]!;
	return Math.sqrt(x * x + y * y + z * z);
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

function boxOf(triangle: Triangle2): Box {
	const xs = triangle.map((point) => point[0]);
	const ys = triangle.map((point) => point[1]);
	return {
		minX: Math.min(...xs),
		minY: Math.min(...ys),
		maxX: Math.max(...xs),
		maxY: Math.max(...ys),
	};
}

/**
 * A chart triangle with no measurable area. When its evaluated surface is
 * degenerate too, it covers nothing on either side and is ignored.
 */
export function degenerateChartTriangle(triangle: Triangle2): boolean {
	return !(
		Math.abs(orient(triangle[0], triangle[1], triangle[2])) >
		CHART_DEGENERATE_RELATIVE * edgeScale2(triangle)
	);
}

function degenerateSurface(surface: World): boolean {
	return !(surfaceArea2(surface) > CHART_DEGENERATE_RELATIVE * edgeScale2(surface));
}

/**
 * The first defect of a domain, or null when it is a valid injective chart.
 * `world` is optional: without it only the chart side is checked.
 */
export function chartDomainDefect(
	chart: readonly Triangle2[],
	world?: readonly World[],
): ChartDomainDefect | null {
	let sign = 0;
	for (let index = 0; index < chart.length; index += 1) {
		const triangle = chart[index]!;
		const surface = world?.[index];
		if (!triangle.every((point) => Number.isFinite(point[0]) && Number.isFinite(point[1])))
			return 'nonfinite';
		if (surface !== undefined && !surface.every((point) => point.every(Number.isFinite)))
			return 'nonfinite';
		const flatChart = degenerateChartTriangle(triangle);
		const flatSurface = surface !== undefined && degenerateSurface(surface);
		if (flatChart && (surface === undefined || flatSurface)) continue;
		if (flatChart) return 'collapsed-chart';
		if (flatSurface) return 'degenerate-surface';
		const area2 = orient(triangle[0], triangle[1], triangle[2]);
		const triangleSign = area2 > 0 ? 1 : -1;
		if (sign !== 0 && triangleSign !== sign) return 'folded';
		sign = triangleSign;
	}
	return multiplyCovered(chart) ? 'multiply-covered' : null;
}

/** True when two triangles of one domain share chart interior (sweep over boxes). */
function multiplyCovered(chart: readonly Triangle2[]): boolean {
	const items = chart
		.filter((triangle) => !degenerateChartTriangle(triangle))
		.map((triangle) => ({
			triangle: ccw(triangle),
			box: boxOf(triangle),
			area: Math.abs(polygonArea(triangle)),
		}))
		.sort((a, b) => a.box.minX - b.box.minX);
	for (let i = 0; i < items.length; i += 1) {
		const left = items[i]!;
		for (let j = i + 1; j < items.length; j += 1) {
			const right = items[j]!;
			if (right.box.minX >= left.box.maxX) break;
			if (right.box.minY >= left.box.maxY || right.box.maxY <= left.box.minY) continue;
			const piece = clipConvex(left.triangle, right.triangle);
			if (piece.length < 3) continue;
			if (polygonArea(piece) > CHART_OVERLAP_RELATIVE * Math.min(left.area, right.area))
				return true;
		}
	}
	return false;
}

type Item = {
	readonly index: number;
	readonly triangle: Triangle2;
	readonly box: Box;
	readonly area: number;
};

function itemsOf(triangles: readonly Triangle2[]): Item[] {
	return triangles
		.map((triangle, index) => ({
			index,
			triangle: ccw(triangle),
			box: boxOf(triangle),
			area: Math.abs(polygonArea(triangle)),
		}))
		.sort((a, b) => a.box.minX - b.box.minX);
}

/**
 * Visit every pair `(left[i], right[j])` whose interiors overlap beyond a
 * shared boundary, with the overlap area. Box sweep over X.
 */
export function overlappingPairs(
	left: readonly Triangle2[],
	right: readonly Triangle2[],
	visit: (leftIndex: number, rightIndex: number, area: number, piece: readonly Chart2[]) => void,
): void {
	const rights = itemsOf(right);
	for (const subject of itemsOf(left)) {
		const { box } = subject;
		for (const other of rights) {
			if (other.box.minX >= box.maxX) break;
			if (other.box.maxX <= box.minX || other.box.minY >= box.maxY || other.box.maxY <= box.minY)
				continue;
			const piece = clipConvex(subject.triangle, other.triangle);
			if (piece.length < 3) continue;
			const pieceArea = polygonArea(piece);
			if (pieceArea > CHART_OVERLAP_RELATIVE * Math.min(subject.area, other.area))
				visit(subject.index, other.index, pieceArea, piece);
		}
	}
}

/**
 * The common orientation sign of a domain's non-degenerate chart triangles
 * (+1 counter-clockwise, −1 clockwise), or 0 when it has none. A valid domain
 * is unfolded, so one triangle decides.
 */
export function chartOrientation(chart: readonly Triangle2[]): 1 | -1 | 0 {
	for (const triangle of chart)
		if (!degenerateChartTriangle(triangle))
			return orient(triangle[0], triangle[1], triangle[2]) > 0 ? 1 : -1;
	return 0;
}

/** Interior overlap area of two triangle sets beyond a shared boundary, or 0. */
export function interiorOverlap(left: readonly Triangle2[], right: readonly Triangle2[]): number {
	let total = 0;
	overlappingPairs(left, right, (_i, _j, area) => {
		total += area;
	});
	return total;
}

/** A barycentric triple inside its triangle within `BARYCENTRIC_TOLERANCE`; refuses extrapolation. */
export function validBarycentric(weights: readonly number[]): boolean {
	if (weights.length !== 3 || !weights.every(Number.isFinite)) return false;
	if (
		weights.some((weight) => weight < -BARYCENTRIC_TOLERANCE || weight > 1 + BARYCENTRIC_TOLERANCE)
	)
		return false;
	return Math.abs(weights[0]! + weights[1]! + weights[2]! - 1) <= BARYCENTRIC_TOLERANCE;
}
