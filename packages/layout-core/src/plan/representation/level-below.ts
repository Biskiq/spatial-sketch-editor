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
import { compareFragments } from './geometry';
import type { Candidate, Evaluated, PlanFragment, PlanLevelBelow, PlanTiers } from './types';
import { PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS } from './types';

/** Contact tolerance for a Level datum: a base resting exactly on it is on it. */
export const TIER_EPSILON_METERS = 1e-6;

/** Whether a candidate belongs wholly to another storey of a multi-Level compile. */
export function tierExcludes(candidate: Candidate, tiers: PlanTiers): boolean {
	return (
		(tiers.ceilingMeters !== null &&
			candidate.extent.minY >= tiers.ceilingMeters - TIER_EPSILON_METERS) ||
		candidate.extent.maxY < tiers.datumMeters - TIER_EPSILON_METERS
	);
}

/**
 * The unpickable ghost trace of the Level directly below the working one.
 *
 * Every measured candidate that sits wholly below the working datum is replayed
 * as a `hidden` fragment at the below Level's cut plane. A single-Level Plan, or
 * one on the lowest Level, has no trace.
 */
export function levelBelowTrace(
	evaluated: readonly Evaluated[],
	tiers: PlanTiers | null,
	generationId: string,
): PlanLevelBelow | null {
	if (tiers === null || tiers.below === null) return null;
	const cutElevationMeters = tiers.below.datumMeters + PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS;
	const fragments = evaluated
		.filter(
			(entry) => entry.candidate.extent.maxY < tiers.datumMeters - TIER_EPSILON_METERS,
		)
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

