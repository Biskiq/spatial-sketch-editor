/**
 * G4 · CP3C.2 shared planar aperture support and prefixes.
 *
 * One discovery pass finds every uniform flat thin sheet in the scene. Forward
 * planar dispatch uses the eligible subset; reverse receiver gather uses the
 * same supports and prefix identities. Clipping and ray/support tests take the
 * same frozen sheet planes and corners, so the forward and reverse routes can
 * not disagree on a sheet aperture.
 */
import type { Vec3 } from '../atmosphere/types';
import { flatSheet, type FlatSheet } from '../optics/flat-sheet';
import type { OpticalScene } from '../optics/scene';
import { planarSheetEligibility, type PlanarSheetEligibility } from './planar-sheet';

export type Point2 = readonly [number, number];
export type Poly2 = readonly Point2[];

export type SheetApertureSupport = {
	readonly path: string;
	readonly sheet: FlatSheet;
	readonly eligibility: PlanarSheetEligibility;
	readonly roughness: number;
	readonly colour: readonly [number, number, number] | null;
	/** World-space corners in `-u-v, +u-v, +u+v, -u+v` order. */
	readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
};

export type PlanarAperturePrefix = {
	readonly prefixId: string;
	readonly sourceId: string;
	readonly sheetPath: string | null;
	readonly solidPath: string | null;
	readonly stage: 'source-sheet' | 'source-sheet-solid';
	readonly dependsOn: readonly string[];
};

export type PlanarApertureDiscovery = {
	/** Every uniform flat thin sheet, including rough and ineligible ones. */
	readonly supports: readonly SheetApertureSupport[];
	/** Supports admitted to the frozen planar dispatch. */
	readonly eligible: readonly SheetApertureSupport[];
	readonly byPath: ReadonlyMap<string, SheetApertureSupport>;
	/** Shared source -> sheet prefixes, one per source and flat thin sheet (incl. rough gather sheets). */
	readonly prefixes: ReadonlyMap<string, PlanarAperturePrefix>;
};

export type SheetSupportPlane = { readonly hn: Vec3; readonly hd: number };

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];

/** Stable prefix identity shared by forward words and reverse gather. */
export const planarPrefixId = (
	sourceId: string,
	sheetPath: string | null,
	solidPath: string | null = null,
): string => `${sourceId}\0${sheetPath ?? ''}\0${solidPath ?? ''}`;

export function sheetSupportCorners(
	sheet: Pick<FlatSheet, 'centre' | 'u' | 'v'>,
): readonly [Vec3, Vec3, Vec3, Vec3] {
	const { centre, u, v } = sheet;
	return [
		sub(sub(centre, u), v),
		sub(add(centre, u), v),
		add(add(centre, u), v),
		add(sub(centre, u), v),
	] as readonly [Vec3, Vec3, Vec3, Vec3];
}

/** The four inward sheet border planes, `dot(hn, p) + hd >= 0` inside the sheet. */
export function sheetSupportPlanes(
	sheet: Pick<FlatSheet, 'centre' | 'u' | 'v'>,
): readonly SheetSupportPlane[] {
	const lu2 = dot(sheet.u, sheet.u);
	const lv2 = dot(sheet.v, sheet.v);
	return [
		{ hn: sheet.u, hd: lu2 - dot(sheet.u, sheet.centre) },
		{ hn: neg(sheet.u), hd: lu2 + dot(sheet.u, sheet.centre) },
		{ hn: sheet.v, hd: lv2 - dot(sheet.v, sheet.centre) },
		{ hn: neg(sheet.v), hd: lv2 + dot(sheet.v, sheet.centre) },
	];
}

/**
 * Clip a 2D convex polygon by the sheet support planes pulled onto an affine
 * world-space launch patch `p(u, v) = p0 + u*pU + v*pV`. Shared by forward beam
 * clipping; the returned polygon is the exact clipped launch support.
 */
export function clipAffinePolygonBySupportPlanes(
	poly: Poly2,
	planes: readonly SheetSupportPlane[],
	p0: Vec3,
	pU: Vec3,
	pV: Vec3,
): Point2[] {
	let current: Point2[] = poly.map((p) => [p[0], p[1]] as Point2);
	const eps = 1e-11;
	for (const plane of planes) {
		if (current.length < 3) return [];
		const nx = dot(plane.hn, pU);
		const ny = dot(plane.hn, pV);
		const c = dot(plane.hn, p0) + plane.hd;
		const out: Point2[] = [];
		let prev = current[current.length - 1]!;
		let prevD = nx * prev[0] + ny * prev[1] + c;
		let prevIn = prevD >= -eps;
		for (const curr of current) {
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
		current = out;
	}
	return current;
}

/** Clip a short segment `a -> b` against the sheet support planes. */
export function clipSegmentToSupportPlanes(
	planes: readonly SheetSupportPlane[],
	a: Vec3,
	b: Vec3,
): readonly [number, number] | null {
	let t0 = 0;
	let t1 = 1;
	for (const { hn, hd } of planes) {
		const da = dot(hn, a) + hd;
		const db = dot(hn, b) + hd;
		const d = db - da;
		if (Math.abs(d) <= 1e-30) {
			if (da < -1e-11) return null;
			continue;
		}
		const t = -da / d;
		if (d > 0) t0 = Math.max(t0, t);
		else t1 = Math.min(t1, t);
		if (t0 > t1 + 1e-12) return null;
	}
	return t0 <= t1 ? [t0, t1] : null;
}

/** Exact ray/sheet-support hit with the same half-edge bounds as the forward clip. */
export function raySheetSupportHit(
	support: SheetApertureSupport,
	at: Vec3,
	direction: Vec3,
	slack = 1 + 1e-6,
): { readonly t: number; readonly point: Vec3; readonly u: number; readonly v: number } | null {
	const { sheet } = support;
	const exit = dot(direction, sheet.normal);
	if (Math.abs(exit) <= 1e-12) return null;
	const t = dot(sub(sheet.centre, at), sheet.normal) / exit;
	if (!(t > 0)) return null;
	const point: Vec3 = [at[0] + t * direction[0], at[1] + t * direction[1], at[2] + t * direction[2]];
	const rel = sub(point, sheet.centre);
	const u = dot(rel, sheet.u);
	const v = dot(rel, sheet.v);
	if (Math.abs(u) > dot(sheet.u, sheet.u) * slack) return null;
	if (Math.abs(v) > dot(sheet.v, sheet.v) * slack) return null;
	return { t, point, u, v };
}

/** Whether a world point lies in the clipped sheet support. */
export function pointInSheetSupport(
	support: SheetApertureSupport,
	point: Vec3,
	slack = 1 + 1e-6,
): boolean {
	const rel = sub(point, support.sheet.centre);
	return (
		Math.abs(dot(rel, support.sheet.u)) <= dot(support.sheet.u, support.sheet.u) * slack &&
		Math.abs(dot(rel, support.sheet.v)) <= dot(support.sheet.v, support.sheet.v) * slack
	);
}

/**
 * Discover shared flat-sheet supports and source -> sheet prefixes once. The
 * result is frozen before production draws; no later query changes membership.
 */
export function discoverPlanarApertures(
	scene: OpticalScene,
	sources: readonly { readonly sourceId: string }[] = [],
): PlanarApertureDiscovery {
	const supports: SheetApertureSupport[] = [];
	const eligible: SheetApertureSupport[] = [];
	const byPath = new Map<string, SheetApertureSupport>();
	for (const [path, occ] of scene.occurrences) {
		const surface = occ.materials[0]?.surface;
		if (surface?.kind !== 'thin-sheet') continue;
		if (new Set(occ.materials.map((material) => material?.id)).size !== 1) continue;
		const { min, max } = occ.bounds;
		const sheet = flatSheet(scene, path, [min.x, min.y, min.z], [max.x, max.y, max.z]);
		if (!sheet) continue;
		const eligibility = planarSheetEligibility(surface);
		const support: SheetApertureSupport = {
			path,
			sheet,
			eligibility,
			roughness: surface.roughness ?? 0,
			colour: surface.sheetColour ?? null,
			corners: sheetSupportCorners(sheet),
		};
		supports.push(support);
		byPath.set(path, support);
		if (eligibility.eligible) eligible.push(support);
	}
	const prefixes = new Map<string, PlanarAperturePrefix>();
	for (const source of sources) {
		// Reverse gather keeps rough sheets above the planar limit, so prefix ownership
		// covers every flat thin sheet; forward dispatch still uses `eligible` only.
		for (const support of supports) {
			const prefixId = planarPrefixId(source.sourceId, support.path);
			prefixes.set(prefixId, {
				prefixId,
				sourceId: source.sourceId,
				sheetPath: support.path,
				solidPath: null,
				stage: 'source-sheet',
				dependsOn: [source.sourceId, support.path],
			});
		}
	}
	return { supports, eligible, byPath, prefixes };
}

/** Prefix for a frozen word, derived from the shared source -> sheet prefix. */
export function planarWordPrefix(
	sourceId: string,
	sheetPath: string | null,
	solidPath: string,
	discovery: PlanarApertureDiscovery,
): PlanarAperturePrefix {
	const prefixId = planarPrefixId(sourceId, sheetPath, solidPath);
	return (
		discovery.prefixes.get(prefixId) ?? {
			prefixId,
			sourceId,
			sheetPath,
			solidPath,
			stage: 'source-sheet-solid',
			dependsOn: [
				...(sheetPath ? [sourceId, sheetPath] : [sourceId]),
				solidPath,
			],
		}
	);
}
