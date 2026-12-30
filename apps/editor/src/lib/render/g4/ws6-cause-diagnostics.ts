/**
 * G4 · CP3C.2 D5 causes of missed objectives, told apart by an independent replay.
 *
 * A miss says that the spread of the production replicates exceeds the target. That spread cannot
 * name its own cause: replacing captured values by their own mean clears any miss at all. So a
 * second solve decides, with streams that share nothing with the first and more roots:
 *
 * - `variance`: the replay settles below the target and agrees with production on the mean, by more
 *   roots in the very streams that spread this objective. They are then all that was missing.
 *   The replay has to score every stream that brings the objective light in either solve: in every
 *   replicate, by at least 32 counted roots of that replicate. One that it did not score has no spread to show, however
 *   many roots it drew, and the spread that production happened to see bounds nothing either. So one
 *   such stream leaves the whole objective open, whatever the others say.
 * - `bias`: production, or the replay, disagrees with an independent reference by more than their
 *   errors allow together.
 *
 * Everything else stays `unproven`. A cause never changes a verdict: a miss stays a miss.
 */
import {
	denseWs6Replicates,
	validWs6ScoredCounts,
	validWs6StreamRoots,
	WS6_ATTRIBUTION_TECHNIQUES,
	type Ws6TerminalReplicates,
} from './ws6-attribution';
import type { Ws6ObjectiveDiagnostics } from './ws6-terminal-reconciliation';
import { WS6_SPARSE_POSITIVE_ROOT_MINIMUM, type Ws6TerminalObjective } from './ws6-terminal-checks';

/**
 * Means disagree beyond this many joint standard errors. With eight replicates a side Student's t
 * has 14 degrees of freedom at best, and 6 leaves one false alarm in about 30,000 comparisons.
 */
export const WS6_REPLAY_DISAGREEMENT_SE = 6;

/** Less growth than this in a stream is told apart from luck too rarely to name a cause. */
export const WS6_REPLAY_LEAST_GROWTH = 2;

export type Ws6ReferenceMean = {
	/** The scene and lights that it was made for; those of the capture. */
	readonly physicalKey: string;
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

type Stream = {
	readonly roots: readonly number[] | null;
	/** By objective and slot; a slot that was given twice is no evidence. */
	readonly slots: ReadonlyMap<string, readonly number[] | null>;
	/** The roots of each replicate that lit a slot, where somebody counted them; not checked. */
	readonly scored: ReadonlyMap<string, readonly number[]>;
};

const slotKey = (objectiveId: string, slot: number): string => `${objectiveId}\0${slot}`;

/** Every source and technique of a capture by itself, or why it does not speak for all its light. */
function streamsOf(
	capture: Ws6TerminalReplicates,
): { readonly streams: ReadonlyMap<string, Stream> } | { readonly refusal: string } {
	if (capture.missingSources.length > 0) return { refusal: 'capture-misses-sources' };
	const streams = new Map<string, Stream>();
	const seen = new Set<string>();
	for (const { sourceId, technique, roots, slots } of capture.techniques) {
		const name = `${sourceId}\0${technique}`;
		if (
			!capture.targets.sourceIds.includes(sourceId) ||
			!WS6_ATTRIBUTION_TECHNIQUES.includes(technique) ||
			streams.has(name)
		)
			return { refusal: 'capture-techniques-invalid' };
		const own = new Map<string, readonly number[] | null>();
		const scored = new Map<string, readonly number[]>();
		for (const { objectiveId, slot, values, scoredRootsPerReplicate } of slots) {
			const key = slotKey(objectiveId, slot);
			own.set(key, own.has(key) ? null : values);
			if (scoredRootsPerReplicate !== undefined) scored.set(key, scoredRootsPerReplicate);
		}
		streams.set(name, { roots, slots: own, scored });
		seen.add(sourceId);
	}
	if (streams.size === 0 || capture.targets.sourceIds.some((id) => !seen.has(id)))
		return { refusal: 'capture-misses-sources' };
	return { streams };
}

const momentOf = (values: readonly number[]): SlotMoment => {
	const n = values.length;
	const mean = values.reduce((sum, value) => sum + value / n, 0);
	const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
	return { mean, variance: squares / (n * (n - 1)) };
};

/** Moments of one objective by stream and slot; `null` unless every stream has all replicates of each. */
function momentsOf(
	streams: ReadonlyMap<string, Stream>,
	objective: Ws6TerminalObjective,
): ReadonlyMap<string, readonly SlotMoment[]> | null {
	const out = new Map<string, readonly SlotMoment[]>();
	for (const [name, { roots, slots }] of streams) {
		if (!validWs6StreamRoots(roots)) return null;
		const own: SlotMoment[] = [];
		for (let slot = 0; slot < slotCount(objective); slot++) {
			const values = slots.get(slotKey(objective.objectiveId, slot));
			if (!values || !denseWs6Replicates(values, Number.isFinite)) return null;
			own.push(momentOf(values));
		}
		out.set(name, own);
	}
	return out;
}

/** Sources and techniques draw apart from one another, so their means and variances add. */
const combined = (
	moments: ReadonlyMap<string, readonly SlotMoment[]>,
	slot: number,
): SlotMoment => {
	let mean = 0;
	let variance = 0;
	for (const own of moments.values()) {
		mean += own[slot]!.mean;
		variance += own[slot]!.variance;
	}
	return { mean, variance };
};

/** Whether every replicate of the replay drew enough more to tell. */
const grew = (before: Stream, after: Stream): boolean =>
	!!before.roots &&
	!!after.roots &&
	before.roots.length === after.roots.length &&
	before.roots.every(
		(count, r) => count > 0 && after.roots![r]! >= WS6_REPLAY_LEAST_GROWTH * count,
	);

const sameNumbers = (a: ArrayLike<number> | null, b: ArrayLike<number> | null): boolean =>
	a === b || (!!a && !!b && a.length === b.length && Array.from(a).every((v, i) => v === b[i]));

/** One question: the same number of the same cells, by their names and not by their places. */
export const sameWs6Objective = (
	a: Ws6TerminalObjective,
	aCells: readonly string[],
	b: Ws6TerminalObjective,
	bCells: readonly string[],
): boolean =>
	a.kind === b.kind &&
	a.regionKind === b.regionKind &&
	a.channel === b.channel &&
	a.leaves.length === b.leaves.length &&
	a.leaves.every((leaf, i) => {
		const cell = aCells[leaf];
		return cell !== undefined && cell === bCells[b.leaves[i]!];
	}) &&
	sameNumbers(a.areasM2, b.areasM2);

/**
 * Objectives that both solves measured on the same cells. Pilots choose which cells are measured and
 * split, and those of a replay are its own, so either may have some that the other has not. Those
 * settle nothing.
 */
function sharedObjectives(a: Ws6TerminalReplicates, b: Ws6TerminalReplicates): ReadonlySet<string> {
	const others = new Map(b.targets.objectives.map((own) => [own.objectiveId, own]));
	const out = new Set<string>();
	if (!a.leafIds || !b.leafIds) return out;
	for (const own of a.targets.objectives) {
		const other = others.get(own.objectiveId);
		if (other && sameWs6Objective(own, a.leafIds, other, b.leafIds)) out.add(own.objectiveId);
	}
	return out;
}

/** Why a second solve as a whole cannot tell causes apart, or `null` when it can. */
export function ws6ReplayRefusal(
	production: Ws6TerminalReplicates,
	replay: Ws6TerminalReplicates,
): string | null {
	if (!production.physicalKey || !replay.physicalKey) return 'replay-identity-unknown';
	if (production.physicalKey !== replay.physicalKey) return 'replay-identity-differs';
	if (!sharedObjectives(production, replay).size) return 'replay-objectives-differ';
	if (!production.designEpoch || !replay.designEpoch) return 'replay-streams-unnamed';
	if (production.designEpoch === replay.designEpoch) return 'replay-shares-streams';
	const before = streamsOf(production);
	const after = streamsOf(replay);
	if ('refusal' in before) return `production-${before.refusal}`;
	if ('refusal' in after) return `replay-${after.refusal}`;
	if (
		before.streams.size !== after.streams.size ||
		[...before.streams.keys()].some((name) => !after.streams.has(name))
	)
		return 'replay-techniques-differ';
	return null;
}

/** Whether a stream gave a slot any light. Deposits that cancel still did, where they were counted. */
const contributes = ({ slots, scored }: Stream, key: string): boolean =>
	slots.get(key)!.some((value) => value !== 0) ||
	(scored.get(key)?.some((count) => count !== 0) ?? false);

/**
 * Why a stream's own roots do not support what it says of a slot, or `null` when they do. The spread
 * is between replicates, so each of them has to be supported by itself: roots of one do not make up
 * for another, and their sum proves nothing. A replicate at zero is dark, or its deposits cancelled.
 * Without a count, light in every replicate proves one root in each and no more.
 */
function unsupportedBy({ slots, scored }: Stream, key: string): string | null {
	const values = slots.get(key)!;
	const counts = scored.get(key);
	if (values.some((value) => value === 0)) return 'support-unobserved';
	if (!counts) return 'support-uncounted';
	return counts.some((count) => count < WS6_SPARSE_POSITIVE_ROOT_MINIMUM) ? 'support-sparse' : null;
}

/** The gravest reason comes first: what was not seen before what was not counted. */
const SUPPORT_REASONS = [
	'support-invalid',
	'support-unobserved',
	'support-sparse',
	'support-uncounted',
] as const;

/** Why a solve's roots do not support an objective, over every stream that `lit` names for a slot. */
function unsupportedObjective(
	objective: Ws6TerminalObjective,
	streams: ReadonlyMap<string, Stream>,
	lit: (name: string, key: string) => boolean,
): string | null {
	const found = new Set<string | null>();
	for (const [name, stream] of streams)
		for (let slot = 0; slot < slotCount(objective); slot++) {
			const key = slotKey(objective.objectiveId, slot);
			// A count that cannot be is no evidence of darkness either.
			const counts = stream.scored.get(key);
			if (counts && !validWs6ScoredCounts(counts, stream.roots)) found.add('support-invalid');
			else if (lit(name, key)) found.add(unsupportedBy(stream, key));
		}
	return SUPPORT_REASONS.find((reason) => found.has(reason)) ?? null;
}

type Settled = {
	readonly moments: readonly SlotMoment[];
	readonly variance: readonly number[];
};

/**
 * What the replay says of one objective, or why it says nothing. Every stream that lit it in either
 * solve has to be supported in the replay. Of those, one that did not draw more keeps the wider of
 * its two spreads: a stream that happened to spread less was not settled by roots.
 */
function replayOf(
	objective: Ws6TerminalObjective,
	production: ReadonlyMap<string, Stream>,
	replay: ReadonlyMap<string, Stream>,
): Settled | { readonly refusal: string } {
	const before = momentsOf(production, objective);
	const after = momentsOf(replay, objective);
	if (!before || !after) return { refusal: 'replay-slots-incomplete' };
	const slots = Array.from({ length: slotCount(objective) }, (_, slot) => slot);
	const variance = slots.map(() => 0);
	let relevant = false;
	for (const [name, own] of before) {
		const [first, second] = [production.get(name)!, replay.get(name)!];
		const more = grew(first, second);
		for (const slot of slots) {
			const again = after.get(name)![slot]!;
			if (own[slot]!.variance > 0) {
				const key = slotKey(objective.objectiveId, slot);
				if (sameNumbers(first.slots.get(key)!, second.slots.get(key)!))
					return { refusal: 'replay-shares-streams' };
				relevant ||= more;
			}
			variance[slot]! += more ? again.variance : Math.max(own[slot]!.variance, again.variance);
		}
	}
	if (unsupportedObjective(objective, production, () => false))
		return { refusal: 'production-support-invalid' };
	const unsupported = unsupportedObjective(
		objective,
		replay,
		(name, key) => contributes(production.get(name)!, key) || contributes(replay.get(name)!, key),
	);
	if (unsupported) return { refusal: `replay-${unsupported}` };
	if (!relevant) return { refusal: 'replay-adds-no-relevant-roots' };
	return { moments: slots.map((slot) => combined(after, slot)), variance };
}

/** Why the replay says nothing of each objective of production, by stable ID; `null` where it does. */
export function ws6ReplayAdmission(
	production: Ws6TerminalReplicates,
	replay: Ws6TerminalReplicates,
): ReadonlyMap<string, string | null> {
	const refusal = ws6ReplayRefusal(production, replay);
	const before = streamsOf(production);
	const after = streamsOf(replay);
	const shared = sharedObjectives(production, replay);
	return new Map(
		production.targets.objectives.map((objective) => {
			const id = objective.objectiveId;
			if (refusal || 'refusal' in before || 'refusal' in after) return [id, refusal];
			if (!shared.has(id)) return [id, 'replay-objective-differs'];
			const found = replayOf(objective, before.streams, after.streams);
			return [id, 'refusal' in found ? found.refusal : null];
		}),
	);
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
	const own = streamsOf(production);
	if ('refusal' in own) return out;
	const again = replay && !ws6ReplayRefusal(production, replay) ? streamsOf(replay) : null;
	const shared = again && sharedObjectives(production, replay!);
	const limits = targetsOf(production);
	for (const [index, objective] of production.targets.objectives.entries()) {
		const target = limits[index]!;
		const id = objective.objectiveId;
		const moments = momentsOf(own.streams, objective);
		if (!moments) continue;
		const slots = Array.from({ length: slotCount(objective) }, (_, slot) =>
			combined(moments, slot),
		);
		const se = Math.sqrt(Math.max(...slots.map(({ variance }) => variance)));
		if (!(target > 0) || se <= target) continue;
		const diagnostics: Ws6ObjectiveDiagnostics = {};
		const apart = (a: SlotMoment, b: SlotMoment): number | null => {
			const gap = Math.abs(a.mean - b.mean);
			return gap > WS6_REPLAY_DISAGREEMENT_SE * Math.sqrt(a.variance + b.variance) ? gap : null;
		};
		const found =
			again && 'streams' in again && shared?.has(id)
				? replayOf(objective, own.streams, again.streams)
				: null;
		const second = found && 'moments' in found ? found : null;
		const reference = references?.get(id);
		if (
			reference &&
			production.physicalKey &&
			reference.physicalKey === production.physicalKey &&
			slots[reference.slot]
		) {
			const against = { mean: reference.mean, variance: reference.standardError ** 2 };
			// A solve that saw too little of its light is far from the truth by that alone.
			const seen = !unsupportedObjective(objective, own.streams, (name, key) =>
				contributes(own.streams.get(name)!, key),
			);
			const gaps = [seen ? slots[reference.slot] : undefined, second?.moments[reference.slot]]
				.map((moment) => moment && apart(moment, against))
				.filter((gap): gap is number => typeof gap === 'number');
			if (gaps.length > 0) diagnostics.bias = Math.max(...gaps);
		}
		if (second) {
			const settled = Math.sqrt(Math.max(...second.variance));
			const agrees = slots.every((moment, slot) => apart(moment, second.moments[slot]!) === null);
			if (settled <= target && agrees && diagnostics.bias === undefined)
				diagnostics.variance = se - settled;
		}
		if (Object.keys(diagnostics).length > 0) out.set(id, diagnostics);
	}
	return out;
}
