/**
 * G3 navigation · the object-local exit table for one closed solid medium.
 *
 * The settled G3 integrator remains the authority: it traces the evaluated
 * world and refracts at every real interface. Navigation cannot afford that
 * per pixel, so this module prepares a compact, reusable description of where
 * an internal ray leaves the same closed body and what it does there.
 *
 * ## Representation
 *
 * - **Surface samples** are real points on the captured triangles: each
 *   triangle is clipped against the 8×8 cube-face lookup grid and sampled
 *   with area weights. Lookup cells with no surface sample are refused (the
 *   lookup holds −1); a neighbouring patch is never borrowed without coverage.
 * - **Entry patch**: an adaptive quadtree over the 8×8 lookup grid (base 4×4,
 *   maximum 8×8). The representative entry is the actual sample nearest the
 *   area-weighted centroid, so it never leaves the surface. Every published
 *   node is validated against every surface sample in its patch.
 * - **Direction nodes**: a 6×6 grid of cube-face directions per face (216
 *   nodes). Axis-aligned directions lie at interval centres. Between nodes the
 *   shader bilinearly blends the affine-evaluated offset, outward exit normal,
 *   path length and TIR exit direction inside a validated interpolation
 *   interval. Interpolation is allowed only when all four nodes are valid,
 *   share TIR count and smooth branch, and the interval's support flag passed
 *   validation. Otherwise the query is refused explicitly.
 * - **Affine entry model**: each node stores the offset and seam-free tangent
 *   normal gradients with respect to the two patch-face coordinates. The
 *   last table row stores each patch's real surface representative position.
 *   Validation bounds the residual over every surface sample in the patch.
 * - **Exit record** per (patch, direction node), five RGBA32F texels: local
 *   exit offset + internal path length; outward exit normal + final internal
 *   exit direction (octahedral, outgoing Snell direction and Fresnel are
 *   derived analytically); offset and tangent-normal gradients; validity/TIR
 *   flags and a smooth-branch tag.
 * - **Lookup** is a single 32-bit float per cell (`patchRes` wide,
 *   `6 × patchRes` high, row-major by face), so patch identifiers 0–383 and the
 *   −1 refusal sentinel are exact. The shader reads texel
 *   `(ix, face * patchRes + iy)`.
 * - **Support** is one R8 texel per (patch, face, direction interval), loaded
 *   at `(patch, face * intervals² + iy * intervals + ix)`.
 *
 * ## Optics
 *
 * The exit refraction uses the settled G3 `sampleDielectric` authority with
 * the G3 local frame: +z is the arrival-side (inward) normal, `wo = −d` is the
 * direction away from the exit interface back into the solid, and
 * `eta = n_outside / n_inside = 1 / ior` for a solid in air. The transmitted
 * `wi` is the outgoing direction, on the −z (outside) side. TIR reflects about
 * the outward exit normal. This matches G3's `dielectricVertex` (which uses
 * the arrival-side normal and `eta = outer / inner` when exiting).
 *
 * ## Bounds and refusal
 *
 * Adaptive cells split while any probe or full validation exceeds tolerance.
 * At maximum depth a failing direction node is marked invalid and a failing
 * interpolation interval loses its support flag; the table never publishes an
 * unresolved maximum-depth approximation. Every sample/direction validation
 * query is counted (`stats.validationCasts`), and the builder is a generator
 * that yields at bounded cast counts for cooperative worker cancellation.
 */
import { sampleDielectric } from '@portfolio/project-model/materials';
import type { Vec3 } from '../atmosphere/types';
import { tangentFrame } from '../emitters/sampling';
import { toLocal, toWorld } from '../transport/context';
import { mediumIndex, type SolidMedium } from '../optical/solid-medium';

/** Direction nodes per cube face edge. 6×6 nodes = 216 per table; axis centres lie inside an interval. */
export const SOLID_EXIT_DIRECTION_FACE_RES = 6;
/** Total direction nodes: six cube faces. */
export const SOLID_EXIT_DIRECTION_COUNT = 6 * SOLID_EXIT_DIRECTION_FACE_RES ** 2;
/** Interpolation intervals per cube face edge (nodes − 1). */
export const SOLID_EXIT_DIRECTION_INTERVALS = SOLID_EXIT_DIRECTION_FACE_RES - 1;
/** Interpolation intervals per cube face. */
export const SOLID_EXIT_INTERVALS_PER_FACE = SOLID_EXIT_DIRECTION_INTERVALS ** 2;
/** Lookup cells per cube face edge. The adaptive leaves are 4×4 or 8×8. */
export const SOLID_EXIT_LOOKUP_RES = 8;
/** Base quadtree depth: 2 → 4×4 cells per face. */
export const SOLID_EXIT_BASE_DEPTH = 2;
/** Maximum quadtree depth: 3 → 8×8 cells per face. */
export const SOLID_EXIT_MAX_DEPTH = 3;
/** Internal TIR bounces represented before the cell is refused. */
export const SOLID_EXIT_MAX_TIR = 4;
/** RGBA texels per (patch, direction) node. */
export const SOLID_EXIT_TEXELS = 5;
/** Hard cap on adaptive patches: 6 faces × 8×8. */
export const SOLID_EXIT_MAX_PATCHES = 6 * 4 ** SOLID_EXIT_MAX_DEPTH;
/** Lookup sentinel for an uncovered/refused cell. Exact in R32F. */
export const SOLID_EXIT_LOOKUP_SENTINEL = -1;
/** Casts between cooperative generator yields. */
export const SOLID_EXIT_WORK_UNIT = 256;
/** Upper bound on casts for one table before the build is refused. */
export const SOLID_EXIT_MAX_CASTS = 12_000_000;

/**
 * Validation/adoption tolerances. Offsets and distances are relative to the
 * local bounding-box diagonal; directions are compared by dot product; exit
 * transmission is an absolute scalar tolerance.
 */
export const SOLID_EXIT_TOLERANCE = {
	offset: 0.03,
	distance: 0.03,
	normalDot: 0.995,
	directionDot: 0.995,
	transmission: 0.015,
} as const;

export type SolidExitTriangle = {
	readonly a: Vec3;
	readonly b: Vec3;
	readonly c: Vec3;
	readonly na: Vec3;
	readonly nb: Vec3;
	readonly nc: Vec3;
};

export type SolidExitCastHit = {
	readonly distance: number;
	readonly point: Vec3;
	/** Outward geometric normal of the hit triangle. */
	readonly geometricNormal: Vec3;
	/** Outward shading normal at the hit (interpolated vertex normal). */
	readonly shadingNormal: Vec3;
	/** Index into `SolidExitTableInput.triangles`, used as the branch source. */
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
	readonly materialIndices?: readonly number[];
	readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
	readonly triangles: readonly SolidExitTriangle[];
	readonly cast: SolidExitCast;
	/** V1's accepted exact surface; nothing is fitted to the triangles when present. */
	readonly analytic?: SolidAnalyticSphere;
};

export type SolidExitTableStats = {
	readonly triangles: number;
	readonly samples: number;
	readonly branches: number;
	readonly patches: number;
	readonly subdivisions: number;
	readonly discardedPatches: number;
	readonly maxDepth: number;
	readonly refusedNodes: number;
	readonly refusedIntervals: number;
	readonly invalidCells: number;
	readonly validationCasts: number;
	readonly casts: number;
	readonly scratchBytes: number;
	readonly milliseconds: number;
};

export type SolidExitTable = {
	/** `mesh|materialIndices|medium` identity; the same key shares one table. */
	readonly key: string;
	readonly mesh: string;
	readonly medium: string;
	readonly materialIndices: readonly number[];
	readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
	readonly center: Vec3;
	readonly half: Vec3;
	/** Refractive index used to verify the recovered exit Fresnel term. */
	readonly ior: number;
	/**
	 * Analytic convex-sphere descriptor, when captured geometry was validated
	 * against the analytic sphere within tolerance. No lookup/support/records
	 * are allocated in that case; the CPU sampler and shader use exact sphere
	 * intersections. TIR inside an ideal sphere is trapped forever and is
	 * refused explicitly.
	 */
	readonly analytic?: SolidAnalyticSphere;
	readonly patchCount: number;
	readonly patchRes: number;
	readonly directionFaceRes: number;
	readonly directionCount: number;
	/** `patchRes × (6 * patchRes)` R32F patch ids; −1 refuses a cell. */
	readonly lookup: Float32Array;
	/** `patchCount × (6 * intervals²)` R8 interval support flags. */
	readonly support: Uint8Array;
	/** `(patchCount * 5) × (directionCount + 1)` RGBA32F records; the last row holds patch representatives. */
	readonly table: Float32Array;
	/** `patchCount × 3` entry representative positions (mirrors the table's metadata row). */
	readonly patchReps: Float32Array;
	/** Exact CPU table arrays: lookup + support + records. */
	readonly cpuBytes: number;
	/** Estimated GPU texture allocation (same formats as the CPU arrays). */
	readonly gpuBytes: number;
	/** CPU + GPU resident bytes, the quantity the Canvas cache budgets. */
	readonly bytes: number;
	/** Logical worker scratch estimate used while building this table. */
	readonly scratchBytes: number;
	/** Exact buffer bytes transferred worker → main thread. */
	readonly transferBytes: number;
	readonly labels: readonly string[];
	readonly stats: SolidExitTableStats;
};

export type SolidExitLookupRecord = {
	readonly valid: boolean;
	readonly offset: Vec3;
	readonly distance: number;
	readonly normal: Vec3;
	readonly direction: Vec3;
	readonly transmission: number;
	readonly tir: number;
	readonly branch: number;
	readonly interpolated: boolean;
	readonly patch: number;
	readonly cellX: number;
	readonly cellY: number;
};

export type SolidAnalyticSphere = {
	readonly kind: 'sphere';
	readonly center: Vec3;
	readonly radius: number;
};

type Cell = {
	readonly offset: Vec3;
	/** First-order change of offset per unit patch-face coordinate A. */
	readonly offsetA: Vec3;
	/** First-order change of offset per unit patch-face coordinate B. */
	readonly offsetB: Vec3;
	readonly distance: number;
	/** Outward exit normal. */
	readonly normal: Vec3;
	/** First-order change of octahedral normal U per unit A/B. */
	readonly normalDUA: number;
	readonly normalDUB: number;
	readonly normalDVA: number;
	readonly normalDVB: number;
	/** Final internal incident direction at the exit interface (unit, traveling outward). */
	readonly internal: Vec3;
	/** Outgoing refracted direction, derived from internal + normal + ior. */
	readonly direction: Vec3;
	readonly transmission: number;
	readonly valid: boolean;
	readonly tir: number;
	readonly branch: number;
};

type Leaf = {
	readonly face: number;
	readonly x: number;
	readonly y: number;
	readonly depth: number;
	readonly rep: Vec3;
	readonly cells: Cell[];
	readonly support: Uint8Array;
};

const ZERO: Vec3 = [0, 0, 0];
const UP: Vec3 = [0, 0, 1];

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
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Seam-free tangent basis used for affine normal interpolation (mirrored in the shader). */
function normalBasis(n: Vec3): [Vec3, Vec3] {
	const up: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
	const t = normalize(cross(up, n)) ?? [1, 0, 0];
	const b = cross(n, t);
	return [t, b];
}

/** Exact unpolarised Fresnel reflectance for a dielectric interface (n1 incident). */
export function fresnelDielectric(cosI: number, n1: number, n2: number): number {
	const sinT2 = (n1 / n2) ** 2 * (1 - cosI * cosI);
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
	const rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
	return (rs * rs + rp * rp) / 2;
}

/** Octahedral direction encoding, matching the shader's `octDecode`. */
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

/** Octahedral direction decoding, matching the shader's `octEncode`. */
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
	return normalize([x, y, z]) ?? UP;
}

/**
 * The cube face and face-local UV of a direction, using dominant-axis
 * normalization so the decode `cubeDirectionDecode(face, u, v)` is its exact
 * inverse. Axis-aligned directions are exact face centres.
 */
export function cubeDirection(d: Vec3): { face: number; u: number; v: number } {
	const ax = Math.abs(d[0]);
	const ay = Math.abs(d[1]);
	const az = Math.abs(d[2]);
	let face: number;
	let x: number;
	let y: number;
	if (ax >= ay && ax >= az) {
		face = d[0] >= 0 ? 0 : 1;
		x = ax > 0 ? d[2] / d[0] : 0;
		y = ax > 0 ? d[1] / ax : 0;
	} else if (ay >= az) {
		face = d[1] >= 0 ? 2 : 3;
		x = ay > 0 ? d[0] / ay : 0;
		y = ay > 0 ? -d[2] / d[1] : 0;
	} else {
		face = d[2] >= 0 ? 4 : 5;
		x = az > 0 ? -d[0] / d[2] : 0;
		y = az > 0 ? d[1] / az : 0;
	}
	return { face, u: clamp01(x * 0.5 + 0.5), v: clamp01(y * 0.5 + 0.5) };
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

/** Cube face and face-local UV of a point, selected by its outward normal. */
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
	const hx = Math.max(1e-9, half[0]);
	const hy = Math.max(1e-9, half[1]);
	const hz = Math.max(1e-9, half[2]);
	let face: number;
	let u: number;
	let v: number;
	if (ax >= ay && ax >= az) {
		face = normal[0] >= 0 ? 0 : 1;
		u = (rel[2] / hz) * (normal[0] >= 0 ? 1 : -1);
		v = rel[1] / hy;
	} else if (ay >= az) {
		face = normal[1] >= 0 ? 2 : 3;
		u = rel[0] / hx;
		v = (-rel[2] / hz) * (normal[1] >= 0 ? 1 : -1);
	} else {
		face = normal[2] >= 0 ? 4 : 5;
		u = (-rel[0] / hx) * (normal[2] >= 0 ? 1 : -1);
		v = rel[1] / hy;
	}
	return { face, u: clamp01(u * 0.5 + 0.5), v: clamp01(v * 0.5 + 0.5) };
}

/** Project a point onto a named cube face's face-local UV (no normal needed). */
function projectFaceUV(point: Vec3, face: number, center: Vec3, half: Vec3): [number, number] {
	const rel = sub(point, center);
	const hx = Math.max(1e-9, half[0]);
	const hy = Math.max(1e-9, half[1]);
	const hz = Math.max(1e-9, half[2]);
	let u: number;
	let v: number;
	switch (face) {
		case 0:
			u = rel[2] / hz;
			v = rel[1] / hy;
			break;
		case 1:
			u = -rel[2] / hz;
			v = rel[1] / hy;
			break;
		case 2:
			u = rel[0] / hx;
			v = -rel[2] / hz;
			break;
		case 3:
			u = rel[0] / hx;
			v = rel[2] / hz;
			break;
		case 4:
			u = -rel[0] / hx;
			v = rel[1] / hy;
			break;
		default:
			u = rel[0] / hx;
			v = rel[1] / hy;
			break;
	}
	return [clamp01(u * 0.5 + 0.5), clamp01(v * 0.5 + 0.5)];
}

/** Deterministic smooth-branch tag for a sequence of branch ids. */
function branchTagOf(sequence: readonly number[]): number {
	let h = 2166136261;
	for (const id of sequence) {
		h ^= (id + 1) | 0;
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0) % 16777215;
}

/** The key exactly identifying one immutable exit table. */
export function solidTableKey(
	mesh: string,
	mediumKey: string,
	materialIndices: readonly number[],
): string {
	const indices = [...new Set(materialIndices)].sort((a, b) => a - b);
	return `${mesh}|${indices.join(',')}|${mediumKey}`;
}

function invalidCell(): Cell {
	return {
		offset: ZERO,
		offsetA: ZERO,
		offsetB: ZERO,
		distance: 0,
		normal: UP,
		normalDUA: 0,
		normalDUB: 0,
		normalDVA: 0,
		normalDVB: 0,
		internal: UP,
		direction: UP,
		transmission: 0,
		valid: false,
		tir: 0,
		branch: 0,
	};
}

/** Two patch-face coordinates for affine entry-position interpolation. */
function faceAB(face: number, p: Vec3): [number, number] {
	if (face < 2) return [p[2], p[1]];
	if (face < 4) return [p[0], p[2]];
	return [p[0], p[1]];
}

function fallbackCellFields(): Pick<
	Cell,
	'offsetA' | 'offsetB' | 'normalDUA' | 'normalDUB' | 'normalDVA' | 'normalDVB'
> {
	return {
		offsetA: ZERO,
		offsetB: ZERO,
		normalDUA: 0,
		normalDUB: 0,
		normalDVA: 0,
		normalDVB: 0,
	};
}

/** Independent Snell vector refraction from medium index `ior` to air (n=1). */
function refractFromInside(internal: Vec3, outward: Vec3, ior: number): Vec3 | null {
	const n = normalize(outward);
	const d = normalize(internal);
	if (n === null || d === null) return null;
	const cosI = clamp01(dot(d, n));
	const sinT2 = ior * ior * (1 - cosI * cosI);
	if (sinT2 >= 1) return null;
	const cosT = Math.sqrt(1 - sinT2);
	const tangential = sub(d, mul(n, cosI));
	return normalize(add(mul(tangential, ior), mul(n, cosT)));
}

/** Exit transmission from inside medium `ior` to air at incidence cosine `cosI`. */
function exitTransmission(cosI: number, ior: number): number {
	return 1 - fresnelDielectric(clamp01(cosI), ior, 1);
}

type CellWork = {
	casts: number;
	validationCasts: number;
	budget: number;
};

function cellAt(
	entry: Vec3,
	direction: Vec3,
	ior: number,
	cast: SolidExitCast,
	eps: number,
	maxDistance: number,
	branchOf: (triangle: number) => number,
	work: CellWork,
	validation = false,
): Cell {
	const step = () => {
		work.casts += 1;
		if (validation) work.validationCasts += 1;
		if (work.casts > work.budget) throw new Error('solid-exit-work-budget');
	};
	const start = normalize(direction);
	if (start === null) return invalidCell();
	let d = start;
	// Start just inside the body along the internal ray. Offsetting along the
	// outward normal would put a front-face entry outside the closed body.
	let origin = add(entry, mul(d, eps));
	let travelled = 0;
	let transmission = 1;
	let tir = 0;
	const sequence: number[] = [];
	for (let bounce = 0; bounce <= SOLID_EXIT_MAX_TIR; bounce += 1) {
		step();
		const hit = cast(origin, d, maxDistance);
		if (hit === null) return invalidCell();
		if (!(hit.distance > 0) || !Number.isFinite(hit.distance)) return invalidCell();
		// The cast starts `eps` inside the body; include that offset so the
		// stored length is the physical entry-to-exit path.
		travelled += hit.distance + eps;
		// From inside, an exit boundary has its outward geometric normal along
		// the ray. A back hit means the ray left the body or the body is open.
		if (!(dot(hit.geometricNormal, d) > 0)) return invalidCell();
		const rawOutward = normalize(hit.shadingNormal) ?? normalize(hit.geometricNormal);
		if (rawOutward === null) return invalidCell();
		const outward = dot(rawOutward, hit.geometricNormal) < 0 ? mul(rawOutward, -1) : rawOutward;
		// G3 frame at an exit: +z is the arrival-side (inward) normal, so the
		// direction away from the surface back into the solid is `-d` in local
		// coordinates and eta = n_outside / n_inside = 1 / ior.
		const inward = mul(outward, -1);
		const [tx, bx] = tangentFrame(inward);
		const wo = toLocal(mul(d, -1), tx, bx, inward);
		const sample = sampleDielectric({ eta: 1 / ior, roughness: 0 }, wo, 1, 0.5, 0.5, 'radiance');
		if (sample === null || sample.event === 'reflection') {
			tir += 1;
			if (tir > SOLID_EXIT_MAX_TIR) return invalidCell();
			const reflected = normalize(reflect(d, outward));
			if (reflected === null) return invalidCell();
			d = reflected;
			origin = add(hit.point, mul(d, eps));
			continue;
		}
		const cosI = clamp01(dot(d, outward));
		const exitFresnel = fresnelDielectric(cosI, ior, 1);
		transmission = 1 - exitFresnel;
		const outgoing = normalize(toWorld(sample.wi, tx, bx, inward));
		if (outgoing === null) return invalidCell();
		// Independent derivation must agree with the production dielectric
		// sample at the final exit; disagreement is a convention defect.
		const independent = refractFromInside(d, outward, ior);
		if (independent === null || dot(independent, outgoing) < 0.99999) return invalidCell();
		sequence.push(branchOf(hit.triangle));
		return {
			offset: sub(hit.point, entry),
			...fallbackCellFields(),
			distance: travelled,
			normal: outward,
			internal: d,
			direction: outgoing,
			transmission,
			valid: true,
			tir,
			branch: branchTagOf(sequence),
		};
	}
	return invalidCell();
}

function matchesCell(stored: Cell, exact: Cell, size: number): boolean {
	if (stored.valid !== exact.valid) return false;
	if (!stored.valid) return true;
	if (stored.branch !== exact.branch) return false;
	if (stored.tir !== exact.tir) return false;
	if (length(sub(stored.offset, exact.offset)) > SOLID_EXIT_TOLERANCE.offset * size) return false;
	if (Math.abs(stored.distance - exact.distance) > SOLID_EXIT_TOLERANCE.distance * size)
		return false;
	if (dot(stored.normal, exact.normal) < SOLID_EXIT_TOLERANCE.normalDot) return false;
	if (dot(stored.internal, exact.internal) < SOLID_EXIT_TOLERANCE.directionDot) return false;
	if (dot(stored.direction, exact.direction) < SOLID_EXIT_TOLERANCE.directionDot) return false;
	if (Math.abs(stored.transmission - exact.transmission) > SOLID_EXIT_TOLERANCE.transmission)
		return false;
	return true;
}

/** The shared cell used to decide whether an adaptive cell needs splitting. */
function probeMatches(a: Cell, b: Cell, size: number): boolean {
	return matchesCell(a, b, size);
}

/** Evaluate a node's affine entry-position model at (da, db) from its representative. */
function evaluateCell(cell: Cell, da: number, db: number, ior: number): Cell | null {
	if (!cell.valid) return null;
	const [nt, nb] = normalBasis(cell.normal);
	const alpha = cell.normalDUA * da + cell.normalDUB * db;
	const beta = cell.normalDVA * da + cell.normalDVB * db;
	if (!(Number.isFinite(alpha) && Number.isFinite(beta))) return null;
	const tilted: Vec3 = [
		cell.normal[0] + nt[0] * alpha + nb[0] * beta,
		cell.normal[1] + nt[1] * alpha + nb[1] * beta,
		cell.normal[2] + nt[2] * alpha + nb[2] * beta,
	];
	const normal = normalize(tilted);
	if (normal === null) return null;
	const offset: Vec3 = [
		cell.offset[0] + cell.offsetA[0] * da + cell.offsetB[0] * db,
		cell.offset[1] + cell.offsetA[1] * da + cell.offsetB[1] * db,
		cell.offset[2] + cell.offsetA[2] * da + cell.offsetB[2] * db,
	];
	if (!(Number.isFinite(offset[0]) && Number.isFinite(offset[1]) && Number.isFinite(offset[2])))
		return null;
	const direction = refractFromInside(cell.internal, normal, ior);
	if (direction === null) return null;
	return {
		...cell,
		offset,
		normal,
		direction,
		transmission: exitTransmission(dot(cell.internal, normal), ior),
	};
}

/** Second point used when fitting a cell's affine model on a line. */
function fitCellGradients(
	base: Cell,
	direction: Vec3,
	samples: readonly Sample[],
	rep: Sample,
	face: number,
	state: BuildState,
): Cell {
	if (!base.valid || samples.length < 2) return base;
	const fit = pickExtremeSamples(samples, rep, 8);
	if (fit.length === 0) return base;
	const [nt, nb] = normalBasis(base.normal);
	const [ra, rb] = faceAB(face, rep.point);
	let saa = 0;
	let sab = 0;
	let sbb = 0;
	const samplesFit: { da: number; db: number; cell: Cell }[] = [];
	for (const sample of fit) {
		const [a, b] = faceAB(face, sample.point);
		const da = a - ra;
		const db = b - rb;
		const cell = cellAt(
			sample.point,
			direction,
			state.ior,
			state.cast,
			state.eps,
			state.maxDistance,
			state.branchOf,
			state.work,
		);
		if (!cell.valid || cell.tir !== base.tir || cell.branch !== base.branch) continue;
		if (dot(cell.normal, base.normal) < 0.2) continue;
		saa += da * da;
		sab += da * db;
		sbb += db * db;
		samplesFit.push({ da, db, cell });
	}
	const det = saa * sbb - sab * sab;
	const trace = saa + sbb;
	if (!(trace > 1e-12) || Math.abs(det) < trace * trace * 1e-10) {
		// Samples are collinear: fit the slope along the dominant axis and
		// leave the other axis flat; validation still bounds the residual.
		const useA = saa >= sbb;
		const denom = useA ? saa : sbb;
		if (!(denom > 1e-15)) return base;
		const offsetA: [number, number, number] = [0, 0, 0];
		const offsetB: [number, number, number] = [0, 0, 0];
		let ndua = 0;
		let ndub = 0;
		let ndva = 0;
		let ndvb = 0;
		for (const entry of samplesFit) {
			const t = (useA ? entry.da : entry.db) / denom;
			const diffOffset = sub(entry.cell.offset, base.offset);
			const daAlpha = dot(entry.cell.normal, nt);
			const daBeta = dot(entry.cell.normal, nb);
			if (useA) {
				offsetA[0] += t * diffOffset[0];
				offsetA[1] += t * diffOffset[1];
				offsetA[2] += t * diffOffset[2];
				ndua += t * daAlpha;
				ndva += t * daBeta;
			} else {
				offsetB[0] += t * diffOffset[0];
				offsetB[1] += t * diffOffset[1];
				offsetB[2] += t * diffOffset[2];
				ndub += t * daAlpha;
				ndvb += t * daBeta;
			}
		}
		return {
			...base,
			offsetA,
			offsetB,
			normalDUA: ndua,
			normalDUB: ndub,
			normalDVA: ndva,
			normalDVB: ndvb,
		};
	}
	const accumulate = (pick: (cell: Cell, base: Cell) => number) => {
		let ra1 = 0;
		let rb1 = 0;
		for (const entry of samplesFit) {
			const delta = pick(entry.cell, base);
			ra1 += entry.da * delta;
			rb1 += entry.db * delta;
		}
		return [(ra1 * sbb - rb1 * sab) / det, (rb1 * saa - ra1 * sab) / det] as const;
	};
	const [ax, bx] = accumulate((c, b) => c.offset[0] - b.offset[0]);
	const [ay, by] = accumulate((c, b) => c.offset[1] - b.offset[1]);
	const [az, bz] = accumulate((c, b) => c.offset[2] - b.offset[2]);
	const [dua, dub] = accumulate((c) => dot(c.normal, nt));
	const [dva, dvb] = accumulate((c) => dot(c.normal, nb));
	return {
		...base,
		offsetA: [ax, ay, az],
		offsetB: [bx, by, bz],
		normalDUA: dua,
		normalDUB: dub,
		normalDVA: dva,
		normalDVB: dvb,
	};
}

function directionRow(face: number, ix: number, iy: number): number {
	return face * SOLID_EXIT_DIRECTION_FACE_RES ** 2 + iy * SOLID_EXIT_DIRECTION_FACE_RES + ix;
}

const NODE_DIRECTIONS: readonly Vec3[] = (() => {
	const out: Vec3[] = [];
	const res = SOLID_EXIT_DIRECTION_FACE_RES;
	for (let face = 0; face < 6; face += 1)
		for (let iy = 0; iy < res; iy += 1)
			for (let ix = 0; ix < res; ix += 1)
				out.push(cubeDirectionDecode(face, ix / (res - 1), iy / (res - 1)));
	return out;
})();

const PROBE_DIRECTIONS: readonly Vec3[] = (() => {
	const out: Vec3[] = [];
	for (let face = 0; face < 6; face += 1) out.push(cubeDirectionDecode(face, 0.5, 0.5));
	for (const [fx, fy] of [
		[0, 0],
		[0, 1],
		[1, 0],
		[1, 1],
	] as const)
		for (let face = 0; face < 6; face += 1) out.push(cubeDirectionDecode(face, fx, fy));
	return out;
})();

function rawNode(
	table: SolidExitTable,
	patch: number,
	row: number,
): {
	offset: Vec3;
	offsetA: Vec3;
	offsetB: Vec3;
	distance: number;
	normal: Vec3;
	normalDUA: number;
	normalDUB: number;
	normalDVA: number;
	normalDVB: number;
	internal: Vec3;
	valid: boolean;
	tir: number;
	branch: number;
} {
	const width = table.patchCount * SOLID_EXIT_TEXELS;
	const base = (row * width + patch * SOLID_EXIT_TEXELS) * 4;
	const a = table.table;
	const flags = a[base + 18]!;
	return {
		offset: [a[base]!, a[base + 1]!, a[base + 2]!],
		distance: a[base + 3]!,
		normal: octDecode(a[base + 4]!, a[base + 5]!),
		internal: octDecode(a[base + 6]!, a[base + 7]!),
		offsetA: [a[base + 8]!, a[base + 9]!, a[base + 10]!],
		offsetB: [a[base + 11]!, a[base + 12]!, a[base + 13]!],
		normalDUA: a[base + 14]!,
		normalDUB: a[base + 15]!,
		normalDVA: a[base + 16]!,
		normalDVB: a[base + 17]!,
		valid: flags >= 0.5,
		tir: Math.floor(flags / 2),
		branch: a[base + 19]!,
	};
}

function decodeRowCells(table: SolidExitTable, patch: number, row: number): Cell | null {
	const raw = rawNode(table, patch, row);
	if (!raw.valid) return null;
	const direction = refractFromInside(raw.internal, raw.normal, table.ior);
	if (direction === null) return null;
	const cosI = clamp01(dot(raw.internal, raw.normal));
	return {
		offset: raw.offset,
		offsetA: raw.offsetA,
		offsetB: raw.offsetB,
		distance: raw.distance,
		normal: raw.normal,
		normalDUA: raw.normalDUA,
		normalDUB: raw.normalDUB,
		normalDVA: raw.normalDVA,
		normalDVB: raw.normalDVB,
		internal: raw.internal,
		direction,
		transmission: exitTransmission(cosI, table.ior),
		valid: true,
		tir: raw.tir,
		branch: raw.branch,
	};
}

function blendRange(
	a: Vec3,
	b: Vec3,
	c: Vec3,
	d: Vec3,
	w00: number,
	w10: number,
	w01: number,
	w11: number,
): Vec3 {
	return [
		a[0] * w00 + b[0] * w10 + c[0] * w01 + d[0] * w11,
		a[1] * w00 + b[1] * w10 + c[1] * w01 + d[1] * w11,
		a[2] * w00 + b[2] * w10 + c[2] * w01 + d[2] * w11,
	];
}

/**
 * CPU mirror of the shader table lookup. It is used to qualify the published
 * table and must stay bit-for-bit consistent with the TSL sampler's branch
 * conditions (compatibility, support flag, bilinear weights, infallible
 * refusal). Unsupported queries return `valid: false`; they never borrow a
 * neighbouring patch or a node from another branch.
 */
function sampleAnalyticSphereTable(
	table: SolidExitTable,
	point: Vec3,
	direction: Vec3,
): SolidExitLookupRecord {
	const invalid: SolidExitLookupRecord = {
		valid: false,
		offset: ZERO,
		distance: 0,
		normal: UP,
		direction: UP,
		transmission: 0,
		tir: 0,
		branch: 0,
		interpolated: false,
		patch: -1,
		cellX: -1,
		cellY: -1,
	};
	const sphere = table.analytic;
	if (!sphere || sphere.kind !== 'sphere') return invalid;
	const d = normalize(direction);
	if (d === null) return invalid;
	const o = sub(point, sphere.center);
	const ro = length(o);
	if (!(ro > 1e-9) || Math.abs(ro - sphere.radius) > sphere.radius * 0.05) return invalid;
	if (!(dot(o, d) < 0)) return invalid;
	const a = dot(d, d);
	const b = 2 * dot(o, d);
	const c = dot(o, o) - sphere.radius * sphere.radius;
	const disc = b * b - 4 * a * c;
	if (!(disc >= 0) || c > sphere.radius * sphere.radius * 0.02) return invalid;
	const tFar = (-b + Math.sqrt(disc)) / (2 * a);
	if (!(tFar > 1e-9)) return invalid;
	const hit = add(point, mul(d, tFar));
	const exitNormal = normalize(sub(hit, sphere.center));
	if (exitNormal === null) return invalid;
	const cosI = dot(d, exitNormal);
	if (!(cosI > 0)) return invalid;
	const sinT2 = table.ior * table.ior * (1 - cosI * cosI);
	// A ray trapped by TIR in an ideal sphere reflects forever. Refuse it.
	if (!(sinT2 < 1)) return invalid;
	const directionOut = refractFromInside(d, exitNormal, table.ior);
	if (directionOut === null) return invalid;
	return {
		valid: true,
		offset: sub(hit, point),
		distance: tFar,
		normal: exitNormal,
		direction: directionOut,
		transmission: exitTransmission(cosI, table.ior),
		tir: 0,
		branch: cubeDirection(exitNormal).face + 1,
		interpolated: false,
		patch: 0,
		cellX: -1,
		cellY: -1,
	};
}

export function sampleSolidExitTable(
	table: SolidExitTable,
	point: Vec3,
	normal: Vec3,
	direction: Vec3,
): SolidExitLookupRecord {
	if (table.analytic) return sampleAnalyticSphereTable(table, point, direction);
	const invalid: SolidExitLookupRecord = {
		valid: false,
		offset: ZERO,
		distance: 0,
		normal: UP,
		direction: UP,
		transmission: 0,
		tir: 0,
		branch: 0,
		interpolated: false,
		patch: -1,
		cellX: -1,
		cellY: -1,
	};
	if (!(length(direction) > 0)) return invalid;
	const n = normalize(normal);
	if (n === null) return invalid;
	const entry = cubeFaceUV(point, n, table.center, table.half);
	const patchRes = table.patchRes;
	const cellX = Math.min(patchRes - 1, Math.max(0, Math.floor(entry.u * patchRes)));
	const cellY = Math.min(patchRes - 1, Math.max(0, Math.floor(entry.v * patchRes)));
	const patch = table.lookup[entry.face * patchRes ** 2 + cellY * patchRes + cellX]!;
	if (patch < 0 || patch >= table.patchCount) return invalid;
	const dir = cubeDirection(direction);
	const res = table.directionFaceRes;
	const intervals = res - 1;
	const gx = dir.u * intervals;
	const gy = dir.v * intervals;
	const ix = Math.min(intervals - 1, Math.max(0, Math.floor(gx)));
	const iy = Math.min(intervals - 1, Math.max(0, Math.floor(gy)));
	const fx = gx - ix;
	const fy = gy - iy;
	const r00 = dir.face * res ** 2 + iy * res + ix;
	const r10 = r00 + 1;
	const r01 = r00 + res;
	const r11 = r01 + 1;
	const c00 = decodeRowCells(table, patch, r00);
	const c10 = decodeRowCells(table, patch, r10);
	const c01 = decodeRowCells(table, patch, r01);
	const c11 = decodeRowCells(table, patch, r11);
	const supportRow = dir.face * intervals * intervals + iy * intervals + ix;
	const supportIndex = supportRow * table.patchCount + patch;
	const supported = table.support[supportIndex] === 1;
	if (
		!supported ||
		c00 === null ||
		c10 === null ||
		c01 === null ||
		c11 === null ||
		c00.tir !== c10.tir ||
		c00.tir !== c01.tir ||
		c00.tir !== c11.tir ||
		c00.branch !== c10.branch ||
		c00.branch !== c01.branch ||
		c00.branch !== c11.branch
	)
		return invalid;
	const repBase = patch * 3;
	const rep: Vec3 = [
		table.patchReps[repBase] ?? 0,
		table.patchReps[repBase + 1] ?? 0,
		table.patchReps[repBase + 2] ?? 0,
	];
	const [pa, pb] = faceAB(entry.face, point);
	const [ra, rb] = faceAB(entry.face, rep);
	const da = pa - ra;
	const db = pb - rb;
	const e00 = evaluateCell(c00, da, db, table.ior);
	const e10 = evaluateCell(c10, da, db, table.ior);
	const e01 = evaluateCell(c01, da, db, table.ior);
	const e11 = evaluateCell(c11, da, db, table.ior);
	if (e00 === null || e10 === null || e01 === null || e11 === null) return invalid;
	const w00 = (1 - fx) * (1 - fy);
	const w10 = fx * (1 - fy);
	const w01 = (1 - fx) * fy;
	const w11 = fx * fy;
	const offset = blendRange(e00.offset, e10.offset, e01.offset, e11.offset, w00, w10, w01, w11);
	const blendedNormal = blendRange(
		e00.normal,
		e10.normal,
		e01.normal,
		e11.normal,
		w00,
		w10,
		w01,
		w11,
	);
	const blendedInternal = blendRange(
		e00.internal,
		e10.internal,
		e01.internal,
		e11.internal,
		w00,
		w10,
		w01,
		w11,
	);
	const normalOut = normalize(blendedNormal);
	const queryInternal = normalize(direction);
	if (normalOut === null || queryInternal === null) return invalid;
	// A straight path (tir = 0) keeps the query direction inside the uniform
	// solid; it needs no directional interpolation. Only a TIR chain blends
	// the final internal exit direction. The outgoing direction and exit
	// Fresnel are then derived analytically by Snell/Fresnel.
	const internal = c00.tir === 0 ? queryInternal : normalize(blendedInternal);
	if (internal === null) return invalid;
	const directionOut = refractFromInside(internal, normalOut, table.ior);
	if (directionOut === null) return invalid;
	const blendedDistance =
		c00.distance * w00 + c10.distance * w10 + c01.distance * w01 + c11.distance * w11;
	const transmission = exitTransmission(dot(internal, normalOut), table.ior);
	return {
		valid: true,
		offset,
		// A straight internal segment has path length equal to its offset
		// length; TIR chains carry the separately blended sum of segments.
		distance: c00.tir === 0 ? length(offset) : blendedDistance,
		normal: normalOut,
		direction: directionOut,
		transmission,
		tir: c00.tir,
		branch: c00.branch,
		interpolated: true,
		patch,
		cellX,
		cellY,
	};
}

/** Why the generator stopped early, for cooperative worker cancellation. */
export type SolidExitBuildOptions = {
	readonly signal?: AbortSignal;
	readonly cancelled?: () => boolean;
	/** Milliseconds of built work between event-loop yields. */
	readonly sliceMs?: number;
};

type P2 = readonly [number, number];

function clipPolygon(poly: P2[], u0: number, u1: number, v0: number, v1: number): P2[] {
	const clip = (input: P2[], inside: (p: P2) => boolean, intersect: (a: P2, b: P2) => P2) => {
		const out: P2[] = [];
		for (let i = 0; i < input.length; i += 1) {
			const a = input[i]!;
			const b = input[(i + 1) % input.length]!;
			const inA = inside(a);
			const inB = inside(b);
			if (inA) out.push(a);
			if (inA !== inB) out.push(intersect(a, b));
		}
		return out;
	};
	const ix = (a: P2, b: P2, edge: number): P2 => {
		const t = (edge - a[0]) / (b[0] - a[0]);
		return [edge, a[1] + t * (b[1] - a[1])];
	};
	const iy = (a: P2, b: P2, edge: number): P2 => {
		const t = (edge - a[1]) / (b[1] - a[1]);
		return [a[0] + t * (b[0] - a[0]), edge];
	};
	let p = clip(
		poly,
		(q) => q[0] >= u0,
		(a, b) => ix(a, b, u0),
	);
	if (p.length < 3) return [];
	p = clip(
		p,
		(q) => q[0] <= u1,
		(a, b) => ix(a, b, u1),
	);
	if (p.length < 3) return [];
	p = clip(
		p,
		(q) => q[1] >= v0,
		(a, b) => iy(a, b, v0),
	);
	if (p.length < 3) return [];
	p = clip(
		p,
		(q) => q[1] <= v1,
		(a, b) => iy(a, b, v1),
	);
	return p.length >= 3 ? p : [];
}

function polygonAreaCentroid(poly: readonly P2[]): { area: number; x: number; y: number } {
	let twice = 0;
	let cx = 0;
	let cy = 0;
	for (let i = 0; i < poly.length; i += 1) {
		const a = poly[i]!;
		const b = poly[(i + 1) % poly.length]!;
		const cross = a[0] * b[1] - a[1] * b[0];
		twice += cross;
		cx += (a[0] + b[0]) * cross;
		cy += (a[1] + b[1]) * cross;
	}
	const area = twice * 0.5;
	if (!(Math.abs(area) > 1e-15)) return { area: 0, x: 0, y: 0 };
	return { area: Math.abs(area), x: cx / (6 * area), y: cy / (6 * area) };
}

function uvBarycentric(p: P2, u0: P2, u1: P2, u2: P2): [number, number, number] | null {
	const det = (u1[0] - u0[0]) * (u2[1] - u0[1]) - (u2[0] - u0[0]) * (u1[1] - u0[1]);
	if (Math.abs(det) < 1e-15) return null;
	const w1 = ((p[0] - u0[0]) * (u2[1] - u0[1]) - (u2[0] - u0[0]) * (p[1] - u0[1])) / det;
	const w2 = ((u1[0] - u0[0]) * (p[1] - u0[1]) - (p[0] - u0[0]) * (u1[1] - u0[1])) / det;
	const w0 = 1 - w1 - w2;
	if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) return null;
	const sum = w0 + w1 + w2;
	return [w0 / sum, w1 / sum, w2 / sum];
}

type Sample = {
	readonly point: Vec3;
	readonly normal: Vec3;
	readonly area: number;
};

function multiplySample(
	tri: SolidExitTriangle,
	geom: Vec3,
	w: readonly [number, number, number],
): { point: Vec3; normal: Vec3 } | null {
	const point: Vec3 = [
		tri.a[0] * w[0] + tri.b[0] * w[1] + tri.c[0] * w[2],
		tri.a[1] * w[0] + tri.b[1] * w[1] + tri.c[1] * w[2],
		tri.a[2] * w[0] + tri.b[2] * w[1] + tri.c[2] * w[2],
	];
	const rawNormal: Vec3 = [
		tri.na[0] * w[0] + tri.nb[0] * w[1] + tri.nc[0] * w[2],
		tri.na[1] * w[0] + tri.nb[1] * w[1] + tri.nc[1] * w[2],
		tri.na[2] * w[0] + tri.nb[2] * w[1] + tri.nc[2] * w[2],
	];
	let normal = normalize(rawNormal) ?? geom;
	if (dot(normal, geom) < 0) normal = mul(normal, -1);
	return { point, normal };
}

/** Weld triangles into smooth branches: shared position+normal corners connect. */
function buildBranches(
	triangles: readonly SolidExitTriangle[],
	size: number,
): {
	ids: number[];
	count: number;
} {
	const n = triangles.length;
	const parent = Int32Array.from({ length: n }, (_, i) => i);
	const find = (x: number): number => {
		while (parent[x] !== x) {
			parent[x] = parent[parent[x]!]!;
			x = parent[x]!;
		}
		return x;
	};
	const union = (a: number, b: number) => {
		const ra = find(a);
		const rb = find(b);
		if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
	};
	const quantN = 2048;
	const qpos = Math.max(size * 1e-5, 1e-9);
	const qnorm = (v: Vec3): string => {
		const u = normalize(v) ?? UP;
		return `${Math.round(u[0] * quantN)},${Math.round(u[1] * quantN)},${Math.round(u[2] * quantN)}`;
	};
	const keyOf = (p: Vec3, nrm: Vec3) =>
		`${Math.round(p[0] / qpos)},${Math.round(p[1] / qpos)},${Math.round(p[2] / qpos)}|${qnorm(nrm)}`;
	const seen = new Map<string, number>();
	const add = (triangle: number, point: Vec3, normal: Vec3) => {
		const key = keyOf(point, normal);
		const existing = seen.get(key);
		if (existing === undefined) seen.set(key, triangle);
		else union(existing, triangle);
	};
	for (let i = 0; i < n; i += 1) {
		const tri = triangles[i]!;
		add(i, tri.a, tri.na);
		add(i, tri.b, tri.nb);
		add(i, tri.c, tri.nc);
	}
	const compressed = new Map<number, number>();
	const ids = new Array<number>(n);
	for (let i = 0; i < n; i += 1) {
		const root = find(i);
		let id = compressed.get(root);
		if (id === undefined) {
			id = compressed.size;
			compressed.set(root, id);
		}
		ids[i] = id;
	}
	return { ids, count: compressed.size };
}

type BuildState = {
	readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
	readonly center: Vec3;
	readonly half: Vec3;
	readonly size: number;
	readonly eps: number;
	readonly maxDistance: number;
	readonly ior: number;
	readonly cast: SolidExitCast;
	readonly branchOf: (triangle: number) => number;
	readonly work: CellWork;
	readonly buckets: Sample[][][];
	subdivisions: number;
	discardedPatches: number;
	refusedNodes: number;
	refusedIntervals: number;
	maxDepth: number;
	samples: number;
	readonly started: number;
};

function* maybeYield(state: BuildState, last: { casts: number }): Generator<number, void, void> {
	if (state.work.casts - last.casts >= SOLID_EXIT_WORK_UNIT) {
		last.casts = state.work.casts;
		yield state.work.casts;
	}
}

function gatherCellSamples(
	state: BuildState,
	face: number,
	x: number,
	y: number,
	span: number,
): Sample[] {
	const out: Sample[] = [];
	for (let dy = 0; dy < span; dy += 1)
		for (let dx = 0; dx < span; dx += 1) {
			const cell = state.buckets[face]![(y + dy) * SOLID_EXIT_LOOKUP_RES + (x + dx)];
			if (cell !== undefined && cell.length > 0) out.push(...cell);
		}
	return out;
}

function representativeSample(samples: readonly Sample[]): Sample | null {
	let total = 0;
	let cx = 0;
	let cy = 0;
	let cz = 0;
	for (const sample of samples) {
		const w = Math.max(0, sample.area);
		if (!(w > 0)) continue;
		total += w;
		cx += sample.point[0] * w;
		cy += sample.point[1] * w;
		cz += sample.point[2] * w;
	}
	if (!(total > 0)) return null;
	const target: Vec3 = [cx / total, cy / total, cz / total];
	let best: Sample | null = null;
	let bestDistance = Infinity;
	for (const sample of samples) {
		const d = sub(sample.point, target);
		const d2 = dot(d, d);
		if (d2 < bestDistance - 1e-18 || (Math.abs(d2 - bestDistance) <= 1e-18 && best === null)) {
			bestDistance = d2;
			best = sample;
		}
	}
	return best;
}

function pickProbeSamples(samples: readonly Sample[], rep: Sample): Sample[] {
	if (samples.length <= 1) return [];
	const picks: Sample[] = [];
	const stride = Math.max(1, Math.floor(samples.length / 5));
	for (let i = 0; i < samples.length && picks.length < 6; i += stride) picks.push(samples[i]!);
	let far = samples[0]!;
	let farDistance = -1;
	for (const sample of samples) {
		const d = sub(sample.point, rep.point);
		const d2 = dot(d, d);
		if (d2 > farDistance) {
			farDistance = d2;
			far = sample;
		}
	}
	if (!picks.includes(far)) picks.push(far);
	return picks;
}

function probeDiffers(
	state: BuildState,
	rep: Sample,
	sample: Sample,
	directions: readonly Vec3[],
): boolean {
	for (const direction of directions) {
		const a = cellAt(
			rep.point,
			direction,
			state.ior,
			state.cast,
			state.eps,
			state.maxDistance,
			state.branchOf,
			state.work,
		);
		const b = cellAt(
			sample.point,
			direction,
			state.ior,
			state.cast,
			state.eps,
			state.maxDistance,
			state.branchOf,
			state.work,
		);
		if (!probeMatches(a, b, state.size)) return true;
	}
	return false;
}

function recordNodeCells(
	state: BuildState,
	face: number,
	rep: Sample,
	samples: readonly Sample[],
): Cell[] {
	const cells: Cell[] = new Array(SOLID_EXIT_DIRECTION_COUNT);
	for (let row = 0; row < SOLID_EXIT_DIRECTION_COUNT; row += 1) {
		const base = cellAt(
			rep.point,
			NODE_DIRECTIONS[row]!,
			state.ior,
			state.cast,
			state.eps,
			state.maxDistance,
			state.branchOf,
			state.work,
		);
		cells[row] = base.valid
			? fitCellGradients(base, NODE_DIRECTIONS[row]!, samples, rep, face, state)
			: base;
	}
	return cells;
}

function reconstructFromCells(
	cells: readonly Cell[],
	support: Uint8Array,
	direction: Vec3,
	ior: number,
	point: Vec3,
	rep: Vec3,
	face: number,
): Cell | null {
	const dir = cubeDirection(direction);
	const res = SOLID_EXIT_DIRECTION_FACE_RES;
	const intervals = res - 1;
	const gx = dir.u * intervals;
	const gy = dir.v * intervals;
	const ix = Math.min(intervals - 1, Math.max(0, Math.floor(gx)));
	const iy = Math.min(intervals - 1, Math.max(0, Math.floor(gy)));
	const fx = gx - ix;
	const fy = gy - iy;
	const r00 = dir.face * res ** 2 + iy * res + ix;
	const r10 = r00 + 1;
	const r01 = r00 + res;
	const r11 = r01 + 1;
	const supportIndex = dir.face * intervals * intervals + iy * intervals + ix;
	if (support[supportIndex] !== 1) return null;
	const c00 = cells[r00]!;
	const c10 = cells[r10]!;
	const c01 = cells[r01]!;
	const c11 = cells[r11]!;
	if (
		!c00.valid ||
		!c10.valid ||
		!c01.valid ||
		!c11.valid ||
		c00.tir !== c10.tir ||
		c00.tir !== c01.tir ||
		c00.tir !== c11.tir ||
		c00.branch !== c10.branch ||
		c00.branch !== c01.branch ||
		c00.branch !== c11.branch
	)
		return null;
	const [pa, pb] = faceAB(face, point);
	const [ra, rb] = faceAB(face, rep);
	const da = pa - ra;
	const db = pb - rb;
	const e00 = evaluateCell(c00, da, db, ior);
	const e10 = evaluateCell(c10, da, db, ior);
	const e01 = evaluateCell(c01, da, db, ior);
	const e11 = evaluateCell(c11, da, db, ior);
	if (e00 === null || e10 === null || e01 === null || e11 === null) return null;
	const w00 = (1 - fx) * (1 - fy);
	const w10 = fx * (1 - fy);
	const w01 = (1 - fx) * fy;
	const w11 = fx * fy;
	const offset = blendRange(e00.offset, e10.offset, e01.offset, e11.offset, w00, w10, w01, w11);
	if (!(Number.isFinite(offset[0]) && Number.isFinite(offset[1]) && Number.isFinite(offset[2])))
		return null;
	const normal = normalize(
		blendRange(e00.normal, e10.normal, e01.normal, e11.normal, w00, w10, w01, w11),
	);
	const queryInternal = normalize(direction);
	if (normal === null || queryInternal === null) return null;
	const internal =
		c00.tir === 0
			? queryInternal
			: normalize(
					blendRange(c00.internal, c10.internal, c01.internal, c11.internal, w00, w10, w01, w11),
				);
	if (internal === null) return null;
	const directionOut = refractFromInside(internal, normal, ior);
	if (directionOut === null) return null;
	const distance =
		c00.tir === 0
			? length(offset)
			: c00.distance * w00 + c10.distance * w10 + c01.distance * w01 + c11.distance * w11;
	const transmission = exitTransmission(dot(internal, normal), ior);
	return {
		offset,
		...fallbackCellFields(),
		distance,
		normal,
		internal,
		direction: directionOut,
		transmission,
		valid: true,
		tir: c00.tir,
		branch: c00.branch,
	};
}

function queryPointDirection(face: number, ix: number, iy: number, fx: number, fy: number): Vec3 {
	const res = SOLID_EXIT_DIRECTION_FACE_RES;
	return cubeDirectionDecode(face, (ix + fx) / (res - 1), (iy + fy) / (res - 1));
}

function* validateLeaf(
	state: BuildState,
	rep: Sample,
	samples: readonly Sample[],
	leaf: Leaf,
	depth: number,
	last: { casts: number },
): Generator<number, 'ok' | 'split' | 'refused', void> {
	// 1. Every published node must match the exact cast at every surface
	// sample of the patch through its affine entry-position model.
	const [ra, rb] = faceAB(leaf.face, rep.point);
	for (let row = 0; row < SOLID_EXIT_DIRECTION_COUNT; row += 1) {
		const direction = NODE_DIRECTIONS[row]!;
		for (const sample of samples) {
			yield* maybeYield(state, last);
			const stored = leaf.cells[row]!;
			if (!stored.valid) continue;
			const [sa, sb] = faceAB(leaf.face, sample.point);
			const evaluated = evaluateCell(stored, sa - ra, sb - rb, state.ior);
			const exact = cellAt(
				sample.point,
				direction,
				state.ior,
				state.cast,
				state.eps,
				state.maxDistance,
				state.branchOf,
				state.work,
				true,
			);
			if (evaluated === null || !matchesCell(evaluated, exact, state.size)) {
				if (depth < SOLID_EXIT_MAX_DEPTH) return 'split';
				leaf.cells[row] = invalidCell();
				state.refusedNodes += 1;
				break;
			}
		}
	}

	// 2. Validate each interpolation interval. Only intervals whose four nodes
	// are valid, agree on TIR count/branch, and match the exact cast at every
	// sample (centre) and the representative (quarter points) keep support.
	const res = SOLID_EXIT_DIRECTION_FACE_RES;
	const intervals = res - 1;
	const extreme = pickExtremeSamples(samples, rep, 4);
	for (let face = 0; face < 6; face += 1) {
		for (let iy = 0; iy < intervals; iy += 1) {
			for (let ix = 0; ix < intervals; ix += 1) {
				yield* maybeYield(state, last);
				const supportIndex = face * intervals * intervals + iy * intervals + ix;
				const r00 = face * res ** 2 + iy * res + ix;
				const r10 = r00 + 1;
				const r01 = r00 + res;
				const r11 = r01 + 1;
				const c00 = leaf.cells[r00]!;
				const c10 = leaf.cells[r10]!;
				const c01 = leaf.cells[r01]!;
				const c11 = leaf.cells[r11]!;
				const compatible =
					c00.valid &&
					c10.valid &&
					c01.valid &&
					c11.valid &&
					c00.tir === c10.tir &&
					c00.tir === c01.tir &&
					c00.tir === c11.tir &&
					c00.branch === c10.branch &&
					c00.branch === c01.branch &&
					c00.branch === c11.branch;
				if (!compatible) {
					leaf.support[supportIndex] = 0;
					state.refusedIntervals += 1;
					continue;
				}
				let failed = false;
				// Centre at every sample: entry-position support of the blended
				// record.
				const centre = queryPointDirection(face, ix, iy, 0.5, 0.5);
				for (const sample of samples) {
					yield* maybeYield(state, last);
					const exact = cellAt(
						sample.point,
						centre,
						state.ior,
						state.cast,
						state.eps,
						state.maxDistance,
						state.branchOf,
						state.work,
						true,
					);
					const reconstructed = reconstructFromCells(
						leaf.cells,
						leaf.support,
						centre,
						state.ior,
						sample.point,
						rep.point,
						leaf.face,
					);
					if (reconstructed === null || !matchesCell(reconstructed, exact, state.size)) {
						failed = true;
						break;
					}
				}
				if (!failed) {
					// Quarter points at the representative and the farthest samples:
					// direction support inside the interval.
					const points: readonly (readonly [number, number])[] = [
						[0.25, 0.25],
						[0.25, 0.75],
						[0.75, 0.25],
						[0.75, 0.75],
					];
					for (const [fx, fy] of points) {
						const direction = queryPointDirection(face, ix, iy, fx, fy);
						for (const sample of [rep, ...extreme]) {
							yield* maybeYield(state, last);
							const reconstructed = reconstructFromCells(
								leaf.cells,
								leaf.support,
								direction,
								state.ior,
								sample.point,
								rep.point,
								leaf.face,
							);
							if (reconstructed === null) {
								failed = true;
								break;
							}
							const exact = cellAt(
								sample.point,
								direction,
								state.ior,
								state.cast,
								state.eps,
								state.maxDistance,
								state.branchOf,
								state.work,
								true,
							);
							if (!matchesCell(reconstructed, exact, state.size)) {
								failed = true;
								break;
							}
						}
						if (failed) break;
					}
				}
				if (failed) {
					if (depth < SOLID_EXIT_MAX_DEPTH) return 'split';
					leaf.support[supportIndex] = 0;
					state.refusedIntervals += 1;
				}
			}
		}
	}
	return leaf.cells.some((cell) => cell.valid) ? 'ok' : 'refused';
}

function pickExtremeSamples(samples: readonly Sample[], rep: Sample, max: number): Sample[] {
	if (samples.length <= 1) return [];
	const scored = samples
		.filter((sample) => sample !== rep)
		.map((sample) => {
			const d = sub(sample.point, rep.point);
			return { sample, distance: dot(d, d) };
		})
		.sort((a, b) => b.distance - a.distance);
	return scored.slice(0, max).map((entry) => entry.sample);
}

function* buildCell(
	state: BuildState,
	face: number,
	x: number,
	y: number,
	depth: number,
	leaves: Leaf[],
	last: { casts: number },
): Generator<number, void, void> {
	const span = 2 ** (SOLID_EXIT_MAX_DEPTH - depth);
	const samples = gatherCellSamples(state, face, x, y, span);
	if (samples.length === 0) return;
	const rep = representativeSample(samples);
	if (rep === null) return;
	if (depth < SOLID_EXIT_MAX_DEPTH) {
		let needsSplit = false;
		const probes = pickProbeSamples(samples, rep);
		// A normal-variation check catches curved cells whose exit probes look
		// similar at the coarse directions but whose surface normal changes.
		for (const sample of probes) {
			if (dot(sample.normal, rep.normal) < 0.995) {
				needsSplit = true;
				break;
			}
		}
		if (!needsSplit) {
			for (const sample of probes) {
				yield* maybeYield(state, last);
				if (probeDiffers(state, rep, sample, PROBE_DIRECTIONS)) {
					needsSplit = true;
					break;
				}
			}
		}
		if (needsSplit) {
			state.subdivisions += 1;
			const halfSpan = span / 2;
			yield* buildCell(state, face, x, y, depth + 1, leaves, last);
			yield* buildCell(state, face, x + halfSpan, y, depth + 1, leaves, last);
			yield* buildCell(state, face, x, y + halfSpan, depth + 1, leaves, last);
			yield* buildCell(state, face, x + halfSpan, y + halfSpan, depth + 1, leaves, last);
			return;
		}
	}
	const cells = recordNodeCells(state, face, rep, samples);
	state.maxDepth = Math.max(state.maxDepth, depth);
	const support = new Uint8Array(6 * SOLID_EXIT_DIRECTION_INTERVALS ** 2);
	support.fill(1);
	const leaf: Leaf = { face, x, y, depth, rep: rep.point, cells, support };
	const verdict = yield* validateLeaf(state, rep, samples, leaf, depth, last);
	if (verdict === 'split' && depth < SOLID_EXIT_MAX_DEPTH) {
		state.subdivisions += 1;
		const halfSpan = span / 2;
		yield* buildCell(state, face, x, y, depth + 1, leaves, last);
		yield* buildCell(state, face, x + halfSpan, y, depth + 1, leaves, last);
		yield* buildCell(state, face, x, y + halfSpan, depth + 1, leaves, last);
		yield* buildCell(state, face, x + halfSpan, y + halfSpan, depth + 1, leaves, last);
		return;
	}
	if (verdict === 'refused') {
		state.discardedPatches += 1;
		return;
	}
	leaves.push(leaf);
}

/** Seam-free tangent pair for analytic-sphere cast probes. */
function sphereTangentPair(n: Vec3): [Vec3, Vec3] {
	const ref: Vec3 = Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
	const t = normalize(sub(ref, mul(n, dot(ref, n)))) ?? [1, 0, 0];
	return [t, cross(n, t)];
}

/**
 * Detect a closed convex sphere and validate it against the captured cast.
 * Returns null unless every vertex is on one sphere with radial shading
 * normals and the cast exits agree with the analytic sphere within half the
 * stated offset/distance tolerance at every probe. This keeps analytic use
 * deliberate: arbitrary curved meshes fall through to the adaptive table.
 */
function detectAnalyticSphere(
	input: SolidExitTableInput,
	center: Vec3,
	size: number,
	eps: number,
	ior: number,
): { sphere: SolidAnalyticSphere; casts: number } | null {
	const triangles = input.triangles;
	if (triangles.length === 0) return null;
	let radiusSum = 0;
	let vertexCount = 0;
	let minRadius = Number.POSITIVE_INFINITY;
	let maxRadius = 0;
	for (const tri of triangles) {
		for (const [p, n] of [
			[tri.a, tri.na],
			[tri.b, tri.nb],
			[tri.c, tri.nc],
		] as const) {
			const rel = sub(p, center);
			const r = length(rel);
			if (!(r > 1e-9) || !Number.isFinite(r)) return null;
			const radial = normalize(rel);
			const normal = normalize(n);
			if (radial === null || normal === null) return null;
			if (dot(radial, normal) < 0.995) return null;
			radiusSum += r;
			vertexCount += 1;
			minRadius = Math.min(minRadius, r);
			maxRadius = Math.max(maxRadius, r);
		}
	}
	if (vertexCount === 0) return null;
	const radius = radiusSum / vertexCount;
	if (!(radius > 1e-9)) return null;
	if (maxRadius - minRadius > radius * 0.01) return null;
	const maxOffset = SOLID_EXIT_TOLERANCE.offset * size * 0.5;
	const maxDistance = SOLID_EXIT_TOLERANCE.distance * size * 0.5;
	let casts = 0;
	const probeCount = 12;
	for (let i = 0; i < probeCount; i += 1) {
		const y = 1 - (2 * (i + 0.5)) / probeCount;
		const ring = Math.sqrt(Math.max(0, 1 - y * y));
		const phi = i * Math.PI * (3 - Math.sqrt(5));
		const n: Vec3 = [Math.cos(phi) * ring, y, Math.sin(phi) * ring];
		const [t, b] = sphereTangentPair(n);
		const tilt = i % 2 === 0 ? 0.0 : 0.35;
		const tangent = add(mul(t, Math.cos(i * 1.7)), mul(b, Math.sin(i * 1.7)));
		const d = normalize(add(mul(n, -Math.cos(tilt)), mul(tangent, Math.sin(tilt))));
		if (d === null) return null;
		const p = add(center, mul(n, radius));
		const expectedDistance = -2 * dot(sub(p, center), d);
		if (!(expectedDistance > 0)) return null;
		const expectedExit = add(p, mul(d, expectedDistance));
		const expectedNormal = normalize(sub(expectedExit, center));
		if (expectedNormal === null) return null;
		const expectedDirection = refractFromInside(d, expectedNormal, ior);
		if (expectedDirection === null) return null;
		// Start well inside the polyhedral approximation along the same ray:
		// analytic surface points can lie outside flat chords by one sagitta,
		// so casting from `p + eps` would hit the near facet instead of the exit.
		const startShift = eps + radius * Math.max(0.1, Math.cos(tilt)) * 0.5;
		casts += 1;
		const hit = input.cast(add(p, mul(d, startShift)), d, size * 4);
		if (hit === null) return null;
		if (length(sub(hit.point, expectedExit)) > maxOffset) return null;
		if (Math.abs(hit.distance + startShift - expectedDistance) > maxDistance) return null;
		const raw = normalize(hit.shadingNormal) ?? normalize(hit.geometricNormal);
		if (raw === null) return null;
		const outward = dot(raw, hit.geometricNormal) < 0 ? mul(raw, -1) : raw;
		if (dot(outward, expectedNormal) < SOLID_EXIT_TOLERANCE.normalDot) return null;
		if (dot(hit.geometricNormal, expectedNormal) < 0.5) return null;
		void expectedDirection;
	}
	return { sphere: { kind: 'sphere', center, radius }, casts };
}

function buildAnalyticSphereTable(
	input: SolidExitTableInput,
	center: Vec3,
	half: Vec3,
	ior: number,
	detected: { sphere: SolidAnalyticSphere; casts: number },
	started: number,
): SolidExitTable {
	const materialIndices = [...new Set(input.materialIndices ?? [])].sort((a, b) => a - b);
	const labels = [
		'solid-navigation-table',
		'solid-navigation-analytic-sphere',
		'solid-navigation-validated',
	];
	if (input.medium.roughness > 0) labels.push('solid-navigation-rough-approximate');
	if (input.medium.refraction.kind === 'cauchy')
		labels.push('solid-navigation-dispersion-approximate');
	const emptyLookup = new Float32Array(0);
	const emptySupport = new Uint8Array(0);
	const emptyTable = new Float32Array(0);
	const emptyReps = new Float32Array(0);
	return {
		key: solidTableKey(input.mesh, input.medium.key, materialIndices),
		mesh: input.mesh,
		medium: input.medium.key,
		materialIndices,
		bounds: {
			min: [...input.bounds.min] as Vec3,
			max: [...input.bounds.max] as Vec3,
		},
		center,
		half,
		ior,
		analytic: detected.sphere,
		patchCount: 0,
		patchRes: 0,
		directionFaceRes: 0,
		directionCount: 0,
		lookup: emptyLookup,
		support: emptySupport,
		table: emptyTable,
		patchReps: emptyReps,
		cpuBytes: 0,
		gpuBytes: 0,
		bytes: 0,
		scratchBytes: 0,
		transferBytes: 0,
		labels,
		stats: {
			triangles: input.triangles.length,
			samples: 0,
			branches: 1,
			patches: 0,
			subdivisions: 0,
			discardedPatches: 0,
			maxDepth: 0,
			refusedNodes: 0,
			refusedIntervals: 0,
			invalidCells: 0,
			validationCasts: detected.casts,
			casts: detected.casts,
			scratchBytes: 0,
			milliseconds: performance.now() - started,
		},
	};
}

function* buildGenerator(
	input: SolidExitTableInput,
): Generator<number, SolidExitTable | null, void> {
	const started = performance.now();
	const { bounds, triangles, cast } = input;
	if (triangles.length === 0) return null;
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
	const ior = mediumIndex(input.medium);
	const analyticSphere = input.analytic
		? { sphere: input.analytic, casts: 0 }
		: detectAnalyticSphere(input, center, size, eps, ior);
	if (analyticSphere !== null) {
		yield analyticSphere.casts;
		return buildAnalyticSphereTable(input, center, half, ior, analyticSphere, started);
	}
	const { ids: branchIds, count: branchCount } = buildBranches(triangles, size);
	const work: CellWork = { casts: 0, validationCasts: 0, budget: SOLID_EXIT_MAX_CASTS };
	const state: BuildState = {
		bounds,
		center,
		half,
		size,
		eps,
		maxDistance,
		ior,
		cast,
		branchOf: (triangle) => branchIds[triangle] ?? triangle,
		work,
		buckets: Array.from({ length: 6 }, () =>
			Array.from({ length: SOLID_EXIT_LOOKUP_RES ** 2 }, () => [] as Sample[]),
		),
		subdivisions: 0,
		discardedPatches: 0,
		refusedNodes: 0,
		refusedIntervals: 0,
		maxDepth: 0,
		samples: 0,
		started,
	};
	const last = { casts: 0 };

	// --- Surface sampling: clip each triangle against the 8×8 lookup grid. ---
	let sampleCount = 0;
	for (let t = 0; t < triangles.length; t += 1) {
		if (t % 256 === 0) yield work.casts;
		const tri = triangles[t]!;
		const ab = sub(tri.b, tri.a);
		const ac = sub(tri.c, tri.a);
		const cross: Vec3 = [
			ab[1] * ac[2] - ab[2] * ac[1],
			ab[2] * ac[0] - ab[0] * ac[2],
			ab[0] * ac[1] - ab[1] * ac[0],
		];
		const twiceArea = length(cross);
		if (!(twiceArea > 0) || !Number.isFinite(twiceArea)) continue;
		const geom = mul(cross, 1 / twiceArea);
		const area = twiceArea * 0.5;
		// A triangle can cross a cube-face boundary through its smooth shading
		// normals. Project and clip it on every face represented by its corner
		// normals or geometric normal, and keep only samples whose actual
		// shading-normal face is the projection face. The union covers every
		// cube lookup cell without double-counting a sample.
		const candidateFaces = new Set<number>([
			cubeDirection(geom).face,
			cubeDirection(tri.na).face,
			cubeDirection(tri.nb).face,
			cubeDirection(tri.nc).face,
		]);
		for (const face of candidateFaces) {
			const u0 = projectFaceUV(tri.a, face, center, half);
			const u1 = projectFaceUV(tri.b, face, center, half);
			const u2 = projectFaceUV(tri.c, face, center, half);
			const uvArea = Math.abs(
				(u1[0] - u0[0]) * (u2[1] - u0[1]) - (u2[0] - u0[0]) * (u1[1] - u0[1]),
			);
			if (!(uvArea > 1e-15)) continue;
			const minU = Math.min(u0[0], u1[0], u2[0]);
			const maxU = Math.max(u0[0], u1[0], u2[0]);
			const minV = Math.min(u0[1], u1[1], u2[1]);
			const maxV = Math.max(u0[1], u1[1], u2[1]);
			const firstX = Math.max(0, Math.floor(minU * SOLID_EXIT_LOOKUP_RES - 1e-9));
			const lastX = Math.min(
				SOLID_EXIT_LOOKUP_RES - 1,
				Math.floor(maxU * SOLID_EXIT_LOOKUP_RES - 1e-9),
			);
			const firstY = Math.max(0, Math.floor(minV * SOLID_EXIT_LOOKUP_RES - 1e-9));
			const lastY = Math.min(
				SOLID_EXIT_LOOKUP_RES - 1,
				Math.floor(maxV * SOLID_EXIT_LOOKUP_RES - 1e-9),
			);
			const triPoly: P2[] = [u0, u1, u2];
			const cellArea = 1 / SOLID_EXIT_LOOKUP_RES ** 2;
			for (let cy = firstY; cy <= lastY; cy += 1) {
				for (let cx = firstX; cx <= lastX; cx += 1) {
					const poly = clipPolygon(
						triPoly,
						cx / SOLID_EXIT_LOOKUP_RES,
						(cx + 1) / SOLID_EXIT_LOOKUP_RES,
						cy / SOLID_EXIT_LOOKUP_RES,
						(cy + 1) / SOLID_EXIT_LOOKUP_RES,
					);
					if (poly.length < 3) continue;
					const centroid = polygonAreaCentroid(poly);
					if (!(centroid.area > 1e-12)) continue;
					const uvPoints: P2[] = [[centroid.x, centroid.y]];
					if (centroid.area > 0.15 * cellArea) {
						for (const vertex of poly) {
							const mid: P2 = [
								centroid.x + (vertex[0] - centroid.x) * 0.55,
								centroid.y + (vertex[1] - centroid.y) * 0.55,
							];
							if (uvPoints.length < 5) uvPoints.push(mid);
						}
					}
					const weight = (area * centroid.area) / uvArea / uvPoints.length;
					for (const uvp of uvPoints) {
						const bary = uvBarycentric(uvp, u0, u1, u2);
						if (bary === null) continue;
						const mapped = multiplySample(tri, geom, bary);
						if (mapped === null) continue;
						const sample: Sample = {
							point: mapped.point,
							normal: mapped.normal,
							area: Math.max(weight, 1e-15),
						};
						const bucket = cubeFaceUV(sample.point, sample.normal, center, half);
						if (bucket.face !== face) continue;
						const bx = Math.min(
							SOLID_EXIT_LOOKUP_RES - 1,
							Math.max(0, Math.floor(bucket.u * SOLID_EXIT_LOOKUP_RES)),
						);
						const by = Math.min(
							SOLID_EXIT_LOOKUP_RES - 1,
							Math.max(0, Math.floor(bucket.v * SOLID_EXIT_LOOKUP_RES)),
						);
						state.buckets[bucket.face]![by * SOLID_EXIT_LOOKUP_RES + bx]!.push(sample);
						sampleCount += 1;
					}
				}
			}
		}
	}
	state.samples = sampleCount;
	if (sampleCount === 0) return null;

	// --- Adaptive quadtree over the 8×8 lookup grid per face. ---
	const leaves: Leaf[] = [];
	const baseSpan = 2 ** (SOLID_EXIT_MAX_DEPTH - SOLID_EXIT_BASE_DEPTH);
	for (let face = 0; face < 6; face += 1)
		for (let y = 0; y < SOLID_EXIT_LOOKUP_RES; y += baseSpan)
			for (let x = 0; x < SOLID_EXIT_LOOKUP_RES; x += baseSpan)
				yield* buildCell(state, face, x, y, SOLID_EXIT_BASE_DEPTH, leaves, last);

	if (leaves.length === 0) return null;
	if (leaves.length > SOLID_EXIT_MAX_PATCHES) return null;

	// --- Pack lookup, support and records with one explicit layout contract. ---
	leaves.sort((a, b) =>
		a.face !== b.face ? a.face - b.face : a.y !== b.y ? a.y - b.y : a.x - b.x,
	);
	const patchCount = leaves.length;
	const lookup = new Float32Array(6 * SOLID_EXIT_LOOKUP_RES ** 2).fill(SOLID_EXIT_LOOKUP_SENTINEL);
	const intervals = SOLID_EXIT_DIRECTION_INTERVALS;
	const support = new Uint8Array(patchCount * 6 * SOLID_EXIT_INTERVALS_PER_FACE);
	const width = patchCount * SOLID_EXIT_TEXELS;
	const height = SOLID_EXIT_DIRECTION_COUNT;
	const table = new Float32Array(width * (height + 1) * 4);
	const patchReps = new Float32Array(patchCount * 3);
	leaves.forEach((leaf, patch) => {
		const span = 2 ** (SOLID_EXIT_MAX_DEPTH - leaf.depth);
		for (let dy = 0; dy < span; dy += 1)
			for (let dx = 0; dx < span; dx += 1) {
				const lx = leaf.x + dx;
				const ly = leaf.y + dy;
				if (lx >= SOLID_EXIT_LOOKUP_RES || ly >= SOLID_EXIT_LOOKUP_RES) continue;
				lookup[leaf.face * SOLID_EXIT_LOOKUP_RES ** 2 + ly * SOLID_EXIT_LOOKUP_RES + lx] = patch;
			}
		for (let s = 0; s < 6 * SOLID_EXIT_INTERVALS_PER_FACE; s += 1)
			support[s * patchCount + patch] = leaf.support[s]!;
		patchReps[patch * 3] = leaf.rep[0];
		patchReps[patch * 3 + 1] = leaf.rep[1];
		patchReps[patch * 3 + 2] = leaf.rep[2];
		for (let row = 0; row < height; row += 1) {
			const cell = leaf.cells[row]!;
			const normal = octEncode(cell.normal);
			const direction = octEncode(cell.internal);
			const base = (row * width + patch * SOLID_EXIT_TEXELS) * 4;
			if (cell.valid) {
				table[base] = cell.offset[0];
				table[base + 1] = cell.offset[1];
				table[base + 2] = cell.offset[2];
				table[base + 3] = cell.distance;
				table[base + 4] = normal[0];
				table[base + 5] = normal[1];
				table[base + 6] = direction[0];
				table[base + 7] = direction[1];
				table[base + 8] = cell.offsetA[0];
				table[base + 9] = cell.offsetA[1];
				table[base + 10] = cell.offsetA[2];
				table[base + 11] = cell.offsetB[0];
				table[base + 12] = cell.offsetB[1];
				table[base + 13] = cell.offsetB[2];
				table[base + 14] = cell.normalDUA;
				table[base + 15] = cell.normalDUB;
				table[base + 16] = cell.normalDVA;
				table[base + 17] = cell.normalDVB;
				table[base + 18] = 1 + cell.tir * 2;
				table[base + 19] = cell.branch;
			} else {
				table[base] = 0;
				table[base + 1] = 0;
				table[base + 2] = 0;
				table[base + 3] = 0;
				table[base + 4] = 0.5;
				table[base + 5] = 0.5;
				table[base + 6] = 0.5;
				table[base + 7] = 0.5;
				for (let k = 8; k < 20; k += 1) table[base + k] = 0;
			}
		}
	});
	// Metadata row: one representative entry position per patch.
	for (let patch = 0; patch < patchCount; patch += 1) {
		const base = (height * width + patch * SOLID_EXIT_TEXELS) * 4;
		table[base] = patchReps[patch * 3]!;
		table[base + 1] = patchReps[patch * 3 + 1]!;
		table[base + 2] = patchReps[patch * 3 + 2]!;
		table[base + 3] = 0;
	}

	const materialIndices = [...new Set(input.materialIndices ?? [])].sort((a, b) => a - b);
	const cpuBytes = lookup.byteLength + support.byteLength + table.byteLength;
	const scratchBytes = Math.round(
		sampleCount * 80 + triangles.length * 64 + patchCount * SOLID_EXIT_DIRECTION_COUNT * 16,
	);
	const labels = [
		'solid-navigation-table',
		'solid-navigation-adaptive',
		'solid-navigation-cube-directions',
		'solid-navigation-validated',
	];
	if (state.subdivisions > 0) labels.push('solid-navigation-subdivided');
	if (state.refusedNodes > 0 || state.refusedIntervals > 0)
		labels.push('solid-navigation-refused-cells');
	if (state.refusedIntervals > 0) labels.push('solid-navigation-cell-fallback');
	if (table.some((value, index) => index % 20 === 18 && value >= 3))
		labels.push('solid-navigation-tir-chain');
	if (input.medium.roughness > 0) labels.push('solid-navigation-rough-approximate');
	if (input.medium.refraction.kind === 'cauchy')
		labels.push('solid-navigation-dispersion-approximate');
	let invalidCells = 0;
	for (let patch = 0; patch < patchCount; patch += 1)
		for (let row = 0; row < height; row += 1)
			if (table[(row * width + patch * SOLID_EXIT_TEXELS) * 4 + 18]! < 0.5) invalidCells += 1;

	return {
		key: solidTableKey(input.mesh, input.medium.key, materialIndices),
		mesh: input.mesh,
		medium: input.medium.key,
		materialIndices,
		bounds: { min: [...bounds.min] as Vec3, max: [...bounds.max] as Vec3 },
		center,
		half,
		ior,
		patchCount,
		patchRes: SOLID_EXIT_LOOKUP_RES,
		directionFaceRes: SOLID_EXIT_DIRECTION_FACE_RES,
		directionCount: SOLID_EXIT_DIRECTION_COUNT,
		lookup,
		support,
		table,
		patchReps,
		cpuBytes,
		gpuBytes: cpuBytes,
		bytes: cpuBytes * 2,
		scratchBytes,
		transferBytes: cpuBytes,
		labels,
		stats: {
			triangles: triangles.length,
			samples: sampleCount,
			branches: branchCount,
			patches: patchCount,
			subdivisions: state.subdivisions,
			discardedPatches: state.discardedPatches,
			maxDepth: state.maxDepth,
			refusedNodes: state.refusedNodes,
			refusedIntervals: state.refusedIntervals,
			invalidCells,
			validationCasts: work.validationCasts,
			casts: work.casts,
			scratchBytes,
			milliseconds: performance.now() - started,
		},
	};
}

/**
 * Build one table synchronously. The caller supplies captured local triangles
 * and a local ray cast; the worker supplies a BVH-backed cast, tests a
 * brute-force or analytic one.
 */
export function buildSolidExitTable(input: SolidExitTableInput): SolidExitTable | null {
	const generator = buildGenerator(input);
	try {
		for (;;) {
			const step = generator.next();
			if (step.done) return step.value;
		}
	} catch (error) {
		if (error instanceof Error && error.message === 'solid-exit-work-budget') return null;
		throw error;
	}
}

/**
 * Build one table cooperatively: generation yields at bounded cast counts and
 * the async wrapper checks cancellation and gives the worker event loop a turn
 * between time slices. Returns null when cancelled or refused.
 */
export async function buildSolidExitTableCooperative(
	input: SolidExitTableInput,
	options: SolidExitBuildOptions = {},
): Promise<SolidExitTable | null> {
	const generator = buildGenerator(input);
	const sliceMs = options.sliceMs ?? 8;
	let sliceStart = performance.now();
	const aborted = () => options.signal?.aborted === true || options.cancelled?.() === true;
	try {
		for (;;) {
			if (aborted()) return null;
			const step = generator.next();
			if (step.done) return step.value;
			const now = performance.now();
			if (now - sliceStart >= sliceMs) {
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				sliceStart = performance.now();
				if (aborted()) return null;
			}
		}
	} catch (error) {
		if (error instanceof Error && error.message === 'solid-exit-work-budget') return null;
		throw error;
	}
}
