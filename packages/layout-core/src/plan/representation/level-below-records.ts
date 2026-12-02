/**
 * The retainer's Level-below trace, assembled from retained candidates.
 *
 * The trace is the below Level's own Plan at its datum + 1.2, not the working
 * evaluation relabelled: each retained candidate is measured against that cut, so
 * a sloped Region is partitioned, and an overhead carrier outlined, where the
 * below Plan would partition and outline it. This is the incremental twin of the
 * reference trace; it reads the candidates the derivation already retained, so no
 * candidate is rebuilt when the plan is assembled.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import { levelBelowMeasurement, levelBelowTrace } from './level-below';
import { measureCandidates } from './membership';
import type { Candidate, Evaluated, PlanLevelBelow, PlanSourceKind, PlanTiers } from './types';

export type LevelBelowSource = {
	/** The candidates the retained derivation measured, before this Plan's cut. */
	readonly candidates: readonly Candidate[];
};

export function levelBelowOfRecords(input: {
	readonly tiers: PlanTiers | null;
	readonly generationId: string;
	readonly eachSource: (
		visit: (kind: PlanSourceKind, id: string, record: LevelBelowSource) => void,
	) => void;
	readonly filter: ReadonlySet<PlanSourceKind> | null;
	readonly target: LayoutVec2;
}): PlanLevelBelow | null {
	const tiers = input.tiers;
	if (tiers === null || tiers.below === null) return null;
	const below = tiers.below;
	const measurement = levelBelowMeasurement(
		below,
		tiers.depthBottomMeters,
		input.target,
		input.filter,
	);
	const evaluated: Evaluated[] = [];
	input.eachSource((_kind, _id, record) => {
		// Every candidate of one compiled source carries the same Level; measuring the
		// others at this cut would be work the trace immediately discards.
		const levelId = record.candidates[0]?.levelId;
		if (levelId !== undefined && levelId !== below.levelId) return;
		for (const entry of measureCandidates(record.candidates, measurement)) evaluated.push(entry);
	});
	return levelBelowTrace(evaluated, below, tiers.depthBottomMeters, input.generationId);
}
