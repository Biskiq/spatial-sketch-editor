/**
 * A flat 2.5D BVH over the visibility pass's occluders.
 *
 * The visibility pass asks, for one projected feature edge, which occluders can
 * hide part of it. Scanning the occluder list is quadratic on a deep slab: the
 * nearest-depth sort and its early break only help while the slab is shallow,
 * so a 4 m cut scans every occluder for every edge, even though almost none of
 * them overlap.
 *
 * This index keeps the exact per-pair test and answers the same question with a
 * broad phase:
 *
 * - nodes store a tight `(u, v)` box and `wMin`, the smallest depth anywhere in
 *   the subtree, so one float compare rejects a whole subtree that is behind
 *   the edge;
 * - the tree is built top-down with an 8-bin surface-area heuristic over
 *   `(u, v, wMin)`, and leaves hold a handful of occluders sorted by depth;
 * - traversal visits the nearer child first and stops when the caller says the
 *   edge is fully covered.
 *
 * The traversal order never changes the answer: interval union is commutative,
 * the node tests are conservative, and a stopped traversal only happens once
 * every parameter of the edge is covered. It does change `occlusion-pair` /
 * `occlusion-test` counts, which are work measurements rather than output.
 *
 * Everything lives in typed arrays: no per-query allocation, no heap objects,
 * and a tree small enough to stay in cache.
 */
import type { SectionOccluder } from './types';

const LEAF_SIZE = 6;
const BINS = 8;

/** Visit an occluder; return true to stop the whole traversal. */
export type OccluderVisitor = (occluder: SectionOccluder) => boolean;

export type OccluderIndex = {
	readonly nodes: number;
	query(
		box: { minU: number; maxU: number; minV: number; maxV: number },
		wMax: number,
		visit: OccluderVisitor,
	): void;
};

export function buildOccluderIndex(occluders: readonly SectionOccluder[]): OccluderIndex | null {
	// Below this the build costs more than the scan it replaces.
	if (occluders.length < 24) return null;
	const tree = new Tree(occluders);
	return tree;
}

class Tree implements OccluderIndex {
	private readonly occluders: readonly SectionOccluder[];
	private readonly order: Int32Array;
	private readonly u0: Float64Array;
	private readonly u1: Float64Array;
	private readonly v0: Float64Array;
	private readonly v1: Float64Array;
	private readonly depthMin: Float64Array;
	private readonly centroidU: Float64Array;
	private readonly centroidV: Float64Array;
	private readonly centroidW: Float64Array;
	private readonly nodeU0: Float64Array;
	private readonly nodeU1: Float64Array;
	private readonly nodeV0: Float64Array;
	private readonly nodeV1: Float64Array;
	private readonly nodeW: Float64Array;
	private readonly nodeLeft: Int32Array;
	private readonly nodeRight: Int32Array;
	private readonly nodeStart: Int32Array;
	private readonly nodeCount: Int32Array;
	private readonly stack: Int32Array;
	private used = 0;

	nodes = 0;

	constructor(occluders: readonly SectionOccluder[]) {
		const count = occluders.length;
		this.occluders = occluders;
		this.order = new Int32Array(count);
		this.u0 = new Float64Array(count);
		this.u1 = new Float64Array(count);
		this.v0 = new Float64Array(count);
		this.v1 = new Float64Array(count);
		this.depthMin = new Float64Array(count);
		this.centroidU = new Float64Array(count);
		this.centroidV = new Float64Array(count);
		this.centroidW = new Float64Array(count);
		for (let index = 0; index < count; index += 1) {
			const occluder = occluders[index]!;
			const box = occluder.box;
			this.order[index] = index;
			this.u0[index] = box.minU;
			this.u1[index] = box.maxU;
			this.v0[index] = box.minV;
			this.v1[index] = box.maxV;
			this.depthMin[index] = occluder.wMin;
			this.centroidU[index] = (box.minU + box.maxU) / 2;
			this.centroidV[index] = (box.minV + box.maxV) / 2;
			this.centroidW[index] = occluder.wMin;
		}
		// A top-down split can be as lopsided as one item against the rest, so
		// reserve the full binary-tree bound rather than the balanced estimate.
		const capacity = 2 * count + 1;
		this.nodeU0 = new Float64Array(capacity);
		this.nodeU1 = new Float64Array(capacity);
		this.nodeV0 = new Float64Array(capacity);
		this.nodeV1 = new Float64Array(capacity);
		this.nodeW = new Float64Array(capacity);
		this.nodeLeft = new Int32Array(capacity).fill(-1);
		this.nodeRight = new Int32Array(capacity).fill(-1);
		this.nodeStart = new Int32Array(capacity);
		this.nodeCount = new Int32Array(capacity);
		this.stack = new Int32Array(capacity);
		this.build(0, count);
		this.nodes = this.used;
	}

	private build(from: number, to: number): number {
		const node = this.used;
		this.used += 1;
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
			if (this.depthMin[index]! < minW) minW = this.depthMin[index]!;
		}
		this.nodeU0[node] = minU;
		this.nodeU1[node] = maxU;
		this.nodeV0[node] = minV;
		this.nodeV1[node] = maxV;
		this.nodeW[node] = minW;
		const count = to - from;
		if (count <= LEAF_SIZE) {
			this.nodeStart[node] = from;
			this.nodeCount[node] = count;
			this.sortLeaf(from, to);
			return node;
		}

		const parentArea = Math.max(1e-9, (maxU - minU) * (maxV - minV));
		let bestCost = count * parentArea;
		let bestAxis = -1;
		let bestBin = -1;
		for (let axis = 0; axis < 3; axis += 1) {
			const values = axis === 0 ? this.centroidU : axis === 1 ? this.centroidV : this.centroidW;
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
			const binU0 = new Float64Array(BINS).fill(Infinity);
			const binU1 = new Float64Array(BINS).fill(-Infinity);
			const binV0 = new Float64Array(BINS).fill(Infinity);
			const binV1 = new Float64Array(BINS).fill(-Infinity);
			const scale = BINS / extent;
			for (let at = from; at < to; at += 1) {
				const index = this.order[at]!;
				let bin = Math.floor((values[index]! - axisMin) * scale);
				if (bin < 0) bin = 0;
				if (bin >= BINS) bin = BINS - 1;
				binCount[bin]! += 1;
				if (this.u0[index]! < binU0[bin]!) binU0[bin] = this.u0[index]!;
				if (this.u1[index]! > binU1[bin]!) binU1[bin] = this.u1[index]!;
				if (this.v0[index]! < binV0[bin]!) binV0[bin] = this.v0[index]!;
				if (this.v1[index]! > binV1[bin]!) binV1[bin] = this.v1[index]!;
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
				if (binU0[bin]! < runU0) runU0 = binU0[bin]!;
				if (binU1[bin]! > runU1) runU1 = binU1[bin]!;
				if (binV0[bin]! < runV0) runV0 = binV0[bin]!;
				if (binV1[bin]! > runV1) runV1 = binV1[bin]!;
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
				if (binU0[bin]! < rightU0) rightU0 = binU0[bin]!;
				if (binU1[bin]! > rightU1) rightU1 = binU1[bin]!;
				if (binV0[bin]! < rightV0) rightV0 = binV0[bin]!;
				if (binV1[bin]! > rightV1) rightV1 = binV1[bin]!;
				const left = leftCount[bin - 1]!;
				if (left === 0 || rightRunning === 0) continue;
				const leftArea =
					(leftU1[bin - 1]! - leftU0[bin - 1]!) * (leftV1[bin - 1]! - leftV0[bin - 1]!);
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
			this.nodeStart[node] = from;
			this.nodeCount[node] = count;
			this.sortLeaf(from, to);
			return node;
		}

		const values =
			bestAxis === 0 ? this.centroidU : bestAxis === 1 ? this.centroidV : this.centroidW;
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
			this.nodeStart[node] = from;
			this.nodeCount[node] = count;
			this.sortLeaf(from, to);
			return node;
		}
		const leftChild = this.build(from, low);
		const rightChild = this.build(low, to);
		this.nodeLeft[node] = leftChild;
		this.nodeRight[node] = rightChild;
		return node;
	}

	/** Leaves are scanned front to back, so a behind occluder ends the scan. */
	private sortLeaf(from: number, to: number): void {
		for (let at = from + 1; at < to; at += 1) {
			const index = this.order[at]!;
			const depth = this.depthMin[index]!;
			let scan = at - 1;
			while (scan >= from && this.depthMin[this.order[scan]!]! > depth) {
				this.order[scan + 1] = this.order[scan]!;
				scan -= 1;
			}
			this.order[scan + 1] = index;
		}
	}

	query(
		box: { minU: number; maxU: number; minV: number; maxV: number },
		wMax: number,
		visit: OccluderVisitor,
	): void {
		const { minU, maxU, minV, maxV } = box;
		let top = 0;
		this.stack[top] = 0;
		top += 1;
		while (top > 0) {
			top -= 1;
			const node = this.stack[top]!;
			if (this.nodeW[node]! >= wMax - 1e-6 + 1e-12) continue;
			if (
				this.nodeU1[node]! < minU ||
				this.nodeU0[node]! > maxU ||
				this.nodeV1[node]! < minV ||
				this.nodeV0[node]! > maxV
			)
				continue;
			const left = this.nodeLeft[node]!;
			if (left < 0) {
				const from = this.nodeStart[node]!;
				const to = from + this.nodeCount[node]!;
				for (let at = from; at < to; at += 1) {
					const occluder = this.occluders[this.order[at]!]!;
					// Sorted by depth inside the leaf: once one is behind the
					// deepest point of the edge, the rest of the leaf is too.
					if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
					if (visit(occluder)) return;
				}
				continue;
			}
			const right = this.nodeRight[node]!;
			// Push the farther subtree first so the nearer one is popped first.
			if (this.nodeW[left]! <= this.nodeW[right]!) {
				this.stack[top] = right;
				top += 1;
				this.stack[top] = left;
				top += 1;
			} else {
				this.stack[top] = left;
				top += 1;
				this.stack[top] = right;
				top += 1;
			}
		}
	}
}
