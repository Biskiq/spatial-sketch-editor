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
import { buildOccluderIndex } from './visibility-occluder-index';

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
	// Only an exact full span can end the occluder scan. Snapping a
	// near-full span would move the emitted hidden endpoints by the inset.
	return spans.length === 1 && spans[0]!.start <= 0 && spans[0]!.end >= 1;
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
	// One index per evaluation; each edge then asks only about the occluders
	// that can actually reach it.
	const index = buildOccluderIndex(occluders);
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
		const box = {
			minU: Math.min(start[0], end[0]),
			maxU: Math.max(start[0], end[0]),
			minV: Math.min(start[1], end[1]),
			maxV: Math.max(start[1], end[1]),
		};
		const wMax = Math.max(wStart, wEnd);
		// Screening cascade, unchanged. Returns true when the edge is fully hidden
		// and no further occluder can add anything.
		const examine = (occluder: SectionOccluder): boolean => {
			if (occluder.wMin >= wMax - 1e-6 + 1e-12) return false;
			if (
				occluder.box.maxU < box.minU ||
				occluder.box.minU > box.maxU ||
				occluder.box.maxV < box.minV ||
				occluder.box.minV > box.maxV
			) {
				return false;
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
				((occluder.openSides & 1) !== 0 && box.maxU <= occluder.box.minU + 0.5e-9) ||
				((occluder.openSides & 2) !== 0 && box.minU >= occluder.box.maxU - 0.5e-9) ||
				((occluder.openSides & 4) !== 0 && box.maxV <= occluder.box.minV + 0.5e-9) ||
				((occluder.openSides & 8) !== 0 && box.minV >= occluder.box.maxV - 0.5e-9)
			) {
				return false;
			}
			// Exact endpoint depth screen: the gap is affine along the edge, so both
			// endpoints below the hiding margin means no point can be hidden.
			const depth = occluder.depth;
			const gapStart = wStart - (depth.du * start[0] + depth.dv * start[1] + depth.c);
			const gapEnd = wEnd - (depth.du * end[0] + depth.dv * end[1] + depth.c);
			if (gapStart <= 1e-6 - 1e-12 && gapEnd <= 1e-6 - 1e-12) return false;
			return test(occluder);
		};
		if (index !== null) {
			index.query(box, wMax, examine);
		} else {
			for (const occluder of occluders) {
				// Occluders are wMin-sorted: once the nearest possible depth is behind
				// the deepest point of the edge, none of the rest can hide any of it.
				if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
				if (examine(occluder)) break;
			}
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
