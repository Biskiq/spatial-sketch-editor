/**
 * Band-gated planarity between base classes (ML11a).
 *
 * Inside one base class the component-scoped gate in `wall-first.ts` is unchanged:
 * a component shares one base (`junction_mixed_base`), so every pair it relates has
 * overlapping bands and the band gate is the identity there. This stage relates the
 * pairs that gate never sees, Walls of two different classes:
 *
 * ```text
 * bands disjoint or touching   no relation: they may cross or coincide in plan
 * bands overlap by > ε         abutment only: a centerline may meet the other
 *                              Wall's faces or end caps, never its thickness
 *                              -> otherwise `wall_crossing`
 * ```
 *
 * "Entering the thickness" is one predicate: some point of one Wall's centerline
 * lies strictly inside the other's solid. The solid is the compiled one: the strip
 * of quads between consecutive centerline samples offset by ±thickness/2 along
 * each sample's own normal, exactly the face polylines the compiler emits, with
 * square ends. (A rectangle per segment differs from it at a curved Wall's sample
 * joints: it leaves a wedge open on the convex side, through which a radial Wall
 * reaches the centerline, and overhangs both chord faces.) A crossing, a collinear
 * overlap, a T onto the centerline and an end stopping inside the thickness all
 * satisfy it; an end stopping flush on a face, at any angle, or two ends meeting
 * end to end do not. Faces and the Wall's own end caps are shrunk by
 * `LAYOUT_GEOMETRY_EPSILON`, so a flush end computed with rounding noise is still
 * flush; the shared edges between quads are not, so no point falls between them.
 *
 * The candidates come from one plan index over every Wall of the Level, boxes padded
 * by half the thickness, filtered by class and band, so the work is the pairs that
 * can relate, never the Level squared. On a one-class Level the stage returns before
 * it builds anything (G0).
 */
import { LAYOUT_GEOMETRY_EPSILON } from '../geometry/openings';
import type { LayoutGeometryIssue } from '../geometry/types';
import type { LayoutVec2 } from '../geometry/coordinates';
import { countWork } from '../kernel/work-observer';
import type { WallSamplingDerivation } from '../wall/centerline';
import { wallCenterlineSamples } from '../wall/centerline';
import { isClosedWall } from '../wall/closed-wall';
import type { LayoutDocumentWallFirst, LayoutWall } from '../wall/types';
import type { PlanBox } from '../world/plan-box-index';
import { createPlanBoxIndex } from '../world/plan-box-index';
import { bandsOverlap, hasSingleBaseClass, wallBand, wallBase, type WallBand } from './base-class';

type ClassWall = {
	wall: LayoutWall;
	base: number;
	band: WallBand;
	points: readonly LayoutVec2[];
	normals: readonly LayoutVec2[];
	closed: boolean;
	box: PlanBox;
};

/**
 * The first cross-class pair whose bands overlap and whose solids are entered, in
 * document order of the first Wall then the second. `affectedWallIds` scopes a
 * patch pass to pairs with at least one affected member.
 */
export function validateCrossClassPlanarity(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	junctionPointById: ReadonlyMap<string, LayoutVec2>,
	sampling?: WallSamplingDerivation,
	affectedWallIds?: ReadonlySet<string>,
): LayoutGeometryIssue | undefined {
	if (hasSingleBaseClass(document.walls)) return undefined;
	const entries: ClassWall[] = [];
	for (const wall of document.walls) {
		const centerline = centerlineSamples(wall, junctionPointById, sampling);
		if (!centerline) continue;
		const { points, normals } = centerline;
		entries.push({
			wall,
			base: wallBase(wall),
			band: wallBand(wall),
			points,
			normals,
			closed: isClosedWall(wall),
			box: paddedBox(points, wall.thickness / 2),
		});
	}
	const index = createPlanBoxIndex(entries.map((entry) => entry.box));
	for (let first = 0; first < entries.length; first += 1) {
		const a = entries[first]!;
		for (const second of index.overlaps(a.box)) {
			if (second <= first) continue;
			const b = entries[second]!;
			if (a.base === b.base) continue;
			if (affectedWallIds && !affectedWallIds.has(a.wall.id) && !affectedWallIds.has(b.wall.id)) {
				continue;
			}
			if (!bandsOverlap(a.band, b.band)) continue;
			countWork('pairs:wall-wall:cross-class');
			const entering = entersSolid(a, b) ? a : entersSolid(b, a) ? b : undefined;
			if (!entering) continue;
			const host = entering === a ? b : a;
			return {
				path: `topology.${a.wall.id}`,
				code: 'wall_crossing',
				message: `Walls '${a.wall.id}' and '${b.wall.id}' stand on different bases with overlapping heights and no Junction: '${entering.wall.id}' enters the thickness of '${host.wall.id}'`,
				targetId: b.wall.id,
			};
		}
	}
	return undefined;
}

/** Centerline samples and their normals, as the compiler offsets the faces. */
function centerlineSamples(
	wall: LayoutWall,
	junctionPointById: ReadonlyMap<string, LayoutVec2>,
	sampling: WallSamplingDerivation | undefined,
): { points: readonly LayoutVec2[]; normals: readonly LayoutVec2[] } | undefined {
	const start = junctionPointById.get(wall.startJunctionId);
	const end = junctionPointById.get(wall.endJunctionId);
	if (!start || !end) return undefined;
	if (wall.centerline.kind === 'line') {
		const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
		if (!(length > 0)) return undefined;
		const normal: LayoutVec2 = [-(end[1] - start[1]) / length, (end[0] - start[0]) / length];
		return { points: [start, end], normals: [normal, normal] };
	}
	const sampled = sampling
		? sampling.samples(wall, start, end, 'forward')
		: wallCenterlineSamples(wall, start, end, 'forward');
	if (!sampled) return undefined;
	return {
		points: sampled.samples.map((sample) => sample.point),
		normals: sampled.samples.map((sample) => sample.normal),
	};
}

function paddedBox(points: readonly LayoutVec2[], pad: number): PlanBox {
	let minX = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxZ = -Infinity;
	for (const [x, z] of points) {
		minX = Math.min(minX, x);
		minZ = Math.min(minZ, z);
		maxX = Math.max(maxX, x);
		maxZ = Math.max(maxZ, z);
	}
	return { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad };
}

/** Does some point of `mover`'s centerline lie strictly inside `host`'s compiled solid? */
function entersSolid(mover: ClassWall, host: ClassWall): boolean {
	const half = host.wall.thickness / 2;
	if (!(half > LAYOUT_GEOMETRY_EPSILON)) return false;
	const last = host.points.length - 2;
	const side = (index: number, sign: number): LayoutVec2 => {
		const point = host.points[index]!;
		const normal = host.normals[index]!;
		return [point[0] + sign * half * normal[0], point[1] + sign * half * normal[1]];
	};
	for (let index = 0; index <= last; index += 1) {
		// Quad A B C D: front face A→B, back face C→D, joints B→C and D→A. Only the
		// faces and the Wall's own ends are shrunk; an interior joint stays closed
		// so adjacent quads of one solid share it.
		const quad = [side(index, 1), side(index + 1, 1), side(index + 1, -1), side(index, -1)];
		const shrink = [
			LAYOUT_GEOMETRY_EPSILON,
			!host.closed && index === last ? LAYOUT_GEOMETRY_EPSILON : 0,
			LAYOUT_GEOMETRY_EPSILON,
			!host.closed && index === 0 ? LAYOUT_GEOMETRY_EPSILON : 0,
		];
		for (let step = 0; step + 1 < mover.points.length; step += 1) {
			if (segmentMeetsConvex(mover.points[step]!, mover.points[step + 1]!, quad, shrink)) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Cyrus–Beck: does segment p→q meet the convex polygon whose edge `i` is moved
 * inward by `shrink[i]`? A degenerate polygon meets nothing.
 */
function segmentMeetsConvex(
	p: LayoutVec2,
	q: LayoutVec2,
	polygon: readonly LayoutVec2[],
	shrink: readonly number[],
): boolean {
	let area = 0;
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		area += a[0] * b[1] - b[0] * a[1];
	}
	if (!(Math.abs(area) > 0)) return false;
	const orientation = area > 0 ? 1 : -1;
	let enter = 0;
	let leave = 1;
	const du = q[0] - p[0];
	const dv = q[1] - p[1];
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const ex = b[0] - a[0];
		const ez = b[1] - a[1];
		const length = Math.hypot(ex, ez);
		if (!(length > 0)) continue;
		// Inward unit normal of edge a→b.
		const nx = (-ez / length) * orientation;
		const nz = (ex / length) * orientation;
		// Constraint: n · (x − a) ≥ shrink, with x = p + t (q − p).
		const start = nx * (p[0] - a[0]) + nz * (p[1] - a[1]) - shrink[index]!;
		const rate = nx * du + nz * dv;
		if (rate === 0) {
			if (start < 0) return false;
			continue;
		}
		const t = -start / rate;
		if (rate > 0) {
			if (t > enter) enter = t;
		} else if (t < leave) leave = t;
		if (enter > leave) return false;
	}
	return enter <= leave;
}
