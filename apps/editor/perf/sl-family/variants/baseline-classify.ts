/**
 * The pre-optimization classifier, verbatim, as the differential reference.
 *
 * This is `classifySectionEdges` as it stood at `898bbf464` — the commit this
 * branch started from — **including its work-observer reporting**. The probe
 * installs the same observer for this and the shipped classifier, so the two
 * timings differ only in the algorithm and in how many visits their counters
 * receive, which is exactly the difference being measured. Nothing else is
 * changed: the same screening cascade, the same `wMin`-sorted scan with its
 * early `break`, the same span merge, the same two `subtractOverlaps` passes.
 *
 * It exists so the shipped BVH can be checked against the algorithm it replaced
 * rather than against a rounding of itself. The probe compares every emitted
 * piece at full precision, in emission order, so a reordered or re-rounded
 * result is a failure rather than a tolerated difference.
 *
 * Do not "improve" this file. A reference that changes with the code under test
 * proves nothing; if the shipped classifier's output is meant to change, change
 * it in the shipped code and re-derive this baseline from that commit.
 */
import type { SectionFrame } from '../../../../../packages/layout-core/src/plan/section/frame';
import {
	countWork,
	type WorkObserver,
} from '../../../../../packages/layout-core/src/kernel/work-observer';
import {
	insideIntervals,
	pieceOf,
	subtractOverlaps,
	type SectionEdgePiece,
	type SectionWorkCount,
} from '../../../../../packages/layout-core/src/plan/section/visibility-occlusion';
import type {
	SectionEdge,
	SectionOccluder,
	SectionVec2,
} from '../../../../../packages/layout-core/src/plan/section/types';

type HiddenSpan = { start: number; end: number };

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
	return spans.length === 1 && spans[0]!.start <= 0 && spans[0]!.end >= 1;
}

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

export function classifySectionEdgesBaseline(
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
			report('section:occlusion-pair');
			if (
				((occluder.openSides & 1) !== 0 && maxU <= occluder.box.minU + 0.5e-9) ||
				((occluder.openSides & 2) !== 0 && minU >= occluder.box.maxU - 0.5e-9) ||
				((occluder.openSides & 4) !== 0 && maxV <= occluder.box.minV + 0.5e-9) ||
				((occluder.openSides & 8) !== 0 && minV >= occluder.box.maxV - 0.5e-9)
			) {
				continue;
			}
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
	const projectedUnique = subtractOverlaps(projected, [], report);
	return {
		projected: projectedUnique,
		hidden: subtractOverlaps(hidden, projectedUnique, report),
	};
}
