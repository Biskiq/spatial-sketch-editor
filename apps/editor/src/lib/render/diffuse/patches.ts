/**
 * Finite-area solver patches over V1's accepted occurrences.
 *
 * Each receiving side of each opaque owned range is split into planar charts:
 * connected triangles (shared welded vertex) within 0.5° and 10 µm of one plane.
 * A chart is cut by a grid fitted to its extent at about the patch edge, each
 * triangle is clipped to every cell it covers, and the clipped pieces of one cell
 * split into connected components, so no patch averages opposite sides, crosses a
 * crease or joins disconnected pieces. Slivers merge into an edge-adjacent cell of
 * the same chart; tiny charts of non-planar imports grow into smooth clusters
 * (≤ 30° from the seed) up to about one patch. Patches keep their clipped world
 * triangles, so samples are drawn on the real surface in proportion to area.
 *
 * A patch key is stable under motion of its occurrence (path, range, side, chart
 * seed face, cell), which lets warm starts map prior exitance across epochs.
 */
import type { Vec3 } from '../atmosphere/types';
import type { BuiltOccurrence } from '../optics/scene';
import type { SliceClock } from '../optics/cooperative';
import type { OpticalHit } from '../optics/types';
import { vec3 } from './random';
import {
	closedSolid,
	closedSolidCooperative,
	cross,
	dot,
	type Face,
	scale,
	type SolidFaces,
	sub,
	unitOf,
	worldFaces,
} from './faces';
import { OCCLUDED } from './types';
import { worldFrame, worldGeometry, type Frame } from './patch-frames';

const PLANAR_COS = Math.cos((0.5 * Math.PI) / 180);
const CLUSTER_COS = Math.cos((30 * Math.PI) / 180);
const PLANE_TOLERANCE = 1e-5;
const SLIVER = 0.05;

export type { SolidFaces } from './faces';

export type PatchGeometry = {
	/** Stable identity across epochs: warm starts map prior exitance by it. */
	key: string;
	/**
	 * D4 sampling-address key. Repeated rigid occurrences share one canonical local
	 * key so their local-frame exchange rows see the same ray addresses; the
	 * occurrence's own stable `key` remains the retention identity.
	 */
	samplingKey?: string;
	/**
	 * Physical sampling-domain identity. Empty for a whole patch (its occurrence
	 * signature already pins its geometry); a contact component's digest of its
	 * clipped triangles, which changes whenever its exposed area does even when its
	 * key (lowest vertex) survives. Retained origin, target and receiver records are
	 * reused only when key and domain both match.
	 */
	domain: string;
	path: string;
	range: number;
	side: 0 | 1;
	material: string;
	/** Geometric clipped area, m². Covered area is resolved by exchange sampling. */
	area: number;
	centroid: Vec3;
	normal: Vec3;
	/** Clipped world triangles (9 per), their oriented normals (3 per), owned faces and area CDF. */
	triangles: Float64Array;
	normals: Float64Array;
	faces: Int32Array;
	cdf: Float64Array;
	/** The material carries coverage, so samples are tested against it. */
	covered: boolean;
};

type FaceCells = { frame: Frame; cells: Int32Array };

export type OccurrencePatches = {
	path: string;
	signature: string;
	patches: PatchGeometry[];
	ranges: { start: number; groupIndex: number }[];
	/** (face, range, side) → local patch, or the cells of a face cut by the chart grid. */
	lookup: Map<number, number | FaceCells>;
	/** Every range is one-sided on the same side and the welded mesh is a closed oriented surface. */
	closed: boolean;
	/** World faces of a closed surface whose receiving side is its outside (it buries what lies inside). */
	solid: SolidFaces | null;
};

const faceKey = (face: number, range: number, side: number) => (face * 1024 + range) * 2 + side;

class UnionFind {
	parent: Int32Array;
	constructor(n: number) {
		this.parent = Int32Array.from({ length: n }, (_, i) => i);
	}
	find(i: number): number {
		while (this.parent[i] !== i) {
			this.parent[i] = this.parent[this.parent[i]!]!;
			i = this.parent[i]!;
		}
		return i;
	}
	union(a: number, b: number) {
		const ra = this.find(a);
		const rb = this.find(b);
		if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
	}
}

/** Identity of everything a patch set depends on for one occurrence. */
export function occurrenceSignature(
	occurrence: BuiltOccurrence,
	patch: number,
	localFrame = false,
): string {
	const { record } = occurrence;
	return JSON.stringify([
		record.mesh,
		record.world,
		patch,
		localFrame,
		// Repaint may replace the drawable (new uuid) without changing what rays meet.
		occurrence.materials.map(
			(m) => m && (m.drawableId ? m.id.replace(JSON.stringify(m.drawableId), '') : m.id),
		),
	]);
}

/** Polygon ∩ axis-aligned rectangle (Sutherland–Hodgman). */
export function clip(poly: number[][], u0: number, u1: number, v0: number, v1: number): number[][] {
	const planes: [number, number, number][] = [
		[0, 1, u0],
		[0, -1, -u1],
		[1, 1, v0],
		[1, -1, -v1],
	];
	let out = poly;
	for (const [axis, sign, bound] of planes) {
		if (!out.length) break;
		const input = out;
		out = [];
		for (let i = 0; i < input.length; i++) {
			const a = input[i]!;
			const b = input[(i + 1) % input.length]!;
			const da = sign * a[axis]! - bound;
			const db = sign * b[axis]! - bound;
			if (da >= 0) out.push(a);
			if (da >= 0 !== db >= 0) {
				const t = da / (da - db);
				out.push([a[0]! + t * (b[0]! - a[0]!), a[1]! + t * (b[1]! - a[1]!)]);
			}
		}
	}
	return out;
}

export const polygonArea = (poly: number[][]) => {
	let sum = 0;
	for (let i = 0; i < poly.length; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % poly.length]!;
		sum += a[0]! * b[1]! - b[0]! * a[1]!;
	}
	return Math.abs(sum) / 2;
};

function planarCharts(faces: readonly (Face | null)[]): number[][] {
	const byVertex = new Map<number, number[]>();
	faces.forEach((face, f) => {
		for (const id of face?.ids ?? []) {
			const list = byVertex.get(id);
			if (list) list.push(f);
			else byVertex.set(id, [f]);
		}
	});
	const sets = new UnionFind(faces.length);
	for (const list of byVertex.values())
		for (let i = 0; i < list.length; i++)
			for (let j = i + 1; j < list.length; j++) {
				const p = faces[list[i]!]!;
				const q = faces[list[j]!]!;
				if (dot(p.n, q.n) < PLANAR_COS) continue;
				const size = Math.max(1, Math.sqrt(p.area + q.area));
				if (Math.abs(dot(p.n, sub(q.a, p.a))) > PLANE_TOLERANCE * size) continue;
				if (Math.abs(dot(p.n, sub(q.c, p.a))) > PLANE_TOLERANCE * size) continue;
				sets.union(list[i]!, list[j]!);
			}
	const charts = new Map<number, number[]>();
	faces.forEach((face, f) => {
		if (!face) return;
		const root = sets.find(f);
		const list = charts.get(root);
		if (list) list.push(f);
		else charts.set(root, [f]);
	});
	return [...charts.values()];
}

type Piece = { face: number; cell: number; poly: number[][]; area: number };
type Provisional = {
	chart: number;
	cell: number;
	pieces: Piece[];
	area: number;
	n: Vec3;
};

function chartFrame(faces: readonly (Face | null)[], chart: number[], h: number) {
	let n: Vec3 = [0, 0, 0];
	for (const f of chart) n = vec3((k) => n[k]! + faces[f]!.n[k]! * faces[f]!.area);
	const normal = unitOf(n) ?? faces[chart[0]!]!.n;
	const k = [0, 1, 2].reduce(
		(best, i) => (Math.abs(normal[i]!) < Math.abs(normal[best]!) ? i : best),
		0,
	);
	const e = vec3((i) => Number(i === k));
	const u = unitOf(sub(e, scale(normal, normal[k]!)))!;
	const v = cross(normal, u);
	let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
	for (const f of chart)
		for (const p of [faces[f]!.a, faces[f]!.b, faces[f]!.c]) {
			u0 = Math.min(u0, dot(p, u));
			u1 = Math.max(u1, dot(p, u));
			v0 = Math.min(v0, dot(p, v));
			v1 = Math.max(v1, dot(p, v));
		}
	const nu = Math.max(1, Math.round((u1 - u0) / h));
	const nv = Math.max(1, Math.round((v1 - v0) / h));
	const origin = vec3((i) => u[i]! * u0 + v[i]! * v0);
	return {
		normal,
		frame: {
			origin,
			u,
			v,
			du: (u1 - u0) / nu || 1,
			dv: (v1 - v0) / nv || 1,
			nu,
			nv,
		},
	};
}

/** Cell-clipped connected components of one planar chart. */
function chartPatches(
	faces: readonly (Face | null)[],
	chart: number[],
	frame: Frame,
	normal: Vec3,
	index: number,
) {
	const cells = new Map<number, Piece[]>();
	for (const f of chart) {
		const face = faces[f]!;
		const tri = [face.a, face.b, face.c].map((p) => {
			const d = sub(p, frame.origin);
			return [dot(d, frame.u) / frame.du, dot(d, frame.v) / frame.dv];
		});
		const lo = (k: number, n: number) =>
			Math.max(0, Math.min(n - 1, Math.floor(Math.min(...tri.map((p) => p[k]!)))));
		const hi = (k: number, n: number) =>
			Math.max(0, Math.min(n - 1, Math.floor(Math.max(...tri.map((p) => p[k]!)))));
		for (let ix = lo(0, frame.nu); ix <= hi(0, frame.nu); ix++)
			for (let iy = lo(1, frame.nv); iy <= hi(1, frame.nv); iy++) {
				const u0 = ix === 0 ? -Infinity : ix;
				const u1 = ix === frame.nu - 1 ? Infinity : ix + 1;
				const v0 = iy === 0 ? -Infinity : iy;
				const v1 = iy === frame.nv - 1 ? Infinity : iy + 1;
				const poly = clip(tri, u0, u1, v0, v1);
				const area = polygonArea(poly) * frame.du * frame.dv;
				if (poly.length < 3 || !(area > 1e-14)) continue;
				const cell = ix * frame.nv + iy;
				const piece = { face: f, cell, poly, area };
				const list = cells.get(cell);
				if (list) list.push(piece);
				else cells.set(cell, [piece]);
			}
	}
	const out: Provisional[] = [];
	for (const [cell, pieces] of cells) {
		const sets = new UnionFind(pieces.length);
		for (let i = 0; i < pieces.length; i++)
			for (let j = i + 1; j < pieces.length; j++)
				if (faces[pieces[i]!.face]!.ids.some((id) => faces[pieces[j]!.face]!.ids.includes(id)))
					sets.union(i, j);
		const groups = new Map<number, Piece[]>();
		pieces.forEach((piece, i) => {
			const root = sets.find(i);
			const list = groups.get(root);
			if (list) list.push(piece);
			else groups.set(root, [piece]);
		});
		for (const group of groups.values())
			out.push({
				chart: index,
				cell,
				pieces: group,
				area: group.reduce((s, p) => s + p.area, 0),
				n: normal,
			});
	}
	return out;
}

/** Discretize one occurrence: only opaque receiving sides become patches. */
export function occurrencePatches(
	occurrence: BuiltOccurrence,
	h: number,
	localFrame = false,
): OccurrencePatches {
	const path = occurrence.record.path;
	const lookup = new Map<number, number | FaceCells>();
	const patches: PatchGeometry[] = [];
	const ranges = occurrence.mesh.ranges.map(({ range }) => ({
		start: range.start,
		groupIndex: range.groupIndex,
	}));
	occurrence.mesh.ranges.forEach(({ range }, rangeIndex) => {
		const material = occurrence.materials[range.materialIndex];
		// An exact surface is admitted only with no diffuse share: it blocks, never receives.
		if (!material || material.surface.kind !== 'opaque' || occurrence.exact) return;
		const sides = ([0, 1] as const).filter((side) =>
			side === 0 ? material.side !== 1 : material.side !== 0,
		);
		if (!sides.length) return;
		const faces = worldFaces(occurrence, rangeIndex, new Map(), localFrame);
		const charts = planarCharts(faces);
		const frames = charts.map((chart) => chartFrame(faces, chart, h));
		let provisional = charts.flatMap((chart, c) =>
			chartPatches(faces, chart, frames[c]!.frame, frames[c]!.normal, c),
		);
		provisional = mergeSlivers(
			provisional,
			frames.map((f) => f.frame),
			h,
		);
		provisional = clusterSmallCharts(provisional, faces, h);
		const seeds = charts.map((chart) => chart.reduce((a, b) => Math.min(a, b)));
		const chartOf = new Int32Array(faces.length).fill(-1);
		charts.forEach((chart, c) => {
			for (const f of chart) chartOf[f] = c;
		});
		for (const side of sides) {
			const sign = side === 0 ? 1 : -1;
			const base = patches.length;
			const faceCells = new Map<number, number[]>();
			provisional.forEach((patch, p) => {
				const localGeometry = patchGeometry(faces, patch, frames, sign);
				const geometry = localFrame ? worldGeometry(occurrence, localGeometry) : localGeometry;
				const cellKeys = [
					...new Set(
						(patch.pieces as ClusterPiece[]).map(
							(piece) => `${seeds[piece.chart ?? patch.chart]}:${piece.cell}`,
						),
					),
				];
				const key = `${path}|${rangeIndex}|${side}|${seeds[patch.chart]}|${cellKeys.sort().join('+')}`;
				const repeat = occurrence.record.repeat;
				patches.push({
					key,
					...(localFrame && repeat
						? {
								samplingKey: `${repeat.definitionKey}|${repeat.repeatId ?? 'literal'}|${repeat.memberId}|${key.slice(path.length + 1)}`,
							}
						: {}),
					domain: '',
					path,
					range: rangeIndex,
					side,
					material: material.id,
					covered: material.coverage !== null,
					...geometry,
				});
				for (const piece of patch.pieces) {
					const list = faceCells.get(piece.face) ?? [];
					const frame = frames[(piece as ClusterPiece).chart ?? patch.chart]!.frame;
					list.push(Math.floor(piece.cell / frame.nv), piece.cell % frame.nv, base + p);
					faceCells.set(piece.face, list);
				}
			});
			for (const [face, list] of faceCells) {
				const ids = new Set(list.filter((_, i) => i % 3 === 2));
				const chart = chartOf[face]!;
				lookup.set(
					faceKey(face, rangeIndex, side),
					ids.size === 1
						? [...ids][0]!
						: {
								frame: localFrame
									? worldFrame(occurrence, frames[chart]!.frame)
									: frames[chart]!.frame,
								cells: Int32Array.from(list),
							},
				);
			}
		}
	});
	return {
		path,
		signature: occurrenceSignature(occurrence, h, localFrame),
		patches,
		ranges,
		lookup,
		...closedSolid(occurrence),
	};
}

/**
 * Cooperative variant of `occurrencePatches` (WS5/C18/C20) that yields across
 * `clock` budgets inside chart patching and patch geometry construction so
 * large occurrences never stall >16 ms in one synchronous unit.
 */
export async function occurrencePatchesCooperative(
	occurrence: BuiltOccurrence,
	h: number,
	clock: SliceClock,
	shouldStop?: () => boolean,
	localFrame = false,
): Promise<OccurrencePatches | null> {
	const path = occurrence.record.path;
	const lookup = new Map<number, number | FaceCells>();
	const patches: PatchGeometry[] = [];
	const ranges = occurrence.mesh.ranges.map(({ range }) => ({
		start: range.start,
		groupIndex: range.groupIndex,
	}));
	for (let rangeIndex = 0; rangeIndex < occurrence.mesh.ranges.length; rangeIndex++) {
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		const { range } = occurrence.mesh.ranges[rangeIndex]!;
		const material = occurrence.materials[range.materialIndex];
		if (!material || material.surface.kind !== 'opaque' || occurrence.exact) continue;
		const sides = ([0, 1] as const).filter((side) =>
			side === 0 ? material.side !== 1 : material.side !== 0,
		);
		if (!sides.length) continue;
		const faces = worldFaces(occurrence, rangeIndex, new Map(), localFrame);
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		const charts = planarCharts(faces);
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		const frames: ReturnType<typeof chartFrame>[] = new Array(charts.length);
		for (let c = 0; c < charts.length; c++) {
			if (c > 0 && c % 16 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			frames[c] = chartFrame(faces, charts[c]!, h);
		}
		let provisional: Provisional[] = [];
		for (let c = 0; c < charts.length; c++) {
			if (c > 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
			const built = chartPatches(faces, charts[c]!, frames[c]!.frame, frames[c]!.normal, c);
			for (let k = 0; k < built.length; k++) provisional.push(built[k]!);
		}
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		provisional = mergeSlivers(
			provisional,
			frames.map((f) => f.frame),
			h,
		);
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		const clustered = await clusterSmallChartsCooperative(provisional, faces, h, clock, shouldStop);
		if (clustered === null) return null;
		provisional = clustered;
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		const seeds = charts.map((chart) => chart.reduce((a, b) => Math.min(a, b)));
		const chartOf = new Int32Array(faces.length).fill(-1);
		charts.forEach((chart, c) => {
			for (const f of chart) chartOf[f] = c;
		});
		for (const side of sides) {
			const sign = side === 0 ? 1 : -1;
			const base = patches.length;
			const faceCells = new Map<number, number[]>();
			for (let p = 0; p < provisional.length; p++) {
				if (p > 0 && p % 16 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
					return null;
				const patch = provisional[p]!;
				const localGeometry = patchGeometry(faces, patch, frames, sign);
				const geometry = localFrame ? worldGeometry(occurrence, localGeometry) : localGeometry;
				const cellKeys = [
					...new Set(
						(patch.pieces as ClusterPiece[]).map(
							(piece) => `${seeds[piece.chart ?? patch.chart]}:${piece.cell}`,
						),
					),
				];
				const key = `${path}|${rangeIndex}|${side}|${seeds[patch.chart]}|${cellKeys.sort().join('+')}`;
				const repeat = occurrence.record.repeat;
				patches.push({
					key,
					...(localFrame && repeat
						? {
								samplingKey: `${repeat.definitionKey}|${repeat.repeatId ?? 'literal'}|${repeat.memberId}|${key.slice(path.length + 1)}`,
							}
						: {}),
					domain: '',
					path,
					range: rangeIndex,
					side,
					material: material.id,
					covered: material.coverage !== null,
					...geometry,
				});
				for (const piece of patch.pieces) {
					const list = faceCells.get(piece.face) ?? [];
					const frame = frames[(piece as ClusterPiece).chart ?? patch.chart]!.frame;
					list.push(Math.floor(piece.cell / frame.nv), piece.cell % frame.nv, base + p);
					faceCells.set(piece.face, list);
				}
			}
			for (const [face, list] of faceCells) {
				const ids = new Set(list.filter((_, i) => i % 3 === 2));
				const chart = chartOf[face]!;
				lookup.set(
					faceKey(face, rangeIndex, side),
					ids.size === 1
						? [...ids][0]!
						: {
								frame: localFrame
									? worldFrame(occurrence, frames[chart]!.frame)
									: frames[chart]!.frame,
								cells: Int32Array.from(list),
							},
				);
			}
		}
	}
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	const solidInfo = await closedSolidCooperative(occurrence, clock, shouldStop);
	if (solidInfo === null) return null;
	return {
		path,
		signature: occurrenceSignature(occurrence, h, localFrame),
		patches,
		ranges,
		lookup,
		...solidInfo,
	};
}

type ClusterPiece = Piece & { chart?: number; pieces?: undefined };

/** Fold components smaller than SLIVER·h² into the largest edge-adjacent cell sharing a face. */
function mergeSlivers(patches: Provisional[], frames: Frame[], h: number): Provisional[] {
	const alive = patches.map(() => true);
	for (let i = 0; i < patches.length; i++) {
		const p = patches[i]!;
		const frame = frames[p.chart]!;
		if (p.area >= SLIVER * h * h || frame.nu * frame.nv === 1) continue;
		const faces = new Set(p.pieces.map((piece) => piece.face));
		const [ix, iy] = [Math.floor(p.cell / frame.nv), p.cell % frame.nv];
		let best = -1;
		patches.forEach((q, j) => {
			if (j === i || !alive[j] || q.chart !== p.chart) return;
			const [jx, jy] = [Math.floor(q.cell / frame.nv), q.cell % frame.nv];
			if (Math.abs(jx - ix) + Math.abs(jy - iy) > 1 && q.cell !== p.cell) return;
			if (!q.pieces.some((piece) => faces.has(piece.face))) return;
			if (best < 0 || q.area > patches[best]!.area) best = j;
		});
		if (best < 0) continue;
		patches[best]!.pieces.push(...p.pieces);
		patches[best]!.area += p.area;
		alive[i] = false;
	}
	return patches.filter((_, i) => alive[i]);
}

/** Grow single-patch charts below h²/4 into smooth clusters of adjacent small charts. */
function clusterSmallCharts(
	patches: Provisional[],
	faces: readonly (Face | null)[],
	h: number,
): Provisional[] {
	const perChart = new Map<number, number[]>();
	patches.forEach((p, i) => {
		perChart.set(p.chart, [...(perChart.get(p.chart) ?? []), i]);
	});
	const small = new Set<number>();
	for (const [, list] of perChart)
		if (list.length === 1 && patches[list[0]!]!.area < (h * h) / 4) small.add(list[0]!);
	if (small.size < 2) return patches;
	const byVertex = new Map<number, number[]>();
	for (const i of small)
		for (const piece of patches[i]!.pieces)
			for (const id of faces[piece.face]!.ids) byVertex.set(id, [...(byVertex.get(id) ?? []), i]);
	const used = new Set<number>();
	const out: Provisional[] = patches.filter((_, i) => !small.has(i));
	for (const seed of [...small].sort((a, b) => a - b)) {
		if (used.has(seed)) continue;
		used.add(seed);
		const cluster = patches[seed]!;
		const merged: Provisional = {
			...cluster,
			pieces: cluster.pieces.map((p) => ({ ...p, chart: cluster.chart }) as ClusterPiece),
			area: cluster.area,
		};
		const queue = [seed];
		while (queue.length && merged.area < (h * h) / 2) {
			const current = queue.shift()!;
			for (const piece of patches[current]!.pieces)
				for (const id of faces[piece.face]!.ids)
					for (const j of byVertex.get(id) ?? []) {
						if (used.has(j) || merged.area >= (h * h) / 2) continue;
						if (dot(patches[j]!.n, cluster.n) < CLUSTER_COS) continue;
						used.add(j);
						queue.push(j);
						merged.pieces.push(
							...patches[j]!.pieces.map(
								(p) => ({ ...p, chart: patches[j]!.chart }) as ClusterPiece,
							),
						);
						merged.area += patches[j]!.area;
					}
		}
		out.push(merged);
	}
	return out;
}

async function clusterSmallChartsCooperative(
	patches: Provisional[],
	faces: readonly (Face | null)[],
	h: number,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<Provisional[] | null> {
	// Must select exactly the set `clusterSmallCharts` selects: patch keys are
	// shared with D1's synchronous `occurrencePatches`, so any divergence leaves
	// receiver patches without a V1 chart binding.
	const perChart = new Map<number, number[]>();
	for (let i = 0; i < patches.length; i++) {
		const list = perChart.get(patches[i]!.chart);
		if (list) list.push(i);
		else perChart.set(patches[i]!.chart, [i]);
	}
	const small = new Set<number>();
	for (const [, list] of perChart)
		if (list.length === 1 && patches[list[0]!]!.area < (h * h) / 4) small.add(list[0]!);
	if (small.size < 2) return patches;
	const byVertex = new Map<number, number[]>();
	let vops = 0;
	for (const i of small) {
		vops += 1;
		if (vops % 64 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		for (const piece of patches[i]!.pieces) {
			for (const id of faces[piece.face]!.ids) {
				let list = byVertex.get(id);
				if (!list) {
					list = [];
					byVertex.set(id, list);
				}
				list.push(i);
			}
		}
	}
	const used = new Set<number>();
	const out: Provisional[] = patches.filter((_, i) => !small.has(i));
	const sortedSmall = [...small].sort((a, b) => a - b);
	for (let si = 0; si < sortedSmall.length; si++) {
		if (si > 0 && si % 32 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const seed = sortedSmall[si]!;
		if (used.has(seed)) continue;
		used.add(seed);
		const cluster = patches[seed]!;
		const merged: Provisional = {
			...cluster,
			pieces: cluster.pieces.map((p) => ({ ...p, chart: cluster.chart }) as ClusterPiece),
			area: cluster.area,
		};
		const queue = [seed];
		let qhead = 0;
		while (qhead < queue.length && merged.area < (h * h) / 2) {
			if (
				qhead > 0 &&
				qhead % 32 === 0 &&
				clock.shouldYield() &&
				!(await clock.checkpoint(shouldStop))
			)
				return null;
			const current = queue[qhead++]!;
			for (const piece of patches[current]!.pieces)
				for (const id of faces[piece.face]!.ids)
					for (const j of byVertex.get(id) ?? []) {
						if (used.has(j) || merged.area >= (h * h) / 2) continue;
						if (dot(patches[j]!.n, cluster.n) < CLUSTER_COS) continue;
						used.add(j);
						queue.push(j);
						merged.pieces.push(
							...patches[j]!.pieces.map(
								(p) => ({ ...p, chart: patches[j]!.chart }) as ClusterPiece,
							),
						);
						merged.area += patches[j]!.area;
					}
		}
		out.push(merged);
	}
	return out;
}

function patchGeometry(
	faces: readonly (Face | null)[],
	patch: Provisional,
	frames: { frame: Frame; normal: Vec3 }[],
	sign: number,
) {
	const triangles: number[] = [];
	const normals: number[] = [];
	const owned: number[] = [];
	const areas: number[] = [];
	let centroid: Vec3 = [0, 0, 0];
	let normal: Vec3 = [0, 0, 0];
	let total = 0;
	for (const piece of patch.pieces as ClusterPiece[]) {
		const face = faces[piece.face]!;
		const { frame } = frames[piece.chart ?? patch.chart]!;
		const lift = ([s, t]: number[]): Vec3 => {
			const q = vec3(
				(k) => frame.origin[k]! + s! * frame.du * frame.u[k]! + t! * frame.dv * frame.v[k]!,
			);
			const axis = cross(frame.u, frame.v);
			const w = dot(face.n, sub(face.a, q)) / dot(face.n, axis);
			return vec3((k) => q[k]! + w * axis[k]!);
		};
		const points = piece.poly.map(lift);
		const n = scale(face.n, sign);
		for (let i = 1; i + 1 < points.length; i++) {
			const [a, b, c] = [points[0]!, points[i]!, points[i + 1]!];
			const area = Math.hypot(...cross(sub(b, a), sub(c, a))) / 2;
			if (!(area > 0)) continue;
			triangles.push(...a, ...b, ...c);
			normals.push(...n);
			owned.push(piece.face);
			areas.push(area);
			total += area;
			centroid = vec3((k) => centroid[k]! + ((a[k]! + b[k]! + c[k]!) / 3) * area);
			normal = vec3((k) => normal[k]! + n[k]! * area);
		}
	}
	let running = 0;
	return {
		area: total,
		centroid: scale(centroid, 1 / total),
		normal: unitOf(normal) ?? [0, 1, 0],
		triangles: Float64Array.from(triangles),
		normals: Float64Array.from(normals),
		faces: Int32Array.from(owned),
		cdf: Float64Array.from(areas, (a) => (running += a) / total),
	};
}

/** What a face of an occurrence holds on one side: a patch, or cells of its chart. */
export function facePatches(
	occurrence: OccurrencePatches,
	groupIndex: number,
	sourceTriangle: number,
	side: 0 | 1,
): number | FaceCells | undefined {
	const range = occurrence.ranges.findIndex((r) => r.groupIndex === groupIndex);
	if (range < 0) return undefined;
	const face = sourceTriangle - occurrence.ranges[range]!.start / 3;
	return occurrence.lookup.get(faceKey(face, range, side));
}

/** The patch a V1 hit landed on, by owned face and chart cell; `OCCLUDED` when it has none. */
export function patchOfHit(occurrence: OccurrencePatches | undefined, hit: OpticalHit): number {
	if (!occurrence || !hit.receives) return OCCLUDED;
	const side = hit.side === 'front' ? 0 : 1;
	const entry = facePatches(occurrence, hit.groupIndex, hit.sourceTriangle, side);
	if (entry === undefined) return OCCLUDED;
	if (typeof entry === 'number') return entry;
	const { frame, cells } = entry;
	const d = sub(hit.position, frame.origin);
	const s = dot(d, frame.u) / frame.du;
	const t = dot(d, frame.v) / frame.dv;
	const ix = Math.max(0, Math.min(frame.nu - 1, Math.floor(s)));
	const iy = Math.max(0, Math.min(frame.nv - 1, Math.floor(t)));
	let best = cells[2]!;
	let distance = Infinity;
	for (let i = 0; i < cells.length; i += 3) {
		const e = Math.abs(cells[i]! - ix) + Math.abs(cells[i + 1]! - iy);
		if (e < distance) {
			distance = e;
			best = cells[i + 2]!;
			if (!e) break;
		}
	}
	return best;
}
