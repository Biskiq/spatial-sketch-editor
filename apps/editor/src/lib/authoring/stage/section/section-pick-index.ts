/**
 * A broad phase for the Section pick (D.2, B.8, B.9).
 *
 * The pick scans every Section fragment on every pointer move, projects every
 * segment endpoint, and keeps the best candidate. On a dense sheet that is
 * thousands of fragments and tens of thousands of projections per pointer event.
 *
 * This module keeps the exact predicates, ranking and refusal rules in
 * `section-pick.ts` and adds a uniform `(u, v)` grid over fragment bounding
 * boxes:
 *
 * - a fragment is inserted into every cell its box overlaps, unless it spans
 *   more than `SPILL_CELLS` cells, in which case it goes into an always-checked
 *   list (one Room fill over a 240 m sheet, not hundreds of duplicate entries);
 * - a pointer queries only the cells within the pick radius in metres, so only
 *   fragments that can pass the CSS distance test are visited;
 * - the exact test still decides every candidate; the grid is a broad phase,
 *   never an answer.
 *
 * **Equivalence is the load-bearing claim**, and it is structural rather than
 * argued: `pickOnFragment` is the only implementation of the exact test, and
 * `rankOf` is the only implementation of the rank, so the scan and the grid
 * cannot drift apart. The scan hands `rankOf` the fragment's emission order as
 * its last key, and so does the grid; that reproduces the stable sort's tie-break
 * exactly, including two fragments of one source whose layer and distance are
 * equal.
 *
 * **Cell membership is closed on both ends.** A box that ends on a cell boundary
 * belongs to the cell above it, and a query that starts on one must read it.
 * Both sides are padded by `LATTICE_EPSILON` (relative to the sheet's extent),
 * because two expressions for the same geometric coordinate can differ in the
 * last bit: without the slack a fragment can sit in cell `k` while a pointer
 * exactly on its edge reads only cell `k − 1`.
 *
 * The grid depends only on the fragments and the x-ray set, so it is built once
 * per evaluation by the caller, not once per pointer event. The radius is the
 * caller's: see `sectionPickRadiusMeters`, which proves one from the evaluation
 * rather than guessing a safety factor.
 */
import type { SectionEvaluation, SectionFragment, SectionVec2 } from '@portfolio/layout-core/world';

/** Cells a fragment may occupy before it is kept in the always-checked list. */
const SPILL_CELLS = 64;

/**
 * Lattice slack, relative to the sheet's extent. Orders of magnitude below the
 * pick's smallest tolerance (8 CSS px, metres at any usable scale) and below the
 * geometry epsilon, so it only absorbs representation differences on a boundary.
 */
const LATTICE_EPSILON = 1e-9;

export type LocalProjection = (local: SectionVec2) => readonly [number, number] | null;

/** The box every local coordinate the pick can see lies in. */
export type SectionPickExtent = {
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

/** The lattice, exposed so a caller can reason about cell coverage (and tests about boundaries). */
export type SectionPickGrid = {
	readonly minU: number;
	readonly minV: number;
	readonly cellSize: number;
	readonly columns: number;
	readonly rows: number;
};

/** D.2's rank: symbol > cut > projected > hidden > revealed x-ray > Space fill. */
export function layerOf(fragment: SectionFragment, xray: boolean): number {
	if (fragment.role === 'space' && fragment.ref.stream === 'cut') return 10;
	if (fragment.revealed || xray) return 15;
	switch (fragment.ref.stream) {
		case 'symbol':
			return 50;
		case 'cut':
			return 40;
		case 'projected':
			return 30;
		default:
			return 20;
	}
}

export function pointsOf(fragment: SectionFragment): readonly SectionVec2[] {
	const geometry = fragment.geometry;
	if (geometry.kind === 'span') return [geometry.start, geometry.end];
	if (geometry.kind === 'polyline') return geometry.polyline;
	return geometry.polygon;
}

/** Closed ring for a polygon, chain otherwise. */
export function segmentsOf(
	fragment: SectionFragment,
): readonly (readonly [SectionVec2, SectionVec2])[] {
	const points = pointsOf(fragment);
	if (points.length < 2) return [];
	const closed = fragment.geometry.kind === 'polygon';
	const segments: (readonly [SectionVec2, SectionVec2])[] = [];
	const last = closed ? points.length : points.length - 1;
	for (let index = 0; index < last; index += 1) {
		segments.push([points[index]!, points[(index + 1) % points.length]!]);
	}
	return segments;
}

export function contains(polygon: readonly SectionVec2[], [u, v]: SectionVec2): boolean {
	let inside = false;
	for (
		let index = 0, previous = polygon.length - 1;
		index < polygon.length;
		previous = index, index += 1
	) {
		const a = polygon[index]!;
		const b = polygon[previous]!;
		if (a[1] > v !== b[1] > v) {
			const x = ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0];
			if (u < x) inside = !inside;
		}
	}
	return inside;
}

export function closestOnSegment(
	point: SectionVec2,
	a: SectionVec2,
	b: SectionVec2,
): { distance: number; point: SectionVec2 } {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const squared = dx * dx + dy * dy;
	const amount =
		squared === 0
			? 0
			: Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / squared));
	const closest: SectionVec2 = [a[0] + dx * amount, a[1] + dy * amount];
	return { distance: Math.hypot(point[0] - closest[0], point[1] - closest[1]), point: closest };
}

export type SectionPickCandidate = {
	readonly fragment: SectionFragment;
	readonly layer: number;
	readonly distanceCss: number;
	readonly local: SectionVec2;
	/**
	 * The fragment's position in `evaluation.fragments`. The shipped rank sorts
	 * by layer, then distance, then source id, and leaves everything else to the
	 * stable sort; this reproduces that last step without relying on it.
	 */
	readonly order: number;
};

/**
 * The shipped rank, as one total order: layer desc, CSS distance asc, source id
 * asc, emission order asc.
 *
 * A `NaN` distance is treated as unrankable and skipped, exactly as a `||`
 * comparator skips it, because `NaN` is falsy.
 */
export function rankOf(left: SectionPickCandidate, right: SectionPickCandidate): number {
	if (left.layer !== right.layer) return right.layer - left.layer;
	if (left.distanceCss !== right.distanceCss) {
		const delta = left.distanceCss - right.distanceCss;
		if (delta !== 0 && !Number.isNaN(delta)) return delta;
	}
	const bySource = left.fragment.ref.sourceId.localeCompare(right.fragment.ref.sourceId);
	return bySource !== 0 ? bySource : left.order - right.order;
}

export type SectionPickHit = { readonly distanceCss: number; readonly local: SectionVec2 };

/**
 * The exact test for one fragment at one pointer position.
 *
 * Fills are hit by containment of the local point and are never distance-tested;
 * strokes are hit by the CSS distance between the projected segment and the
 * pointer. The scan and the broad phase both call this, so "the grid found the
 * same answer" is a property of the code rather than of two copies agreeing.
 */
export function pickOnFragment(
	fragment: SectionFragment,
	css: readonly [number, number],
	local: SectionVec2,
	toleranceCss: number,
	project: LocalProjection,
): SectionPickHit | null {
	const polygon = fragment.geometry.kind === 'polygon' ? fragment.geometry.polygon : null;
	if (polygon !== null) return contains(polygon, local) ? { distanceCss: 0, local } : null;
	let best: SectionPickHit | null = null;
	for (const [a, b] of segmentsOf(fragment)) {
		const worldA = project(a);
		const worldB = project(b);
		if (worldA === null || worldB === null) continue;
		const dx = worldB[0] - worldA[0];
		const dy = worldB[1] - worldA[1];
		const squared = dx * dx + dy * dy;
		const amount =
			squared === 0
				? 0
				: Math.max(0, Math.min(1, ((css[0] - worldA[0]) * dx + (css[1] - worldA[1]) * dy) / squared));
		const distanceCss = Math.hypot(
			css[0] - (worldA[0] + dx * amount),
			css[1] - (worldA[1] + dy * amount),
		);
		if (distanceCss > toleranceCss) continue;
		if (best === null || distanceCss < best.distanceCss) {
			best = { distanceCss, local: closestOnSegment(local, a, b).point };
		}
	}
	return best;
}

export type SectionPickIndex = {
	readonly placed: number;
	readonly cells: number;
	readonly extent: SectionPickExtent;
	readonly grid: SectionPickGrid;
	/**
	 * The best fragment at `css`, or null. `radius` is the pick tolerance in
	 * metres — a proven lower bound's reciprocal, never a safety factor — and the
	 * caller falls back to the scan when no such bound exists.
	 */
	query(
		css: readonly [number, number],
		local: SectionVec2,
		toleranceCss: number,
		radius: number,
		project: LocalProjection,
	): SectionPickCandidate | null;
};

type Placed = {
	readonly fragment: SectionFragment;
	readonly layer: number;
	readonly order: number;
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

function cellOf(value: number, origin: number, size: number, count: number): number {
	const raw = Math.floor((value - origin) / size);
	return raw < 0 ? 0 : raw >= count ? count - 1 : raw;
}

export function createSectionPickIndex(
	evaluation: SectionEvaluation,
	xrayIds: ReadonlySet<string>,
): SectionPickIndex | null {
	const placedList: Placed[] = [];
	const spills: Placed[] = [];
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	for (let order = 0; order < evaluation.fragments.length; order += 1) {
		const fragment = evaluation.fragments[order]!;
		const xray = xrayIds.has(fragment.ref.sourceId);
		if (fragment.ref.stream === 'hidden' && !fragment.revealed && !xray) continue;
		let boxMinU = Number.POSITIVE_INFINITY;
		let boxMaxU = Number.NEGATIVE_INFINITY;
		let boxMinV = Number.POSITIVE_INFINITY;
		let boxMaxV = Number.NEGATIVE_INFINITY;
		for (const [u, v] of pointsOf(fragment)) {
			if (u < boxMinU) boxMinU = u;
			if (u > boxMaxU) boxMaxU = u;
			if (v < boxMinV) boxMinV = v;
			if (v > boxMaxV) boxMaxV = v;
		}
		if (!Number.isFinite(boxMinU)) continue;
		placedList.push({
			fragment,
			layer: layerOf(fragment, xray),
			order,
			minU: boxMinU,
			maxU: boxMaxU,
			minV: boxMinV,
			maxV: boxMaxV,
		});
		if (boxMinU < minU) minU = boxMinU;
		if (boxMaxU > maxU) maxU = boxMaxU;
		if (boxMinV < minV) minV = boxMinV;
		if (boxMaxV > maxV) maxV = boxMaxV;
	}
	if (placedList.length === 0) return null;
	const spanU = Math.max(1e-6, maxU - minU);
	const spanV = Math.max(1e-6, maxV - minV);
	const cellSize = Math.max(0.25, Math.min(4, Math.sqrt((spanU * spanV) / placedList.length)));
	const columns = Math.max(1, Math.ceil(spanU / cellSize));
	const rows = Math.max(1, Math.ceil(spanV / cellSize));
	const pad = LATTICE_EPSILON * Math.max(1, spanU, spanV, Math.abs(minU), Math.abs(minV));
	const buckets = new Map<number, Placed[]>();
	for (const placed of placedList) {
		const firstColumn = cellOf(placed.minU - pad, minU, cellSize, columns);
		const lastColumn = cellOf(placed.maxU + pad, minU, cellSize, columns);
		const firstRow = cellOf(placed.minV - pad, minV, cellSize, rows);
		const lastRow = cellOf(placed.maxV + pad, minV, cellSize, rows);
		const count = (lastColumn - firstColumn + 1) * (lastRow - firstRow + 1);
		if (count > SPILL_CELLS) {
			spills.push(placed);
			continue;
		}
		for (let row = firstRow; row <= lastRow; row += 1) {
			for (let column = firstColumn; column <= lastColumn; column += 1) {
				const key = row * columns + column;
				const list = buckets.get(key);
				if (list === undefined) buckets.set(key, [placed]);
				else list.push(placed);
			}
		}
	}

	return {
		placed: placedList.length,
		cells: buckets.size,
		extent: { minU, maxU, minV, maxV },
		grid: { minU, minV, cellSize, columns, rows },
		query(css, local, toleranceCss, radius, project) {
			const columnFrom = Math.max(
				0,
				Math.floor((local[0] - radius - pad - minU) / cellSize),
			);
			const columnTo = Math.min(
				columns - 1,
				Math.floor((local[0] + radius + pad - minU) / cellSize),
			);
			const rowFrom = Math.max(0, Math.floor((local[1] - radius - pad - minV) / cellSize));
			const rowTo = Math.min(
				rows - 1,
				Math.floor((local[1] + radius + pad - minV) / cellSize),
			);
			const seen = new Set<number>();
			let best: SectionPickCandidate | null = null;
			const consider = (placed: Placed): void => {
				if (seen.has(placed.order)) return;
				seen.add(placed.order);
				const hit = pickOnFragment(placed.fragment, css, local, toleranceCss, project);
				if (hit === null) return;
				const candidate: SectionPickCandidate = {
					fragment: placed.fragment,
					layer: placed.layer,
					distanceCss: hit.distanceCss,
					local: hit.local,
					order: placed.order,
				};
				if (best === null || rankOf(candidate, best) < 0) best = candidate;
			};
			for (let row = rowFrom; row <= rowTo; row += 1) {
				for (let column = columnFrom; column <= columnTo; column += 1) {
					const list = buckets.get(row * columns + column);
					if (list !== undefined) for (const placed of list) consider(placed);
				}
			}
			// A fragment that spans the whole sheet is in no cell, so it is
			// always asked: the spill list is part of the broad phase, not a
			// wider guess.
			for (const placed of spills) consider(placed);
			return best;
		},
	};
}
