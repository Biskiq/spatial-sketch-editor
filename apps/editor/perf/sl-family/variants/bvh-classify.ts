/**
 * Experimental flat 2.5D SAH-BVH visibility classifier.
 *
 * The advisor's proposal: keep the exact per-pair test, but replace the linear
 * occluder scan with a flat typed-array BVH over `(u, v, wMin)`:
 *
 * - nodes store a tight 2D projected box and `subtreeWMin` (min depth in the
 *   subtree), so an edge prunes an entire subtree with one float compare;
 * - traversal visits the nearer child first, so fully hidden edges stop early;
 * - traversal aborts the moment the edge's parameter range is completely
 *   covered, which is exact because interval union is order-independent.
 *
 * Build is top-down 8-bin SAH over the three axes, leaves hold up to 6 occluders
 * sorted by depth. Everything is `Float64Array`/`Int32Array`: no heap objects,
 * no GC, and a tree small enough to stay in cache.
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

const LEAF_SIZE = 6;
const BINS = 8;
const EPS = 1e-9;

export type BvhStats = {
	readonly nodes: number;
	readonly leaves: number;
	readonly visits: number;
	readonly aborts: number;
	readonly rectTests: number;
	readonly polygonTests: number;
	readonly subtractMs: number;
};

const stats = { nodes: 0, leaves: 0, visits: 0, aborts: 0, rectTests: 0, polygonTests: 0, subtractMs: 0 };

/**
 * The inside-interval of an axis-aligned rectangle, matching `insideIntervals`
 * exactly for that case: the parameter range is the Liang–Barsky clip against
 * the rectangle, and it is accepted only when its midpoint is strictly inside
 * (more than 1e-9 m from every edge). Collinear-with-an-edge cases fall back to
 * the general path, which decides open/closed boundaries itself.
 */
function rectIntervals(
	start: readonly [number, number],
	end: readonly [number, number],
	rect: { u0: number; u1: number; v0: number; v1: number },
): Array<{ start: number; end: number }> | null {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	// A segment lying on a rectangle edge is a boundary case the general path owns.
	if (dx === 0 && (start[0] === rect.u0 || start[0] === rect.u1)) return null;
	if (dz === 0 && (start[1] === rect.v0 || start[1] === rect.v1)) return null;
	let low = 0;
	let high = 1;
	for (let side = 0; side < 4; side += 1) {
		const p = side === 0 ? -dx : side === 1 ? dx : side === 2 ? -dz : dz;
		const q =
			side === 0
				? start[0] - rect.u0
				: side === 1
					? rect.u1 - start[0]
					: side === 2
						? start[1] - rect.v0
						: rect.v1 - start[1];
		if (p === 0) {
			if (q < 0) return [];
			continue;
		}
		const amount = q / p;
		if (p < 0) {
			if (amount > high) return [];
			if (amount > low) low = amount;
		} else {
			if (amount < low) return [];
			if (amount < high) high = amount;
		}
	}
	if (!(high - low > 1e-9)) return [];
	const mid = (low + high) / 2;
	const u = start[0] + dx * mid;
	const v = start[1] + dz * mid;
	if (
		Math.min(u - rect.u0, rect.u1 - u, v - rect.v0, rect.v1 - v) > 1e-9
	) {
		return [{ start: low, end: high }];
	}
	return [];
}

const USE_RECT_FAST_PATH = process.env.SL_BVH_RECT !== '0';

export function bvhStats(): BvhStats {
	return stats;
}

class Bvh {
	readonly u0: Float64Array;
	readonly u1: Float64Array;
	readonly v0: Float64Array;
	readonly v1: Float64Array;
	readonly w: Float64Array;
	readonly nodeW: Float64Array;
	readonly left: Int32Array;
	readonly right: Int32Array;
	readonly start: Int32Array;
	readonly count: Int32Array;
	readonly order: Int32Array;
	readonly occluders: readonly SectionOccluder[];
	readonly rects: ReadonlyArray<{ u0: number; u1: number; v0: number; v1: number } | null>;
	readonly nodeBoxU0: Float64Array;
	readonly nodeBoxU1: Float64Array;
	readonly nodeBoxV0: Float64Array;
	readonly nodeBoxV1: Float64Array;
	readonly centroidU: Float64Array;
	readonly centroidV: Float64Array;
	readonly centroidW: Float64Array;
	nodes = 0;
	leaves = 0;

	constructor(occluders: readonly SectionOccluder[]) {
		const n = occluders.length;
		this.occluders = occluders;
		this.rects = occluders.map((occluder) =>
			USE_RECT_FAST_PATH ? axisAlignedRect(occluder) : null,
		);
		this.order = new Int32Array(n);
		this.u0 = new Float64Array(n);
		this.u1 = new Float64Array(n);
		this.v0 = new Float64Array(n);
		this.v1 = new Float64Array(n);
		this.w = new Float64Array(n);
		this.centroidU = new Float64Array(n);
		this.centroidV = new Float64Array(n);
		this.centroidW = new Float64Array(n);
		for (let index = 0; index < n; index += 1) {
			const box = occluders[index]!.box;
			this.order[index] = index;
			this.u0[index] = box.minU;
			this.u1[index] = box.maxU;
			this.v0[index] = box.minV;
			this.v1[index] = box.maxV;
			this.w[index] = occluders[index]!.wMin;
			this.centroidU[index] = (box.minU + box.maxU) / 2;
			this.centroidV[index] = (box.minV + box.maxV) / 2;
			this.centroidW[index] = occluders[index]!.wMin;
		}
		const maxNodes = Math.max(1, 2 * n + 1);
		this.nodeW = new Float64Array(maxNodes);
		this.nodeBoxU0 = new Float64Array(maxNodes);
		this.nodeBoxU1 = new Float64Array(maxNodes);
		this.nodeBoxV0 = new Float64Array(maxNodes);
		this.nodeBoxV1 = new Float64Array(maxNodes);
		this.left = new Int32Array(maxNodes).fill(-1);
		this.right = new Int32Array(maxNodes).fill(-1);
		this.start = new Int32Array(maxNodes);
		this.count = new Int32Array(maxNodes);
		if (n > 0) this.build(0, n);
		stats.nodes = this.nodes;
		stats.leaves = this.leaves;
	}

	private build(from: number, to: number): number {
		const node = this.nodes;
		this.nodes += 1;
		let minU = Infinity;
		let maxU = -Infinity;
		let minV = Infinity;
		let maxV = -Infinity;
		let minW = Infinity;
		for (let at = from; at < to; at += 1) {
			const index = this.order[at]!;
			if (this.u0[index]! < minU) minU = this.u0[index]!;
			if (this.u1[index]! > maxU) maxU = this.u1[index]!;
			if (this.v0[index]! < minV) minV = this.v0[index]!;
			if (this.v1[index]! > maxV) maxV = this.v1[index]!;
			if (this.w[index]! < minW) minW = this.w[index]!;
		}
		this.nodeBoxU0[node] = minU;
		this.nodeBoxU1[node] = maxU;
		this.nodeBoxV0[node] = minV;
		this.nodeBoxV1[node] = maxV;
		this.nodeW[node] = minW;
		const count = to - from;
		if (count <= LEAF_SIZE) {
			this.start[node] = from;
			this.count[node] = count;
			this.leaves += 1;
			this.sortLeaf(from, to);
			return node;
		}

		const parentArea = Math.max(1e-9, (maxU - minU) * (maxV - minV));
		let bestCost = count * parentArea;
		let bestAxis = -1;
		let bestBin = -1;
		const centroids = [this.centroidU, this.centroidV, this.centroidW];
		for (let axis = 0; axis < 3; axis += 1) {
			const values = centroids[axis]!;
			let axisMin = Infinity;
			let axisMax = -Infinity;
			for (let at = from; at < to; at += 1) {
				const value = values[this.order[at]!]!;
				if (value < axisMin) axisMin = value;
				if (value > axisMax) axisMax = value;
			}
			const extent = axisMax - axisMin;
			if (!(extent > 0)) continue;
			const binCount = new Int32Array(BINS);
			const boxU0 = new Float64Array(BINS).fill(Infinity);
			const boxU1 = new Float64Array(BINS).fill(-Infinity);
			const boxV0 = new Float64Array(BINS).fill(Infinity);
			const boxV1 = new Float64Array(BINS).fill(-Infinity);
			const scale = BINS / extent;
			for (let at = from; at < to; at += 1) {
				const index = this.order[at]!;
				let bin = Math.floor((values[index]! - axisMin) * scale);
				if (bin < 0) bin = 0;
				if (bin >= BINS) bin = BINS - 1;
				binCount[bin]! += 1;
				if (this.u0[index]! < boxU0[bin]!) boxU0[bin] = this.u0[index]!;
				if (this.u1[index]! > boxU1[bin]!) boxU1[bin] = this.u1[index]!;
				if (this.v0[index]! < boxV0[bin]!) boxV0[bin] = this.v0[index]!;
				if (this.v1[index]! > boxV1[bin]!) boxV1[bin] = this.v1[index]!;
			}
			const leftCount = new Int32Array(BINS);
			const leftU0 = new Float64Array(BINS).fill(Infinity);
			const leftU1 = new Float64Array(BINS).fill(-Infinity);
			const leftV0 = new Float64Array(BINS).fill(Infinity);
			const leftV1 = new Float64Array(BINS).fill(-Infinity);
			let running = 0;
			let runU0 = Infinity;
			let runU1 = -Infinity;
			let runV0 = Infinity;
			let runV1 = -Infinity;
			for (let bin = 0; bin < BINS - 1; bin += 1) {
				running += binCount[bin]!;
				if (boxU0[bin]! < runU0) runU0 = boxU0[bin]!;
				if (boxU1[bin]! > runU1) runU1 = boxU1[bin]!;
				if (boxV0[bin]! < runV0) runV0 = boxV0[bin]!;
				if (boxV1[bin]! > runV1) runV1 = boxV1[bin]!;
				leftCount[bin] = running;
				leftU0[bin] = runU0;
				leftU1[bin] = runU1;
				leftV0[bin] = runV0;
				leftV1[bin] = runV1;
			}
			let rightRunning = 0;
			let rightU0 = Infinity;
			let rightU1 = -Infinity;
			let rightV0 = Infinity;
			let rightV1 = -Infinity;
			for (let bin = BINS - 1; bin >= 1; bin -= 1) {
				rightRunning += binCount[bin]!;
				if (boxU0[bin]! < rightU0) rightU0 = boxU0[bin]!;
				if (boxU1[bin]! > rightU1) rightU1 = boxU1[bin]!;
				if (boxV0[bin]! < rightV0) rightV0 = boxV0[bin]!;
				if (boxV1[bin]! > rightV1) rightV1 = boxV1[bin]!;
				const left = leftCount[bin - 1]!;
				if (left === 0 || rightRunning === 0) continue;
				const leftArea = (leftU1[bin - 1]! - leftU0[bin - 1]!) * (leftV1[bin - 1]! - leftV0[bin - 1]!);
				const rightArea = (rightU1 - rightU0) * (rightV1 - rightV0);
				const cost = leftArea * left + rightArea * rightRunning;
				if (cost < bestCost) {
					bestCost = cost;
					bestAxis = axis;
					bestBin = bin;
				}
			}
		}

		if (bestAxis < 0) {
			this.start[node] = from;
			this.count[node] = count;
			this.leaves += 1;
			this.sortLeaf(from, to);
			return node;
		}

		const values = centroids[bestAxis]!;
		let axisMin = Infinity;
		let axisMax = -Infinity;
		for (let at = from; at < to; at += 1) {
			const value = values[this.order[at]!]!;
			if (value < axisMin) axisMin = value;
			if (value > axisMax) axisMax = value;
		}
		const scale = BINS / (axisMax - axisMin);
		let low = from;
		let high = to - 1;
		while (low <= high) {
			const index = this.order[low]!;
			let bin = Math.floor((values[index]! - axisMin) * scale);
			if (bin < 0) bin = 0;
			if (bin >= BINS) bin = BINS - 1;
			if (bin <= bestBin) low += 1;
			else {
				this.order[low] = this.order[high]!;
				this.order[high] = index;
				high -= 1;
			}
		}
		if (low === from || low === to) {
			this.start[node] = from;
			this.count[node] = count;
			this.leaves += 1;
			this.sortLeaf(from, to);
			return node;
		}
		const leftChild = this.build(from, low);
		const rightChild = this.build(low, to);
		this.left[node] = leftChild;
		this.right[node] = rightChild;
		return node;
	}

	private sortLeaf(from: number, to: number): void {
		for (let at = from + 1; at < to; at += 1) {
			const index = this.order[at]!;
			const depth = this.w[index]!;
			let scan = at - 1;
			while (scan >= from && this.w[this.order[scan]!]! > depth) {
				this.order[scan + 1] = this.order[scan]!;
				scan -= 1;
			}
			this.order[scan + 1] = index;
		}
	}
}

/** The occluder is an axis-aligned rectangle in section coordinates. */
function axisAlignedRect(
	occluder: SectionOccluder,
): { u0: number; u1: number; v0: number; v1: number } | null {
	const polygon = occluder.polygon;
	if (polygon.length !== 4 || (occluder.interior?.length ?? 0) > 0) return null;
	let u0 = Infinity;
	let u1 = -Infinity;
	let v0 = Infinity;
	let v1 = -Infinity;
	for (const point of polygon) {
		if (point[0] < u0) u0 = point[0];
		if (point[0] > u1) u1 = point[0];
		if (point[1] < v0) v0 = point[1];
		if (point[1] > v1) v1 = point[1];
	}
	if (!(u1 - u0 > 0) || !(v1 - v0 > 0)) return null;
	for (let index = 0; index < 4; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % 4]!;
		const axisAligned = (a[0] === b[0] && (a[0] === u0 || a[0] === u1)) || (a[1] === b[1] && (a[1] === v0 || a[1] === v1));
		if (!axisAligned) return null;
		if ((a[0] !== u0 && a[0] !== u1) || (a[1] !== v0 && a[1] !== v1)) return null;
	}
	return { u0, u1, v0, v1 };
}

export function classifySectionEdgesBvh(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: SectionFrame,
	observerReport?: SectionWorkCount,
): { projected: SectionEdgePiece[]; hidden: SectionEdgePiece[] } {
	stats.visits = 0;
	stats.aborts = 0;
	stats.rectTests = 0;
	stats.polygonTests = 0;
	stats.subtractMs = 0;
	const projected: SectionEdgePiece[] = [];
	const hidden: SectionEdgePiece[] = [];
	const tree = occluders.length === 0 ? null : new Bvh(occluders);
	const spans: Array<{ start: number; end: number }> = [];
	const stack: number[] = [];

	const addSpan = (start: number, end: number): void => {
		let at = 0;
		while (at < spans.length && spans[at]!.start < start) at += 1;
		spans.splice(at, 0, { start, end });
		if (at > 0) {
			const before = spans[at - 1]!;
			const current = spans[at]!;
			if (current.start <= before.end + EPS) {
				if (current.end > before.end) before.end = current.end;
				spans.splice(at, 1);
				at -= 1;
			}
		}
		while (at + 1 < spans.length) {
			const current = spans[at]!;
			const after = spans[at + 1]!;
			if (after.start > current.end + EPS) break;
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
		let aborted = false;

		if (tree !== null) {
			stack.length = 0;
			stack.push(0);
			while (stack.length > 0 && !aborted) {
				const node = stack.pop()!;
				if (tree.nodeW[node]! >= wMax - 1e-6 + 1e-12) continue;
				if (
					tree.nodeBoxU1[node]! < minU ||
					tree.nodeBoxU0[node]! > maxU ||
					tree.nodeBoxV1[node]! < minV ||
					tree.nodeBoxV0[node]! > maxV
				)
					continue;
				const leafStart = tree.start[node]!;
				const leafCount = tree.count[node]!;
				if (tree.left[node]! < 0) {
					for (let at = leafStart; at < leafStart + leafCount; at += 1) {
						const occluder = tree.occluders[tree.order[at]!]!;
						stats.visits += 1;
						if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
						if (
							occluder.box.maxU < minU ||
							occluder.box.minU > maxU ||
							occluder.box.maxV < minV ||
							occluder.box.minV > maxV
						)
							continue;
						observerReport?.('section:occlusion-pair');
						if (
							((occluder.openSides & 1) !== 0 && maxU <= occluder.box.minU + 0.5e-9) ||
							((occluder.openSides & 2) !== 0 && minU >= occluder.box.maxU - 0.5e-9) ||
							((occluder.openSides & 4) !== 0 && maxV <= occluder.box.minV + 0.5e-9) ||
							((occluder.openSides & 8) !== 0 && minV >= occluder.box.maxV - 0.5e-9)
						)
							continue;
						const depth = occluder.depth;
						const gapStart = wStart - (depth.du * start[0] + depth.dv * start[1] + depth.c);
						const gapEnd = wEnd - (depth.du * end[0] + depth.dv * end[1] + depth.c);
						if (gapStart <= 1e-6 - 1e-12 && gapEnd <= 1e-6 - 1e-12) continue;
						observerReport?.('section:occlusion-test');
						const rect = tree.rects[tree.order[at]!] ?? null;
						let intervals: Array<{ start: number; end: number }> | null = null;
						if (rect !== null) {
							intervals = rectIntervals(start, end, rect);
							if (intervals === null) stats.polygonTests += 1;
							else stats.rectTests += 1;
						} else stats.polygonTests += 1;
						if (intervals === null)
							intervals = insideIntervals(start, end, occluder.polygon, occluder.interior);
						for (const interval of intervals) {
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
							if (a < 0 && b < 0) addSpan(interval.start, interval.end);
							else if (a < 0 || b < 0) {
								const root = interval.start + ((interval.end - interval.start) * a) / (a - b);
								addSpan(a < 0 ? interval.start : root, a < 0 ? root : interval.end);
							}
						}
						if (spans.length === 1 && spans[0]!.start <= 0 && spans[0]!.end >= 1) {
							aborted = true;
							stats.aborts += 1;
							break;
						}
					}
					continue;
				}
				const leftChild = tree.left[node]!;
				const rightChild = tree.right[node]!;
				// Push the farther subtree first so the nearer one is popped first.
				if (tree.nodeW[leftChild]! <= tree.nodeW[rightChild]!) {
					stack.push(rightChild, leftChild);
				} else {
					stack.push(leftChild, rightChild);
				}
			}
		}

		const at = (amount: number): readonly [number, number] => [
			start[0] + (end[0] - start[0]) * amount,
			start[1] + (end[1] - start[1]) * amount,
		];
		let cursor = 0;
		for (const span of spans) {
			if (span.start - cursor > EPS) {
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
		if (1 - cursor > EPS) {
			projected.push(pieceOf(edge, at(cursor), at(1), wStart + (wEnd - wStart) * cursor, wEnd));
		}
	}

	const subtractBegin = performance.now();
	const projectedUnique = subtractOverlaps(projected, [], observerReport);
	const hiddenUnique = subtractOverlaps(hidden, projectedUnique, observerReport);
	stats.subtractMs = performance.now() - subtractBegin;
	return { projected: projectedUnique, hidden: hiddenUnique };
}
