/**
 * Plan tiers, physical presence and the Level-below ghost trace.
 *
 * A multi-Level Plan keeps only the storey its depth window reaches: §6.4 bottoms
 * that window at the highest Level datum at or below the horizon, so the storey
 * beneath the working one is never pickable Plan content. That storey is replayed
 * as `levelBelow` — the below Level's own Plan at its datum + 1.2, reduced to
 * hairline ink and deliberately kept outside the evaluation's `fragments`,
 * membership and bounds, so no pick path can reach it.
 */
import { LAYOUT_SLICE_CONTACT_METERS } from '../../room/region-validation';
import type { CompiledLayoutGeometry } from '../../geometry/types';
import { compareFragments, planTiers } from './geometry';
import type { MeasurementContext } from './membership';
import type {
	Candidate,
	Evaluated,
	PlanFragment,
	PlanEvaluation,
	PlanLevelBelow,
	PlanSourceKind,
	PlanTiers,
} from './types';
import { PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS } from './types';

/** Contact tolerance for a Level datum: a base resting exactly on it is on it. */
export const TIER_EPSILON_METERS = 1e-6;

/**
 * Whether a candidate is physically beyond the working Plan's tier.
 *
 * Only a source based at or above the next Level's datum is outside. The next
 * Level's own flat floor carrier is the exception: its top is that datum, and it
 * is the overhead slab the cut is clamped under, so it is drawn as an overhead
 * carrier rather than treated as absent.
 */
export function tierExcludes(candidate: Candidate, tiers: PlanTiers): boolean {
	if (tiers.ceilingMeters === null) return false;
	if (candidate.extent.minY < tiers.ceilingMeters - TIER_EPSILON_METERS) return false;
	return !(
		candidate.sourceKind === 'room-floor' &&
		candidate.extent.maxY <= tiers.ceilingMeters + TIER_EPSILON_METERS
	);
}

/**
 * A flat carrier or lid above the cut: §6.4's overhead tier.
 *
 * Room floors and Regions are the Plan's flat carriers and lids. Between the cut
 * and the next datum they are still drawn — as an outline — but never picked.
 * A Region whose underside meets the cut is the above piece of a sloped slab, so
 * contact already makes it overhead. A room floor at the cut is the surface a
 * zero-height cut looks at, not a lid over it: only one strictly above the cut
 * is overhead, which keeps the Landed floor pickable when two datums are less
 * than the 0.05 m clearance apart and the cut clamps to the working datum.
 */
export function overheadCarrier(candidate: Candidate, cutElevation: number): boolean {
	if (candidate.sourceKind === 'room-floor') {
		return candidate.extent.minY > cutElevation + LAYOUT_SLICE_CONTACT_METERS;
	}
	if (candidate.sourceKind !== 'region') return false;
	return candidate.extent.minY >= cutElevation - LAYOUT_SLICE_CONTACT_METERS;
}

/**
 * The below Level's Plan measurement: its own datum and cut, the working datum as
 * its ceiling, and its own depth window. The cut is clamped under that ceiling, as
 * the below Plan's own would be. Reveal and lateral narrowing are not inherited.
 */
export function levelBelowMeasurement(
	below: { readonly datumMeters: number },
	workingDatumMeters: number,
	target: MeasurementContext['target'],
	filter: ReadonlySet<PlanSourceKind> | null,
): MeasurementContext {
	const cutHeightMeters = levelBelowCutHeight(below.datumMeters, workingDatumMeters);
	return {
		datumMeters: below.datumMeters,
		cutHeightMeters,
		cutElevation: below.datumMeters + cutHeightMeters,
		depthMeters: cutHeightMeters,
		lateralSpanHalfWidthMeters: null,
		filter,
		reveal: new Set(),
		target,
		// The below-Level Plan is a storey reading with its own depth window.
		whole: false,
		tiers: {
			datumMeters: below.datumMeters,
			below: null,
			ceilingMeters: workingDatumMeters,
			depthBottomMeters: below.datumMeters,
		},
	};
}

/**
 * The below Level's own Plan cut: 1.2 m above its datum, clamped below the next
 * datum with the same 0.05 m clearance `measurementContext` uses for the working cut.
 */
function levelBelowCutHeight(datumMeters: number, workingDatumMeters: number): number {
	return Math.max(
		0,
		Math.min(PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS, workingDatumMeters - datumMeters - 0.05),
	);
}

/**
 * The unpickable ghost trace of the Level directly below, from candidates already
 * measured at **that Level's own cut**.
 *
 * A placement exists only where the below Plan draws, so filtered kinds, absent
 * geometry, above-datum sources and out-of-depth sources are already gone. What
 * remains is reduced to `hidden` ink at the below cut; the trace carries no
 * membership row, no bound and no pick target of its own.
 */
export function levelBelowTrace(
	evaluated: readonly Evaluated[],
	below: { readonly levelId: string; readonly datumMeters: number } | null,
	workingDatumMeters: number,
	generationId: string,
): PlanLevelBelow | null {
	if (below === null) return null;
	const cutElevationMeters =
		below.datumMeters + levelBelowCutHeight(below.datumMeters, workingDatumMeters);
	const fragments: PlanFragment[] = [];
	for (const entry of evaluated) {
		if (entry.placement === null) continue;
		// Candidates carry their compiled Level; only a hand-built one falls back to its band.
		const sourceLevel = entry.candidate.levelId;
		if (sourceLevel !== undefined && sourceLevel !== below.levelId) continue;
		if (
			sourceLevel === undefined &&
			(entry.candidate.extent.maxY < below.datumMeters - TIER_EPSILON_METERS ||
				entry.candidate.extent.maxY >= workingDatumMeters - TIER_EPSILON_METERS)
		)
			continue;
		fragments.push({
			ref: {
				sourceId: entry.candidate.sourceId,
				sourceKind: entry.candidate.sourceKind,
				generationId,
				stream: 'hidden',
				subRef: entry.candidate.subRef,
			},
			elevationMeters: cutElevationMeters,
			geometry: entry.candidate.plan,
			membership: 'outside-depth',
			eligible: false,
		});
	}
	fragments.sort(compareFragments);
	return {
		levelId: below.levelId,
		datumMeters: below.datumMeters,
		cutElevationMeters,
		fragments,
	};
}

/**
 * The vertical reading a body outside the Layout compile is admitted against.
 *
 * Scene bodies are not Plan candidates, but a multi-Level Plan must read them in
 * the same physical tier as the architecture it draws. `null` is the single-Level
 * reading, which keeps every body exactly as before.
 */
export type PlanBodyReading = {
	readonly tiers: PlanTiers;
	readonly cutElevationMeters: number;
	readonly depthMeters: number;
};

/** The body reading of one evaluated Plan over the compile it was evaluated from. */
export function planBodyReading(
	compiled: CompiledLayoutGeometry,
	plan: Pick<PlanEvaluation, 'datumMeters' | 'cutElevationMeters' | 'depthMeters'>,
): PlanBodyReading | null {
	const tiers = planTiers(compiled, plan.datumMeters);
	return tiers === null
		? null
		: { tiers, cutElevationMeters: plan.cutElevationMeters, depthMeters: plan.depthMeters };
}

/**
 * Whether a body with this world-space vertical extent belongs to the reading,
 * by the rule a non-carrier Layout candidate is measured with: a body based at or
 * above the next Level's datum, or wholly at or beneath the working Level's datum,
 * is physically absent; one deeper than the depth window is outside depth. A tall
 * body spanning the working datum stays present, as a tall Wall does.
 */
export function planBodyInReading(
	extent: { readonly minY: number; readonly maxY: number },
	reading: PlanBodyReading | null,
): boolean {
	if (reading === null) return true;
	const { tiers, cutElevationMeters, depthMeters } = reading;
	if (!Number.isFinite(extent.minY) || !Number.isFinite(extent.maxY)) return false;
	if (tiers.ceilingMeters !== null && extent.minY >= tiers.ceilingMeters - TIER_EPSILON_METERS)
		return false;
	if (extent.maxY <= tiers.depthBottomMeters + TIER_EPSILON_METERS) return false;
	return extent.maxY >= cutElevationMeters || cutElevationMeters - extent.maxY <= depthMeters;
}
