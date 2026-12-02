/**
 * Plan tiers and the Level-below ghost trace.
 *
 * A multi-Level Plan keeps only its own physical storey. A candidate wholly
 * below the working datum belongs to the Level below; a candidate based at the
 * next datum belongs to a Level above. Both are outside this Plan's depth tier.
 * The Level below is replayed as `hidden` fragments that are deliberately kept
 * outside the evaluation's `fragments`, membership and bounds, so no pick path
 * can reach them.
 */
import { compareFragments, hasPlanGeometry } from './geometry';
import type {
	Candidate,
	Evaluated,
	PlanFragment,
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
 * Only a source based at or above the next Level's datum is outside: a source on
 * the Level below is still physically within the depth window §6.4 defines, and
 * is pickable beneath the cut. The Level-below trace is a separate drawing, not
 * a replacement for that presence.
 */
export function tierExcludes(candidate: Candidate, tiers: PlanTiers): boolean {
	return (
		tiers.ceilingMeters !== null &&
		candidate.extent.minY >= tiers.ceilingMeters - TIER_EPSILON_METERS
	);
}

/**
 * The unpickable ghost trace of the Level directly below the working one.
 *
 * Every measured candidate with drawable geometry whose retained Level is the one
 * directly below — and whose kind survives the caller's filter — is replayed as a
 * `hidden` fragment at that Level's cut plane. A single-Level Plan, or one on the
 * lowest Level, has no trace.
 */
export function levelBelowTrace(
	evaluated: readonly Evaluated[],
	tiers: PlanTiers | null,
	generationId: string,
	filter: ReadonlySet<PlanSourceKind> | null = null,
): PlanLevelBelow | null {
	if (tiers === null || tiers.below === null) return null;
	const below = tiers.below;
	const cutElevationMeters = below.datumMeters + PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS;
	const fragments = evaluated
		.filter((entry) => {
			const candidate = entry.candidate;
			// Drawing eligibility is the Plan's own: the trace never draws a kind the
			// caller filtered out, or a source with nothing to draw. Physical presence
			// is the candidate's Level, not its elevation inside the working window.
			if (filter !== null && !filter.has(candidate.sourceKind)) return false;
			if (!hasPlanGeometry(candidate.plan)) return false;
			if (candidate.levelId !== undefined) return candidate.levelId === below.levelId;
			return (
				candidate.extent.maxY >= below.datumMeters - TIER_EPSILON_METERS &&
				candidate.extent.maxY < tiers.datumMeters - TIER_EPSILON_METERS
			);
		})
		.map((entry): PlanFragment => {
			const candidate = entry.candidate;
			return {
				ref: {
					sourceId: candidate.sourceId,
					sourceKind: candidate.sourceKind,
					generationId,
					stream: 'hidden',
					subRef: candidate.subRef,
				},
				elevationMeters: cutElevationMeters,
				geometry: candidate.plan,
				membership: 'outside-depth',
			};
		})
		.sort(compareFragments);
	return {
		levelId: tiers.below.levelId,
		datumMeters: tiers.below.datumMeters,
		cutElevationMeters,
		fragments,
	};
}
