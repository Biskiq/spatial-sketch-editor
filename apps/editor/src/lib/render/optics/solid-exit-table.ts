/**
 * G3 navigation · the object-local exit table for one closed solid medium.
 *
 * The settled G3 integrator remains the authority: it traces the evaluated
 * world and refracts at every real interface. Navigation cannot afford that
 * per pixel, so this module prepares a compact, reusable description of where
 * an internal ray leaves the same closed body and what it does there.
 *
 * ## What is tabulated
 *
 * - **Entry patch**: an oriented surface cell, indexed by the outward shading
 *   normal (cube face) and the local position projected onto that face. The
 *   table is built at 4×4 cells per face and subdivides to 8×8 where the exit
 *   data changes inside a cell.
 * - **Internal direction**: a 5×5 cube-face bin of the refracted direction in
 *   the object's local frame (150 bins; the face centre is an exact bin).
 * - **Exit record**: the exit offset from the entry point, the internal path
 *   length (including TIR segments), the outward exit normal, the outgoing
 *   direction after the final refraction, the exit Fresnel transmission, and a
 *   packed branch/validity word. Stored normals and outgoing directions use
 *   octahedral encoding; direction selection uses the cube-face grid.
 *
 * The table is geometry-only. It depends on the local mesh and the medium's
 * index, never on the camera, the sky, the room or the occurrence transform.
 * Identical occurrences therefore share one table, and moving or rotating an
 * occurrence only changes the shader's model matrix.
 *
 * ## Authority and approximation
 *
 * Exit refraction and TIR use the same `sampleDielectric` implementation as
 * the settled G3 vertex. The table is sampled with nearest direction bins and
 * branch-aware patch cells; it never interpolates across a branch. A cell that
 * cannot be represented (no exit, a front-face hit, an over-long TIR chain) is
 * marked invalid and the renderer falls back explicitly.
 */
import { sampleDielectric } from '@portfolio/project-model/materials';
import type { Vec3 } from '../atmosphere/types';
import { tangentFrame } from '../emitters/sampling';
import { toLocal, toWorld } from '../transport/context';
import { mediumIndex, type SolidMedium } from '../optical/solid-medium';

/** Direction bins per cube face. 5×5 = 25 per face, 150 total; the face centre is a bin. */
export const SOLID_EXIT_DIRECTION_FACE_RES = 5;
/** Total direction bins: six cube faces. */
export const SOLID_EXIT_DIRECTION_COUNT = 6 * SOLID_EXIT_DIRECTION_FACE_RES ** 2;
/** Lookup cells per cube face. The adaptive leaves are 4×4 or 8×8. */
export const SOLID_EXIT_LOOKUP_RES = 8;
/** Base quadtree depth: 2 → 4×4 cells per face. */
export const SOLID_EXIT_BASE_DEPTH = 2;
/** Maximum quadtree depth: 3 → 8×8 cells per face. */
export const SOLID_EXIT_MAX_DEPTH = 3;
/** Internal TIR bounces represented before the cell is refused. */
export const SOLID_EXIT_MAX_TIR = 4;
/** RGBA texels per (patch, direction) cell. */
export const SOLID_EXIT_TEXELS = 3;
/** Hard cap on adaptive patches: 6 faces × 8×8. */
export const SOLID_EXIT_MAX_PATCHES = 6 * 4 ** SOLID_EXIT_MAX_DEPTH;

export type SolidExitSample = {
	/** Local entry point on the surface. */
	readonly point: Vec3;
	/** Outward shading normal at the entry. */
	readonly normal: Vec3;
	/** Triangle area, used to weight the representative entry. */
	readonly area: number;
};

export type SolidExitCastHit = {
	readonly distance: number;
	readonly point: Vec3;
	/** Outward geometric normal of the hit triangle. */
	readonly geometricNormal: Vec3;
	/** Outward shading normal at the hit (interpolated vertex normal). */
	readonly shadingNormal: Vec3;
	/** Original triangle index, used as the branch identity. */
	readonly triangle: number;
};

export type SolidExitCast = (
	origin: Vec3,
	direction: Vec3,
	maxDistance: number,
) => SolidExitCastHit | null;

export type SolidExitTableInput = {
	readonly mesh: string;
	readonly medium: SolidMedium;
	readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
	readonly samples: readonly SolidExitSample[];
	readonly cast: SolidExitCast;
};

export type SolidExitTableStats = {
	readonly samples: number;
	readonly patches: number;
	readonly subdivisions: number;
	readonly invalid: number;
	readonly tir: number;
	readonly maxTir: number;
	readonly milliseconds: number;
};

export type SolidExitTable = {
	/** `mesh|medium` identity; the same key shares one table. */
	readonly key: string;
	readonly mesh: string;
	readonly medium: string;
	readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
	readonly center: Vec3;
	readonly half: Vec3;
	readonly patchCount: number;
	readonly patchRes: number;
	readonly directionFaceRes: number;
	readonly directionCount: number;
	/** `6 × patchRes × patchRes` R8 patch ids, row-major per face. */
	readonly lookup: Uint8Array;
	/** `patchCount × 3 × directionRes²` RGBA32F texels. */
	readonly table: Float32Array;
	readonly bytes: number;
	readonly labels: readonly string[];
	readonly stats: SolidExitTableStats;
};

type Cell = {
	readonly offset: Vec3;
	readonly distance: number;
	readonly normal: Vec3;
	readonly direction: Vec3;
	readonly transmission: Vec3;
	readonly meta: number;
	readonly valid: boolean;
	readonly branch: number;
	readonly tir: number;
};

type Patch = {
	readonly id: number;
	readonly face: number;
	readonly x: number;
	readonly y: number;
	readonly depth: number;
	readonly cell: readonly Cell[];
};

const ZERO: Vec3 = [0, 0, 0];
const ONE: Vec3 = [1, 1, 1];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: Vec3): Vec3 | null => {
	const l = length(a);
	return l > 0 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : null;
};
const reflect = (d: Vec3, n: Vec3): Vec3 => sub(d, mul(n, 2 * dot(d, n)));

/** The exact unpolarized Fresnel reflectance for a dielectric interface. */
export function fresnelDielectric(cosI: number, n1: number, n2: number): number {
	const sinT2 = (n1 / n2) ** 2 * (1 - cosI * cosI);
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
	const rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
	return (rs * rs + rp * rp) / 2;
}

/** Octahedral direction encoding, matching the shader's `octUv`. */
export function octEncode(d: Vec3): [number, number] {
	const l1 = Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]);
	if (!(l1 > 0)) return [0.5, 0.5];
	let x = d[0] / l1;
	let y = d[1] / l1;
	if (d[2] < 0) {
		const sx = x >= 0 ? 1 : -1;
		const sy = y >= 0 ? 1 : -1;
		const fx = (1 - Math.abs(y)) * sx;
		const fy = (1 - Math.abs(x)) * sy;
		x = fx;
		y = fy;
	}
	return [x * 0.5 + 0.5, y * 0.5 + 0.5];
}

/** Octahedral direction decoding, matching the shader's `octDecode`. */
export function octDecode(u: number, v: number): Vec3 {
	let x = u * 2 - 1;
	let y = v * 2 - 1;
	const z = 1 - Math.abs(x) - Math.abs(y);
	if (z < 0) {
		const sx = x >= 0 ? 1 : -1;
		const sy = y >= 0 ? 1 : -1;
		const fx = (1 - Math.abs(y)) * sx;
		const fy = (1 - Math.abs(x)) * sy;
		x = fx;
		y = fy;
	}
	return normalize([x, y, z]) ?? [0, 0, 1];
}

/**
 * The cube face and face-local UV of a direction. The face is the dominant
 * axis, so an axis-aligned direction (straight through a slab) is the exact
 * centre of a face cell rather than a singular octahedral corner.
 */
export function cubeDirection(d: Vec3): { face: number; u: number; v: number } {
	const ax = Math.abs(d[0]);
	const ay = Math.abs(d[1]);
	const az = Math.abs(d[2]);
	const sx = d[0] >= 0 ? 1 : -1;
	const sy = d[1] >= 0 ? 1 : -1;
	const sz = d[2] >= 0 ? 1 : -1;
	let face: number;
	let u: number;
	let v: number;
	if (ax >= ay && ax >= az) {
		face = sx > 0 ? 0 : 1;
		u = d[2] * sx;
		v = d[1];
	} else if (ay >= az) {
		face = sy > 0 ? 2 : 3;
		u = d[0];
		v = -d[2] * sy;
	} else {
		face = sz > 0 ? 4 : 5;
		u = -d[0] * sz;
		v = d[1];
	}
	return {
		face,
		u: Math.min(1, Math.max(0, u * 0.5 + 0.5)),
		v: Math.min(1, Math.max(0, v * 0.5 + 0.5)),
	};
}

/** The inverse of {@link cubeDirection} at a face-local UV. */
export function cubeDirectionDecode(face: number, u: number, v: number): Vec3 {
	const x = u * 2 - 1;
	const y = v * 2 - 1;
	switch (face) {
		case 0:
			return normalize([1, y, x]) ?? [1, 0, 0];
		case 1:
			return normalize([-1, y, -x]) ?? [-1, 0, 0];
		case 2:
			return normalize([x, 1, -y]) ?? [0, 1, 0];
		case 3:
			return normalize([x, -1, y]) ?? [0, -1, 0];
		case 4:
			return normalize([-x, y, 1]) ?? [0, 0, 1];
		default:
			return normalize([x, y, -1]) ?? [0, 0, -1];
	}
}

/**
 * The cube face and face-local UV of a point, selected by its outward normal.
 * The projection is the position relative to the bounds centre on the face
 * plane, so a flat face keeps its position variation instead of collapsing to
 * one normal-only cell.
 */
export function cubeFaceUV(
	point: Vec3,
	normal: Vec3,
	center: Vec3,
	half: Vec3,
): { face: number; u: number; v: number } {
	const ax = Math.abs(normal[0]);
	const ay = Math.abs(normal[1]);
	const az = Math.abs(normal[2]);
	const rel = sub(point, center);
	const sx = normal[0] >= 0 ? 1 : -1;
	const sy = normal[1] >= 0 ? 1 : -1;
	const sz = normal[2] >= 0 ? 1 : -1;
	const hx = Math.max(1e-9, half[0]);
	const hy = Math.max(1e-9, half[1]);
	const hz = Math.max(1e-9, half[2]);
	let face: number;
	let u: number;
	let v: number;
	if (ax >= ay && ax >= az) {
		face = sx > 0 ? 0 : 1;
		u = (rel[2] / hz) * sx;
		v = rel[1] / hy;
	} else if (ay >= az) {
		face = sy > 0 ? 2 : 3;
		u = rel[0] / hx;
		v = (-rel[2] / hz) * sy;
	} else {
		face = sz > 0 ? 4 : 5;
		u = (-rel[0] / hx) * sz;
		v = rel[1] / hy;
	}
	return {
		face,
		u: Math.min(1, Math.max(0, u * 0.5 + 0.5)),
		v: Math.min(1, Math.max(0, v * 0.5 + 0.5)),
	};
}

function representative(samples: readonly SolidExitSample[]): {
	point: Vec3;
	normal: Vec3;
} | null {
	let area = 0;
	let point: Vec3 = ZERO;
	let normal: Vec3 = ZERO;
	for (const sample of samples) {
		const w = Math.max(0, sample.area);
		area += w;
		point = add(point, mul(sample.point, w));
		normal = add(normal, mul(sample.normal, w));
	}
	if (!(area > 0)) return null;
	const n = normalize(normal);
	if (n === null) return null;
	return { point: mul(point, 1 / area), normal: n };
}

function cellAt(
	entry: Vec3,
	normal: Vec3,
	direction: Vec3,
	medium: SolidMedium,
	ior: number,
	cast: SolidExitCast,
	eps: number,
	maxDistance: number,
): Cell {
	const invalid = (): Cell => ({
		offset: ZERO,
		distance: 0,
		normal: ZERO,
		direction: ZERO,
		transmission: ZERO,
		meta: 0,
		valid: false,
		branch: 0,
		tir: 0,
	});
	let d = direction;
	// Start just inside the body along the internal ray. Offsetting along the
	// outward normal would put a front-face entry outside the closed body.
	let origin = add(entry, mul(d, eps));
	let travelled = 0;
	let transmission: Vec3 = ONE;
	let tir = 0;
	for (let bounce = 0; bounce <= SOLID_EXIT_MAX_TIR; bounce += 1) {
		const hit = cast(origin, d, maxDistance);
		if (hit === null) return invalid();
		if (!(hit.distance > 0) || !Number.isFinite(hit.distance)) return invalid();
		// The cast starts `eps` inside the body; include that first offset so the
		// stored length is the physical entry-to-exit path, not the shortened ray.
		travelled += hit.distance + eps;
		// From inside, the first boundary is an exit: the outward geometric
		// normal and the ray point the same way. A front-face hit means the ray
		// left the body (or the body is open); the table must not guess.
		if (dot(hit.geometricNormal, d) <= 0) return invalid();
		const outward = normalize(hit.shadingNormal) ?? normalize(hit.geometricNormal);
		if (outward === null) return invalid();
		const exitNormal = dot(outward, hit.geometricNormal) < 0 ? mul(outward, -1) : outward;
		const inward = mul(exitNormal, -1);
		const [tx, bx] = tangentFrame(inward);
		// `d` is the incident direction inside the solid. G3's dielectric
		// authority takes the direction toward the viewer and returns the
		// incident direction, so pass the incident direction and the inside-to-
		// outside index ratio to recover the refracted outgoing direction.
		const incidentL = toLocal(d, tx, bx, inward);
		const sample = sampleDielectric(
			{ eta: ior, roughness: 0 },
			incidentL,
			1,
			0.5,
			0.5,
			'radiance',
		);
		if (sample === null || sample.event === 'reflection') {
			tir += 1;
			if (tir > SOLID_EXIT_MAX_TIR) return invalid();
			const reflected = normalize(reflect(d, exitNormal));
			if (reflected === null) return invalid();
			d = reflected;
			origin = add(hit.point, mul(d, eps));
			continue;
		}
		const cosI = Math.max(0, Math.min(1, dot(d, exitNormal)));
		const exitFresnel = fresnelDielectric(cosI, ior, 1);
		transmission = mul(transmission, 1 - exitFresnel);
		const outgoing = normalize(toWorld(sample.wi, tx, bx, inward));
		if (outgoing === null) return invalid();
		const branch = Math.max(0, Math.min(65535, hit.triangle));
		const interfaces = Math.min(15, 2 + tir);
		const meta = 1 + tir * 2 + interfaces * 16 + branch * 256;
		return {
			offset: sub(hit.point, entry),
			distance: travelled,
			normal: exitNormal,
			direction: outgoing,
			transmission,
			meta,
			valid: true,
			branch,
			tir,
		};
	}
	return invalid();
}

function differs(a: Cell, b: Cell, size: number): boolean {
	if (a.valid !== b.valid) return true;
	if (!a.valid) return false;
	if (a.branch !== b.branch) return true;
	if (length(sub(a.offset, b.offset)) > 0.02 * size) return true;
	if (Math.abs(a.distance - b.distance) > 0.02 * size) return true;
	if (dot(a.normal, b.normal) < 0.95) return true;
	return false;
}

const PROBE_DIRECTIONS: readonly Vec3[] = (() => {
	const out: Vec3[] = [];
	for (let face = 0; face < 6; face += 1) out.push(cubeDirectionDecode(face, 0.5, 0.5));
	out.push(cubeDirectionDecode(0, 0.5, 0.5), cubeDirectionDecode(5, 0.5, 0.5));
	return out;
})();

/**
 * Build one table. The caller supplies the local surface samples and a local
 * ray cast; the worker supplies a BVH-backed cast, tests a brute-force one.
 */
export function buildSolidExitTable(input: SolidExitTableInput): SolidExitTable | null {
	const started = performance.now();
	const { bounds, medium, cast } = input;
	const center: Vec3 = [
		(bounds.min[0] + bounds.max[0]) / 2,
		(bounds.min[1] + bounds.max[1]) / 2,
		(bounds.min[2] + bounds.max[2]) / 2,
	];
	const half: Vec3 = [
		Math.max(1e-9, (bounds.max[0] - bounds.min[0]) / 2),
		Math.max(1e-9, (bounds.max[1] - bounds.min[1]) / 2),
		Math.max(1e-9, (bounds.max[2] - bounds.min[2]) / 2),
	];
	const size = Math.max(1e-6, length(sub(bounds.max, bounds.min)));
	const eps = Math.max(1e-6, size * 1e-5);
	const maxDistance = size * 4;
	const ior = mediumIndex(medium);
	const samples = input.samples.filter(
		(sample) =>
			Number.isFinite(sample.area) &&
			sample.area > 0 &&
			sample.point.every(Number.isFinite) &&
			sample.normal.every(Number.isFinite) &&
			length(sample.normal) > 0,
	);
	if (samples.length === 0) return null;

	// Bucket every sample into the 8×8 lookup grid of its normal-selected face.
	const buckets: SolidExitSample[][][] = Array.from({ length: 6 }, () =>
		Array.from({ length: SOLID_EXIT_LOOKUP_RES ** 2 }, () => []),
	);
	for (const sample of samples) {
		const { face, u, v } = cubeFaceUV(sample.point, sample.normal, center, half);
		const x = Math.min(SOLID_EXIT_LOOKUP_RES - 1, Math.floor(u * SOLID_EXIT_LOOKUP_RES));
		const y = Math.min(SOLID_EXIT_LOOKUP_RES - 1, Math.floor(v * SOLID_EXIT_LOOKUP_RES));
		buckets[face]![y * SOLID_EXIT_LOOKUP_RES + x]!.push(sample);
	}

	const patches: Patch[] = [];
	let subdivisions = 0;
	let invalid = 0;
	let tirCells = 0;
	let maxTir = 0;

	const gather = (face: number, x: number, y: number, span: number): SolidExitSample[] => {
		const out: SolidExitSample[] = [];
		for (let dy = 0; dy < span; dy += 1)
			for (let dx = 0; dx < span; dx += 1) {
				const cell = buckets[face]![(y + dy) * SOLID_EXIT_LOOKUP_RES + (x + dx)];
				if (cell !== undefined) out.push(...cell);
			}
		return out;
	};

	const buildCell = (face: number, x: number, y: number, depth: number): void => {
		const span = 2 ** (SOLID_EXIT_MAX_DEPTH - depth);
		const cellSamples = gather(face, x, y, span);
		if (cellSamples.length === 0) return;
		const rep = representative(cellSamples);
		if (rep === null) return;
		if (depth < SOLID_EXIT_MAX_DEPTH) {
			const probes = PROBE_DIRECTIONS.map((d) =>
				cellAt(rep.point, rep.normal, d, medium, ior, cast, eps, maxDistance),
			);
			const picks = [
				0,
				Math.floor(cellSamples.length / 3),
				Math.floor((2 * cellSamples.length) / 3),
				cellSamples.length - 1,
			];
			let subdivide = false;
			for (const index of new Set(picks)) {
				const sample = cellSamples[index]!;
				if (dot(sample.normal, rep.normal) < 0.95) {
					subdivide = true;
					break;
				}
				for (let i = 0; i < PROBE_DIRECTIONS.length; i += 1) {
					const other = cellAt(
						sample.point,
						sample.normal,
						PROBE_DIRECTIONS[i]!,
						medium,
						ior,
						cast,
						eps,
						maxDistance,
					);
					if (differs(probes[i]!, other, size)) {
						subdivide = true;
						break;
					}
				}
				if (subdivide) break;
			}
			if (subdivide) {
				subdivisions += 1;
				const halfSpan = span / 2;
				buildCell(face, x, y, depth + 1);
				buildCell(face, x + halfSpan, y, depth + 1);
				buildCell(face, x, y + halfSpan, depth + 1);
				buildCell(face, x + halfSpan, y + halfSpan, depth + 1);
				return;
			}
		}
		const cells: Cell[] = [];
		for (let face = 0; face < 6; face += 1)
			for (let iy = 0; iy < SOLID_EXIT_DIRECTION_FACE_RES; iy += 1)
				for (let ix = 0; ix < SOLID_EXIT_DIRECTION_FACE_RES; ix += 1) {
					const d = cubeDirectionDecode(
						face,
						(ix + 0.5) / SOLID_EXIT_DIRECTION_FACE_RES,
						(iy + 0.5) / SOLID_EXIT_DIRECTION_FACE_RES,
					);
					const cell = cellAt(rep.point, rep.normal, d, medium, ior, cast, eps, maxDistance);
					if (!cell.valid) invalid += 1;
					if (cell.tir > 0) {
						tirCells += 1;
						maxTir = Math.max(maxTir, cell.tir);
					}
					cells.push(cell);
				}
		patches.push({ face, x, y, depth, cell: cells, id: patches.length });
	};

	const baseSpan = 2 ** (SOLID_EXIT_MAX_DEPTH - SOLID_EXIT_BASE_DEPTH);
	for (let face = 0; face < 6; face += 1)
		for (let y = 0; y < SOLID_EXIT_LOOKUP_RES; y += baseSpan)
			for (let x = 0; x < SOLID_EXIT_LOOKUP_RES; x += baseSpan)
				buildCell(face, x, y, SOLID_EXIT_BASE_DEPTH);

	if (patches.length === 0 || patches.length > SOLID_EXIT_MAX_PATCHES) return null;

	// Every face must have at least one patch. A face with no samples would
	// otherwise read patch 0 from another face and invent an exit.
	const facePatches: Patch[][] = Array.from({ length: 6 }, () => []);
	for (const patch of patches) facePatches[patch.face]!.push(patch);
	for (const list of facePatches) if (list.length === 0) return null;

	const lookup = new Uint8Array(6 * SOLID_EXIT_LOOKUP_RES ** 2).fill(255);
	const width = patches.length * SOLID_EXIT_TEXELS;
	const height = SOLID_EXIT_DIRECTION_COUNT;
	const table = new Float32Array(width * height * 4);
	patches.forEach((patch) => {
		const span = 2 ** (SOLID_EXIT_MAX_DEPTH - patch.depth);
		for (let dy = 0; dy < span; dy += 1)
			for (let dx = 0; dx < span; dx += 1) {
				const lx = patch.x + dx;
				const ly = patch.y + dy;
				if (lx >= SOLID_EXIT_LOOKUP_RES || ly >= SOLID_EXIT_LOOKUP_RES) continue;
				lookup[patch.face * SOLID_EXIT_LOOKUP_RES ** 2 + ly * SOLID_EXIT_LOOKUP_RES + lx] =
					patch.id;
			}
		for (let d = 0; d < height; d += 1) {
			const cell = patch.cell[d]!;
			const normal = octEncode(cell.normal);
			const direction = octEncode(cell.direction);
			const base = (d * width + patch.id * SOLID_EXIT_TEXELS) * 4;
			table[base] = cell.offset[0];
			table[base + 1] = cell.offset[1];
			table[base + 2] = cell.offset[2];
			table[base + 3] = cell.distance;
			table[base + 4] = normal[0];
			table[base + 5] = normal[1];
			table[base + 6] = direction[0];
			table[base + 7] = direction[1];
			table[base + 8] = cell.transmission[0];
			table[base + 9] = cell.transmission[1];
			table[base + 10] = cell.transmission[2];
			table[base + 11] = cell.meta;
		}
	});

	// Fill uncovered lookup cells with the nearest patch on the same face. A
	// flat face is exact; a curved face gets a piecewise-constant exit, which
	// the adaptive subdivision has already bounded.
	for (let face = 0; face < 6; face += 1) {
		const list = facePatches[face]!;
		for (let ly = 0; ly < SOLID_EXIT_LOOKUP_RES; ly += 1)
			for (let lx = 0; lx < SOLID_EXIT_LOOKUP_RES; lx += 1) {
				const index = face * SOLID_EXIT_LOOKUP_RES ** 2 + ly * SOLID_EXIT_LOOKUP_RES + lx;
				if (lookup[index] !== 255) continue;
				let best = list[0]!;
				let bestDistance = Infinity;
				for (const patch of list) {
					const span = 2 ** (SOLID_EXIT_MAX_DEPTH - patch.depth);
					const dx = patch.x + span / 2 - (lx + 0.5);
					const dy = patch.y + span / 2 - (ly + 0.5);
					const distance = dx * dx + dy * dy;
					if (distance < bestDistance) {
						bestDistance = distance;
						best = patch;
					}
				}
				lookup[index] = best.id;
			}
	}

	const labels = [
		'solid-navigation-table',
		'solid-navigation-adaptive',
		'solid-navigation-cube-directions',
	];
	if (subdivisions > 0) labels.push('solid-navigation-subdivided');
	if (tirCells > 0) labels.push('solid-navigation-tir-chain');
	if (medium.roughness > 0) labels.push('solid-navigation-rough-approximate');
	if (medium.refraction.kind === 'cauchy') labels.push('solid-navigation-dispersion-approximate');
	return {
		key: `${input.mesh}|${medium.key}`,
		mesh: input.mesh,
		medium: medium.key,
		bounds,
		center,
		half,
		patchCount: patches.length,
		patchRes: SOLID_EXIT_LOOKUP_RES,
		directionFaceRes: SOLID_EXIT_DIRECTION_FACE_RES,
		directionCount: SOLID_EXIT_DIRECTION_COUNT,
		lookup,
		table,
		bytes: lookup.byteLength + table.byteLength,
		labels,
		stats: {
			samples: samples.length,
			patches: patches.length,
			subdivisions,
			invalid,
			tir: tirCells,
			maxTir,
			milliseconds: performance.now() - started,
		},
	};
}
