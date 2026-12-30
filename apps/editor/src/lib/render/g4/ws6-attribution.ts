/**
 * G4 · CP3C.2 ownership attribution and mean-substitution evidence.
 *
 * Pure accounting over production replicate values per source and technique.
 * It reproduces the terminal gate's independent-stream SE, then reports the
 * joint within-replicate covariance and the effect of replacing each
 * technique's centred replicate values with its own mean. Surviving variance
 * is attributed to the streams that were not substituted. Targets are never
 * changed by an arm; zero-target support obligations remain separate.
 */
import { WS6_REPLICATE_COUNT } from './ws6-allocation';
import type {
	Ws6ReplicateLeafSums,
	Ws6TerminalObjective,
	Ws6TerminalTargets,
} from './ws6-terminal-checks';

export type Ws6AttributionTechnique = 'forward' | 'gather' | 'planar';

export const WS6_ATTRIBUTION_TECHNIQUES: readonly Ws6AttributionTechnique[] = [
	'forward',
	'gather',
	'planar',
];

export type Ws6ObjectiveSlotValues = {
	readonly objectiveId: string;
	readonly slot: number;
	readonly values: readonly number[];
	/** Roots that lit the slot, one count per replicate as in `values`; absent where nobody counted. */
	readonly scoredRootsPerReplicate?: readonly number[];
};

export type Ws6TechniqueReplicates = {
	readonly sourceId: string;
	readonly technique: Ws6AttributionTechnique;
	/** Roots or draws per replicate behind `values`; `null` where only their means were kept. */
	readonly roots: readonly number[] | null;
	readonly slots: readonly Ws6ObjectiveSlotValues[];
};

export type Ws6TerminalReplicates = {
	readonly targets: Ws6TerminalTargets;
	/** Names the objects, surfaces, lights and transport that were solved; `null` when nobody knows. */
	readonly physicalKey?: string | null;
	/** Stable names of the cells that the leaves of `targets` count. */
	readonly leafIds?: readonly string[];
	readonly designEpoch: string | null;
	readonly planKey: string | null;
	readonly techniques: readonly Ws6TechniqueReplicates[];
	/** Sources whose replicate values stayed where they were measured: nothing here speaks for them. */
	readonly missingSources: readonly string[];
	/** Same objective-level gathered scale as terminal evidence, per source. */
	readonly gatheredBySource?: readonly (readonly number[])[];
};

export type Ws6AttributionGroup = {
	readonly group: string;
	readonly objectives: number;
	readonly missed: number;
	readonly unsupported: number;
	readonly worstObjectiveId: string;
	readonly worstSe: number;
	readonly worstTarget: number;
};

export type Ws6AttributionArm = {
	readonly label: string;
	readonly substituted: readonly Ws6AttributionTechnique[];
	readonly method: 'independent-stream' | 'joint-replicate';
	readonly groups: readonly Ws6AttributionGroup[];
	readonly missed: number;
	readonly unsupported: number;
};

export type Ws6AttributionCovariance = {
	readonly objectiveId: string;
	readonly slot: number;
	readonly independentVariance: number;
	readonly jointVariance: number;
	readonly covarianceContribution: number;
	readonly sources: readonly {
		readonly sourceId: string;
		readonly independentVariance: number;
		readonly jointVariance: number;
		readonly covarianceContribution: number;
		readonly pairs: readonly {
			readonly pair: readonly [Ws6AttributionTechnique, Ws6AttributionTechnique];
			readonly crossTerm: number;
		}[];
	}[];
};

export type Ws6SurvivorAttribution = {
	readonly objectiveId: string;
	readonly family: string;
	readonly target: number;
	readonly worstSlot: number;
	readonly beforeSe: number;
	readonly beforeRatio: number;
	readonly missedAfterForward: boolean;
	readonly missedAfterGather: boolean;
	readonly missedAfterBoth: boolean;
	readonly contributors: readonly {
		readonly sourceId: string;
		readonly technique: Ws6AttributionTechnique;
		readonly mean: number;
		readonly se: number;
		readonly variance: number;
		readonly varianceShare: number;
	}[];
	/** Share of joint variance left after forward, gather, or forward+gather substitution. */
	readonly survivorVarianceShareAfterForward: number;
	readonly survivorVarianceShareAfterGather: number;
	readonly survivorVarianceShareAfterBoth: number;
};

export type Ws6AttributionAnalysis = {
	readonly contract: 'g4-ws6-ownership-attribution/v1';
	readonly designEpoch: string | null;
	readonly planKey: string | null;
	readonly replicates: number;
	readonly objectives: number;
	readonly arms: readonly Ws6AttributionArm[];
	readonly covariance: readonly Ws6AttributionCovariance[];
	readonly survivors: readonly Ws6SurvivorAttribution[];
	readonly missedObjectiveIds: readonly string[];
};

const slotCount = (objective: Ws6TerminalObjective): number =>
	objective.kind === 'peak' ? objective.leaves.length : 1;

const familyOf = (objective: Ws6TerminalObjective): string =>
	`${objective.kind}:${objective.regionKind}`;

const objectiveSlotKey = (objectiveId: string, slot: number) => `${objectiveId}\0${slot}`;

/**
 * Whether there is one valid entry for each of the eight replicates. Every place is asked for: the
 * methods of an array pass over places that hold nothing.
 */
export function denseWs6Replicates(
	values: readonly number[] | null | undefined,
	valid: (value: number, replicate: number) => boolean,
): boolean {
	if (!Array.isArray(values) || values.length !== WS6_REPLICATE_COUNT) return false;
	for (let r = 0; r < WS6_REPLICATE_COUNT; r++)
		if (typeof values[r] !== 'number' || !valid(values[r], r)) return false;
	return true;
}

/** Roots or draws of a stream: some in every replicate, or `null` where only means were kept. */
export const validWs6StreamRoots = (roots: readonly number[] | null): boolean =>
	roots === null || denseWs6Replicates(roots, (count) => Number.isSafeInteger(count) && count > 0);

/** Counted roots of a slot, of which no replicate can have more than it drew. */
export const validWs6ScoredCounts = (
	counts: readonly number[],
	roots: readonly number[] | null,
): boolean =>
	denseWs6Replicates(
		counts,
		(count, r) =>
			Number.isSafeInteger(count) && count >= 0 && count <= (roots ? roots[r]! : Infinity),
	);

/**
 * What is missing or malformed in a capture, or `null` when every stream in it has eight replicates
 * of every slot of every objective, and every source has a stream.
 */
export function ws6CaptureDefect(capture: Ws6TerminalReplicates): string | null {
	const { targets, techniques, missingSources } = capture;
	if (missingSources.length > 0) return 'misses-sources';
	const slotsNeeded = new Set<string>();
	for (const objective of targets.objectives)
		for (let slot = 0; slot < slotCount(objective); slot++)
			slotsNeeded.add(objectiveSlotKey(objective.objectiveId, slot));
	const streams = new Set<string>();
	const lit = new Set<string>();
	for (const { sourceId, technique, roots, slots } of techniques) {
		const name = `${sourceId}\0${technique}`;
		if (
			!targets.sourceIds.includes(sourceId) ||
			!WS6_ATTRIBUTION_TECHNIQUES.includes(technique) ||
			streams.has(name)
		)
			return 'techniques-invalid';
		streams.add(name);
		lit.add(sourceId);
		if (!validWs6StreamRoots(roots)) return 'roots-invalid';
		const found = new Set<string>();
		for (const { objectiveId, slot, values, scoredRootsPerReplicate } of slots) {
			const key = objectiveSlotKey(objectiveId, slot);
			if (!slotsNeeded.has(key) || found.has(key)) return 'slots-invalid';
			found.add(key);
			if (!denseWs6Replicates(values, Number.isFinite)) return 'replicates-incomplete';
			if (
				scoredRootsPerReplicate !== undefined &&
				!validWs6ScoredCounts(scoredRootsPerReplicate, roots)
			)
				return 'counts-invalid';
		}
		if (found.size !== slotsNeeded.size) return 'slots-incomplete';
	}
	return targets.sourceIds.every((id) => lit.has(id)) ? null : 'misses-sources';
}

function sampleVarianceOfMean(values: readonly number[]): number {
	const n = values.length;
	if (n < 2) return 0;
	let mean = 0;
	for (const value of values) mean += value / n;
	let squares = 0;
	for (const value of values) squares += (value - mean) ** 2;
	return squares / (n * (n - 1));
}

function sampleMean(values: readonly number[]): number {
	let mean = 0;
	for (const value of values) mean += value / values.length;
	return mean;
}

/**
 * Per-objective, per-leaf production means of one source and one stream, with
 * the same denominators and `area` scaling as the terminal variance pass.
 * Returns null when the leaf sums do not fit the frozen target layout.
 */
export function replicateSlotValues(
	targets: Ws6TerminalTargets,
	source: Ws6ReplicateLeafSums,
): Ws6ObjectiveSlotValues[] | null {
	const replicates = source.roots.length;
	const { sums, dimension } = source;
	if (replicates < 2 || sums.length !== replicates * targets.leafCount * dimension) return null;
	if (source.roots.some((roots) => roots !== source.roots[0] || !(roots > 0))) return null;
	const stride = targets.leafCount * dimension;
	const out: Ws6ObjectiveSlotValues[] = [];
	for (const objective of targets.objectives) {
		if (objective.channel >= dimension) return null;
		for (let slot = 0; slot < slotCount(objective); slot++) {
			const perArea = objective.areasM2 ? 1 / objective.areasM2[slot]! : 1;
			const values = new Array<number>(replicates);
			for (let r = 0; r < replicates; r++) {
				let sum = 0;
				if (objective.kind === 'peak')
					sum = sums[r * stride + objective.leaves[slot]! * dimension + objective.channel]!;
				else
					for (const leaf of objective.leaves)
						sum += sums[r * stride + leaf * dimension + objective.channel]!;
				values[r] = (sum * perArea) / source.roots[r]!;
			}
			out.push({ objectiveId: objective.objectiveId, slot, values });
		}
	}
	return out;
}

/** The same from tallies `[slot][replicate]` of means that the GPU took, whose slots name objectives. */
export function tallySlotValues(
	targets: Ws6TerminalTargets,
	slots: readonly { readonly objective?: number; readonly perArea?: number }[],
	tally: Float64Array,
	replicates: number,
): Ws6ObjectiveSlotValues[] | null {
	if (tally.length !== slots.length * replicates) return null;
	const next = new Map<number, number>();
	const out: Ws6ObjectiveSlotValues[] = [];
	for (const [at, { objective = -1, perArea = 1 }] of slots.entries()) {
		if (objective < 0) continue;
		const slot = next.get(objective) ?? 0;
		next.set(objective, slot + 1);
		out.push({
			objectiveId: targets.objectives[objective]!.objectiveId,
			slot,
			values: Array.from(
				tally.subarray(at * replicates, (at + 1) * replicates),
				(value) => value * perArea,
			),
		});
	}
	return out;
}

function objectiveTarget(
	capture: Ws6TerminalReplicates,
	objective: Ws6TerminalObjective,
	objectiveIndex: number,
): number {
	const gathered = (capture.gatheredBySource ?? []).reduce(
		(total, scales, s) =>
			total + (capture.targets.sourceIds[s]! ? (scales[objectiveIndex] ?? 0) : 0),
		0,
	);
	const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
	return Math.max(
		objective.fraction * (sum(objective.scaleBySource) + gathered),
		objective.floorFraction * sum(objective.floorBySource),
	);
}

/**
 * Analyse a production replicate capture. `independent-stream` arms add
 * variances by source and technique (the production assumption); every
 * `joint-replicate` arm sums a source's technique values inside each replicate
 * before taking its spread, so dependent terms keep their sample covariance.
 */
export function analyzeWs6Attribution(capture: Ws6TerminalReplicates): Ws6AttributionAnalysis {
	const { targets } = capture;
	// A stream that was not captured is unknown, not zero.
	if (capture.missingSources.length > 0)
		throw new Error(`ws6-attribution-incomplete-capture:${capture.missingSources.join()}`);
	const defect = ws6CaptureDefect(capture);
	if (defect) throw new Error(`ws6-attribution-invalid-capture:${defect}`);
	const replicates = WS6_REPLICATE_COUNT;
	const sources = targets.sourceIds;
	const zeroValues = () => new Array<number>(replicates).fill(0);
	type MapByKey = Map<string, readonly number[]>;
	const maps = new Map<string, MapByKey>();
	for (const sourceId of sources)
		for (const technique of WS6_ATTRIBUTION_TECHNIQUES)
			maps.set(`${sourceId}\0${technique}`, new Map());
	for (const entry of capture.techniques) {
		const map = maps.get(`${entry.sourceId}\0${entry.technique}`)!;
		for (const slot of entry.slots)
			map.set(objectiveSlotKey(slot.objectiveId, slot.slot), slot.values);
	}
	/** A technique that a source does not use has no stream, and brings nothing. */
	const valuesOf = (
		sourceId: string,
		technique: Ws6AttributionTechnique,
		key: string,
	): readonly number[] => maps.get(`${sourceId}\0${technique}`)?.get(key) ?? zeroValues();

	// Production baseline: independent streams by source and technique.
	const independentBySlot = new Map<string, number>();
	const objectiveWorst = new Map<string, { slot: number; variance: number }>();
	for (const objective of targets.objectives) {
		let worst = 0;
		let worstVariance = -1;
		for (let slot = 0; slot < slotCount(objective); slot++) {
			const key = objectiveSlotKey(objective.objectiveId, slot);
			let total = 0;
			for (const sourceId of sources)
				for (const technique of WS6_ATTRIBUTION_TECHNIQUES)
					total += sampleVarianceOfMean(valuesOf(sourceId, technique, key));
			independentBySlot.set(key, total);
			if (total > worstVariance) {
				worstVariance = total;
				worst = slot;
			}
		}
		objectiveWorst.set(objective.objectiveId, { slot: worst, variance: worstVariance });
	}

	type MutableGroup = { -readonly [K in keyof Ws6AttributionGroup]: Ws6AttributionGroup[K] } & {
		worstRatio: number;
	};
	const makeGroupTable = () => new Map<string, MutableGroup>();
	const summarize = (
		label: string,
		substituted: readonly Ws6AttributionTechnique[],
		method: Ws6AttributionArm['method'],
		seOf: (objective: Ws6TerminalObjective, slot: number, key: string) => number,
	): Ws6AttributionArm => {
		const groups = makeGroupTable();
		for (const [index, objective] of targets.objectives.entries()) {
			const worst = objectiveWorst.get(objective.objectiveId)!;
			const key = objectiveSlotKey(objective.objectiveId, worst.slot);
			const se = Math.sqrt(Math.max(0, seOf(objective, worst.slot, key)));
			const target = objectiveTarget(capture, objective, index);
			const name = familyOf(objective);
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
			const unsupported = target === 0 && se > 0;
			const missed = target > 0 && se > target;
			if (unsupported) group.unsupported += 1;
			else if (missed) group.missed += 1;
			const ratio = target === 0 ? (se === 0 ? -1 : Number.POSITIVE_INFINITY) : se / target;
			if (ratio > group.worstRatio) {
				group.worstRatio = ratio;
				group.worstObjectiveId = objective.objectiveId;
				group.worstSe = se;
				group.worstTarget = target;
			}
		}
		const ordered: Ws6AttributionGroup[] = [...groups.values()]
			.sort((a, b) => (a.group < b.group ? -1 : 1))
			.map((group) => ({
				group: group.group,
				objectives: group.objectives,
				missed: group.missed,
				unsupported: group.unsupported,
				worstObjectiveId: group.worstObjectiveId,
				worstSe: group.worstSe,
				worstTarget: group.worstTarget,
			}));
		return {
			label,
			substituted: [...substituted],
			method,
			groups: ordered,
			missed: ordered.reduce((total, group) => total + group.missed, 0),
			unsupported: ordered.reduce((total, group) => total + group.unsupported, 0),
		};
	};

	const productionArm = summarize(
		'production-independent',
		[],
		'independent-stream',
		(_o, _s, key) => independentBySlot.get(key) ?? 0,
	);

	// Joint replicate arm: dependent streams of one source add inside each replicate.
	const jointSe = (key: string, substituted: ReadonlySet<Ws6AttributionTechnique>): number => {
		const variancesBySource: number[] = [];
		for (const sourceId of sources) {
			const byReplicate = new Array<number>(replicates).fill(0);
			for (const technique of WS6_ATTRIBUTION_TECHNIQUES) {
				const values = valuesOf(sourceId, technique, key);
				const mean = substituted.has(technique) ? sampleMean(values) : 0;
				for (let r = 0; r < replicates; r++)
					byReplicate[r]! += substituted.has(technique) ? mean : values[r]!;
			}
			const mean = sampleMean(byReplicate);
			let squares = 0;
			for (const value of byReplicate) squares += (value - mean) ** 2;
			variancesBySource.push(squares / (replicates * (replicates - 1)));
		}
		return variancesBySource.reduce((total, value) => total + value, 0);
	};
	const arms: Ws6AttributionArm[] = [
		productionArm,
		summarize('joint-base', [], 'joint-replicate', (_o, _s, key) => jointSe(key, new Set())),
	];
	const subsets: readonly (readonly Ws6AttributionTechnique[])[] = [
		['forward'],
		['gather'],
		['planar'],
		['forward', 'gather'],
		['forward', 'planar'],
		['gather', 'planar'],
		['forward', 'gather', 'planar'],
	];
	for (const subset of subsets)
		arms.push(
			summarize(`mean-substitute:${subset.join('+')}`, subset, 'joint-replicate', (_o, _s, key) =>
				jointSe(key, new Set(subset)),
			),
		);

	// Covariance and survivor attribution on the slot the production gate scores.
	const covariance: Ws6AttributionCovariance[] = [];
	const survivors: Ws6SurvivorAttribution[] = [];
	const missedObjectiveIds: string[] = [];
	for (const [index, objective] of targets.objectives.entries()) {
		const worst = objectiveWorst.get(objective.objectiveId)!;
		const key = objectiveSlotKey(objective.objectiveId, worst.slot);
		const target = objectiveTarget(capture, objective, index);
		const beforeSe = Math.sqrt(Math.max(0, worst.variance));
		const missedBefore = target > 0 && beforeSe > target;
		if (missedBefore) missedObjectiveIds.push(objective.objectiveId);
		const sourceRows: Ws6AttributionCovariance['sources'][number][] = [];
		const contributors: Ws6SurvivorAttribution['contributors'][number][] = [];
		for (const sourceId of sources) {
			const techValues = new Map<Ws6AttributionTechnique, readonly number[]>();
			const techVar = new Map<Ws6AttributionTechnique, number>();
			for (const technique of WS6_ATTRIBUTION_TECHNIQUES) {
				const values = valuesOf(sourceId, technique, key);
				techValues.set(technique, values);
				const variance = sampleVarianceOfMean(values);
				techVar.set(technique, variance);
				contributors.push({
					sourceId,
					technique,
					mean: sampleMean(values),
					se: Math.sqrt(Math.max(0, variance)),
					variance,
					varianceShare: worst.variance > 0 ? variance / worst.variance : 0,
				});
			}
			const byReplicate = new Array<number>(replicates).fill(0);
			for (const technique of WS6_ATTRIBUTION_TECHNIQUES) {
				const values = techValues.get(technique)!;
				for (let r = 0; r < replicates; r++) byReplicate[r]! += values[r]!;
			}
			const jointVariance = sampleVarianceOfMean(byReplicate);
			let independent = 0;
			for (const technique of WS6_ATTRIBUTION_TECHNIQUES) independent += techVar.get(technique)!;
			const pairSum: {
				pair: readonly [Ws6AttributionTechnique, Ws6AttributionTechnique];
				crossTerm: number;
			}[] = [];
			for (let a = 0; a < WS6_ATTRIBUTION_TECHNIQUES.length; a++)
				for (let b = a + 1; b < WS6_ATTRIBUTION_TECHNIQUES.length; b++) {
					const ta = WS6_ATTRIBUTION_TECHNIQUES[a]!;
					const tb = WS6_ATTRIBUTION_TECHNIQUES[b]!;
					const va = techValues.get(ta)!;
					const vb = techValues.get(tb)!;
					const pairValues = va.map((value, r) => value + vb[r]!);
					const crossTerm = sampleVarianceOfMean(pairValues) - techVar.get(ta)! - techVar.get(tb)!;
					pairSum.push({ pair: [ta, tb], crossTerm });
				}
			sourceRows.push({
				sourceId,
				independentVariance: independent,
				jointVariance,
				covarianceContribution: jointVariance - independent,
				pairs: pairSum,
			});
		}
		const independentVariance = sourceRows.reduce(
			(total, row) => total + row.independentVariance,
			0,
		);
		const jointVariance = sourceRows.reduce((total, row) => total + row.jointVariance, 0);
		covariance.push({
			objectiveId: objective.objectiveId,
			slot: worst.slot,
			independentVariance,
			jointVariance,
			covarianceContribution: jointVariance - independentVariance,
			sources: sourceRows,
		});
		if (!missedBefore) continue;
		const varianceAfter = (substituted: readonly Ws6AttributionTechnique[]) => {
			const dropped = new Set(substituted);
			return targets.sourceIds.reduce((total, sourceId) => {
				const combined = new Array<number>(replicates).fill(0);
				for (const technique of WS6_ATTRIBUTION_TECHNIQUES) {
					if (dropped.has(technique)) continue;
					const values = valuesOf(sourceId, technique, key);
					for (let r = 0; r < replicates; r++) combined[r]! += values[r]!;
				}
				return total + sampleVarianceOfMean(combined);
			}, 0);
		};
		const afterForwardVariance = varianceAfter(['forward']);
		const afterGatherVariance = varianceAfter(['gather']);
		const afterBothVariance = varianceAfter(['forward', 'gather']);
		const afterForward = Math.sqrt(Math.max(0, jointSe(key, new Set(['forward']))));
		const afterGather = Math.sqrt(Math.max(0, jointSe(key, new Set(['gather']))));
		const afterBoth = Math.sqrt(Math.max(0, jointSe(key, new Set(['forward', 'gather']))));
		survivors.push({
			objectiveId: objective.objectiveId,
			family: familyOf(objective),
			target,
			worstSlot: worst.slot,
			beforeSe,
			beforeRatio: target > 0 ? beforeSe / target : Number.POSITIVE_INFINITY,
			missedAfterForward: target > 0 && afterForward > target,
			missedAfterGather: target > 0 && afterGather > target,
			missedAfterBoth: target > 0 && afterBoth > target,
			contributors,
			survivorVarianceShareAfterForward:
				jointVariance > 0 ? afterForwardVariance / jointVariance : 0,
			survivorVarianceShareAfterGather: jointVariance > 0 ? afterGatherVariance / jointVariance : 0,
			survivorVarianceShareAfterBoth: jointVariance > 0 ? afterBothVariance / jointVariance : 0,
		});
	}

	return {
		contract: 'g4-ws6-ownership-attribution/v1',
		designEpoch: capture.designEpoch,
		planKey: capture.planKey,
		replicates,
		objectives: targets.objectives.length,
		arms,
		covariance,
		survivors,
		missedObjectiveIds,
	};
}
