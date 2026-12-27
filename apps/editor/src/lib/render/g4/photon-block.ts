/**
 * G4 WS9 · a block of roots that a tracer without histories wrote down (`photon-records.ts`).
 *
 * Deposits are placed on the receivers here, by the same resolver and domain as the CPU's. A root
 * that was not settled, or whose deposit has no place, is traced again whole by the CPU: what was
 * recorded of it does not count.
 */
import type { SurfaceHit } from './forward-receiver-resolver';
import {
	traceForwardRoot,
	type ForwardRootTraceResult,
	type ForwardTransportContext,
	type ProducerBindingCheck,
} from './forward-transport';
import type { RootTally } from './forward-executor';
import type {
	MeasuredDeposit,
	OrderedBlockPreparation,
	OrderedRootRange,
	PreparedOrderedBlock,
} from './measure-types';
import {
	DEPOSIT,
	DEPOSIT_WORDS,
	NO_CASTER,
	ROOT,
	ROOT_BITS,
	ROOT_STATE,
	ROOT_WORDS,
	type PhotonRecords,
} from './photon-records';
import type { KeptDeposit } from './production-u-store';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';
import type { SurfaceChart } from './surface-address';
import {
	SPECTRAL_BUNDLE_LANES,
	spectralBundlePower,
	type SpectralBundlePayload,
} from './wavelength-lanes';
import { markRayInNoteGrid, type SpatialNoteGrid } from './pilot-repair';
import { ws6PilotDepositScores, type PilotRoot } from './ws6-pilots';

type Vec3 = [number, number, number];

/** Half a note that names every cell. */
const ALWAYS = 0xffffffff;
/** Roots taken in between two pauses. */
const ROOTS_A_STEP = 32;

export type TakenRoot = {
	readonly tally: RootTally;
	/** What it left on receivers, or how many of its deposits the kept block holds at this root. */
	readonly deposits: readonly KeptDeposit[] | number;
	/** How much light it brought. */
	readonly score: number;
};

/** What was written down of the roots of a block, by which it can be repaired. */
export type RecordedRoots = {
	readonly words: Uint32Array;
	readonly paths: readonly string[];
	readonly labels: readonly string[];
	/** Deposits up to the end of each root. */
	readonly depositEnds: Uint32Array;
	readonly sensorPower: Float64Array;
	readonly score: Float64Array;
};
/** An earlier block of the same roots. Those that are not stale left the same light there. */
export type EarlierBlock = {
	readonly prepared: PreparedOrderedBlock;
	readonly roots: RecordedRoots;
	readonly stale: Uint8Array;
};

/** The words that say what a root did, whatever numbers the scene gave its objects and labels. */
const SAID = Array.from({ length: ROOT_WORDS }, (_, word) => word).filter(
	(word) => word !== ROOT.caster && word !== ROOT.labels,
);

/** Copies an earlier root, with the numbers of this scene. */
function renumbering(
	{ words, paths, labels }: RecordedRoots,
	now: PhotonRecords,
	into: Uint32Array,
) {
	const find = (names: readonly string[], name: string) => {
		const index = names.indexOf(name);
		if (index < 0) throw new Error(`photon-block: ${name} is gone`);
		return index;
	};
	const remembered = (of: (value: number) => number) => {
		const known = new Map<number, number>();
		return (value: number) => {
			let result = known.get(value);
			if (result === undefined) known.set(value, (result = of(value)));
			return result;
		};
	};
	const casterOf = remembered((caster) =>
		caster === NO_CASTER ? NO_CASTER : find(now.paths, paths[caster]!),
	);
	const labelsOf = remembered((bits) =>
		labels.reduce(
			(all, label, bit) => ((bits >>> bit) & 1 ? all | (1 << find(now.labels, label)) : all),
			0,
		),
	);
	return (at: number) => {
		for (let word = at; word < at + ROOT_WORDS; word++) into[word] = words[word]!;
		into[at + ROOT.caster] = casterOf(words[at + ROOT.caster]!);
		into[at + ROOT.labels] = labelsOf(words[at + ROOT.labels]!);
	};
}

/** The place of a deposit; `undefined` where no receiver keeps it, `null` when that is unclear. */
function placeOf(
	ctx: ForwardTransportContext,
	hit: SurfaceHit,
): { leafId: string; domainKey: string; chart: SurfaceChart } | null | undefined {
	const found = ctx.resolveSurfaceAddress?.(hit);
	if (!found || found.kind === 'unresolved') return null;
	if (found.kind === 'excluded') return undefined;
	const { address, domainKey } = found;
	const support = ctx.domain.resolvePoint(address, domainKey, ctx.expectedPartitionGeneration);
	if (!support.ok)
		return support.reason === 'ineligible-support' && support.coverageStatus === 'excluded'
			? undefined
			: null;
	const { leafId } = support.support;
	return {
		leafId,
		domainKey: support.support.domainKey,
		chart: address.chart,
	};
}

/** What was written down of one deposit that a receiver keeps. */
type ReadDeposit = {
	readonly leafId: string;
	readonly domainKey: string;
	readonly chart: SurfaceChart;
	readonly payload: SpectralBundlePayload;
	readonly incoming: Vec3;
	readonly normal: Vec3;
};
/** Reads deposits; `undefined` where no receiver keeps one, `null` when that is unclear. */
function depositReader(ctx: ForwardTransportContext, records: PhotonRecords) {
	const { deposits: landed, entries, sourceTriangles } = records;
	const floats = new Float32Array(landed.buffer, landed.byteOffset, landed.length);
	return (i: number): ReadDeposit | null | undefined => {
		const row = i * DEPOSIT_WORDS;
		const three = (part: number): Vec3 => [
			floats[row + part]!,
			floats[row + part + 1]!,
			floats[row + part + 2]!,
		];
		const place = landed[row + DEPOSIT.entry]!;
		const { path, occurrence, range: part, material } = entries[place & 0x7fffffff]!;
		const { groupIndex, materialIndex } = occurrence.mesh.ranges[part]!.range;
		const slot = landed[row + DEPOSIT.slot]!;
		const [u, v] = [floats[row + DEPOSIT.slot + 1]!, floats[row + DEPOSIT.slot + 2]!];
		const normal = three(DEPOSIT.normal);
		const found = placeOf(ctx, {
			instancePath: path,
			materialId: material.drawableId ?? material.id,
			materialIndex,
			groupIndex,
			sourceTriangle: occurrence.exact ? slot : sourceTriangles[slot]!,
			meshRevision: occurrence.record.mesh,
			windingParity: occurrence.parity,
			side: place >>> 31 ? 'front' : 'back',
			position: three(DEPOSIT.position),
			// Which side the light fell on is settled; the place does not depend on the normal.
			normal,
			shading: { normal },
			barycentric: [1 - u - v, u, v],
		});
		if (!found) return found;
		const node = landed[row + DEPOSIT.node]!;
		const from = row + DEPOSIT.weights;
		return {
			...found,
			normal,
			incoming: three(DEPOSIT.incoming),
			payload: {
				kind: 'spectral-bundle',
				spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
				measureTag: SPECTRAL_MEASURE_TAG,
				firstNode: node & 0xffff,
				laneCount: SPECTRAL_BUNDLE_LANES,
				weights: Array.from(floats.subarray(from, from + (node >>> 16))),
			},
		};
	};
}

/** First deposit of each root, and one more entry for the end. */
function depositStarts({ deposits }: PhotonRecords, count: number): Uint32Array {
	const starts = new Uint32Array(count + 1);
	for (let at = DEPOSIT.root; at < deposits.length; at += DEPOSIT_WORDS)
		starts[(deposits[at]! & ((1 << ROOT_BITS) - 1)) + 1]!++;
	for (let i = 1; i <= count; i++) starts[i]! += starts[i - 1]!;
	return starts;
}

/** What a pilot asks of the roots of `range`, in order; the CPU traces what was not settled. */
export function* recordedPilotSteps(input: {
	readonly ctx: ForwardTransportContext;
	readonly binding: ProducerBindingCheck;
	readonly range: OrderedRootRange;
	readonly records: PhotonRecords;
	readonly noteGrid?: SpatialNoteGrid | undefined;
	readonly onRoot: (root: PilotRoot, index: number) => void;
}): Generator<void, void, void> {
	const { ctx, binding, range, records, noteGrid, onRoot } = input;
	const read = depositReader(ctx, records);
	const starts = depositStarts(records, range.count);
	const rootOf = (index: number): PilotRoot | null => {
		const at = index * ROOT_WORDS;
		if (!(records.roots[at + ROOT.state]! & ROOT_STATE.settled)) return null;
		const deposits: {
			leafId: string;
			address: { chart: SurfaceChart };
			payload: SpectralBundlePayload;
		}[] = [];
		for (let i = starts[index]!; i < starts[index + 1]!; i++) {
			const found = read(i);
			if (found === null) return null;
			if (found) deposits.push({ ...found, address: found });
		}
		const caster = records.roots[at + ROOT.caster]!;
		return {
			...(caster === NO_CASTER ? {} : { firstCasterOccurrencePath: records.paths[caster]! }),
			closedRoot: { deposits },
			stats: { queries: records.roots[at + ROOT.queries]! },
			note: [records.roots[at + ROOT.note]!, records.roots[at + ROOT.note + 1]!],
		};
	};
	for (let index = 0; index < range.count; index++) {
		if (index % ROOTS_A_STEP === 0) yield;
		const settled = rootOf(index);
		if (settled) {
			onRoot(settled, index);
		} else if (noteGrid) {
			const notePair: [number, number] = [0, 0];
			const traced = traceForwardRoot(
				ctx,
				range.replicateId,
				range.firstOrdinal + index,
				binding,
				(o, d, t) => markRayInNoteGrid(noteGrid, o, d, t, notePair),
			);
			onRoot({ ...traced, note: notePair }, index);
		} else {
			onRoot(traceForwardRoot(ctx, range.replicateId, range.firstOrdinal + index, binding), index);
		}
	}
}

/** Takes the roots of `range` into `preparation`, in order. */
export function* recordedRootsSteps(input: {
	readonly ctx: ForwardTransportContext;
	readonly binding: ProducerBindingCheck;
	readonly preparation: OrderedBlockPreparation;
	readonly range: OrderedRootRange;
	readonly records: PhotonRecords;
	readonly earlier?: EarlierBlock;
}): Generator<
	void,
	{
		/** The words of each root. One that was not settled carries a note that names it always. */
		readonly words: Uint32Array;
		readonly roots: readonly (TakenRoot | ForwardRootTraceResult)[];
		readonly refusal: null | Extract<ReturnType<OrderedBlockPreparation['add']>, { ok: false }>;
	},
	void
> {
	const { ctx, binding, preparation, range, records, earlier } = input;
	const { paths, labels } = records;
	const words = records.roots.slice();
	const sums = new Float32Array(words.buffer);
	const deposit = depositReader(ctx, records);
	const starts = depositStarts(records, range.count);
	const roots: (TakenRoot | ForwardRootTraceResult)[] = [];

	const said = new Uint32Array(SAID.length);
	const known = new Map<number, readonly string[]>();
	const labelled = (bits: number) => {
		const names = known.get(bits) ?? labels.filter((_, bit) => (bits >>> bit) & 1);
		known.set(bits, names);
		return names;
	};
	const renumber = earlier && renumbering(earlier.roots, records, words);
	/** Adds a settled root; `null` when its light has no place. */
	const add = (
		index: number,
		{ deposits, sensorPower, score }: Omit<TakenRoot, 'tally'> & { readonly sensorPower: number },
		measured: Parameters<OrderedBlockPreparation['record']>[0]['deposits'],
	): TakenRoot | null => {
		const at = index * ROOT_WORDS;
		const state = words[at + ROOT.state]!;
		const truncated = (state & ROOT_STATE.truncated) !== 0;
		const omittedMassBound = sums[at + ROOT.omitted]!;
		for (const [i, word] of SAID.entries()) said[i] = words[at + word]!;
		const taken = preparation.record({
			words: said,
			miss: (state & ROOT_STATE.missed) !== 0,
			omittedMassBound: truncated ? omittedMassBound : null,
			deposits: measured,
		});
		if (!taken.ok) return null;
		const counts = words[at + ROOT.counts]!;
		const caster = words[at + ROOT.caster]!;
		const bits = words[at + ROOT.labels]!;
		return {
			deposits,
			score,
			tally: {
				closedRoot: true,
				...(caster === NO_CASTER ? {} : { firstCasterOccurrencePath: paths[caster]! }),
				sensorPower,
				exclusiveBreakdown: {
					launchPower: sums[at + ROOT.launch]!,
					diffuseTerminatedPower: sums[at + ROOT.diffuse]!,
					absorbedPower: sums[at + ROOT.absorbed]!,
					escapedPower: sums[at + ROOT.escaped]!,
					interceptedPower: sums[at + ROOT.intercepted]!,
					omittedMassBound,
					rouletteResidual: sums[at + ROOT.residual]!,
					passivityExcess: 0,
					nonPassiveEvents: 0,
				},
				stats: {
					queries: words[at + ROOT.queries]!,
					triangles: 0,
					bounces: 0,
					deposits: typeof deposits === 'number' ? deposits : deposits.length,
					coincident: counts & 0xff,
					rouletteKills: (counts >>> 8) & 0xff,
					truncated,
					unresolved: false,
					unresolvedReason: null,
					nonPassiveEvents: 0,
				},
				labels: labelled(bits),
			},
		};
	};

	const again = ({ roots, prepared }: EarlierBlock, index: number): TakenRoot | null => {
		renumber!(index * ROOT_WORDS);
		const { depositEnds, sensorPower, score } = roots;
		return add(
			index,
			{
				deposits: depositEnds[index]! - (depositEnds[index - 1] ?? 0),
				sensorPower: sensorPower[index]!,
				score: score[index]!,
			},
			{ block: prepared, index },
		);
	};

	const read = (index: number): TakenRoot | null => {
		if (!(words[index * ROOT_WORDS + ROOT.state]! & ROOT_STATE.settled)) return null;
		const measured: MeasuredDeposit[] = [];
		const kept: KeptDeposit[] = [];
		let sensorPower = 0;
		let score = 0;
		const first = starts[index]!;
		for (let i = first; i < starts[index + 1]!; i++) {
			const found = deposit(i);
			if (found === undefined) continue;
			if (found === null) return null;
			const { leafId, domainKey, chart, payload, incoming, normal } = found;
			const charted = chart.kind === 's1-chart';
			measured.push({ eventId: `e${i - first}`, leafId, domainKey, payload });
			kept.push({
				leafId,
				sourceId: range.sourceId,
				payload,
				incomingDirection: incoming,
				address: { shadingNormal: normal },
			});
			sensorPower += spectralBundlePower(payload);
			const { ranking } = charted ? ws6PilotDepositScores(payload) : { ranking: 0 };
			if (Number.isFinite(ranking) && ranking > 0) score += ranking;
		}
		return add(index, { deposits: kept, sensorPower, score }, measured);
	};

	for (let index = 0; index < range.count; index++) {
		if (index % ROOTS_A_STEP === 0) yield;
		const settled = earlier && !earlier.stale[index] ? again(earlier, index) : read(index);
		if (settled) {
			roots.push(settled);
			continue;
		}
		yield;
		words.fill(ALWAYS, index * ROOT_WORDS + ROOT.note, index * ROOT_WORDS + ROOT.note + 2);
		const traced = traceForwardRoot(ctx, range.replicateId, range.firstOrdinal + index, binding);
		roots.push(traced);
		const added = preparation.add([traced.rawHistory]);
		if (!added.ok) return { words, roots, refusal: added };
	}
	return { words, roots, refusal: null };
}
