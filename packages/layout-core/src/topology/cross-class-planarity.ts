/**
 * Band-gated planarity between base classes (ML11a), maintained for ML11b.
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
 * "Entering the thickness" is one predicate on the compiled solids: two Walls of
 * different bases with overlapping bands may touch, but their solids may not
 * overlap by more than `LAYOUT_GEOMETRY_EPSILON`. A Wall's solid is the strip of
 * quads between consecutive centerline samples offset by ±thickness/2 along each
 * sample's own normal, exactly the face polylines the compiler emits, with the
 * square ends a Wall without a Junction compiles to. So:
 *
 * ```text
 * square end flush on a face         touches            admitted
 * parallel Wall flush on a face      touches            admitted
 * end to end, collinear              touches            admitted
 * crossing, T, end inside thickness  overlap            wall_crossing
 * side by side, faces interpenetrate overlap            wall_crossing
 * oblique square end on a face       corner overlaps    wall_crossing
 * square end on a concave face       corners overlap    wall_crossing
 * ```
 *
 * A centerline-only test, or a rectangle per segment, differs from the compiled
 * solids: it admits side-by-side interpenetration, and at a curved Wall's sample
 * joints it leaves a wedge open on the convex side and overhangs both chord faces.
 *
 * The candidates come from one plan index over every Wall of the Level, boxes padded
 * by half the thickness, filtered by class and band, so the work is the pairs that
 * can relate, never the Level squared. On a one-class Level the stage returns before
 * it builds anything (G0).
 *
 * ML11b locality: a one-Level document reuses the index across every pointermove
 * (`WallClassIndex`), so a scoped pass samples only the affected Walls and queries
 * those boxes against the maintained index. It never re-samples or re-indexes an
 * untouched Wall. Without a maintained index a scoped pass falls back to the
 * canonical whole-Level build and filters pairs afterwards (correct, not local).
 */
import { LAYOUT_GEOMETRY_EPSILON } from '../geometry/openings';
import type { LayoutGeometryIssue } from '../geometry/types';
import type { LayoutVec2 } from '../geometry/coordinates';
import { countWork } from '../kernel/work-observer';
import type { WallSamplingDerivation } from '../wall/centerline';
import { wallCenterlineSamples } from '../wall/centerline';
import type { LayoutDocumentWallFirst, LayoutWall } from '../wall/types';
import type { PlanBox } from '../world/plan-box-index';
import { createPlanBoxIndex } from '../world/plan-box-index';
import { bandsOverlap, hasSingleBaseClass, wallBand, wallBase, type WallBand } from './base-class';

/** One Wall's plan solid and band, as the cross-class stage reads it. */
export type WallClassEntry = {
	wall: LayoutWall;
	base: number;
	band: WallBand;
	points: readonly LayoutVec2[];
	normals: readonly LayoutVec2[];
	box: PlanBox;
};

/** A maintained Level Wall index: rebuilt once per baseline, queried per move. */
export type WallClassIndex = {
	readonly entries: readonly WallClassEntry[];
	readonly byWallId: ReadonlyMap<string, WallClassEntry>;
	readonly index: ReturnType<typeof createPlanBoxIndex>;
};

/**
 * Build the Level's maintained Wall class index. `undefined` on a one-class Level:
 * the stage is the identity there and pays nothing.
 */
export function createWallClassIndex(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	junctionPointById: ReadonlyMap<string, LayoutVec2>,
	sampling?: WallSamplingDerivation,
): WallClassIndex | undefined {
	if (hasSingleBaseClass(document.walls)) return undefined;
	const entries = wallClassEntries(document.walls, junctionPointById, sampling);
	if (entries.length === 0) return undefined;
	countWork('topology:wall-class-index-build', entries.length);
	return {
		entries,
		byWallId: new Map(entries.map((entry) => [entry.wall.id, entry] as const)),
		index: createPlanBoxIndex(entries.map((entry) => entry.box)),
	};
}

function wallClassEntries(
	walls: readonly LayoutWall[],
	junctionPointById: ReadonlyMap<string, LayoutVec2>,
	sampling: WallSamplingDerivation | undefined,
): WallClassEntry[] {
	const entries: WallClassEntry[] = [];
	for (const wall of walls) {
		const centerline = centerlineSamples(wall, junctionPointById, sampling);
		if (!centerline) continue;
		const { points, normals } = centerline;
		entries.push({
			wall,
			base: wallBase(wall),
			band: wallBand(wall),
			points,
			normals,
			box: paddedBox(points, wall.thickness / 2),
		});
	}
	return entries;
}

/**
 * The first cross-class pair whose bands overlap and whose solids are entered, in
 * document order of the first Wall then the second. `affectedWallIds` scopes a
 * patch pass to pairs with at least one affected member. A supplied
 * `maintainedIndex` (built once by `createWallClassIndex`) keeps that scoped pass
 * local: only affected Walls are sampled, and their boxes query the maintained
 * index.
 */
export function validateCrossClassPlanarity(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	junctionPointById: ReadonlyMap<string, LayoutVec2>,
	sampling?: WallSamplingDerivation,
	affectedWallIds?: ReadonlySet<string>,
	maintainedIndex?: WallClassIndex,
): LayoutGeometryIssue | undefined {
	if (hasSingleBaseClass(document.walls)) return undefined;

	if (maintainedIndex && affectedWallIds) {
		return scopedFailure(document, maintainedIndex, junctionPointById, sampling, affectedWallIds);
	}

	const index = maintainedIndex ?? createWallClassIndex(document, junctionPointById, sampling);
	if (!index) return undefined;
	const entries = index.entries;
	for (let first = 0; first < entries.length; first += 1) {
		const a = entries[first]!;
		for (const second of index.index.overlaps(a.box)) {
			if (second <= first) continue;
			const b = entries[second]!;
			if (a.base === b.base) continue;
			if (affectedWallIds && !affectedWallIds.has(a.wall.id) && !affectedWallIds.has(b.wall.id)) {
				continue;
			}
			const failure = pairFailure(a, b);
			if (failure) return failure;
		}
	}
	return undefined;
}

/** The AFFECTED-ONLY pass over the maintained index. */
function scopedFailure(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	maintained: WallClassIndex,
	junctionPointById: ReadonlyMap<string, LayoutVec2>,
	sampling: WallSamplingDerivation | undefined,
	affectedWallIds: ReadonlySet<string>,
): LayoutGeometryIssue | undefined {
	countWork('topology:wall-class-index-reused', 1);
	const affectedWalls = document.walls.filter((wall) => affectedWallIds.has(wall.id));
	const fresh = wallClassEntries(affectedWalls, junctionPointById, sampling);
	countWork('topology:wall-class-entry', fresh.length);
	if (fresh.length === 0) return undefined;
	const orderByWallId = new Map(document.walls.map((wall, index) => [wall.id, index] as const));
	const pairs = new Map<string, readonly [WallClassEntry, WallClassEntry]>();
	const addPair = (first: WallClassEntry, second: WallClassEntry): void => {
		if (first.wall.id === second.wall.id) return;
		const firstOrder = orderByWallId.get(first.wall.id) ?? Number.MAX_SAFE_INTEGER;
		const secondOrder = orderByWallId.get(second.wall.id) ?? Number.MAX_SAFE_INTEGER;
		const [a, b] =
			firstOrder <= secondOrder ? ([first, second] as const) : ([second, first] as const);
		pairs.set(`${a.wall.id}\u0000${b.wall.id}`, [a, b]);
	};
	for (const entry of fresh) {
		countWork('topology:wall-class-index-query', 1);
		for (const candidateIndex of maintained.index.overlaps(entry.box)) {
			const other = maintained.entries[candidateIndex]!;
			// Affected × affected below, from the fresh entries only.
			if (affectedWallIds.has(other.wall.id)) continue;
			addPair(entry, other);
		}
	}
	for (let first = 0; first < fresh.length; first += 1) {
		for (let second = first + 1; second < fresh.length; second += 1) {
			addPair(fresh[first]!, fresh[second]!);
		}
	}
	const ordered = [...pairs.values()].sort((left, right) => {
		const leftFirst = orderByWallId.get(left[0].wall.id) ?? Number.MAX_SAFE_INTEGER;
		const rightFirst = orderByWallId.get(right[0].wall.id) ?? Number.MAX_SAFE_INTEGER;
		if (leftFirst !== rightFirst) return leftFirst - rightFirst;
		return (
			(orderByWallId.get(left[1].wall.id) ?? Number.MAX_SAFE_INTEGER) -
			(orderByWallId.get(right[1].wall.id) ?? Number.MAX_SAFE_INTEGER)
		);
	});
	for (const [first, second] of ordered) {
		const failure = pairFailure(first, second);
		if (failure) return failure;
	}
	return undefined;
}

function pairFailure(
	first: WallClassEntry,
	second: WallClassEntry,
): LayoutGeometryIssue | undefined {
	if (first.base === second.base) return undefined;
	if (!bandsOverlap(first.band, second.band)) return undefined;
	countWork('pairs:wall-wall:cross-class');
	if (!solidsOverlap(first, second)) return undefined;
	return {
		path: `topology.${first.wall.id}`,
		code: 'wall_crossing',
		message: `Walls '${first.wall.id}' and '${second.wall.id}' stand on different bases with overlapping heights and no Junction, and their thicknesses overlap`,
		targetId: second.wall.id,
	};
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

/** The compiled solid as convex quads, one per sample interval (fold-free offset). */
function solidQuads(entry: WallClassEntry): LayoutVec2[][] {
	const half = entry.wall.thickness / 2;
	const side = (index: number, sign: number): LayoutVec2 => {
		const point = entry.points[index]!;
		const normal = entry.normals[index]!;
		return [point[0] + sign * half * normal[0], point[1] + sign * half * normal[1]];
	};
	const quads: LayoutVec2[][] = [];
	for (let index = 0; index + 1 < entry.points.length; index += 1) {
		quads.push([side(index, 1), side(index + 1, 1), side(index + 1, -1), side(index, -1)]);
	}
	return quads;
}

/** Do two Walls' compiled solids overlap by more than ε (touching is not overlap)? */
function solidsOverlap(first: WallClassEntry, second: WallClassEntry): boolean {
	const secondQuads = solidQuads(second);
	const secondBoxes = secondQuads.map((quad) => paddedBox(quad, 0));
	for (const quad of solidQuads(first)) {
		const box = paddedBox(quad, 0);
		for (let index = 0; index < secondQuads.length; index += 1) {
			const other = secondBoxes[index]!;
			if (
				box.minX >= other.maxX - LAYOUT_GEOMETRY_EPSILON ||
				other.minX >= box.maxX - LAYOUT_GEOMETRY_EPSILON ||
				box.minZ >= other.maxZ - LAYOUT_GEOMETRY_EPSILON ||
				other.minZ >= box.maxZ - LAYOUT_GEOMETRY_EPSILON
			) {
				continue;
			}
			if (convexOverlap(quad, secondQuads[index]!)) return true;
		}
	}
	return false;
}

/**
 * Separating axes: two convex polygons overlap by more than ε unless some edge
 * normal of either separates their projections, or overlaps them by at most ε.
 * A degenerate polygon overlaps nothing.
 */
function convexOverlap(first: readonly LayoutVec2[], second: readonly LayoutVec2[]): boolean {
	for (const polygon of [first, second]) {
		let edges = 0;
		for (let index = 0; index < polygon.length; index += 1) {
			const a = polygon[index]!;
			const b = polygon[(index + 1) % polygon.length]!;
			const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
			if (!(length > LAYOUT_GEOMETRY_EPSILON)) continue;
			edges += 1;
			const axis: LayoutVec2 = [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
			const [firstLow, firstHigh] = project(first, axis);
			const [secondLow, secondHigh] = project(second, axis);
			if (
				Math.min(firstHigh, secondHigh) - Math.max(firstLow, secondLow) <=
				LAYOUT_GEOMETRY_EPSILON
			) {
				return false;
			}
		}
		if (edges < 3) return false;
	}
	return true;
}

function project(polygon: readonly LayoutVec2[], axis: LayoutVec2): [number, number] {
	let low = Infinity;
	let high = -Infinity;
	for (const [x, z] of polygon) {
		const value = x * axis[0] + z * axis[1];
		if (value < low) low = value;
		if (value > high) high = value;
	}
	return [low, high];
}
