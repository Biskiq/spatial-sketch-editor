/**
 * G4 · CP3C.2 several solves of one World, as the one replay that they make up together.
 *
 * Replicate `r` of the pool is replicate `r` of every run: its value is the average of theirs, and its
 * roots and counted roots are their sums. That average is the mean of all its roots only where every
 * run spent the same number of roots on it, and a count that is wrong in one run can look right in
 * a sum. So each run is held against the others and by itself before anything of it is added.
 */
import {
	ws6CaptureDefect,
	type Ws6TechniqueReplicates,
	type Ws6TerminalReplicates,
} from './ws6-attribution';
import { sameWs6Objective } from './ws6-cause-diagnostics';

export type Ws6ReplayPool = {
	/** Adds one run, or says why it cannot be of this pool, which then stays as it was. */
	add(salt: string | null, run: Ws6TerminalReplicates): string | null;
	readonly runs: number;
	/** All runs as one capture; `null` before the first. */
	read(): Ws6TerminalReplicates | null;
};

const sum = (a: readonly number[], b: readonly number[]): number[] =>
	a.map((value, r) => value + b[r]!);

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((value, i) => value === b[i]);

/** Why the roots of a run do not show that its means weigh as much as those of the others. */
function budgetDefect(
	techniques: readonly Ws6TechniqueReplicates[],
	pooled: readonly Ws6TechniqueReplicates[] | null,
	runs: number,
): string | null {
	for (const [t, { roots }] of techniques.entries()) {
		if (!roots) return 'run-budget-unknown';
		if (roots.some((count) => count !== roots[0])) return 'run-budget-uneven';
		if (pooled && pooled[t]!.roots![0] !== runs * roots[0]!) return 'run-budget-differs';
	}
	return null;
}

function layoutDefect(run: Ws6TerminalReplicates, pooled: Ws6TerminalReplicates): string | null {
	if (run.physicalKey !== pooled.physicalKey) return 'run-identity-differs';
	const [cells, others] = [run.leafIds!, pooled.leafIds!];
	const [own, first] = [run.targets.objectives, pooled.targets.objectives];
	if (
		!sameList(cells, others) ||
		!sameList(run.targets.sourceIds, pooled.targets.sourceIds) ||
		own.length !== first.length ||
		own.some(
			(objective, i) =>
				objective.objectiveId !== first[i]!.objectiveId ||
				!sameWs6Objective(objective, cells, first[i]!, others),
		)
	)
		return 'run-objectives-differ';
	return run.techniques.length === pooled.techniques.length &&
		run.techniques.every(({ sourceId, technique, slots }, t) => {
			const other = pooled.techniques[t]!;
			return (
				sourceId === other.sourceId &&
				technique === other.technique &&
				slots.length === other.slots.length &&
				slots.every(
					({ objectiveId, slot }, i) =>
						objectiveId === other.slots[i]!.objectiveId && slot === other.slots[i]!.slot,
				)
			);
		})
		? null
		: 'run-techniques-differ';
}

export function createWs6ReplayPool(): Ws6ReplayPool {
	const salts = new Set<string>();
	const epochs = new Set<string>();
	/** Values are sums until they are read. */
	let pooled: Ws6TerminalReplicates | null = null;
	return {
		get runs() {
			return salts.size;
		},
		add(salt, run) {
			if (!salt || salts.has(salt)) return 'run-salt-not-its-own';
			if (!run.designEpoch || epochs.has(run.designEpoch)) return 'run-streams-not-its-own';
			if (!run.physicalKey || !run.leafIds) return 'run-identity-unknown';
			const defect = ws6CaptureDefect(run);
			if (defect) return `run-${defect}`;
			const refusal =
				(pooled && layoutDefect(run, pooled)) ??
				budgetDefect(run.techniques, pooled && pooled.techniques, salts.size);
			if (refusal) return refusal;
			const before = pooled;
			pooled = {
				...(before ?? run),
				designEpoch: before ? `${before.designEpoch}+${run.designEpoch}` : run.designEpoch,
				techniques: run.techniques.map((own, t) => {
					const others = before?.techniques[t];
					return {
						...own,
						roots: others ? sum(others.roots!, own.roots!) : [...own.roots!],
						slots: own.slots.map(({ objectiveId, slot, values, scoredRootsPerReplicate }, i) => {
							const other = others?.slots[i];
							// Nobody counted the pool where somebody did not count one of its runs.
							const counts =
								scoredRootsPerReplicate && other
									? other.scoredRootsPerReplicate &&
										sum(other.scoredRootsPerReplicate, scoredRootsPerReplicate)
									: scoredRootsPerReplicate && [...scoredRootsPerReplicate];
							return {
								objectiveId,
								slot,
								values: other ? sum(other.values, values) : [...values],
								...(counts ? { scoredRootsPerReplicate: counts } : {}),
							};
						}),
					};
				}),
			};
			salts.add(salt);
			epochs.add(run.designEpoch);
			return null;
		},
		read() {
			const runs = salts.size;
			return (
				pooled && {
					...pooled,
					techniques: pooled.techniques.map((own) => ({
						...own,
						slots: own.slots.map((slot) => ({
							...slot,
							values: slot.values.map((value) => value / runs),
						})),
					})),
				}
			);
		},
	};
}
