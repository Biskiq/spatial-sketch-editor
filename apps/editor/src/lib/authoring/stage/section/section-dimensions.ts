/**
 * The Section's dimension marks (SL3c, B.4, D.4).
 *
 * Pure: evaluation × selected source → at most six marks in `(u, v)`. Every
 * label is `formatMeters(|b − a|)` of the two fragment points the mark spans;
 * no value is read from a compiled property. A level (the datum) is the one
 * marker that is not a span: it names `±0.00 m` at `v = 0`.
 *
 * Priority is the B.4 table's order. The CSS component drops a label whose box
 * overlaps a higher-priority one; this module only orders and caps.
 */
import type { SectionEvaluation, SectionFragment, SectionVec2 } from '@portfolio/layout-core/world';
import { formatMeters } from '../stage-drafting';

export type SectionDimensionAxis = 'horizontal' | 'vertical' | 'level';

export type SectionDimensionMark = {
	readonly a: SectionVec2;
	readonly b: SectionVec2;
	readonly label: string;
	readonly axis: SectionDimensionAxis;
	/** Lower is stronger; collisions drop the later mark. */
	readonly priority: number;
};

/** A mark after the host projected both points into Stage-local CSS. */
export type SectionDimensionCssMark = {
	readonly a: readonly [number, number];
	readonly b: readonly [number, number];
	readonly label: string;
	readonly axis: SectionDimensionAxis;
	readonly priority: number;
};

/** At most six labels (B.4). */
export const SECTION_DIMENSION_MAX = 6;

const SAME_LEVEL_METERS = 1e-3;

function span(
	a: SectionVec2,
	b: SectionVec2,
	axis: Exclude<SectionDimensionAxis, 'level'>,
	priority: number,
): SectionDimensionMark {
	return {
		a,
		b,
		label: formatMeters(Math.hypot(b[0] - a[0], b[1] - a[1])),
		axis,
		priority,
	};
}

function level(v: number, priority: number): SectionDimensionMark {
	return { a: [0, v], b: [0, v], label: '±0.00 m', axis: 'level', priority };
}

function unique(marks: readonly SectionDimensionMark[]): SectionDimensionMark[] {
	const seen = new Set<string>();
	const out: SectionDimensionMark[] = [];
	for (const mark of marks) {
		const key = `${mark.axis}:${mark.a.join(',')}:${mark.b.join(',')}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(mark);
	}
	return out;
}

function polygonBounds(polygon: readonly SectionVec2[]) {
	let uMin = Infinity;
	let uMax = -Infinity;
	let vMin = Infinity;
	let vMax = -Infinity;
	for (const [u, v] of polygon) {
		if (u < uMin) uMin = u;
		if (u > uMax) uMax = u;
		if (v < vMin) vMin = v;
		if (v > vMax) vMax = v;
	}
	return { uMin, uMax, vMin, vMax };
}

function polygonsOf(fragments: readonly SectionFragment[], stream: string): SectionVec2[][] {
	return fragments.flatMap((fragment) =>
		fragment.ref.stream === stream && fragment.geometry.kind === 'polygon'
			? [[...fragment.geometry.polygon]]
			: [],
	);
}

/** A Wall crossed: width, and its top at each crossing end (one when equal). */
function wallMarks(fragments: readonly SectionFragment[], start: number): SectionDimensionMark[] {
	const polygons = polygonsOf(fragments, 'cut');
	if (polygons.length > 0) {
		const marks: SectionDimensionMark[] = [];
		let priority = start;
		for (const polygon of polygons) {
			const bounds = polygonBounds(polygon);
			marks.push(
				span([bounds.uMin, bounds.vMin], [bounds.uMax, bounds.vMin], 'horizontal', priority++),
			);
			const topAt = (u: number): number => {
				let top = bounds.vMin;
				for (const [vertexU, vertexV] of polygon) {
					if (Math.abs(vertexU - u) <= 1e-6 && vertexV > top) top = vertexV;
				}
				return top;
			};
			const leftTop = topAt(bounds.uMin);
			const rightTop = topAt(bounds.uMax);
			marks.push(span([bounds.uMin, bounds.vMin], [bounds.uMin, leftTop], 'vertical', priority++));
			if (Math.abs(leftTop - rightTop) > SAME_LEVEL_METERS) {
				marks.push(
					span([bounds.uMax, bounds.vMin], [bounds.uMax, rightTop], 'vertical', priority++),
				);
			}
		}
		return marks;
	}
	// A Wall beyond the cut reads its visible top at its two `u` extremes.
	const projected = fragments.filter(
		(fragment) => fragment.ref.stream === 'projected' || fragment.ref.stream === 'hidden',
	);
	let uMin = Infinity;
	let uMax = -Infinity;
	let vMax = 0;
	for (const fragment of projected) {
		const points =
			fragment.geometry.kind === 'span'
				? [fragment.geometry.start, fragment.geometry.end]
				: fragment.geometry.kind === 'polyline'
					? fragment.geometry.polyline
					: fragment.geometry.polygon;
		for (const [u, v] of points) {
			if (u < uMin) uMin = u;
			if (u > uMax) uMax = u;
			if (v > vMax) vMax = v;
		}
	}
	if (!Number.isFinite(uMin) || !Number.isFinite(uMax)) return [];
	return [
		span([uMin, 0], [uMin, vMax], 'vertical', start),
		span([uMax, 0], [uMax, vMax], 'vertical', start + 1),
	];
}

/** An Opening: sill, head and width, from its own void outline. */
function openingMarks(
	fragments: readonly SectionFragment[],
	start: number,
): SectionDimensionMark[] {
	const voids = fragments.filter(
		(fragment) => fragment.ref.stream === 'symbol' && fragment.role === 'void',
	);
	const marks: SectionDimensionMark[] = [];
	let priority = start;
	for (const fragment of voids) {
		const polygon = fragment.geometry.kind === 'polygon' ? fragment.geometry.polygon : null;
		if (polygon === null) continue;
		const bounds = polygonBounds(polygon);
		if (bounds.vMin > 0) {
			marks.push(span([bounds.uMin, 0], [bounds.uMin, bounds.vMin], 'vertical', priority++));
		}
		marks.push(
			span([bounds.uMax, bounds.vMax], [bounds.uMin, bounds.vMax], 'horizontal', priority++),
		);
		marks.push(span([bounds.uMin, 0], [bounds.uMin, bounds.vMax], 'vertical', priority++));
	}
	return marks;
}

/** A Region crossed: underside and top at the interval's ends, and its thickness. */
function regionMarks(fragments: readonly SectionFragment[], start: number): SectionDimensionMark[] {
	const polygons = polygonsOf(fragments, 'cut');
	const marks: SectionDimensionMark[] = [];
	let priority = start;
	for (const polygon of polygons) {
		const bounds = polygonBounds(polygon);
		marks.push(span([bounds.uMin, 0], [bounds.uMin, bounds.vMin], 'vertical', priority++));
		marks.push(span([bounds.uMin, 0], [bounds.uMin, bounds.vMax], 'vertical', priority++));
		const center = (bounds.uMin + bounds.uMax) / 2;
		marks.push(span([center, bounds.vMin], [center, bounds.vMax], 'vertical', priority++));
		marks.push(
			span([bounds.uMin, bounds.vMin], [bounds.uMax, bounds.vMin], 'horizontal', priority++),
		);
		break;
	}
	return marks;
}

/** A Space crossed: clear height floor→lid, or the floor level when open. */
function spaceMarks(fragments: readonly SectionFragment[], start: number): SectionDimensionMark[] {
	let floorV = 0;
	let lidV: number | null = null;
	let uMin = Infinity;
	let uMax = -Infinity;
	for (const fragment of fragments) {
		const points =
			fragment.geometry.kind === 'span'
				? [fragment.geometry.start, fragment.geometry.end]
				: fragment.geometry.kind === 'polygon'
					? fragment.geometry.polygon
					: [];
		for (const [u, v] of points) {
			if (u < uMin) uMin = u;
			if (u > uMax) uMax = u;
			if (fragment.role === 'lid' && v > (lidV ?? -Infinity)) lidV = v;
			if (fragment.role === 'floor' && v < floorV) floorV = v;
		}
	}
	if (!Number.isFinite(uMin) || !Number.isFinite(uMax)) return [];
	const center = (uMin + uMax) / 2;
	if (lidV !== null) {
		return [span([center, floorV], [center, lidV], 'vertical', start)];
	}
	return floorV > 0 ? [span([center, 0], [center, floorV], 'vertical', start)] : [level(0, start)];
}

/**
 * The marks for the current selection, or the sheet's overall extent when
 * nothing is selected. An excluded or revealed selection gets none (B.4, B.10).
 */
export function sectionDimensionMarks(
	evaluation: SectionEvaluation,
	selectedSourceId: string | null,
): readonly SectionDimensionMark[] {
	if (selectedSourceId === null) {
		const halfLength = evaluation.parameters.halfLength;
		const bottom = evaluation.bounds?.vMin ?? 0;
		return [span([-halfLength, bottom], [halfLength, bottom], 'horizontal', 10), level(0, 11)];
	}
	const membership = evaluation.membership.find((entry) => entry.sourceId === selectedSourceId);
	if (membership === undefined || membership.reason !== 'included' || membership.revealed)
		return [];
	const fragments = evaluation.fragments.filter(
		(fragment) => fragment.ref.sourceId === selectedSourceId,
	);
	if (fragments.length === 0) return [];
	let marks: SectionDimensionMark[] = [];
	switch (membership.sourceKind) {
		case 'wall':
			marks = wallMarks(fragments, 20);
			break;
		case 'opening':
			marks = openingMarks(fragments, 20);
			break;
		case 'region':
			marks = regionMarks(fragments, 20);
			break;
		case 'room-floor':
			marks = spaceMarks(fragments, 20);
			break;
		default:
			marks = [];
	}
	return unique(marks)
		.sort((a, b) => a.priority - b.priority)
		.slice(0, SECTION_DIMENSION_MAX);
}
