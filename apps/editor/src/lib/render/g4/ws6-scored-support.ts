/**
 * Whether the forward roots of a source reached each objective in every replicate. Where one saw
 * light that another missed, or the pilots saw light and no root did, the spread between replicates
 * says little of the error: the goal is unproven, never met. No target moves. This detects collapse
 * only; it does not certify convergence (ws6-statistics.md, "Goal support in one solve").
 */
import type { Ws6TerminalTargets } from './ws6-terminal-checks';

/** Roots of one replicate that lit one scored slot of the objectives. */
export type Ws6SlotRoots = (slot: number, replicate: number) => number;

/**
 * The stable name of every scored slot, in the order of the objectives: the objective, and for a peak
 * also the cell, since a peak is scored cell by cell.
 */
export function ws6GoalNames(
	targets: Ws6TerminalTargets,
	cellIds: readonly string[],
): readonly string[] {
	return targets.objectives.flatMap(({ kind, objectiveId, leaves }) =>
		kind === 'peak' ? leaves.map((leaf) => `${objectiveId}@${cellIds[leaf]!}`) : [objectiveId],
	);
}

/**
 * The objectives, by name, that the roots of one source cannot vouch for: a cell that it lit got no
 * root in some replicate, or the pilots saw it light the objective and no root did.
 * Without counts, every objective that the pilots saw it light is unproven.
 */
export function ws6UnprovenObjectives(
	targets: Ws6TerminalTargets,
	source: number,
	roots: Ws6SlotRoots | null,
	replicates: number,
	/**
	 * Whether the pilots also saw light of this source that no forward root counts, as planar words
	 * are. Gathered light is none of it: pilots trace none, so what they saw is still owed by roots.
	 */
	elsewhere = false,
): ReadonlySet<string> {
	const unproven = new Set<string>();
	let at = 0;
	for (const objective of targets.objectives) {
		const slots = objective.kind === 'peak' ? objective.leaves.length : 1;
		const expected = (objective.varianceBySource?.[source] ?? 0) > 0;
		let lit = false;
		for (const end = at + slots; at < end; at++) {
			if (!roots) continue;
			let seen = 0;
			for (let r = 0; r < replicates; r++) if (roots(at, r) > 0) seen += 1;
			if (seen === 0) continue;
			lit = true;
			if (seen < replicates) unproven.add(objective.objectiveId);
		}
		if (!lit && expected && !(roots && elsewhere)) unproven.add(objective.objectiveId);
	}
	return unproven;
}
