/**
 * G4 · Analytic planar cohort discovery, exact 2D launch-area clipping and
 * conditional planar transport for eligible thin-sheet -> convex-solid words.
 *
 * Physics invariants:
 * - Uses the exact production dielectric law (`sampleDielectric`,
 *   `isSmoothDielectric`, `fresnelDielectricSided`, `refractiveIndex`,
 *   `beerTransmittance`, `SHEET_IOR = 1.5`).
 * - A flat thin sheet with `roughness <= 0.045` is smooth-delta in
 *   `sampleDielectric`; summing the 64 even internal reflection orders up to
 *   `MAX_ROUGH_SHEET_BOUNCES = 128` yields exact zero-deflection transmission
 *   `P_T(cos θ) = ((1 - F) / (1 + F)) * (1 - F^128)` and exact specular
 *   reflection `P_R(cos θ) = (2F / (1 + F)) * (1 - F^127)` (up to bounce cap).
 * - For a convex planar polyhedral solid, fixing `(ω, λ)` and (for rough
 *   `roughness > 0.045`) the position-independent microfacet normals
 *   `(m_in, m_out)` makes every crossing `pane -> f_in -> f_out -> receiver`
 *   piecewise affine in 2D perpendicular launch coordinates `(u, v)`.
 * - Path length `ℓ(u, v)` inside the solid is affine in `(u, v)` (constant for
 *   parallel faces, linear for side exits and bottom `under-dielectric` exits).
 *   `∬_P exp(-σ_a · ℓ(u, v)) dA` is integrated analytically via Green's theorem.
 * - Disjoint ownership: the dispatch table freezes eligible words before any
 *   production draw; the guarded point complement suppresses ONLY deposits
 *   matching an owned word while keeping roots in `N`, exclusive energy ledgers,
 *   specular continuations, reflections, internal solid bounces (order >= 1),
 *   and all unproved/occluded paths.
 */
import {
	fresnelDielectricSided,
	ggxAlpha,
	isSmoothDielectric,
	refractiveIndex,
	sampleDielectric,
	sampleVisibleNormal,
} from '@portfolio/project-model/materials';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { intersectEmitter, type RectEmitter, tangentFrame } from '../emitters/sampling';
import { SHEET_IOR } from '../optical/sheet-optics';
import { flatSheet, type FlatSheet } from '../optics/flat-sheet';
import { queryOpticalScene } from '../optics/query';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { Interface, OpticalMaterial, SolidMedium } from '../optics/types';
import { dot, neg, toLocal, toWorld } from '../transport/context';
import { upsample } from '../transport/spectrum';
import type { AdmittedForwardSource } from './forward-source-admission';
import { evaluateForwardSkyField } from './forward-emission';
import { mediumSigmaAt, tintSpectralRgb } from './forward-scattering';
import {
	NODE_BAND,
	SPECTRAL_BUNDLE_LANES,
	WAVELENGTH_NODES,
	nodeWavelength,
	wavelengthTables,
} from './wavelength-lanes';

type Point2 = readonly [number, number];
type Poly2 = readonly Point2[];

/** Matches `MAX_ROUGH_SHEET_BOUNCES` in `forward-scattering.ts` and `wgsl/sheet.ts`. */
export const ROUGH_SHEET_BOUNCE_LIMIT = 128;

/**
 * Exact smooth-delta thin-sheet transfer matching the actual production sheet
 * law at `roughness <= 0.045`.
 *
 * `roughness === 0` is the uncapped two-interface series shared by
 * `sheet-optics.ts`, `scatterForwardSheet` and WGSL `crossSheet`/`sheetReturn`:
 * `T = (1 - F) / (1 + F)`, `R = 2F / (1 + F)`.
 *
 * `0 < roughness <= 0.045` goes through `sampleDielectric`/`crossRough`, whose
 * loop has `ROUGH_SHEET_BOUNCE_LIMIT = 128` events. At bounce 0 (entry),
 * probability `F` reflects; `1 - F` enters glass. Inside glass, each exit hit
 * reflects with identical Fresnel `F` and transmits with `1 - F`. Even bounce
 * indices `2k` inside glass (`k = 0..63`, bounce index `2k + 1 <= 127`) transmit
 * in the exact incident direction; odd internal bounce indices (`2k + 1`, bounce
 * index `2k + 2 <= 126`) exit back along the reflected direction. The remainder
 * `(1 - F) F^127` is lost at the cap, so both branches match the point law.
 */
export function smoothSheetTransfer(
	cosTheta: number,
	roughness: number,
	sheetColour: readonly [number, number, number] | null,
	lambdaNm: number | null,
): {
	readonly smooth: boolean;
	readonly transmitProb: number;
	readonly reflectProb: number;
	readonly filter: Rgb;
	readonly transmitWeight: Rgb;
} {
	const smooth =
		Number.isFinite(roughness) &&
		roughness >= 0 &&
		isSmoothDielectric({ eta: SHEET_IOR, roughness });
	const c = Math.min(1, Math.max(0, Math.abs(cosTheta)));
	if (!smooth || !(c > 1e-9)) {
		return {
			smooth,
			transmitProb: 0,
			reflectProb: 0,
			filter: [1, 1, 1],
			transmitWeight: [0, 0, 0],
		};
	}
	const f = fresnelDielectricSided(c, SHEET_IOR);
	if (f >= 1) {
		return {
			smooth: true,
			transmitProb: 0,
			reflectProb: 1,
			filter: [1, 1, 1],
			transmitWeight: [0, 0, 0],
		};
	}
	let transmitProb: number;
	let reflectProb: number;
	if (roughness === 0) {
		const denom = 1 + f;
		transmitProb = (1 - f) / denom;
		reflectProb = (2 * f) / denom;
	} else {
		// Exact geometric sums for `bounce = 0 .. ROUGH_SHEET_BOUNCE_LIMIT - 1`:
		// Transmitted at bounce = 1, 3, ..., 127 (64 terms): (1 - f)^2 * sum_{k=0}^{63} f^{2k}
		// Reflected at bounce = 0 plus 2, 4, ..., 126 (63 internal terms): f + (1 - f)^2 * f * sum_{k=0}^{62} f^{2k}
		const denom = 1 + f;
		const fPow128 = f ** ROUGH_SHEET_BOUNCE_LIMIT;
		const fPow126 = f ** (ROUGH_SHEET_BOUNCE_LIMIT - 2);
		transmitProb = ((1 - f) / denom) * (1 - fPow128);
		reflectProb = f + (((1 - f) * f) / denom) * (1 - fPow126);
	}
	const filter = sheetColour ? tintSpectralRgb(sheetColour, lambdaNm) : ([1, 1, 1] as Rgb);
	const transmitWeight: Rgb = [
		transmitProb * filter[0],
		transmitProb * filter[1],
		transmitProb * filter[2],
	];
	return {
		smooth: true,
		transmitProb: Math.max(0, transmitProb),
		reflectProb: Math.max(0, reflectProb),
		filter,
		transmitWeight,
	};
}

/** Why a thin sheet is or is not eligible for the frozen planar dispatch. */
export type PlanarSheetEligibility =
	| { readonly eligible: true; readonly roughness: number }
	| {
			readonly eligible: false;
			readonly reason:
				| 'not-thin-sheet'
				| 'invalid-roughness'
				| 'roughness-above-smooth'
				| 'missing-sheet-colour';
	  };

/**
 * Production eligibility for a planar sheet word. Reachable qualified panes always
 * carry `sheetColour` (capture supplies it), so the Fresnel planar helper is exact
 * for them at `0 <= roughness <= 0.045`. A constant-transmission sheet without a
 * colour filter follows `scatterForwardSheet`'s constant law instead, not the
 * Fresnel series, and therefore stays with the general point owner.
 */
export function planarSheetEligibility(
	surface: Interface | null | undefined,
): PlanarSheetEligibility {
	if (!surface || surface.kind !== 'thin-sheet') {
		return { eligible: false, reason: 'not-thin-sheet' };
	}
	const roughness = surface.roughness;
	if (!Number.isFinite(roughness) || roughness < 0) {
		return { eligible: false, reason: 'invalid-roughness' };
	}
	if (!isSmoothDielectric({ eta: SHEET_IOR, roughness })) {
		return { eligible: false, reason: 'roughness-above-smooth' };
	}
	if (!surface.sheetColour) {
		return { eligible: false, reason: 'missing-sheet-colour' };
	}
	return { eligible: true, roughness };
}

export const isPlanarSheetEligible = (surface: Interface | null | undefined): boolean =>
	planarSheetEligibility(surface).eligible;

/** Exact `(exp(z) - 1) / z`, free of cancellation near `z = 0`. */
export function phi1(z: number): number {
	if (Math.abs(z) < 1e-4) {
		return 1 + z * (0.5 + z * (1 / 6 + z * (1 / 24 + z / 120)));
	}
	return Math.expm1(z) / z;
}

/** Signed area of a 2D polygon (positive for counterclockwise winding). */
export function poly2SignedArea(poly: Poly2): number {
	const n = poly.length;
	if (n < 3) return 0;
	let sum = 0;
	for (let i = 0; i < n; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % n]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return 0.5 * sum;
}

/** Ensure counterclockwise winding of a simple convex polygon. */
export function ensureCcw(poly: Poly2): Point2[] {
	const copy = poly.map((p) => [p[0], p[1]] as Point2);
	if (poly2SignedArea(copy) < 0) copy.reverse();
	return copy;
}

/**
 * Sutherland–Hodgman half-plane clip: keeps points satisfying
 * `nx * u + ny * v + c >= -eps`.
 */
export function clipPolyHalfPlane(
	poly: Poly2,
	nx: number,
	ny: number,
	c: number,
	eps = 1e-11,
): Point2[] {
	const n = poly.length;
	if (n < 3) return [];
	const out: Point2[] = [];
	let prev = poly[n - 1]!;
	let prevD = nx * prev[0] + ny * prev[1] + c;
	let prevIn = prevD >= -eps;
	for (let i = 0; i < n; i++) {
		const curr = poly[i]!;
		const currD = nx * curr[0] + ny * curr[1] + c;
		const currIn = currD >= -eps;
		if (currIn !== prevIn) {
			const denom = prevD - currD;
			if (Math.abs(denom) > 1e-30) {
				const t = Math.min(1, Math.max(0, prevD / denom));
				out.push([prev[0] + t * (curr[0] - prev[0]), prev[1] + t * (curr[1] - prev[1])]);
			}
		}
		if (currIn) out.push(curr);
		prev = curr;
		prevD = currD;
		prevIn = currIn;
	}
	return out.length >= 3 ? out : [];
}

/** Intersect convex polygon `subject` with CCW convex polygon `clipper`. */
export function intersectConvexPolys(subject: Poly2, clipper: Poly2): Point2[] {
	let result: Poly2 = subject;
	const n = clipper.length;
	if (result.length < 3 || n < 3) return [];
	for (let i = 0; i < n; i++) {
		const a = clipper[i]!;
		const b = clipper[(i + 1) % n]!;
		// Inward normal for CCW edge a -> b is (-(b.y - a.y), b.x - a.x)
		const nx = -(b[1] - a[1]);
		const ny = b[0] - a[0];
		const len = Math.hypot(nx, ny);
		if (len <= 1e-14) continue;
		const unx = nx / len;
		const uny = ny / len;
		const c = -(unx * a[0] + uny * a[1]);
		result = clipPolyHalfPlane(result, unx, uny, c);
		if (result.length < 3) return [];
	}
	return result as Point2[];
}

/**
 * Exact closed-form integral `∬_P exp(a + b·u + c·v) du dv` over a convex
 * polygon `P` via the 2D Divergence Theorem.
 *
 * Handles constant (`b = c = 0`, parallel faces) and linear exponents (tilted
 * faces, side exits, bottom `under-dielectric` exits) to FP64 machine precision.
 */
export function integrateAffineExpPolygon(poly: Poly2, a: number, b: number, c: number): number {
	if (poly.length < 3) return 0;
	const ccw = poly2SignedArea(poly) >= 0 ? poly : [...poly].reverse();
	const area = poly2SignedArea(ccw);
	if (!(area > 0)) return 0;
	const g2 = b * b + c * c;
	// Compute centroid value as shift `e0` to avoid overflow/underflow in `exp`.
	let cu = 0;
	let cv = 0;
	for (const p of ccw) {
		cu += p[0];
		cv += p[1];
	}
	cu /= ccw.length;
	cv /= ccw.length;
	const eCenter = a + b * cu + c * cv;
	const scale = Math.exp(eCenter);
	if (!Number.isFinite(scale) || scale === 0) return 0;
	// If the variation across the polygon is negligible, use 2nd-order / constant form.
	let maxDelta = 0;
	for (const p of ccw) {
		const d = Math.abs(b * (p[0] - cu) + c * (p[1] - cv));
		if (d > maxDelta) maxDelta = d;
	}
	if (g2 <= 1e-24 || maxDelta < 1e-6) {
		// Exact to O(maxDelta^2) < 1e-12; even better, evaluate exact linear term (0 at centroid)
		return area * scale;
	}
	let integral = 0;
	const n = ccw.length;
	for (let i = 0; i < n; i++) {
		const p0 = ccw[i]!;
		const p1 = ccw[(i + 1) % n]!;
		const du = p1[0] - p0[0];
		const dv = p1[1] - p0[1];
		// Outward normal of CCW edge p0 -> p1 is (dv, -du) (length = edge length).
		const gDotN = b * dv - c * du;
		const gDotEdge = b * du + c * dv;
		const e0 = b * (p0[0] - cu) + c * (p0[1] - cv);
		integral += gDotN * Math.exp(e0) * phi1(gDotEdge);
	}
	return Math.max(0, (scale * integral) / g2);
}

/** One convex planar face of an optical solid in world space. */
export type SolidPlanarFace = {
	readonly faceId: number;
	/** Outward unit normal in world space. */
	readonly normal: Vec3;
	/** Plane offset `dot(normal, p) = d`. */
	readonly d: number;
	/** Ordered CCW vertices in world space (when viewed from outside along `-normal`). */
	readonly vertices: readonly Vec3[];
	/** Inward edge-plane half-spaces in 3D: `dot(edgeNormal, p) + edgeD >= 0`. */
	readonly edgePlanes: readonly { readonly normal: Vec3; readonly d: number }[];
	readonly area: number;
};

/** A certified convex polyhedral optical solid (e.g. box, prism, slab). */
export type ConvexPlanarSolid = {
	readonly occurrencePath: string;
	readonly medium: SolidMedium;
	readonly roughness: number;
	readonly regime: 'smooth-delta' | 'rough-ggx';
	readonly faces: readonly SolidPlanarFace[];
	readonly center: Vec3;
	readonly boundsMin: Vec3;
	readonly boundsMax: Vec3;
};

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const len3 = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const norm3 = (v: Vec3): Vec3 => {
	const l = len3(v);
	return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
};

/**
 * Extract certified convex planar faces from a qualified dielectric occurrence.
 * Returns `null` for curved meshes (> 12 coplanar face clusters), analytic
 * spheres, or non-convex bodies.
 */
export function extractConvexPlanarSolid(
	path: string,
	occurrence: BuiltOccurrence,
): ConvexPlanarSolid | null {
	if (occurrence.exact || occurrence.solid?.status !== 'qualified') return null;
	const { mesh, world, parity, solid } = occurrence;
	const pos = mesh.data.position;
	const m = world.elements;
	const toWorldPt = (idx: number): Vec3 => {
		const lx = pos[3 * idx]!;
		const ly = pos[3 * idx + 1]!;
		const lz = pos[3 * idx + 2]!;
		return [
			m[0]! * lx + m[4]! * ly + m[8]! * lz + m[12]!,
			m[1]! * lx + m[5]! * ly + m[9]! * lz + m[13]!,
			m[2]! * lx + m[6]! * ly + m[10]! * lz + m[14]!,
		];
	};
	// Collect triangles of dielectric ranges in world space.
	type Cluster = { normal: Vec3; d: number; points: Vec3[] };
	const clusters: Cluster[] = [];
	const allPoints: Vec3[] = [];
	const MAX_PLANES = 12;
	for (const { range, primitive } of mesh.ranges) {
		if (occurrence.materials[range.materialIndex]?.surface.kind !== 'dielectric') continue;
		const idx = primitive.indices;
		for (let t = 0; t < idx.length; t += 3) {
			const a = toWorldPt(idx[t]!);
			const b = toWorldPt(idx[parity < 0 ? t + 2 : t + 1]!);
			const c = toWorldPt(idx[parity < 0 ? t + 1 : t + 2]!);
			const cr = cross3(sub3(b, a), sub3(c, a));
			const area2 = len3(cr);
			if (!(area2 > 1e-10)) continue;
			const n: Vec3 = [cr[0] / area2, cr[1] / area2, cr[2] / area2];
			const d = dot(n, a);
			allPoints.push(a, b, c);
			let found = clusters.find((cl) => dot(cl.normal, n) > 1 - 1e-5 && Math.abs(cl.d - d) < 1e-4);
			if (!found) {
				if (clusters.length >= MAX_PLANES) return null;
				found = { normal: n, d, points: [] };
				clusters.push(found);
			}
			found.points.push(a, b, c);
		}
	}
	if (clusters.length < 4) return null;
	// Verify convexity: every vertex must lie in the negative/zero half-space of every plane.
	for (const cl of clusters) {
		for (const p of allPoints) {
			if (dot(cl.normal, p) - cl.d > 1e-4) return null;
		}
	}
	// Deduplicate points per face and compute 2D convex hull in face frame.
	const faces: SolidPlanarFace[] = [];
	for (const [faceId, cl] of clusters.entries()) {
		const [tx, bx] = tangentFrame(cl.normal);
		// Project points onto face 2D frame and compute Andrew's monotone chain hull.
		const pts2: { u: number; v: number; p: Vec3 }[] = [];
		for (const p of cl.points) {
			const u = dot(p, tx);
			const v = dot(p, bx);
			if (!pts2.some((q) => Math.hypot(q.u - u, q.v - v) < 1e-5)) {
				pts2.push({ u, v, p });
			}
		}
		if (pts2.length < 3) return null;
		pts2.sort((a, b) => (a.u !== b.u ? a.u - b.u : a.v - b.v));
		const cross2 = (
			o: { u: number; v: number },
			a: { u: number; v: number },
			b: { u: number; v: number },
		) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);
		const lower: typeof pts2 = [];
		for (const pt of pts2) {
			while (
				lower.length >= 2 &&
				cross2(lower[lower.length - 2]!, lower[lower.length - 1]!, pt) <= 1e-9
			)
				lower.pop();
			lower.push(pt);
		}
		const upper: typeof pts2 = [];
		for (let i = pts2.length - 1; i >= 0; i--) {
			const pt = pts2[i]!;
			while (
				upper.length >= 2 &&
				cross2(upper[upper.length - 2]!, upper[upper.length - 1]!, pt) <= 1e-9
			)
				upper.pop();
			upper.push(pt);
		}
		lower.pop();
		upper.pop();
		const hull = [...lower, ...upper];
		if (hull.length < 3) return null;
		// Verify winding matches outward normal (`cross(tx, bx) == cl.normal`).
		const crossFrame = dot(cross3(tx, bx), cl.normal);
		const vertices = (crossFrame >= 0 ? hull : hull.reverse()).map((h) => h.p);
		const edgePlanes: { normal: Vec3; d: number }[] = [];
		let area = 0;
		const v0 = vertices[0]!;
		for (let i = 0; i < vertices.length; i++) {
			const a = vertices[i]!;
			const b = vertices[(i + 1) % vertices.length]!;
			const edge = sub3(b, a);
			// Inward edge normal in the face plane: cross(faceNormal, edge)
			const inward = norm3(cross3(cl.normal, edge));
			edgePlanes.push({ normal: inward, d: -dot(inward, a) });
			if (i >= 1 && i + 1 < vertices.length) {
				area += 0.5 * len3(cross3(sub3(vertices[i]!, v0), sub3(vertices[i + 1]!, v0)));
			}
		}
		if (!(area > 1e-9)) return null;
		faces.push({
			faceId,
			normal: cl.normal,
			d: cl.d,
			vertices,
			edgePlanes,
			area,
		});
	}
	const { min, max } = occurrence.bounds;
	const boundsMin: Vec3 = [min.x, min.y, min.z];
	const boundsMax: Vec3 = [max.x, max.y, max.z];
	const center: Vec3 = [0.5 * (min.x + max.x), 0.5 * (min.y + max.y), 0.5 * (min.z + max.z)];
	const roughness = solid.medium.roughness;
	return {
		occurrencePath: path,
		medium: solid.medium,
		roughness,
		regime: isSmoothDielectric({ eta: 1.5, roughness }) ? 'smooth-delta' : 'rough-ggx',
		faces,
		center,
		boundsMin,
		boundsMax,
	};
}

/** One frozen eligible planar word in the dispatch table. `sheet === null` is a direct `source -> solid` word. */
export type PlanarWordEntry = {
	readonly wordId: number;
	readonly sourceId: string;
	readonly sourceKind: 'distant' | 'sky';
	readonly sheet: FlatSheet | null;
	readonly sheetRoughness: number;
	readonly sheetColour: readonly [number, number, number] | null;
	readonly solid: ConvexPlanarSolid;
	/** Conservative world-space AABB enclosing sheet (if any) + solid for repair invalidation. */
	readonly beamBoundsMin: Vec3;
	readonly beamBoundsMax: Vec3;
};

/** Frozen dispatch table built before production draws. */
export type PlanarWordDispatchTable = {
	readonly entries: readonly PlanarWordEntry[];
	/** Fast lookup by `(sourceId, sheetPath, solidPath)` for the guarded point complement. */
	readonly ownedKeySet: ReadonlySet<string>;
	readonly bySource: ReadonlyMap<string, readonly PlanarWordEntry[]>;
};

export const planarWordKey = (
	sourceId: string,
	sheetPath: string | null,
	solidPath: string,
): string => `${sourceId}\0${sheetPath ?? ''}\0${solidPath}`;

/**
 * Geometric reachability test: can a ray along `rayDir` (from distant source)
 * cross `sheet` BEFORE hitting `solid`?
 */
function distantReachesSheetThenSolid(
	sheet: FlatSheet,
	solid: ConvexPlanarSolid,
	rayDir: Vec3,
	angularRadius: number,
): boolean {
	// Check if solid lies on the downstream side of the sheet along rayDir.
	const dn = dot(rayDir, sheet.normal);
	if (Math.abs(dn) < 1e-4) return false;
	// Ray from solid center backwards along `-rayDir` to sheet plane:
	const toSheet = sub3(sheet.centre, solid.center);
	const tBack = dot(toSheet, sheet.normal) / -dn;
	if (tBack <= 0) return false;
	// Conservative radius of solid + angular expansion + sheet half-extents.
	const solidRad = 0.5 * len3(sub3(solid.boundsMax, solid.boundsMin));
	const conePad = tBack * Math.sin(angularRadius) + solidRad + 0.05;
	const hitOnSheet: Vec3 = [
		solid.center[0] - tBack * rayDir[0],
		solid.center[1] - tBack * rayDir[1],
		solid.center[2] - tBack * rayDir[2],
	];
	const rel = sub3(hitOnSheet, sheet.centre);
	const lu = len3(sheet.u);
	const lv = len3(sheet.v);
	const uProj = Math.abs(dot(rel, sheet.u)) / lu;
	const vProj = Math.abs(dot(rel, sheet.v)) / lv;
	return uProj <= lu + conePad && vProj <= lv + conePad;
}

/**
 * Conservative geometric check for hemispherical `sky` sources: does at least one
 * unoccluded sightline from `solid` reach `sheet` cleanly in a direction where
 * the sky field carries positive radiance, within a focused solid angle cone
 * (`<= maxSkyConeSr`) where planar positional integration beats general sampling?
 * Broad-aperture sky words (`sr > maxSkyConeSr`) revert to general GPU transport.
 */
const DEFAULT_MAX_SKY_PLANAR_CONE_SR = 0.05;

function skyReachesSheetThenSolid(
	scene: OpticalScene,
	sheet: FlatSheet,
	solid: ConvexPlanarSolid,
	source: Extract<AdmittedForwardSource, { readonly kind: 'sky' }>,
	maxSkyConeSr: number,
): boolean {
	const dx = sheet.centre[0] - solid.center[0];
	const dy = sheet.centre[1] - solid.center[1];
	const dz = sheet.centre[2] - solid.center[2];
	const dist = Math.hypot(dx, dy, dz);
	if (!(dist > 1e-3)) return false;
	const axis: Vec3 = [dx / dist, dy / dist, dz / dist];
	// Solid must sit clearly on one side of the sheet plane.
	if (Math.abs(dot(axis, sheet.normal)) < 0.1) return false;
	// Compute conservative solid angle of `sheet` as seen from `solid` corners:
	// broad sky cones lose in directional variance to general stochastic sampling.
	const bMin = solid.boundsMin;
	const bMax = solid.boundsMax;
	const pCorners: Vec3[] = [
		[
			sheet.centre[0] - sheet.u[0] - sheet.v[0],
			sheet.centre[1] - sheet.u[1] - sheet.v[1],
			sheet.centre[2] - sheet.u[2] - sheet.v[2],
		],
		[
			sheet.centre[0] + sheet.u[0] - sheet.v[0],
			sheet.centre[1] + sheet.u[1] - sheet.v[1],
			sheet.centre[2] + sheet.u[2] - sheet.v[2],
		],
		[
			sheet.centre[0] + sheet.u[0] + sheet.v[0],
			sheet.centre[1] + sheet.u[1] + sheet.v[1],
			sheet.centre[2] + sheet.u[2] + sheet.v[2],
		],
		[
			sheet.centre[0] - sheet.u[0] + sheet.v[0],
			sheet.centre[1] - sheet.u[1] + sheet.v[1],
			sheet.centre[2] - sheet.u[2] + sheet.v[2],
		],
	];
	let minCos = 1;
	for (let ix = 0; ix < 2; ix++) {
		const sx = ix ? bMax[0] : bMin[0];
		for (let iy = 0; iy < 2; iy++) {
			const sy = iy ? bMax[1] : bMin[1];
			for (let iz = 0; iz < 2; iz++) {
				const sz = iz ? bMax[2] : bMin[2];
				for (const pc of pCorners) {
					const vx = pc[0] - sx;
					const vy = pc[1] - sy;
					const vz = pc[2] - sz;
					const vl = Math.hypot(vx, vy, vz);
					if (!(vl > 1e-6)) {
						minCos = -1;
						break;
					}
					const c = (vx * axis[0] + vy * axis[1] + vz * axis[2]) / vl;
					if (c < minCos) minCos = c;
				}
			}
		}
	}
	const coneSr = 2 * Math.PI * (1 - Math.max(-1, minCos - 1e-3));
	if (!(coneSr <= maxSkyConeSr)) return false;
	const targets: Vec3[] = [
		sheet.centre,
		[
			sheet.centre[0] + 0.5 * sheet.u[0] + 0.5 * sheet.v[0],
			sheet.centre[1] + 0.5 * sheet.u[1] + 0.5 * sheet.v[1],
			sheet.centre[2] + 0.5 * sheet.u[2] + 0.5 * sheet.v[2],
		],
		[
			sheet.centre[0] - 0.5 * sheet.u[0] + 0.5 * sheet.v[0],
			sheet.centre[1] - 0.5 * sheet.u[1] + 0.5 * sheet.v[1],
			sheet.centre[2] - 0.5 * sheet.u[2] + 0.5 * sheet.v[2],
		],
		[
			sheet.centre[0] + 0.5 * sheet.u[0] - 0.5 * sheet.v[0],
			sheet.centre[1] + 0.5 * sheet.u[1] - 0.5 * sheet.v[1],
			sheet.centre[2] + 0.5 * sheet.u[2] - 0.5 * sheet.v[2],
		],
		[
			sheet.centre[0] - 0.5 * sheet.u[0] - 0.5 * sheet.v[0],
			sheet.centre[1] - 0.5 * sheet.u[1] - 0.5 * sheet.v[1],
			sheet.centre[2] - 0.5 * sheet.u[2] - 0.5 * sheet.v[2],
		],
	];
	for (const pt of targets) {
		const vx = pt[0] - solid.center[0];
		const vy = pt[1] - solid.center[1];
		const vz = pt[2] - solid.center[2];
		const vl = Math.hypot(vx, vy, vz);
		if (!(vl > 1e-3)) continue;
		const dir: Vec3 = [vx / vl, vy / vl, vz / vl];
		const rad = evaluateForwardSkyField(source.field, dir).radiance;
		if (!(rad[0]! + rad[1]! + rad[2]! > 1e-4)) continue;
		// Check clear line from just outside the solid toward the sheet.
		const hit = queryOpticalScene(scene, {
			kind: 'nearest',
			ignoreRefusedDielectrics: true,
			ray: {
				origin: [
					solid.center[0] + 1e-3 * dir[0],
					solid.center[1] + 1e-3 * dir[1],
					solid.center[2] + 1e-3 * dir[2],
				],
				direction: dir,
				mip: 0,
				blockBackfaces: false,
			},
		});
		if (hit.status === 'hit' && hit.hit.instancePath === solid.occurrencePath) {
			// Step past the solid's own exit face toward the sheet.
			const outHit = queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: {
					origin: [
						hit.hit.position[0] + 1e-3 * dir[0],
						hit.hit.position[1] + 1e-3 * dir[1],
						hit.hit.position[2] + 1e-3 * dir[2],
					],
					direction: dir,
					mip: 0,
					blockBackfaces: false,
				},
			});
			if (outHit.status === 'hit' && outHit.hit.instancePath === sheet.path) return true;
		} else if (hit.status === 'hit' && hit.hit.instancePath === sheet.path) {
			return true;
		}
	}
	return false;
}

/**
 * Discover eligible `(distant/sky source -> smooth-delta thin-sheet -> convex planar solid)`
 * words from the evaluated `OpticalScene`. Frozen before any production draw.
 */
export function discoverPlanarWords(
	scene: OpticalScene,
	sources: readonly AdmittedForwardSource[],
	options?: { readonly maxSkyConeSr?: number },
): PlanarWordDispatchTable {
	const maxSkyConeSr = options?.maxSkyConeSr ?? DEFAULT_MAX_SKY_PLANAR_CONE_SR;
	const sheets: {
		sheet: FlatSheet;
		roughness: number;
		colour: readonly [number, number, number] | null;
	}[] = [];
	for (const [path, occ] of scene.occurrences) {
		const surf = occ.materials[0]?.surface;
		// Use the same exact-law eligibility as the guarded point complement. Only
		// smooth-delta sheets with a colour filter (`roughness <= 0.045`) preserve
		// parallel rays; synthetic constant-transmission sheets stay general.
		const eligibility = planarSheetEligibility(surf);
		if (!eligibility.eligible) continue;
		if (new Set(occ.materials.map((m) => m?.id)).size !== 1) continue;
		const roughness = eligibility.roughness;
		const { min, max } = occ.bounds;
		const s = flatSheet(scene, path, [min.x, min.y, min.z], [max.x, max.y, max.z]);
		if (!s) continue;
		const face = s.hits[0].mediumInterface;
		const colour = face.kind === 'thin-sheet' ? (face.sheetColour ?? null) : null;
		sheets.push({ sheet: s, roughness, colour });
	}
	const solids: ConvexPlanarSolid[] = [];
	for (const [path, occ] of scene.occurrences) {
		const s = extractConvexPlanarSolid(path, occ);
		if (s) solids.push(s);
	}
	const entries: PlanarWordEntry[] = [];
	const ownedKeySet = new Set<string>();
	const bySource = new Map<string, PlanarWordEntry[]>();
	for (const source of sources) {
		if (source.kind !== 'distant' && source.kind !== 'sky') continue;
		if ('shadow' in source && source.shadow === false) continue;
		if (source.kind === 'distant') {
			const irrMag = Math.max(
				Math.abs(source.irradiance[0] ?? 0),
				Math.abs(source.irradiance[1] ?? 0),
				Math.abs(source.irradiance[2] ?? 0),
			);
			if (!(irrMag >= 1e-2)) continue;
		}
		if (source.kind === 'distant')
			for (const solid of solids) {
				// Direct `distant -> convex planar solid` word (no intervening sheet, e.g. sun over
				// an open-top gallery wall or in an outdoor court). Only admit when at least one
				// sample point on the solid has a clear line of sight to the source (avoiding wasted
				// work in fully shadowed interiors while remaining exact whenever exposed).
				const testPts: Vec3[] = [
					solid.center,
					...solid.faces.map((f): Vec3 => {
						const n = f.vertices.length;
						let sx = 0,
							sy = 0,
							sz = 0;
						for (const v of f.vertices) {
							sx += v[0];
							sy += v[1];
							sz += v[2];
						}
						return [
							sx / n + 1e-3 * f.normal[0],
							sy / n + 1e-3 * f.normal[1],
							sz / n + 1e-3 * f.normal[2],
						];
					}),
				];
				const bMin = solid.boundsMin;
				const bMax = solid.boundsMax;
				for (let ix = 0; ix < 2; ix++)
					for (let iy = 0; iy < 2; iy++)
						for (let iz = 0; iz < 2; iz++)
							testPts.push([
								ix ? bMax[0] : bMin[0],
								iy ? bMax[1] : bMin[1],
								iz ? bMax[2] : bMin[2],
							]);
				const toward = source.cone.direction;
				let anyDirect = false;
				for (const pt of testPts) {
					const up = queryOpticalScene(scene, {
						kind: 'nearest',
						ignoreRefusedDielectrics: true,
						ray: {
							origin: [
								pt[0] + 1e-3 * toward[0],
								pt[1] + 1e-3 * toward[1],
								pt[2] + 1e-3 * toward[2],
							],
							direction: toward,
							mip: 0,
							blockBackfaces: true,
						},
					});
					if (up.status === 'clear') {
						anyDirect = true;
						break;
					}
				}
				if (!anyDirect) continue;
				const directEntry: PlanarWordEntry = {
					wordId: entries.length,
					sourceId: source.sourceId,
					sourceKind: source.kind,
					sheet: null,
					sheetRoughness: 0,
					sheetColour: null,
					solid,
					beamBoundsMin: solid.boundsMin,
					beamBoundsMax: solid.boundsMax,
				};
				entries.push(directEntry);
				ownedKeySet.add(planarWordKey(source.sourceId, null, solid.occurrencePath));
				const dList = bySource.get(source.sourceId) ?? [];
				dList.push(directEntry);
				bySource.set(source.sourceId, dList);
			}
		for (const { sheet, roughness, colour } of sheets) {
			for (const solid of solids) {
				if (source.kind === 'distant') {
					const rayDir = neg(source.cone.direction);
					if (!distantReachesSheetThenSolid(sheet, solid, rayDir, source.cone.angularRadius)) {
						continue;
					}
				} else {
					if (!skyReachesSheetThenSolid(scene, sheet, solid, source, maxSkyConeSr)) {
						continue;
					}
				}
				const wordId = entries.length;
				const sheetCorners = [
					[
						sheet.centre[0] - sheet.u[0] - sheet.v[0],
						sheet.centre[1] - sheet.u[1] - sheet.v[1],
						sheet.centre[2] - sheet.u[2] - sheet.v[2],
					],
					[
						sheet.centre[0] + sheet.u[0] + sheet.v[0],
						sheet.centre[1] + sheet.u[1] + sheet.v[1],
						sheet.centre[2] + sheet.u[2] + sheet.v[2],
					],
					[
						sheet.centre[0] + sheet.u[0] - sheet.v[0],
						sheet.centre[1] + sheet.u[1] - sheet.v[1],
						sheet.centre[2] + sheet.u[2] - sheet.v[2],
					],
					[
						sheet.centre[0] - sheet.u[0] + sheet.v[0],
						sheet.centre[1] - sheet.u[1] + sheet.v[1],
						sheet.centre[2] - sheet.u[2] + sheet.v[2],
					],
				] as const;
				const beamBoundsMin: Vec3 = [
					Math.min(solid.boundsMin[0], ...sheetCorners.map((p) => p[0])),
					Math.min(solid.boundsMin[1], ...sheetCorners.map((p) => p[1])),
					Math.min(solid.boundsMin[2], ...sheetCorners.map((p) => p[2])),
				];
				const beamBoundsMax: Vec3 = [
					Math.max(solid.boundsMax[0], ...sheetCorners.map((p) => p[0])),
					Math.max(solid.boundsMax[1], ...sheetCorners.map((p) => p[1])),
					Math.max(solid.boundsMax[2], ...sheetCorners.map((p) => p[2])),
				];
				const entry: PlanarWordEntry = {
					wordId,
					sourceId: source.sourceId,
					sourceKind: source.kind,
					sheet,
					sheetRoughness: roughness,
					sheetColour: colour,
					solid,
					beamBoundsMin,
					beamBoundsMax,
				};
				entries.push(entry);
				ownedKeySet.add(planarWordKey(source.sourceId, sheet.path, solid.occurrencePath));
				const list = bySource.get(source.sourceId) ?? [];
				list.push(entry);
				bySource.set(source.sourceId, list);
			}
		}
	}
	return { entries, ownedKeySet, bySource };
}

/**
 * Refract direction `d` (unit vector pointing along travel) across surface with
 * outward normal `n` (pointing into the medium we are leaving if `dot(d, n) < 0`,
 * or entering if `dot(d, n) > 0`), with relative IOR `eta = n_transmitted / n_incident`.
 */
function refractDir(d: Vec3, n: Vec3, eta: number): Vec3 | null {
	const wo = neg(d);
	const c = dot(n, wo);
	const m = c >= 0 ? n : neg(n);
	const ci = Math.abs(c);
	const sin2 = Math.max(0, 1 - ci * ci) / (eta * eta);
	if (sin2 >= 1) return null;
	const ct = Math.sqrt(1 - sin2);
	const k = ci / eta - ct;
	return norm3([-wo[0] / eta + k * m[0], -wo[1] / eta + k * m[1], -wo[2] / eta + k * m[2]]);
}

/**
 * Evaluate a single entry-face -> exit-face refracted beam for one `(word, d0, lambdaNm)`
 * draw, returning the exact 2D clipped launch polygon `P_beam` in perpendicular launch
 * coordinates `(u, v)` around `solid.center`, plus the exact affine exit mapping and
 * affine glass thickness `ℓ(u, v) = l0 + lu·u + lv·v`.
 */
export type RefractedPlanarBeam = {
	readonly entryFaceId: number;
	readonly exitFaceId: number;
	/** Orthonormal launch basis `(eu, ev, d0)` centered at `origin = solid.center`. */
	readonly origin: Vec3;
	readonly eu: Vec3;
	readonly ev: Vec3;
	readonly d0: Vec3;
	readonly dGlass: Vec3;
	readonly dExit: Vec3;
	/** Conditioned transmission weight (sheet * entry * exit, excluding Beer & source radiance). */
	readonly throughput: number;
	/** 2D convex polygon in `(u, v)` surviving sheet ∩ entryFace ∩ exitFace. */
	readonly launchPoly: readonly Point2[];
	/** Affine map from `(u, v)` to exit point on `f_out`: `pOut(u, v) = pOut0 + u*pOutU + v*pOutV`. */
	readonly pOut0: Vec3;
	readonly pOutU: Vec3;
	readonly pOutV: Vec3;
	/** Affine glass path length `ℓ(u, v) = l0 + lu*u + lv*v`. */
	readonly l0: number;
	readonly lu: number;
	readonly lv: number;
	/** Beer attenuation coefficient `σ_a(λ)` (m⁻¹). */
	readonly sigmaA: number;
	/** Distance from `p0` to sheet plane along `d0`: `tSheet(u, v) = ts0 + tsu*u + tsv*v`. */
	readonly ts0: number;
	readonly tsu: number;
	readonly tsv: number;
	/** Distance from `p0` to entry face along `d0`: `tIn(u, v) = ti0 + tiu*u + tiv*v`. */
	readonly ti0: number;
	readonly tiu: number;
	readonly tiv: number;
	/** Every stretch inside the solid that ends on one of its faces, where the light goes on. */
	readonly legs: readonly GlassLeg[];
};

/** A stretch inside the solid, over the launch plane: from `p(u, v)` along `dir` for `l(u, v)`. */
export type GlassLeg = {
	readonly p0: Vec3;
	readonly pU: Vec3;
	readonly pV: Vec3;
	readonly dir: Vec3;
	readonly l0: number;
	readonly lu: number;
	readonly lv: number;
};

/**
 * Compute all surviving `(entryFace, exitFace)` refracted beams for one direction
 * `d0` (unit travel direction from source), wavelength `lambdaNm`, and optional
 * GGX microfacet draws `(u1In, u2In, u1Out, u2Out)` when `solid.regime === 'rough-ggx'`.
 */
export function buildRefractedPlanarBeams(
	word: PlanarWordEntry,
	d0: Vec3,
	lambdaNm: number,
	ggxDraws?: readonly [number, number, number, number],
): RefractedPlanarBeam[] {
	const { sheet, solid } = word;
	let wSheet = 1;
	let ts0Sheet = 0;
	let tsuSheet = 0;
	let tsvSheet = 0;
	let pS0: Vec3 = [0, 0, 0];
	let pSU: Vec3 = [0, 0, 0];
	let pSV: Vec3 = [0, 0, 0];
	let sheetPlanes: readonly { hn: Vec3; hd: number }[] = [];
	const ior = refractiveIndex(solid.medium.refraction, lambdaNm / 1000);
	const sigmaA = mediumSigmaAt(solid.medium, lambdaNm)[0];
	const origin = solid.center;
	const [eu, ev] = tangentFrame(d0);

	if (sheet) {
		const dnSheet = dot(d0, sheet.normal);
		if (Math.abs(dnSheet) < 1e-6) return [];
		const sheetTransfer = smoothSheetTransfer(
			Math.abs(dnSheet),
			word.sheetRoughness,
			word.sheetColour,
			lambdaNm,
		);
		if (!sheetTransfer.smooth || !(sheetTransfer.transmitWeight[0] > 0)) return [];
		// Spectral sheet weight is scalar at `lambdaNm` (tintSpectralRgb gives equal channels).
		wSheet = sheetTransfer.transmitWeight[0];
		// Sheet plane: dot(n_s, p0 + t*d0) = dot(n_s, sheet.centre)
		// => tSheet(u, v) = ts0 + tsu*u + tsv*v
		const sheetD = dot(sheet.normal, sheet.centre);
		ts0Sheet = (sheetD - dot(sheet.normal, origin)) / dnSheet;
		tsuSheet = -dot(sheet.normal, eu) / dnSheet;
		tsvSheet = -dot(sheet.normal, ev) / dnSheet;
		pS0 = [
			origin[0] + ts0Sheet * d0[0],
			origin[1] + ts0Sheet * d0[1],
			origin[2] + ts0Sheet * d0[2],
		];
		pSU = [eu[0] + tsuSheet * d0[0], eu[1] + tsuSheet * d0[1], eu[2] + tsuSheet * d0[2]];
		pSV = [ev[0] + tsvSheet * d0[0], ev[1] + tsvSheet * d0[1], ev[2] + tsvSheet * d0[2]];
		const lu2 = dot(sheet.u, sheet.u);
		const lv2 = dot(sheet.v, sheet.v);
		// Sheet 4 half-spaces: |dot(p - centre, u)| <= lu2, |dot(p - centre, v)| <= lv2.
		sheetPlanes = [
			{ hn: sheet.u, hd: lu2 - dot(sheet.u, sheet.centre) },
			{ hn: neg(sheet.u), hd: lu2 + dot(sheet.u, sheet.centre) },
			{ hn: sheet.v, hd: lv2 - dot(sheet.v, sheet.centre) },
			{ hn: neg(sheet.v), hd: lv2 + dot(sheet.v, sheet.centre) },
		];
	}
	// Helper: 2D half-plane constraints for a 3D half-space `dot(hn, p(u,v)) + hd >= 0`
	// given affine point `p(u, v) = p0 + u*pU + v*pV`.
	const clipAffineHalfSpace = (
		poly: Poly2,
		hn: Vec3,
		hd: number,
		p0: Vec3,
		pU: Vec3,
		pV: Vec3,
	): Point2[] => {
		const nx = dot(hn, pU);
		const ny = dot(hn, pV);
		const c = dot(hn, p0) + hd;
		return clipPolyHalfPlane(poly, nx, ny, c);
	};

	const beams: RefractedPlanarBeam[] = [];
	const alpha = solid.regime === 'rough-ggx' ? ggxAlpha(solid.roughness, 0) : 0;

	for (const fIn of solid.faces) {
		const dnIn = dot(d0, fIn.normal);
		// Entry faces have outward normal opposing travel direction `d0`.
		if (!(dnIn < -1e-7)) continue;
		let dGlass: Vec3 | null = null;
		let wIn = 0;
		if (solid.regime === 'smooth-delta') {
			const fRef = fresnelDielectricSided(-dnIn, ior);
			wIn = 1 - fRef;
			if (!(wIn > 0)) continue;
			dGlass = refractDir(d0, fIn.normal, ior);
			if (!dGlass) continue;
		} else {
			if (!ggxDraws || alpha === 0) continue;
			const [txIn, bxIn] = tangentFrame(fIn.normal);
			const woL = toLocal(neg(d0), txIn, bxIn, fIn.normal) as [number, number, number];
			if (!(woL[2] > 0)) continue;
			const m = sampleVisibleNormal(woL, alpha, ggxDraws[0], ggxDraws[1]);
			const om = woL[0] * m[0] + woL[1] * m[1] + woL[2] * m[2];
			const pT = 1 - fresnelDielectricSided(om, ior);
			if (!(pT > 0)) continue;
			const s = sampleDielectric(
				{ eta: ior, roughness: solid.roughness },
				woL,
				1, // force transmission branch; conditioned by `pT`
				ggxDraws[0],
				ggxDraws[1],
				'importance',
			);
			if (!s || s.event !== 'transmission' || !(s.pdf > 0)) continue;
			wIn = pT * ((s.f * Math.abs(s.wi[2])) / s.pdf);
			if (!(wIn > 0)) continue;
			dGlass = norm3(toWorld(s.wi as Vec3, txIn, bxIn, fIn.normal));
		}

		// Project `fIn` vertices directly into 2D launch coordinates `(u, v)`.
		let polyIn: Point2[] = ensureCcw(
			fIn.vertices.map((v) => {
				const rel = sub3(v, origin);
				return [dot(rel, eu), dot(rel, ev)] as Point2;
			}),
		);
		// Clip against sheet aperture.
		for (const sp of sheetPlanes) {
			polyIn = clipAffineHalfSpace(polyIn, sp.hn, sp.hd, pS0, pSU, pSV);
			if (polyIn.length < 3) break;
		}
		if (polyIn.length < 3) continue;

		// Affine entry plane: tIn(u, v) = (fIn.d - dot(fIn.normal, origin + u*eu + v*ev)) / dnIn
		const ti0 = (fIn.d - dot(fIn.normal, origin)) / dnIn;
		const tiu = -dot(fIn.normal, eu) / dnIn;
		const tiv = -dot(fIn.normal, ev) / dnIn;
		const ts0 = sheet ? ts0Sheet : ti0;
		const tsu = sheet ? tsuSheet : tiu;
		const tsv = sheet ? tsvSheet : tiv;
		// Enforce ray meets sheet BEFORE entry face (`tIn(u,v) - tSheet(u,v) >= 0`).
		if (sheet) {
			polyIn = clipPolyHalfPlane(polyIn, tiu - tsu, tiv - tsv, ti0 - ts0);
			if (polyIn.length < 3) continue;
		}

		const pIn0: Vec3 = [origin[0] + ti0 * d0[0], origin[1] + ti0 * d0[1], origin[2] + ti0 * d0[2]];
		const pInU: Vec3 = [eu[0] + tiu * d0[0], eu[1] + tiu * d0[1], eu[2] + tiu * d0[2]];
		const pInV: Vec3 = [ev[0] + tiv * d0[0], ev[1] + tiv * d0[1], ev[2] + tiv * d0[2]];

		// Front-face Fresnel specular reflection beam for `smooth-delta` solids (crucial at
		// grazing incidence where dielectric Fresnel reflection approaches 90%+!).
		if (solid.regime === 'smooth-delta') {
			const fRefFront = fresnelDielectricSided(-dnIn, ior);
			const wFrontRefl = wSheet * fRefFront;
			if (wFrontRefl > 1e-9 && poly2SignedArea(polyIn) > 1e-12) {
				const dFrontRefl = norm3([
					d0[0] - 2 * dnIn * fIn.normal[0],
					d0[1] - 2 * dnIn * fIn.normal[1],
					d0[2] - 2 * dnIn * fIn.normal[2],
				]);
				beams.push({
					entryFaceId: fIn.faceId,
					exitFaceId: fIn.faceId,
					d0,
					dGlass,
					dExit: dFrontRefl,
					throughput: wFrontRefl,
					origin,
					eu,
					ev,
					launchPoly: polyIn,
					pOut0: pIn0,
					pOutU: pInU,
					pOutV: pInV,
					l0: 0,
					lu: 0,
					lv: 0,
					sigmaA: 0,
					ts0,
					tsu,
					tsv,
					ti0,
					tiu,
					tiv,
					legs: [],
				});
			}
		}

		for (const fOut of solid.faces) {
			if (fOut.faceId === fIn.faceId) continue;
			const dnOut = dot(dGlass, fOut.normal);
			// Exit faces have outward normal aligned with `dGlass`.
			if (!(dnOut > 1e-7)) continue;
			let dExit: Vec3 | null = null;
			let wOut = 0;
			if (solid.regime === 'smooth-delta') {
				const fRef = fresnelDielectricSided(dnOut, 1 / ior);
				wOut = 1 - fRef;
				if (!(wOut > 0)) continue;
				dExit = refractDir(dGlass, neg(fOut.normal), 1 / ior);
				if (!dExit) continue;
			} else {
				if (alpha === 0) continue;
				const invN = neg(fOut.normal);
				const [txOut, bxOut] = tangentFrame(invN);
				const woL = toLocal(neg(dGlass), txOut, bxOut, invN) as [number, number, number];
				if (!(woL[2] > 0)) continue;
				const m = sampleVisibleNormal(woL, alpha, ggxDraws![2], ggxDraws![3]);
				const om = woL[0] * m[0] + woL[1] * m[1] + woL[2] * m[2];
				const pT = 1 - fresnelDielectricSided(om, 1 / ior);
				if (!(pT > 0)) continue;
				const s = sampleDielectric(
					{ eta: 1 / ior, roughness: solid.roughness },
					woL,
					1,
					ggxDraws![2],
					ggxDraws![3],
					'importance',
				);
				if (!s || s.event !== 'transmission' || !(s.pdf > 0)) continue;
				wOut = pT * ((s.f * Math.abs(s.wi[2])) / s.pdf);
				if (!(wOut > 0)) continue;
				dExit = norm3(toWorld(s.wi as Vec3, txOut, bxOut, invN));
			}

			// Glass path length `ℓ(u, v) = (fOut.d - dot(fOut.normal, pIn(u, v))) / dnOut`.
			const l0 = (fOut.d - dot(fOut.normal, pIn0)) / dnOut;
			const lu = -dot(fOut.normal, pInU) / dnOut;
			const lv = -dot(fOut.normal, pInV) / dnOut;
			const pOut0: Vec3 = [
				pIn0[0] + l0 * dGlass[0],
				pIn0[1] + l0 * dGlass[1],
				pIn0[2] + l0 * dGlass[2],
			];
			const pOutU: Vec3 = [
				pInU[0] + lu * dGlass[0],
				pInU[1] + lu * dGlass[1],
				pInU[2] + lu * dGlass[2],
			];
			const pOutV: Vec3 = [
				pInV[0] + lv * dGlass[0],
				pInV[1] + lv * dGlass[1],
				pInV[2] + lv * dGlass[2],
			];
			// Clip `polyIn` against `ℓ(u, v) >= 0` and all inward edge planes of `fOut`.
			let polyOut = clipPolyHalfPlane(polyIn, lu, lv, l0);
			if (polyOut.length < 3) continue;
			for (const ep of fOut.edgePlanes) {
				polyOut = clipAffineHalfSpace(polyOut, ep.normal, ep.d, pOut0, pOutU, pOutV);
				if (polyOut.length < 3) break;
			}
			if (polyOut.length < 3 || !(poly2SignedArea(polyOut) > 1e-12)) continue;
			beams.push({
				entryFaceId: fIn.faceId,
				exitFaceId: fOut.faceId,
				origin,
				eu,
				ev,
				d0,
				dGlass,
				dExit,
				throughput: wSheet * wIn * wOut,
				launchPoly: polyOut,
				pOut0,
				pOutU,
				pOutV,
				l0,
				lu,
				lv,
				sigmaA,
				ts0,
				tsu,
				tsv,
				ti0,
				tiu,
				tiv,
				legs: [{ p0: pIn0, pU: pInU, pV: pInV, dir: dGlass, l0, lu, lv }],
			});
		}

		// Also emit `order = 1` internal reflection beams (`fIn -> fBounce(R/TIR) -> fOut` and
		// `fIn -> fBounce(R/TIR) -> under-dielectric`), which capture 100% TIR caustics such as
		// top-face entry reflecting off a side/west face straight onto `under-dielectric` or floor!
		if (solid.regime === 'smooth-delta') {
			for (const fBounce of solid.faces) {
				if (fBounce.faceId === fIn.faceId) continue;
				const dnB = dot(dGlass, fBounce.normal);
				if (!(dnB > 1e-7)) continue;
				const wRef = fresnelDielectricSided(dnB, 1 / ior);
				if (!(wRef > 1e-6)) continue;
				const lb0 = (fBounce.d - dot(fBounce.normal, pIn0)) / dnB;
				const lbu = -dot(fBounce.normal, pInU) / dnB;
				const lbv = -dot(fBounce.normal, pInV) / dnB;
				const pB0: Vec3 = [
					pIn0[0] + lb0 * dGlass[0],
					pIn0[1] + lb0 * dGlass[1],
					pIn0[2] + lb0 * dGlass[2],
				];
				const pBU: Vec3 = [
					pInU[0] + lbu * dGlass[0],
					pInU[1] + lbu * dGlass[1],
					pInU[2] + lbu * dGlass[2],
				];
				const pBV: Vec3 = [
					pInV[0] + lbv * dGlass[0],
					pInV[1] + lbv * dGlass[1],
					pInV[2] + lbv * dGlass[2],
				];
				let polyB = clipPolyHalfPlane(polyIn, lbu, lbv, lb0);
				if (polyB.length < 3) continue;
				for (const ep of fBounce.edgePlanes) {
					polyB = clipAffineHalfSpace(polyB, ep.normal, ep.d, pB0, pBU, pBV);
					if (polyB.length < 3) break;
				}
				if (polyB.length < 3 || !(poly2SignedArea(polyB) > 1e-12)) continue;
				const toBounce: GlassLeg = {
					p0: pIn0,
					pU: pInU,
					pV: pInV,
					dir: dGlass,
					l0: lb0,
					lu: lbu,
					lv: lbv,
				};
				const dGlass2 = norm3([
					dGlass[0] - 2 * dnB * fBounce.normal[0],
					dGlass[1] - 2 * dnB * fBounce.normal[1],
					dGlass[2] - 2 * dnB * fBounce.normal[2],
				]);
				// 1a) Order-1 internal-contact beam (`exitFaceId = -1`, e.g. top -> west TIR -> plinth:under-dielectric)
				beams.push({
					entryFaceId: fIn.faceId,
					exitFaceId: -1,
					origin,
					eu,
					ev,
					d0,
					dGlass: dGlass2,
					dExit: dGlass2,
					throughput: wSheet * wIn * wRef,
					launchPoly: polyB,
					pOut0: pB0,
					pOutU: pBU,
					pOutV: pBV,
					l0: lb0,
					lu: lbu,
					lv: lbv,
					sigmaA,
					ts0,
					tsu,
					tsv,
					ti0,
					tiu,
					tiv,
					legs: [toBounce],
				});
				// 1b) Order-1 exit beams (`fBounce(R) -> fOut(T)`)
				for (const fOut of solid.faces) {
					if (fOut.faceId === fBounce.faceId) continue;
					const dnOut2 = dot(dGlass2, fOut.normal);
					if (!(dnOut2 > 1e-7)) continue;
					const wOut2 = 1 - fresnelDielectricSided(dnOut2, 1 / ior);
					if (!(wOut2 > 1e-6)) continue;
					const dExit2 = refractDir(dGlass2, neg(fOut.normal), 1 / ior);
					if (!dExit2) continue;
					const l20 = (fOut.d - dot(fOut.normal, pB0)) / dnOut2;
					const l2u = -dot(fOut.normal, pBU) / dnOut2;
					const l2v = -dot(fOut.normal, pBV) / dnOut2;
					const pOut20: Vec3 = [
						pB0[0] + l20 * dGlass2[0],
						pB0[1] + l20 * dGlass2[1],
						pB0[2] + l20 * dGlass2[2],
					];
					const pOut2U: Vec3 = [
						pBU[0] + l2u * dGlass2[0],
						pBU[1] + l2u * dGlass2[1],
						pBU[2] + l2u * dGlass2[2],
					];
					const pOut2V: Vec3 = [
						pBV[0] + l2v * dGlass2[0],
						pBV[1] + l2v * dGlass2[1],
						pBV[2] + l2v * dGlass2[2],
					];
					let polyOut2 = clipPolyHalfPlane(polyB, l2u, l2v, l20);
					if (polyOut2.length < 3) continue;
					for (const ep of fOut.edgePlanes) {
						polyOut2 = clipAffineHalfSpace(polyOut2, ep.normal, ep.d, pOut20, pOut2U, pOut2V);
						if (polyOut2.length < 3) break;
					}
					if (polyOut2.length < 3 || !(poly2SignedArea(polyOut2) > 1e-12)) continue;
					beams.push({
						entryFaceId: fIn.faceId,
						exitFaceId: fOut.faceId,
						origin,
						eu,
						ev,
						d0,
						dGlass: dGlass2,
						dExit: dExit2,
						throughput: wSheet * wIn * wRef * wOut2,
						launchPoly: polyOut2,
						pOut0: pOut20,
						pOutU: pOut2U,
						pOutV: pOut2V,
						l0: lb0 + l20,
						lu: lbu + l2u,
						lv: lbv + l2v,
						sigmaA,
						ts0,
						tsu,
						tsv,
						ti0,
						tiu,
						tiv,
						legs: [
							toBounce,
							{ p0: pB0, pU: pBU, pV: pBV, dir: dGlass2, l0: l20, lu: l2u, lv: l2v },
						],
					});
				}
			}
		}

		// Also emit the 1-interface internal-contact beam (`exitFaceId = -1`) for opaque
		// surfaces in resting contact with the solid (e.g. `plinth-glass-block:under-dielectric`),
		// where the ray traveling along `dGlass` hits the opaque receiver while still inside the solid.
		beams.push({
			entryFaceId: fIn.faceId,
			exitFaceId: -1,
			origin,
			eu,
			ev,
			d0,
			dGlass,
			dExit: dGlass,
			throughput: wSheet * wIn,
			launchPoly: polyIn,
			pOut0: pIn0,
			pOutU: pInU,
			pOutV: pInV,
			l0: 0,
			lu: 0,
			lv: 0,
			sigmaA,
			ts0,
			tsu,
			tsv,
			ti0,
			tiu,
			tiv,
			legs: [],
		});
	}
	return beams;
}

/**
 * Evaluate exact clipped launch-area integral of `beam` landing on one planar
 * receiver triangle `(a, b, c)` with outward receiver normal `recvNormal`,
 * verifying visibility against `scene` (analytic Green's theorem when certified
 * unoccluded, or unbiased stratified V1 BVH check inside the clipped polygon
 * when any blocker overlaps the beam).
 *
 * Returns `{ flux, clippedArea, occludedCheck }` where `flux` is the integrated
 * `∬_P exp(-σ_a ℓ(u, v)) · V(u, v) du dv` multiplied by `beam.throughput`.
 */
export type SceneBlockerTri = {
	readonly occurrencePath: string;
	readonly minX: number;
	readonly minY: number;
	readonly minZ: number;
	readonly maxX: number;
	readonly maxY: number;
	readonly maxZ: number;
	readonly verts: readonly [Vec3, Vec3, Vec3] | null;
};

export type SceneBlockerFace = {
	readonly normal: Vec3;
	readonly d: number;
	/** Convex polygon vertices (CCW looking from `normal` side) when this face is convex. */
	readonly vertices: readonly Vec3[];
	readonly edgePlanes: readonly { readonly normal: Vec3; readonly d: number }[];
};

export type SceneBlockerOccurrence = {
	readonly occurrencePath: string;
	readonly minX: number;
	readonly minY: number;
	readonly minZ: number;
	readonly maxX: number;
	readonly maxY: number;
	readonly maxZ: number;
	readonly triangles: readonly SceneBlockerTri[];
	/** Opaque convex faces (for exact O(1) full-beam occlusion skipping, e.g. plinths under solids). */
	readonly opaqueFaces: readonly SceneBlockerFace[];
	/** An area lamp: no surface of the World, but light ends at the face that shines. */
	readonly emitter?: RectEmitter;
};

function emitterBlocker(emitter: RectEmitter, index: number): SceneBlockerOccurrence {
	const { center, u, v } = emitter;
	const occurrencePath = `\0emitter:${index}`;
	const at = (s: number, t: number): Vec3 => [
		center[0] + s * u[0] + t * v[0],
		center[1] + s * u[1] + t * v[1],
		center[2] + s * u[2] + t * v[2],
	];
	const triangles = [
		[at(-1, -1), at(1, -1), at(1, 1)] as const,
		[at(-1, -1), at(1, 1), at(-1, 1)] as const,
	].map((verts) => ({ occurrencePath, ...boundsOf(verts), verts }));
	return {
		occurrencePath,
		...boundsOf([at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)]),
		triangles,
		opaqueFaces: [],
		emitter,
	};
}
function boundsOf(points: readonly Vec3[]) {
	const along = (k: 0 | 1 | 2) => points.map((p) => p[k]);
	return {
		minX: Math.min(...along(0)),
		minY: Math.min(...along(1)),
		minZ: Math.min(...along(2)),
		maxX: Math.max(...along(0)),
		maxY: Math.max(...along(1)),
		maxZ: Math.max(...along(2)),
	};
}

/** How far a vertex may be from the plane, or from an edge, of a face that it belongs to. */
const FLAT_M = 1e-6;

/** Light ends on every point of a surface of this material. A mask or a tint may let some through. */
function coversAll(material: OpticalMaterial | null | undefined): boolean {
	return material?.surface.kind === 'opaque' && material.coverage === null;
}

/**
 * Whether triangles in one plane leave no opening inside a convex outline. Seen from one side, every
 * edge that two of them do not share has to lie on the outline: then the same number of triangles is
 * over each point inside. Areas cannot tell, for an overlap makes up for a hole. An edge that ends
 * in the middle of another counts as open, so such a face is not certified and its light is sampled.
 */
export function tilesFill(
	tiles: readonly (readonly [Vec3, Vec3, Vec3])[],
	normal: Vec3,
	edges: SceneBlockerFace['edgePlanes'],
): boolean {
	const open = new Map<string, { readonly ends: readonly [Vec3, Vec3]; more: number }>();
	for (const [a, b, c] of tiles) {
		const turned = dot(cross3(sub3(b, a), sub3(c, a)), normal) >= 0 ? [a, b, c] : [a, c, b];
		for (let i = 0; i < 3; i++) {
			const ends = [turned[i]!, turned[(i + 1) % 3]!] as const;
			const [from, to] = ends.map((p) => p.join());
			const forth = from! < to!;
			const key = forth ? `${from}|${to}` : `${to}|${from}`;
			const edge = open.get(key) ?? { ends, more: 0 };
			edge.more += forth ? 1 : -1;
			open.set(key, edge);
		}
	}
	return (
		tiles.length > 0 &&
		[...open.values()].every(
			({ ends, more }) =>
				more === 0 ||
				edges.some((edge) => ends.every((p) => Math.abs(dot(edge.normal, p) + edge.d) <= FLAT_M)),
		)
	);
}

/** Pre-extract world-space per-triangle AABBs for exact conservative blocker frustum culling
 * (so a wall with a window cutout never triggers false-positive occlusion across its opening). */
export function buildSceneBlockerIndex(
	scene: OpticalScene,
	emitters: readonly RectEmitter[] = [],
): readonly SceneBlockerOccurrence[] {
	const out: SceneBlockerOccurrence[] = emitters.map(emitterBlocker);
	for (const [occPath, occ] of scene.occurrences) {
		const { min, max } = occ.bounds;
		const positions = occ.mesh.data.position;
		const indices = occ.mesh.data.index;
		const m = occ.record.world;
		const m0 = m[0]!,
			m1 = m[1]!,
			m2 = m[2]!;
		const m4 = m[4]!,
			m5 = m[5]!,
			m6 = m[6]!;
		const m8 = m[8]!,
			m9 = m[9]!,
			m10 = m[10]!;
		const m12 = m[12]!,
			m13 = m[13]!,
			m14 = m[14]!;
		const triCount = indices ? indices.length / 3 : positions.length / 9;
		const triangles: SceneBlockerTri[] = [];
		// Expand per-triangle AABBs for architectural shells & structural blockers (up to 2048 tris,
		// covering multi-room gallery shells with window/door cutouts!) so window openings never
		// trigger false-positive occlusion.
		// The triangles of a curved surface only stand near it, so all of its box may block.
		if (triCount <= 2048 && !occ.exact) {
			for (let t = 0; t < triCount; t++) {
				const i0 = (indices ? indices[3 * t]! : 3 * t) * 3;
				const i1 = (indices ? indices[3 * t + 1]! : 3 * t + 1) * 3;
				const i2 = (indices ? indices[3 * t + 2]! : 3 * t + 2) * 3;
				let x0 = positions[i0]!,
					y0 = positions[i0 + 1]!,
					z0 = positions[i0 + 2]!;
				const wx0 = m0 * x0 + m4 * y0 + m8 * z0 + m12;
				const wy0 = m1 * x0 + m5 * y0 + m9 * z0 + m13;
				const wz0 = m2 * x0 + m6 * y0 + m10 * z0 + m14;
				x0 = positions[i1]!;
				y0 = positions[i1 + 1]!;
				z0 = positions[i1 + 2]!;
				const wx1 = m0 * x0 + m4 * y0 + m8 * z0 + m12;
				const wy1 = m1 * x0 + m5 * y0 + m9 * z0 + m13;
				const wz1 = m2 * x0 + m6 * y0 + m10 * z0 + m14;
				x0 = positions[i2]!;
				y0 = positions[i2 + 1]!;
				z0 = positions[i2 + 2]!;
				const wx2 = m0 * x0 + m4 * y0 + m8 * z0 + m12;
				const wy2 = m1 * x0 + m5 * y0 + m9 * z0 + m13;
				const wz2 = m2 * x0 + m6 * y0 + m10 * z0 + m14;
				triangles.push({
					occurrencePath: occPath,
					minX: Math.min(wx0, wx1, wx2),
					minY: Math.min(wy0, wy1, wy2),
					minZ: Math.min(wz0, wz1, wz2),
					maxX: Math.max(wx0, wx1, wx2),
					maxY: Math.max(wy0, wy1, wy2),
					maxZ: Math.max(wz0, wz1, wz2),
					verts: [
						[wx0, wy0, wz0],
						[wx1, wy1, wz1],
						[wx2, wy2, wz2],
					],
				});
			}
		} else {
			triangles.push({
				occurrencePath: occPath,
				minX: min.x,
				minY: min.y,
				minZ: min.z,
				maxX: max.x,
				maxY: max.y,
				maxZ: max.z,
				verts: null,
			});
		}
		// Extract opaque convex planar faces (for small opaque solids like plinths/pedestals/benches)
		// so a beam completely blocked by a solid right behind it skips all downstream receiver groups in O(1).
		const opaqueFaces: SceneBlockerFace[] = [];
		const allOpaque =
			occ.materials.length > 0 && occ.materials.every((material) => coversAll(material));
		if (allOpaque && triCount > 0 && triCount <= 64) {
			type PlaneCluster = {
				normal: Vec3;
				d: number;
				tiles: (readonly [Vec3, Vec3, Vec3])[];
				points: Vec3[];
			};
			const clusters: PlaneCluster[] = [];
			for (let ti = 0; ti < triangles.length; ti++) {
				const verts = triangles[ti]!.verts;
				if (!verts) continue;
				const [a, b, c] = verts;
				const cr = cross3(sub3(b, a), sub3(c, a));
				const area2 = len3(cr);
				if (!(area2 > 1e-10)) continue;
				const n: Vec3 = [cr[0] / area2, cr[1] / area2, cr[2] / area2];
				const d = dot(n, a);
				let cl = clusters.find(
					(item) =>
						Math.abs(dot(item.normal, n)) > 1 - 1e-5 &&
						[a, b, c].every((p) => Math.abs(dot(item.normal, p) - item.d) <= FLAT_M),
				);
				if (!cl) {
					cl = { normal: n, d, tiles: [], points: [] };
					clusters.push(cl);
				}
				cl.tiles.push(verts);
				cl.points.push(a, b, c);
			}
			for (const cl of clusters) {
				const [tx, bx] = tangentFrame(cl.normal);
				const pts2: { u: number; v: number; p: Vec3 }[] = [];
				for (const p of cl.points) {
					const u = dot(p, tx);
					const v = dot(p, bx);
					if (!pts2.some((q) => Math.hypot(q.u - u, q.v - v) < 1e-5)) pts2.push({ u, v, p });
				}
				if (pts2.length < 3) continue;
				pts2.sort((a, b) => (a.u !== b.u ? a.u - b.u : a.v - b.v));
				const c2 = (
					o: { u: number; v: number },
					a: { u: number; v: number },
					b: { u: number; v: number },
				) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);
				const lo: typeof pts2 = [];
				for (const pt of pts2) {
					while (lo.length >= 2 && c2(lo[lo.length - 2]!, lo[lo.length - 1]!, pt) <= 1e-9) lo.pop();
					lo.push(pt);
				}
				const hi: typeof pts2 = [];
				for (let i = pts2.length - 1; i >= 0; i--) {
					const pt = pts2[i]!;
					while (hi.length >= 2 && c2(hi[hi.length - 2]!, hi[hi.length - 1]!, pt) <= 1e-9) hi.pop();
					hi.push(pt);
				}
				lo.pop();
				hi.pop();
				const hull = [...lo, ...hi];
				if (hull.length < 3) continue;
				const crossFrame = dot(cross3(tx, bx), cl.normal);
				const vertices = (crossFrame >= 0 ? hull : hull.reverse()).map((h) => h.p);
				const edgePlanes: { normal: Vec3; d: number }[] = [];
				for (let i = 0; i < vertices.length; i++) {
					const a = vertices[i]!;
					const b = vertices[(i + 1) % vertices.length]!;
					const inward = norm3(cross3(cl.normal, sub3(b, a)));
					edgePlanes.push({ normal: inward, d: -dot(inward, a) });
				}
				if (tilesFill(cl.tiles, cl.normal, edgePlanes))
					opaqueFaces.push({ normal: cl.normal, d: cl.d, vertices, edgePlanes });
			}
		}
		out.push({
			occurrencePath: occPath,
			minX: min.x,
			minY: min.y,
			minZ: min.z,
			maxX: max.x,
			maxY: max.y,
			maxZ: max.z,
			triangles,
			opaqueFaces,
		});
	}
	return out;
}

/** Exact conservative ray-frustum vs AABB slab test: can any ray starting in
 * `[sMin, sMax]` along unit `dir` intersect `[bMin, bMax]` for `t ∈ [tMinLimit, tMaxLimit]`? */
function rayBoxFrustumHitsBox(
	sMinX: number,
	sMinY: number,
	sMinZ: number,
	sMaxX: number,
	sMaxY: number,
	sMaxZ: number,
	dir: Vec3,
	tMinLimit: number,
	tMaxLimit: number,
	bMinX: number,
	bMinY: number,
	bMinZ: number,
	bMaxX: number,
	bMaxY: number,
	bMaxZ: number,
	pad: number,
): boolean {
	let tLo = tMinLimit;
	let tHi = tMaxLimit;
	const dx = dir[0];
	if (Math.abs(dx) < 1e-12) {
		if (sMaxX < bMinX - pad || sMinX > bMaxX + pad) return false;
	} else if (dx > 0) {
		tLo = Math.max(tLo, (bMinX - pad - sMaxX) / dx);
		tHi = Math.min(tHi, (bMaxX + pad - sMinX) / dx);
	} else {
		tLo = Math.max(tLo, (bMaxX + pad - sMinX) / dx);
		tHi = Math.min(tHi, (bMinX - pad - sMaxX) / dx);
	}
	if (tLo > tHi) return false;
	const dy = dir[1];
	if (Math.abs(dy) < 1e-12) {
		if (sMaxY < bMinY - pad || sMinY > bMaxY + pad) return false;
	} else if (dy > 0) {
		tLo = Math.max(tLo, (bMinY - pad - sMaxY) / dy);
		tHi = Math.min(tHi, (bMaxY + pad - sMinY) / dy);
	} else {
		tLo = Math.max(tLo, (bMaxY + pad - sMinY) / dy);
		tHi = Math.min(tHi, (bMinY - pad - sMaxY) / dy);
	}
	if (tLo > tHi) return false;
	const dz = dir[2];
	if (Math.abs(dz) < 1e-12) {
		if (sMaxZ < bMinZ - pad || sMinZ > bMaxZ + pad) return false;
	} else if (dz > 0) {
		tLo = Math.max(tLo, (bMinZ - pad - sMaxZ) / dz);
		tHi = Math.min(tHi, (bMaxZ + pad - sMinZ) / dz);
	} else {
		tLo = Math.max(tLo, (bMaxZ + pad - sMinZ) / dz);
		tHi = Math.min(tHi, (bMinZ - pad - sMaxZ) / dz);
	}
	return tLo <= tHi;
}

/**
 * Exact conservative 2D projected triangle-vs-convex-beam-polygon overlap test perpendicular to `dir`.
 * Eliminates false-positive occlusion from diagonal wall triangles whose AABBs span window cutouts.
 * Returns `false` ONLY when a separating axis proves the triangle cannot touch the beam cylinder.
 */
function triOverlapsBeam2D(
	tri: SceneBlockerTri,
	tx: Vec3,
	bx: Vec3,
	beamPts2: readonly (readonly [number, number])[],
	pad: number,
): boolean {
	const verts = tri.verts;
	if (!verts) return true;
	const a0 = verts[0]!;
	const a1 = verts[1]!;
	const a2 = verts[2]!;
	const u0 = a0[0] * tx[0] + a0[1] * tx[1] + a0[2] * tx[2];
	const v0 = a0[0] * bx[0] + a0[1] * bx[1] + a0[2] * bx[2];
	const u1 = a1[0] * tx[0] + a1[1] * tx[1] + a1[2] * tx[2];
	const v1 = a1[0] * bx[0] + a1[1] * bx[1] + a1[2] * bx[2];
	const u2 = a2[0] * tx[0] + a2[1] * tx[1] + a2[2] * tx[2];
	const v2 = a2[0] * bx[0] + a2[1] * bx[1] + a2[2] * bx[2];
	// Test each of the 3 projected triangle edges as a separating axis (normalized so `pad` is meters).
	const edges: readonly [number, number, number, number, number, number][] = [
		[u0, v0, u1, v1, u2, v2],
		[u1, v1, u2, v2, u0, v0],
		[u2, v2, u0, v0, u1, v1],
	];
	for (let ei = 0; ei < 3; ei++) {
		const [px, py, qx, qy, ox, oy] = edges[ei]!;
		const ex = qx - px;
		const ey = qy - py;
		const el = Math.hypot(ex, ey);
		if (el <= 1e-9) continue;
		// Outward unit normal pointing AWAY from opposite vertex `(ox, oy)`
		let nx = ey / el;
		let ny = -ex / el;
		if ((ox - px) * nx + (oy - py) * ny > 0) {
			nx = -nx;
			ny = -ny;
		}
		const d0 = px * nx + py * ny + pad;
		let allOut = true;
		for (let bi = 0; bi < beamPts2.length; bi++) {
			const bp = beamPts2[bi]!;
			if (bp[0] * nx + bp[1] * ny <= d0) {
				allOut = false;
				break;
			}
		}
		if (allOut) return false;
	}
	return true;
}

const SCENE_BLOCKER_CACHE = new WeakMap<OpticalScene, readonly SceneBlockerOccurrence[]>();
function sceneBlockersOf(scene: OpticalScene): readonly SceneBlockerOccurrence[] {
	let cached = SCENE_BLOCKER_CACHE.get(scene);
	if (!cached) {
		cached = buildSceneBlockerIndex(scene);
		SCENE_BLOCKER_CACHE.set(scene, cached);
	}
	return cached;
}

/**
 * Pre-filter `seg1` (upstream of sheet) and `seg2` (sheet -> solid) ONCE per `(word, d0)` draw
 * (shared across all 8 wavelengths and all beams of that draw!).
 */
export type PreCulledDrawBlockers = {
	readonly seg1Tris: readonly SceneBlockerTri[];
	readonly seg2Tris: readonly SceneBlockerTri[];
	readonly allOccs: readonly SceneBlockerOccurrence[];
	readonly emitters: readonly RectEmitter[];
};

export function preCullDrawBlockers(
	blockers: readonly SceneBlockerOccurrence[],
	word: PlanarWordEntry,
	d0: Vec3,
): PreCulledDrawBlockers {
	const { sheet, solid } = word;
	const emitters = blockers.flatMap(({ emitter }) => (emitter ? [emitter] : []));
	let s1MinX = Infinity,
		s1MinY = Infinity,
		s1MinZ = Infinity;
	let s1MaxX = -Infinity,
		s1MaxY = -Infinity,
		s1MaxZ = -Infinity;
	let maxT2 = 0;
	const bMin = solid.boundsMin;
	const bMax = solid.boundsMax;
	if (!sheet) {
		s1MinX = bMin[0];
		s1MinY = bMin[1];
		s1MinZ = bMin[2];
		s1MaxX = bMax[0];
		s1MaxY = bMax[1];
		s1MaxZ = bMax[2];
	} else {
		const sCorners: readonly Vec3[] = [
			[
				sheet.centre[0] - sheet.u[0] - sheet.v[0],
				sheet.centre[1] - sheet.u[1] - sheet.v[1],
				sheet.centre[2] - sheet.u[2] - sheet.v[2],
			],
			[
				sheet.centre[0] + sheet.u[0] + sheet.v[0],
				sheet.centre[1] + sheet.u[1] + sheet.v[1],
				sheet.centre[2] + sheet.u[2] + sheet.v[2],
			],
			[
				sheet.centre[0] + sheet.u[0] - sheet.v[0],
				sheet.centre[1] + sheet.u[1] - sheet.v[1],
				sheet.centre[2] + sheet.u[2] - sheet.v[2],
			],
			[
				sheet.centre[0] - sheet.u[0] + sheet.v[0],
				sheet.centre[1] - sheet.u[1] + sheet.v[1],
				sheet.centre[2] - sheet.u[2] + sheet.v[2],
			],
		];
		// Project solid's 8 AABB corners back onto the sheet plane along `-d0` to get the tight
		// sheet window actually used by this `(word, d0)` draw (never hitting the window jamb!).
		const dnSheet = dot(d0, sheet.normal);
		if (Math.abs(dnSheet) < 1e-6)
			return { seg1Tris: [], seg2Tris: [], allOccs: blockers, emitters };
		const sheetD = dot(sheet.normal, sheet.centre);
		for (let ix = 0; ix < 2; ix++)
			for (let iy = 0; iy < 2; iy++)
				for (let iz = 0; iz < 2; iz++) {
					const cx = ix ? bMax[0] : bMin[0];
					const cy = iy ? bMax[1] : bMin[1];
					const cz = iz ? bMax[2] : bMin[2];
					const tBack =
						(sheetD - (sheet.normal[0] * cx + sheet.normal[1] * cy + sheet.normal[2] * cz)) /
						dnSheet;
					const dist = -tBack;
					if (dist > maxT2) maxT2 = dist;
					const sx = cx + tBack * d0[0];
					const sy = cy + tBack * d0[1];
					const sz = cz + tBack * d0[2];
					if (sx < s1MinX) s1MinX = sx;
					if (sy < s1MinY) s1MinY = sy;
					if (sz < s1MinZ) s1MinZ = sz;
					if (sx > s1MaxX) s1MaxX = sx;
					if (sy > s1MaxY) s1MaxY = sy;
					if (sz > s1MaxZ) s1MaxZ = sz;
				}
		// Clamp tight sheet box to sheet AABB
		const shMinX = Math.min(...sCorners.map((p) => p[0]));
		const shMinY = Math.min(...sCorners.map((p) => p[1]));
		const shMinZ = Math.min(...sCorners.map((p) => p[2]));
		const shMaxX = Math.max(...sCorners.map((p) => p[0]));
		const shMaxY = Math.max(...sCorners.map((p) => p[1]));
		const shMaxZ = Math.max(...sCorners.map((p) => p[2]));
		s1MinX = Math.max(s1MinX, shMinX);
		s1MinY = Math.max(s1MinY, shMinY);
		s1MinZ = Math.max(s1MinZ, shMinZ);
		s1MaxX = Math.min(s1MaxX, shMaxX);
		s1MaxY = Math.min(s1MaxY, shMaxY);
		s1MaxZ = Math.min(s1MaxZ, shMaxZ);
		if (s1MinX > s1MaxX || s1MinY > s1MaxY || s1MinZ > s1MaxZ) {
			return { seg1Tris: [], seg2Tris: [], allOccs: blockers, emitters };
		}
	}
	const PAD = 1e-3;
	const upDir = neg(d0);
	const [d0Tx, d0Bx] = tangentFrame(d0);
	// Project the tight box `[s1Min, s1Max]` corners into `d0`'s perpendicular 2D plane for SAT.
	const drawBeamPts2: [number, number][] = [];
	for (let ix = 0; ix < 2; ix++)
		for (let iy = 0; iy < 2; iy++)
			for (let iz = 0; iz < 2; iz++) {
				const px = ix ? s1MaxX : s1MinX;
				const py = iy ? s1MaxY : s1MinY;
				const pz = iz ? s1MaxZ : s1MinZ;
				drawBeamPts2.push([
					px * d0Tx[0] + py * d0Tx[1] + pz * d0Tx[2],
					px * d0Bx[0] + py * d0Bx[1] + pz * d0Bx[2],
				]);
			}
	const seg1Tris: SceneBlockerTri[] = [];
	const seg2Tris: SceneBlockerTri[] = [];
	const sheetPath = sheet ? sheet.path : null;
	for (let oi = 0; oi < blockers.length; oi++) {
		const occ = blockers[oi]!;
		if (occ.occurrencePath === sheetPath || occ.occurrencePath === solid.occurrencePath) continue;
		const hit1 = rayBoxFrustumHitsBox(
			s1MinX,
			s1MinY,
			s1MinZ,
			s1MaxX,
			s1MaxY,
			s1MaxZ,
			upDir,
			1e-3,
			Infinity,
			occ.minX,
			occ.minY,
			occ.minZ,
			occ.maxX,
			occ.maxY,
			occ.maxZ,
			PAD,
		);
		const hit2 =
			maxT2 > 1e-3 &&
			rayBoxFrustumHitsBox(
				s1MinX,
				s1MinY,
				s1MinZ,
				s1MaxX,
				s1MaxY,
				s1MaxZ,
				d0,
				1e-3,
				maxT2 - 1e-3,
				occ.minX,
				occ.minY,
				occ.minZ,
				occ.maxX,
				occ.maxY,
				occ.maxZ,
				PAD,
			);
		if (!hit1 && !hit2) continue;
		const tris = occ.triangles;
		for (let ti = 0; ti < tris.length; ti++) {
			const tri = tris[ti]!;
			const aabb1 =
				hit1 &&
				rayBoxFrustumHitsBox(
					s1MinX,
					s1MinY,
					s1MinZ,
					s1MaxX,
					s1MaxY,
					s1MaxZ,
					upDir,
					1e-3,
					Infinity,
					tri.minX,
					tri.minY,
					tri.minZ,
					tri.maxX,
					tri.maxY,
					tri.maxZ,
					PAD,
				);
			const aabb2 =
				hit2 &&
				rayBoxFrustumHitsBox(
					s1MinX,
					s1MinY,
					s1MinZ,
					s1MaxX,
					s1MaxY,
					s1MaxZ,
					d0,
					1e-3,
					maxT2 - 1e-3,
					tri.minX,
					tri.minY,
					tri.minZ,
					tri.maxX,
					tri.maxY,
					tri.maxZ,
					PAD,
				);
			if (!aabb1 && !aabb2) continue;
			if (!triOverlapsBeam2D(tri, d0Tx, d0Bx, drawBeamPts2, PAD)) continue;
			if (aabb1) seg1Tris.push(tri);
			if (aabb2) seg2Tris.push(tri);
		}
	}
	return { seg1Tris, seg2Tris, allOccs: blockers, emitters };
}

/** How near an opaque surface must be to a face of the solid to touch it. */
const CONTACT_M = 1e-3;

/** What touches a solid or stands in it. Light inside meets that before it can leave or turn back. */
export function solidContacts(
	blockers: readonly SceneBlockerOccurrence[],
	word: PlanarWordEntry,
): readonly SceneBlockerOccurrence[] {
	const { boundsMin: lo, boundsMax: hi, occurrencePath } = word.solid;
	return blockers.filter(
		(occ) =>
			occ.occurrencePath !== occurrencePath &&
			occ.occurrencePath !== word.sheet?.path &&
			occ.minX <= hi[0] + CONTACT_M &&
			occ.maxX >= lo[0] - CONTACT_M &&
			occ.minY <= hi[1] + CONTACT_M &&
			occ.maxY >= lo[1] - CONTACT_M &&
			occ.minZ <= hi[2] + CONTACT_M &&
			occ.maxZ >= lo[2] - CONTACT_M,
	);
}

/** Draws of a sample before the light of a word is given up. */
const ATTEMPTS = 8;

/** Whether the light of a beam gets through the solid: all of it, none, or it takes a look at each point. */
export type GlassPassage = 'clear' | 'blocked' | 'partial';

export function glassPassage(
	beam: Pick<RefractedPlanarBeam, 'launchPoly' | 'legs'>,
	contacts: readonly SceneBlockerOccurrence[],
): GlassPassage {
	if (contacts.length === 0) return 'clear';
	let passage: GlassPassage = 'clear';
	for (const leg of beam.legs) {
		const [tx, bx] = tangentFrame(leg.dir);
		const starts: Vec3[] = [];
		const ends: number[] = [];
		const flat: [number, number][] = [];
		for (const [u, v] of beam.launchPoly) {
			const p: Vec3 = [
				leg.p0[0] + u * leg.pU[0] + v * leg.pV[0],
				leg.p0[1] + u * leg.pU[1] + v * leg.pV[1],
				leg.p0[2] + u * leg.pU[2] + v * leg.pV[2],
			];
			starts.push(p);
			ends.push(Math.max(0, leg.l0 + u * leg.lu + v * leg.lv));
			flat.push([dot(p, tx), dot(p, bx)]);
		}
		const box = boundsOf(starts);
		const far = Math.max(...ends) + CONTACT_M;
		for (const occ of contacts) {
			for (const face of occ.opaqueFaces) {
				const dn = dot(leg.dir, face.normal);
				if (Math.abs(dn) < 1e-5) continue;
				const covered = starts.every((p, i) => {
					const t = (face.d - dot(face.normal, p)) / dn;
					if (!(t >= 0 && t <= ends[i]! + 1e-5)) return false;
					const at: Vec3 = [p[0] + t * leg.dir[0], p[1] + t * leg.dir[1], p[2] + t * leg.dir[2]];
					return face.edgePlanes.every((edge) => dot(edge.normal, at) + edge.d >= CONTACT_M);
				});
				if (covered) return 'blocked';
			}
			for (const tri of occ.triangles) {
				if (
					passage === 'clear' &&
					rayBoxFrustumHitsBox(
						box.minX,
						box.minY,
						box.minZ,
						box.maxX,
						box.maxY,
						box.maxZ,
						leg.dir,
						0,
						far,
						tri.minX,
						tri.minY,
						tri.minZ,
						tri.maxX,
						tri.maxY,
						tri.maxZ,
						CONTACT_M,
					) &&
					triOverlapsBeam2D(tri, tx, bx, flat, CONTACT_M)
				)
					passage = 'partial';
			}
		}
	}
	return passage;
}

/**
 * Pre-filter `seg3` blocker triangles ONCE per `(beam, receiverGroup)` against the exact
 * finite ray distance `[1e-3, maxT3 - 1e-3]` to that receiver plane (so far walls beyond the
 * floor are immediately rejected!).
 */
export type PreCulledBeamBlockers = {
	readonly seg1Tris: readonly SceneBlockerTri[];
	readonly seg2Tris: readonly SceneBlockerTri[];
	readonly seg3Tris: readonly SceneBlockerTri[];
	/** Area lamps, which the scene does not know. */
	readonly emitters: readonly RectEmitter[];
	/** Whether what touches the solid leaves the light inside it alone. */
	readonly glass: GlassPassage;
	readonly contacts: readonly SceneBlockerOccurrence[];
	/** True when an opaque convex face strictly between `exit` and `minT3` covers the ENTIRE beam. */
	readonly fullyOccluded: boolean;
};

/** Where a receiver lies: its surface leaves the plane `normal · x = d` by no more than `bulge`. */
export type PlanarReceiverPlane = {
	readonly occurrencePath: string;
	readonly normal: Vec3;
	readonly d: number;
	readonly bulge: number;
};

/** From how far upstream light is followed past area lamps. */
const UPSTREAM_M = 1e3;

/** Whether a triangle is part of the receiver's own surface, and not of what else its object has. */
function isReceiverItself(tri: SceneBlockerTri, recv: PlanarReceiverPlane): boolean {
	return (
		tri.occurrencePath === recv.occurrencePath &&
		tri.verts !== null &&
		tri.verts.every((v) => Math.abs(dot(recv.normal, v) - recv.d) <= recv.bulge + 1e-3)
	);
}

export function preCullGroupSeg3Blockers(
	drawBlockers: PreCulledDrawBlockers,
	word: PlanarWordEntry,
	beam: RefractedPlanarBeam,
	recv: PlanarReceiverPlane,
	minT3: number,
	maxT3: number,
	s3MinX: number,
	s3MinY: number,
	s3MinZ: number,
	s3MaxX: number,
	s3MaxY: number,
	s3MaxZ: number,
	contacts: readonly SceneBlockerOccurrence[] = solidContacts(drawBlockers.allOccs, word),
	glass: GlassPassage = glassPassage(beam, contacts),
): PreCulledBeamBlockers {
	const internalContact = beam.exitFaceId < 0;
	if (glass === 'blocked' || (internalContact && contacts.length === 0) || !(maxT3 > 1e-3)) {
		return {
			seg1Tris: drawBlockers.seg1Tris,
			emitters: drawBlockers.emitters,
			seg2Tris: drawBlockers.seg2Tris,
			seg3Tris: [],
			glass,
			contacts,
			fullyOccluded: glass === 'blocked',
		};
	}
	const PAD = 1e-3;
	const seg3Tris: SceneBlockerTri[] = [];
	// Light that ends on what touches the solid never left it.
	const occs = internalContact ? contacts : drawBlockers.allOccs;
	const [exTx, exBx] = tangentFrame(beam.dExit);
	const exitPts3: Vec3[] = [];
	const exitPts2: [number, number][] = [];
	for (let pi = 0; pi < beam.launchPoly.length; pi++) {
		const [u, v] = beam.launchPoly[pi]!;
		const px = beam.pOut0[0] + u * beam.pOutU[0] + v * beam.pOutV[0];
		const py = beam.pOut0[1] + u * beam.pOutU[1] + v * beam.pOutV[1];
		const pz = beam.pOut0[2] + u * beam.pOutU[2] + v * beam.pOutV[2];
		exitPts3.push([px, py, pz]);
		exitPts2.push([
			px * exTx[0] + py * exTx[1] + pz * exTx[2],
			px * exBx[0] + py * exBx[1] + pz * exBx[2],
		]);
	}
	for (let oi = 0; oi < occs.length; oi++) {
		const occ = occs[oi]!;
		// Light that comes back through its own pane is another path, which photons take.
		if (occ.occurrencePath === word.solid.occurrencePath) continue;
		if (
			!rayBoxFrustumHitsBox(
				s3MinX,
				s3MinY,
				s3MinZ,
				s3MaxX,
				s3MaxY,
				s3MaxZ,
				beam.dExit,
				1e-3,
				maxT3 - 1e-3,
				occ.minX,
				occ.minY,
				occ.minZ,
				occ.maxX,
				occ.maxY,
				occ.maxZ,
				PAD,
			)
		) {
			continue;
		}
		// Fast exact full-occlusion check: if any opaque convex face of `occ` lies strictly in
		// `[0, minT3 - 2e-3]` along `beam.dExit` for EVERY exit corner AND contains EVERY
		// projected exit corner strictly inside its convex boundary, 100% of this beam is blocked!
		if (minT3 > 5e-3 && occ.opaqueFaces.length > 0) {
			for (let fi = 0; fi < occ.opaqueFaces.length; fi++) {
				const face = occ.opaqueFaces[fi]!;
				const dn = dot(beam.dExit, face.normal);
				if (Math.abs(dn) < 1e-5) continue;
				let allCovered = true;
				for (let pi = 0; pi < exitPts3.length; pi++) {
					const p = exitPts3[pi]!;
					const tFace = (face.d - dot(face.normal, p)) / dn;
					if (!(tFace >= 0 && tFace <= minT3 - 2e-3)) {
						allCovered = false;
						break;
					}
					const hx = p[0] + tFace * beam.dExit[0];
					const hy = p[1] + tFace * beam.dExit[1];
					const hz = p[2] + tFace * beam.dExit[2];
					for (let ei = 0; ei < face.edgePlanes.length; ei++) {
						const ep = face.edgePlanes[ei]!;
						if (ep.normal[0] * hx + ep.normal[1] * hy + ep.normal[2] * hz + ep.d < 1e-3) {
							allCovered = false;
							break;
						}
					}
					if (!allCovered) break;
				}
				if (allCovered) {
					return {
						seg1Tris: drawBlockers.seg1Tris,
						emitters: drawBlockers.emitters,
						seg2Tris: drawBlockers.seg2Tris,
						seg3Tris: [],
						glass,
						contacts,
						fullyOccluded: true,
					};
				}
			}
		}
		const tris = occ.triangles;
		for (let ti = 0; ti < tris.length; ti++) {
			const tri = tris[ti]!;
			if (isReceiverItself(tri, recv)) continue;
			if (
				rayBoxFrustumHitsBox(
					s3MinX,
					s3MinY,
					s3MinZ,
					s3MaxX,
					s3MaxY,
					s3MaxZ,
					beam.dExit,
					1e-3,
					maxT3 - 1e-3,
					tri.minX,
					tri.minY,
					tri.minZ,
					tri.maxX,
					tri.maxY,
					tri.maxZ,
					PAD,
				) &&
				triOverlapsBeam2D(tri, exTx, exBx, exitPts2, PAD)
			) {
				seg3Tris.push(tri);
			}
		}
	}
	return {
		seg1Tris: drawBlockers.seg1Tris,
		emitters: drawBlockers.emitters,
		seg2Tris: drawBlockers.seg2Tris,
		seg3Tris,
		glass,
		contacts,
		fullyOccluded: false,
	};
}

/** Precomputed affine projection of one beam onto a coplanar receiver chart group. */
export type GroupBeamPlane = {
	readonly tr0: number;
	readonly tru: number;
	readonly trv: number;
	readonly pR0: Vec3;
	readonly pRU: Vec3;
	readonly pRV: Vec3;
	readonly frontPoly: Poly2;
};

/** Pre-extracted inward edge plane of a receiver triangle for fast beam clipping. */
export type ReceiverTriEdge = {
	readonly nx: number;
	readonly ny: number;
	readonly nz: number;
	readonly hd: number;
};

/** Precompute affine beam projection onto a receiver plane `(recvNormal, recvD)` once per group. */
export function buildGroupBeamPlane(
	word: PlanarWordEntry,
	beam: RefractedPlanarBeam,
	recvNormal: Vec3,
	recvD: number,
): GroupBeamPlane | null {
	const dnRecv = dot(beam.dExit, recvNormal);
	if (!(dnRecv < -1e-7)) return null;
	const tr0 = (recvD - dot(recvNormal, beam.pOut0)) / dnRecv;
	const tru = -dot(recvNormal, beam.pOutU) / dnRecv;
	const trv = -dot(recvNormal, beam.pOutV) / dnRecv;
	let frontPoly = clipPolyHalfPlane(beam.launchPoly, tru, trv, tr0 + 1e-4);
	if (frontPoly.length < 3) return null;
	const pR0: Vec3 = [
		beam.pOut0[0] + tr0 * beam.dExit[0],
		beam.pOut0[1] + tr0 * beam.dExit[1],
		beam.pOut0[2] + tr0 * beam.dExit[2],
	];
	const pRU: Vec3 = [
		beam.pOutU[0] + tru * beam.dExit[0],
		beam.pOutU[1] + tru * beam.dExit[1],
		beam.pOutU[2] + tru * beam.dExit[2],
	];
	const pRV: Vec3 = [
		beam.pOutV[0] + trv * beam.dExit[0],
		beam.pOutV[1] + trv * beam.dExit[1],
		beam.pOutV[2] + trv * beam.dExit[2],
	];
	if (beam.exitFaceId < 0) {
		frontPoly = clipPolyHalfPlane(frontPoly, tru, trv, tr0);
		if (frontPoly.length < 3) return null;
		for (const f of word.solid.faces) {
			const hn = neg(f.normal);
			const hd = f.d + 1e-3;
			frontPoly = clipPolyHalfPlane(frontPoly, dot(hn, pRU), dot(hn, pRV), dot(hn, pR0) + hd);
			if (frontPoly.length < 3) return null;
		}
	}
	return { tr0, tru, trv, pR0, pRU, pRV, frontPoly };
}

export function evaluateBeamOnReceiverTriangle(
	scene: OpticalScene,
	word: PlanarWordEntry,
	beam: RefractedPlanarBeam,
	triA: Vec3,
	triB: Vec3,
	triC: Vec3,
	recvNormal: Vec3,
	recvOccurrencePath: string,
	rng?: () => number,
	fallbackSamples = 256,
	blockers?: readonly SceneBlockerOccurrence[],
	preCulled?: PreCulledBeamBlockers,
	groupPlane?: GroupBeamPlane,
	triEdges?: readonly [ReceiverTriEdge, ReceiverTriEdge, ReceiverTriEdge],
	recvBulge = 0,
): { readonly flux: number; readonly clippedArea: number; readonly usedFallback: boolean } {
	let tr0: number, tru: number, trv: number;
	let pR0: Vec3, pRU: Vec3, pRV: Vec3;
	let poly: Poly2;
	const internalContact = beam.exitFaceId < 0;
	if (groupPlane) {
		tr0 = groupPlane.tr0;
		tru = groupPlane.tru;
		trv = groupPlane.trv;
		pR0 = groupPlane.pR0;
		pRU = groupPlane.pRU;
		pRV = groupPlane.pRV;
		poly = groupPlane.frontPoly;
	} else {
		const dnRecv = dot(beam.dExit, recvNormal);
		if (!(dnRecv < -1e-7)) return { flux: 0, clippedArea: 0, usedFallback: false };
		const recvD = dot(recvNormal, triA);
		tr0 = (recvD - dot(recvNormal, beam.pOut0)) / dnRecv;
		tru = -dot(recvNormal, beam.pOutU) / dnRecv;
		trv = -dot(recvNormal, beam.pOutV) / dnRecv;
		poly = clipPolyHalfPlane(beam.launchPoly, tru, trv, tr0 + 1e-4);
		if (poly.length < 3) return { flux: 0, clippedArea: 0, usedFallback: false };
		pR0 = [
			beam.pOut0[0] + tr0 * beam.dExit[0],
			beam.pOut0[1] + tr0 * beam.dExit[1],
			beam.pOut0[2] + tr0 * beam.dExit[2],
		];
		pRU = [
			beam.pOutU[0] + tru * beam.dExit[0],
			beam.pOutU[1] + tru * beam.dExit[1],
			beam.pOutU[2] + tru * beam.dExit[2],
		];
		pRV = [
			beam.pOutV[0] + trv * beam.dExit[0],
			beam.pOutV[1] + trv * beam.dExit[1],
			beam.pOutV[2] + trv * beam.dExit[2],
		];
	}
	// Clip against the 3 inward edge planes of receiver triangle `(triA, triB, triC)`.
	if (triEdges) {
		for (let i = 0; i < 3; i++) {
			const e = triEdges[i]!;
			const nx = e.nx * pRU[0] + e.ny * pRU[1] + e.nz * pRU[2];
			const ny = e.nx * pRV[0] + e.ny * pRV[1] + e.nz * pRV[2];
			const c = e.nx * pR0[0] + e.ny * pR0[1] + e.nz * pR0[2] + e.hd;
			poly = clipPolyHalfPlane(poly, nx, ny, c);
			if (poly.length < 3) return { flux: 0, clippedArea: 0, usedFallback: false };
		}
	} else {
		const triVerts: readonly Vec3[] = [triA, triB, triC];
		const triCross = cross3(sub3(triB, triA), sub3(triC, triA));
		const flip = dot(triCross, recvNormal) < 0;
		const ordered: readonly Vec3[] = flip ? [triA, triC, triB] : triVerts;
		for (let i = 0; i < 3; i++) {
			const va = ordered[i]!;
			const vb = ordered[(i + 1) % 3]!;
			const inward = norm3(cross3(recvNormal, sub3(vb, va)));
			const hd = -dot(inward, va);
			const nx = dot(inward, pRU);
			const ny = dot(inward, pRV);
			const c = dot(inward, pR0) + hd;
			poly = clipPolyHalfPlane(poly, nx, ny, c);
			if (poly.length < 3) return { flux: 0, clippedArea: 0, usedFallback: false };
		}
	}
	if (internalContact && !groupPlane) {
		poly = clipPolyHalfPlane(poly, tru, trv, tr0);
		if (poly.length < 3) return { flux: 0, clippedArea: 0, usedFallback: false };
		for (const f of word.solid.faces) {
			const hn = neg(f.normal);
			const hd = f.d + 1e-3;
			const nx = dot(hn, pRU);
			const ny = dot(hn, pRV);
			const c = dot(hn, pR0) + hd;
			poly = clipPolyHalfPlane(poly, nx, ny, c);
			if (poly.length < 3) return { flux: 0, clippedArea: 0, usedFallback: false };
		}
	}
	const clippedArea = poly2SignedArea(poly);
	if (!(clippedArea > 1e-13)) return { flux: 0, clippedArea: 0, usedFallback: false };
	const contacts = preCulled?.contacts ?? solidContacts(blockers ?? sceneBlockersOf(scene), word);
	// A beam that is held in part is told apart cell by cell: most cells get all of theirs, or none.
	const glass =
		preCulled && preCulled.glass !== 'partial'
			? preCulled.glass
			: glassPassage({ launchPoly: poly, legs: beam.legs }, contacts);
	if (glass === 'blocked') return { flux: 0, clippedArea, usedFallback: false };
	const effL0 = internalContact ? beam.l0 + tr0 : beam.l0;
	const effLu = internalContact ? beam.lu + tru : beam.lu;
	const effLv = internalContact ? beam.lv + trv : beam.lv;

	// Fast path: when pre-culled blocker lists for all active segments are empty, skip all
	// per-triangle frustum bounds & SAT and evaluate the exact closed-form Beer integral!
	if (
		preCulled &&
		preCulled.seg1Tris.length === 0 &&
		preCulled.seg2Tris.length === 0 &&
		preCulled.seg3Tris.length === 0 &&
		glass === 'clear'
	) {
		const beerIntegral =
			beam.sigmaA === 0
				? clippedArea
				: integrateAffineExpPolygon(
						poly,
						-beam.sigmaA * effL0,
						-beam.sigmaA * effLu,
						-beam.sigmaA * effLv,
					);
		return {
			flux: beam.throughput * beerIntegral,
			clippedArea,
			usedFallback: false,
		};
	}

	// Verify exact visibility along all 3 beam segments using conservative per-triangle
	// ray-frustum slab culling (so walls with window cutouts or nearby plinths never
	// trigger false-positive fallback ray tracing!).
	let s1MinX = Infinity,
		s1MinY = Infinity,
		s1MinZ = Infinity;
	let s1MaxX = -Infinity,
		s1MaxY = -Infinity,
		s1MaxZ = -Infinity;
	let s3MinX = Infinity,
		s3MinY = Infinity,
		s3MinZ = Infinity;
	let s3MaxX = -Infinity,
		s3MaxY = -Infinity,
		s3MaxZ = -Infinity;
	let maxT2 = 0;
	let maxT3 = 0;
	const evalPt = (p0: Vec3, pU: Vec3, pV: Vec3, u: number, v: number): Vec3 => [
		p0[0] + u * pU[0] + v * pV[0],
		p0[1] + u * pU[1] + v * pV[1],
		p0[2] + u * pU[2] + v * pV[2],
	];
	const pS0: Vec3 = [
		beam.origin[0] + beam.ts0 * beam.d0[0],
		beam.origin[1] + beam.ts0 * beam.d0[1],
		beam.origin[2] + beam.ts0 * beam.d0[2],
	];
	const pSU: Vec3 = [
		beam.eu[0] + beam.tsu * beam.d0[0],
		beam.eu[1] + beam.tsu * beam.d0[1],
		beam.eu[2] + beam.tsu * beam.d0[2],
	];
	const pSV: Vec3 = [
		beam.ev[0] + beam.tsv * beam.d0[0],
		beam.ev[1] + beam.tsv * beam.d0[1],
		beam.ev[2] + beam.tsv * beam.d0[2],
	];
	for (const [u, v] of poly) {
		const ps = evalPt(pS0, pSU, pSV, u, v);
		const po = evalPt(beam.pOut0, beam.pOutU, beam.pOutV, u, v);
		const t2 = beam.ti0 + u * beam.tiu + v * beam.tiv - (beam.ts0 + u * beam.tsu + v * beam.tsv);
		const t3 = tr0 + u * tru + v * trv;
		if (t2 > maxT2) maxT2 = t2;
		if (t3 > maxT3) maxT3 = t3;
		if (ps[0] < s1MinX) s1MinX = ps[0];
		if (ps[1] < s1MinY) s1MinY = ps[1];
		if (ps[2] < s1MinZ) s1MinZ = ps[2];
		if (ps[0] > s1MaxX) s1MaxX = ps[0];
		if (ps[1] > s1MaxY) s1MaxY = ps[1];
		if (ps[2] > s1MaxZ) s1MaxZ = ps[2];
		if (po[0] < s3MinX) s3MinX = po[0];
		if (po[1] < s3MinY) s3MinY = po[1];
		if (po[2] < s3MinZ) s3MinZ = po[2];
		if (po[0] > s3MaxX) s3MaxX = po[0];
		if (po[1] > s3MaxY) s3MaxY = po[1];
		if (po[2] > s3MaxZ) s3MaxZ = po[2];
	}
	const PAD = 1e-3;
	const upDir = neg(beam.d0);
	const recv: PlanarReceiverPlane = {
		occurrencePath: recvOccurrencePath,
		normal: recvNormal,
		d: dot(recvNormal, triA),
		bulge: recvBulge,
	};
	/** How far from the plane, along the light, the receiver itself is met. */
	const slack = 2e-2 + recvBulge / Math.max(1e-2, Math.abs(dot(beam.dExit, recvNormal)));
	let mayBlock1 = false;
	let mayBlock2 = false;
	let mayBlock3 = false;
	if (preCulled) {
		const need12 = preCulled.seg1Tris.length > 0 || (maxT2 > 1e-3 && preCulled.seg2Tris.length > 0);
		let d0Tx: Vec3 | null = null;
		let d0Bx: Vec3 | null = null;
		let polyS1Pts2: [number, number][] | null = null;
		if (need12) {
			[d0Tx, d0Bx] = tangentFrame(beam.d0);
			polyS1Pts2 = poly.map(([u, v]) => {
				const ps = evalPt(pS0, pSU, pSV, u, v);
				return [
					ps[0] * d0Tx![0] + ps[1] * d0Tx![1] + ps[2] * d0Tx![2],
					ps[0] * d0Bx![0] + ps[1] * d0Bx![1] + ps[2] * d0Bx![2],
				];
			});
		}
		for (let i = 0; i < preCulled.seg1Tris.length; i++) {
			const tri = preCulled.seg1Tris[i]!;
			if (
				rayBoxFrustumHitsBox(
					s1MinX,
					s1MinY,
					s1MinZ,
					s1MaxX,
					s1MaxY,
					s1MaxZ,
					upDir,
					1e-3,
					Infinity,
					tri.minX,
					tri.minY,
					tri.minZ,
					tri.maxX,
					tri.maxY,
					tri.maxZ,
					PAD,
				) &&
				triOverlapsBeam2D(tri, d0Tx!, d0Bx!, polyS1Pts2!, PAD)
			) {
				mayBlock1 = true;
				break;
			}
		}
		if (maxT2 > 1e-3) {
			for (let i = 0; i < preCulled.seg2Tris.length; i++) {
				const tri = preCulled.seg2Tris[i]!;
				if (
					rayBoxFrustumHitsBox(
						s1MinX,
						s1MinY,
						s1MinZ,
						s1MaxX,
						s1MaxY,
						s1MaxZ,
						beam.d0,
						1e-3,
						maxT2 - 1e-3,
						tri.minX,
						tri.minY,
						tri.minZ,
						tri.maxX,
						tri.maxY,
						tri.maxZ,
						PAD,
					) &&
					triOverlapsBeam2D(tri, d0Tx!, d0Bx!, polyS1Pts2!, PAD)
				) {
					mayBlock2 = true;
					break;
				}
			}
		}
		if (maxT3 > 1e-3 && preCulled.seg3Tris.length > 0) {
			const [exTx, exBx] = tangentFrame(beam.dExit);
			const polyS3Pts2: [number, number][] = poly.map(([u, v]) => {
				const po = evalPt(beam.pOut0, beam.pOutU, beam.pOutV, u, v);
				return [
					po[0] * exTx[0] + po[1] * exTx[1] + po[2] * exTx[2],
					po[0] * exBx[0] + po[1] * exBx[1] + po[2] * exBx[2],
				];
			});
			for (let i = 0; i < preCulled.seg3Tris.length; i++) {
				const tri = preCulled.seg3Tris[i]!;
				if (
					rayBoxFrustumHitsBox(
						s3MinX,
						s3MinY,
						s3MinZ,
						s3MaxX,
						s3MaxY,
						s3MaxZ,
						beam.dExit,
						1e-3,
						maxT3 - 1e-3,
						tri.minX,
						tri.minY,
						tri.minZ,
						tri.maxX,
						tri.maxY,
						tri.maxZ,
						PAD,
					) &&
					triOverlapsBeam2D(tri, exTx, exBx, polyS3Pts2, PAD)
				) {
					mayBlock3 = true;
					break;
				}
			}
		}
	} else {
		const occList = blockers ?? sceneBlockersOf(scene);
		for (let oi = 0; oi < occList.length; oi++) {
			const occ = occList[oi]!;
			if (occ.occurrencePath === word.solid.occurrencePath) continue;
			const own = occ.occurrencePath === word.sheet?.path;
			const hit1 =
				!mayBlock1 &&
				!own &&
				rayBoxFrustumHitsBox(
					s1MinX,
					s1MinY,
					s1MinZ,
					s1MaxX,
					s1MaxY,
					s1MaxZ,
					upDir,
					1e-3,
					Infinity,
					occ.minX,
					occ.minY,
					occ.minZ,
					occ.maxX,
					occ.maxY,
					occ.maxZ,
					PAD,
				);
			const hit2 =
				!mayBlock2 &&
				!own &&
				maxT2 > 1e-3 &&
				rayBoxFrustumHitsBox(
					s1MinX,
					s1MinY,
					s1MinZ,
					s1MaxX,
					s1MaxY,
					s1MaxZ,
					beam.d0,
					1e-3,
					maxT2 - 1e-3,
					occ.minX,
					occ.minY,
					occ.minZ,
					occ.maxX,
					occ.maxY,
					occ.maxZ,
					PAD,
				);
			const hit3 =
				!mayBlock3 &&
				(!internalContact || contacts.includes(occ)) &&
				maxT3 > 1e-3 &&
				rayBoxFrustumHitsBox(
					s3MinX,
					s3MinY,
					s3MinZ,
					s3MaxX,
					s3MaxY,
					s3MaxZ,
					beam.dExit,
					1e-3,
					maxT3 - 1e-3,
					occ.minX,
					occ.minY,
					occ.minZ,
					occ.maxX,
					occ.maxY,
					occ.maxZ,
					PAD,
				);
			if (!hit1 && !hit2 && !hit3) continue;
			const tris = occ.triangles;
			for (let ti = 0; ti < tris.length; ti++) {
				const tri = tris[ti]!;
				if (
					hit1 &&
					!mayBlock1 &&
					rayBoxFrustumHitsBox(
						s1MinX,
						s1MinY,
						s1MinZ,
						s1MaxX,
						s1MaxY,
						s1MaxZ,
						upDir,
						1e-3,
						Infinity,
						tri.minX,
						tri.minY,
						tri.minZ,
						tri.maxX,
						tri.maxY,
						tri.maxZ,
						PAD,
					)
				) {
					mayBlock1 = true;
				}
				if (
					hit2 &&
					!mayBlock2 &&
					rayBoxFrustumHitsBox(
						s1MinX,
						s1MinY,
						s1MinZ,
						s1MaxX,
						s1MaxY,
						s1MaxZ,
						beam.d0,
						1e-3,
						maxT2 - 1e-3,
						tri.minX,
						tri.minY,
						tri.minZ,
						tri.maxX,
						tri.maxY,
						tri.maxZ,
						PAD,
					)
				) {
					mayBlock2 = true;
				}
				if (
					hit3 &&
					!mayBlock3 &&
					!isReceiverItself(tri, recv) &&
					rayBoxFrustumHitsBox(
						s3MinX,
						s3MinY,
						s3MinZ,
						s3MaxX,
						s3MaxY,
						s3MaxZ,
						beam.dExit,
						1e-3,
						maxT3 - 1e-3,
						tri.minX,
						tri.minY,
						tri.minZ,
						tri.maxX,
						tri.maxY,
						tri.maxZ,
						PAD,
					)
				) {
					mayBlock3 = true;
				}
				if ((!hit1 || mayBlock1) && (!hit2 || mayBlock2) && (!hit3 || mayBlock3)) break;
			}
			if (mayBlock1 && mayBlock2 && mayBlock3) break;
		}
	}

	/** Whether an area lamp ends light on its way over a stretch. */
	const meetsLamp = (from: Vec3, direction: Vec3, far: number): boolean =>
		preCulled !== undefined &&
		preCulled.emitters.some(
			(lamp) => (intersectEmitter(lamp, from, direction)?.distance ?? far) < far,
		);
	/** `null` when a query cannot tell, as along an edge: that is no shadow. */
	const checkVisibilityAt = (u: number, v: number): boolean | null => {
		if (mayBlock1) {
			const ps = evalPt(pS0, pSU, pSV, u, v);
			const up = queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: {
					origin: [ps[0] - 1e-4 * beam.d0[0], ps[1] - 1e-4 * beam.d0[1], ps[2] - 1e-4 * beam.d0[2]],
					direction: upDir,
					mip: 0,
					blockBackfaces: true,
				},
			});
			if (up.status === 'uncertain') return null;
			if (up.status !== 'clear') return false;
			// The light comes from beyond, so the lamp is met on the face that it sees.
			const start: Vec3 = [
				ps[0] - UPSTREAM_M * beam.d0[0],
				ps[1] - UPSTREAM_M * beam.d0[1],
				ps[2] - UPSTREAM_M * beam.d0[2],
			];
			if (meetsLamp(start, beam.d0, UPSTREAM_M)) return false;
		}
		if (mayBlock2) {
			const ps = evalPt(pS0, pSU, pSV, u, v);
			const mid = queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: {
					origin: [ps[0] + 1e-4 * beam.d0[0], ps[1] + 1e-4 * beam.d0[1], ps[2] + 1e-4 * beam.d0[2]],
					direction: beam.d0,
					mip: 0,
					blockBackfaces: true,
				},
			});
			if (mid.status === 'uncertain') return null;
			if (mid.status !== 'hit' || mid.hit.instancePath !== word.solid.occurrencePath) return false;
			if (meetsLamp(ps, beam.d0, mid.hit.distance)) return false;
		}
		if (glass === 'partial')
			for (const leg of beam.legs) {
				const from = evalPt(leg.p0, leg.pU, leg.pV, u, v);
				const inside = queryOpticalScene(scene, {
					kind: 'nearest',
					ignoreRefusedDielectrics: true,
					ray: {
						origin: [
							from[0] + 1e-4 * leg.dir[0],
							from[1] + 1e-4 * leg.dir[1],
							from[2] + 1e-4 * leg.dir[2],
						],
						direction: leg.dir,
						mip: 0,
						blockBackfaces: true,
					},
				});
				if (inside.status === 'uncertain') return null;
				if (inside.status !== 'hit' || inside.hit.instancePath !== word.solid.occurrencePath)
					return false;
			}
		if (mayBlock3) {
			const po = evalPt(beam.pOut0, beam.pOutU, beam.pOutV, u, v);
			const pr = evalPt(pR0, pRU, pRV, u, v);
			const dist3 = len3(sub3(pr, po));
			if (dist3 > 1e-3) {
				const down = queryOpticalScene(scene, {
					kind: 'nearest',
					ignoreRefusedDielectrics: true,
					ray: {
						origin: [
							po[0] + 1e-4 * beam.dExit[0],
							po[1] + 1e-4 * beam.dExit[1],
							po[2] + 1e-4 * beam.dExit[2],
						],
						direction: beam.dExit,
						mip: 0,
						blockBackfaces: true,
					},
				});
				if (down.status === 'uncertain') return null;
				if (
					down.status !== 'hit' ||
					down.hit.instancePath !== recvOccurrencePath ||
					Math.abs(down.hit.distance - dist3) > slack
				) {
					return false;
				}
				if (meetsLamp(po, beam.dExit, dist3)) return false;
			}
		}
		return true;
	};

	if (!mayBlock1 && !mayBlock2 && !mayBlock3 && glass === 'clear') {
		const beerIntegral = integrateAffineExpPolygon(
			poly,
			-beam.sigmaA * effL0,
			-beam.sigmaA * effLu,
			-beam.sigmaA * effLv,
		);
		return {
			flux: beam.throughput * beerIntegral,
			clippedArea,
			usedFallback: false,
		};
	}

	// Unbiased conditional stratified sampling inside the clipped polygon `poly`
	// when a blocker overlaps the beam (exact V1 BVH visibility for arbitrary blockers).
	const draw = rng ?? (() => 0.5);
	const p0 = poly[0]!;
	const triAreas: number[] = [];
	let totalArea = 0;
	for (let i = 1; i + 1 < poly.length; i++) {
		const a = poly[i]!;
		const b = poly[i + 1]!;
		const ta = 0.5 * Math.abs((a[0] - p0[0]) * (b[1] - p0[1]) - (b[0] - p0[0]) * (a[1] - p0[1]));
		triAreas.push(ta);
		totalArea += ta;
	}
	if (!(totalArea > 0)) return { flux: 0, clippedArea: 0, usedFallback: true };
	const SAMPLES = fallbackSamples;
	let sum = 0;
	for (let s = 0; s < SAMPLES; s++) {
		let seen: boolean | null = null;
		// A point that no query can settle is drawn again: such points have no area.
		for (let attempt = 0; seen === null && attempt < ATTEMPTS; attempt++) {
			const uPick = ((s + draw()) / SAMPLES) * totalArea;
			let acc = 0;
			let ti = 0;
			for (; ti + 1 < triAreas.length; ti++) {
				acc += triAreas[ti]!;
				if (uPick <= acc) break;
			}
			let r1 = draw();
			let r2 = draw();
			if (r1 + r2 > 1) {
				r1 = 1 - r1;
				r2 = 1 - r2;
			}
			const a = poly[ti + 1]!;
			const b = poly[ti + 2]!;
			const u = p0[0] + r1 * (a[0] - p0[0]) + r2 * (b[0] - p0[0]);
			const v = p0[1] + r1 * (a[1] - p0[1]) + r2 * (b[1] - p0[1]);
			seen = checkVisibilityAt(u, v);
			if (seen) sum += Math.exp(-beam.sigmaA * Math.max(0, effL0 + effLu * u + effLv * v));
		}
		// To call it dark would lose light that photons were told to leave to the planes.
		if (seen === null) throw new Error('planar-visibility-unsettled');
	}
	return {
		flux: beam.throughput * totalArea * (sum / SAMPLES),
		clippedArea,
		usedFallback: true,
	};
}

/**
 * Helper: spectral dual projection weights `[w0, w1, w2]` at wavelength node `nodeIdx`
 * matching `wavelength-lanes.ts` (`wavelengthTables().dual`, used by `projectSpectralBundle`).
 */
export function spectralNodeDual(nodeIdx: number): readonly [number, number, number] {
	const { dual } = wavelengthTables();
	const at = 3 * nodeIdx;
	return [dual[at]!, dual[at + 1]!, dual[at + 2]!];
}

/**
 * Helper: spectral basis weights `[b0, b1, b2]` at wavelength node `nodeIdx`
 * matching `wavelength-lanes.ts` (`wavelengthTables().basis`).
 */
export function spectralNodeBasis(nodeIdx: number): readonly [number, number, number] {
	const { basis } = wavelengthTables();
	const at = 3 * nodeIdx;
	return [basis[at]!, basis[at + 1]!, basis[at + 2]!];
}

/** Convenience: spectral bundle node indices for one hero node `0..WAVELENGTH_NODES-1`. */
export function coupledSpectralNodes(firstNode: number): number[] {
	const stride = Math.floor(WAVELENGTH_NODES / SPECTRAL_BUNDLE_LANES);
	const out: number[] = [];
	for (let j = 0; j < SPECTRAL_BUNDLE_LANES; j++) {
		const n = (firstNode + j * stride) % WAVELENGTH_NODES;
		out.push(n);
	}
	return out;
}

/** Re-export for convenience in planar-word spectral band projection. */
export { NODE_BAND, nodeWavelength, upsample };
