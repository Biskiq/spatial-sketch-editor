/**
 * The retainer's Level-below trace, assembled from retained entries.
 *
 * This is the incremental twin of `levelBelowTrace`: it reads the entries the
 * retainer already measured instead of re-measuring candidates, so the trace
 * costs no derivation work when the plan is assembled.
 */
import { compareFragments } from './geometry';
import { fragmentFor } from './membership';
import type {
	PlanFragment,
	PlanLevelBelow,
	PlanSourceKind,
	PlanSubRef,
	PlanTiers,
	SourceExtent,
	SourcePlan,
} from './types';
import { PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS } from './types';

/** The retained fields the trace reads; every other entry field is ignored. */
export type LevelBelowEntry = {
	readonly extent: SourceExtent;
	readonly subRef: PlanSubRef | null;
	readonly plan: SourcePlan;
};

export type LevelBelowSource = {
	readonly entries: readonly LevelBelowEntry[];
};

const TIER_EPSILON_METERS = 1e-6;

export function levelBelowOfRecords(
	tiers: PlanTiers | null,
	generationId: string,
	eachSource: (
		visit: (kind: PlanSourceKind, id: string, record: LevelBelowSource) => void,
	) => void,
): PlanLevelBelow | null {
	if (tiers === null || tiers.below === null) return null;
	const cutElevationMeters = tiers.below.datumMeters + PLAN_LEVEL_BELOW_CUT_HEIGHT_METERS;
	const rows: PlanFragment[] = [];
	eachSource((kind, id, record) => {
		for (const entry of record.entries) {
			if (entry.extent.maxY >= tiers.datumMeters - TIER_EPSILON_METERS) continue;
			rows.push(
				fragmentFor(
					generationId,
					id,
					kind,
					entry.subRef,
					entry.plan,
					'hidden',
					'outside-depth',
					cutElevationMeters,
				),
			);
		}
	});
	rows.sort(compareFragments);
	return {
		levelId: tiers.below.levelId,
		datumMeters: tiers.below.datumMeters,
		cutElevationMeters,
		fragments: rows,
	};
}
