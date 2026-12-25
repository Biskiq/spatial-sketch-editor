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
import type { MeasuredDeposit, OrderedBlockPreparation, OrderedRootRange } from './measure-types';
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
import { spectralBundlePower } from './wavelength-lanes';
import { ws6PilotDepositScores } from './ws6-pilots';

/** Roots taken in between two pauses. */
const ROOTS_A_STEP = 32;

export type TakenRoot = {
	readonly tally: RootTally;
	readonly deposits: readonly KeptDeposit[];
	/** How much light it brought. */
	readonly score: number;
};

/** The place of a deposit; `undefined` where no receiver keeps it, `null` when that is unclear. */
function placeOf(
	ctx: ForwardTransportContext,
	hit: SurfaceHit,
): { leafId: string; domainKey: string; charted: boolean } | null | undefined {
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
		charted: address.chart.kind === 's1-chart',
	};
}

/** Takes the roots of `range` into `preparation`, in order. */
export function* recordedRootsSteps(input: {
	readonly ctx: ForwardTransportContext;
	readonly binding: ProducerBindingCheck;
	readonly preparation: OrderedBlockPreparation;
	readonly range: OrderedRootRange;
	readonly records: PhotonRecords;
}): Generator<
	void,
	{
		readonly roots: readonly (TakenRoot | ForwardRootTraceResult)[];
		readonly refusal: null | Extract<ReturnType<OrderedBlockPreparation['add']>, { ok: false }>;
	},
	void
> {
	const { ctx, binding, preparation, range, records } = input;
	const { entries, paths, sourceTriangles, labels } = records;
	const words = records.roots;
	const sums = new Float32Array(words.buffer, words.byteOffset, words.length);
	const landed = records.deposits;
	const floats = new Float32Array(landed.buffer, landed.byteOffset, landed.length);
	const roots: (TakenRoot | ForwardRootTraceResult)[] = [];
	let next = 0;

	const read = (index: number, first: number, end: number): TakenRoot | null => {
		const at = index * ROOT_WORDS;
		const state = words[at + ROOT.state]!;
		if (!(state & ROOT_STATE.settled)) return null;
		const measured: MeasuredDeposit[] = [];
		const kept: KeptDeposit[] = [];
		let sensorPower = 0;
		let score = 0;
		for (let i = first; i < end; i++) {
			const row = i * DEPOSIT_WORDS;
			const three = (part: number) =>
				[floats[row + part]!, floats[row + part + 1]!, floats[row + part + 2]!] as const;
			const place = landed[row + DEPOSIT.entry]!;
			const { path, occurrence, range: part, material } = entries[place & 0x7fffffff]!;
			const { groupIndex, materialIndex } = occurrence.mesh.ranges[part]!.range;
			const slot = landed[row + DEPOSIT.slot]!;
			const [u, v] = [floats[row + DEPOSIT.slot + 1]!, floats[row + DEPOSIT.slot + 2]!];
			const normal = [...three(DEPOSIT.normal)] as [number, number, number];
			const found = placeOf(ctx, {
				instancePath: path,
				materialId: material.drawableId ?? material.id,
				materialIndex,
				groupIndex,
				sourceTriangle: occurrence.exact ? slot : sourceTriangles[slot]!,
				meshRevision: occurrence.record.mesh,
				windingParity: occurrence.parity,
				side: place >>> 31 ? 'front' : 'back',
				position: [...three(DEPOSIT.position)],
				// Which side the light fell on is settled; the place does not depend on the normal.
				normal,
				shading: { normal },
				barycentric: [1 - u - v, u, v],
			});
			if (found === undefined) continue;
			if (found === null) return null;
			const node = landed[row + DEPOSIT.node]!;
			const laneCount = node >>> 16;
			const payload = {
				kind: 'spectral-bundle',
				spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
				measureTag: SPECTRAL_MEASURE_TAG,
				firstNode: node & 0xffff,
				laneCount: 8,
				weights: Array.from(
					floats.subarray(row + DEPOSIT.weights, row + DEPOSIT.weights + laneCount),
				),
			} as const;
			measured.push({ eventId: `e${i - first}`, ...found, payload });
			kept.push({
				leafId: found.leafId,
				sourceId: range.sourceId,
				payload,
				incomingDirection: three(DEPOSIT.incoming),
				address: { shadingNormal: normal },
			});
			sensorPower += spectralBundlePower(payload);
			const { ranking } = found.charted ? ws6PilotDepositScores(payload) : { ranking: 0 };
			if (Number.isFinite(ranking) && ranking > 0) score += ranking;
		}
		const truncated = (state & ROOT_STATE.truncated) !== 0;
		const omittedMassBound = sums[at + ROOT.omitted]!;
		const taken = preparation.record({
			words: words.subarray(at, at + ROOT_WORDS),
			miss: (state & ROOT_STATE.missed) !== 0,
			omittedMassBound: truncated ? omittedMassBound : null,
			deposits: measured,
		});
		if (!taken.ok) return null;
		const counts = words[at + ROOT.counts]!;
		const caster = words[at + ROOT.caster]!;
		const bits = words[at + ROOT.labels]!;
		return {
			deposits: kept,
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
					deposits: kept.length,
					coincident: counts & 0xff,
					rouletteKills: (counts >>> 8) & 0xff,
					truncated,
					unresolved: false,
					unresolvedReason: null,
					nonPassiveEvents: 0,
				},
				labels: labels.filter((_, bit) => (bits >>> bit) & 1),
			},
		};
	};

	for (let index = 0; index < range.count; index++) {
		if (index % ROOTS_A_STEP === 0) yield;
		const first = next;
		const total = landed.length / DEPOSIT_WORDS;
		while (
			next < total &&
			(landed[next * DEPOSIT_WORDS + DEPOSIT.root]! & ((1 << ROOT_BITS) - 1)) === index
		)
			next++;
		const settled = read(index, first, next);
		if (settled) {
			roots.push(settled);
			continue;
		}
		yield;
		const traced = traceForwardRoot(ctx, range.replicateId, range.firstOrdinal + index, binding);
		roots.push(traced);
		const added = preparation.add([traced.rawHistory]);
		if (!added.ok) return { roots, refusal: added };
	}
	return { roots, refusal: null };
}
