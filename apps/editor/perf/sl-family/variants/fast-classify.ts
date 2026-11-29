/**
 * Experimental allocation-free replacement for `classifySectionEdges`.
 *
 * The measured implementation allocates, per (edge, occluder) pair, a sorted
 * boundary-parameter array and an interval array, then splices into a span array
 * and allocates output points. The CPU profile attributes ~40% of a Section
 * evaluation to `classifySectionEdges` self time and another ~30% to GC.
 *
 * This variant keeps the exact same predicates, tolerances and output pieces,
 * but:
 *
 * - reuses growable scratch arrays for boundary parameters, intervals and spans;
 * - never splices: spans are kept in a fixed array with count;
 * - inlines containment and interior-seam tests with identical arithmetic;
 * - avoids `Math.hypot` in the distance predicates.
 *
 * It is a research prototype, not production code.
 */
import type { LayoutVec2 } from '../../../../../packages/layout-core/src/geometry/coordinates';
import { pointInPolygon } from '../../../../../packages/layout-core/src/geometry/objects';
import type { SectionFrame } from '../../../../../packages/layout-core/src/plan/section/frame';
import type {
	SectionEdge,
	SectionOccluder,
	SectionVec2,
} from '../../../../../packages/layout-core/src/plan/section/types';
import {
	pieceOf,
	subtractOverlaps,
	type SectionEdgePiece,
	type SectionWorkCount,
} from '../../../../../packages/layout-core/src/plan/section/visibility-occlusion';

const EPS = 1e-9;
const INTERIOR_EPS = 1e-9;

function onInteriorScratch(
	point: SectionVec2,
	segments: SectionOccluder['interior'],
): boolean {
	for (let at = 0; at < segments.length; at += 1) {
		const segment = segments[at]!;
		const a = segment[0];
		const b = segment[1];
		const dx = b[0] - a[0];
		const dz = b[1] - a[1];
		const squared = dx * dx + dz * dz;
		if (!(squared > 0)) continue;
		const amount = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / squared;
		if (amount < -1e-9 || amount > 1 + 1e-9) continue;
		const x = a[0] + dx * amount;
		const z = a[1] + dz * amount;
		const ex = point[0] - x;
		const ez = point[1] - z;
		if (Math.sqrt(ex * ex + ez * ez) <= INTERIOR_EPS) return true;
	}
	return false;
}

function strictlyInsideScratch(point: SectionVec2, polygon: readonly SectionVec2[]): boolean {
	if (!pointInPolygon(point as LayoutVec2, polygon as readonly LayoutVec2[])) return false;
	let best = Number.POSITIVE_INFINITY;
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const dx = b[0] - a[0];
		const dz = b[1] - a[1];
		const squared = dx * dx + dz * dz;
		if (!(squared > 0)) continue;
		const raw = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / squared;
		const amount = raw < 0 ? 0 : raw > 1 ? 1 : raw;
		const ex = point[0] - (a[0] + dx * amount);
		const ez = point[1] - (a[1] + dz * amount);
		const distance = Math.sqrt(ex * ex + ez * ez);
		if (distance < best) best = distance;
	}
	return best > EPS;
}

/** Growable scratch for the boundary-parameter and interval sweeps. */
class Scratch {
	values: Float64Array = new Float64Array(64);
	starts: Float64Array = new Float64Array(64);
	ends: Float64Array = new Float64Array(64);
	spanStarts: Float64Array = new Float64Array(64);
	spanEnds: Float64Array = new Float64Array(64);

	ensure(size: number): void {
		if (size <= this.values.length) return;
		let next = this.values.length;
		while (next < size) next *= 2;
		this.values = new Float64Array(next);
		this.starts = new Float64Array(next);
		this.ends = new Float64Array(next);
		this.spanStarts = new Float64Array(next);
		this.spanEnds = new Float64Array(next);
	}
}

function insertSorted(values: Float64Array, count: number, value: number): number {
	let at = count;
	while (at > 0 && values[at - 1]! > value) {
		values[at] = values[at - 1]!;
		at -= 1;
	}
	values[at] = value;
	return count + 1;
}

/**
 * Boundary parameters of `start → end` against `polygon`, into `scratch.values`.
 * Returns the count; the first two entries are always 0 and 1.
 */
function boundaryParametersInto(
	start: SectionVec2,
	end: SectionVec2,
	polygon: readonly SectionVec2[],
	scratch: Scratch,
	counted?: SectionWorkCount,
): number {
	scratch.ensure(polygon.length * 2 + 4);
	const values = scratch.values;
	values[0] = 0;
	values[1] = 1;
	let count = 2;
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const lengthSquared = dx * dx + dz * dz;
	counted?.('section:boundary-scan');
	for (let index = 0; index < polygon.length; index += 1) {
		counted?.('section:boundary-edge');
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const ex = b[0] - a[0];
		const ez = b[1] - a[1];
		const denominator = dx * ez - dz * ex;
		if (Math.abs(denominator) <= 1e-12) {
			if (Math.abs((a[0] - start[0]) * dz - (a[1] - start[1]) * dx) > 1e-9) continue;
			if (lengthSquared > 0) {
				for (let side = 0; side < 2; side += 1) {
					const point = side === 0 ? a : b;
					const amount =
						((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / lengthSquared;
					if (amount >= -1e-9 && amount <= 1 + 1e-9) {
						count = insertSorted(values, count, amount < 0 ? 0 : amount > 1 ? 1 : amount);
					}
				}
			}
			continue;
		}
		const relativeX = a[0] - start[0];
		const relativeZ = a[1] - start[1];
		const amount = (relativeX * ez - relativeZ * ex) / denominator;
		const alongEdge = (relativeX * dz - relativeZ * dx) / denominator;
		if (amount < -1e-9 || amount > 1 + 1e-9) continue;
		if (alongEdge < -1e-9 || alongEdge > 1 + 1e-9) continue;
		count = insertSorted(values, count, amount < 0 ? 0 : amount > 1 ? 1 : amount);
	}
	return count;
}

type ClassifyResult = { projected: SectionEdgePiece[]; hidden: SectionEdgePiece[] };

export type ClassifyStats = {
	pairs: number;
	tests: number;
	vertices: number;
	intervals: number;
};

/** Read after a call; the probe uses it to size the exact-test cost. */
export const classifyStats: ClassifyStats = { pairs: 0, tests: 0, vertices: 0, intervals: 0 };

/**
 * The same classification as `classifySectionEdges`, with reusable scratch.
 *
 * `occluders` must be in the shipped order (wMin-sorted): the early break is
 * part of the algorithm, not an optimisation of it.
 */
export function classifySectionEdgesFast(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: SectionFrame,
	observerReport?: SectionWorkCount,
): ClassifyResult {
	const report: SectionWorkCount = (name) => observerReport?.(name);
	const projected: SectionEdgePiece[] = [];
	const hidden: SectionEdgePiece[] = [];
	const scratch = new Scratch();
	let spanCount = 0;
	classifyStats.pairs = 0;
	classifyStats.tests = 0;
	classifyStats.vertices = 0;
	classifyStats.intervals = 0;

	for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
		const edge = edges[edgeIndex]!;
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		const wStart = frame.depth(edge.a);
		const wEnd = frame.depth(edge.b);
		const dx = end[0] - start[0];
		const dv = end[1] - start[1];
		if (dx * dx + dv * dv <= 1e-24) continue;
		report('section:edge');
		spanCount = 0;

		const minU = start[0] < end[0] ? start[0] : end[0];
		const maxU = start[0] < end[0] ? end[0] : start[0];
		const minV = start[1] < end[1] ? start[1] : end[1];
		const maxV = start[1] < end[1] ? end[1] : start[1];
		const wMax = wStart > wEnd ? wStart : wEnd;

		for (let occluderIndex = 0; occluderIndex < occluders.length; occluderIndex += 1) {
			const occluder = occluders[occluderIndex]!;
			if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
			const box = occluder.box;
			if (box.maxU < minU || box.minU > maxU || box.maxV < minV || box.minV > maxV) continue;
			report('section:occlusion-pair');
			classifyStats.pairs += 1;
			const openSides = occluder.openSides;
			if (
				((openSides & 1) !== 0 && maxU <= box.minU + 0.5e-9) ||
				((openSides & 2) !== 0 && minU >= box.maxU - 0.5e-9) ||
				((openSides & 4) !== 0 && maxV <= box.minV + 0.5e-9) ||
				((openSides & 8) !== 0 && minV >= box.maxV - 0.5e-9)
			) {
				continue;
			}
			const depth = occluder.depth;
			const gapStart = wStart - (depth.du * start[0] + depth.dv * start[1] + depth.c);
			const gapEnd = wEnd - (depth.du * end[0] + depth.dv * end[1] + depth.c);
			if (gapStart <= 1e-6 - 1e-12 && gapEnd <= 1e-6 - 1e-12) continue;

			report('section:occlusion-test');
			classifyStats.tests += 1;
			classifyStats.vertices += occluder.polygon.length;
			const boundaryCount = boundaryParametersInto(start, end, occluder.polygon, scratch, report);
			const values = scratch.values;
			let intervalCount = 0;
			for (let at = 0; at + 1 < boundaryCount; at += 1) {
				const from = values[at]!;
				const to = values[at + 1]!;
				if (!(to - from > 1e-9)) continue;
				const mid = (from + to) / 2;
				const point: SectionVec2 = [start[0] + dx * mid, start[1] + dv * mid];
				if (
					!onInteriorScratch(point, occluder.interior) &&
					!strictlyInsideScratch(point, occluder.polygon)
				) {
					continue;
				}
				const last = intervalCount - 1;
				if (last >= 0 && Math.abs(scratch.ends[last]! - from) <= 1e-9) {
					scratch.ends[last] = to;
				} else {
					scratch.starts[intervalCount] = from;
					scratch.ends[intervalCount] = to;
					intervalCount += 1;
				}
			}
			classifyStats.intervals += intervalCount;
			if (intervalCount === 0) continue;
			for (let at = 0; at < intervalCount; at += 1) {
				const from = scratch.starts[at]!;
				const to = scratch.ends[at]!;
				const uA = start[0] + dx * from;
				const vA = start[1] + dv * from;
				const uB = start[0] + dx * to;
				const vB = start[1] + dv * to;
				const a = depth.du * uA + depth.dv * vA + depth.c - (wStart + (wEnd - wStart) * from) + 1e-6;
				const b = depth.du * uB + depth.dv * vB + depth.c - (wStart + (wEnd - wStart) * to) + 1e-6;
				if (a < 0 && b < 0) {
					spanCount = insertSpan(scratch, spanCount, from, to);
				} else if (a < 0 || b < 0) {
					const root = from + ((to - from) * a) / (a - b);
					spanCount = insertSpan(
						scratch,
						spanCount,
						a < 0 ? from : root,
						a < 0 ? root : to,
					);
				}
			}
			if (spanCount === 1 && scratch.spanStarts[0]! <= 0 && scratch.spanEnds[0]! >= 1) {
				report('section:occlusion-covered');
				break;
			}
		}

		let cursor = 0;
		for (let at = 0; at < spanCount; at += 1) {
			const from = scratch.spanStarts[at]!;
			const to = scratch.spanEnds[at]!;
			if (from - cursor > 1e-9) {
				projected.push(
					pieceOf(
						edge,
						[start[0] + dx * cursor, start[1] + dv * cursor],
						[start[0] + dx * from, start[1] + dv * from],
						wStart + (wEnd - wStart) * cursor,
						wStart + (wEnd - wStart) * from,
					),
				);
			}
			hidden.push(
				pieceOf(
					edge,
					[start[0] + dx * from, start[1] + dv * from],
					[start[0] + dx * to, start[1] + dv * to],
					wStart + (wEnd - wStart) * from,
					wStart + (wEnd - wStart) * to,
				),
			);
			if (to > cursor) cursor = to;
		}
		if (1 - cursor > 1e-9) {
			projected.push(
				pieceOf(
					edge,
					[start[0] + dx * cursor, start[1] + dv * cursor],
					end,
					wStart + (wEnd - wStart) * cursor,
					wEnd,
				),
			);
		}
	}

	const projectedUnique = subtractOverlaps(projected, [], report);
	return {
		projected: projectedUnique,
		hidden: subtractOverlaps(hidden, projectedUnique, report),
	};
}

/** Sorted, merged span insertion with the shipped 1e-9 merge rule. */
function insertSpan(scratch: Scratch, count: number, start: number, end: number): number {
	let at = 0;
	while (at < count && scratch.spanStarts[at]! < start) at += 1;
	if (at < count) {
		for (let move = count; move > at; move -= 1) {
			scratch.spanStarts[move] = scratch.spanStarts[move - 1]!;
			scratch.spanEnds[move] = scratch.spanEnds[move - 1]!;
		}
	}
	scratch.spanStarts[at] = start;
	scratch.spanEnds[at] = end;
	count += 1;
	if (at > 0) {
		const previous = at - 1;
		if (scratch.spanStarts[at]! <= scratch.spanEnds[previous]! + 1e-9) {
			if (scratch.spanEnds[at]! > scratch.spanEnds[previous]!) {
				scratch.spanEnds[previous] = scratch.spanEnds[at]!;
			}
			for (let move = at; move + 1 < count; move += 1) {
				scratch.spanStarts[move] = scratch.spanStarts[move + 1]!;
				scratch.spanEnds[move] = scratch.spanEnds[move + 1]!;
			}
			count -= 1;
			at -= 1;
		}
	}
	while (at + 1 < count) {
		if (scratch.spanStarts[at + 1]! > scratch.spanEnds[at]! + 1e-9) break;
		if (scratch.spanEnds[at + 1]! > scratch.spanEnds[at]!) {
			scratch.spanEnds[at] = scratch.spanEnds[at + 1]!;
		}
		for (let move = at + 1; move + 1 < count; move += 1) {
			scratch.spanStarts[move] = scratch.spanStarts[move + 1]!;
			scratch.spanEnds[move] = scratch.spanEnds[move + 1]!;
		}
		count -= 1;
	}
	return count;
}
