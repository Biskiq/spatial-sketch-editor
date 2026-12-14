/**
 * D2 · the bounded aggregation hierarchy over the verified fine graph.
 *
 * A level is a partition of the fine patches (or of the previous level's aggregates)
 * into connected aggregates. Every union is verified by reciprocal exchange or by
 * contiguous geometry: a semantic label alone never joins two groups, and no union
 * may average two opposite sides of a surface. Four arms differ only in the order in
 * which verified unions are taken:
 *
 * - `geometric`: normal agreement, contiguous geometry and strong edges of S;
 * - `graph`: greedy highest exchange normalized by area, connected growth, ID ties;
 * - `room`: coarse Room/alcove container seeds, strong exchange across containers;
 * - `constructive`: surface-role and Room/alcove seeds, split at weak measured
 *   exchange and, given the residual, at a resolvable signed dipole.
 *
 * The coarse solve lives in `coarse.ts`; residual dipole refinement lives in
 * `dipole.ts`.
 */
import { dotNormal, OPPOSITE_COS, seedOf, strength, type FineGraph } from './graph';

export type Arm = 'geometric' | 'graph' | 'room' | 'constructive';

export const ARMS: readonly Arm[] = ['geometric', 'graph', 'room', 'constructive'];

/** Stop merging when the coarse dimension reaches this bound. */
export const DEFAULT_TARGET = 64;
/** Largest dense bottom the pivoted LU may hold (3 × 128² Float64 = 384 KiB). */
export const MAX_COARSE = 128;
/** Beyond this the dense bottom is refused, not allocated. */
export const COARSE_REFUSED = 'coarse-dimension';
/** A pair is a strong edge when it sees at least this share of a hemisphere. */
export const STRONG = 0.01;

/* ---------------------------------------------------------------- aggregation */

type Input = {
	n: number;
	area: Float64Array;
	centroid: Float64Array;
	normal: Float64Array;
	ptr: Int32Array;
	col: Int32Array;
	exchange: Float64Array;
	contiguous: Uint8Array;
	seed: readonly string[];
};

type Partition = { of: Int32Array; count: number; seed: string[] };

/** Each patch is its own group, or each seed is resolved into verified components. */
function initialPartition(input: Input, arm: Arm): Partition {
	const of = new Int32Array(input.n).fill(-1);
	if (arm === 'geometric' || arm === 'graph') {
		for (let i = 0; i < input.n; i++) of[i] = i;
		return { of, count: input.n, seed: Array.from({ length: input.n }, (_, i) => input.seed[i]!) };
	}
	const bySeed = new Map<string, number[]>();
	for (let i = 0; i < input.n; i++) {
		const list = bySeed.get(input.seed[i]!);
		if (list) list.push(i);
		else bySeed.set(input.seed[i]!, [i]);
	}
	let count = 0;
	for (const [key, patches] of [...bySeed.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
		const members = new Set(patches);
		for (const start of patches) {
			if (of[start]! >= 0) continue;
			const id = count++;
			const stack = [start];
			of[start] = id;
			while (stack.length) {
				const i = stack.pop()!;
				for (let e = input.ptr[i]!; e < input.ptr[i + 1]!; e++) {
					const j = input.col[e]!;
					if (of[j]! >= 0 || !members.has(j)) continue;
					if (dotNormal(input, i, j) < OPPOSITE_COS) continue;
					// The constructive arm splits at weak measured exchange: a weak or
					// zero edge never joins two pieces, even under one label. The room arm
					// keeps a container whole and separates only opposite sides.
					if (arm === 'constructive' && !input.contiguous[e]) {
						if (strength(input, i, j, input.exchange[e]!) < STRONG) continue;
					}
					of[j] = id;
					stack.push(j);
				}
			}
		}
		void key;
	}
	const seed: string[] = Array.from({ length: count }, () => '');
	for (let i = 0; i < input.n; i++) seed[of[i]!] = input.seed[i]!;
	return { of, count, seed };
}

type Union = {
	/** Group id → root group id. */
	parent: number[];
	/** Patch (or input aggregate) → its original group id; never rewritten. */
	patchOf: Int32Array;
	size: number[];
	members: number[][];
	area: number[];
	seed: string[];
	alive: boolean[];
	count: number;
};

const find = (union: Union, i: number): number => {
	let root = i;
	while (union.parent[root] !== root) root = union.parent[root]!;
	while (union.parent[i] !== i) {
		const next = union.parent[i]!;
		union.parent[i] = root;
		i = next;
	}
	return root;
};

function makeUnion(input: Input, partition: Partition): Union {
	const parent = Array.from({ length: partition.count }, (_, i) => i);
	const members: number[][] = Array.from({ length: partition.count }, () => []);
	const size = new Array<number>(partition.count).fill(0);
	const area = new Array<number>(partition.count).fill(0);
	for (let i = 0; i < input.n; i++) {
		const g = partition.of[i]!;
		members[g]!.push(i);
		size[g] = size[g]! + 1;
		area[g] = area[g]! + input.area[i]!;
	}
	return {
		parent,
		patchOf: partition.of,
		size,
		members,
		area,
		seed: [...partition.seed],
		alive: new Array<boolean>(partition.count).fill(true),
		count: partition.count,
	};
}

type Link = { i: number; j: number; s: number; c: boolean; priority: number };

/** Every admissible pair, best first; one ordered pass is heavy-edge matching. */
function linksOf(input: Input, union: Union, arm: Arm): Link[] {
	const links: Link[] = [];
	for (let i = 0; i < input.n; i++)
		for (let e = input.ptr[i]!; e < input.ptr[i + 1]!; e++) {
			const j = input.col[e]!;
			if (j <= i) continue;
			if (!input.contiguous[e] && input.exchange[e]! === 0) continue;
			// A measured exchange may join a crease; it may never join opposite sides.
			if (dotNormal(input, i, j) < OPPOSITE_COS) continue;
			const a = find(union, union.patchOf[i]!);
			const b = find(union, union.patchOf[j]!);
			if (a === b) continue;
			const same = union.seed[a] === union.seed[b];
			const measured = strength(input, i, j, input.exchange[e]!) >= STRONG;
			// Cross-seed unions need a measured strong exchange, never a label or an edge.
			if ((arm === 'constructive' || arm === 'room') && !same && !measured) continue;
			let priority: number;
			if (arm === 'graph')
				priority = input.exchange[e]! / Math.max(1e-30, input.area[i]! + input.area[j]!);
			else if (arm === 'geometric')
				priority =
					(input.contiguous[e] ? 1 : 0) +
					(0.5 + 0.5 * dotNormal(input, i, j)) +
					2 * strength(input, i, j, input.exchange[e]!);
			else priority = (same ? 2 : 0) + strength(input, i, j, input.exchange[e]!);
			links.push({ i, j, s: input.exchange[e]!, c: input.contiguous[e]! > 0, priority });
		}
	links.sort((a, b) => b.priority - a.priority || a.i - b.i || a.j - b.j);
	return links;
}

function mergeTo(input: Input, union: Union, arm: Arm, target: number) {
	if (union.count <= target) return;
	const links = linksOf(input, union, arm);
	// A matched cap keeps aggregates comparable across arms at equal dimension and
	// is relaxed in powers of two until the target is reachable.
	for (let scale = 2; union.count > target && scale <= 128; scale *= 2) {
		const cap = Math.max(2, Math.ceil((scale * input.n) / target));
		for (const link of links) {
			if (union.count <= target) return;
			const a = find(union, union.patchOf[link.i]!);
			const b = find(union, union.patchOf[link.j]!);
			if (a === b) continue;
			if (union.size[a]! + union.size[b]! > cap) continue;
			const keep = Math.min(a, b);
			const drop = Math.max(a, b);
			union.parent[drop] = keep;
			union.size[keep]! += union.size[drop]!;
			union.area[keep]! += union.area[drop]!;
			union.members[keep]!.push(...union.members[drop]!);
			union.alive[drop] = false;
			union.count--;
		}
	}
}

/** Two-source BFS: both halves stay connected by construction. */
function bisect(input: Input, union: Union, group: number, nextId: number): boolean {
	const members = union.members[group]!;
	if (members.length < 2) return false;
	const inside = new Set(members);
	const neighbours = (i: number): number[] => {
		const out: number[] = [];
		for (let e = input.ptr[i]!; e < input.ptr[i + 1]!; e++) {
			const j = input.col[e]!;
			if (j !== i && inside.has(j)) out.push(j);
		}
		return out.sort((x, y) => x - y);
	};
	const centroid = [0, 0, 0];
	for (const i of members)
		for (let k = 0; k < 3; k++) centroid[k]! += input.centroid[i * 3 + k]! / members.length;
	const far = (i: number, from: ArrayLike<number>) => {
		const dx = input.centroid[i * 3]! - from[0]!;
		const dy = input.centroid[i * 3 + 1]! - from[1]!;
		const dz = input.centroid[i * 3 + 2]! - from[2]!;
		return dx * dx + dy * dy + dz * dz;
	};
	const a = members.reduce(
		(best, i) => (far(i, centroid) > far(best, centroid) ? i : best),
		members[0]!,
	);
	const at = input.centroid.subarray(a * 3, a * 3 + 3);
	const b = members.reduce((best, i) => (far(i, at) > far(best, at) ? i : best), a);
	if (a === b) return false;
	const label = new Int8Array(input.n);
	label[a] = 1;
	label[b] = 2;
	const queue = [a, b];
	for (let head = 0; head < queue.length; head++) {
		const i = queue[head]!;
		for (const j of neighbours(i)) {
			if (label[j]) continue;
			label[j] = label[i]!;
			queue.push(j);
		}
	}
	const first = members.filter((i) => label[i] === 1);
	const second = members.filter((i) => label[i] !== 1);
	if (!first.length || !second.length) return false;
	for (const i of first) union.patchOf[i] = group;
	for (const i of second) union.patchOf[i] = nextId;
	union.parent.push(nextId);
	union.size.push(second.length);
	union.size[group] = first.length;
	union.members[group] = first;
	union.members.push(second);
	union.area[group] = first.reduce((sum, i) => sum + input.area[i]!, 0);
	union.area.push(second.reduce((sum, i) => sum + input.area[i]!, 0));
	union.alive[group] = true;
	union.alive.push(true);
	union.seed[group] = input.seed[first[0]!]!;
	union.seed.push(input.seed[second[0]!]!);
	union.count++;
	return true;
}

function splitTo(input: Input, union: Union, target: number) {
	while (union.count < target) {
		let largest = -1;
		for (let g = 0; g < union.alive.length; g++) {
			if (!union.alive[g] || union.members[g]!.length < 2) continue;
			if (largest < 0 || union.size[g]! > union.size[largest]!) largest = g;
		}
		if (largest < 0) return;
		if (!bisect(input, union, largest, union.parent.length)) return;
	}
}

function compact(union: Union): Partition {
	const dense = new Int32Array(union.alive.length).fill(-1);
	const seed: string[] = [];
	let count = 0;
	for (let g = 0; g < union.alive.length; g++) {
		if (!union.alive[g]) continue;
		const root = find(union, g);
		if (root !== g) continue;
		dense[g] = count;
		seed.push(union.seed[g]!);
		count++;
	}
	const of = new Int32Array(union.patchOf.length);
	for (let i = 0; i < union.patchOf.length; i++) of[i] = dense[find(union, union.patchOf[i]!)]!;
	return { of, count, seed };
}

export type Level = {
	/** Fine patch → aggregate. */
	finePool: Int32Array;
	count: number;
	/** Aggregate mass Σ a_i (R weights). */
	area: Float64Array;
	centroid: Float64Array;
	normal: Float64Array;
	/** Semantic seed of the first member, for reporting only. */
	seed: string[];
	/** Input indices per aggregate (dipole splits and verification). */
	members: Int32Array[];
	/** Verified links between aggregates (S_IJ). */
	ptr: Int32Array;
	col: Int32Array;
	exchange: Float64Array;
};

export type Hierarchy = {
	arm: Arm;
	target: number;
	levels: Level[];
	/** The partition the correction solves on (the last, smallest level). */
	bottom: Level;
	counts: { fine: number; coarse: number; levels: number; links: number };
	ms: { total: number };
	bytes: number;
	/** Aggregates split at a measured signed residual dipole. */
	dipoles: number;
	/** False when the fine system is already at or below the target. */
	usable: boolean;
};

function levelOf(graph: FineGraph, partition: Partition, parent: Level | null): Level {
	const area = new Float64Array(partition.count);
	const centroid = new Float64Array(3 * partition.count);
	const normal = new Float64Array(3 * partition.count);
	const members: number[][] = Array.from({ length: partition.count }, () => []);
	const finePool = parent
		? Int32Array.from({ length: graph.n }, (_, i) => partition.of[parent.finePool[i]!]!)
		: partition.of;
	for (let i = 0; i < graph.n; i++) {
		const g = finePool[i]!;
		members[g]!.push(i);
		area[g]! += graph.area[i]!;
		for (let k = 0; k < 3; k++) {
			centroid[g * 3 + k]! += graph.centroid[i * 3 + k]! * graph.area[i]!;
			normal[g * 3 + k]! += graph.normal[i * 3 + k]! * graph.area[i]!;
		}
	}
	for (let g = 0; g < partition.count; g++) {
		if (area[g]! > 0) {
			for (let k = 0; k < 3; k++) centroid[g * 3 + k]! /= area[g]!;
			const length = Math.hypot(normal[g * 3]!, normal[g * 3 + 1]!, normal[g * 3 + 2]!);
			if (length > 0) for (let k = 0; k < 3; k++) normal[g * 3 + k]! /= length;
		}
	}
	const level: Level = {
		finePool,
		count: partition.count,
		area,
		centroid,
		normal,
		seed: partition.seed,
		members: members.map((list) => Int32Array.from(list)),
		ptr: new Int32Array(0),
		col: new Int32Array(0),
		exchange: new Float64Array(0),
	};
	const links = aggregateLinks(graph, level);
	level.ptr = links.ptr;
	level.col = links.col;
	level.exchange = links.exchange;
	return level;
}

export function aggregateLinks(graph: FineGraph, level: Level) {
	const links = new Map<number, number>();
	for (let i = 0; i < graph.n; i++)
		for (let e = graph.ptr[i]!; e < graph.ptr[i + 1]!; e++) {
			const j = graph.col[e]!;
			const a = level.finePool[i]!;
			const b = level.finePool[j]!;
			if (a === b) continue;
			if (dotNormal(graph, i, j) < OPPOSITE_COS) continue;
			const key = Math.min(a, b) * level.count + Math.max(a, b);
			links.set(key, (links.get(key) ?? 0) + graph.exchange[e]!);
		}
	const pairs = [...links.entries()].sort((a, b) => a[0] - b[0]);
	const ptr = new Int32Array(level.count + 1);
	const col = new Int32Array(pairs.length * 2);
	const exchange = new Float64Array(pairs.length * 2);
	let e = 0;
	for (const [key, s] of pairs) {
		const i = Math.floor(key / level.count);
		const j = key - i * level.count;
		col[e] = j;
		exchange[e] = s;
		ptr[i + 1]!++;
		col[e + 1] = i;
		exchange[e + 1] = s;
		ptr[j + 1]!++;
		e += 2;
	}
	for (let i = 0; i < level.count; i++) ptr[i + 1]! += ptr[i]!;
	return { ptr, col, exchange };
}

function aggregateInput(level: Level): Input {
	return {
		n: level.count,
		area: level.area,
		centroid: level.centroid,
		normal: level.normal,
		ptr: level.ptr,
		col: level.col,
		exchange: level.exchange,
		contiguous: new Uint8Array(level.col.length),
		seed: level.seed,
	};
}

function identityLevel(graph: FineGraph): Level {
	return levelOf(
		graph,
		{
			of: Int32Array.from({ length: graph.n }, (_, i) => i),
			count: graph.n,
			seed: Array.from({ length: graph.n }, (_, i) => graph.role[i] ?? graph.path[i] ?? ''),
		},
		null,
	);
}

/**
 * Build the hierarchy. Each level merges to at least a quarter of the previous
 * dimension, until the bottom reaches `target` or one useful level. The room and
 * constructive arms start from semantic seeds; both are split at weak measured
 * exchange before anything merges.
 */
export function buildHierarchy(graph: FineGraph, arm: Arm, target = DEFAULT_TARGET): Hierarchy {
	const start = performance.now();
	const request = Math.max(1, Math.min(MAX_COARSE, Math.round(target)));
	const levels: Level[] = [];
	let parent: Level | null = null;
	let current: Input = {
		n: graph.n,
		area: graph.area,
		centroid: graph.centroid,
		normal: graph.normal,
		ptr: graph.ptr,
		col: graph.col,
		exchange: graph.exchange,
		contiguous: graph.contiguous,
		seed: graph.n
			? Array.from({ length: graph.n }, (_, i) =>
					arm === 'room'
						? (graph.container[i] ?? `path:${graph.path[i] ?? ''}`)
						: arm === 'constructive'
							? seedOf(graph.role[i] ?? null, graph.path[i] ?? '')
							: 'all',
				)
			: [],
	};
	let dimension = graph.n;
	while (dimension > request && levels.length < 6) {
		const levelTarget = Math.max(request, Math.ceil(dimension / 4));
		const union = makeUnion(current, initialPartition(current, arm));
		splitTo(current, union, levelTarget);
		mergeTo(current, union, arm, levelTarget);
		const partition = compact(union);
		if (partition.count >= dimension) break;
		const level = levelOf(graph, partition, parent);
		levels.push(level);
		parent = level;
		dimension = level.count;
		// At the next level only strong measured coupling merges aggregates.
		current = aggregateInput(level);
	}
	const bottom = levels[levels.length - 1] ?? identityLevel(graph);
	const bytes =
		levels.reduce(
			(sum, level) =>
				sum +
				level.finePool.byteLength +
				level.area.byteLength +
				level.centroid.byteLength +
				level.normal.byteLength +
				level.ptr.byteLength +
				level.col.byteLength +
				level.exchange.byteLength,
			0,
		) + 1024;
	return {
		arm,
		target: request,
		levels,
		bottom,
		counts: {
			fine: graph.n,
			coarse: bottom.count,
			levels: levels.length,
			links: levels.reduce((sum, level) => sum + level.col.length / 2, 0),
		},
		ms: { total: performance.now() - start },
		bytes,
		dipoles: 0,
		usable: levels.length > 0 && bottom.count < graph.n && bottom.count <= MAX_COARSE,
	};
}
