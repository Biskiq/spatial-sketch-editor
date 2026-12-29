/**
 * G4 · CP3C.2 D5 causes of missed objectives, told apart by an independent replay.
 *
 * A miss says that the spread of the production replicates exceeds the target. That spread cannot
 * name its own cause: replacing captured values by their own mean clears any miss at all. So a
 * second solve decides, with streams that share nothing with the first and more roots:
 *
 * - `variance`: the replay settles below the target and agrees with production on the mean. More
 *   roots of the same estimator are then all that was missing.
 * - `bias`: production, or the replay, disagrees with an independent reference by more than their
 *   errors allow together.
 *
 * Everything else stays `unproven`. A cause never changes a verdict: a miss stays a miss.
 */
import { WS6_ATTRIBUTION_TECHNIQUES, type Ws6TerminalReplicates } from './ws6-attribution';
import type { Ws6ObjectiveDiagnostics } from './ws6-terminal-reconciliation';
import type { Ws6TerminalObjective, Ws6TerminalTargets } from './ws6-terminal-checks';

/**
 * Means disagree beyond this many joint standard errors. With eight replicates a side Student's t
 * has 14 degrees of freedom at best, and 6 leaves one false alarm in about 30,000 comparisons.
 */
export const WS6_REPLAY_DISAGREEMENT_SE = 6;

export type Ws6ReferenceMean = {
	readonly slot: number;
	readonly mean: number;
	/** Of the reference itself. */
	readonly standardError: number;
};

export type Ws6CauseReplay = {
	/** The same design with other streams and more roots. */
	readonly replay?: Ws6TerminalReplicates;
	/** By objective, from an estimator that shares no code path or stream with production. */
	readonly references?: ReadonlyMap<string, Ws6ReferenceMean>;
};

const slotCount = (objective: Ws6TerminalObjective): number =>
	objective.kind === 'peak' ? objective.leaves.length : 1;

/** Target of every objective by the equations of the gate. */
function targetsOf({ targets, gatheredBySource = [] }: Ws6TerminalReplicates): readonly number[] {
	const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
	return targets.objectives.map((objective, index) =>
		Math.max(
			objective.fraction *
				(total(objective.scaleBySource) + total(gatheredBySource.map((own) => own[index] ?? 0))),
			objective.floorFraction * total(objective.floorBySource),
		),
	);
}

type SlotMoment = { readonly mean: number; readonly variance: number };

/** Mean and variance of the mean of every slot; `null` when the capture does not hold them all. */
function momentsOf(capture: Ws6TerminalReplicates): ReadonlyMap<string, SlotMoment> | null {
	if (capture.missingSources.length > 0) return null;
	const out = new Map<string, { mean: number; variance: number }>();
	let replicates = 0;
	for (const { technique, slots } of capture.techniques) {
		if (!WS6_ATTRIBUTION_TECHNIQUES.includes(technique)) return null;
		for (const { objectiveId, slot, values } of slots) {
			replicates ||= values.length;
			const n = values.length;
			if (n < 2 || n !== replicates || !values.every(Number.isFinite)) return null;
			const mean = values.reduce((sum, value) => sum + value / n, 0);
			const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
			const key = `${objectiveId}\0${slot}`;
			const own = out.get(key) ?? { mean: 0, variance: 0 };
			// Sources and techniques draw apart from one another.
			own.mean += mean;
			own.variance += squares / (n * (n - 1));
			out.set(key, own);
		}
	}
	return out.size > 0 ? out : null;
}

const rootsOf = ({ techniques }: Ws6TerminalReplicates): ReadonlyMap<string, number> | null => {
	const out = new Map<string, number>();
	for (const { sourceId, technique, roots } of techniques) {
		if (!roots) return null;
		out.set(
			`${sourceId}\0${technique}`,
			roots.reduce((sum, count) => sum + count, 0),
		);
	}
	return out;
};

const sameNumbers = (a: ArrayLike<number> | null, b: ArrayLike<number> | null): boolean =>
	a === b || (!!a && !!b && a.length === b.length && Array.from(a).every((v, i) => v === b[i]));

/** One question: the same number of the same cells. */
const sameObjective = (a: Ws6TerminalObjective, b: Ws6TerminalObjective): boolean =>
	a.kind === b.kind &&
	a.channel === b.channel &&
	sameNumbers(a.leaves, b.leaves) &&
	sameNumbers(a.areasM2, b.areasM2);

/**
 * Objectives that both solves measured. Pilots choose which cells are measured, and those of a
 * replay are its own, so either may have some that the other has not. Those settle nothing. `null`
 * when one name means two things, for the solves then belong to different scenes.
 */
function sharedObjectives(
	a: Ws6TerminalTargets,
	b: Ws6TerminalTargets,
): ReadonlySet<string> | null {
	const others = new Map(b.objectives.map((own) => [own.objectiveId, own]));
	const out = new Set<string>();
	for (const own of a.objectives) {
		const other = others.get(own.objectiveId);
		if (!other) continue;
		if (!sameObjective(own, other)) return null;
		out.add(own.objectiveId);
	}
	return out;
}

/** Why a second solve cannot tell causes apart, or `null` when it can. */
export function ws6ReplayRefusal(
	production: Ws6TerminalReplicates,
	replay: Ws6TerminalReplicates,
): string | null {
	if (!sharedObjectives(production.targets, replay.targets)?.size)
		return 'replay-objectives-differ';
	if (!production.designEpoch || !replay.designEpoch) return 'replay-streams-unnamed';
	if (production.designEpoch === replay.designEpoch) return 'replay-shares-streams';
	const before = rootsOf(production);
	const after = rootsOf(replay);
	if (!before || !after) return 'replay-roots-unknown';
	if (before.size !== after.size || [...before.keys()].some((key) => !after.has(key)))
		return 'replay-techniques-differ';
	if ([...before].some(([key, count]) => !(after.get(key)! >= count)))
		return 'replay-has-fewer-roots';
	if (![...before].some(([key, count]) => after.get(key)! > count)) return 'replay-adds-no-roots';
	return null;
}

/**
 * What an independent replay and an independent reference prove about every missed objective, as
 * residuals in units of its target. Objectives that neither settles are absent.
 */
export function diagnoseWs6Misses(
	production: Ws6TerminalReplicates,
	{ replay, references }: Ws6CauseReplay,
): ReadonlyMap<string, Ws6ObjectiveDiagnostics> {
	const out = new Map<string, Ws6ObjectiveDiagnostics>();
	const own = momentsOf(production);
	if (!own) return out;
	// What only the replay measured is never asked for below.
	const again = replay && !ws6ReplayRefusal(production, replay) ? momentsOf(replay) : null;
	const limits = targetsOf(production);
	for (const [index, objective] of production.targets.objectives.entries()) {
		const target = limits[index]!;
		const id = objective.objectiveId;
		const slots = Array.from({ length: slotCount(objective) }, (_, slot) =>
			own.get(`${id}\0${slot}`),
		);
		if (slots.some((slot) => !slot)) continue;
		let worst = 0;
		for (const [slot, moment] of slots.entries())
			if (moment!.variance > slots[worst]!.variance) worst = slot;
		const se = Math.sqrt(slots[worst]!.variance);
		if (!(target > 0) || se <= target) continue;
		const diagnostics: Ws6ObjectiveDiagnostics = {};
		const apart = (
			a: SlotMoment,
			b: { readonly mean: number; readonly variance: number },
		): number | null => {
			const gap = Math.abs(a.mean - b.mean);
			return gap > WS6_REPLAY_DISAGREEMENT_SE * Math.sqrt(a.variance + b.variance) ? gap : null;
		};
		const second = again
			? slots.map((_, slot) => again.get(`${id}\0${slot}`)).filter((slot) => !!slot)
			: [];
		const reference = references?.get(id);
		const against = reference && {
			mean: reference.mean,
			variance: reference.standardError ** 2,
		};
		if (reference && against && slots[reference.slot]) {
			const gaps = [slots[reference.slot]!, again?.get(`${id}\0${reference.slot}`)]
				.map((moment) => moment && apart(moment, against))
				.filter((gap): gap is number => typeof gap === 'number');
			if (gaps.length > 0) diagnostics.bias = Math.max(...gaps);
		}
		if (second.length === slots.length) {
			const settled = Math.sqrt(Math.max(...second.map(({ variance }) => variance)));
			const agrees = slots.every((moment, slot) => apart(moment!, second[slot]!) === null);
			if (settled <= target && agrees && diagnostics.bias === undefined)
				diagnostics.variance = se - settled;
		}
		if (Object.keys(diagnostics).length > 0) out.set(id, diagnostics);
	}
	return out;
}
