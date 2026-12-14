/**
 * D2 · the verified fine graph over D1's frozen operator.
 *
 * A fine edge exists only where the measured exchange or welded contiguity verifies
 * it; `strength` is the measured reciprocal exchange normalized by the smaller mass.
 * Roles and containers only seed aggregation; they never replace a verified union.
 */
import type { OpticalScene } from '../optics/scene';
import type { PatchSet } from './exchange';
import type { Operator } from './operator';

/** Normals must agree to this cosine before a welded edge is verified contiguity. */
const NORMAL_COS = 0.5;
/** Opposite sides never share an aggregate, at any level. */
export const OPPOSITE_COS = -0.5;
/** A patch's role that is revision-local cannot seed a stable group. */
export const REVISION_LOCAL = 'revision-local:';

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

export function dotNormal(graph: Pick<FineGraph, 'normal'>, i: number, j: number) {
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
