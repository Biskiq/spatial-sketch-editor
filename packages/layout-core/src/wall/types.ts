/**
 * `layout-wall-first-types.ts` — wall-first Layout schema types.
 *
 * These types are the wall-first `LayoutDocument` shape. They are consumed by
 * the wall-first Save and the precise semantic operations. These records are
 * the only authored Layout shape, and there is no compatibility path.
 *
 * Identity rules:
 * - Junction IDs are the only normal-authoring connectivity authority.
 * - Wall IDs are document-global and survive deformation; canonical Wall
 *  orientation (start → end) is stable and identity-bearing because opening
 *  offsets are measured from start.
 * - Opening IDs are document-global in the new schema.
 * - Room IDs remain product identities, never face-extractor IDs.
 * - IDs never derive from coordinates, traversal order, timestamps or random
 *  allocation (allocation happens in authoring operations, not
 *  in this codec).
 */
import type { LayoutVec2 } from '../geometry/coordinates';
import type { DraftPath } from '../geometry/path';
import type { Vec3 } from '../kernel/types';

/**
 * Document-level Layout object.
 *
 * Objects stay document-level: they are not owned by a Room or a Wall. Their
 * `levelId` names the Level they stand on, and `position` is floor-local to that
 * Level. `roomId` is an optional **reference** to a persistent Room, never an
 * ownership fact, and the wall-first reader resolves it against the current
 * Rooms (an unknown reference is `missing_reference`). `profile` is an authored
 * closed plan path used by the `profile` kind — the only remaining `DraftPath`
 * consumer.
 */
export type LayoutObject = {
	id: string;
	/** The Level this object is placed on. */
	levelId: string;
	kind: 'box' | 'plane' | 'cylinder' | 'sphere' | 'profile';
	/** X/Z and floor-local Y: `worldY = level.elevation + position[1]`. */
	position: Vec3;
	rotation: Vec3;
	dimensions: Vec3;
	profile?: DraftPath;
	roomId?: string;
};

/**
 * Explicit wall-first format discriminator value (current canonical format).
 *
 * Historical usage recheck: the active
 * legacy Layout JSON carries no `formatVersion` key (the legacy codec rejects
 * it as `unknown_key`), so a missing version can only mean the Room-owned
 * legacy shape. Archived Museum terminology called the immediately preceding
 * Layout model "v3"; the least surprising wall-first number was therefore `4`.
 * Any other explicit value is rejected as unrecognized — a real
 * decoder must exist before a number becomes loadable.
 *
 * Format `5` introduced the **final** Wall-defined vertical model:
 * `LayoutWall.height` is the only authored vertical Wall authority, the canonical Floor carries `id`/`name`/`elevation` only, and a
 * Room ceiling is derived from its boundary Wall heights. Heights have no
 * Floor-relative cap; the shared 1,000 m Layout geometry envelope is enforced by
 * the current reader and authoring planners.
 *
 * **Format `6` is format 5 without the authored
 * Wall `role`; format 7 adds the closed-Wall shape.** A Wall's role is derived from face membership instead
 * ({@link LayoutDerivedWallRole}): the compiler, the Room gates and the Card fact
 * all read the derived value, and nothing authors it. This settles the
 * "migrate existing `partition` Walls" question by removal — a Wall is bounding,
 * dividing or free-standing because of the topology it is part of, never because a
 * field says so.
 *
 * **`15` is the only recognized version.** Format 8 introduced open Spaces.
 * Format 9 kept their Wall, virtual-edge and overhead fields, removed Room
 * padding, and added independently authored Horizontal Regions and their names.
 * Format 10 adds the optional `round: { center, radius }` fact on Rooms and
 * replaces the legacy fixed-tolerance closed-circle check with centre-local
 * binary64 uncertainty-aware Round certification. Format 11 adds the required
 * Wall `top` profile: a Wall's top is `level`, `slope` or `gable`, and `height`
 * is the lowest point of that top. A level Wall compiles to the format-10 output
 * byte for byte. Format 12 widens an overhead Region's `form` from `flat` to
 * `shed` and `gable`; a flat Region keeps its format-11 faces, cache key and
 * mesh buffers byte for byte. Format 13 replaces the single `floor` with an
 * ordered `levels` table: every Level has a stable id, a name and a world
 * datum, Wall, Region and Object records name their Level, and an Object's
 * `position[1]` is floor-local to that Level (`worldY = level.elevation +
 * position[1]`). Rooms and Openings derive their Level from their Walls.
 * There is no reader for format 12.
 *
 * Format 14 adds authored `voids[]`: bounded architectural openings through
 * flat carrier Regions, with explicit `cuts`, a floor-local `span` and stable
 * contour edge ids. A document without voids is byte-identical to format 13
 * apart from the version and the empty `voids` array; there is no format-13
 * reader.
 * Format 15 adds the optional Wall `baseOffset`: floor-local metres above the
 * Wall's Level datum. Absent means zero, so a document without offsets keeps
 * the preceding format's bytes apart from the version and its compiler output
 * is byte-identical (G0). Only the current version admits the key; earlier
 * versions are refused whole as unsupported.
 *
 * Format 16 adds an optional Room `floorRegionId`: a floor-backed Space whose
 * outline follows one floor Region (SP3). A document without one is
 * byte-identical to format 15 apart from the version; there is no format-15
 * reader.
 * Other versions fail as `unsupported_format_version`.
 */
export const LAYOUT_WALL_FIRST_FORMAT_VERSION = 16 as const;

/**
 * One Level: a named horizontal datum in project-world metres.
 *
 * Levels are ordered by strictly increasing `elevation`; the Level owns no
 * vertical extent, exactly as the single Floor it replaces did not.
 */
export type LayoutLevel = {
	id: string;
	name: string;
	/** World metres of the Level's datum. */
	elevation: number;
};

/**
 * The approved closed-Wall representation is exactly 16 symmetric cubic
 * spans with 15 interior bend points. The counts are structural: the codec
 * refuses a closed Wall in any other shape rather than admitting a second,
 * unbounded closed representation that the product cannot construct.
 */
export const CLOSED_WALL_CIRCLE_SPAN_COUNT = 16 as const;
export const CLOSED_WALL_CIRCLE_KNOT_COUNT = CLOSED_WALL_CIRCLE_SPAN_COUNT - 1;

/** All explicit `formatVersion` values the decoder recognizes. */
export const KNOWN_LAYOUT_FORMAT_VERSIONS = [LAYOUT_WALL_FIRST_FORMAT_VERSION] as const;

export type LayoutFormatVersion = (typeof KNOWN_LAYOUT_FORMAT_VERSIONS)[number];

/**
 * Derived Wall role, owned by face membership and never persisted.
 *
 * - `bounding` — referenced by exactly one Room boundary;
 * - `dividing` — referenced by two or more Room boundaries (it separates them);
 * - `free-standing` — referenced by no Room boundary.
 *
 * Room boundaries are the reconciled candidate faces, so this is the same
 * membership face extraction produced; nothing reads an authored field.
 */
export type LayoutDerivedWallRole = 'bounding' | 'dividing' | 'free-standing';

/** First-class connectivity point. Junction ID equality *is* connectivity. */
export type LayoutJunction = {
	id: string;
	point: LayoutVec2;
};

/**
 * One persistent interior bend point of a curved Wall centerline.
 *
 * Bend points carry identity and their `point` is the authored, user-facing
 * value. They are owned by their Wall — they are never Junctions and never
 * participate in connectivity (Junction IDs remain the only topology truth).
 * Order is persisted and deterministic.
 */
export type LayoutWallCurveKnot = {
	id: string;
	point: LayoutVec2;
};

/**
 * Control pair for exactly ONE cubic span of a curved Wall centerline.
 * `handleOut` leaves the span's first point and `handleIn` arrives at its
 * second point, so one span evaluates to exactly one cubic.
 *
 * Spans are derived geometry with no identity of their own: they are owned
 * positionally by their chain and are never addressed by ID. They exist so a
 * split can be an exact cubical subdivision instead of a re-interpolation.
 */
export type LayoutWallCubicSpan = {
	handleOut: LayoutVec2;
	handleIn: LayoutVec2;
};

/**
 * Canonical Wall centerline. A Wall is either a straight line between
 * its endpoint Junctions (`kind: 'line'`) or an explicit cubic chain through
 * its endpoint Junctions and its ordered interior bend points.
 *
 * With `P = [startJunction,...knots, endJunction]`:
 *
 * ```text
 * spans.length === knots.length + 1
 * cubic i = (P[i], spans[i].handleOut, spans[i].handleIn, P[i + 1])
 * ```
 *
 * Rules:
 * - endpoint positions remain owned only by `startJunctionId` /
 *  `endJunctionId`; the chain stores no endpoint point, only per-span
 *  controls;
 * - `knots.length === 0` is legal and means one cubic between the two
 *  endpoint Junctions — it is not a flattened Wall;
 * - `spans.length === knots.length + 1` is a validated invariant, and every
 *  span is one cubic;
 * - bend points are never Junctions and never carry connectivity;
 * - spans carry no identity, no ordering field and no lookup by ID;
 * - the persisted controls are the only curve authority. Nothing re-derives
 *  them on the read path, so subdivision and translation are exact.
 */
export type LayoutWallCenterline =
	| { kind: 'line' }
	| {
			kind: 'cubic-chain';
			knots: LayoutWallCurveKnot[];
			spans: LayoutWallCubicSpan[];
	  };

/**
 * The authored top profile of one Wall, above its authored `height`.
 *
 * `height` is always the **lowest** point of the top, and `rise` is measured
 * upward from it, so every shape has exactly one encoding and every existing
 * reader of `wall.height` keeps reading the eave. The smallest end rise is
 * exactly `0`; a gable's apex rises above both ends by more than the Wall-height
 * epsilon. Rise is linear in canonical centerline **station** between
 * breakpoints, on straight and curved Walls alike, and a closed Wall is `level`
 * only.
 *
 * `apexOffset` is metres from the canonical Wall start, like an Opening offset,
 * so a resized Wall keeps its apex where the creator put it.
 */
/** One point of a compiled Wall top; `topY` is above the Floor datum. */
export type WallTopProfilePoint = { distance: number; topY: number };

/** A compiled Wall top profile, present only for a non-level top. */
export type WallTopProfile = WallTopProfilePoint[];

export type LayoutWallTop =
	| { kind: 'level' }
	| { kind: 'slope'; startRise: number; endRise: number }
	| {
			kind: 'gable';
			startRise: number;
			endRise: number;
			/** Metres above `height` at the apex. */
			apexRise: number;
			/** Metres from the canonical Wall start. */
			apexOffset: number;
	  };

/**
 * One physical Wall between two explicit Junctions. A Wall exists once even
 * when it bounds two Rooms; no Wall stores or infers Room ownership.
 *
 * `startJunctionId === endJunctionId` means one **closed** Wall. It is
 * still an ordinary Wall record: the single Junction is the canonical seam, and
 * the centerline must be the canonical 16-span `cubic-chain`. Closed Walls are
 * isolated; the topology gate refuses a second Wall at the seam and any
 * crossing or endpoint attachment.
 *
 * `height` is the **authoritative eave height** of this Wall, measured upward
 * from its Wall base (`level.elevation + wallBase(wall)`), with `top` adding
 * the rise above it:
 *
 * ```text
 * bottomY = level.elevation + wallBase(wall)
 * topY(s) = bottomY + wall.height + top.rise(s)
 * ```
 *
 * It is finite and strictly positive, per physical Wall, shared by both sides of
 * the Wall, and uses the shared 1,000 m Layout geometry envelope. It has no
 * Level-relative cap: a Wall may be shorter or taller than its neighbours, and a
 * Room's derived ceiling is the maximum of its boundary Wall heights. Wall
 * height is consumed by the canonical compiler, bounds, mesh inputs and Opening
 * fit — and is deliberately **not** part of Plan
 * face extraction, so a height change alone never alters Room topology.
 *
 * `centerline` is the authoritative curve state: `'line'` for straight
 * Walls, a `cubic-chain` of bend points and one control pair per cubic span for
 * curved ones. The field is required on every persisted Wall (fresh-authority
 * policy: no migration, no missing-field tolerance).
 *
 * There is no authored `role` (format 6): bounding/dividing/free-standing is
 * derived from Room boundary membership by
 * {@link deriveLayoutWallRole}.
 */
export type LayoutWall = {
	id: string;
	/**
	 * The Wall's one base reference: the Level its bottom sits on. A Junction's
	 * Level is derived from its incident Walls, and every incident Wall must
	 * share this value (`junction_spans_levels`).
	 */
	levelId: string;
	/**
	 * The Wall's base above its Level datum, floor-local metres (format 15).
	 * Absent means zero; read it through `wallBase`, never directly. A Junction
	 * requires every incident Wall to share this value (`junction_mixed_base`).
	 */
	baseOffset?: number;
	startJunctionId: string;
	endJunctionId: string;
	thickness: number;
	height: number;
	/**
	 * Required top profile above `height` (format 11). `height` is the lowest
	 * point of the top; `top` states the rise above it. A level Wall is the only
	 * shape a closed Wall admits.
	 */
	top: LayoutWallTop;
	centerline: LayoutWallCenterline;
	/**
	 * Optional authored Wall name. Absence is the only representation of
	 * "unnamed" (a present-but-blank name is `invalid_value`), duplicates are
	 * legal, and a name is never display identity: the reference is. Wall naming
	 * does not touch canonical IDs, connectivity or geometry.
	 */
	name?: string;
};

/** Directed Wall reference used by persistent Room boundaries. */
export type OrientedWallRef = {
	wallId: string;
	direction: 'forward' | 'reverse';
};

/**
 * Wall-hosted opening. `offset` is physical meters from the canonical Wall
 * start (H1 meter-offset semantics, never normalized coordinates).
 *
 * `connectsRoomIds` stays an optional explicit semantic inter-Room relation on
 * doors (legacy meaning preserved on read); the stricter new-schema
 * adjacency contract is `validateWallFirstPortalRelations`, not this type.
 */
export type LayoutWallOpening = {
	id: string;
	wallId: string;
	kind: 'door' | 'window';
	offset: number;
	width: number;
	height: number;
	sillHeight: number;
	profile: 'rectangular' | 'rounded' | 'pointed';
	connectsRoomIds?: [string, string];
	/**
	 * Optional authored Opening name, same policy as `LayoutWall.name`.
	 * The reference, not the name, is display identity, and a kind flip
	 * (door ↔ window) never changes either one.
	 */
	name?: string;
};

/**
 * Persistent semantic Room over a derived candidate face, or an open Space whose
 * composed outline is a Wall chain plus stated virtual edges. `boundary` holds
 * oriented Wall references (derived/reconciled by Room reconciliation — this
 * codec only validates the reference structure).
 *
 * An "open Space" is still one Room record: the product word is Space, the
 * collection and type keep the name Room, and `virtualEdges` is the only
 * derived reading that separates the two states.
 */
/**
 * Authored circular identity for a Round Room: project-world X/Z centre and
 * exact positive radius in metres. Omitted on ordinary Rooms and open Spaces.
 */
export type LayoutRoomRound = {
	center: LayoutVec2;
	radius: number;
};

export type LayoutWallFirstRoom = {
	id: string;
	name: string;
	/**
	 * Wall sides only, in cycle order. At least one, except on a floor-backed
	 * Space, where it is empty (I1′: Walls or a floor, never both).
	 */
	boundary: OrientedWallRef[];
	/**
	 * Stated straight segments that close the gaps between consecutive boundary
	 * Walls, in cycle order. Empty exactly when the Space is enclosed by its
	 * Walls. A virtual edge is a handle, not a subject: it has no id, no height,
	 * no thickness and no Opening, and it never takes part in noding or
	 * connectivity.
	 */
	virtualEdges: LayoutSpaceVirtualEdge[];
	/** Authored overhead intent. Geometry never changes it. */
	overhead: LayoutSpaceOverhead;
	/**
	 * Optional Round Room source fact. Presence states Round; omitted on
	 * ordinary Rooms and open Spaces. The first oriented start Junction of
	 * `boundary` anchors the canonical seam.
	 */
	round?: LayoutRoomRound;
	/**
	 * SP3 floor-backed Space: the floor Region whose footprint is this Space's
	 * outline. Outline only — material, support, finish and cover come from the
	 * surface stage. Present exactly when `boundary` and `virtualEdges` are empty,
	 * `round` is absent and `overhead` is `open-to-sky`.
	 */
	floorRegionId?: string;
};

/** A floor-backed Space (SP3): its outline follows one floor Region. */
export function isFloorBackedSpace(
	room: Pick<LayoutWallFirstRoom, 'floorRegionId'>,
): room is LayoutWallFirstRoom & { floorRegionId: string } {
	return room.floorRegionId !== undefined;
}

/**
 * One stated straight segment between two Junctions, in a Space's boundary
 * cycle. Endpoints are Junctions only: there are no coordinates and no ids, so
 * a moved Wall end and its open side cannot drift apart.
 */
export type LayoutSpaceVirtualEdge = {
	startJunctionId: string;
	endJunctionId: string;
};

/**
 * Authored overhead intent.
 *
 * `closed` is the lid a Room has always had. `open-to-sky` removes the
 * generated lid and nothing else: Wall heights, the derived ceiling elevation,
 * the floor and every Wall record are unchanged.
 */
export type LayoutSpaceOverhead = 'closed' | 'open-to-sky';

/**
 * The entity collections a reference can be allocated for. These are
 * the ledger keys, and they are the **only** families: a Junction is never
 * named, and Door/Window share the `openings` family because kind is mutable.
 */
export type LayoutIdentityFamily =
	| 'rooms'
	| 'junctions'
	| 'walls'
	| 'openings'
	| 'regions'
	| 'voids';

/** Ledger key order for allocation and for canonical serialization. */
export const LAYOUT_IDENTITY_FAMILIES = [
	'rooms',
	'junctions',
	'walls',
	'openings',
	'regions',
	'voids',
] as const satisfies readonly LayoutIdentityFamily[];

/**
 * One compact reference per entity, keyed by **canonical ID**.
 *
 * References are presentation identity only and live here rather than on the
 * entity records: a document-level ledger removes the spread-copy hazard
 * (`{...source, id}` would duplicate an entity-level reference), survives every
 * planner that copies a Wall or an Opening, and makes assignment a single
 * allocation site. Junctions stay unnamed and unreferenced by name.
 *
 * `cursor` is allocation bookkeeping, not authored content: it is persisted (so
 * Save/Load continues from it) but excluded from every authored-change
 * comparison. Assignments themselves **are** authored — Undo/Redo restore them
 * exactly, and a retired reference is never reassigned to another entity.
 */
export type LayoutIdentityLedger = {
	cursor: number;
	rooms: Record<string, string>;
	junctions: Record<string, string>;
	walls: Record<string, string>;
	openings: Record<string, string>;
	regions: Record<string, string>;
	voids: Record<string, string>;
};

/**
 * The Layout document's fields, whether stored or projected.
 *
 * `levels` replaces the single `floor` of format 12. Every Wall, Region and
 * Object names its Level; a Room's Level is derived from its boundary Walls and
 * an Opening's from its host Wall. `identity` is the reference ledger. It is
 * **optional on read**: every already-saved project and every already-published
 * release predates it, and the visitor path re-validates released documents
 * with the same codec, so absence must stay acceptable. The canonical writers
 * always emit it.
 */
export type LayoutDocumentFields = {
	units: 'meters';
	/**
	 * Canonical current format — narrowed to the constant's value, so no
	 * downstream consumer needs a `formatVersion` branch at all.
	 */
	formatVersion: typeof LAYOUT_WALL_FIRST_FORMAT_VERSION;
	/** At least one Level, strictly increasing by elevation. */
	levels: LayoutLevel[];
	/** Structure-owned; each Junction's Level is derived from its Walls. */
	junctions: LayoutJunction[];
	walls: LayoutWall[];
	/** A Room's Level is derived from its boundary Walls. */
	rooms: LayoutWallFirstRoom[];
	/** An Opening's Level is derived from its host Wall. */
	openings: LayoutWallOpening[];
	objects: LayoutObject[];
	regions: LayoutRegion[];
	/** Bounded architectural openings through flat carrier Regions (format 14). */
	voids: LayoutVoid[];
	identity?: LayoutIdentityLedger;
};

/**
 * Unbranded current-format document fields shared by codecs and planners.
 *
 * This alias is not evidence that a value is a **stored** document:
 * `LayoutLevelProjection` is structurally compatible with it. Identity functions
 * take the branded `LayoutDocument` below, so a projection is a type error (R1).
 */
export type LayoutDocumentWallFirst = LayoutDocumentFields;

/**
 * A stored Layout document: the shape identity promotion accepts. The brand is
 * `projectionOf?: never`, so `LayoutLevelProjection` cannot be passed as one.
 */
export type LayoutDocument = LayoutDocumentFields & { readonly projectionOf?: never };
export type LayoutLevelProjection = LayoutDocumentFields & { readonly projectionOf: string };

/** Independent slab geometry on the project X/Z plane. */
export type LayoutRegion = {
	id: string;
	/** The Level this Region belongs to. */
	levelId: string;
	role: 'floor' | 'overhead';
	footprint: { kind: 'polygon'; points: LayoutVec2[] };
	/** Level-relative top (floor role) or underside (overhead role), in metres. */
	elevation: number;
	thickness: number;
	form: LayoutRegionForm;
	intendedGaps: string[];
	name?: string;
};

/**
 * One Region's authored shape (since format 13).
 *
 * A form is a profile extruded across the footprint and clipped by it: no hips,
 * valleys, dormers or further joints. `azimuth` is a canonical plan angle in
 * `(-pi, pi]`; it points uphill for a shed and is perpendicular to the ridge for
 * a gable. `rise` is metres above `elevation`, the Region's eave. A gable's
 * `ridgeOffset` is metres from the footprint's projected mid-extent toward
 * `qMax`, and is strictly inside the half extent. Only an overhead Region may
 * carry a non-flat form.
 */
export type LayoutRegionForm =
	| { kind: 'flat' }
	| { kind: 'shed'; rise: number; azimuth: number }
	| { kind: 'gable'; rise: number; azimuth: number; ridgeOffset: number };

/**
 * The stable logical ids of one rectangular void's four contour edges, in
 * canonical ring order (`back`, `right`, `front`, `left`), matching
 * {@link SurfaceVoid.edgeIds}. `back` faces -local Z and `front` +local Z
 * before `rotation`; the ids rotate with the contour, so a chord never carries
 * identity and a moved or resized opening keeps the same reveal edges.
 */
export const LAYOUT_VOID_EDGE_IDS = ['back', 'right', 'front', 'left'] as const;

export type LayoutVoidEdgeId = (typeof LAYOUT_VOID_EDGE_IDS)[number];

/**
 * One rectangular void contour in its Level's plan frame.
 *
 * `center` is world X/Z, `width` runs along the contour's local X and `depth`
 * along its local Z, both strictly positive. `rotation` is canonical radians in
 * `(-pi, pi]`, turning the local frame about +Y exactly as the Room-unit
 * rotation turns architecture. A future contour form uses persistent segment
 * ids; a rectangle is the only form format 14 admits.
 */
export type LayoutVoidContour = {
	kind: 'rectangle';
	center: LayoutVec2;
	width: number;
	depth: number;
	rotation: number;
};

/**
 * One authored architectural opening (format 14).
 *
 * A void represents **genuinely absent material**: every flat carrier Region it
 * names loses that area through its full thickness, and generated Room floor and
 * lid membranes are cut where the void's span strictly contains their
 * elevation. `cuts` is explicit and may name Regions on any Level; a carrier
 * that is not named is never erased (a bridge, landing or balcony), while a
 * generated membrane has no authored independence and is cut spatially inside
 * `span`.
 *
 * `span` is floor-local to `levelId` (`bottom < top`); the world band is
 * `level.elevation + span`. Datum edits move the whole opening rigidly with its
 * Level. A rectangle's edge ids are `front`, `right`, `back`, `left` relative
 * to its rotation.
 */
export type LayoutVoid = {
	id: string;
	levelId: string;
	name?: string;
	contour: LayoutVoidContour;
	/** Region ids cut through their full thickness, on any Level. */
	cuts: string[];
	/** Floor-local vertical span of the absent material. */
	span: { bottom: number; top: number };
};
