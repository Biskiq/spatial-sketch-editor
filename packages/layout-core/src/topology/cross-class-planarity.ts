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
 * lies strictly inside the other's solid, the union of its centerline segments
 * swept by ±thickness/2 with square ends. A crossing, a collinear overlap, a T onto
 * the centerline and an end stopping inside the thickness all satisfy it; an end
 * stopping flush on a face, at any angle, or two ends meeting end to end do not.
 * The solid is shrunk by `LAYOUT_GEOMETRY_EPSILON` so a flush end computed with
 * rounding noise is still flush.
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
		const points = centerlinePoints(wall, junctionPointById, sampling);
		if (!points) continue;
		entries.push({
			wall,
			base: wallBase(wall),
			band: wallBand(wall),
			points,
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

function centerlinePoints(
	wall: LayoutWall,
	junctionPointById: ReadonlyMap<string, LayoutVec2>,
	sampling: WallSamplingDerivation | undefined,
): readonly LayoutVec2[] | undefined {
	const start = junctionPointById.get(wall.startJunctionId);
	const end = junctionPointById.get(wall.endJunctionId);
	if (!start || !end) return undefined;
	if (wall.centerline.kind === 'line') return [start, end];
	const sampled = sampling
		? sampling.samples(wall, start, end, 'forward')
		: wallCenterlineSamples(wall, start, end, 'forward');
	return sampled?.samples.map((sample) => sample.point);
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

/** Does some point of `mover`'s centerline lie strictly inside `host`'s solid? */
function entersSolid(mover: ClassWall, host: ClassWall): boolean {
	const half = host.wall.thickness / 2 - LAYOUT_GEOMETRY_EPSILON;
	if (!(half > 0)) return false;
	const last = host.points.length - 2;
	for (let index = 0; index <= last; index += 1) {
		const origin = host.points[index]!;
		const next = host.points[index + 1]!;
		const dx = next[0] - origin[0];
		const dz = next[1] - origin[1];
		const length = Math.hypot(dx, dz);
		if (!(length > 0)) continue;
		const ux = dx / length;
		const uz = dz / length;
		// Square ends: only the Wall's own two ends are trimmed; interior sample
		// joints keep the full span so adjacent pieces of one solid stay joined.
		const low = !host.closed && index === 0 ? LAYOUT_GEOMETRY_EPSILON : 0;
		const high = !host.closed && index === last ? length - LAYOUT_GEOMETRY_EPSILON : length;
		if (!(high > low)) continue;
		const local = (point: LayoutVec2): LayoutVec2 => {
			const px = point[0] - origin[0];
			const pz = point[1] - origin[1];
			return [px * ux + pz * uz, -px * uz + pz * ux];
		};
		for (let step = 0; step + 1 < mover.points.length; step += 1) {
			if (segmentMeetsBox(local(mover.points[step]!), local(mover.points[step + 1]!), low, high, half)) {
				return true;
			}
		}
	}
	return false;
}

/** Liang–Barsky: does segment p→q meet the closed box [low, high] × [−half, half]? */
function segmentMeetsBox(
	p: LayoutVec2,
	q: LayoutVec2,
	low: number,
	high: number,
	half: number,
): boolean {
	let enter = 0;
	let leave = 1;
	const du = q[0] - p[0];
	const dv = q[1] - p[1];
	const clip = (denominator: number, numerator: number): boolean => {
		if (denominator === 0) return numerator >= 0;
		const t = numerator / denominator;
		if (denominator < 0) {
			if (t > leave) return false;
			if (t > enter) enter = t;
		} else {
			if (t < enter) return false;
			if (t < leave) leave = t;
		}
		return true;
	};
	return (
		clip(-du, p[0] - low) &&
		clip(du, high - p[0]) &&
		clip(-dv, p[1] + half) &&
		clip(dv, half - p[1]) &&
		enter <= leave
	);
}
