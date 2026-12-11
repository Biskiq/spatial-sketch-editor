/**
 * Contact cuts: a patch is never a light bridge across a solid that touches it.
 *
 * A face that runs under another closed solid (a floor under a wall, a ceiling over
 * one) is continuous geometry, but its exposed parts on either side of the contact
 * face different rooms. One patch spanning both would average their light and pass
 * it through the wall. Patches whose bounds overlap the in-plane footprint of
 * another closed occurrence are probed on a LATTICE × LATTICE grid in the patch
 * plane: each lattice cell's largest clipped piece casts one ray along its normal,
 * and the cell is buried when the first hit is a closed solid's non-receiving side
 * (exchange's BURIED rule). When the exposed cells form two or more 4-connected
 * components, each becomes its own patch with the real clipped triangles; buried
 * cells are dropped. A contact thinner than about two lattice cells (h / 4) is not
 * resolved. A decision depends only on geometry within the patch bounds, so it is
 * kept until a changed box meets them.
 */
import type { Vec3 } from '../atmosphere/types';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import { clip, polygonArea, type PatchGeometry } from './patches';
import { basis, vec3 } from './random';
import type { Box } from './retention';

const LATTICE = 8;
const PAD = 1e-4;

export type ContactSplit = {
	origin: Vec3;
	u: Vec3;
	v: Vec3;
	du: number;
	dv: number;
	/** Component per lattice cell (ix · LATTICE + iy), −1 where buried or empty. */
	cells: Int32Array;
	patches: PatchGeometry[];
	probes: number;
};

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

export function patchBounds(patch: PatchGeometry): Box {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < patch.triangles.length; i += 3)
		for (let k = 0; k < 3; k++) {
			min[k] = Math.min(min[k]!, patch.triangles[i + k]!);
			max[k] = Math.max(max[k]!, patch.triangles[i + k]!);
		}
	return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}

/** Another closed occurrence overlaps the patch over an area, not only along an edge. */
export function touchesSolid(patch: PatchGeometry, solids: readonly (Box & { path: string })[]) {
	const { min, max } = patchBounds(patch);
	for (const solid of solids) {
		if (solid.path === patch.path) continue;
		let wide = 0;
		let disjoint = false;
		for (let k = 0; k < 3; k++) {
			const extent = Math.min(max[k]! + PAD, solid.max[k]!) - Math.max(min[k]! - PAD, solid.min[k]!);
			if (extent < 0) disjoint = true;
			else if (extent > 3 * PAD) wide++;
		}
		if (!disjoint && wide >= 2) return true;
	}
	return false;
}

type Piece = { triangle: number; points: Vec3[]; area: number };

function latticePieces(patch: PatchGeometry) {
	const [u, v] = basis(patch.normal);
	let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
	for (let i = 0; i < patch.triangles.length; i += 3) {
		const p = patch.triangles.subarray(i, i + 3);
		u0 = Math.min(u0, dot(p, u));
		u1 = Math.max(u1, dot(p, u));
		v0 = Math.min(v0, dot(p, v));
		v1 = Math.max(v1, dot(p, v));
	}
	const du = (u1 - u0) / LATTICE || 1;
	const dv = (v1 - v0) / LATTICE || 1;
	const origin = vec3((k) => u[k]! * u0 + v[k]! * v0);
	const cells: Piece[][] = Array.from({ length: LATTICE * LATTICE }, () => []);
	for (let t = 0; t < patch.triangles.length / 9; t++) {
		const corners = [0, 1, 2].map((c) => patch.triangles.subarray(t * 9 + c * 3, t * 9 + c * 3 + 3));
		const flat = corners.map((p) => [(dot(p, u) - u0) / du, (dot(p, v) - v0) / dv]);
		// Barycentric lift from lattice coordinates back onto the triangle.
		const [a, b, c] = flat as [number[], number[], number[]];
		const det = (b[0]! - a[0]!) * (c[1]! - a[1]!) - (c[0]! - a[0]!) * (b[1]! - a[1]!);
		if (!(Math.abs(det) > 0)) continue;
		const lift = ([s, r]: number[]): Vec3 => {
			const beta = ((s! - a[0]!) * (c[1]! - a[1]!) - (c[0]! - a[0]!) * (r! - a[1]!)) / det;
			const gamma = ((b[0]! - a[0]!) * (r! - a[1]!) - (s! - a[0]!) * (b[1]! - a[1]!)) / det;
			return vec3((k) => (1 - beta - gamma) * corners[0]![k]! + beta * corners[1]![k]! + gamma * corners[2]![k]!);
		};
		const lo = (k: number) => Math.max(0, Math.min(LATTICE - 1, Math.floor(Math.min(...flat.map((p) => p[k]!)))));
		const hi = (k: number) => Math.max(0, Math.min(LATTICE - 1, Math.floor(Math.max(...flat.map((p) => p[k]!)))));
		for (let ix = lo(0); ix <= hi(0); ix++)
			for (let iy = lo(1); iy <= hi(1); iy++) {
				const poly = clip(flat, ix === 0 ? -Infinity : ix, ix === LATTICE - 1 ? Infinity : ix + 1, iy === 0 ? -Infinity : iy, iy === LATTICE - 1 ? Infinity : iy + 1);
				const area = polygonArea(poly) * du * dv;
				if (poly.length >= 3 && area > 1e-14) cells[ix * LATTICE + iy]!.push({ triangle: t, points: poly.map(lift), area });
			}
	}
	return { origin, u, v, du, dv, cells };
}

function subPatch(parent: PatchGeometry, key: string, pieces: Piece[]): PatchGeometry {
	const triangles: number[] = [];
	const normals: number[] = [];
	const faces: number[] = [];
	const areas: number[] = [];
	let centroid: Vec3 = [0, 0, 0];
	let total = 0;
	for (const piece of pieces)
		for (let i = 1; i + 1 < piece.points.length; i++) {
			const [a, b, c] = [piece.points[0]!, piece.points[i]!, piece.points[i + 1]!];
			const e1 = vec3((k) => b[k]! - a[k]!);
			const e2 = vec3((k) => c[k]! - a[k]!);
			const area = 0.5 * Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]);
			if (!(area > 0)) continue;
			triangles.push(...a, ...b, ...c);
			normals.push(...parent.normals.subarray(piece.triangle * 3, piece.triangle * 3 + 3));
			faces.push(parent.faces[piece.triangle]!);
			areas.push(area);
			centroid = vec3((k) => centroid[k]! + ((a[k]! + b[k]! + c[k]!) / 3) * area);
			total += area;
		}
	let running = 0;
	return {
		...parent,
		key,
		area: total,
		centroid: vec3((k) => centroid[k]! / total),
		triangles: Float64Array.from(triangles),
		normals: Float64Array.from(normals),
		faces: Int32Array.from(faces),
		cdf: Float64Array.from(areas, (a) => (running += a) / total),
	};
}

/** Probe a touching patch and split it into its exposed components (null: keep it whole). */
export function contactSplit(
	scene: OpticalScene,
	patch: PatchGeometry,
	closed: (path: string) => boolean,
	offset: number,
): { split: ContactSplit | null; probes: number } {
	const lattice = latticePieces(patch);
	const exposed = new Int8Array(LATTICE * LATTICE);
	let probes = 0;
	lattice.cells.forEach((pieces, cell) => {
		if (!pieces.length) return;
		const largest = pieces.reduce((a, b) => (b.area > a.area ? b : a));
		const centre = vec3((k) => largest.points.reduce((s, p) => s + p[k]!, 0) / largest.points.length);
		const n = patch.normals.subarray(largest.triangle * 3, largest.triangle * 3 + 3);
		const direction: Vec3 = [n[0]!, n[1]!, n[2]!];
		const result = queryOpticalScene(scene, {
			kind: 'incident',
			ray: { origin: vec3((k) => centre[k]! + direction[k]! * offset), direction, mip: 0, blockBackfaces: true },
		});
		probes++;
		const hit = result.status === 'incident' && result.termination === 'surface' ? result.hit : null;
		exposed[cell] = hit && !hit.receives && closed(hit.instancePath) ? 0 : 1;
	});
	const component = new Int32Array(LATTICE * LATTICE).fill(-1);
	let count = 0;
	for (let seed = 0; seed < component.length; seed++) {
		if (!exposed[seed] || component[seed]! >= 0) continue;
		const stack = [seed];
		component[seed] = count;
		while (stack.length) {
			const cell = stack.pop()!;
			const [ix, iy] = [Math.floor(cell / LATTICE), cell % LATTICE];
			for (const [jx, jy] of [[ix - 1, iy], [ix + 1, iy], [ix, iy - 1], [ix, iy + 1]] as const) {
				if (jx < 0 || jy < 0 || jx >= LATTICE || jy >= LATTICE) continue;
				const next = jx * LATTICE + jy;
				if (exposed[next] && component[next]! < 0) {
					component[next] = count;
					stack.push(next);
				}
			}
		}
		count++;
	}
	if (count < 2) return { split: null, probes };
	const groups: Piece[][] = Array.from({ length: count }, () => []);
	const seeds = new Int32Array(count).fill(-1);
	component.forEach((c, cell) => {
		if (c < 0) return;
		groups[c]!.push(...lattice.cells[cell]!);
		if (seeds[c]! < 0) seeds[c] = cell;
	});
	const patches = groups.map((pieces, c) => subPatch(patch, `${patch.key}~${seeds[c]}`, pieces));
	const { cells: _, ...frame } = lattice;
	return { split: { ...frame, cells: component, patches, probes }, probes };
}

/** The component of a split patch that contains (or is nearest to) a hit position. */
export function componentAt(split: ContactSplit, position: Vec3): number {
	const d = vec3((k) => position[k]! - split.origin[k]!);
	const ix = Math.max(0, Math.min(LATTICE - 1, Math.floor(dot(d, split.u) / split.du)));
	const iy = Math.max(0, Math.min(LATTICE - 1, Math.floor(dot(d, split.v) / split.dv)));
	let best = -1;
	let distance = Infinity;
	for (let cell = 0; cell < split.cells.length; cell++) {
		if (split.cells[cell]! < 0) continue;
		const e = Math.abs(Math.floor(cell / LATTICE) - ix) + Math.abs((cell % LATTICE) - iy);
		if (e < distance) {
			distance = e;
			best = split.cells[cell]!;
			if (!e) break;
		}
	}
	return best;
}
