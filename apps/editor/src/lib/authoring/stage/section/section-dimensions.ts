/**
 * The Section's dimension marks (SL3c, B.4, D.4).
 *
 * Pure: evaluation × selected source → at most six marks in `(u, v)`. Every
 * label is `formatMeters(|b − a|)` of the two fragment points the mark spans;
 * no value is read from a compiled property. A level (the datum) is the one
 * marker that is not a span: it names `±0.00 m` at `v = 0`.
 *
 * Marks measure the evaluated fragments only:
 *
 * - a Wall's top is the fragment's top chain at the crossing's own `u`, not the
 *   polygon's vertical bounding range;
 * - a Wall's hosted Openings are the `void` symbols whose `hostWallId` names it;
 * - a Region's underside and top are the two chains' `v` **at the same `u`**, so
 *   a sloped slab reports its end elevations and its vertical thickness rather
 *   than one global minimum and maximum;
 * - an Opening's head is its crown and its width is read at the sill.
 *
 * Priority is the B.4 table's order. The CSS component drops a label whose box
 * overlaps a higher-priority one; this module only orders and caps.
 */
import { subjectBaseReader, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type {
	PlanSourceKind,
	SectionEvaluation,
	SectionFragment,
	SectionVec2,
} from '@portfolio/layout-core/world';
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
const STATION_EPSILON = 1e-6;
const ELEVATION_EPSILON = 1e-9;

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

/**
 * A vertical chain from the subject's base to one elevation; the label is that
 * elevation above the base.
 *
 * `originV` is the selected subject's own Level datum in the Section frame (or a
 * Space's floor). A Wall on the Gallery measures its height from the Gallery
 * datum even when the Section was drawn through Ground, so the mark is that
 * storey's height, never its world elevation.
 */
function elevationMark(
	u: number,
	v: number,
	originV: number,
	priority: number,
): SectionDimensionMark | null {
	if (Math.abs(v - originV) <= ELEVATION_EPSILON) return null;
	return span([u, originV], [u, v], 'vertical', priority);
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

type CrossingRun = {
	readonly uMin: number;
	readonly uMax: number;
	readonly polygons: readonly (readonly SectionVec2[])[];
};

/**
 * Merge cut polygons into the disconnected `u` runs they actually occupy.
 *
 * A Wall crossed twice by one cut (a bowed Wall, or two separate solids) emits
 * two cut polygons whose `u` extents may be far apart. A width taken over the
 * union of both bounds would label the empty space between them; each run is a
 * crossing of its own and is measured on its own span. Pieces that share a `u`
 * interval because they are vertically stacked (a sill band and its lintel)
 * merge into one run.
 */
function crossingRuns(polygons: readonly (readonly SectionVec2[])[]): CrossingRun[] {
	const sorted = polygons
		.map((polygon) => ({ ...polygonBounds(polygon), polygon }))
		.sort((left, right) => left.uMin - right.uMin || left.uMax - right.uMax);
	const runs: Array<{
		uMin: number;
		uMax: number;
		polygons: Array<readonly SectionVec2[]>;
	}> = [];
	for (const entry of sorted) {
		const last = runs[runs.length - 1];
		if (last !== undefined && entry.uMin <= last.uMax + STATION_EPSILON) {
			last.uMax = Math.max(last.uMax, entry.uMax);
			last.polygons.push(entry.polygon);
		} else {
			runs.push({ uMin: entry.uMin, uMax: entry.uMax, polygons: [entry.polygon] });
		}
	}
	return runs;
}

type VerticalExtent = { readonly low: number; readonly high: number };

/**
 * The solid vertical extent of one polygon at `u`: the underside and the top
 * where the line `x = u` meets the boundary. A vertical boundary at `u`
 * contributes its whole span, so an interval's own end is exact.
 */
function verticalExtentAt(polygon: readonly SectionVec2[], u: number): VerticalExtent | null {
	let low = Infinity;
	let high = -Infinity;
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const du = b[0] - a[0];
		if (Math.abs(du) <= STATION_EPSILON) {
			if (Math.abs(u - a[0]) <= STATION_EPSILON) {
				low = Math.min(low, a[1], b[1]);
				high = Math.max(high, a[1], b[1]);
			}
			continue;
		}
		const min = Math.min(a[0], b[0]);
		const max = Math.max(a[0], b[0]);
		if (u < min - STATION_EPSILON || u > max + STATION_EPSILON) continue;
		const v = a[1] + ((b[1] - a[1]) * (u - a[0])) / du;
		low = Math.min(low, v);
		high = Math.max(high, v);
	}
	return Number.isFinite(low) ? { low, high } : null;
}

/** The filled extent of several stacked bands of one source at `u`. */
function unionExtentAt(
	polygons: readonly (readonly SectionVec2[])[],
	u: number,
): VerticalExtent | null {
	let low = Infinity;
	let high = -Infinity;
	for (const polygon of polygons) {
		const extent = verticalExtentAt(polygon, u);
		if (extent === null) continue;
		low = Math.min(low, extent.low);
		high = Math.max(high, extent.high);
	}
	return Number.isFinite(low) ? { low, high } : null;
}

function pointsOf(fragment: SectionFragment): readonly SectionVec2[] {
	const geometry = fragment.geometry;
	if (geometry.kind === 'span') return [geometry.start, geometry.end];
	if (geometry.kind === 'polyline') return geometry.polyline;
	return geometry.polygon;
}

/** The highest boundary point of a projected chain or ring at `u`. */
function topAtPoints(points: readonly SectionVec2[], closed: boolean, u: number): number | null {
	let top: number | null = null;
	const last = closed ? points.length : points.length - 1;
	for (let index = 0; index < last; index += 1) {
		const a = points[index]!;
		const b = points[(index + 1) % points.length]!;
		const du = b[0] - a[0];
		if (Math.abs(du) <= STATION_EPSILON) {
			if (Math.abs(u - a[0]) <= STATION_EPSILON) {
				top = Math.max(top ?? -Infinity, a[1], b[1]);
			}
			continue;
		}
		const min = Math.min(a[0], b[0]);
		const max = Math.max(a[0], b[0]);
		if (u < min - STATION_EPSILON || u > max + STATION_EPSILON) continue;
		const v = a[1] + ((b[1] - a[1]) * (u - a[0])) / du;
		top = Math.max(top ?? -Infinity, v);
	}
	return top;
}

function topAtGeometry(fragment: SectionFragment, u: number): number | null {
	const closed = fragment.geometry.kind === 'polygon';
	return topAtPoints(pointsOf(fragment), closed, u);
}

/** A Wall crossed: width and top per disconnected crossing, and its hosted voids. */
function wallMarks(
	fragments: readonly SectionFragment[],
	hostedVoids: readonly SectionFragment[],
	originV: number,
	start: number,
): SectionDimensionMark[] {
	const polygons = polygonsOf(fragments, 'cut');
	const marks: SectionDimensionMark[] = [];
	let priority = start;
	if (polygons.length > 0) {
		for (const run of crossingRuns(polygons)) {
			if (!(run.uMax - run.uMin > STATION_EPSILON)) continue;
			const startExtent = unionExtentAt(run.polygons, run.uMin);
			const endExtent = unionExtentAt(run.polygons, run.uMax);
			if (startExtent === null || endExtent === null) continue;
			// The cut width is this crossing's own `u` span, read along the bottom chain.
			marks.push(
				span([run.uMin, startExtent.low], [run.uMax, startExtent.low], 'horizontal', priority++),
			);
			const startTop = startExtent.high;
			const endTop = endExtent.high;
			const top = elevationMark(run.uMin, startTop, originV, priority++);
			if (top !== null) marks.push(top);
			if (Math.abs(startTop - endTop) > SAME_LEVEL_METERS) {
				const far = elevationMark(run.uMax, endTop, originV, priority++);
				if (far !== null) marks.push(far);
			}
		}
		// Sill and head of every crossed Opening this Wall hosts. The void's own
		// source is the Opening, so it is read from the evaluation, not from the
		// selected Wall's fragment list. A void's own boundary carries its crown,
		// which a centre section of the polygon would miss on a partial arch.
		for (const fragment of hostedVoids) {
			if (fragment.ref.stream !== 'symbol' || fragment.geometry.kind !== 'polygon') continue;
			const bounds = polygonBounds(fragment.geometry.polygon);
			const center = (bounds.uMin + bounds.uMax) / 2;
			const sill = elevationMark(center, bounds.vMin, originV, priority++);
			if (sill !== null) marks.push(sill);
			const head = elevationMark(center, bounds.vMax, originV, priority++);
			if (head !== null) marks.push(head);
		}
		return marks;
	}
	// A Wall beyond the cut reads its visible top at its two `u` extremes.
	const projected = fragments.filter(
		(fragment) => fragment.ref.stream === 'projected' || fragment.ref.stream === 'hidden',
	);
	let uMin = Infinity;
	let uMax = -Infinity;
	for (const fragment of projected) {
		for (const [u] of pointsOf(fragment)) {
			if (u < uMin) uMin = u;
			if (u > uMax) uMax = u;
		}
	}
	if (!Number.isFinite(uMin) || !Number.isFinite(uMax)) return [];
	const out: SectionDimensionMark[] = [];
	for (const u of [uMin, uMax]) {
		let top: number | null = null;
		for (const fragment of projected) {
			const at = topAtGeometry(fragment, u);
			if (at !== null) top = Math.max(top ?? -Infinity, at);
		}
		const mark = top === null ? null : elevationMark(u, top, originV, priority++);
		if (mark !== null) out.push(mark);
	}
	return out;
}

/** An Opening: per void run, its sill, crown and width along `u` at the sill. */
function openingMarks(
	fragments: readonly SectionFragment[],
	originV: number,
	start: number,
): SectionDimensionMark[] {
	const voids = fragments
		.filter(
			(fragment) =>
				fragment.ref.stream === 'symbol' &&
				fragment.role === 'void' &&
				fragment.geometry.kind === 'polygon',
		)
		.map((fragment) => (fragment.geometry as { readonly polygon: readonly SectionVec2[] }).polygon);
	if (voids.length === 0) return [];
	const marks: SectionDimensionMark[] = [];
	let priority = start;
	for (const run of crossingRuns(voids)) {
		let sill = Infinity;
		let head = -Infinity;
		for (const polygon of run.polygons) {
			const bounds = polygonBounds(polygon);
			sill = Math.min(sill, bounds.vMin);
			head = Math.max(head, bounds.vMax);
		}
		if (!Number.isFinite(sill) || !Number.isFinite(head)) continue;
		const center = (run.uMin + run.uMax) / 2;
		const sillMark = elevationMark(center, sill, originV, priority++);
		if (sillMark !== null) marks.push(sillMark);
		const headMark = elevationMark(center, head, originV, priority++);
		if (headMark !== null) marks.push(headMark);
		marks.push(span([run.uMin, sill], [run.uMax, sill], 'horizontal', priority++));
	}
	return marks;
}

/** A Region crossed: underside and top at each interval end, then its thickness. */
function regionMarks(
	fragments: readonly SectionFragment[],
	originV: number,
	start: number,
): SectionDimensionMark[] {
	const polygons = polygonsOf(fragments, 'cut');
	const marks: SectionDimensionMark[] = [];
	let priority = start;
	for (const polygon of polygons) {
		const { uMin, uMax } = polygonBounds(polygon);
		const startExtent = verticalExtentAt(polygon, uMin);
		const endExtent = verticalExtentAt(polygon, uMax);
		const center = (uMin + uMax) / 2;
		const middleExtent = verticalExtentAt(polygon, center);
		if (startExtent === null || endExtent === null || middleExtent === null) continue;
		const underside = elevationMark(uMin, startExtent.low, originV, priority++);
		if (underside !== null) marks.push(underside);
		const top = elevationMark(uMin, startExtent.high, originV, priority++);
		if (top !== null) marks.push(top);
		const flat =
			Math.abs(startExtent.low - endExtent.low) <= SAME_LEVEL_METERS &&
			Math.abs(startExtent.high - endExtent.high) <= SAME_LEVEL_METERS;
		if (!flat) {
			const farUnderside = elevationMark(uMax, endExtent.low, originV, priority++);
			if (farUnderside !== null) marks.push(farUnderside);
			const farTop = elevationMark(uMax, endExtent.high, originV, priority++);
			if (farTop !== null) marks.push(farTop);
		}
		// Vertical thickness: the corresponding underside and top at the same `u`.
		marks.push(
			span([center, middleExtent.low], [center, middleExtent.high], 'vertical', priority++),
		);
	}
	return marks;
}

/** A Space crossed: clear height floor→lid, or the floor level when open. */
function spaceMarks(
	fragments: readonly SectionFragment[],
	originV: number,
	start: number,
): SectionDimensionMark[] {
	let floorV: number | null = null;
	let lidV: number | null = null;
	let uMin = Infinity;
	let uMax = -Infinity;
	for (const fragment of fragments) {
		const points = pointsOf(fragment);
		for (const [u] of points) {
			if (u < uMin) uMin = u;
			if (u > uMax) uMax = u;
		}
		if (fragment.geometry.kind !== 'span') continue;
		const elevation = fragment.geometry.start[1];
		if (fragment.role === 'floor') {
			floorV = floorV === null ? elevation : Math.min(floorV, elevation);
		}
		if (fragment.role === 'lid') {
			lidV = lidV === null ? elevation : Math.max(lidV, elevation);
		}
	}
	if (!Number.isFinite(uMin) || !Number.isFinite(uMax)) return [];
	const center = (uMin + uMax) / 2;
	if (floorV !== null && lidV !== null) {
		return [span([center, floorV], [center, lidV], 'vertical', start)];
	}
	if (floorV !== null) {
		const mark = elevationMark(center, floorV, originV, start);
		return mark === null ? [level(originV, start)] : [mark];
	}
	return [level(originV, start)];
}

/**
 * The marks for the current selection, or the sheet's overall extent when
 * nothing is selected. An excluded or revealed selection gets none (B.4, B.10).
 */
export function sectionSourceBaseMeters(
	geometry: CompiledLayoutGeometry,
	sourceKind: PlanSourceKind,
	sourceId: string,
): number | null {
	const baseOf = subjectBaseReader(geometry);
	switch (sourceKind) {
		case 'wall': {
			const wall = geometry.walls.find((candidate) => candidate.wallId === sourceId);
			return wall === undefined ? null : baseOf(wall);
		}
		case 'opening': {
			const host = geometry.walls.find((wall) =>
				wall.openings.some((opening) => opening.openingId === sourceId),
			);
			return host === undefined ? null : baseOf(host);
		}
		case 'region': {
			const region = geometry.regions.find((candidate) => candidate.regionId === sourceId);
			return region === undefined ? null : baseOf(region);
		}
		case 'void':
			// An opening has no material of its own to dimension.
			return null;
		case 'room-floor': {
			const room = geometry.rooms.find((candidate) => candidate.roomId === sourceId);
			return room === undefined ? null : room.floorElevation;
		}
		case 'object':
			// Objects are positioned in world coordinates and have no dimension marks.
			return null;
	}
}

/**
 * The marks for the current selection, or the sheet's overall extent when
 * nothing is selected. An excluded or revealed selection gets none (B.4, B.10).
 *
 * `baseMeters` is the selected subject's own base in world metres; a vertical
 * dimension is measured from it rather than from the Section's working datum, so
 * a subject on another Level reads that Level's height. Omitting it keeps the
 * single-Level reading: the Section datum.
 */
export function sectionDimensionMarks(
	evaluation: SectionEvaluation,
	selectedSourceId: string | null,
	baseMeters: number | null = null,
): readonly SectionDimensionMark[] {
	const originV =
		baseMeters === null || !Number.isFinite(baseMeters)
			? 0
			: baseMeters - evaluation.parameters.datumMeters;
	if (selectedSourceId === null) {
		const halfLength = evaluation.parameters.halfLength;
		const bottom = evaluation.bounds?.vMin ?? 0;
		return [
			span([-halfLength, bottom], [halfLength, bottom], 'horizontal', 10),
			level(originV, 11),
		];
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
			marks = wallMarks(
				fragments,
				evaluation.fragments.filter(
					(fragment) => fragment.hostWallId === selectedSourceId && fragment.role === 'void',
				),
				originV,
				20,
			);
			break;
		case 'opening':
			marks = openingMarks(fragments, originV, 20);
			break;
		case 'region':
			marks = regionMarks(fragments, originV, 20);
			break;
		case 'room-floor':
			marks = spaceMarks(fragments, originV, 20);
			break;
		default:
			marks = [];
	}
	return unique(marks)
		.sort((a, b) => a.priority - b.priority)
		.slice(0, SECTION_DIMENSION_MAX);
}
