/**
 * Whether enough forward roots of a source reached each objective for its spread to be believed. A
 * goal that few roots lit, or none where the pilots saw light, says little of its own error: it is
 * unproven, never met. No target moves.
 */
import { WS6_SPARSE_POSITIVE_ROOT_MINIMUM, type Ws6TerminalTargets } from './ws6-terminal-checks';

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
 * The objectives, by name, that the roots of one source cannot vouch for: a cell that it lit was lit
 * by too few roots in some replicate, or the pilots saw it light the objective and no root did.
 * Without counts, every objective that the pilots saw it light is unproven.
 */
export function ws6UnprovenObjectives(
	targets: Ws6TerminalTargets,
	source: number,
	roots: Ws6SlotRoots | null,
	replicates: number,
	/** Whether the source also lights receivers by paths that no forward root counts. */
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
			let fewest = Infinity;
			let most = 0;
			for (let r = 0; r < replicates; r++) {
				const count = roots(at, r);
				fewest = Math.min(fewest, count);
				most = Math.max(most, count);
			}
			if (most === 0) continue;
			lit = true;
			if (fewest < WS6_SPARSE_POSITIVE_ROOT_MINIMUM) unproven.add(objective.objectiveId);
		}
		if (!lit && expected && !(roots && elsewhere)) unproven.add(objective.objectiveId);
	}
	return unproven;
}
