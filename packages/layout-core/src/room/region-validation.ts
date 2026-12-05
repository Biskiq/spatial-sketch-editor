import type { LayoutVec2 } from '../geometry/coordinates';
import { polygonsShareInteriorArea } from '../geometry/face-extraction';
import { MAX_LAYOUT_DIMENSION_METERS } from '../geometry/limits';
import { LAYOUT_GEOMETRY_EPSILON } from '../geometry/openings';
import type { LayoutDocumentIssue } from '../plan/issue';
import { evaluateCarrierMaterial } from '../geometry/surface-stage/material';
import { convexRings, intersectRings, signedArea } from '../geometry/surface-stage/clip';
import type { SurfaceVoid } from '../geometry/surface-stage/types';
import { compileLayoutVoid } from '../geometry/voids';
import { voidsTargetingRegion } from '../geometry/voids';
import { orientXZ } from '../geometry/robust-orientation';
import { spaceOutlineSelfIntersects, spaceOutlineSignedArea } from './space-outline';
import type { LayoutRegion, LayoutVoid } from '../wall/types';
import { normalizeRegionAzimuth, regionFormProfile } from './region/form';

/**
 * Region admission predicates shared by the canonical reader and the compiler.
 *
 * This module deliberately imports no document codec: `layout-region.ts` owns the
 * planners and imports the codec, while the codec imports these predicates. One
 * direction keeps the module graph acyclic at runtime.
 */

export const MAX_LAYOUT_REGION_POINTS = 1024;
export const LAYOUT_SLICE_CONTACT_METERS = 1e-4;

/**
 * World-relative vertical band of one region.
 *
 * `datum` is the Level elevation. A floor region's top is its datum face and its
 * body extends down; an overhead region's underside is its datum face and its
 * body extends up (§5.1). A sloped overhead region's band is the conservative
 * `[eave, eave + rise + thickness]` (§3.2), which is what G5 overlaps compare.
 */
export function regionVerticalBand(region: LayoutRegion, datum: number): [number, number] {
	const face = datum + region.elevation;
	if (region.role === 'floor') return [face - region.thickness, face];
	const rise = region.form.kind === 'flat' ? 0 : region.form.rise;
	return [face, face + rise + region.thickness];
}

export function regionFootprintBounds(points: readonly LayoutVec2[]) {
	const xs = points.map(([x]) => x);
	const zs = points.map(([, z]) => z);
	return {
		minX: Math.min(...xs),
		maxX: Math.max(...xs),
		minZ: Math.min(...zs),
		maxZ: Math.max(...zs),
	};
}

export type RegionGeometryCandidate = {
	readonly region: LayoutRegion;
	readonly index: number;
	readonly band: [number, number];
	readonly bounds: ReturnType<typeof regionFootprintBounds>;
	/** Canonical evaluated material: the stage's own pieces, void cuts included. */
	readonly material: LayoutVec2[][];
	/** The explicit target voids this material was evaluated with, by identity. */
	readonly voids: readonly SurfaceVoid[];
};

export type RegionGeometryAdmission = {
	readonly candidate?: RegionGeometryCandidate;
	readonly issues: LayoutDocumentIssue[];
};

/**
 * Admit one Region's own shape and form, without looking at any neighbour.
 *
 * The full and incremental G5 readers share this function, so a changed Region
 * answers exactly the issues the full pass would answer for it.
 */
export function admitRegionGeometry(
	region: LayoutRegion,
	index: number,
	levelElevationOf?: (levelId: string) => number,
	voids: readonly SurfaceVoid[] = [],
): RegionGeometryAdmission {
	const issues: LayoutDocumentIssue[] = [];
	const { points } = region.footprint;
	const path = `$.regions[${index}].footprint.points`;
	const reject = (code: string, message: string) => issues.push({ path, code, message });
	const rejectForm = (code: string, message: string) =>
		issues.push({ path: `$.regions[${index}].form`, code, message });
	const form = region.form;
	if (form === undefined || form === null || typeof form !== 'object') {
		rejectForm('invalid_value', 'Region form is required');
		return { issues };
	}
	// Read through an `unknown` view so a hand-built document with an
	// unrecognized kind is refused here as well as in the codec.
	const kind: unknown = (form as { kind?: unknown }).kind;
	if (kind !== 'flat' && kind !== 'shed' && kind !== 'gable') {
		rejectForm('invalid_value', `Unknown Region form '${String(kind)}'`);
		return { issues };
	}
	if (form.kind !== 'flat') {
		if (region.role !== 'overhead') {
			rejectForm('region_form_requires_overhead', 'A sloped Region form requires an overhead role');
			return { issues };
		}
		if (!Number.isFinite(form.rise) || form.rise <= 0) {
			rejectForm(
				'region_form_rise_invalid',
				'Region form rise must be finite and greater than zero',
			);
			return { issues };
		}
		if (form.rise > MAX_LAYOUT_DIMENSION_METERS) {
			rejectForm('dimension_out_of_range', 'Region form rise is limited to 1000 m');
			return { issues };
		}
		if (!Number.isFinite(form.azimuth)) {
			rejectForm('region_form_azimuth_invalid', 'Region form azimuth must be finite');
			return { issues };
		}
		if (normalizeRegionAzimuth(form.azimuth) !== form.azimuth) {
			rejectForm('region_form_azimuth_invalid', 'Region form azimuth must be canonical');
			return { issues };
		}
		if (form.kind === 'gable' && !Number.isFinite(form.ridgeOffset)) {
			rejectForm('region_form_ridge_invalid', 'Region gable ridge offset must be finite');
			return { issues };
		}
		if (form.kind === 'gable') {
			const cosine = Math.cos(form.azimuth);
			const sine = Math.sin(form.azimuth);
			let min = Infinity;
			let max = -Infinity;
			for (const [x, z] of points) {
				const q = x * cosine + z * sine;
				if (q < min) min = q;
				if (q > max) max = q;
			}
			const half = (max - min) / 2;
			if (!(half > LAYOUT_GEOMETRY_EPSILON)) {
				rejectForm(
					'region_form_projection_degenerate',
					'Region form has no usable projected extent',
				);
				return { issues };
			}
			if (!(half - Math.abs(form.ridgeOffset) > LAYOUT_GEOMETRY_EPSILON)) {
				rejectForm(
					'region_ridge_outside',
					'Region gable ridge must lie strictly inside the footprint half extent',
				);
				return { issues };
			}
		}
		const profile = regionFormProfile(form, points);
		if (profile === null) {
			rejectForm('region_form_projection_degenerate', 'Region form has no usable projected extent');
			return { issues };
		}
		if (region.elevation + form.rise + region.thickness > MAX_LAYOUT_DIMENSION_METERS) {
			rejectForm('dimension_out_of_range', 'Region form top is limited to 1000 m');
			return { issues };
		}
	}
	if (points.length < 3 || points.length > MAX_LAYOUT_REGION_POINTS) {
		reject('region_point_count', 'A region requires 3 to 1024 footprint points');
		return { issues };
	}
	if (new Set(points.map(([x, z]) => `${x},${z}`)).size !== points.length) {
		reject('region_repeated_vertex', 'Region footprint vertices must be distinct');
		return { issues };
	}
	const lengths = points.map(([x, z], i) => {
		const next = points[(i + 1) % points.length]!;
		return Math.hypot(next[0] - x, next[1] - z);
	});
	if (lengths.some((length) => length > MAX_LAYOUT_DIMENSION_METERS)) {
		reject('dimension_out_of_range', 'A region footprint edge exceeds 1000 m');
		return { issues };
	}
	if (lengths.some((length) => length <= LAYOUT_GEOMETRY_EPSILON)) {
		reject(
			'region_short_edge',
			'Region footprint edges must be longer than the geometry tolerance',
		);
		return { issues };
	}
	const backtracks = points.some((point, i) => {
		const before = points[(i + points.length - 1) % points.length]!;
		const after = points[(i + 1) % points.length]!;
		return (
			orientXZ(before, point, after) === 0 &&
			(before[0] - point[0]) * (after[0] - point[0]) +
				(before[1] - point[1]) * (after[1] - point[1]) >
				0
		);
	});
	if (backtracks || spaceOutlineSelfIntersects(points)) {
		reject('region_self_intersection', 'Region footprint must be a simple polygon');
		return { issues };
	}
	const [x, z] = points[0]!;
	if (spaceOutlineSignedArea(points.map(([px, pz]) => [px - x, pz - z])) <= 0) {
		reject('region_nonpositive_area', 'Region footprint must have positive signed area in X/Z');
		return { issues };
	}
	const band = regionVerticalBand(region, levelElevationOf?.(region.levelId) ?? 0);
	const targeting = voidsTargetingRegion(voids, region.id);
	return {
		candidate: {
			region,
			index,
			band,
			bounds: regionFootprintBounds(points),
			material: regionMaterial(region, band, targeting),
			voids: targeting,
		},
		issues,
	};
}

/**
 * One Region's canonical material for a world band.
 *
 * A flat Region loses every void that names it, in void-id order, through the
 * one `evaluateCarrierMaterial` function; a sloped Region keeps today's
 * conservative footprint because format 14 never admits a sloped void target.
 */
function regionMaterial(
	region: LayoutRegion,
	band: [number, number],
	targeting: readonly SurfaceVoid[],
): LayoutVec2[][] {
	if (region.form.kind !== 'flat') return [region.footprint.points];
	return evaluateCarrierMaterial(
		{ footprint: region.footprint.points, bottomY: band[0], topY: band[1] },
		targeting,
	).pieces;
}

/** One G5 pair issue, or `undefined` when the two bands/bounds do not meet. */
export function regionOverlapIssue(
	a: RegionGeometryCandidate,
	b: RegionGeometryCandidate,
): LayoutDocumentIssue | undefined {
	if (
		a.bounds.maxX <= b.bounds.minX ||
		b.bounds.maxX <= a.bounds.minX ||
		a.bounds.maxZ <= b.bounds.minZ ||
		b.bounds.maxZ <= a.bounds.minZ ||
		Math.min(a.band[1], b.band[1]) - Math.max(a.band[0], b.band[0]) <= LAYOUT_GEOMETRY_EPSILON
	)
		return undefined;
	const left = a.material;
	const right = b.material;
	if (!left.some((ring) => right.some((other) => polygonsShareInteriorArea(ring, other)))) {
		return undefined;
	}
	return {
		path: `$.regions[${b.index}].footprint`,
		code: 'region_overlap',
		message: `Regions '${a.region.id}' and '${b.region.id}' overlap in volume`,
	};
}

/**
 * G1 and G5 for a whole region collection, in document order.
 *
 * `levelElevationOf` supplies each Region's world datum. Omitting it keeps the
 * historical floor-relative comparison (datum 0); the codec always supplies the
 * Level table, so cross-Level Regions compare in world bands.
 */
export function regionGeometryIssues(
	regions: readonly LayoutRegion[],
	levelElevationOf?: (levelId: string) => number,
	voids: readonly SurfaceVoid[] = [],
): LayoutDocumentIssue[] {
	const issues: LayoutDocumentIssue[] = [];
	const candidates: RegionGeometryCandidate[] = [];
	for (const [index, region] of regions.entries()) {
		const admission = admitRegionGeometry(region, index, levelElevationOf, voids);
		issues.push(...admission.issues);
		if (admission.candidate) candidates.push(admission.candidate);
	}
	const ordered = candidates.sort((a, b) => a.bounds.minX - b.bounds.minX || a.index - b.index);
	const overlaps: { first: number; second: number; issue: LayoutDocumentIssue }[] = [];
	for (const [index, a] of ordered.entries()) {
		for (let next = index + 1; next < ordered.length; next += 1) {
			const b = ordered[next]!;
			if (b.bounds.minX >= a.bounds.maxX) break;
			const [first, second] = a.index < b.index ? [a, b] : [b, a];
			const issue = regionOverlapIssue(first, second);
			if (issue) overlaps.push({ first: first.index, second: second.index, issue });
		}
	}
	overlaps.sort((a, b) => a.first - b.first || a.second - b.second);
	issues.push(...overlaps.map(({ issue }) => issue));
	return issues;
}

/**
 * `void_consumes_region` — an opening may not remove a carrier whole (§6.14).
 *
 * The check reads the same canonical material the stage reads: a flat Region
 * evaluated with every void that names it. When nothing remains, the named
 * void is the one that removes the most plan area (lowest id breaks a tie), so
 * the refusal is deterministic and names a target the creator can edit.
 */
export function voidConsumptionIssues(
	voids: readonly LayoutVoid[],
	regions: readonly LayoutRegion[],
	levelElevationOf?: (levelId: string) => number,
): LayoutDocumentIssue[] {
	if (voids.length === 0) return [];
	const issues: LayoutDocumentIssue[] = [];
	// Compile each void once against its own Level datum, keeping authored order
	// so a refusal can name the exact record it came from.
	const entries = voids.map((voidRecord, index) => ({
		index,
		compiled: compileLayoutVoid(voidRecord, levelElevationOf?.(voidRecord.levelId) ?? 0),
	}));
	const compiledVoids = entries.map(({ compiled }) => compiled);
	for (const region of regions) {
		if (region.form.kind !== 'flat') continue;
		const targeting = voidsTargetingRegion(compiledVoids, region.id);
		if (targeting.length === 0) continue;
		const datum = levelElevationOf?.(region.levelId) ?? 0;
		const band = regionVerticalBand(region, datum);
		const pieces = evaluateCarrierMaterial(
			{ footprint: region.footprint.points, bottomY: band[0], topY: band[1] },
			targeting,
		).pieces;
		if (pieces.length > 0) continue;
		const footprint = convexRings(region.footprint.points);
		const removedBy = (voidRecord: SurfaceVoid) => {
			const ring = convexRings(voidRecord.ring);
			return intersectRings(footprint, ring).reduce(
				(total, piece) => total + Math.abs(signedArea(piece)),
				0,
			);
		};
		const offender = entries
			.filter(({ compiled }) => compiled.cuts.includes(region.id))
			.sort(
				(left, right) =>
					removedBy(right.compiled) - removedBy(left.compiled) ||
					(left.compiled.id < right.compiled.id
						? -1
						: left.compiled.id > right.compiled.id
							? 1
							: 0),
			)[0]!;
		issues.push({
			path: `$.voids[${offender.index}].cuts`,
			code: 'void_consumes_region',
			message: `That opening would remove all of ${region.name ?? region.id}`,
		});
	}
	return issues;
}

/** Carry Wall intent through explicit planner lineage, preserving unchanged source. */
export function carryRegionWallIntents(
	regions: LayoutRegion[],
	correspondence: ReadonlyMap<string, readonly string[]>,
): LayoutRegion[] {
	if (regions.length === 0 || correspondence.size === 0) return regions;
	let changed = false;
	const result = regions.map((region) => {
		if (!region.intendedGaps.some((id) => correspondence.has(id))) return region;
		const intendedGaps = [
			...new Set(region.intendedGaps.flatMap((id) => correspondence.get(id) ?? [id])),
		].sort();
		if (
			intendedGaps.length === region.intendedGaps.length &&
			intendedGaps.every((id, index) => id === region.intendedGaps[index])
		)
			return region;
		changed = true;
		return { ...region, intendedGaps };
	});
	return changed ? result : regions;
}
