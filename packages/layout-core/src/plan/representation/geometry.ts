import { pointInPolygon } from '../../geometry/objects';
import type {
	CompiledLayoutGeometry,
	CompiledLayoutObject,
	CompiledOpening,
	CompiledPhysicalWall,
	CompiledRoom,
	LayoutBounds2,
} from '../../geometry/types';
import { floorDatumMap, subjectBaseReader } from '../../geometry/subject-base';
import { compiledWallTopPeak } from '../../wall/wall-top';
import { LAYOUT_SLICE_CONTACT_METERS } from '../../room/region-validation';
import type { LayoutVec2 } from '../../geometry/coordinates';
import { finiteVec2, isFiniteNumber } from './parameters';
import type {
	Candidate,
	PlanFragment,
	PlanSourceKind,
	PlanStream,
	PlanTiers,
	SourcePlan,
} from './types';
import { PLAN_SOURCE_KINDS } from './types';

function distanceToSegment(point: LayoutVec2, start: LayoutVec2, end: LayoutVec2): number {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const squared = dx * dx + dz * dz;
	if (squared === 0) return Math.hypot(point[0] - start[0], point[1] - start[1]);
	const raw = ((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / squared;
	const amount = Math.min(1, Math.max(0, raw));
	return Math.hypot(point[0] - (start[0] + dx * amount), point[1] - (start[1] + dz * amount));
}

/** Minimum plan distance from the target to a source's extent; `null` when it has none. */
export function planDistance(target: LayoutVec2, plan: SourcePlan): number | null {
	switch (plan.kind) {
		case 'span':
			return distanceToSegment(target, plan.start, plan.end);
		case 'polyline': {
			if (plan.polyline.length === 0) return null;
			if (plan.polyline.length === 1) {
				const only = plan.polyline[0]!;
				return Math.hypot(target[0] - only[0], target[1] - only[1]);
			}
			let best = Infinity;
			for (let index = 1; index < plan.polyline.length; index += 1) {
				best = Math.min(
					best,
					distanceToSegment(target, plan.polyline[index - 1]!, plan.polyline[index]!),
				);
			}
			return best;
		}
		case 'polygon': {
			if (plan.polygon.length === 0) return null;
			// Inside the footprint is zero distance: the target is inside this source's extent.
			if (pointInPolygon(target, plan.polygon)) return 0;
			let best = Infinity;
			for (let index = 0; index < plan.polygon.length; index += 1) {
				const start = plan.polygon[index]!;
				const end = plan.polygon[(index + 1) % plan.polygon.length]!;
				best = Math.min(best, distanceToSegment(target, start, end));
			}
			return best;
		}
	}
}

function planPoints(plan: SourcePlan): readonly LayoutVec2[] {
	switch (plan.kind) {
		case 'span':
			return [plan.start, plan.end];
		case 'polyline':
			return plan.polyline;
		case 'polygon':
			return plan.polygon;
	}
}

/**
 * Whether a source's plan extent can produce a fragment at all.
 *
 * A span always has two endpoints; a polyline needs two points to be a line; a
 * polygon needs three to enclose an area. The check is deliberately about the
 * *extent*, not about a rendered subdivision: a Wall whose compiled solids are
 * empty has nothing to place in a plan, and saying so is `no-meaningful-projection`
 * rather than emitting an empty stroke a consumer would have to defend against.
 */
export function hasPlanGeometry(plan: SourcePlan): boolean {
	switch (plan.kind) {
		case 'span':
			return finiteVec2(plan.start) && finiteVec2(plan.end);
		case 'polyline':
			return plan.polyline.length >= 2 && plan.polyline.every((point) => finiteVec2(point));
		case 'polygon':
			return plan.polygon.length >= 3 && plan.polygon.every((point) => finiteVec2(point));
	}
}

/** Running plan bound; the one place a fragment's points are folded into `bounds`. */
type BoundsAccumulator = {
	minX: number;
	minZ: number;
	maxX: number;
	maxZ: number;
	seen: boolean;
};

export function emptyBounds(): BoundsAccumulator {
	return { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity, seen: false };
}

export function accumulateBounds(state: BoundsAccumulator, plan: SourcePlan): void {
	for (const point of planPoints(plan)) {
		if (!isFiniteNumber(point[0]) || !isFiniteNumber(point[1])) continue;
		state.seen = true;
		state.minX = Math.min(state.minX, point[0]);
		state.minZ = Math.min(state.minZ, point[1]);
		state.maxX = Math.max(state.maxX, point[0]);
		state.maxZ = Math.max(state.maxZ, point[1]);
	}
}

export function finishedBounds(state: BoundsAccumulator): LayoutBounds2 | null {
	if (!state.seen) return null;
	return { min: [state.minX, state.minZ], max: [state.maxX, state.maxZ] };
}

/** Contact tolerance for a Level datum: a base resting exactly on it is on it. */
const TIER_EPSILON_METERS = 1e-6;

/**
 * Resolve the vertical tiers of a multi-Level Plan: the working datum, the Level
 * directly below it and the next Level's datum above it.
 *
 * A single-Level compile returns `null`, which is what keeps its evaluation byte-
 * identical: no candidate is reclassified by elevation. Floors at the working
 * datum are not neighbours (a split Level can compile several), and a document
 * whose only other Levels share the datum has no tiers either.
 */
export function planTiers(compiled: CompiledLayoutGeometry, datumMeters: number): PlanTiers | null {
	if (compiled.floors.length <= 1) return null;
	// The Floor table's datum is read through its one owner (the ML0 ratchet), then
	// sorted locally; no campaign may lift a compiled Floor by hand.
	const datumOf = floorDatumMap(compiled);
	const floors = compiled.floors
		.map((floor) => ({ floorId: floor.floorId, datum: datumOf.get(floor.floorId) }))
		.filter((floor): floor is { floorId: string; datum: number } => floor.datum !== undefined)
		.sort((left, right) => left.datum - right.datum || (left.floorId < right.floorId ? -1 : 1));
	let ceilingMeters: number | null = null;
	let atOrBelow: number | null = null;
	for (const floor of floors) {
		if (floor.datum <= datumMeters + TIER_EPSILON_METERS) {
			if (atOrBelow === null || floor.datum > atOrBelow) atOrBelow = floor.datum;
		} else if (ceilingMeters === null || floor.datum < ceilingMeters) {
			ceilingMeters = floor.datum;
		}
	}
	// §6.4: the window reaches the highest datum at or below the horizon, which is
	// this Level's own datum — the storey below is the trace, not Plan content.
	const depthBottomMeters = atOrBelow ?? datumMeters - 1.2;
	// The below Level is the one beneath the working tier's own floor. An off-datum
	// horizon (a raised working plane above a Level) still owns that Level's content,
	// so choosing by `datumMeters` would replay the working storey as its own ghost.
	let below: PlanTiers['below'] = null;
	if (atOrBelow !== null) {
		for (const floor of floors) {
			if (floor.datum < atOrBelow - TIER_EPSILON_METERS) {
				if (below === null || floor.datum > below.datumMeters) {
					below = { levelId: floor.floorId, datumMeters: floor.datum };
				}
			}
		}
	}
	// A document whose Levels all share the working datum has no tier above or
	// below it, so it keeps the single-Level evaluation.
	if (below === null && ceilingMeters === null) return null;
	return { datumMeters, below, ceilingMeters, depthBottomMeters };
}

export function boundsOf(fragments: readonly PlanFragment[]): LayoutBounds2 | null {
	const state = emptyBounds();
	for (const fragment of fragments) accumulateBounds(state, fragment.geometry);
	return finishedBounds(state);
}

/**
 * Stream placement of one source, from its vertical extent against the cut plane.
 *
 * - `cut`: the cut plane passes through the solid (`minY < cutElevation <= maxY`) —
 *  the wall/solid the section actually cuts.
 * - `projected`: the solid is shown by projection onto the Plan. Every `room-floor`
 *  is projected whatever its datum: a floor is the surface the Plan looks at, never
 *  overhead geometry hidden behind the cut plane. Remaining sources are projected
 *  when their whole extent sits at or above the cut (a lintel, a high object).
 * - `hidden`: the whole extent is below the cut plane and is drawn hidden.
 */
export function streamFor(
	candidate: Candidate,
	cutElevation: number,
): Exclude<PlanStream, 'symbol'> {
	if (candidate.sourceKind === 'room-floor') return 'projected';
	if (candidate.regionRole) {
		const { minY, maxY } = candidate.extent;
		const tolerance = LAYOUT_SLICE_CONTACT_METERS;
		if (minY > cutElevation + tolerance) return 'hidden';
		if (minY < cutElevation - tolerance && maxY > cutElevation + tolerance) return 'cut';
		return 'projected';
	}
	const extent = candidate.extent;
	if (extent.minY < cutElevation && cutElevation <= extent.maxY) return 'cut';
	return extent.minY >= cutElevation ? 'projected' : 'hidden';
}

/** A Wall's highest point above the datum frame: the peak of a profiled top, else `height`. */
export function wallPeakHeight(wall: Pick<CompiledPhysicalWall, 'height' | 'topProfile'>): number {
	return wall.topProfile ? compiledWallTopPeak(wall.topProfile, wall.height) : wall.height;
}

/**
 * One compiled Wall's candidates, in the order its placements are declared.
 *
 * Shared by the reference evaluator and the incremental retainer, so a Wall's
 * candidate set has exactly one definition. Compiled spans are ordered by distance
 * along the Wall, so a Wall's placements are deterministic without depending on the
 * order the compiler happened to emit them.
 *
 * `baseY` is **that Wall's** subject base (C1), never the document's working
 * datum. A compiled storage span is floor-local; feeding a raised Wall the active
 * datum would lift its placements by the wrong amount and mis-state where the cut
 * passes through it.
 */
export function wallCandidatesOf(wall: CompiledPhysicalWall, baseY: number): Candidate[] {
	if (wall.solidSpans.length === 0) {
		return [
			{
				sourceKind: 'wall',
				sourceId: wall.wallId,
				levelId: wall.floorId,
				extent: { minY: baseY, maxY: baseY + wallPeakHeight(wall) },
				plan: { kind: 'polyline', polyline: [] },
				subRef: null,
				symbolOnly: false,
			},
		];
	}
	const spans = [...wall.solidSpans].sort(
		(left, right) => left.startDistance - right.startDistance,
	);
	const candidates: Candidate[] = [];
	for (const span of spans) {
		candidates.push({
			sourceKind: 'wall',
			sourceId: wall.wallId,
			levelId: wall.floorId,
			extent: { minY: baseY + span.bottomY, maxY: baseY + span.topY },
			plan: { kind: 'span', start: span.start, end: span.end },
			subRef: { kind: 'interval', start: span.startDistance, end: span.endDistance },
			symbolOnly: false,
		});
	}
	return candidates;
}

/** One Opening's candidate. Its sill and height are floor-local to its host Wall's base. */
export function openingCandidate(
	opening: CompiledOpening,
	baseY: number,
	levelId?: string,
): Candidate {
	return {
		sourceKind: 'opening',
		sourceId: opening.openingId,
		...(levelId === undefined ? {} : { levelId }),
		extent: {
			minY: baseY + opening.sillHeight,
			maxY: baseY + opening.sillHeight + opening.height,
		},
		plan: { kind: 'polyline', polyline: opening.centerPolyline },
		subRef: { kind: 'interval', start: opening.offset, end: opening.offset + opening.width },
		// An Opening is a void with a plan symbol: it never becomes a cut stroke.
		symbolOnly: true,
	};
}

export function objectCandidate(object: CompiledLayoutObject, levelId?: string): Candidate {
	return {
		sourceKind: 'object',
		sourceId: object.objectId,
		...(levelId === undefined ? {} : { levelId }),
		extent: { minY: object.worldAabb.min[1], maxY: object.worldAabb.max[1] },
		plan: { kind: 'polygon', polygon: object.planFootprint },
		subRef: null,
		symbolOnly: false,
	};
}

export function roomFloorCandidatesOf(room: CompiledRoom): Candidate[] {
	return (room.floorRings ?? [room.floorPolygon]).map((polygon) => ({
		sourceKind: 'room-floor',
		sourceId: room.roomId,
		levelId: room.floorId,
		// A floor polygon is planar at the Room's compiled datum; it is never cut.
		extent: { minY: room.floorElevation, maxY: room.floorElevation },
		plan: { kind: 'polygon', polygon },
		subRef: null,
		symbolOnly: false,
	}));
}

export function wallCandidates(geometry: CompiledLayoutGeometry): Candidate[] {
	const walls: readonly CompiledPhysicalWall[] = [...geometry.walls].sort(
		compareSourceIds((wall) => wall.wallId),
	);
	const candidates: Candidate[] = [];
	// One indexed reader per Plan source set. The total policy for a compile that
	// does not carry the Wall's Floor is the same documented origin the Section
	// body uses, and it is named once in `subjectBaseReader`.
	const baseOf = subjectBaseReader(geometry);
	for (const wall of walls) {
		for (const candidate of wallCandidatesOf(wall, baseOf(wall))) candidates.push(candidate);
	}
	return candidates;
}

export function openingCandidates(geometry: CompiledLayoutGeometry): Candidate[] {
	const byId = new Map<string, CompiledOpening>();
	const levelByWallId = new Map<string, string>();
	for (const wall of geometry.walls) {
		levelByWallId.set(wall.wallId, wall.floorId);
		for (const opening of wall.openings) {
			if (!byId.has(opening.openingId)) byId.set(opening.openingId, opening);
		}
	}
	const baseOf = subjectBaseReader(geometry);
	const baseByWallId = new Map<string, number>();
	for (const wall of geometry.walls) baseByWallId.set(wall.wallId, baseOf(wall));
	// An Opening inherits its host Wall's base. A missing host is a malformed
	// record: the origin keeps it placeable, and it is the same documented
	// fallback every compiled-subject consumer shares.
	return [...byId.values()]
		.sort(compareSourceIds((opening) => opening.openingId))
		.map((opening) =>
			openingCandidate(
				opening,
				baseByWallId.get(opening.segmentId) ?? 0,
				levelByWallId.get(opening.segmentId),
			),
		);
}

export function objectCandidates(geometry: CompiledLayoutGeometry): Candidate[] {
	const objects: readonly CompiledLayoutObject[] = [...geometry.objects].sort(
		compareSourceIds((object) => object.objectId),
	);
	const levelByRoomId = new Map(geometry.rooms.map((room) => [room.roomId, room.floorId] as const));
	return objects.map((object) =>
		objectCandidate(
			object,
			object.roomId === undefined ? undefined : levelByRoomId.get(object.roomId),
		),
	);
}

export function roomFloorCandidates(geometry: CompiledLayoutGeometry): Candidate[] {
	const rooms: readonly CompiledRoom[] = [...geometry.rooms].sort(
		compareSourceIds((room) => room.roomId),
	);
	return rooms.flatMap(roomFloorCandidatesOf);
}

/** Ascending code-unit order on a source id — the only order a Plan may depend on. */
export function compareSourceIds<T>(id: (record: T) => string): (left: T, right: T) => number {
	return (left, right) => {
		const leftId = id(left);
		const rightId = id(right);
		return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
	};
}

/**
 * The declared source order, **derived** from `PLAN_SOURCE_KINDS` rather than restated.
 *
 * The fragment comparator, the membership order and the incremental retainer's assembly
 * order all have to agree about where a kind sits; deriving it here is what makes that
 * agreement structural instead of a convention three places must remember.
 */
const SOURCE_KIND_ORDER: Readonly<Record<PlanSourceKind, number>> = Object.fromEntries(
	PLAN_SOURCE_KINDS.map((kind, index) => [kind, index]),
) as Record<PlanSourceKind, number>;

export function compareFragments(left: PlanFragment, right: PlanFragment): number {
	const leftKind = SOURCE_KIND_ORDER[left.ref.sourceKind];
	const rightKind = SOURCE_KIND_ORDER[right.ref.sourceKind];
	if (leftKind !== rightKind) return leftKind - rightKind;
	if (left.ref.sourceId !== right.ref.sourceId)
		return left.ref.sourceId < right.ref.sourceId ? -1 : 1;
	const leftStart = left.ref.subRef?.kind === 'interval' ? left.ref.subRef.start : 0;
	const rightStart = right.ref.subRef?.kind === 'interval' ? right.ref.subRef.start : 0;
	if (leftStart !== rightStart) return leftStart - rightStart;
	const leftEnd = left.ref.subRef?.kind === 'interval' ? left.ref.subRef.end : 0;
	const rightEnd = right.ref.subRef?.kind === 'interval' ? right.ref.subRef.end : 0;
	return leftEnd - rightEnd;
}
