/**
 * D2 · bounded transfer-row compression.
 *
 * A binary tree over connected fine patches holds area-weighted child means. For a
 * receiver row and a node, W is the fine row mass inside the node, p its conditional
 * hit distribution and a its normalized patch areas (including zero-hit leaves).
 * Replacing that subrow by W times the area mean incurs at most
 * `W · TV(p, a) · (max B − min B)` per channel on the node. A row budget splits the
 * largest weighted discrepancy until it fits and keeps exact leaves for short rows.
 * The cut bound sums the node bounds and adds the weight quantization error
 * `Σ|ΔW| · max|B|`.
 *
 * A cut is a diagnostic only. It can introduce exchange where a fine edge was zero
 * and break area reciprocity even with exact weights, so the cycle never applies
 * it: it estimates α for comparison, and every accepted step and every settlement
 * is evaluated against the original reciprocal fine operator. Bytes of that fine
 * operator stay in the comparison.
 */
import type { FineGraph } from './hierarchy';
import type { Operator } from './operator';

export type PatchTree = {
	leaves: number;
	nodeCount: number;
	left: Int32Array;
	right: Int32Array;
	parent: Int32Array;
	/** Subtree area, m². */
	area: Float64Array;
	/** Leaf patch index, or −1 for an interior node. */
	patch: Int32Array;
	/** Patch → its leaf node. */
	leafOf: Int32Array;
};

/**
 * Agglomerative binary tree: merge the pair with the largest exchange per area,
 * deterministically by patch ID. Disconnected components join at a synthetic root so
 * every patch is representable in one cut.
 */
export function buildPatchTree(graph: FineGraph): PatchTree {
	const n = graph.n;
	const nodeCount = Math.max(1, 2 * n - 1);
	const left = new Int32Array(nodeCount).fill(-1);
	const right = new Int32Array(nodeCount).fill(-1);
	const parent = new Int32Array(nodeCount).fill(-1);
	const area = new Float64Array(nodeCount);
	const patch = new Int32Array(nodeCount).fill(-1);
	const leafOf = new Int32Array(n);
	for (let i = 0; i < n; i++) {
		area[i] = graph.area[i]!;
		patch[i] = i;
		leafOf[i] = i;
	}
	const find = (u: Int32Array, i: number) => {
		while (u[i] !== i) {
			u[i] = u[i]!;
			i = u[i]!;
		}
		return i;
	};
	const root = Int32Array.from({ length: n }, (_, i) => i);
	const node = Int32Array.from({ length: n }, (_, i) => i);
	const links: { i: number; j: number; w: number }[] = [];
	for (let i = 0; i < n; i++)
		for (let e = graph.ptr[i]!; e < graph.ptr[i + 1]!; e++) {
			const j = graph.col[e]!;
			if (j <= i) continue;
			const w =
				(graph.exchange[e]! +
					(graph.contiguous[e] ? 1e-6 * Math.min(graph.area[i]!, graph.area[j]!) : 0)) /
				Math.max(1e-30, graph.area[i]! + graph.area[j]!);
			if (!(w > 0)) continue;
			links.push({ i, j, w });
		}
	links.sort((a, b) => b.w - a.w || a.i - b.i || a.j - b.j);
	let next = n;
	for (const link of links) {
		if (next >= nodeCount) break;
		const a = find(root, link.i);
		const b = find(root, link.j);
		if (a === b) continue;
		const keep = Math.min(node[a]!, node[b]!);
		const drop = Math.max(node[a]!, node[b]!);
		left[next] = keep;
		right[next] = drop;
		parent[keep] = next;
		parent[drop] = next;
		area[next] = area[keep]! + area[drop]!;
		root[b] = a;
		node[a] = next;
		next++;
	}
	// Join whatever components remain, in patch order, so a cut always has one root.
	let top = -1;
	for (let i = 0; i < n; i++) {
		if (find(root, i) !== i) continue;
		const nodeId = node[i]!;
		if (top < 0) top = nodeId;
		else if (next < nodeCount) {
			left[next] = top;
			right[next] = nodeId;
			parent[top] = next;
			parent[nodeId] = next;
			area[next] = area[top]! + area[nodeId]!;
			top = next;
			next++;
		}
	}
	return { leaves: n, nodeCount: next, left, right, parent, area, patch, leafOf };
}

export type RowCut = {
	/** Cut nodes, best first. */
	nodes: Int32Array;
	/** Fine row mass W per node. */
	mass: Float64Array;
	/** W·TV(p,a) per node: fixed by the fine row and the areas, not by the radiance. */
	weight: Float64Array;
	/** Leaf visits spent choosing the cut. */
	visits: number;
	exact: boolean;
};

const subLeaves = (tree: PatchTree, node: number, out: number[]) => {
	if (tree.left[node]! < 0) {
		out.push(node);
		return;
	}
	subLeaves(tree, tree.left[node]!, out);
	subLeaves(tree, tree.right[node]!, out);
};

/** Total variation between the conditional hit distribution and the area measure. */
function tv(
	tree: PatchTree,
	node: number,
	weights: Float64Array,
	mass: number,
	visits: { n: number },
) {
	const leaves: number[] = [];
	subLeaves(tree, node, leaves);
	visits.n += leaves.length;
	const totalArea = tree.area[node]!;
	if (!(mass > 0) || !(totalArea > 0)) return 0.5;
	let sum = 0;
	for (const leaf of leaves) {
		const p = weights[tree.patch[leaf]!]! / mass;
		const a = tree.area[leaf]! / totalArea;
		sum += Math.abs(p - a);
	}
	return 0.5 * sum;
}

/**
 * Choose a cut for one row within `budget` packed entries. A row with at most
 * `budget` nonzero targets keeps exact leaves; every other row starts from its root
 * and splits the node with the largest `W · TV(p,a)` bound.
 */
export function cutRow(tree: PatchTree, row: ReadonlyMap<number, number>, budget: number): RowCut {
	const visits = { n: 0 };
	const weights = new Float64Array(tree.leaves);
	for (const [patch, w] of row) if (patch >= 0 && patch < tree.leaves) weights[patch] = w;
	const nonzero = [...row.values()].filter((w) => w > 0).length;
	if (nonzero <= Math.max(1, budget)) {
		const nodes: number[] = [];
		const mass: number[] = [];
		for (const [patch, w] of row) {
			if (!(w > 0)) continue;
			nodes.push(tree.leafOf[patch]!);
			mass.push(w);
		}
		const order = nodes.map((_, i) => i).sort((a, b) => nodes[a]! - nodes[b]!);
		return {
			nodes: Int32Array.from(order.map((i) => nodes[i]!)),
			mass: Float64Array.from(order.map((i) => mass[i]!)),
			weight: new Float64Array(order.length),
			visits: 0,
			exact: true,
		};
	}
	const treeMass = new Float64Array(tree.nodeCount);
	for (const [patch, w] of row)
		for (let node = tree.leafOf[patch]!; node >= 0; node = tree.parent[node]!) treeMass[node]! += w;
	const top = tree.nodeCount - 1;
	// A sibling with no row mass contributes nothing, so descend through it for free.
	const prune = (node: number): number => {
		let current = node;
		for (;;) {
			const l = tree.left[current]!;
			const r = tree.right[current]!;
			if (l < 0) return current;
			const leftMass = treeMass[l]! > 0;
			const rightMass = treeMass[r]! > 0;
			if (!leftMass && rightMass) {
				current = r;
				continue;
			}
			if (!rightMass && leftMass) {
				current = l;
				continue;
			}
			return current;
		}
	};
	const start = prune(top);
	let cut = [start];
	const priorities = new Map<number, number>();
	const bound = (node: number) => {
		const mass = treeMass[node]!;
		return mass * tv(tree, node, weights, mass, visits);
	};
	priorities.set(start, bound(start));
	while (cut.length < budget) {
		let best = -1;
		let bestPriority = 0;
		for (const node of cut) {
			if (tree.left[node]! < 0) continue;
			const priority = priorities.get(node) ?? bound(node);
			priorities.set(node, priority);
			if (priority > bestPriority) {
				bestPriority = priority;
				best = node;
			}
		}
		if (best < 0 || !(bestPriority > 0)) break;
		cut = cut.filter((node) => node !== best);
		cut.push(tree.left[best]!, tree.right[best]!);
		priorities.delete(best);
	}
	cut.sort((a, b) => a - b);
	return {
		nodes: Int32Array.from(cut),
		mass: Float64Array.from(cut, (node) => treeMass[node]!),
		// The chosen nodes' W·TV is recomputed once at the cut, then reused on relight.
		weight: Float64Array.from(cut, (node) => bound(node)),
		visits: visits.n,
		exact: false,
	};
}

export type CompressionPlan = {
	budget: number;
	cuts: RowCut[];
	entries: number;
	exactRows: number;
	leafVisits: number;
	constructionMs: number;
	bytes: number;
	/** Bounds at the last evaluated radiance, per channel. */
	bound: Float64Array;
	/** Fine operator bytes kept in the comparison. */
	fineBytes: number;
};

/** One bounded cut per receiver row of the frozen fine operator. */
export function buildPlan(
	tree: PatchTree,
	op: Operator,
	budget: number,
	fineBytes = 0,
): CompressionPlan {
	const start = performance.now();
	const cuts: RowCut[] = [];
	let entries = 0;
	let exactRows = 0;
	let leafVisits = 0;
	for (let i = 0; i < op.n; i++) {
		const row = new Map<number, number>();
		for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
			const f = op.value[e]!;
			if (f > 0) row.set(op.col[e]!, f);
		}
		const cut = cutRow(tree, row, budget);
		if (cut.exact) exactRows++;
		entries += cut.nodes.length;
		leafVisits += cut.visits;
		cuts.push(cut);
	}
	const bytes = cuts.reduce(
		(sum, cut) => sum + cut.nodes.byteLength + cut.mass.byteLength + cut.weight.byteLength,
		0,
	);
	return {
		budget,
		cuts,
		entries,
		exactRows,
		leafVisits,
		constructionMs: performance.now() - start,
		bytes,
		bound: new Float64Array(3),
		fineBytes,
	};
}

/** Subtree sums of a per-patch vector, one O(nodes) pass. */
export function subtreeSums(tree: PatchTree, values: Float64Array): Float64Array {
	const sums = new Float64Array(tree.nodeCount);
	for (let i = 0; i < tree.leaves; i++) sums[i] = values[i]!;
	for (let node = tree.leaves; node < tree.nodeCount; node++)
		sums[node] = sums[tree.left[node]!]! + sums[tree.right[node]!]!;
	return sums;
}

/**
 * Approximate `(A d)_i` for every row from a cut: one tree mean plus a gather costs
 * O(P + K), versus O(P + E) for a fine sweep.
 */
export function approximateMatvec(
	tree: PatchTree,
	plan: CompressionPlan,
	d: Float64Array,
	out: Float64Array,
) {
	const sums = [0, 1, 2].map((c) => {
		const values = new Float64Array(tree.leaves);
		for (let i = 0; i < tree.leaves; i++) values[i] = d[i * 3 + c]!;
		return subtreeSums(tree, values);
	});
	for (let i = 0; i < plan.cuts.length; i++) {
		const cut = plan.cuts[i]!;
		let s0 = 0;
		let s1 = 0;
		let s2 = 0;
		for (let k = 0; k < cut.nodes.length; k++) {
			const node = cut.nodes[k]!;
			const w = cut.mass[k]! / tree.area[node]!;
			s0 += w * sums[0]![node]!;
			s1 += w * sums[1]![node]!;
			s2 += w * sums[2]![node]!;
		}
		out[i * 3] = s0;
		out[i * 3 + 1] = s1;
		out[i * 3 + 2] = s2;
	}
}

/**
 * Per-channel a-posteriori bound of an accepted cut gather:
 * Σ_nodes W·TV·(max B − min B) + Σ|ΔW|·max|B|.
 * `quantize` models a packed weight (FP16 by default in the donor; FP32 here).
 */
export function cutBound(
	tree: PatchTree,
	plan: CompressionPlan,
	b: Float64Array,
	quantize: (w: number) => number = Math.fround,
): Float64Array {
	const bound = new Float64Array(3);
	for (let i = 0; i < plan.cuts.length; i++) {
		const cut = plan.cuts[i]!;
		for (let k = 0; k < cut.nodes.length; k++) {
			const node = cut.nodes[k]!;
			const mass = cut.mass[k]!;
			const delta = Math.abs(mass - quantize(mass));
			const leaves: number[] = [];
			subLeaves(tree, node, leaves);
			let min0 = Infinity;
			let min1 = Infinity;
			let min2 = Infinity;
			let max0 = -Infinity;
			let max1 = -Infinity;
			let max2 = -Infinity;
			for (const leaf of leaves) {
				const p = tree.patch[leaf]!;
				const v0 = b[p * 3]!;
				const v1 = b[p * 3 + 1]!;
				const v2 = b[p * 3 + 2]!;
				if (v0 < min0) min0 = v0;
				if (v1 < min1) min1 = v1;
				if (v2 < min2) min2 = v2;
				if (v0 > max0) max0 = v0;
				if (v1 > max1) max1 = v1;
				if (v2 > max2) max2 = v2;
			}
			boundary: for (let c = 0; c < 3; c++) {
				const range = c === 0 ? max0 - min0 : c === 1 ? max1 - min1 : max2 - min2;
				const peak =
					c === 0
						? Math.max(Math.abs(min0), Math.abs(max0))
						: c === 1
							? Math.max(Math.abs(min1), Math.abs(max1))
							: Math.max(Math.abs(min2), Math.abs(max2));
				if (!(range >= 0) || !Number.isFinite(range)) continue boundary;
				bound[c]! += cut.weight[k]! * range + delta * peak;
			}
		}
	}
	plan.bound = bound;
	return bound;
}

/** Exact fine matvec `(A d)_i = d_i − ρ_i Σ_j F_ij d_j`, the settlement comparator. */
export function applyFine(op: Operator, rho: Float64Array, d: Float64Array, out: Float64Array) {
	out.fill(0);
	for (let i = 0; i < op.n; i++) {
		let s0 = 0;
		let s1 = 0;
		let s2 = 0;
		for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
			const j = op.col[e]!;
			const f = op.value[e]!;
			s0 += f * d[j * 3]!;
			s1 += f * d[j * 3 + 1]!;
			s2 += f * d[j * 3 + 2]!;
		}
		out[i * 3] = d[i * 3]! - rho[i * 3]! * s0;
		out[i * 3 + 1] = d[i * 3 + 1]! - rho[i * 3 + 1]! * s1;
		out[i * 3 + 2] = d[i * 3 + 2]! - rho[i * 3 + 2]! * s2;
	}
}
