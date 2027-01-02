/**
 * G4 Stage 6b WS6-correct · terminal accuracy checks.
 *
 * The validation pilot freezes every linear objective's scale before any
 * production root is drawn. At the final seal the production replicates are
 * projected jointly onto the same regions and their linear standard error is
 * compared with that frozen target; each required caster repeats the sparse
 * screen on its production root sums. Both change the published label only.
 */
import type { Ws6FieldNoise } from './ws6-field-noise';
import { freezeContract } from './contract';
import { WS6_REPLICATE_COUNT, type Ws6RegionKind } from './ws6-allocation';
import { ValueHasher } from './value-hasher';
import { drainSteps } from '../optics/cooperative';

export const WS6_SPARSE_POSITIVE_ROOT_MINIMUM = 32;
export const WS6_SPARSE_MAX_ROOT_FRACTION = 0.01;

/**
 * Relative RMS noise of the reconstructed field that a solve is held to, and at which more roots stop
 * paying. How much of the raw noise reconstruction leaves depends on the radius, so it is predicted per
 * source.
 */
export const WS6_FIELD_NOISE_TARGET = 0.05;

export type Ws6SparseReplicateSums = {
	positiveRoots: number;
	absoluteTotal: number;
	maxAbsolute: number;
};

/** The sparse screen of one replicate's caster root sums. */
export function ws6SparseReplicateVerdict(
	sums: Readonly<Ws6SparseReplicateSums>,
	replicate: number,
	/** Light of the same caster that was integrated, not traced, in the units of `absoluteTotal`. */
	integrated = 0,
	/**
	 * True ONLY when `integrated` is an exact deterministic integral with an independently bounded
	 * stochastic complement. Conditional integration with sampled variables (e.g. planar direction /
	 * wavelength draws) MUST leave this `false` so sparse residual transport retains tail treatment.
	 */
	exactDeterministic = false,
): { readonly maxFraction: number; readonly reasons: readonly string[] } {
	const { positiveRoots, maxAbsolute } = sums;
	const credit = exactDeterministic ? integrated : 0;
	const absoluteTotal = sums.absoluteTotal + credit;
	// Only an exact deterministic integral with <= 1% stochastic complement may settle sparse residuals.
	const settled =
		exactDeterministic &&
		credit > 0 &&
		sums.absoluteTotal <= WS6_SPARSE_MAX_ROOT_FRACTION * absoluteTotal;
	const maxFraction = absoluteTotal > 0 ? maxAbsolute / absoluteTotal : 1;
	const reasons: string[] = [];
	if (absoluteTotal === 0) reasons.push(`replicate-${replicate}:zero-absolute-total`);
	if (!settled && positiveRoots < WS6_SPARSE_POSITIVE_ROOT_MINIMUM)
		reasons.push(`replicate-${replicate}:fewer-than-32-positive-roots`);
	if (absoluteTotal > 0 && maxFraction > WS6_SPARSE_MAX_ROOT_FRACTION)
		reasons.push(`replicate-${replicate}:root-exceeds-1-percent`);
	return { maxFraction, reasons };
}

/** One frozen linear objective: a region's flux, or the density of its peak leaves. */
export type Ws6TerminalObjective = {
	readonly objectiveId: string;
	readonly kind: 'flux' | 'peak';
	readonly regionKind: Ws6RegionKind;
	readonly channel: number;
	/** Indices into the production mesh's leaves sorted by cell id. */
	readonly leaves: readonly number[];
	/** Covered area per leaf for peak densities; null for extensive flux. */
	readonly areasM2: readonly number[] | null;
	readonly fraction: number;
	/** Pilot absolute scale per source, in `sourceIds` order, at plan radiometry. */
	readonly scaleBySource: readonly number[];
	/** Spread of one root of each source in the pilots; absent where no pilot told it. */
	readonly varianceBySource?: readonly number[];
	readonly floorFraction: number;
	/** Chart scale per source for the local floor; zero for whole charts. Regions of a chart share it. */
	readonly floorBySource: readonly number[];
};

export type Ws6TerminalTargets = {
	readonly contract: 'g4-ws6-terminal-targets/v1';
	readonly sourceIds: readonly string[];
	readonly leafCount: number;
	readonly objectives: readonly Ws6TerminalObjective[];
	/** Casters without an analytic exclusion, per source in `sourceIds` order. */
	readonly requiredCasters: readonly (readonly string[])[];
};

/** Replicate sums of one source over every leaf, `[replicate][leaf][channel]`. */
export type Ws6ReplicateLeafSums = {
	readonly roots: readonly number[];
	readonly dimension: number;
	readonly sums: Float64Array;
};

export type Ws6CasterScreen = {
	readonly sourceId: string;
	readonly casterId: string;
	/** Too few paths say how much light it throws, if any: finding none does not prove it dark. */
	readonly sparse: boolean;
	readonly reasons: readonly string[];
	/** Receivers gathered its light themselves, so photons have none of it to show. */
	readonly gathered?: true;
	/** Geometry proves that receivers gather none. Light that mirrors send through is not covered. */
	readonly blocked?: true;
	/** Geometry proves that no light of the source reaches it, by mirrors and glass neither. */
	readonly unreachable?: true;
};

/**
 * Production evidence at plan radiometry. Per source it holds one variance of
 * the mean per objective leaf slot, so a gain-only relight can re-evaluate the
 * checks without retaining the raw store.
 */
export type Ws6TerminalEvidence = {
	readonly varianceBySource: readonly (readonly number[])[];
	/** Light that receivers gathered, per source and objective: pilots trace none of it. */
	readonly gatheredBySource?: readonly (readonly number[])[];
	/** By source, the objectives that its roots are too few to vouch for. */
	readonly unprovenBySource?: ReadonlyMap<string, ReadonlySet<string>>;
	readonly casters: readonly Ws6CasterScreen[];
	/** Of the whole field at the radiometry of this evidence. */
	readonly fieldNoise?: Ws6FieldNoise;
};

export type Ws6TerminalGroup = {
	/** `<kind>:<region kind>`. */
	readonly group: string;
	readonly objectives: number;
	readonly missed: number;
	/** Objectives with sampled spread but no positive frozen target, and those unproven. */
	readonly unsupported: number;
	/** Of the unsupported, those within target whose roots are too few to believe it. */
	readonly unproven?: number;
	readonly worstObjectiveId: string;
	readonly worstSe: number;
	readonly worstTarget: number;
};

export type Ws6TerminalReport = {
	readonly contract: 'g4-ws6-terminal-report/v1';
	readonly groups: readonly Ws6TerminalGroup[];
	readonly casters: readonly Ws6CasterScreen[];
	/** Noise of the whole field, an aim of its own. Every report tells it, or why it cannot. */
	readonly fieldNoise?: Ws6FieldNoise;
	readonly fieldNoiseUnresolved?: Ws6FieldNoiseUnresolved;
};

/**
 * `relit-sources-reweighed`: the noise was measured of all sources together, and their gains have
 * changed against each other since, so nobody knows it for this light. `unmeasured`: there is no
 * measurement of it, or none that is sound. Either way it is neither met nor missed, and stays open.
 */
export type Ws6FieldNoiseUnresolved = 'relit-sources-reweighed' | 'unmeasured';

/** Leaf slots of an objective: one region sum, or one density per peak leaf. */
function slotCount(objective: Ws6TerminalObjective): number {
	return objective.kind === 'peak' ? objective.leaves.length : 1;
}

/**
 * Terminal targets as they travel in a plan. A demanding scene freezes thousands of objectives
 * with a leaf list each, and the plan crosses the worker boundary at every milestone: nested
 * arrays cost tens of milliseconds to copy each time, bytes cost almost nothing. They are also no
 * part of the 4 GB that all JavaScript objects of a page and its workers share: as text, the copies
 * on the way would take a quarter of that in the largest World.
 */
export type Ws6SealedTerminalTargets = {
	readonly contract: 'g4-ws6-sealed-terminal-targets/v5';
	/** Digest of every section in order; binds the targets to the plan key. */
	readonly digest: string;
	/**
	 * Six sections: numbers of each objective, floors by source, areas of peak leaves, leaf lists, where
	 * each list ends, and JSON of the header and the names. Objectives with the same leaves share one
	 * list, and so do those with the same floors.
	 */
	readonly bytes: Uint8Array;
	/** Where each of them ends. */
	readonly ends: Uint32Array;
};

/** Objectives sealed or opened between two pauses. */
const SEAL_STEP_OBJECTIVES = 256;
/** Words hashed or copied between two pauses. */
const SEAL_STEP_WORDS = 65_536;
/** Names written, and characters of names read, between two. */
const TEXT_STEP_NAMES = 4096;
const TEXT_STEP_CHARS = 262_144;
const IDS_OPEN = ',"objectiveIds":[';
/** Kind, name of the region kind, channel, the two fractions, the leaf list and the floors. */
const ROW_HEAD = 7;

type SealedText = {
	readonly header: TargetsHeader;
	readonly objectiveIds: readonly string[];
	readonly regionKinds: readonly Ws6RegionKind[];
};

type TargetsHeader = Omit<Ws6TerminalTargets, 'objectives'>;

function validHeader(header: TargetsHeader): boolean {
	const sources = header?.sourceIds?.length ?? 0;
	return (
		header?.contract === 'g4-ws6-terminal-targets/v1' &&
		sources > 0 &&
		header.requiredCasters.length === sources
	);
}

const validLeaves = (leaves: readonly number[], count: number) =>
	leaves.every((leaf) => Number.isInteger(leaf) && leaf >= 0 && leaf < count);

/** Everything but the leaves, which many objectives share. */
function validObjective(o: Ws6TerminalObjective, header: TargetsHeader): boolean {
	const nonnegative = (value: number) => Number.isFinite(value) && value >= 0;
	const sources = header.sourceIds.length;
	return (
		o.leaves.length > 0 &&
		Number.isInteger(o.channel) &&
		o.channel >= 0 &&
		nonnegative(o.fraction) &&
		nonnegative(o.floorFraction) &&
		o.scaleBySource.length === sources &&
		o.scaleBySource.every(nonnegative) &&
		o.floorBySource.length === sources &&
		o.floorBySource.every(nonnegative) &&
		(!o.varianceBySource ||
			(o.varianceBySource.length === sources && o.varianceBySource.every(nonnegative))) &&
		(o.kind === 'peak'
			? o.areasM2?.length === o.leaves.length && o.areasM2.every((area) => area > 0)
			: o.areasM2 === null)
	);
}

/** What the seal of these bytes is. */
function* sealDigestSteps(own: Uint8Array, ends: Uint32Array): Generator<void, string, void> {
	// A message may hand the bytes on as a view that starts anywhere.
	const bytes = own.byteOffset % 4 === 0 ? own : own.slice();
	const hasher = new ValueHasher();
	hasher.text('g4-ws6-sealed-terminal-targets/v5');
	hasher.uints(ends);
	for (let at = 0; at < bytes.length; at += 4 * SEAL_STEP_WORDS) {
		yield;
		const words = Math.min(SEAL_STEP_WORDS, (bytes.length - at) / 4);
		hasher.uints(new Uint32Array(bytes.buffer, bytes.byteOffset + at, words));
	}
	return hasher.digest();
}

/** `JSON.stringify` of a `SealedText` in bytes. A World names a hundred thousand objectives. */
function* sealedTextSteps(
	header: TargetsHeader,
	objectives: readonly Ws6TerminalObjective[],
	regionKinds: readonly Ws6RegionKind[],
): Generator<void, Uint8Array, void> {
	const encoder = new TextEncoder();
	const parts = [encoder.encode(`${JSON.stringify({ header }).slice(0, -1)}${IDS_OPEN}`)];
	for (let at = 0; at < objectives.length; at += TEXT_STEP_NAMES) {
		yield;
		const names = objectives.slice(at, at + TEXT_STEP_NAMES).map(({ objectiveId }) => objectiveId);
		parts.push(encoder.encode(`${at ? ',' : ''}${JSON.stringify(names).slice(1, -1)}`));
	}
	parts.push(encoder.encode(`],${JSON.stringify({ regionKinds }).slice(1)}`));
	yield;
	const text = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
	let at = 0;
	for (const part of parts) {
		text.set(part, at);
		at += part.length;
	}
	return text;
}

/** `JSON.parse` of a `SealedText`. */
function* openTextSteps(text: string): Generator<void, SealedText, void> {
	// The header comes first and the kinds last, and no string of theirs holds an unescaped quote.
	const from = text.indexOf(IDS_OPEN);
	const until = text.lastIndexOf('],"regionKinds":');
	if (from < 0 || until < from) return JSON.parse(text) as SealedText;
	const start = from + IDS_OPEN.length;
	const objectiveIds: string[] = [];
	for (let at = start; at < until; ) {
		yield;
		let end = at + TEXT_STEP_CHARS;
		// A quote after none of these three ends a name, so the comma after it is between two.
		do end = text.indexOf('","', end);
		while (end >= 0 && '\\,['.includes(text[end++ - 1]!));
		if (end < 0 || end > until) end = until;
		for (const name of JSON.parse(`[${text.slice(at, end)}]`) as string[]) objectiveIds.push(name);
		at = end + 1;
	}
	const rest = JSON.parse(`${text.slice(0, start)}${text.slice(until)}`) as SealedText;
	return { ...rest, objectiveIds };
}

/** Seal targets for a plan in small steps; `null` when any scale, area or leaf is invalid. */
export function* sealWs6TerminalTargetsSteps(
	targets: Ws6TerminalTargets,
): Generator<void, Ws6SealedTerminalTargets | null, void> {
	const { objectives, ...header } = targets;
	if (!validHeader(header)) return null;
	const sources = header.sourceIds.length;
	const stride = ROW_HEAD + 2 * sources;
	const rows = new Float64Array(stride * objectives.length);
	const floors = new Map<readonly number[], number>();
	const regionKinds: Ws6RegionKind[] = [];
	const lists = new Map<readonly number[], number>();
	const listEnds: number[] = [];
	const areas: number[] = [];
	let entries = 0;
	for (const [i, objective] of objectives.entries()) {
		if (i % SEAL_STEP_OBJECTIVES === 0) yield;
		if (!validObjective(objective, header)) return null;
		let list = lists.get(objective.leaves);
		if (list === undefined) {
			if (!validLeaves(objective.leaves, header.leafCount)) return null;
			list = lists.size;
			lists.set(objective.leaves, list);
			listEnds.push((entries += objective.leaves.length));
		}
		let region = regionKinds.indexOf(objective.regionKind);
		if (region < 0) region = regionKinds.push(objective.regionKind) - 1;
		const at = i * stride;
		rows[at] = objective.kind === 'peak' ? 1 : 0;
		rows[at + 1] = region;
		rows[at + 2] = objective.channel;
		rows[at + 3] = objective.fraction;
		rows[at + 4] = objective.floorFraction;
		rows[at + 5] = list;
		rows.set(objective.scaleBySource, at + ROW_HEAD);
		// NaN where the pilots said nothing of the spread.
		for (let s = 0; s < sources; s++)
			rows[at + ROW_HEAD + sources + s] = objective.varianceBySource?.[s] ?? Number.NaN;
		let floor = floors.get(objective.floorBySource);
		if (floor === undefined) floors.set(objective.floorBySource, (floor = floors.size));
		rows[at + 6] = floor;
		for (const area of objective.areasM2 ?? []) areas.push(area);
	}
	yield;
	const text = yield* sealedTextSteps(header, objectives, regionKinds);
	const sizes = [
		rows.byteLength,
		8 * sources * floors.size,
		8 * areas.length,
		4 * entries,
		4 * listEnds.length,
		text.length,
	];
	let size = 0;
	const ends = Uint32Array.from(sizes, (own) => (size += own));
	// Whole words, so that the text is hashed as such with the rest.
	const bytes = new Uint8Array(4 * Math.ceil(size / 4));
	yield;
	bytes.set(new Uint8Array(rows.buffer), 0);
	const floorRows = new Float64Array(bytes.buffer, ends[0]!, sources * floors.size);
	for (const [own, i] of floors) floorRows.set(own, sources * i);
	new Float64Array(bytes.buffer, ends[1]!, areas.length).set(areas);
	const leaves = new Uint32Array(bytes.buffer, ends[2]!, entries);
	let put = 0;
	for (const list of lists.keys()) {
		leaves.set(list, put);
		put += list.length;
		if (put % SEAL_STEP_WORDS < list.length) yield;
	}
	new Uint32Array(bytes.buffer, ends[3]!, listEnds.length).set(listEnds);
	bytes.set(text, ends[4]!);
	const digest = yield* sealDigestSteps(bytes, ends);
	return Object.freeze({
		contract: 'g4-ws6-sealed-terminal-targets/v5' as const,
		digest,
		bytes,
		ends,
	});
}

/** Read sealed targets back in small steps. */
export function* openWs6TerminalTargetsSteps(
	sealed: Ws6SealedTerminalTargets,
): Generator<void, Ws6TerminalTargets, void> {
	const { ends } = sealed;
	// A message may hand the bytes on as a view that starts anywhere.
	const bytes = sealed.bytes.byteOffset % 8 === 0 ? sealed.bytes : sealed.bytes.slice();
	const [rowsEnd, floorsEnd, areasEnd, leavesEnd, listsEnd, textEnd] = ends as unknown as number[];
	const { header, objectiveIds, regionKinds } = yield* openTextSteps(
		new TextDecoder().decode(bytes.subarray(listsEnd, textEnd)),
	);
	const { buffer, byteOffset } = bytes;
	const rows = new Float64Array(buffer, byteOffset, rowsEnd! / 8);
	const floorRows = new Float64Array(buffer, byteOffset + rowsEnd!, (floorsEnd! - rowsEnd!) / 8);
	const areas = new Float64Array(buffer, byteOffset + floorsEnd!, (areasEnd! - floorsEnd!) / 8);
	const leaves = new Uint32Array(buffer, byteOffset + areasEnd!, (leavesEnd! - areasEnd!) / 4);
	const listEnds = new Uint32Array(buffer, byteOffset + leavesEnd!, (listsEnd! - leavesEnd!) / 4);
	yield;
	const lists: (readonly number[])[] = [];
	for (const [i, end] of listEnds.entries()) {
		if (i % SEAL_STEP_OBJECTIVES === 0) yield;
		lists.push(Array.from(leaves.subarray(i === 0 ? 0 : listEnds[i - 1]!, end)));
	}
	const sources = header.sourceIds.length;
	const stride = ROW_HEAD + 2 * sources;
	const floors: (readonly number[])[] = [];
	for (let at = 0; at < floorRows.length; at += sources)
		floors.push(Array.from(floorRows.subarray(at, at + sources)));
	const objectives: Ws6TerminalObjective[] = [];
	let area = 0;
	for (const [i, objectiveId] of objectiveIds.entries()) {
		if (i % SEAL_STEP_OBJECTIVES === 0) yield;
		const at = i * stride;
		const own = lists[rows[at + 5]!]!;
		const peak = rows[at] === 1;
		const scale: number[] = [];
		for (let s = at + ROW_HEAD; s < at + ROW_HEAD + sources; s++) scale.push(rows[s]!);
		const variance = Array.from(rows.subarray(at + ROW_HEAD + sources, at + stride));
		objectives.push({
			objectiveId,
			kind: peak ? 'peak' : 'flux',
			regionKind: regionKinds[rows[at + 1]!]!,
			channel: rows[at + 2]!,
			leaves: own,
			areasM2: peak ? Array.from(areas.subarray(area, (area += own.length))) : null,
			fraction: rows[at + 3]!,
			scaleBySource: scale,
			...(variance.every(Number.isFinite) ? { varianceBySource: variance } : {}),
			floorFraction: rows[at + 4]!,
			floorBySource: floors[rows[at + 6]!]!,
		});
	}
	return { ...header, objectives };
}

/** The same targets in bytes that nobody else holds: a check of them holds for as long as they are kept. */
export const ownWs6SealedTerminalTargets = (
	sealed: Ws6SealedTerminalTargets,
): Ws6SealedTerminalTargets =>
	Object.freeze({
		contract: sealed.contract,
		digest: sealed.digest,
		bytes: new Uint8Array(sealed.bytes),
		ends: new Uint32Array(sealed.ends),
	});

/** Whether the bytes of a sealed target set are those that were sealed, in small steps. */
export function* intactWs6SealedTerminalTargetsSteps(
	sealed: Ws6SealedTerminalTargets,
): Generator<void, boolean, void> {
	return (yield* sealDigestSteps(sealed.bytes, sealed.ends)) === sealed.digest;
}

/** The sources of a sealed target set, without opening the rest; `null` when it names none. */
export function ws6SealedTargetSources(sealed: Ws6SealedTerminalTargets): readonly string[] | null {
	const all = sealed.bytes.subarray(sealed.ends[4], sealed.ends[5]);
	// The header comes first, and no string of it holds an unescaped quote. Megabytes of names follow it.
	let text = '';
	let end = -1;
	for (let size = 1 << 14; end < 0; size *= 4) {
		text = new TextDecoder().decode(all.subarray(0, size));
		end = text.indexOf(',"objectiveIds":');
		if (size >= all.length) break;
	}
	if (end < 0) return null;
	try {
		const { header } = JSON.parse(`${text.slice(0, end)}}`) as Pick<SealedText, 'header'>;
		return validHeader(header) ? header.sourceIds : null;
	} catch {
		return null;
	}
}

/**
 * Whether a value received with a plan has the form of a sealed target set. What it says is vouched for
 * by `intactWs6SealedTerminalTargetsSteps`.
 */
export function validWs6SealedTerminalTargets(sealed: Ws6SealedTerminalTargets): boolean {
	return (
		sealed?.contract === 'g4-ws6-sealed-terminal-targets/v5' &&
		typeof sealed.digest === 'string' &&
		sealed.digest.length > 0 &&
		sealed.bytes instanceof Uint8Array &&
		sealed.ends instanceof Uint32Array &&
		sealed.ends.length === 6 &&
		sealed.ends.every((end, i) => end >= (sealed.ends[i - 1] ?? 0)) &&
		sealed.ends.subarray(0, 3).every((end) => end % 8 === 0) &&
		4 * Math.ceil(sealed.ends[5]! / 4) === sealed.bytes.length
	);
}

/** Rescale the frozen pilot scales for a gain-only change of radiometry. */
export function scaleWs6TerminalTargets(
	targets: Ws6TerminalTargets,
	gains: Readonly<Record<string, number>>,
): Ws6TerminalTargets {
	const factors = targets.sourceIds.map((id) => gains[id] ?? 1);
	if (factors.every((factor) => factor === 1)) return targets;
	const scale = (values: readonly number[]) => values.map((value, i) => value * factors[i]!);
	const floors = new Map<readonly number[], readonly number[]>();
	const floorOf = (own: readonly number[]) => {
		if (!floors.has(own)) floors.set(own, scale(own));
		return floors.get(own)!;
	};
	return {
		...targets,
		objectives: targets.objectives.map((o) => ({
			...o,
			scaleBySource: scale(o.scaleBySource),
			...(o.varianceBySource
				? { varianceBySource: o.varianceBySource.map((value, i) => value * factors[i]! ** 2) }
				: {}),
			floorBySource: floorOf(o.floorBySource),
		})),
	};
}

/** Leaf reads between two pause points of the variance pass. */
const TERMINAL_VARIANCE_STEP_READS = 16_384;

/** Per-source variance of the production mean on every objective slot. */
export function measureWs6TerminalVariance(
	targets: Ws6TerminalTargets,
	source: Ws6ReplicateLeafSums,
): readonly number[] | null {
	const steps = ws6TerminalVarianceSteps(targets, source);
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
	}
}

/** `measureWs6TerminalVariance` with pause points; pausing never changes the result. */
export function* ws6TerminalVarianceSteps(
	targets: Ws6TerminalTargets,
	source: Ws6ReplicateLeafSums,
): Generator<undefined, readonly number[] | null, undefined> {
	const moments = yield* ws6TerminalMomentsSteps(targets, source);
	return moments?.variance ?? null;
}

/** The variance of the mean on every slot, and the size of the mean on every objective. */
export function* ws6TerminalMomentsSteps(
	targets: Ws6TerminalTargets,
	source: Ws6ReplicateLeafSums,
): Generator<
	undefined,
	{
		readonly variance: readonly number[];
		readonly scale: readonly number[];
	} | null,
	undefined
> {
	let reads = 0;
	const replicates = source.roots.length;
	const { sums, dimension } = source;
	if (replicates < 2 || sums.length !== replicates * targets.leafCount * dimension) return null;
	if (source.roots.some((roots) => roots !== source.roots[0] || !(roots > 0))) return null;
	const stride = targets.leafCount * dimension;
	const means = new Float64Array(replicates);
	const out: number[] = [];
	const scale: number[] = [];
	let mean = 0;
	const spread = (): number => {
		mean = 0;
		for (const value of means) mean += value / replicates;
		let squares = 0;
		for (const value of means) squares += (value - mean) ** 2;
		return squares / (replicates * (replicates - 1));
	};
	for (const objective of targets.objectives) {
		if (objective.channel >= dimension) return null;
		const slots = slotCount(objective);
		let size = 0;
		for (let slot = 0; slot < slots; slot++) {
			reads += replicates * (objective.kind === 'peak' ? 1 : objective.leaves.length);
			if (reads >= TERMINAL_VARIANCE_STEP_READS) {
				reads = 0;
				yield undefined;
			}
			const perArea = objective.areasM2 ? 1 / objective.areasM2[slot]! : 1;
			for (let r = 0; r < replicates; r++) {
				let sum = 0;
				if (objective.kind === 'peak')
					sum = sums[r * stride + objective.leaves[slot]! * dimension + objective.channel]!;
				else
					for (const leaf of objective.leaves)
						sum += sums[r * stride + leaf * dimension + objective.channel]!;
				means[r] = (sum * perArea) / source.roots[r]!;
			}
			const variance = spread();
			if (!Number.isFinite(variance)) return null;
			out.push(variance);
			size = Math.max(size, Math.abs(mean));
		}
		scale.push(size);
	}
	return { variance: out, scale };
}

/**
 * Compare the combined linear standard error of every frozen objective with
 * its target. Sources are independent, so gain-squared variances add.
 */
export function* evaluateWs6TerminalChecksSteps(
	targets: Ws6TerminalTargets,
	evidence: Ws6TerminalEvidence,
	/** Current gains relative to the radiometry of `evidence`; `targets` are already current. */
	gains: Readonly<Record<string, number>> = {},
): Generator<void, Ws6TerminalReport, void> {
	const squared = targets.sourceIds.map((id) => (gains[id] ?? 1) ** 2);
	const groups = new Map<
		string,
		{ -readonly [K in keyof Ws6TerminalGroup]: Ws6TerminalGroup[K] } & {
			worstRatio: number;
		}
	>();
	const gatheredLight = (objective: number) =>
		(evidence.gatheredBySource ?? []).reduce(
			(sum, scales, s) => sum + (gains[targets.sourceIds[s]!] ?? 1) * (scales[objective] ?? 0),
			0,
		);
	let slotBase = 0;
	for (const [index, objective] of targets.objectives.entries()) {
		if (index % SEAL_STEP_OBJECTIVES === SEAL_STEP_OBJECTIVES - 1) yield;
		const slots = slotCount(objective);
		let variance = 0;
		for (let slot = 0; slot < slots; slot++) {
			let combined = 0;
			for (let s = 0; s < squared.length; s++)
				combined += squared[s]! * evidence.varianceBySource[s]![slotBase + slot]!;
			variance = Math.max(variance, combined);
		}
		slotBase += slots;
		const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
		const target = Math.max(
			objective.fraction * (total(objective.scaleBySource) + gatheredLight(index)),
			objective.floorFraction * total(objective.floorBySource),
		);
		const se = Math.sqrt(variance);
		const name = `${objective.kind}:${objective.regionKind}`;
		let group = groups.get(name);
		if (!group) {
			group = {
				group: name,
				objectives: 0,
				missed: 0,
				unsupported: 0,
				worstObjectiveId: '',
				worstSe: 0,
				worstTarget: 0,
				worstRatio: -1,
			};
			groups.set(name, group);
		}
		group.objectives += 1;
		const unproven = ws6Unproven(evidence, gains, objective.objectiveId);
		// Nothing landed here in the pilot or in production.
		if (target === 0 && se === 0 && !unproven) continue;
		if (target === 0) group.unsupported += 1;
		else if (se > target) group.missed += 1;
		else if (unproven) {
			group.unsupported += 1;
			group.unproven = (group.unproven ?? 0) + 1;
		}
		const ratio = target === 0 ? Number.POSITIVE_INFINITY : se / target;
		if (ratio > group.worstRatio) {
			group.worstRatio = ratio;
			group.worstObjectiveId = objective.objectiveId;
			group.worstSe = se;
			group.worstTarget = target;
		}
	}
	return freezeContract({
		contract: 'g4-ws6-terminal-report/v1' as const,
		groups: [...groups.values()]
			.sort((a, b) => (a.group < b.group ? -1 : 1))
			.map(({ worstRatio: _worstRatio, ...group }) => group),
		casters: evidence.casters,
		...fieldNoiseUnder(evidence.fieldNoise, squared),
	});
}

export const evaluateWs6TerminalChecks = (
	...given: Parameters<typeof evaluateWs6TerminalChecksSteps>
): Ws6TerminalReport => drainSteps(evaluateWs6TerminalChecksSteps(...given));

/** Whether a source that still shines cannot vouch for the objective by its roots. */
export const ws6Unproven = (
	{ unprovenBySource }: Ws6TerminalEvidence,
	gains: Readonly<Record<string, number>>,
	objectiveId: string,
): boolean => {
	for (const [sourceId, unproven] of unprovenBySource ?? [])
		if ((gains[sourceId] ?? 1) > 0 && unproven.has(objectiveId)) return true;
	return false;
};

/** Whether this is a measurement of the noise of the field that can be held to its target. */
export const validWs6FieldNoise = (noise: Ws6FieldNoise | undefined): noise is Ws6FieldNoise =>
	!!noise &&
	Number.isFinite(noise.relativeRms) &&
	noise.relativeRms >= 0 &&
	noise.target === WS6_FIELD_NOISE_TARGET &&
	noise.met === noise.relativeRms <= WS6_FIELD_NOISE_TARGET &&
	// Eight replicates have seven contrasts between them; any other number is of another measurement.
	noise.contrasts === WS6_REPLICATE_COUNT - 1;

/** The noise is relative, so one gain for all sources keeps it. Others weigh them anew. */
function fieldNoiseUnder(
	noise: Ws6FieldNoise | undefined,
	squaredGains: readonly number[],
): Pick<Ws6TerminalReport, 'fieldNoise' | 'fieldNoiseUnresolved'> {
	if (!validWs6FieldNoise(noise)) return { fieldNoiseUnresolved: 'unmeasured' };
	const [first = 1] = squaredGains;
	return first > 0 && squaredGains.every((gain) => gain === first)
		? { fieldNoise: noise }
		: { fieldNoiseUnresolved: 'relit-sources-reweighed' };
}

/** Target, error and scored slot of every objective, by the equations of the gate. */
export type Ws6ObjectiveNumbers = {
	readonly target: Float64Array;
	readonly se: Float64Array;
	/** Slot with the widest spread, counted over the slots of all objectives. */
	readonly slot: Uint32Array;
};

/** Objectives told of between two pauses. */
const NUMBERS_STEP = 512;

export function* ws6ObjectiveNumbersSteps(
	targets: Ws6TerminalTargets,
	evidence: Ws6TerminalEvidence,
	/** As for `evaluateWs6TerminalChecks`: `targets` are already current. */
	gains: Readonly<Record<string, number>> = {},
): Generator<void, Ws6ObjectiveNumbers, void> {
	const own = targets.sourceIds.map((id) => gains[id] ?? 1);
	const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
	const count = targets.objectives.length;
	const out = {
		target: new Float64Array(count),
		se: new Float64Array(count),
		slot: new Uint32Array(count),
	};
	let at = 0;
	for (const [index, objective] of targets.objectives.entries()) {
		if (index % NUMBERS_STEP === NUMBERS_STEP - 1) yield;
		let variance = 0;
		out.slot[index] = at;
		for (const end = at + slotCount(objective); at < end; at++) {
			let combined = 0;
			for (let s = 0; s < own.length; s++)
				combined += own[s]! ** 2 * evidence.varianceBySource[s]![at]!;
			if (combined > variance) {
				variance = combined;
				out.slot[index] = at;
			}
		}
		let gathered = 0;
		for (const [s, scales] of (evidence.gatheredBySource ?? []).entries())
			gathered += own[s]! * (scales[index] ?? 0);
		out.target[index] = Math.max(
			objective.fraction * (total(objective.scaleBySource) + gathered),
			objective.floorFraction * total(objective.floorBySource),
		);
		out.se[index] = Math.sqrt(variance);
	}
	return out;
}

export const ws6ObjectiveNumbers = (
	...input: Parameters<typeof ws6ObjectiveNumbersSteps>
): Ws6ObjectiveNumbers => drainSteps(ws6ObjectiveNumbersSteps(...input));

/** Streaming sparse-screen tallies of one source's casters over production roots. */
export class Ws6CasterScreenTally {
	private readonly byCaster = new Map<string, Ws6SparseReplicateSums[]>();
	/** The same by what a path aimed at: a glass behind a pane never comes first. */
	private readonly byAim = new Map<string, Ws6SparseReplicateSums[]>();

	constructor(private readonly replicates: number) {}

	add(casterId: string, replicate: number, rootSum: number, aimedAt?: string): void {
		if (!(rootSum > 0)) return;
		this.count(this.byCaster, casterId, replicate, rootSum);
		if (aimedAt !== undefined) this.count(this.byAim, aimedAt, replicate, rootSum);
	}

	/** Merge pre-aggregated per-replicate root statistics (preserving positiveRoots, absoluteTotal, maxAbsolute). */
	mergeCaster(casterId: string, replicate: number, entry: Ws6SparseReplicateSums): void {
		if (!(entry.positiveRoots > 0) || !(entry.absoluteTotal > 0)) return;
		this.mergeInto(this.byCaster, casterId, replicate, entry);
	}

	/** Merge pre-aggregated per-replicate aimed-box root statistics. */
	mergeAim(aimedAt: string, replicate: number, entry: Ws6SparseReplicateSums): void {
		if (!(entry.positiveRoots > 0) || !(entry.absoluteTotal > 0)) return;
		this.mergeInto(this.byAim, aimedAt, replicate, entry);
	}

	private mergeInto(
		tallies: Map<string, Ws6SparseReplicateSums[]>,
		id: string,
		replicate: number,
		incoming: Ws6SparseReplicateSums,
	): void {
		let entries = tallies.get(id);
		if (!entries) {
			entries = Array.from({ length: this.replicates }, () => ({
				positiveRoots: 0,
				absoluteTotal: 0,
				maxAbsolute: 0,
			}));
			tallies.set(id, entries);
		}
		const entry = entries[replicate]!;
		entry.positiveRoots += incoming.positiveRoots;
		entry.absoluteTotal += incoming.absoluteTotal;
		entry.maxAbsolute = Math.max(entry.maxAbsolute, incoming.maxAbsolute);
	}

	private count(
		tallies: Map<string, Ws6SparseReplicateSums[]>,
		id: string,
		replicate: number,
		rootSum: number,
	): void {
		let entries = tallies.get(id);
		if (!entries) {
			entries = Array.from({ length: this.replicates }, () => ({
				positiveRoots: 0,
				absoluteTotal: 0,
				maxAbsolute: 0,
			}));
			tallies.set(id, entries);
		}
		const entry = entries[replicate]!;
		entry.positiveRoots += 1;
		entry.absoluteTotal += rootSum;
		entry.maxAbsolute = Math.max(entry.maxAbsolute, rootSum);
	}

	/** `integrated` is light that no photon carries, and `roots` what turns it into sums of roots. */
	screen(
		sourceId: string,
		requiredCasters: readonly string[],
		integrated?: Ws6IntegratedCasters | null,
		roots: readonly number[] = [],
	): Ws6CasterScreen[] {
		return requiredCasters.map((casterId) => {
			// Require actual physical caster attribution (`byCaster`) or exact deterministic
			// integration (`integrated.exact === true`); proposal aims (`byAim`) and sampled
			// conditional integration never suppress sparse tail treatment on stochastic residuals.
			const met = this.byCaster.get(casterId);
			const exact = integrated?.exact === true;
			const exactFlux = exact
				? (integrated.met.get(casterId) ?? integrated.aimed.get(casterId))
				: undefined;
			return screenOf(
				sourceId,
				casterId,
				met,
				exactFlux?.map((flux, r) => flux * (roots[r] ?? 0)),
				exact,
			);
		});
	}
}

/** Mean absolute light of each caster per replicate: of what was met first, and of what lay behind it. */
export type Ws6IntegratedCasters = {
	readonly met: ReadonlyMap<string, readonly number[]>;
	readonly aimed: ReadonlyMap<string, readonly number[]>;
	/** True only for exact deterministic integrals with an independently bounded complement. */
	readonly exact?: boolean;
};

const NO_ROOTS: Ws6SparseReplicateSums = {
	positiveRoots: 0,
	absoluteTotal: 0,
	maxAbsolute: 0,
};

function screenOf(
	sourceId: string,
	casterId: string,
	entries: readonly Ws6SparseReplicateSums[] | undefined,
	integrated?: readonly number[],
	exactDeterministic = false,
): Ws6CasterScreen {
	const judged = entries ?? (exactDeterministic ? integrated?.map(() => NO_ROOTS) : undefined);
	const reasons = judged
		? judged.flatMap(
				(entry, r) =>
					ws6SparseReplicateVerdict(entry, r, integrated?.[r], exactDeterministic).reasons,
			)
		: ['unobserved-caster'];
	return { sourceId, casterId, sparse: reasons.length > 0, reasons };
}

/**
 * Sheets whose light the receivers gather. Each sheet is judged strictly by its own physical
 * per-sheet evidence; sheets without recorded evidence remain explicitly unresolved and never
 * borrow another sheet's deposits.
 */
export const screenGatheredSheets = (
	sourceId: string,
	sheets: readonly string[],
	evidenceBySheet: ReadonlyMap<string, readonly Ws6SparseReplicateSums[]> | undefined,
	/** Sheets that part of the gather did not watch: what is known of them is not all there is. */
	unwatched?: ReadonlySet<string>,
): Ws6CasterScreen[] =>
	sheets.map((casterId) => {
		if (unwatched?.has(casterId))
			return {
				sourceId,
				casterId,
				sparse: true,
				reasons: ['incomplete-sheet-evidence'],
				gathered: true as const,
			};
		const entries = evidenceBySheet?.get(casterId);
		const anyObserved = entries?.some((e) => e.positiveRoots > 0 || e.absoluteTotal > 0) ?? false;
		return {
			...screenOf(sourceId, casterId, anyObserved ? entries : undefined),
			gathered: true as const,
		};
	});
