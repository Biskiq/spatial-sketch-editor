/**
 * Experimental spatial-index visibility classifier.
 *
 * The shipped classifier sorts occluders by the nearest depth they can reach and
 * breaks the scan once that depth is behind the edge. That break only helps when
 * the slab is shallow: on a 4 m-deep cut the occluders span the whole depth, so
 * every edge scans every occluder. The wide fixture (18.8k edges × 2.7k
 * occluders ≈ 50M box rejections) spends ~280 ms/run in that scan; only 58k of
 * those pairs ever overlap.
 *
 * This variant keeps the shipped exact test, the same occluder order and the same
 * early break, and replaces the linear scan with a uniform `(u, v)` grid over
 * occluder boxes:
 *
 * - an occluder is inserted into every cell its box overlaps, unless it spans
 *   more than `SPILL_CELLS` cells, in which case it goes into an always-checked
 *   list (a 240 m Room fill is one such occluder);
 * - an edge queries the cells its own box overlaps;
 * - candidates are de-duplicated and sorted by `wMin`, so the shipped early
 *   break and the union-of-spans result are unchanged.
 *
 * It is a research prototype, not production code.
 */
import type { SectionFrame } from '../../../../../packages/layout-core/src/plan/section/frame';
import type {
	SectionEdge,
	SectionOccluder,
} from '../../../../../packages/layout-core/src/plan/section/types';
import {
	insideIntervals,
	pieceOf,
	subtractOverlaps,
	type SectionEdgePiece,
	type SectionWorkCount,
} from '../../../../../packages/layout-core/src/plan/section/visibility-occlusion';

const SPILL_CELLS = 64;

export type OccluderIndexStats = {
	readonly cells: number;
	readonly spills: number;
	readonly candidates: number;
	readonly visited: number;
	readonly emitted: number;
	readonly depthLayers: number;
};

const stats: OccluderIndexStats = {
	cells: 0,
	spills: 0,
	candidates: 0,
	visited: 0,
	emitted: 0,
	depthLayers: 0,
};

export function occluderIndexStats(): OccluderIndexStats {
	return stats;
}

type Grid = {
	readonly cellSize: number;
	readonly minU: number;
	readonly minV: number;
	readonly columns: number;
	readonly rows: number;
	readonly buckets: Map<number, SectionOccluder[]>;
	readonly spills: SectionOccluder[];
};

function buildGrid(occluders: readonly SectionOccluder[]): Grid | null {
	if (occluders.length === 0) return null;
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	for (const occluder of occluders) {
		if (occluder.box.minU < minU) minU = occluder.box.minU;
		if (occluder.box.maxU > maxU) maxU = occluder.box.maxU;
		if (occluder.box.minV < minV) minV = occluder.box.minV;
		if (occluder.box.maxV > maxV) maxV = occluder.box.maxV;
	}
	const spanU = Math.max(1e-6, maxU - minU);
	const spanV = Math.max(1e-6, maxV - minV);
	const cellSize = Math.max(0.25, Math.min(4, Math.sqrt((spanU * spanV) / occluders.length)));
	const columns = Math.max(1, Math.ceil(spanU / cellSize));
	const rows = Math.max(1, Math.ceil(spanV / cellSize));
	const buckets = new Map<number, SectionOccluder[]>();
	const spills: SectionOccluder[] = [];
	for (const occluder of occluders) {
		const firstColumn = Math.max(0, Math.floor((occluder.box.minU - minU) / cellSize));
		const lastColumn = Math.min(columns - 1, Math.floor((occluder.box.maxU - minU) / cellSize));
		const firstRow = Math.max(0, Math.floor((occluder.box.minV - minV) / cellSize));
		const lastRow = Math.min(rows - 1, Math.floor((occluder.box.maxV - minV) / cellSize));
		const count = (lastColumn - firstColumn + 1) * (lastRow - firstRow + 1);
		if (count > SPILL_CELLS) {
			spills.push(occluder);
			continue;
		}
		for (let row = firstRow; row <= lastRow; row += 1) {
			for (let column = firstColumn; column <= lastColumn; column += 1) {
				const key = row * columns + column;
				const list = buckets.get(key);
				if (list === undefined) buckets.set(key, [occluder]);
				else list.push(occluder);
			}
		}
	}
	return { cellSize, minU, minV, columns, rows, buckets, spills };
}

export function classifySectionEdgesIndexed(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: SectionFrame,
	observerReport?: SectionWorkCount,
): { projected: SectionEdgePiece[]; hidden: SectionEdgePiece[] } {
	const grid = buildGrid(occluders);
	const layers = new Set<number>();
	for (const occluder of occluders) layers.add(Math.round(occluder.wMin * 1000));
	stats.depthLayers = layers.size;
	stats.cells = grid?.buckets.size ?? 0;
	stats.spills = grid?.spills.length ?? 0;
	stats.candidates = 0;
	stats.visited = 0;
	stats.emitted = 0;
	const projected: SectionEdgePiece[] = [];
	const hidden: SectionEdgePiece[] = [];
	const spans: Array<{ start: number; end: number }> = [];
	const candidates: SectionOccluder[] = [];

	const addSpan = (start: number, end: number): void => {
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
	};

	for (const edge of edges) {
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		const wStart = frame.depth(edge.a);
		const wEnd = frame.depth(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		observerReport?.('section:edge');
		spans.length = 0;
		const minU = Math.min(start[0], end[0]);
		const maxU = Math.max(start[0], end[0]);
		const minV = Math.min(start[1], end[1]);
		const maxV = Math.max(start[1], end[1]);
		const wMax = Math.max(wStart, wEnd);

		candidates.length = 0;
		if (grid !== null) {
			const firstColumn = Math.max(0, Math.floor((minU - grid.minU) / grid.cellSize));
			const lastColumn = Math.min(
				grid.columns - 1,
				Math.floor((maxU - grid.minU) / grid.cellSize),
			);
			const firstRow = Math.max(0, Math.floor((minV - grid.minV) / grid.cellSize));
			const lastRow = Math.min(grid.rows - 1, Math.floor((maxV - grid.minV) / grid.cellSize));
			for (let row = firstRow; row <= lastRow; row += 1) {
				for (let column = firstColumn; column <= lastColumn; column += 1) {
					const list = grid.buckets.get(row * grid.columns + column);
					if (list !== undefined) for (const occluder of list) candidates.push(occluder);
				}
			}
			for (const occluder of grid.spills) candidates.push(occluder);
			candidates.sort((left, right) => left.wMin - right.wMin);
		} else {
			for (const occluder of occluders) candidates.push(occluder);
		}
		stats.candidates += candidates.length;

		for (const occluder of candidates) {
			stats.visited += 1;
			if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
			if (
				occluder.box.maxU < minU ||
				occluder.box.minU > maxU ||
				occluder.box.maxV < minV ||
				occluder.box.minV > maxV
			) {
				continue;
			}
			observerReport?.('section:occlusion-pair');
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
			observerReport?.('section:occlusion-test');
			for (const interval of insideIntervals(start, end, occluder.polygon, occluder.interior)) {
				const a =
					depth.du * (start[0] + (end[0] - start[0]) * interval.start) +
					depth.dv * (start[1] + (end[1] - start[1]) * interval.start) +
					depth.c -
					(wStart + (wEnd - wStart) * interval.start) +
					1e-6;
				const b =
					depth.du * (start[0] + (end[0] - start[0]) * interval.end) +
					depth.dv * (start[1] + (end[1] - start[1]) * interval.end) +
					depth.c -
					(wStart + (wEnd - wStart) * interval.end) +
					1e-6;
				if (a < 0 && b < 0) {
					addSpan(interval.start, interval.end);
				} else if (a < 0 || b < 0) {
					const root = interval.start + ((interval.end - interval.start) * a) / (a - b);
					addSpan(a < 0 ? interval.start : root, a < 0 ? root : interval.end);
				}
			}
			if (spans.length === 1 && spans[0]!.start <= 0 && spans[0]!.end >= 1) {
				observerReport?.('section:occlusion-covered');
				break;
			}
		}

		const at = (amount: number): readonly [number, number] => [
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
		if (1 - cursor > 1e-9) {
			projected.push(pieceOf(edge, at(cursor), at(1), wStart + (wEnd - wStart) * cursor, wEnd));
		}
	}

	stats.emitted += projected.length + hidden.length;
	const projectedUnique = subtractOverlaps(projected, [], observerReport);
	return {
		projected: projectedUnique,
		hidden: subtractOverlaps(hidden, projectedUnique, observerReport),
	};
}
