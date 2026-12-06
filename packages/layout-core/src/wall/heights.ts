/**
 * `layout-wall-heights.ts` — canonical per-Wall height semantics.
 *
 * `LayoutWall.height` is the **authoritative physical height** of that Wall,
 * measured upward from its base, the Level datum plus the optional floor-local
 * `baseOffset` (absent means 0):
 *
 * ```text
 * bottomY = level.elevation + (wall.baseOffset ?? 0)
 * topY = bottomY + wall.height
 * ```
 *
 * Finiteness and positivity are consumed by every wall-first surface — the
 * codec's current-format branch, every authoring planner's final gate (through
 * `validateWallFirstLayoutDocument`), the Opening-fit validator and the compiler:
 *
 * ```text
 * Number.isFinite(wall.height) && wall.height > 0
 * ```
 *
 * The separate `layout-geometry-limits` contract applies a 1,000 m global
 * authored-dimension maximum at the canonical reader and precision planners.
 * There is no Level-relative or storey cap: the enclosure is defined by its Walls,
 * a Wall may be shorter or taller than its neighbours, adjacent Rooms may derive
 * different ceilings, and a Room's ceiling is the maximum of its boundary Wall
 * heights. `floor.height` no longer exists in the current schema, so there is
 * nothing to clamp against.
 *
 * Wall height is **not** topology: face extraction reads Junction connectivity +
 * Wall X/Z geometry + `role` only, so a height change never creates, retires,
 * splits or merges Rooms.
 */
import type { LayoutDocumentWallFirst, LayoutWall } from './types';
import { wallBase } from './base';

/**
 * Shared tolerance for Wall-height comparisons. One epsilon so the codec, the
 * Opening-set validator and the Height planner can never disagree about the
 * boundary case `opening top === wall top`.
 */
export const WALL_HEIGHT_EPSILON = 1e-9;

/**
 * The one Wall-creation default.
 *
 * It is a **creation default only** — not an architectural envelope, not a
 * validation cap, not a Room height, not a Floor height. It is the initial value of
 * a newly authored Wall when neither an explicit height nor a deterministic
 * topology-derived birth height applies, and it is the only Wall-birth `3` literal
 * allowed anywhere in the codebase.
 */
export const WALL_AUTHORING_DEFAULT_HEIGHT = 3;

/** Stable machine code for a Wall-height range violation. */
export type WallHeightIssueCode = 'wall_height_invalid';

export type WallHeightIssue = {
	wallId: string;
	/** Document path of the offending field. */
	path: string;
	code: WallHeightIssueCode;
	message: string;
};

/**
 * Validate one Wall's authoritative height for finiteness and positivity. The
 * canonical geometry-envelope check applies the separate 1,000 m maximum.
 *
 * `path` is the caller's document path (the codec passes `$.walls[i].height`, the
 * document-level helper below derives it from document order).
 */
export function validateWallHeight(
	wall: Pick<LayoutWall, 'id' | 'height'>,
	path: string,
): WallHeightIssue | undefined {
	if (!Number.isFinite(wall.height) || wall.height <= 0) {
		return {
			wallId: wall.id,
			path,
			code: 'wall_height_invalid',
			message: `Wall '${wall.id}' height must be finite and greater than zero`,
		};
	}
	return undefined;
}

/**
 * Validate every Wall in document order. Deterministic: issues follow
 * `document.walls` order, one issue per Wall.
 */
export function validateWallFirstWallHeights(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
): WallHeightIssue[] {
	const issues: WallHeightIssue[] = [];
	document.walls.forEach((wall, index) => {
		const issue = validateWallHeight(wall, `$.walls[${index}].height`);
		if (issue) issues.push(issue);
	});
	return issues;
}

/**
 * The unique height among a Junction's incident Walls, or `undefined` when the
 * Junction has no incident Wall or its incident Walls disagree.
 *
 * Deterministic by construction: because it returns a value only when the incident
 * height *set* has exactly one member, document/Wall iteration order cannot change
 * the answer.
 */
export function uniqueIncidentWallHeight(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	junctionId: string,
): number | undefined {
	const heights = new Set<number>();
	for (const wall of document.walls) {
		if (wall.startJunctionId !== junctionId && wall.endJunctionId !== junctionId) continue;
		heights.add(wall.height);
		if (heights.size > 1) return undefined;
	}
	return heights.size === 1 ? [...heights][0] : undefined;
}

/**
 * The unique height among a Junction's incident Walls **on one base**, or
 * `undefined` when none or their heights disagree. A Junction never mixes bases
 * once admitted, so this differs from {@link uniqueIncidentWallHeight} only for a
 * below-codec candidate or a chain about to be refused.
 */
export function uniqueIncidentWallHeightAtBase(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	junctionId: string,
	baseOffset: number,
): number | undefined {
	const heights = new Set<number>();
	for (const wall of document.walls) {
		if (wall.startJunctionId !== junctionId && wall.endJunctionId !== junctionId) continue;
		if (wallBase(wall) !== baseOffset) continue;
		heights.add(wall.height);
		if (heights.size > 1) return undefined;
	}
	return heights.size === 1 ? [...heights][0] : undefined;
}

/**
 * Canonical Wall-birth height for the **first segment** of an authoring gesture.
 *
 * This is the base-0 shorthand retained for pre-ML11b callers and tests. The
 * production chain and segment paths use `resolveWallBirthHeightAtHorizon`, which
 * adds the class base and headroom. The document-only semantics here are:
 *
 * ```text
 * explicitHeight → explicitHeight
 * no start Junction (isolated / new start) → WALL_AUTHORING_DEFAULT_HEIGHT
 * exactly one unique incident Wall height → that height
 * several distinct incident Wall heights → WALL_AUTHORING_DEFAULT_HEIGHT
 * zero incident Walls → WALL_AUTHORING_DEFAULT_HEIGHT
 * ```
 *
 * A Junction can legitimately carry several incident Walls with different heights;
 * the mixed case deliberately falls back to the named default rather than choosing
 * an arbitrary "incident Wall" (which would make creation depend on topology order
 * or on which Wall happened to be authored first).
 *
 * Continuation *inside one active draw run* is **not** this rule — the editor
 * carries that explicitly as run state and passes it as `explicitHeight`.
 */
export function resolveWallBirthHeight(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	startJunctionId: string | null,
	explicitHeight?: number,
): number {
	if (explicitHeight !== undefined) return explicitHeight;
	if (startJunctionId === null) return WALL_AUTHORING_DEFAULT_HEIGHT;
	return uniqueIncidentWallHeight(document, startJunctionId) ?? WALL_AUTHORING_DEFAULT_HEIGHT;
}

/**
 * Wall-birth height at a horizon (ML11b):
 *
 * ```text
 * explicit height        the creator's value, uncapped
 * unique incident height at the same base   inherit it
 * otherwise              min(WALL_AUTHORING_DEFAULT_HEIGHT, maxHeight)
 * ```
 *
 * `maxHeight` is the headroom to the next Level datum above the working Level,
 * expressed floor-local above this Wall's base (the editor's height sheet owns
 * that subtraction). Omitting it keeps the pre-ML11b default. A result of zero
 * or less means there is no headroom and the caller refuses the chain.
 */
export function resolveWallBirthHeightAtHorizon(
	document: Pick<LayoutDocumentWallFirst, 'walls'>,
	startJunctionId: string | null,
	baseOffset: number,
	explicitHeight?: number,
	maxHeight?: number,
): number {
	if (explicitHeight !== undefined) return explicitHeight;
	const inherited =
		startJunctionId === null
			? undefined
			: uniqueIncidentWallHeightAtBase(document, startJunctionId, baseOffset);
	// An explicit height wins, and a height inherited from the Junction is a
	// deliberate continuation of that Wall rather than a default: neither is
	// capped. Only the otherwise-default height takes the headroom below the
	// next Level.
	const preferred = inherited ?? WALL_AUTHORING_DEFAULT_HEIGHT;
	if (inherited !== undefined || maxHeight === undefined) return preferred;
	if (!Number.isFinite(maxHeight)) return preferred;
	return Math.min(preferred, Math.max(0, maxHeight));
}

/**
 * A Room's derived ceiling height above the Floor datum: the highest `height`
 * (eave, the lowest top) among its boundary Walls. `undefined` when the boundary
 * is empty or names a Wall that is missing or has a non-finite height. The
 * compiler and the topology ceiling guard read this one rule.
 */
export function roomCeilingHeight(
	boundary: readonly { wallId: string }[],
	wallById: ReadonlyMap<string, Pick<LayoutWall, 'height'>>,
): number | undefined {
	if (boundary.length === 0) return undefined;
	let ceiling = -Infinity;
	for (const ref of boundary) {
		const wall = wallById.get(ref.wallId);
		if (!wall || !Number.isFinite(wall.height)) return undefined;
		if (wall.height > ceiling) ceiling = wall.height;
	}
	return ceiling;
}

/** A geometry-preserving topology edit would move a Room's derived ceiling. */
export const ROOM_CEILING_CHANGED_CODE = 'room_ceiling_changed';

/** One Room whose derived ceiling height differs between two documents. */
export type RoomCeilingChange = {
	roomId: string;
	before: number;
	after: number;
};

/**
 * The first Room (baseline order) present in both documents whose derived
 * ceiling height moved by more than {@link WALL_HEIGHT_EPSILON}, or `null`.
 *
 * Split and Join call this on their own candidate: neither moves geometry, so
 * every surviving Room is otherwise unchanged, and a profiled fragment's
 * re-normalised `height` must not raise or lower its generated lid. Source-only:
 * no compile, one pass over the boundary refs.
 */
export function findRoomCeilingChange(
	baseline: Pick<LayoutDocumentWallFirst, 'walls' | 'rooms'>,
	candidate: Pick<LayoutDocumentWallFirst, 'walls' | 'rooms'>,
): RoomCeilingChange | null {
	const baselineWalls = new Map(baseline.walls.map((wall) => [wall.id, wall]));
	const candidateWalls = new Map(candidate.walls.map((wall) => [wall.id, wall]));
	const candidateRooms = new Map(candidate.rooms.map((room) => [room.id, room]));
	for (const room of baseline.rooms) {
		const next = candidateRooms.get(room.id);
		if (!next) continue;
		const before = roomCeilingHeight(room.boundary, baselineWalls);
		const after = roomCeilingHeight(next.boundary, candidateWalls);
		if (before === undefined || after === undefined) continue;
		if (Math.abs(after - before) > WALL_HEIGHT_EPSILON) {
			return { roomId: room.id, before, after };
		}
	}
	return null;
}
