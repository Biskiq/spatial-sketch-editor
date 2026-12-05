import type { CompiledLayoutGeometry } from '../../geometry/types';
import { LAYOUT_SLICE_CONTACT_METERS } from '../../room/region-validation';
import type { LayoutVec2 } from '../../geometry/coordinates';
import {
	boundsOf,
	compareFragments,
	compareSourceIds,
	hasPlanGeometry,
	objectCandidates,
	openingCandidates,
	planDistance,
	planTiers,
	roomFloorCandidates,
	streamFor,
	wallCandidates,
} from './geometry';
import { regionCandidatesAt, regionCandidatesOf } from './region-section';
import type {
	Candidate,
	Evaluated,
	PlanEvaluation,
	PlanEvaluationResult,
	PlanFragment,
	PlanMembershipReason,
	PlanParameters,
	PlanSourceContext,
	PlanSourceKind,
	PlanSourceMembership,
	PlanStream,
	PlanStreams,
	PlanSubRef,
	PlanTiers,
	SourcePlan,
} from './types';
import {
	levelBelowMeasurement,
	levelBelowTrace,
	overheadCarrier,
	TIER_EPSILON_METERS,
	tierExcludes,
} from './level-below';
import { isFiniteNumber, parameterIssues } from './parameters';

/**
 * Source-indexed access to one evaluation, for the evaluator that produced it.
 *
 * A retainer keeps each source's derivation, so "where is source X" and "what is X's
 * membership" do not require the complete `fragments` or `membership` arrays to exist.
 * This is what lets an interactive host ask the two questions it actually asks — the
 * selected subject's fragment, the selected subject's row — without materializing the
 * whole output on every accepted edit. The arrays still exist for any consumer that
 * asks for them; they are built on first read and then cached.
 */
type PlanView = {
	readonly fragmentOf: (sourceId: string) => PlanFragment | undefined;
	readonly membershipOf: (sourceId: string) => PlanSourceMembership | null;
};

export const PLAN_VIEWS = new WeakMap<PlanEvaluation, PlanView>();

/**
 * Does this evaluation read `context.target` for anything but its own echo?
 *
 * The evaluator measures `planDistance(target, candidate.plan)` in exactly one
 * place: the `lateral-span` membership stage. With explicit unbounded lateral
 * coverage (`lateralSpanHalfWidthMeters === null`, the provider default) the only
 * target-dependent field of the result is `PlanEvaluation.target` itself.
 *
 * This is the predicate a host caches on, not an optimisation knob: a caller that
 * retains one evaluation while the inspection target moves is exact **iff** this
 * returns `false`. It says nothing about a non-finite target, which the parameter
 * boundary refuses before any candidate is measured; a host that may see one must
 * not serve it from a retained evaluation.
 */
export function planDependsOnTarget(parameters: PlanParameters): boolean {
	return parameters.lateralSpanHalfWidthMeters !== null;
}

/**
 * The same Plan evaluation with a live inspection target.
 *
 * The fragments, membership, streams, bounds and every measurement are the ones
 * already computed — this adds no geometry and re-derives nothing — so it is only
 * exact for an evaluation whose `planDependsOnTarget` is `false`. It exists so a
 * host can keep one evaluation object's **identity** stable across a pan (nothing
 * downstream re-derives) while `plan.target` still reports where the inspection
 * actually is, rather than the target it was first evaluated at.
 *
 * `readTarget` is consulted on every property read and must return the live
 * project-world XZ. A non-finite reading falls back to the evaluated target: the
 * parameter boundary refuses a non-finite target, so an evaluated plan can never
 * honestly report one.
 */
export function planTargetsLiveView(
	plan: PlanEvaluation,
	readTarget: () => LayoutVec2,
): PlanEvaluation {
	const evaluatedTarget = plan.target;
	// The descriptors are copied, **not** the values: a spread would force every lazy
	// field of the evaluation it wraps, which is exactly the work a pan must not cause.
	const live = Object.create(
		Object.getPrototypeOf(plan) as object,
		Object.getOwnPropertyDescriptors(plan),
	) as PlanEvaluation;
	Object.defineProperty(live, 'target', {
		configurable: true,
		enumerable: true,
		get(): LayoutVec2 {
			const current = readTarget();
			return isFiniteNumber(current[0]) && isFiniteNumber(current[1]) ? current : evaluatedTarget;
		},
	});
	// The live view answers the same source questions as the evaluation it wraps.
	const view = PLAN_VIEWS.get(plan);
	if (view !== undefined) PLAN_VIEWS.set(live, view);
	return live;
}

/**
 * Everything one candidate's membership measurement reads, resolved once per
 * evaluation. Shared by the reference evaluator and the incremental retainer so
 * the stages a candidate passes through have exactly one definition.
 */
export type MeasurementContext = {
	readonly datumMeters: number;
	readonly cutHeightMeters: number;
	readonly cutElevation: number;
	readonly depthMeters: number;
	readonly lateralSpanHalfWidthMeters: number | null;
	readonly filter: ReadonlySet<PlanSourceKind> | null;
	readonly reveal: ReadonlySet<string>;
	readonly target: LayoutVec2;
	/** Multi-Level tiers; `null` keeps the single-Level reading unchanged. */
	readonly tiers: PlanTiers | null;
	/**
	 * The whole-building reading: every Level, with no depth window below the
	 * cut. The horizon's Slice depth is a storey-Plan calibration, and applying
	 * it here would make a subject on another storey unpickable in 3D (§6.6).
	 */
	readonly whole: boolean;
};

export function measurementContext(
	parameters: PlanParameters,
	context: PlanSourceContext,
	tiers: PlanTiers | null = null,
): MeasurementContext {
	// §6.4's world cut and depth bound: clamp below the next Level, then reach no
	// deeper than the highest datum at or below this one. Single-Level Plans have
	// no tiers and keep the landed parameter values exactly. The whole-building
	// reading keeps its cut (membership still needs one) but no depth window:
	// every Level is in the candidate set whatever the horizon's Slice depth.
	const ceiling = tiers?.ceilingMeters;
	const cutHeightMeters =
		ceiling !== null && ceiling !== undefined
			? Math.max(0, Math.min(parameters.cutHeightMeters, ceiling - context.datumMeters - 0.05))
			: parameters.cutHeightMeters;
	const cutElevation = context.datumMeters + cutHeightMeters;
	const depthMeters =
		tiers === null
			? parameters.depthMeters
			: Math.max(0, Math.min(parameters.depthMeters, cutElevation - tiers.depthBottomMeters));
	return {
		datumMeters: context.datumMeters,
		cutHeightMeters,
		cutElevation,
		depthMeters,
		lateralSpanHalfWidthMeters: parameters.lateralSpanHalfWidthMeters,
		filter: parameters.sourceKindFilter === null ? null : new Set(parameters.sourceKindFilter),
		reveal: new Set(parameters.reveal),
		target: context.target,
		tiers,
		whole: context.vertical === 'whole',
	};
}

/** Measure every candidate at the cut, a sloped Region as its parts there (cold and retained). */
export function measureCandidates(candidates: readonly Candidate[], context: MeasurementContext) {
	const cut = context.cutElevation;
	return candidates
		.flatMap((c) => regionCandidatesAt(c, cut))
		.map((c) => measureCandidate(c, context));
}

/** Measure one candidate: the declared reason it earned, and the placement it places. */
export function measureCandidate(candidate: Candidate, context: MeasurementContext): Evaluated {
	const verticalExtent = candidate.extent.maxY - candidate.extent.minY;
	const depthBelowCut =
		candidate.extent.maxY >= context.cutElevation
			? null
			: context.cutElevation - candidate.extent.maxY;
	const lateralDistance =
		context.lateralSpanHalfWidthMeters === null
			? null
			: planDistance(context.target, candidate.plan);
	const hasGeometry = hasPlanGeometry(candidate.plan);

	// One declared reason per candidate, in a fixed precedence order, so a consumer never
	// has to guess which of two true exclusions was reported. The measured values are
	// reported beside the reason either way.
	// Physical absence is not a visibility reason: a source beyond the next datum, or
	// at/beneath this Level's datum, is not part of this Plan even when revealed.
	// Depth, span and type exclusions remain revealable, as on a single-Level Plan.
	// A flat floor carrier whose top is the datum is the working surface, not the storey
	// beneath it: a slab, like a Room floor, stays present when its top is the boundary.
	const tiers = context.tiers;
	const datumFloorCarrier =
		tiers !== null &&
		(candidate.sourceKind === 'room-floor' ||
			(candidate.sourceKind === 'region' && candidate.regionRole === 'floor')) &&
		Math.abs(candidate.extent.maxY - tiers.depthBottomMeters) <= TIER_EPSILON_METERS;
	const outsideTier = tiers !== null && tierExcludes(candidate, tiers);
	const belowTierBottom =
		tiers !== null &&
		candidate.extent.maxY <= tiers.depthBottomMeters + TIER_EPSILON_METERS &&
		!datumFloorCarrier;
	const physicallyAbsent = outsideTier || belowTierBottom;
	let reason: PlanMembershipReason = 'included';
	if (context.filter !== null && !context.filter.has(candidate.sourceKind)) {
		reason = 'filtered-type';
	} else if (physicallyAbsent) {
		// The candidate is wholly above the next datum or below this Level's datum: it is
		// outside this Plan's physical tier, so it is neither placed nor pickable here. A
		// tall Wall that spans the working datum has presence and stays a `cut`.
		reason = 'outside-depth';
	} else if (
		!context.whole &&
		depthBelowCut !== null &&
		depthBelowCut > context.depthMeters + (candidate.regionRole ? LAYOUT_SLICE_CONTACT_METERS : 0)
	) {
		// A storey Plan's depth window stops below the cut. The whole-building
		// reading has no such window: it must place every Level for 3D picking.
		reason = 'outside-depth';
	} else if (
		context.lateralSpanHalfWidthMeters !== null &&
		lateralDistance !== null &&
		lateralDistance > context.lateralSpanHalfWidthMeters
	) {
		reason = 'outside-span';
	} else if (!hasGeometry || !Number.isFinite(verticalExtent) || verticalExtent < 0) {
		reason = 'no-meaningful-projection';
	}

	const revealed = context.reveal.has(candidate.sourceId);
	// Drawing and picking differ at the overhead tier: a carrier or lid above the cut
	// is inked, but never picked. Physical absence stays absent even when revealed.
	const drawn = !physicallyAbsent && (reason === 'included' || revealed);
	// A Room floor above the cut is never picked, on any Level count (SP3 SC4): a
	// floor-backed mezzanine or a raised Room must not steal the floor beneath it.
	const overhead =
		(context.tiers !== null || candidate.sourceKind === 'room-floor') &&
		overheadCarrier(candidate, context.cutElevation);
	const eligible = drawn && !overhead;
	// No geometry means no stream: a revealed source with nothing to project stays a
	// membership row and never becomes an empty primitive a consumer must defend against.
	const stream: PlanStream | null = hasGeometry
		? candidate.symbolOnly
			? 'symbol'
			: overhead
				? 'hidden'
				: streamFor(candidate, context.cutElevation)
		: null;
	const placement =
		!drawn || stream === null
			? null
			: {
					stream,
					elevationMeters:
						stream === 'cut'
							? context.cutElevation
							: candidate.regionRole
								? stream === 'hidden'
									? candidate.extent.minY
									: candidate.extent.maxY
								: stream === 'projected'
									? candidate.extent.minY
									: candidate.extent.maxY,
				};
	if (candidate.regionRole && stream !== null) {
		const face =
			stream === 'cut'
				? 'edge'
				: candidate.regionRole === 'overhead' &&
						(stream === 'hidden' ||
							context.cutElevation <= candidate.extent.minY + LAYOUT_SLICE_CONTACT_METERS)
					? 'underside'
					: 'top';
		const plan = candidate.plan;
		const outlined =
			stream === 'hidden' || (stream === 'projected' && candidate.regionRole === 'overhead');
		candidate = {
			...candidate,
			subRef: { kind: 'component', componentId: face },
			plan:
				outlined && plan.kind === 'polygon'
					? { kind: 'polyline', polyline: [...plan.polygon, plan.polygon[0]!] }
					: plan,
		};
		if (placement && face === 'underside') placement.elevationMeters = candidate.extent.minY;
	}
	return { candidate, reason, depthBelowCut, lateralDistance, eligible, revealed, placement };
}

/**
 * One membership row for a source, from its measured candidates in declared order.
 *
 * Membership is a **per-source** fact while a compiled source can have several
 * placements — a Wall has one row for all of its solid spans — so the row aggregates
 * them: included when any placement is, the declared reason of the first included one
 * (else the first), the deepest extent that fell out of the depth window, and the
 * nearest witness to the inspection target.
 */
export function sourceMembership(
	sourceId: string,
	entries: readonly Evaluated[],
): PlanSourceMembership {
	const first = entries[0]!;
	const included = entries.find((entry) => entry.reason === 'included');
	const reason = included?.reason ?? first.reason;
	const revealed = entries.some((entry) => entry.revealed);
	const depths = entries
		.map((entry) => entry.depthBelowCut)
		.filter((value): value is number => value !== null);
	const laterals = entries
		.map((entry) => entry.lateralDistance)
		.filter((value): value is number => value !== null);
	return {
		sourceId,
		sourceKind: first.candidate.sourceKind,
		reason,
		// Drawn means a placement exists; eligible is the narrower pick predicate, so
		// an overhead carrier is inked without ever becoming a pick target.
		drawn: entries.some((entry) => entry.placement !== null),
		eligible: entries.some((entry) => entry.eligible),
		revealed,
		// The source-level measurements are the ones a consumer needs to act on: the
		// deepest extent that fell out of the window, and the nearest witness to the target.
		depthBelowCutMeters: depths.length > 0 ? Math.max(...depths) : null,
		lateralDistanceMeters: laterals.length > 0 ? Math.min(...laterals) : null,
	};
}

/**
 * Evaluate the ordinary horizontal Plan for one compiled Layout.
 *
 * Pure and deterministic: the same compiled geometry, parameters and context give
 * byte-identical output, the compiled input is never written, and ordering depends
 * only on stable source identity, never on array order or a display label.
 *
 * This is the **normative** definition of the family: it measures every candidate, sorts
 * the sources and the fragments, and materializes everything. `createPlanRetainer`
 * computes the same output incrementally; this function is its oracle, and the one a
 * caller that has a single evaluation to make should use.
 */
export function evaluateLayoutPlan(
	compiled: CompiledLayoutGeometry,
	parameters: PlanParameters,
	context: PlanSourceContext,
): PlanEvaluationResult {
	const issues = parameterIssues(parameters, context);
	if (issues.length > 0) {
		const invalidContext = issues.every((issue) => issue.path.startsWith('$.context'));
		return {
			kind: 'refused',
			code: invalidContext ? 'invalid-context' : 'invalid-parameters',
			issues,
		};
	}

	const tiers = context.vertical === 'whole' ? null : planTiers(compiled, context.datumMeters);
	const measurement = measurementContext(parameters, context, tiers);
	const candidates: readonly Candidate[] = [
		...wallCandidates(compiled),
		...openingCandidates(compiled),
		...objectCandidates(compiled),
		...roomFloorCandidates(compiled),
		...compiled.regions
			.flatMap(regionCandidatesOf)
			.sort(compareSourceIds((candidate) => candidate.sourceId)),
	];

	const fragments: PlanFragment[] = [];
	const membership: PlanSourceMembership[] = [];

	// Stage one: measure each candidate independently and record the placement it earned.
	// Nothing is emitted yet, because membership is a **per-source** fact while a compiled
	// source can have several placements — a Wall has one row for all of its solid spans.
	const evaluated = measureCandidates(candidates, measurement);

	// Stage two: one membership row per source, and a fragment only where that source's
	// eligible placement exists. A source is included when **any** of its placements is: the
	// depth window excludes the parts of a Wall that fall outside it, not the whole Wall.
	const sourceOrder: string[] = [];
	const bySource = new Map<string, Evaluated[]>();
	for (const entry of evaluated) {
		const list = bySource.get(entry.candidate.sourceId);
		if (list === undefined) {
			bySource.set(entry.candidate.sourceId, [entry]);
			sourceOrder.push(entry.candidate.sourceId);
		} else {
			list.push(entry);
		}
	}

	for (const sourceId of sourceOrder) {
		const entries = bySource.get(sourceId) ?? [];
		if (entries.length === 0) continue;
		const row = sourceMembership(sourceId, entries);
		membership.push(row);
		for (const entry of entries) {
			if (!entry.placement) continue;
			fragments.push(
				fragmentFor(
					context.generationId,
					entry.candidate.sourceId,
					entry.candidate.sourceKind,
					entry.candidate.subRef,
					entry.candidate.plan,
					entry.placement.stream,
					row.reason,
					entry.placement.elevationMeters,
					entry.eligible,
				),
			);
		}
	}

	fragments.sort(compareFragments);
	const streams: PlanStreams = {
		cut: fragments.filter((fragment) => fragment.ref.stream === 'cut'),
		projected: fragments.filter((fragment) => fragment.ref.stream === 'projected'),
		hidden: fragments.filter((fragment) => fragment.ref.stream === 'hidden'),
		symbol: fragments.filter((fragment) => fragment.ref.stream === 'symbol'),
	};
	const below = tiers?.below ?? null;

	return {
		kind: 'evaluated',
		plan: {
			generationId: context.generationId,
			datumMeters: context.datumMeters,
			cutHeightMeters: measurement.cutHeightMeters,
			cutElevationMeters: measurement.cutElevation,
			depthMeters: measurement.depthMeters,
			lateralSpanHalfWidthMeters: parameters.lateralSpanHalfWidthMeters,
			target: context.target,
			sourceKindFilter:
				parameters.sourceKindFilter === null ? null : [...parameters.sourceKindFilter],
			reveal: [...parameters.reveal],
			streams,
			fragments,
			membership,
			// A reveal id matches when it names a compiled source. Every compiled source
			// produces at least one candidate, so the candidate grouping is the same set.
			unmatchedRevealIds: [...measurement.reveal].filter((id) => !bySource.has(id)).sort(),
			bounds: boundsOf(fragments),
			// The trace is the below Level's own Plan at its cut, never the working
			// evaluation relabelled: its Regions partition where that cut crosses them.
			levelBelow:
				below === null || tiers === null
					? null
					: levelBelowTrace(
							measureCandidates(
								candidates.filter(
									(candidate) =>
										candidate.levelId === undefined || candidate.levelId === below.levelId,
								),
								levelBelowMeasurement(
									below,
									tiers.depthBottomMeters,
									context.target,
									measurement.filter,
								),
							),
							below,
							tiers.depthBottomMeters,
							context.generationId,
						),
		},
	};
}

/** One fragment, from the fields both evaluators already hold. */
export function fragmentFor(
	generationId: string,
	sourceId: string,
	sourceKind: PlanSourceKind,
	subRef: PlanSubRef | null,
	plan: SourcePlan,
	stream: PlanStream,
	membership: PlanMembershipReason,
	elevationMeters: number,
	eligible: boolean,
): PlanFragment {
	return {
		ref: { sourceId, sourceKind, generationId, stream, subRef },
		elevationMeters,
		geometry: plan,
		membership,
		eligible,
	};
}

/**
 * Every fragment that is a hit target.
 *
 * The host must hit-test through this projection rather than the raw streams: a
 * hidden or excluded target that reachable input could select is the defect this
 * one derivation prevents. Eligibility is per fragment, not per source: one sloped
 * Region can place a pickable cut and an unpickable overhead outline at once.
 */
export function eligiblePlanFragments(plan: PlanEvaluation): readonly PlanFragment[] {
	return plan.fragments.filter((fragment) => fragment.eligible);
}

/**
 * One source's membership row, or `null` when it is not a compiled source.
 *
 * Like `planFragmentOf`, this is a **local** question asked per presented frame (the
 * Inspector reports the selected source's eligibility), so it is indexed against the
 * membership array itself rather than scanning it.
 */
export const membershipIndexes = new WeakMap<
	readonly PlanSourceMembership[],
	Map<string, PlanSourceMembership>
>();

export function planMembershipOf(
	plan: PlanEvaluation,
	sourceId: string,
): PlanSourceMembership | null {
	const view = PLAN_VIEWS.get(plan);
	if (view !== undefined) return view.membershipOf(sourceId);
	let index = membershipIndexes.get(plan.membership);
	if (index === undefined) {
		index = new Map<string, PlanSourceMembership>();
		for (const row of plan.membership) if (!index.has(row.sourceId)) index.set(row.sourceId, row);
		membershipIndexes.set(plan.membership, index);
	}
	return index.get(sourceId) ?? null;
}

/**
 * One source's first fragment, or `undefined`.
 *
 * A fragment lookup is a **local** question — "where is the thing I selected" —
 * asked on every presented frame while something is selected, not only when the
 * Plan changes. Scanning `plan.fragments` for it makes a selection cost the whole
 * project once per frame, so the index is retained against the fragment array
 * itself: two evaluations never share one, and an abandoned evaluation's index is
 * collectable with it.
 */
export const fragmentIndexes = new WeakMap<readonly PlanFragment[], Map<string, PlanFragment>>();

export function planFragmentOf(plan: PlanEvaluation, sourceId: string): PlanFragment | undefined {
	const view = PLAN_VIEWS.get(plan);
	if (view !== undefined) return view.fragmentOf(sourceId);
	let index = fragmentIndexes.get(plan.fragments);
	if (index === undefined) {
		index = new Map<string, PlanFragment>();
		// First wins, exactly as `fragments.find` does: the array is already in the
		// declared order, so the index reproduces its answer without rescanning.
		for (const fragment of plan.fragments) {
			if (!index.has(fragment.ref.sourceId)) index.set(fragment.ref.sourceId, fragment);
		}
		fragmentIndexes.set(plan.fragments, index);
	}
	return index.get(sourceId);
}
