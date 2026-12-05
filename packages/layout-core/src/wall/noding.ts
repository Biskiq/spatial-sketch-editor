/**
 * `layout-wall-noding.ts` — deterministic T/X noding planning.
 *
 * Noding is an explicit semantic mutation, not a compiler repair.
 * These planners build the **complete candidate document** from an immutable
 * baseline; the caller validates once and commits once. Nothing here mutates
 * its inputs.
 *
 * Identity rules:
 * - Wall `W(A → B)` split at distance `d` from canonical start `A`:
 *  `A → X` retains Wall ID `W`; `X → B` receives one new deterministic
 *  Wall ID. Canonical orientation is never reversed for convenience.
 * - Opening rebasing by physical meter offset:
 *  `o + width <= d` stays; `o >= d` moves with `offset' = o - d`;
 *  `o < d < o + width` rejects the whole operation; exact start/end splits
 *  are legal and deterministic.
 * - Every Room boundary referencing the split Wall is rewritten atomically:
 *  forward `[W] → [W, W2]`; reverse `[W] → [W2, W]`.
 * - Junction X is allocated/reused exactly once per split point.
 * - Split at an existing endpoint is a no-op (rejected by callers as
 *  meaningless), never a zero-length child.
 * - X crossings split both walls against one shared new Junction, processed
 *  in stable Wall-ID order.
 */
import { carryRegionWallIntents } from '../room/region';
import type {
	LayoutDocumentWallFirst,
	LayoutWall,
	LayoutWallOpening,
	LayoutWallFirstRoom,
	OrientedWallRef,
} from './types';
import type { LayoutVec2 } from '../geometry/coordinates';
import { splitWallSurfaceLineageAt, type LayoutSurfaceLineage } from '../plan/surface-reference';
import { coincidesAsJunction } from './junction-identity';
import { CURVE_ARC_LENGTH_TOLERANCE } from '../geometry/curve';
import { resolveWallCurveSplit } from './curve-algebra';
import { wallCubicChain } from './centerline';
import { sliceWallTop, WALL_TOP_SPLIT_DEGENERATE_CODE, wallTopIssues } from './wall-top';
import { findRoomCeilingChange, ROOM_CEILING_CHANGED_CODE } from './heights';

/** Exact straight-segment length between two points. */
function segmentSpanLength(start: LayoutVec2, end: LayoutVec2): number {
	return Math.hypot(end[0] - start[0], end[1] - start[1]);
}

/** Exact point at meter distance `d` along the straight span start→end. */
function pointAtSpanDistance(start: LayoutVec2, end: LayoutVec2, distance: number): LayoutVec2 {
	const length = segmentSpanLength(start, end);
	if (length === 0) return [start[0], start[1]];
	const t = distance / length;
	return [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t];
}

/** Rejection reason for a noding plan; machine-stable codes per H3 §12. */
export type NodingRejection = {
	code:
		| 'split_at_existing_endpoint'
		| 'split_distance_out_of_range'
		| 'split_through_opening_interior'
		| 'unknown_wall'
		| 'unknown_junction'
		/**
		 * A curved Wall whose canonical chain cannot be resolved for a
		 * split (unresolved endpoints, no effective length, or a crossing planner
		 * that would have to measure it in chords). A resolvable curved Wall splits
		 * normally and exactly.
		 */
		| 'curved_wall_unsupported'
		/** A closed Wall is one canonical loop and cannot be subdivided. */
		| 'closed_wall_isolated'
		| 'junction_point_mismatch'
		/** A fragment top would fall below the P2/P3 tolerances (§6.3). */
		| typeof WALL_TOP_SPLIT_DEGENERATE_CODE
		/** An explicit Split would move a bounded Room's derived ceiling. */
		| typeof ROOM_CEILING_CHANGED_CODE;
	message: string;
	/** Involved authored IDs where available. */
	wallId?: string;
	/** The Room whose ceiling the split would move. */
	roomId?: string;
};

export type NodingPlanSuccess = {
	kind: 'success';
	document: LayoutDocumentWallFirst;
	/** The junction at the split/crossing point (existing or newly planned). */
	junctionId: string;
	/** Wall fragments created by the plan (the new-ID fragments). */
	createdWallIds: string[];
	/** IDs of walls that were subdivided. */
	splitWallIds: string[];
	/** Stable authored-side transfer for every split fragment. */
	surfaceLineage: LayoutSurfaceLineage;
};

export type NodingPlan = NodingPlanSuccess | { kind: 'rejected'; rejection: NodingRejection };

/** Per-call split options. */
export type WallSplitOptions = {
	/** Reuse this Junction at the split point (the T-junction rule). */
	existingJunctionId?: string;
	/**
	 * Refuse with `room_ceiling_changed` when a bounded Room's derived ceiling
	 * would move. Explicit Split sets it; noding inside Wall drawing, Space
	 * claims and open-side slides may redefine the Room and does not.
	 */
	keepRoomCeilings?: boolean;
};

/** Deterministic allocator contract supplied by the caller. */
export type NodingIdAllocator = {
	/** Next collision-free deterministic ID for a new wall fragment. */
	nextWallId(baseDocument: LayoutDocumentWallFirst, seed: string): string;
	/** Next collision-free deterministic ID for a new junction. */
	nextJunctionId(baseDocument: LayoutDocumentWallFirst, seed: string): string;
};

/**
 * Split one wall `W(A → B)` at a new/existing junction placed at distance
 * `d` (meters from the wall's canonical start).
 *
 * `existingJunctionId` names an already-authored junction at the split point
 * (the T-junction rule: the incoming wall's endpoint junction is reused, no
 * new junction is allocated). When omitted, one is allocated deterministically.
 */
export function planWallSplit(
	document: LayoutDocumentWallFirst,
	wallId: string,
	splitDistance: number,
	allocator: NodingIdAllocator,
	options: WallSplitOptions = {},
): NodingPlan {
	return planWallSplitInternal(document, wallId, splitDistance, allocator, options, undefined);
}

function splitWallTops(wall: LayoutWall, resolvedDistance: number, wallLength: number) {
	const topA = sliceWallTop(wall, 0, resolvedDistance, wallLength);
	const topB = sliceWallTop(wall, resolvedDistance, wallLength, wallLength);
	// The slice already treats an apex within the station tolerance of the cut as
	// the cut. A fragment still below the P2/P3 tolerances (a cut just outside
	// that tolerance, or a piece of top whose whole rise is within the height
	// epsilon) refuses whole: snapping it in height could move the top by more
	// than the epsilon on an asymmetric gable.
	for (const [label, slice, length] of [
		['first', topA, resolvedDistance],
		['second', topB, wallLength - resolvedDistance],
	] as const) {
		const issue = wallTopIssues({ ...wall, height: slice.height, top: slice.top }, length)[0];
		if (issue) {
			return rejected({
				code: WALL_TOP_SPLIT_DEGENERATE_CODE,
				message: `Splitting Wall '${wall.id}' at ${resolvedDistance} m leaves a ${label} piece whose top is below the Wall-top tolerances (${issue.code}); cut at the apex or further from it`,
				wallId: wall.id,
			});
		}
	}
	return { topA, topB };
}

/**
 * Split with an exact junction coordinate (used by X crossings: the shared
 * junction must land on the validated crossing point, not a per-wall
 * projection). Both splits pass the same crossing point.
 */
function planWallSplitWithPoint(
	document: LayoutDocumentWallFirst,
	wallId: string,
	splitDistance: number,
	point: LayoutVec2,
	allocator: NodingIdAllocator,
	options: { existingJunctionId?: string },
): NodingPlan {
	return planWallSplitInternal(document, wallId, splitDistance, allocator, options, point);
}

function planWallSplitInternal(
	document: LayoutDocumentWallFirst,
	wallId: string,
	splitDistance: number,
	allocator: NodingIdAllocator,
	options: WallSplitOptions,
	overridePoint: LayoutVec2 | undefined,
): NodingPlan {
	const wall = document.walls.find((candidate) => candidate.id === wallId);
	if (!wall) {
		return rejected({ code: 'unknown_wall', message: `Unknown wall '${wallId}'`, wallId });
	}
	// Splitting a closed Wall would create two open fragments and destroy
	// the single canonical loop. This is a closed-Wall policy refusal, not a
	// distance error; the caller must detach/resize through the circle product
	// path instead.
	if (wall.startJunctionId === wall.endJunctionId) {
		return rejected({
			code: 'closed_wall_isolated',
			message: `Closed Wall '${wallId}' is isolated (closed_wall_isolated) and cannot be split`,
			wallId,
		});
	}
	const startJunction = document.junctions.find((junction) => junction.id === wall.startJunctionId);
	const endJunction = document.junctions.find((junction) => junction.id === wall.endJunctionId);
	if (!startJunction || !endJunction) {
		return rejected({
			code: 'unknown_junction',
			message: `Wall '${wallId}' references unknown junctions`,
			wallId,
		});
	}
	// One resolved split result decides the split point, the resolved
	// distance and both fragment chains. A straight Wall's chord IS its arc
	// length, so the straight path keeps its exact chord arithmetic; a curved
	// Wall resolves through the canonical chain and never measures a chord.
	let splitPoint: LayoutVec2;
	let resolvedDistance: number;
	let wallLength: number;
	let fragmentA: LayoutWall['centerline'];
	let fragmentB: LayoutWall['centerline'];
	if (wall.centerline.kind === 'line') {
		const length = segmentSpanLength(startJunction.point, endJunction.point);
		if (!(splitDistance > 0) || !(splitDistance < length)) {
			return rejected({
				code:
					splitDistance === 0 || splitDistance === length
						? 'split_at_existing_endpoint'
						: 'split_distance_out_of_range',
				message: `Split distance ${splitDistance} is outside the open interval (0, ${length}) for wall '${wallId}'`,
				wallId,
			});
		}
		wallLength = length;
		resolvedDistance = splitDistance;
		splitPoint =
			overridePoint ?? pointAtSpanDistance(startJunction.point, endJunction.point, splitDistance);
		fragmentA = { kind: 'line' };
		fragmentB = { kind: 'line' };
	} else {
		const resolution = resolveWallCurveSplit(
			{
				startPoint: startJunction.point,
				endPoint: endJunction.point,
				knots: wall.centerline.knots,
				spans: wall.centerline.spans,
			},
			splitDistance,
		);
		if (resolution.kind === 'rejected') {
			return rejected({
				code:
					resolution.code === 'split_at_endpoint'
						? 'split_at_existing_endpoint'
						: resolution.code === 'degenerate_chain'
							? 'curved_wall_unsupported'
							: 'split_distance_out_of_range',
				message: resolution.message,
				wallId,
			});
		}
		const { result } = resolution;
		wallLength = result.totalLength;
		resolvedDistance = result.distance;
		// A curved split stays on the canonical centerline.
		splitPoint = result.point;
		fragmentA = wallCubicChain(result.fragments.a.knots, result.fragments.a.spans);
		fragmentB = wallCubicChain(result.fragments.b.knots, result.fragments.b.spans);
	}
	const tops = splitWallTops(wall, resolvedDistance, wallLength);
	if ('rejection' in tops) return tops;
	const { topA, topB } = tops;

	// Refuse cuts through Openings using the resolved arc distance.
	const rebased = rebaseOpenings(document.openings, wallId, resolvedDistance, wallLength);
	if (typeof rebased === 'string') {
		return rejected({
			code: 'split_through_opening_interior',
			message: `Split of wall '${wallId}' at ${splitDistance} passes through opening interior: ${rebased}`,
			wallId,
		});
	}

	const junctionId =
		options.existingJunctionId ?? allocator.nextJunctionId(document, `${wallId}-split`);
	const newWallId = allocator.nextWallId(document, `${wallId}-b`);
	// An existing Junction keeps its canonical point. The first X-crossing split
	// may introduce the shared Junction at the resolved point.
	const existing = options.existingJunctionId
		? document.junctions.find((junction) => junction.id === junctionId)
		: undefined;
	if (existing && !coincidesAsJunction(existing.point, splitPoint)) {
		return rejected({
			code: 'junction_point_mismatch',
			message: `Junction '${junctionId}' exists at a different coordinate than the requested split point`,
			wallId,
		});
	}
	const junctions = existing
		? document.junctions
		: [...document.junctions, { id: junctionId, point: splitPoint }];
	const walls: LayoutWall[] = [];
	const openings: LayoutWallOpening[] = [];
	const retainedOpenings = rebased.retained;
	const movedOpenings = rebased.moved;
	for (const candidate of document.walls) {
		if (candidate.id !== wallId) {
			walls.push(candidate);
			continue;
		}
		walls.push({
			...candidate,
			endJunctionId: junctionId,
			height: topA.height,
			top: topA.top,
			centerline: fragmentA,
		});
		walls.push({
			id: newWallId,
			levelId: candidate.levelId,
			...(candidate.baseOffset !== undefined ? { baseOffset: candidate.baseOffset } : {}),
			startJunctionId: junctionId,
			endJunctionId: candidate.endJunctionId,
			thickness: candidate.thickness,
			height: topB.height,
			top: topB.top,
			centerline: fragmentB,
		});
	}
	for (const opening of document.openings) {
		if (opening.wallId !== wallId) {
			openings.push(opening);
			continue;
		}
		const retained = retainedOpenings.find((entry) => entry.id === opening.id);
		if (retained) {
			openings.push(opening);
			continue;
		}
		const moved = movedOpenings.find((entry) => entry.id === opening.id);
		if (moved) {
			openings.push({ ...opening, wallId: newWallId, offset: moved.offset });
		}
	}

	// Room boundary rewrites: forward [W] → [W, W2]; reverse [W] → [W2, W].
	const rooms = document.rooms.map((room) => ({
		...room,
		boundary: rewriteBoundaryForSplit(room.boundary, wallId, newWallId),
	}));
	if (options.keepRoomCeilings) {
		const change = findRoomCeilingChange(document, { walls, rooms });
		if (change) {
			return rejected({
				code: ROOM_CEILING_CHANGED_CODE,
				message: `Splitting Wall '${wallId}' would move the ceiling of Room '${change.roomId}' from ${change.before} m to ${change.after} m; a split keeps every Room's ceiling`,
				wallId,
				roomId: change.roomId,
			});
		}
	}

	return {
		kind: 'success',
		document: {
			...document,
			junctions,
			walls,
			rooms,
			regions: carryRegionWallIntents(document.regions, new Map([[wallId, [wallId, newWallId]]])),
			openings,
		},
		junctionId,
		createdWallIds: [newWallId],
		splitWallIds: [wallId],
		// The accepted cut distance (a promoted knot keeps its exact arc distance).
		surfaceLineage: splitWallSurfaceLineageAt(wallId, newWallId, resolvedDistance),
	};
}

/**
 * Split with an exact junction coordinate — the migration T-node path: the
 * stem's endpoint junction already exists at a known coordinate, and the
 * host split must land on that exact coordinate (a reconstructed
 * `pointAtSpanDistance` can drift in the last ulp and trip the
 * `junction_point_mismatch` guard).
 */
export function planWallSplitAtPoint(
	document: LayoutDocumentWallFirst,
	wallId: string,
	splitDistance: number,
	point: LayoutVec2,
	allocator: NodingIdAllocator,
	options: WallSplitOptions = {},
): NodingPlan {
	return planWallSplitInternal(document, wallId, splitDistance, allocator, options, point);
}

/**
 * Node a proper X crossing: one new shared junction, both walls split
 * against it, processed in stable wall-ID order.
 */
export function planWallCrossing(
	document: LayoutDocumentWallFirst,
	wallIds: [string, string],
	crossingPoint: LayoutVec2,
	allocator: NodingIdAllocator,
): NodingPlan {
	const [firstId, secondId] = wallIds;
	const first = document.walls.find((wall) => wall.id === firstId);
	const second = document.walls.find((wall) => wall.id === secondId);
	if (!first || !second) {
		return rejected({
			code: 'unknown_wall',
			message: `Unknown wall in crossing plan: ${!first ? firstId : secondId}`,
			wallId: !first ? firstId : secondId,
		});
	}
	// Crossing discovery still measures in chords, so curve
	// participation keeps rejecting rather than silently mis-placing a node.
	// (General automatic curve noding stays deferred; the deterministic
	// split-distance path above is the only curved split.)
	for (const wall of [first, second]) {
		if (wall.centerline.kind !== 'line') {
			return rejected({
				code: 'curved_wall_unsupported',
				message: `Wall '${wall.id}' is curved; crossing noding stays straight-only`,
				wallId: wall.id,
			});
		}
	}

	const orderedIds = [firstId, secondId].sort((a, b) => a.localeCompare(b)) as [string, string];
	// Deterministic seed from the stable Wall-ID order, not input order (H3
	// §9.2): identical crossings plan identical IDs regardless of call order.
	const junctionId = allocator.nextJunctionId(
		document,
		`${orderedIds[0]}-${orderedIds[1]}-crossing`,
	);

	// Split both walls against the same junction. The first split introduces
	// the junction; the second reuses it via existingJunctionId.
	const firstSplit = planWallSplitWithPoint(
		document,
		orderedIds[0]!,
		distanceTo(document, orderedIds[0]!, crossingPoint),
		crossingPoint,
		allocator,
		{ existingJunctionId: junctionId },
	);
	if (firstSplit.kind === 'rejected') return firstSplit;

	const secondSplit = planWallSplitWithPoint(
		firstSplit.document,
		orderedIds[1]!,
		distanceTo(firstSplit.document, orderedIds[1]!, crossingPoint),
		crossingPoint,
		allocator,
		{ existingJunctionId: junctionId },
	);
	if (secondSplit.kind === 'rejected') return secondSplit;

	return {
		kind: 'success',
		document: secondSplit.document,
		junctionId,
		createdWallIds: [...firstSplit.createdWallIds, ...secondSplit.createdWallIds],
		splitWallIds: [...firstSplit.splitWallIds, ...secondSplit.splitWallIds],
		surfaceLineage: [...firstSplit.surfaceLineage, ...secondSplit.surfaceLineage],
	};
}

function distanceTo(document: LayoutDocumentWallFirst, wallId: string, point: LayoutVec2): number {
	const wall = document.walls.find((candidate) => candidate.id === wallId)!;
	const start = document.junctions.find((junction) => junction.id === wall.startJunctionId)!;
	return Math.hypot(point[0] - start.point[0], point[1] - start.point[1]);
}

/**
 * Opening rebasing classification. Returns retained/moved opening
 * descriptors, or the offending opening ID when the split passes through an
 * interior.
 *
 * The classification is edge-tolerant. A curved Wall's split distance
 * is resolved through arc-length inversion, so the resolved distance can sit a
 * few ulps away from the distance the author placed on the Opening's edge; an
 * edge within {@link CURVE_ARC_LENGTH_TOLERANCE} therefore counts as that edge.
 * Without the slack, a split exactly on an Opening's end would be reported as
 * passing through its interior (and one exactly on its start would be reported
 * as a straddle) because of a 1e-12 inversion residual.
 */
function rebaseOpenings(
	openings: readonly LayoutWallOpening[],
	wallId: string,
	splitDistance: number,
	wallLength: number,
): { retained: Array<{ id: string }>; moved: Array<{ id: string; offset: number }> } | string {
	const retained: Array<{ id: string }> = [];
	const moved: Array<{ id: string; offset: number }> = [];
	for (const opening of openings) {
		if (opening.wallId !== wallId) continue;
		const start = opening.offset;
		const end = opening.offset + opening.width;
		if (end <= splitDistance + CURVE_ARC_LENGTH_TOLERANCE) {
			retained.push({ id: opening.id });
		} else if (start >= splitDistance - CURVE_ARC_LENGTH_TOLERANCE) {
			// Clamped: a start-edge split can resolve a hair above the Opening's
			// own offset, and an Opening offset is canonical non-negative data.
			moved.push({ id: opening.id, offset: Math.max(0, start - splitDistance) });
		} else {
			return opening.id;
		}
		// Exact end split: opening remains on the retained fragment — covered
		// by `end <= d` above. Exact start split: rebases to offset 0 —
		// covered by `start >= d` above.
	}
	void wallLength;
	return { retained, moved };
}

function rewriteBoundaryForSplit(
	boundary: readonly OrientedWallRef[],
	wallId: string,
	newWallId: string,
): OrientedWallRef[] {
	const rewritten: OrientedWallRef[] = [];
	for (const ref of boundary) {
		if (ref.wallId !== wallId) {
			rewritten.push(ref);
			continue;
		}
		if (ref.direction === 'forward') {
			rewritten.push({ wallId, direction: 'forward' });
			rewritten.push({ wallId: newWallId, direction: 'forward' });
		} else {
			rewritten.push({ wallId: newWallId, direction: 'reverse' });
			rewritten.push({ wallId, direction: 'reverse' });
		}
	}
	return rewritten;
}

function rejected(rejection: NodingRejection): Extract<NodingPlan, { kind: 'rejected' }> {
	return { kind: 'rejected', rejection };
}

/** Room type re-export for planner consumers (avoids widening imports). */
export type { LayoutWallFirstRoom as NodingRoom };
