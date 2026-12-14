/**
 * D2 · the bounded aggregation hierarchy over D1's frozen fine operator.
 *
 * A level is a partition of the fine patches (or of the previous level's aggregates)
 * into connected aggregates. Every union is verified by measured reciprocal exchange
 * or by contiguous geometry: a semantic label alone never joins two groups, and no
 * union may average two opposite sides of a surface. Four arms differ only in the
 * order in which verified unions are taken:
 *
 * - `geometric`: normal agreement, contiguous geometry and strong edges of S;
 * - `graph`: greedy highest exchange normalized by area, connected growth, ID ties;
 * - `room`: coarse Room/alcove container seeds, strong exchange across containers;
 * - `constructive`: surface-role and Room/alcove seeds, split at weak measured
 *   exchange and, given the residual, at a resolvable signed dipole.
 *
 * The coarse operator is the mass-normalized Galerkin product with piecewise
 * constants: P maps an aggregate to every member and R = Pᵀ diag(area) sums mass,
 * so `(R A P)_JK = δ_JK m_J − Σ_{i∈J,j∈K} a_i ρ_i F_ij` for `A = I − diag(ρ)F`.
 * The exchange stays directed: with unequal per-patch albedo `(J,K)` and `(K,J)`
 * are different blocks and are never merged. Coupling inside an aggregate is kept
 * and subtracted from that aggregate's diagonal, so the bottom system is
 * `(I − M) u = R r / m` with `M_JK = Σ_{i∈J,j∈K} a_i ρ_i F_ij / m_J`. The bottom is
 * solved by pivoted dense LU; a poor pivot or a non-finite entry skips the
 * correction. A factorization is cached only under the exact operator, the final
 * refined basis (including residual dipole splits) and the albedo.
 */
import type { OpticalScene } from '../optics/scene';
import type { PatchSet } from './exchange';
import type { Operator } from './operator';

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
/** Normals must agree to this cosine before a welded edge is verified contiguity. */
const NORMAL_COS = 0.5;
/** Opposite sides never share an aggregate, at any level. */
const OPPOSITE_COS = -0.5;
/** A patch's role that is revision-local cannot seed a stable group. */
const REVISION_LOCAL = 'revision-local:';

export type FineGraph = {
	n: number;
	/** The operator's covered area: the mass every restriction and norm uses. */
	area: Float64Array;
	centroid: Float64Array;
	normal: Float64Array;
	/** CSR of verified links (contiguity and/or measured exchange), symmetric. */
	ptr: Int32Array;
	col: Int32Array;
	/** Symmetric exchange area S_ij, m², for the pair. */
	exchange: Float64Array;
	/** 1 when the pair shares verified geometry. */
	contiguous: Uint8Array;
	/** Σ_j F_ij per patch. */
	rowSum: Float64Array;
	/** Evaluated surface role per patch (null when the mesh has no role table). */
	role: readonly (string | null)[];
	/** Coarse Room/alcove container per patch, derived from the role. */
	container: readonly string[];
	/** Occurrence path per patch (a stable fallback seed). */
	path: readonly string[];
	/** Wall time of contiguity welding and link assembly. */
	milliseconds: number;
};

/** `S_ij / min(a_i, a_j)`: the share of a hemisphere the pair exchanges. */
export function strength(graph: Pick<FineGraph, 'area'>, i: number, j: number, s: number) {
	const small = Math.min(graph.area[i]!, graph.area[j]!);
	return small > 0 ? s / small : 0;
}

function dotNormal(graph: Pick<FineGraph, 'normal'>, i: number, j: number) {
	return (
		graph.normal[i * 3]! * graph.normal[j * 3]! +
		graph.normal[i * 3 + 1]! * graph.normal[j * 3 + 1]! +
		graph.normal[i * 3 + 2]! * graph.normal[j * 3 + 2]!
	);
}

/** Coarse container of a role: a Room, an alcove region, a Wall, or the occurrence. */
export function containerOf(role: string | null, path: string): string {
	if (!role || role.startsWith(REVISION_LOCAL)) return `path:${path}`;
	if (role.startsWith('room-floor:') || role.startsWith('room-lid:'))
		return `room:${role.slice(role.indexOf(':') + 1)}`;
	if (role.startsWith('wall-side:')) return `wall:${role.split(':')[1] ?? role}`;
	if (role.startsWith('region-face:') || role.startsWith('region:'))
		return `region:${role.slice(role.indexOf(':') + 1)}`;
	if (role.startsWith('[')) {
		try {
			const parsed = JSON.parse(role) as unknown;
			if (Array.isArray(parsed) && parsed[0] === 'room-soffit') return `room:${String(parsed[1])}`;
		} catch {
			// A malformed role is not a semantic identity.
		}
		return `path:${path}`;
	}
	return `role:${role}`;
}

/** A constructive seed: the evaluated surface role, or the occurrence when it has none. */
export function seedOf(role: string | null, path: string): string {
	return role && !role.startsWith(REVISION_LOCAL) ? role : `path:${path}`;
}

/** The role table is per original face; a patch takes its first owned face's role. */
function roleOfPatch(scene: OpticalScene, path: string, face: number): string | null {
	const role = scene.occurrences.get(path)?.record.localRoles?.[face];
	return role === undefined || role === null ? null : String(role);
}

/**
 * Build the verified fine graph: measured reciprocal links from the frozen operator
 * and contiguity from welded patch triangles with agreeing normals. Slivers and
 * contact pieces share clipped vertex coordinates, so the weld is exact to 0.1 mm.
 */
export function buildFineGraph(set: PatchSet, op: Operator, scene?: OpticalScene): FineGraph {
	const start = performance.now();
	const n = set.patches.length;
	const area = Float64Array.from(op.area);
	const centroid = new Float64Array(3 * n);
	const normal = new Float64Array(3 * n);
	const role: (string | null)[] = [];
	const container: string[] = [];
	const path: string[] = [];
	set.patches.forEach((patch, i) => {
		centroid.set(patch.centroid, i * 3);
		normal.set(patch.normal, i * 3);
		const r = scene ? roleOfPatch(scene, patch.path, patch.faces[0] ?? 0) : null;
		role.push(r);
		container.push(containerOf(r, patch.path));
		path.push(patch.path);
	});
	const links = new Map<number, { s: number; c: boolean }>();
	const add = (i: number, j: number, s: number, c: boolean) => {
		const a = Math.min(i, j);
		const b = Math.max(i, j);
		if (a === b) return;
		const key = a * n + b;
		const entry = links.get(key) ?? { s: 0, c: false };
		// A reciprocally estimated pair arrives from both rows; keep the larger S.
		entry.s = Math.max(entry.s, s);
		entry.c ||= c;
		links.set(key, entry);
	};
	for (let i = 0; i < n; i++)
		for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
			const j = op.col[e]!;
			if (j < i) continue;
			add(i, j, area[i]! * op.value[e]!, false);
		}
	// Welded vertices: one key per distinct patch corner, then every pair that meets.
	const at = new Map<string, number[]>();
	for (let i = 0; i < n; i++) {
		const t = set.patches[i]!.triangles;
		const seen = new Set<string>();
		for (let k = 0; k < t.length; k += 3) {
			const key = `${Math.round(t[k]! * 1e4)}:${Math.round(t[k + 1]! * 1e4)}:${Math.round(t[k + 2]! * 1e4)}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const list = at.get(key);
			if (list) list.push(i);
			else at.set(key, [i]);
		}
	}
	for (const list of at.values())
		for (let a = 0; a < list.length; a++)
			for (let b = a + 1; b < list.length; b++) {
				const i = list[a]!;
				const j = list[b]!;
				// A contact point does not join opposite sides into one aggregate.
				if (dotNormal({ normal }, i, j) < NORMAL_COS) continue;
				add(i, j, 0, true);
			}
	const pairs = [...links.entries()].sort((a, b) => a[0] - b[0]);
	const ptr = new Int32Array(n + 1);
	const col = new Int32Array(pairs.length * 2);
	const exchange = new Float64Array(pairs.length * 2);
	const contiguous = new Uint8Array(pairs.length * 2);
	let e = 0;
	for (const [key, value] of pairs) {
		const i = Math.floor(key / n);
		const j = key - i * n;
		for (const [x, y] of [
			[i, j],
			[j, i],
		] as const) {
			col[e] = y;
			exchange[e] = value.s;
			contiguous[e] = value.c ? 1 : 0;
			ptr[x + 1]!++;
			e++;
		}
	}
	for (let i = 0; i < n; i++) ptr[i + 1]! += ptr[i]!;
	return {
		n,
		area,
		centroid,
		normal,
		ptr,
		col,
		exchange,
		contiguous,
		rowSum: Float64Array.from(op.rowSum),
		role,
		container,
		path,
		milliseconds: performance.now() - start,
	};
}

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

function aggregateLinks(graph: FineGraph, level: Level) {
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

/**
 * Split a constructive aggregate at a resolvable signed residual dipole: remove the
 * area-weighted mean, then split along the sign of the remaining residual when both
 * sides hold enough area and the split explains most of the group's variance. This
 * is the six-room counterexample made physical: a room aggregate cannot represent a
 * zero-sum alcove mode, so the constructive hierarchy refines where one is measured.
 */
export function splitDipoles(
	graph: FineGraph,
	hierarchy: Hierarchy,
	residual: Float64Array,
	minimumFraction = 0.1,
): { splits: number } {
	const level = hierarchy.levels[hierarchy.levels.length - 1];
	if (hierarchy.arm !== 'constructive' || !hierarchy.usable || !level) return { splits: 0 };
	const inside = new Set<number>();
	const connected = (list: readonly number[]) => {
		inside.clear();
		for (const i of list) inside.add(i);
		const start = list[0]!;
		const seen = new Set<number>([start]);
		const stack = [start];
		while (stack.length) {
			const i = stack.pop()!;
			for (let e = graph.ptr[i]!; e < graph.ptr[i + 1]!; e++) {
				const j = graph.col[e]!;
				if (!inside.has(j) || seen.has(j)) continue;
				seen.add(j);
				stack.push(j);
			}
		}
		return seen.size === list.length;
	};
	const count = level.count;
	const members: number[][] = Array.from({ length: count }, (_, g) => [...level.members[g]!]);
	let next = count;
	let splits = 0;
	for (let g = 0; g < count; g++) {
		const list = members[g]!;
		if (list.length < 4) continue;
		const total = list.reduce((sum, i) => sum + graph.area[i]!, 0);
		if (!(total > 0)) continue;
		const value = (i: number) => residual[i * 3]! + residual[i * 3 + 1]! + residual[i * 3 + 2]!;
		const mean = list.reduce((sum, i) => sum + graph.area[i]! * value(i), 0) / total;
		let variance = 0;
		let positiveArea = 0;
		let negativeArea = 0;
		let positiveSum = 0;
		let negativeSum = 0;
		const halves: number[][] = [[], []];
		for (const i of list) {
			const delta = value(i) - mean;
			variance += graph.area[i]! * delta * delta;
			if (delta >= 0) {
				halves[0]!.push(i);
				positiveArea += graph.area[i]!;
				positiveSum += graph.area[i]! * delta;
			} else {
				halves[1]!.push(i);
				negativeArea += graph.area[i]!;
				negativeSum += graph.area[i]! * delta;
			}
		}
		if (!(variance > 0) || !halves[0]!.length || !halves[1]!.length) continue;
		if (Math.min(positiveArea, negativeArea) < minimumFraction * total) continue;
		// Between-half variance of the zero-sum mode, over the total variance. The
		// sums are already deviations from the area mean, so the group means are
		// compared with zero, not with `mean` a second time.
		const meanPositive = positiveSum / positiveArea;
		const meanNegative = negativeSum / negativeArea;
		const between = positiveArea * meanPositive ** 2 + negativeArea * meanNegative ** 2;
		if (between < 0.5 * variance) continue;
		// Both halves must stay connected aggregates under verified geometry.
		if (!connected(halves[0]!) || !connected(halves[1]!)) continue;
		members[g] = halves[0]!;
		members[next] = halves[1]!;
		next++;
		splits++;
	}
	if (!splits) return { splits: 0 };
	const pool = new Int32Array(graph.n);
	const areas = new Float64Array(next);
	const centroids = new Float64Array(3 * next);
	const normals = new Float64Array(3 * next);
	const seeds: string[] = Array.from({ length: next }, () => '');
	for (let g = 0; g < next; g++) {
		const list = members[g] ?? [];
		if (!list.length) continue;
		areas[g] = list.reduce((sum, i) => sum + graph.area[i]!, 0);
		seeds[g] = graph.role[list[0]!] ?? graph.path[list[0]!] ?? '';
		for (const i of list) {
			pool[i] = g;
			for (let k = 0; k < 3; k++) {
				centroids[g * 3 + k]! += graph.centroid[i * 3 + k]! * graph.area[i]!;
				normals[g * 3 + k]! += graph.normal[i * 3 + k]! * graph.area[i]!;
			}
		}
		if (areas[g]! > 0) for (let k = 0; k < 3; k++) centroids[g * 3 + k]! /= areas[g]!;
		const length = Math.hypot(normals[g * 3]!, normals[g * 3 + 1]!, normals[g * 3 + 2]!);
		if (length > 0) for (let k = 0; k < 3; k++) normals[g * 3 + k]! /= length;
	}
	level.finePool = pool;
	level.count = next;
	level.area = areas;
	level.centroid = centroids;
	level.normal = normals;
	level.seed = seeds;
	level.members = members.map((list) => Int32Array.from(list));
	const links = aggregateLinks(graph, level);
	level.ptr = links.ptr;
	level.col = links.col;
	level.exchange = links.exchange;
	hierarchy.bottom = level;
	hierarchy.counts.coarse = next;
	hierarchy.counts.links = hierarchy.levels.reduce((sum, l) => sum + l.col.length / 2, 0);
	// A split may push the bottom past the dense bound; the cycle then falls back.
	hierarchy.usable = hierarchy.usable && next <= MAX_COARSE;
	hierarchy.bytes += splits * 64;
	hierarchy.dipoles += splits;
	return { splits };
}

/** A deep copy of the partition, so a dipole split never mutates a retained one. */
export function cloneHierarchy(hierarchy: Hierarchy): Hierarchy {
	const clone = (level: Level): Level => ({
		finePool: Int32Array.from(level.finePool),
		count: level.count,
		area: Float64Array.from(level.area),
		centroid: Float64Array.from(level.centroid),
		normal: Float64Array.from(level.normal),
		seed: [...level.seed],
		members: level.members.map((list) => Int32Array.from(list)),
		ptr: Int32Array.from(level.ptr),
		col: Int32Array.from(level.col),
		exchange: Float64Array.from(level.exchange),
	});
	const levels = hierarchy.levels.map(clone);
	return {
		...hierarchy,
		levels,
		bottom: levels.length ? levels[levels.length - 1]! : clone(hierarchy.bottom),
	};
}

/* ------------------------------------------------------------------ coarse solve */

export type CoarseOperator = {
	count: number;
	/** Aggregate mass Σ a_i: the restriction weight and the row normalization. */
	mass: Float64Array;
	/** CSR of directed off-diagonal blocks (J,K), J ≠ K, row-normalized. */
	ptr: Int32Array;
	col: Int32Array;
	value: Float64Array;
	/** (I − M)_{JJ} per channel: 1 − Σ_{i,j∈J} a_i ρ_i F_ij / m_J. */
	diagonal: Float64Array;
	/** Dense row-major (I − M) per channel, the comparable assembled system. */
	dense: Float64Array[];
	/** Pivoted LU factors and row pivots per channel; null on a poor pivot. */
	lu: { factors: Float64Array; pivot: Int32Array }[] | null;
	/** Smallest |pivot| of the LU, or 0 when skipped. */
	pivot: number;
	/** Eigenvalue-free identity of the basis the operator was assembled on. */
	basis: string;
	/** Directed CSR entries, without the diagonal. */
	entries: number;
	/** The factors came from the cache under an exact identity. */
	fromCache: boolean;
	/** This build computed and retained a factorization. */
	factored: boolean;
	bytes: number;
	ms: number;
};

function luFactor(matrix: Float64Array, n: number) {
	const a = Float64Array.from(matrix);
	const pivot = new Int32Array(n);
	let scale = 0;
	for (let i = 0; i < a.length; i++) scale = Math.max(scale, Math.abs(a[i]!));
	const epsilon = 1e-12 * Math.max(1, scale);
	let smallest = Infinity;
	for (let k = 0; k < n; k++) {
		let best = k;
		let bestValue = Math.abs(a[k * n + k]!);
		for (let i = k + 1; i < n; i++) {
			const value = Math.abs(a[i * n + k]!);
			if (value > bestValue) {
				best = i;
				bestValue = value;
			}
		}
		smallest = Math.min(smallest, bestValue);
		if (!(bestValue > epsilon)) return null;
		if (best !== k)
			for (let j = 0; j < n; j++) {
				const t = a[k * n + j]!;
				a[k * n + j] = a[best * n + j]!;
				a[best * n + j] = t;
			}
		pivot[k] = best;
		const diagonal = a[k * n + k]!;
		for (let i = k + 1; i < n; i++) {
			const factor = (a[i * n + k]! /= diagonal);
			if (factor === 0) continue;
			for (let j = k + 1; j < n; j++) a[i * n + j]! -= factor * a[k * n + j]!;
		}
	}
	return { factors: a, pivot, smallest };
}

/**
 * A_c = R A P from the current per-patch albedo and fine edges, per channel. The
 * normalized dense system is (I − M)u = R r / mass, where every row of M sums to at
 * most the largest ρ in the aggregate. A poor pivot skips the whole correction.
 */
/**
 * Exact identity of a factored coarse system: the caller's operator/basis prefix,
 * the final refined basis (count and pool, so a residual dipole split changes the
 * key) and the albedo. The cache also compares every albedo bit, so a digest
 * collision cannot reuse a factor.
 */
export function factorKey(base: string, bottom: Level, rho: Float64Array) {
	return `${base}|${bottom.count}|${digest(bottom.finePool)}|${digest(rho)}`;
}

/**
 * Assemble `A_c = R A P` from the frozen fine rows and normalize its rows by the
 * aggregate mass. Row i ∈ J contributes `a_i ρ_i F_ij` to block (J, K) and, when
 * j ∈ J, to the diagonal of J. Both contributions are kept: the internal block is
 * part of the Galerkin product, and dropping it changes the diagonal by exactly
 * the energy the aggregate recirculates. Rows are directed, so unequal albedo
 * makes (J,K) and (K,J) distinct.
 */
export function buildCoarseOperator(
	op: Operator,
	rho: Float64Array,
	bottom: Level,
	cache?: FactorCache,
	cacheKey?: string,
): CoarseOperator {
	const start = performance.now();
	const count = bottom.count;
	const mass = Float64Array.from(bottom.area);
	const basis = digest(bottom.finePool);
	const refused = (): CoarseOperator => ({
		count,
		mass,
		ptr: new Int32Array(count + 1),
		col: new Int32Array(0),
		value: new Float64Array(0),
		diagonal: new Float64Array(3 * count),
		dense: [],
		lu: null,
		pivot: 0,
		basis,
		entries: 0,
		fromCache: false,
		factored: false,
		bytes: mass.byteLength + 4 * count + 3 * 8,
		ms: performance.now() - start,
	});
	if (count > MAX_COARSE) return refused();
	const pool = bottom.finePool;
	const blocks = new Map<number, Float64Array>();
	const internal = new Float64Array(3 * count);
	let finite = true;
	for (let i = 0; i < op.n && finite; i++) {
		const a = pool[i]!;
		for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
			const b = pool[op.col[e]!]!;
			const w = op.area[i]! * op.value[e]!;
			if (
				!Number.isFinite(w) ||
				!Number.isFinite(rho[i * 3]!) ||
				!Number.isFinite(rho[i * 3 + 1]!) ||
				!Number.isFinite(rho[i * 3 + 2]!)
			) {
				finite = false;
				break;
			}
			if (a === b) {
				internal[a * 3] += w * rho[i * 3]!;
				internal[a * 3 + 1] += w * rho[i * 3 + 1]!;
				internal[a * 3 + 2] += w * rho[i * 3 + 2]!;
				continue;
			}
			const key = a * count + b;
			let block = blocks.get(key);
			if (!block) {
				block = new Float64Array(3);
				blocks.set(key, block);
			}
			block[0] += w * rho[i * 3]!;
			block[1] += w * rho[i * 3 + 1]!;
			block[2] += w * rho[i * 3 + 2]!;
		}
	}
	if (!finite) return refused();
	const pairs = [...blocks.entries()].sort((x, y) => x[0] - y[0]);
	const ptr = new Int32Array(count + 1);
	const col = new Int32Array(pairs.length);
	const value = new Float64Array(pairs.length * 3);
	const diagonal = new Float64Array(3 * count);
	for (let g = 0; g < count; g++) {
		const scale = mass[g]! > 0 ? mass[g]! : 0;
		for (let c = 0; c < 3; c++)
			diagonal[g * 3 + c] = mass[g]! > 0 ? 1 - internal[g * 3 + c]! / scale : 1;
	}
	pairs.forEach(([key, block], e) => {
		const i = Math.floor(key / count);
		const j = key - i * count;
		const scale = mass[i]! > 0 ? 1 / mass[i]! : 0;
		col[e] = j;
		value[e * 3] = block[0]! * scale;
		value[e * 3 + 1] = block[1]! * scale;
		value[e * 3 + 2] = block[2]! * scale;
		ptr[i + 1]!++;
	});
	for (let i = 0; i < count; i++) ptr[i + 1]! += ptr[i]!;
	const hit = cacheKey ? cache?.get(cacheKey, rho) : undefined;
	if (hit)
		return {
			count,
			mass,
			ptr,
			col,
			value,
			diagonal,
			dense: hit.dense,
			lu: hit.lu,
			pivot: hit.pivot,
			basis,
			entries: pairs.length,
			fromCache: true,
			factored: false,
			bytes: hit.bytes,
			ms: performance.now() - start,
		};
	const dense: Float64Array[] = [];
	let lu: CoarseOperator['lu'] = null;
	let pivot = 0;
	for (let c = 0; c < 3; c++) {
		const matrix = new Float64Array(count * count);
		for (let j = 0; j < count; j++) matrix[j * count + j] = diagonal[j * 3 + c]!;
		for (let entry = 0; entry < ptr[count]!; entry++) {
			const row = rowOf(ptr, entry);
			matrix[row * count + col[entry]!] = -value[entry * 3 + c]!;
		}
		dense.push(matrix);
		const factored = luFactor(matrix, count);
		if (!factored) {
			lu = null;
			pivot = 0;
			break;
		}
		pivot = c === 0 ? factored.smallest : Math.min(pivot, factored.smallest);
		const entry = { factors: factored.factors, pivot: factored.pivot };
		if (c === 0) lu = [entry];
		else if (lu) lu.push(entry);
	}
	const bytes =
		mass.byteLength +
		ptr.byteLength +
		col.byteLength +
		value.byteLength +
		diagonal.byteLength +
		dense.reduce((sum, m) => sum + m.byteLength, 0) +
		(lu ? lu.reduce((sum, f) => sum + f.factors.byteLength + f.pivot.byteLength, 0) : 0);
	if (cacheKey && cache && lu)
		cache.set(cacheKey, { dense, lu, pivot, bytes, albedo: Float64Array.from(rho) });
	return {
		count,
		mass,
		ptr,
		col,
		value,
		diagonal,
		dense,
		lu,
		pivot,
		basis,
		entries: pairs.length,
		fromCache: false,
		factored: lu !== null,
		bytes,
		ms: performance.now() - start,
	};
}

/** Row index of a CSR entry by binary search on `ptr` (only used at assembly). */
function rowOf(ptr: Int32Array, entry: number) {
	let lo = 0;
	let hi = ptr.length - 2;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (ptr[mid]! <= entry) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** Solve the normalized bottom system for all channels. Returns false on refusal. */
export function solveCoarse(coarse: CoarseOperator, rhs: Float64Array[], out: Float64Array[]) {
	const lu = coarse.lu;
	if (!lu) return false;
	const n = coarse.count;
	for (let c = 0; c < 3; c++) {
		const factors = lu[c]!.factors;
		const pivot = lu[c]!.pivot;
		const x = out[c]!;
		x.set(rhs[c]!);
		for (let k = 0; k < n; k++) {
			const p = pivot[k]!;
			if (p !== k) {
				const t = x[k]!;
				x[k] = x[p]!;
				x[p] = t;
			}
			for (let i = k + 1; i < n; i++) x[i]! -= factors[i * n + k]! * x[k]!;
		}
		for (let i = n - 1; i >= 0; i--) {
			let sum = x[i]!;
			for (let j = i + 1; j < n; j++) sum -= factors[i * n + j]! * x[j]!;
			x[i] = sum / factors[i * n + i]!;
		}
	}
	return true;
}

export type FactorEntry = {
	dense: Float64Array[];
	lu: { factors: Float64Array; pivot: Int32Array }[];
	pivot: number;
	bytes: number;
	albedo: Float64Array;
};

/** Factorization cache keyed by an exact operator, basis and albedo identity. */
export class FactorCache {
	readonly #entries = new Map<string, FactorEntry>();
	hits = 0;
	misses = 0;
	constructor(readonly limit = 4) {}

	get bytes() {
		let total = 0;
		for (const entry of this.#entries.values()) total += entry.bytes;
		return total;
	}

	/** A hit requires equal albedo bits, so a key collision cannot reuse a factor. */
	get(key: string, albedo: Float64Array): FactorEntry | undefined {
		const hit = this.#entries.get(key);
		if (!hit || hit.albedo.length !== albedo.length) {
			this.misses++;
			return undefined;
		}
		for (let i = 0; i < albedo.length; i++)
			if (hit.albedo[i] !== albedo[i]) {
				this.misses++;
				return undefined;
			}
		this.hits++;
		this.#entries.delete(key);
		this.#entries.set(key, hit);
		return hit;
	}

	set(key: string, entry: FactorEntry) {
		this.#entries.delete(key);
		this.#entries.set(key, entry);
		while (this.#entries.size > this.limit) {
			const oldest = this.#entries.keys().next().value;
			if (oldest === undefined) break;
			this.#entries.delete(oldest);
		}
	}

	clear() {
		this.#entries.clear();
	}
}

/** A stable digest of the partition; factorization identity is checked on albedo. */
export function digest(values: ArrayLike<number>): string {
	let h = 2166136261;
	for (let i = 0; i < values.length; i++) {
		const v = values[i]!;
		h = Math.imul(h ^ (v | 0), 16777619);
		h = Math.imul(h ^ Math.round((v - Math.trunc(v)) * 4294967296), 16777619);
	}
	return (h >>> 0).toString(36);
}
