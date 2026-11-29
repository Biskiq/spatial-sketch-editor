/**
 * `layout.section@1` — types.
 *
 * A Section is a flat, measured 2D reading of one drawn cut, in the Section
 * frame: `u` along the cut, `v` world Y above the level datum. Every fragment
 * names its canonical compiled source through the unchanged `PlanSourceRef`.
 *
 * Geometry is in **world metres on the cut plane**. There is no sheet, camera,
 * renderer or session type here: layout-core never imports the editor.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import type { CompiledLayoutGeometry } from '../../geometry/types';
import type { WorkObserver } from '../../kernel/work-observer';
import type { Vec3 } from '../../kernel/types';
import type {
	PlanIssue,
	PlanSourceKind,
	PlanSourceRef,
	PlanStream,
	PlanSubRef,
} from '../representation/types';

/** The one admitted Section representation tag. */
export const LAYOUT_SECTION_REPRESENTATION = 'layout.section@1';

/**
 * The membership vocabulary of layout.md, unchanged. `outside-crop` replaces
 * Plan's `outside-span`; `outside-span` is never emitted by Section.
 */
export const SECTION_MEMBERSHIP_REASONS = [
	'included',
	'filtered-type',
	'outside-depth',
	'outside-crop',
	'no-meaningful-projection',
] as const;

export type SectionMembershipReason = (typeof SECTION_MEMBERSHIP_REASONS)[number];

/** All in project-world metres, plan XZ; the section frame is right-handed (C.3). */
export type SectionParameters = {
	/** A plan point on the cut line. */
	readonly origin: LayoutVec2;
	/** Unit; `+u` (sectionParametersOf: screen-right when faced). */
	readonly along: LayoutVec2;
	/** Unit, perpendicular to `along`, toward the removed side (= hiddenNormal). */
	readonly normal: LayoutVec2;
	/** Finite > 0 — lateral crop `|u| <= halfLength`. */
	readonly halfLength: number;
	/** Finite > 0 — slab `0 <= w <= depthMeters`. */
	readonly depthMeters: number;
	/** `v = worldY - datumMeters`. */
	readonly datumMeters: number;
	readonly sourceKindFilter: readonly PlanSourceKind[] | null;
	readonly reveal: readonly string[];
};

/** What the host supplies beside the parameters: the compile generation. */
export type SectionSourceContext = { readonly generationId: string };

export type SectionVec2 = readonly [u: number, v: number];

export type SectionFragmentGeometry =
	| { readonly kind: 'span'; readonly start: SectionVec2; readonly end: SectionVec2 }
	| { readonly kind: 'polyline'; readonly polyline: readonly SectionVec2[] }
	| { readonly kind: 'polygon'; readonly polygon: readonly SectionVec2[] };

export type SectionFragmentRole =
	| 'body'
	| 'void'
	| 'jamb'
	| 'sill'
	| 'head'
	| 'floor'
	| 'lid'
	| 'space'
	| 'open-side';

/** Declaration order, used by the deterministic fragment comparator. */
export const SECTION_FRAGMENT_ROLES = [
	'body',
	'void',
	'jamb',
	'sill',
	'head',
	'floor',
	'lid',
	'space',
	'open-side',
] as const;

export type SectionFragment = {
	/** Unchanged Plan type; `stream` is one of `PLAN_STREAMS`. */
	readonly ref: PlanSourceRef;
	readonly geometry: SectionFragmentGeometry;
	readonly membership: SectionMembershipReason;
	/** Presentation and dimension rules; never identity. */
	readonly role: SectionFragmentRole;
	/**
	 * On an Opening's `void` symbol: the Wall whose body hosts the void. It is
	 * the host's Section source id, so a selected Wall measures its own Openings
	 * without re-deriving the host from plan proximity.
	 */
	readonly hostWallId?: string;
	/** `w` range; `< 0` only when revealed. */
	readonly depth: { readonly near: number; readonly far: number };
	/** B.10 x-ray; never occludes, never occluded. */
	readonly revealed: boolean;
};

export type SectionSourceMembership = {
	readonly sourceId: string;
	readonly sourceKind: PlanSourceKind;
	readonly reason: SectionMembershipReason;
	readonly eligible: boolean;
	readonly revealed: boolean;
	/** `w` range of the source's plan body inside the crop strip, or null when none is. */
	readonly depthRange: { readonly near: number; readonly far: number } | null;
	/** How far the source's plan body lies beyond `|u| = halfLength`, or null when it meets the strip. */
	readonly cropOverhangMeters: number | null;
};

export type SectionStreams = {
	readonly cut: readonly SectionFragment[];
	readonly projected: readonly SectionFragment[];
	readonly hidden: readonly SectionFragment[];
	readonly symbol: readonly SectionFragment[];
};

export type SectionEvaluation = {
	readonly representation: typeof LAYOUT_SECTION_REPRESENTATION;
	readonly generationId: string;
	/** Echoed. */
	readonly parameters: SectionParameters;
	readonly streams: SectionStreams;
	/** Deterministic order (C.8). */
	readonly fragments: readonly SectionFragment[];
	readonly membership: readonly SectionSourceMembership[];
	readonly unmatchedRevealIds: readonly string[];
	/** Of non-revealed fragments only, so a selection never changes framing or dimensions. */
	readonly bounds: { uMin: number; uMax: number; vMin: number; vMax: number } | null;
};

export type SectionEvaluationResult =
	| { readonly kind: 'evaluated'; readonly section: SectionEvaluation }
	| {
			readonly kind: 'refused';
			readonly code: 'invalid-parameters' | 'invalid-context';
			readonly issues: readonly PlanIssue[];
	  };

/**
 * One planar polygon of one source, before any Section clip.
 *
 * `vertices` are world metres, wound so their geometric normal is `normal`.
 * `convex` selects Sutherland–Hodgman (convex subjects only); a concave subject
 * takes the exact `form-partition.ts` path instead.
 */
export type SectionFace = {
	readonly sourceId: string;
	readonly sourceKind: PlanSourceKind;
	readonly role: SectionFragmentRole;
	readonly subRef: PlanSubRef | null;
	readonly vertices: readonly Vec3[];
	readonly normal: Vec3;
	/** Faces that may be smoothed together at a shared edge (one Wall's front side). */
	readonly seam: string;
	readonly convex: boolean;
	/** Set on an Opening's reveal faces: the Wall whose body hosts the void. */
	readonly hostWallId?: string;
};

/** One planar polygon after the four-field slab clip. */
export type ClippedSectionFace = {
	readonly face: SectionFace;
	readonly vertices: readonly Vec3[];
	/** `clipEdges[i]` describes the edge `vertices[i] -> vertices[i + 1]`. */
	readonly clipEdges: readonly boolean[];
};

/** A face boundary edge after the face-level suppression rules. */
export type SectionEdge = {
	readonly sourceId: string;
	readonly sourceKind: PlanSourceKind;
	readonly role: SectionFragmentRole;
	readonly subRef: PlanSubRef | null;
	readonly seam: string;
	readonly hostWallId?: string;
	readonly a: Vec3;
	readonly b: Vec3;
};

/**
 * An occluder projected onto the Section plane: a simple polygon, the signed
 * ray–plane depth of its own verified face, and the boundary stretches that are
 * interior to the same source's coplanar face union.
 */
export type SectionOccluder = {
	readonly sourceId: string;
	readonly polygon: readonly SectionVec2[];
	/** `w(u, v) = du * u + dv * v + c`, from `m · (P − P₀) = 0` with `m · N` signed. */
	readonly depth: { readonly du: number; readonly dv: number; readonly c: number };
	/** `w` at the polygon's vertex centroid; diagnostic only. */
	readonly meanDepth: number;
	/** Smallest affine depth over the occluder's box; the screening order. */
	readonly wMin: number;
	/**
	 * Bits 1/2/4/8 are set when the minU/maxU/minV/maxV side carries no interior
	 * seam, so a segment strictly outside that side cannot be covered at all.
	 */
	readonly openSides: number;
	/**
	 * Whether the polygon is convex. When it is, {@link planes} carries its
	 * inward half-planes so an edge/occluder containment interval is one
	 * allocation-free pass instead of a boundary walk plus midpoint tests.
	 */
	readonly convex: boolean;
	/**
	 * The inward edges as five numbers each: `[ex, ez, ax, az, length]`, with the
	 * interior on the left of `(ex, ez)`. Empty when the polygon is not convex.
	 */
	readonly planes: readonly number[];
	readonly box: {
		readonly minU: number;
		readonly maxU: number;
		readonly minV: number;
		readonly maxV: number;
	};
	/**
	 * Boundary edges shared with another coplanar face of the same source and
	 * side. Material is continuous across them, so a stroke on one is covered.
	 */
	readonly interior: readonly (readonly [SectionVec2, SectionVec2])[];
};

/** One compiled source of an admitted kind, before its membership is decided. */
export type SectionSource = {
	readonly sourceId: string;
	readonly sourceKind: PlanSourceKind;
	/** Plan polygons of the source's body, in project-world XZ. */
	readonly body: readonly (readonly LayoutVec2[])[];
};

export type SectionInput = {
	readonly compiled: CompiledLayoutGeometry;
	readonly parameters: SectionParameters;
	readonly context: SectionSourceContext;
	readonly observer?: WorkObserver;
};

/** One source's generated Section geometry, before eligibility is applied. */
export type SectionSourceGeometry = {
	readonly sourceId: string;
	readonly sourceKind: PlanSourceKind;
	readonly cut: readonly SectionFragment[];
	readonly symbol: readonly SectionFragment[];
	readonly faces: readonly SectionFace[];
};

/** The streams a fragment may carry, derived from the one Plan stream order. */
export type SectionStream = PlanStream;
