import type { WorkObserver } from '../../kernel/work-observer';
import { countWork, p2311Measure } from '../../kernel/work-observer';
import { type SectionFrame } from './frame';
import {
	type SectionEdge,
	type SectionFragment,
	type SectionOccluder,
	type SectionVec2,
} from './types';
import {
	insideIntervals,
	pieceOf,
	subtractOverlaps,
	type SectionEdgePiece,
	type SectionWorkCount,
} from './visibility-occlusion';

export type { SectionEdgePiece } from './visibility-occlusion';
export { buildOccluders, clipSectionFace } from './visibility-occluders';

const COINCIDENT_EPS = 1e-6;

export {
	featureEdges,
	suppressedFaceSegments,
	type SuppressedSegment,
} from './visibility-edges';

type HiddenSpan = { start: number; end: number };

/**
 * Insert a parameter span into a sorted, merged span list.
 *
 * The merge rule is the one `unionIntervals` documents: two spans that meet
 * within `1e-9` are one covered span, so a tessellated boundary never leaks a
 * zero-length projected sliver through a seam.
 */
function addSpan(spans: HiddenSpan[], start: number, end: number): void {
	let at = 0;
	while (at < spans.length && spans[at]!.start < start) at += 1;
	spans.splice(at, 0, { start, end });
	if (at > 0) {
		const before = spans[at - 1]!;
		const current = spans[at]!;
		if (current.start <= before.end + 1e-9) {
			if (current.end > before.end) before.end = current.end;
			spans.splice(at, 1);
			at -= 1;
		}
	}
	while (at + 1 < spans.length) {
		const current = spans[at]!;
		const after = spans[at + 1]!;
		if (after.start > current.end + 1e-9) break;
		if (after.end > current.end) current.end = after.end;
		spans.splice(at + 1, 1);
	}
}

function spansCoverAll(spans: readonly HiddenSpan[]): boolean {
	return spans.length === 1 && spans[0]!.start <= 1e-9 && spans[0]!.end >= 1 - 1e-9;
}

/**
 * The open parameter interval of one edge inside one convex occluder.
 *
 * This is the same containment the general boundary walk establishes, but the
 * polygon's half-planes are precomputed and unit-normalized, so it is one
 * allocation-free pass: no boundary array, no sort, no midpoint membership
 * test. A segment that lies along a boundary edge reports `boundary: true` and
 * the caller keeps the general path, which is where the interior-seam and
 * strict-boundary rules live. Every other case is exactly the open interval
 * between the two extreme crossings, so the result is unchanged.
 */
type ConvexSpan = { start: number; end: number; boundary: boolean; outside: boolean };

function convexInsideSpan(
	planes: readonly number[],
	start: SectionVec2,
	end: SectionVec2,
): ConvexSpan {
	let enter = 0;
	let exit = 1;
	let boundary = false;
	const startU = start[0];
	const startV = start[1];
	const endU = end[0];
	const endV = end[1];
	const dx = endU - startU;
	const dz = endV - startV;
	for (let index = 0; index + 4 < planes.length; index += 5) {
		const ex = planes[index]!;
		const ez = planes[index + 1]!;
		const ax = planes[index + 2]!;
		const az = planes[index + 3]!;
		const length = planes[index + 4]!;
		// Positive inside (the interior is on the left of the stored edge). The
		// numerator, denominator and quotient are the exact expressions
		// `boundaryParameters` evaluates, so a crossing parameter here is
		// bit-identical to the general path's.
		const relativeX = ax - startU;
		const relativeZ = az - startV;
		const atStart = relativeX * ez - relativeZ * ex;
		const atEnd = (ax - endU) * ez - (az - endV) * ex;
		if (atStart > 0 && atEnd > 0) continue;
		const tolerance = 1e-9 * length;
		if (
			atStart >= -tolerance &&
			atStart <= tolerance &&
			atEnd >= -tolerance &&
			atEnd <= tolerance
		) {
			boundary = true;
			continue;
		}
		// Entirely outside (or on) this half-plane: no point is strictly inside.
		if (atStart <= 0 && atEnd <= 0) {
			return { start: 0, end: 0, boundary, outside: true };
		}
		const denominator = dx * ez - dz * ex;
		const crossing = denominator === 0 ? atStart / (atStart - atEnd) : atStart / denominator;
		if (atStart > 0) {
			if (crossing < exit) exit = crossing;
		} else if (crossing > enter) enter = crossing;
	}
	const lo = Math.max(0, enter);
	const hi = Math.min(1, exit);
	if (!(hi - lo > 1e-9)) {
		return { start: 0, end: 0, boundary, outside: true };
	}
	// Strict containment is the general path's question, not the half-plane
	// sign: `strictlyInside` demands a real interior margin of 1e-9 m, so an
	// edge a nanometre or less inside a face is a boundary case. Without this
	// second look the same edge flips between projected and hidden when a rigid
	// motion rounds it to the other side of the face by 1e-16.
	if (!boundary) {
		const mid = (lo + hi) / 2;
		for (let index = 0; index + 4 < planes.length; index += 5) {
			const ex = planes[index]!;
			const ez = planes[index + 1]!;
			const ax = planes[index + 2]!;
			const az = planes[index + 3]!;
			const length = planes[index + 4]!;
			const atStart = (ax - startU) * ez - (az - startV) * ex;
			const atEnd = (ax - endU) * ez - (az - endV) * ex;
			if (atStart + (atEnd - atStart) * mid <= 1e-9 * length) {
				boundary = true;
				break;
			}
		}
	}
	return { start: lo, end: hi, boundary, outside: false };
}

/** `depth(u, v) - w + 1e-6` at one parameter, with the general path's arithmetic. */
function depthValueAt(
	amount: number,
	start: SectionVec2,
	end: SectionVec2,
	wStart: number,
	wEnd: number,
	depth: SectionOccluder['depth'],
): number {
	const u = start[0] + (end[0] - start[0]) * amount;
	const v = start[1] + (end[1] - start[1]) * amount;
	return depth.du * u + depth.dv * v + depth.c - (wStart + (wEnd - wStart) * amount) + 1e-6;
}

export function classifySectionEdges(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: SectionFrame,
	observer?: WorkObserver,
): { projected: SectionEdgePiece[]; hidden: SectionEdgePiece[] } {
	const report: SectionWorkCount = (name) => {
		observer?.count(name, 1);
		countWork(name);
	};
	const projected: SectionEdgePiece[] = [];
	const hidden: SectionEdgePiece[] = [];
	const spans: HiddenSpan[] = [];
	for (const edge of edges) {
		countWork('section:edge-visit');
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		const wStart = frame.depth(edge.a);
		const wEnd = frame.depth(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		report('section:edge');
		spans.length = 0;
		const test = (occluder: SectionOccluder): boolean => {
			report('section:occlusion-test');
			const depth = occluder.depth;
			if (occluder.convex) {
				const span = convexInsideSpan(occluder.planes, start, end);
				if (span.outside) return false;
				if (!span.boundary) {
					report('section:occlusion-convex');
					const a = depthValueAt(span.start, start, end, wStart, wEnd, depth);
					const b = depthValueAt(span.end, start, end, wStart, wEnd, depth);
					if (a < 0 && b < 0) {
						addSpan(spans, span.start, span.end);
					} else if (a < 0 || b < 0) {
						const root = span.start + ((span.end - span.start) * a) / (a - b);
						addSpan(spans, a < 0 ? span.start : root, a < 0 ? root : span.end);
					}
					if (spansCoverAll(spans)) {
						report('section:occlusion-covered');
						return true;
					}
					return false;
				}
			}
			for (const interval of insideIntervals(start, end, occluder.polygon, occluder.interior)) {
				const a = depthValueAt(interval.start, start, end, wStart, wEnd, depth);
				const b = depthValueAt(interval.end, start, end, wStart, wEnd, depth);
				if (a < 0 && b < 0) {
					addSpan(spans, interval.start, interval.end);
				} else if (a < 0 || b < 0) {
					const root = interval.start + ((interval.end - interval.start) * a) / (a - b);
					addSpan(spans, a < 0 ? interval.start : root, a < 0 ? root : interval.end);
				}
			}
			if (spansCoverAll(spans)) {
				report('section:occlusion-covered');
				return true;
			}
			return false;
		};
		const minU = Math.min(start[0], end[0]);
		const maxU = Math.max(start[0], end[0]);
		const minV = Math.min(start[1], end[1]);
		const maxV = Math.max(start[1], end[1]);
		const wMax = Math.max(wStart, wEnd);
		for (const occluder of occluders) {
			// Occluders are wMin-sorted: once the nearest possible depth is behind
			// the deepest point of the edge, none of the rest can hide any of it.
			if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
			if (
				occluder.box.maxU < minU ||
				occluder.box.minU > maxU ||
				occluder.box.maxV < minV ||
				occluder.box.minV > maxV
			) {
				continue;
			}
			// A pair is counted once its boxes overlap: that is the census the
			// screening cascade is measured against, independently of how many of
			// those pairs the exact test then sees.
			report('section:occlusion-pair');
			// Strict side separation is only sound on a side without an interior
			// seam: on a seam the boundary is material and a stroke just outside the
			// box can still be covered. 0.5e-9 keeps the edge inside the 1e-9
			// interior margin, so no point of it is strictly covered.
			if (
				((occluder.openSides & 1) !== 0 && maxU <= occluder.box.minU + 0.5e-9) ||
				((occluder.openSides & 2) !== 0 && minU >= occluder.box.maxU - 0.5e-9) ||
				((occluder.openSides & 4) !== 0 && maxV <= occluder.box.minV + 0.5e-9) ||
				((occluder.openSides & 8) !== 0 && minV >= occluder.box.maxV - 0.5e-9)
			) {
				continue;
			}
			// Exact endpoint depth screen: the gap is affine along the edge, so both
			// endpoints below the hiding margin means no point can be hidden.
			const depth = occluder.depth;
			const gapStart = wStart - (depth.du * start[0] + depth.dv * start[1] + depth.c);
			const gapEnd = wEnd - (depth.du * end[0] + depth.dv * end[1] + depth.c);
			if (gapStart <= 1e-6 - 1e-12 && gapEnd <= 1e-6 - 1e-12) continue;
			if (test(occluder)) break;
		}
		const at = (amount: number): SectionVec2 => [
			start[0] + (end[0] - start[0]) * amount,
			start[1] + (end[1] - start[1]) * amount,
		];
		let cursor = 0;
		for (const span of spans) {
			if (span.start - cursor > 1e-9) {
				projected.push(
					pieceOf(
						edge,
						at(cursor),
						at(span.start),
						wStart + (wEnd - wStart) * cursor,
						wStart + (wEnd - wStart) * span.start,
					),
				);
			}
			hidden.push(
				pieceOf(
					edge,
					at(span.start),
					at(span.end),
					wStart + (wEnd - wStart) * span.start,
					wStart + (wEnd - wStart) * span.end,
				),
			);
			cursor = Math.max(cursor, span.end);
		}
		if (1 - cursor > 1e-9)
			projected.push(
				pieceOf(
					edge,
					at(cursor),
					at(1),
					wStart + (wEnd - wStart) * cursor,
					wStart + (wEnd - wStart) * 1,
				),
			);
	}
	return p2311Measure('section:classify-overlap', () => {
		const projectedUnique = subtractOverlaps(projected, [], report);
		return {
			projected: projectedUnique,
			hidden: subtractOverlaps(hidden, projectedUnique, report),
		};
	});
}

function _pointOnSpan(point: SectionVec2, start: SectionVec2, end: SectionVec2): boolean {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const squared = dx * dx + dz * dz;
	if (!(squared > 0)) {
		return Math.hypot(point[0] - start[0], point[1] - start[1]) <= COINCIDENT_EPS;
	}
	const amount = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / squared;
	if (amount < -1e-6 || amount > 1 + 1e-6) return false;
	const x = start[0] + dx * amount;
	const z = start[1] + dz * amount;
	return Math.hypot(point[0] - x, point[1] - z) <= COINCIDENT_EPS;
}

/** Every feature edge of a revealed source, over its crop-only extent. */
export function revealedEdgePieces(
	edges: readonly SectionEdge[],
	frame: SectionFrame,
): SectionEdgePiece[] {
	const pieces: SectionEdgePiece[] = [];
	for (const edge of edges) {
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		pieces.push(pieceOf(edge, start, end, frame.depth(edge.a), frame.depth(edge.b)));
	}
	return pieces;
}

/** The cut polygons of a set of fragments, for the occlusion pass. */
export function cutPolygonsOf(fragments: readonly SectionFragment[]): SectionVec2[][] {
	const polygons: SectionVec2[][] = [];
	for (const fragment of fragments) {
		if (fragment.geometry.kind === 'polygon') polygons.push([...fragment.geometry.polygon]);
	}
	return polygons;
}
