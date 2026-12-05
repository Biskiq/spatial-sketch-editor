import type { RegionSlabPartition } from './region-section';
import type { CompiledRegion, LayoutBounds2 } from '../../geometry/types';
import type { LayoutVec2 } from '../../geometry/coordinates';

/** The four plan streams. Every emitted fragment belongs to exactly one. */
export const PLAN_STREAMS = ['cut', 'projected', 'hidden', 'symbol'] as const;

/**
 * Height of the Level-below trace's cut plane above that Level's datum.
 *
 * The trace is a ghost Plan of the storey beneath the working one, cut at the
 * same kind of height a normal Plan uses, and never pickable.
 */
export const PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS = 1.2;

export type PlanStream = (typeof PLAN_STREAMS)[number];

/** The source kinds this representation can place in a stream. */
export const PLAN_SOURCE_KINDS = [
	'wall',
	'opening',
	'object',
	'room-floor',
	'region',
	'void',
] as const;

export type PlanSourceKind = (typeof PLAN_SOURCE_KINDS)[number];

/**
 * Membership reasons. `included` means the source passed every stage; each other
 * value names the one stage that excluded it.
 */
export const PLAN_MEMBERSHIP_REASONS = [
	'included',
	'filtered-type',
	'outside-depth',
	'outside-span',
	'no-meaningful-projection',
] as const;

export type PlanMembershipReason = (typeof PLAN_MEMBERSHIP_REASONS)[number];

/** The landed sub-reference kinds, mirrored field for field. */
export const PLAN_SUB_REF_KINDS = ['component', 'interval'] as const;

export type PlanSubRef =
	| { readonly kind: 'component'; readonly componentId: string }
	/** A distance range in meters along the owning source's canonical sampled arc. */
	| { readonly kind: 'interval'; readonly start: number; readonly end: number };

/**
 * Layout-native correspondence for one plan fragment. Qualified into the landed
 * `DerivedSourceRef` above this package; never persisted.
 */
export type PlanSourceRef = {
	readonly sourceId: string;
	readonly sourceKind: PlanSourceKind;
	readonly generationId: string;
	readonly stream: PlanStream;
	readonly subRef: PlanSubRef | null;
};

/** Parameters of one Plan evaluation (the landed `layout.plan@1` family values). */
export type PlanParameters = {
	/** Cut height in meters, **relative to the level datum**. */
	readonly cutHeightMeters: number;
	/** Required finite depth in meters, strictly greater than zero, measured downward. */
	readonly depthMeters: number;
	/**
	 * Optional lateral half-width in meters around `context.target`, strictly
	 * greater than zero; `null` is explicit unbounded lateral coverage.
	 */
	readonly lateralSpanHalfWidthMeters: number | null;
	/** Admitted source kinds; `null` admits all of them. */
	readonly sourceKindFilter: readonly PlanSourceKind[] | null;
	/** Declared source ids whose display/hit eligibility is temporarily widened. */
	readonly reveal: readonly string[];
};

/** What the host supplies beside the parameters: identity, target and level datum. */
export type PlanSourceContext = {
	/** Opaque compile/representation generation the fragments belong to. */
	readonly generationId: string;
	/**
	 * Project-world XZ the lateral span is measured around (the inspection target).
	 *
	 * **Only `lateralSpanHalfWidthMeters !== null` reads it** (see
	 * `planDependsOnTarget`). With the shipped default of explicit unbounded
	 * lateral coverage it is validated and echoed, and it changes no fragment, no
	 * membership reason, no stream and no bound. A host may therefore retain one
	 * evaluation while an inspection target moves — a pan — without re-evaluating.
	 */
	readonly target: LayoutVec2;
	/** The evaluated level's datum in project-world meters. */
	readonly datumMeters: number;
	/**
	 * The vertical reading. `storey` (the default) is the §6.4 Plan of the Level at
	 * `datumMeters`: on a multi-Level compile its tiers exclude what lies wholly
	 * beyond the next datum or at or beneath this one. `whole` evaluates every
	 * Level as a single-Level compile is evaluated — no tiers, no Level-below trace —
	 * which is the 3D reading's candidate set, where every visible subject on every
	 * Level is pickable (§6.6, §6.12).
	 */
	readonly vertical?: 'storey' | 'whole';
};

export type PlanFragmentGeometry =
	| { readonly kind: 'span'; readonly start: LayoutVec2; readonly end: LayoutVec2 }
	| { readonly kind: 'polyline'; readonly polyline: readonly LayoutVec2[] }
	| { readonly kind: 'polygon'; readonly polygon: readonly LayoutVec2[] };

/** One placeable plan fragment. It always carries its source's declared membership. */
export type PlanFragment = {
	readonly ref: PlanSourceRef;
	/** Project-world meters the fragment is drawn from. */
	readonly elevationMeters: number;
	readonly geometry: PlanFragmentGeometry;
	/**
	 * The owning source's declared membership reason. Carried on the fragment so no
	 * consumer can hold a primitive whose membership has been lost in a merge.
	 */
	readonly membership: PlanMembershipReason;
	/**
	 * Whether this placement is a hit target. It is per fragment, because one source
	 * can place both eligible ink (a cut or a part beneath it) and overhead ink that
	 * is drawn but never picked.
	 */
	readonly eligible: boolean;
};

/** One compiled source's membership in this evaluation. */
export type PlanSourceMembership = {
	readonly sourceId: string;
	readonly sourceKind: PlanSourceKind;
	/** The declared reason. `reveal` never rewrites it. */
	readonly reason: PlanMembershipReason;
	/** Whether a placement exists: the source contributes drawn ink. */
	readonly drawn: boolean;
	/** Hit eligibility: at least one fragment is pickable; overhead-only ink is not. */
	readonly eligible: boolean;
	readonly revealed: boolean;
	/** How far the source's highest point sits below the cut plane, or `null` when it reaches it. */
	readonly depthBelowCutMeters: number | null;
	/** Plan distance from the inspection target, or `null` when lateral coverage is unbounded. */
	readonly lateralDistanceMeters: number | null;
};

export type PlanStreams = {
	readonly cut: readonly PlanFragment[];
	readonly projected: readonly PlanFragment[];
	readonly hidden: readonly PlanFragment[];
	readonly symbol: readonly PlanFragment[];
};

/**
 * The storey beneath the Plan's working Level, or `null` when there is none.
 *
 * `fragments` are a ghost trace: the below Level's own Plan at its datum + 1.2
 * (clamped below the working datum), reduced to `hidden` primitives. They are **not** part of `PlanEvaluation.fragments`,
 * its membership rows or its bounds. No pick provider can reach them; Paper draws
 * them with the hidden treatment.
 */
export type PlanLevelBelow = {
	readonly levelId: string;
	readonly datumMeters: number;
	readonly cutElevationMeters: number;
	readonly fragments: readonly PlanFragment[];
};

/**
 * Vertical tiers of a multi-Level Plan, or `null` for a single-Level compile.
 *
 * A candidate based at or above `ceilingMeters` (the next Level's datum) belongs
 * to a Level above and is not part of this evaluation. The depth window bottoms at
 * `depthBottomMeters`, the highest Level datum at or below the horizon, so the
 * storey beneath is represented by `levelBelow` rather than pickable Plan content.
 * A tall Wall that spans the working datum still stays a pickable cut, and a flat
 * carrier or lid above that cut is drawn as an overhead outline but never picked.
 * Single-Level Plans have no tiers, so their evaluation is unchanged.
 */
export type PlanTiers = {
	readonly datumMeters: number;
	readonly below: { readonly levelId: string; readonly datumMeters: number } | null;
	readonly ceilingMeters: number | null;
	/**
	 * The bottom of the working Plan's depth window: the working Level's own datum
	 * (the highest Level datum at or below the horizon), or `datumMeters - 1.2` when
	 * the horizon sits below every Level. It keeps a multi-Level Plan from reading
	 * every storey below it; that storey is the `levelBelow` trace, not Plan content.
	 * A flat floor carrier whose top is this datum is the working surface and stays.
	 */
	readonly depthBottomMeters: number;
};

export type PlanEvaluation = {
	readonly generationId: string;
	readonly datumMeters: number;
	readonly cutHeightMeters: number;
	readonly cutElevationMeters: number;
	readonly depthMeters: number;
	readonly lateralSpanHalfWidthMeters: number | null;
	/**
	 * The inspection target this evaluation was asked for. It is a **record**, not
	 * an input to the result unless `lateralSpanHalfWidthMeters` is non-null; see
	 * `planDependsOnTarget` and `planTargetsLiveView`.
	 */
	readonly target: LayoutVec2;
	readonly sourceKindFilter: readonly PlanSourceKind[] | null;
	readonly reveal: readonly string[];
	readonly streams: PlanStreams;
	/** Every fragment in the streams' deterministic order. */
	readonly fragments: readonly PlanFragment[];
	readonly membership: readonly PlanSourceMembership[];
	/** Reveal ids that name no compiled source. Union semantics ignore them; they are reported. */
	readonly unmatchedRevealIds: readonly string[];
	readonly bounds: LayoutBounds2 | null;
	/** The Level-below ghost trace; `null` on a single-Level Plan or the lowest Level. */
	readonly levelBelow: PlanLevelBelow | null;
};

export type PlanIssue = { path: string; code: string; message: string };

export type PlanEvaluationResult =
	| { readonly kind: 'evaluated'; readonly plan: PlanEvaluation }
	| {
			readonly kind: 'refused';
			readonly code: 'invalid-parameters' | 'invalid-context';
			readonly issues: readonly PlanIssue[];
	  };

export type SourceExtent = {
	readonly minY: number;
	readonly maxY: number;
};

export type SourcePlan =
	| { readonly kind: 'span'; readonly start: LayoutVec2; readonly end: LayoutVec2 }
	| { readonly kind: 'polyline'; readonly polyline: readonly LayoutVec2[] }
	| { readonly kind: 'polygon'; readonly polygon: readonly LayoutVec2[] };

export type Candidate = {
	readonly sourceKind: PlanSourceKind;
	readonly sourceId: string;
	/** The compiled Floor/Level the source belongs to; absent for a roomless object. */
	readonly levelId?: string;
	readonly extent: SourceExtent;
	readonly plan: SourcePlan;
	readonly subRef: PlanSubRef | null;
	/** A symbol-only source (an Opening) never contributes a cut/projected/hidden stroke. */
	readonly symbolOnly: boolean;
	readonly regionRole?: CompiledRegion['role'];
	readonly regionKey?: string;
	/** A sloped Region before a cut: expanded into its below/band/above parts at measure time. */
	readonly regionSlab?: RegionSlabPartition;
};

/** One candidate after the membership stages: measurement plus the placement it earned. */
export type Evaluated = {
	readonly candidate: Candidate;
	readonly reason: PlanMembershipReason;
	readonly depthBelowCut: number | null;
	readonly lateralDistance: number | null;
	readonly eligible: boolean;
	readonly revealed: boolean;
	/** The stream and elevation this candidate places, or `null` when it places nothing. */
	readonly placement: { readonly stream: PlanStream; readonly elevationMeters: number } | null;
};
