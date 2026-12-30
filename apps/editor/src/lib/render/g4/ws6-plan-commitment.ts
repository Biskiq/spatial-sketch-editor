/**
 * What a plan commits to before anything is traced: each source once, its roots, its cap and the
 * whole work. The ranges are what is traced, so every one of them is held against the commitment.
 */
import type { Ws6ProductionPlan } from './ws6-allocation';

/**
 * Where the ranges of a plan, read one by one, are not exactly what it commits to. Each replicate of a
 * source runs from zero without a gap or a repeat, and all of them are of one length at every look:
 * the spread over them is the error of the light.
 */
export function ws6CommitmentIssues(plan: Ws6ProductionPlan, commitRoots: number): string[] {
	const issues = new Set<string>();
	const { replicateCount } = plan;
	/** Per source, the ordinal at which each replicate goes on. */
	const next = new Map(
		plan.sources.map((source) => [source.sourceId, new Array<number>(replicateCount).fill(0)]),
	);
	if (next.size !== plan.sources.length) issues.add('commitment-source-named-twice');
	for (const [step, milestone] of plan.milestones.entries()) {
		for (const { sourceId, replicateIndex, firstOrdinal, count } of milestone.ranges) {
			const ends = next.get(sourceId);
			if (!ends) {
				issues.add(`commitment-foreign-range:${sourceId}`);
				continue;
			}
			if (
				!Number.isSafeInteger(replicateIndex) ||
				replicateIndex < 0 ||
				replicateIndex >= replicateCount
			) {
				issues.add(`commitment-replicate-index:${sourceId}`);
				continue;
			}
			if (!Number.isSafeInteger(count) || count <= 0 || count % commitRoots !== 0)
				issues.add(`commitment-range-count:${sourceId}`);
			if (firstOrdinal !== ends[replicateIndex])
				issues.add(`commitment-range-not-contiguous:${sourceId}`);
			ends[replicateIndex] = firstOrdinal + count;
		}
		if (milestone.sources.length !== next.size) issues.add(`commitment-milestone-sources:${step}`);
		for (const [sourceId, ends] of next) {
			if (ends.some((end) => end !== ends[0]))
				issues.add(`commitment-unequal-replicates:${sourceId}`);
			const said = milestone.sources.filter((entry) => entry.sourceId === sourceId);
			if (said.length !== 1 || said[0]!.cumulativePerReplicate !== ends[0])
				issues.add(`commitment-milestone-roots:${sourceId}`);
		}
	}
	let work = 0;
	for (const source of plan.sources) {
		const traced = next.get(source.sourceId)!.reduce((sum, end) => sum + end, 0);
		work += traced;
		if (source.targetRoots !== traced) issues.add(`commitment-source-roots:${source.sourceId}`);
		if (!Number.isSafeInteger(source.capRoots) || traced > source.capRoots)
			issues.add(`commitment-over-cap:${source.sourceId}`);
	}
	if (plan.workRoots !== work) issues.add('commitment-work');
	return [...issues];
}
