/**
 * Experimental indexed Section pick.
 *
 * The shipped pick scans every Section fragment on every pointer move and
 * projects every segment endpoint (measured: 0.3–2.6 ms per pointer on the
 * research fixtures). It ranks by layer, then CSS distance, and returns the
 * first candidate.
 *
 * This variant keeps the same predicates, ranking and result shape, and adds a
 * uniform `(u, v)` grid over fragment bounding boxes:
 *
 * - a fragment is inserted into every cell its box overlaps, unless it spans
 *   more than `SPILL_CELLS` cells, in which case it goes into an always-checked
 *   list (a Room fill over a 240 m sheet is one such fragment, not 700);
 * - a pointer queries the cells within the CSS tolerance converted to metres,
 *   so exactly the fragments that can pass the distance test are visited.
 *
 * The exact test still decides every candidate: the grid is a broad phase, not
 * an answer.
 */
import type { SectionEvaluation, SectionFragment, SectionVec2 } from '@portfolio/layout-core/world';
import type { PresentedSection } from '$lib/authoring/stage/section/section-resolved';

const SPILL_CELLS = 64;

export type LocalProjection = (local: SectionVec2) => readonly [number, number] | null;

type Placed = {
	readonly fragment: SectionFragment;
	readonly layer: number;
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

type Candidate = {
	readonly fragment: SectionFragment;
	readonly layer: number;
	readonly distanceCss: number;
	readonly local: SectionVec2;
};

function layerOf(fragment: SectionFragment, xray: boolean): number {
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

function pointsOf(fragment: SectionFragment): readonly SectionVec2[] {
	const geometry = fragment.geometry;
	if (geometry.kind === 'span') return [geometry.start, geometry.end];
	if (geometry.kind === 'polyline') return geometry.polyline;
	return geometry.polygon;
}

function segmentsOf(fragment: SectionFragment): readonly (readonly [SectionVec2, SectionVec2])[] {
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

function contains(polygon: readonly SectionVec2[], [u, v]: SectionVec2): boolean {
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

function closestOnSegment(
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

export type SectionPickIndex = {
	readonly placed: number;
	readonly cells: number;
	query(
		css: readonly [number, number],
		local: SectionVec2,
		toleranceCss: number,
		project: LocalProjection,
	): SectionFragment | null;
};

/** Build the grid once per Section evaluation. */
export function createSectionPickIndex(
	evaluation: SectionEvaluation,
	xrayIds: ReadonlySet<string>,
	metresPerCssPx: number,
): SectionPickIndex {
	const placedList: Placed[] = [];
	const spills: Placed[] = [];
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	for (const fragment of evaluation.fragments) {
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
		const placed: Placed = {
			fragment,
			layer: layerOf(fragment, xray),
			minU: boxMinU,
			maxU: boxMaxU,
			minV: boxMinV,
			maxV: boxMaxV,
		};
		placedList.push(placed);
		minU = Math.min(minU, boxMinU);
		maxU = Math.max(maxU, boxMaxU);
		minV = Math.min(minV, boxMinV);
		maxV = Math.max(maxV, boxMaxV);
	}
	if (placedList.length === 0) {
		return { placed: 0, cells: 0, query: () => null };
	}
	const spanU = Math.max(1e-6, maxU - minU);
	const spanV = Math.max(1e-6, maxV - minV);
	const cellSize = Math.max(0.25, Math.min(4, Math.sqrt((spanU * spanV) / placedList.length)));
	const columns = Math.max(1, Math.ceil(spanU / cellSize));
	const rows = Math.max(1, Math.ceil(spanV / cellSize));
	const buckets = new Map<number, Placed[]>();
	const cellOf = (u: number, v: number): number => {
		const column = Math.max(0, Math.min(columns - 1, Math.floor((u - minU) / cellSize)));
		const row = Math.max(0, Math.min(rows - 1, Math.floor((v - minV) / cellSize)));
		return row * columns + column;
	};
	for (const placed of placedList) {
		const firstColumn = Math.max(0, Math.floor((placed.minU - minU) / cellSize));
		const lastColumn = Math.max(0, Math.min(columns - 1, Math.floor((placed.maxU - minU) / cellSize)));
		const firstRow = Math.max(0, Math.floor((placed.minV - minV) / cellSize));
		const lastRow = Math.max(0, Math.min(rows - 1, Math.floor((placed.maxV - minV) / cellSize)));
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
		query(css, local, toleranceCss, project) {
			const radius = toleranceCss * metresPerCssPx + 1e-6;
			const firstColumn = Math.max(0, Math.floor((local[0] - radius - minU) / cellSize));
			const lastColumn = Math.min(
				columns - 1,
				Math.floor((local[0] + radius - minU) / cellSize),
			);
			const firstRow = Math.max(0, Math.floor((local[1] - radius - minV) / cellSize));
			const lastRow = Math.min(rows - 1, Math.floor((local[1] + radius - minV) / cellSize));
			const seen = new Set<SectionFragment>();
			let best: Candidate | null = null;
			const consider = (placed: Placed): void => {
				if (seen.has(placed.fragment)) return;
				seen.add(placed.fragment);
				const { fragment } = placed;
				const polygon = fragment.geometry.kind === 'polygon' ? fragment.geometry.polygon : null;
				let candidate: { distanceCss: number; local: SectionVec2 } | null = null;
				if (polygon !== null && contains(polygon, local)) {
					candidate = { distanceCss: 0, local };
				} else if (polygon === null) {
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
								: Math.max(
										0,
										Math.min(
											1,
											((css[0] - worldA[0]) * dx + (css[1] - worldA[1]) * dy) / squared,
										),
									);
						const nearestX = worldA[0] + dx * amount;
						const nearestY = worldA[1] + dy * amount;
						const distanceCss = Math.hypot(css[0] - nearestX, css[1] - nearestY);
						if (distanceCss > toleranceCss) continue;
						if (candidate === null || distanceCss < candidate.distanceCss) {
							candidate = { distanceCss, local: closestOnSegment(local, a, b).point };
						}
					}
				}
				if (candidate === null) return;
				if (
					best === null ||
					placed.layer > best.layer ||
					(placed.layer === best.layer && candidate.distanceCss < best.distanceCss) ||
					(placed.layer === best.layer &&
						candidate.distanceCss === best.distanceCss &&
						fragment.ref.sourceId.localeCompare(best.fragment.ref.sourceId) < 0)
				) {
					best = {
						fragment,
						layer: placed.layer,
						distanceCss: candidate.distanceCss,
						local: candidate.local,
					};
				}
			};
			for (let row = firstRow; row <= lastRow; row += 1) {
				for (let column = firstColumn; column <= lastColumn; column += 1) {
					const list = buckets.get(row * columns + column);
					if (list !== undefined) for (const placed of list) consider(placed);
				}
			}
			for (const placed of spills) consider(placed);
			return best === null ? null : (best as Candidate).fragment;
		},
	};
}

/** The grid's placement count, for the research report. */
export function sectionPickIndexSize(index: SectionPickIndex): number {
	return index.placed;
}

export type { Candidate, Placed };
