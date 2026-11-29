/**
 * Frozen reference: `classifySectionEdges` as it stood at `898bbf464`, before
 * the occluder BVH (#458) — the `wMin`-sorted linear scan with its early break.
 *
 * Lines are verbatim from `git show 898bbf464:packages/layout-core/src/plan/
 * section/visibility.ts`; only the import paths and the exported name differ.
 * Do not edit: a reference that changes with the code under test proves
 * nothing. If the shipped classifier's output is meant to change, re-derive
 * this file from that commit and say so. The SL perf probe
 * (`apps/editor/perf/sl-family/probe.ts`) times against this same copy.
 */
import type { WorkObserver } from '../../src/kernel/work-observer';
import { countWork, p2311Measure } from '../../src/kernel/work-observer';
import type { SectionFrame } from '../../src/plan/section/frame';
import type { SectionEdge, SectionOccluder, SectionVec2 } from '../../src/plan/section/types';
import {
	insideIntervals,
	pieceOf,
	subtractOverlaps,
	type SectionEdgePiece,
	type SectionWorkCount,
} from '../../src/plan/section/visibility-occlusion';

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

export function classifySectionEdgesAt898bbf464(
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
