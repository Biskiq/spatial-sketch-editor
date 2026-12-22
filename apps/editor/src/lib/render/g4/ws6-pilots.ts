/**
 * G4 Stage 6b WS6-correct · blind pilot tracing.
 *
 * One cooperative tracer serves discovery, the blind A/B split and validation.
 * Pilot roots never enter a production store: callers fold each closed root into
 * compact design evidence and drop it.
 */
import type { SliceClock } from '../optics/cooperative';
import type { ForwardTransportContext } from './forward-surface-address';
import {
	type ForwardRootTraceResult,
	traceForwardRoot,
	validateForwardProducerBinding,
} from './forward-transport';
import type { Ws6CasterEvidence, Ws6ReceiverObservation } from './ws6-adaptive-mesh';

/** Roots traced between deadline and cancellation checks (contract: 1–16). */
export const WS6_PILOT_MICRO_BATCH_ROOTS = 8;

/** Distinct scored roots and root ESS that prove one source × caster in a pilot. */
export const WS6_CASTER_EVIDENCE_MINIMUM = 64;

const LUMA = [0.2126, 0.7152, 0.0722] as const;

type PilotDeposit = NonNullable<ForwardRootTraceResult['closedRoot']>['deposits'][number];

/**
 * Absolute physical scores of one deposit: `ranking` sums the linear channels
 * (planner and guide), `luma` weights them, `channels` keeps each apart.
 */
export function ws6PilotDepositScores(payload: PilotDeposit['payload']): {
	readonly ranking: number;
	readonly luma: number;
	readonly channels: readonly number[];
} {
	const channels =
		payload.kind === 'rgb-control'
			? payload.linearRgb.map(Math.abs)
			: payload.lanes.map((lane) => Math.abs(lane.extensiveWeight));
	let ranking = 0;
	for (const value of channels) ranking += value;
	const luma =
		payload.kind === 'rgb-control'
			? LUMA[0] * channels[0]! + LUMA[1] * channels[1]! + LUMA[2] * channels[2]!
			: ranking;
	return { ranking, luma, channels };
}

/** Trace `[0, count)` of one pilot replicate; resolves `false` when cancelled. */
export async function traceWs6PilotRange(input: {
	readonly transport: ForwardTransportContext;
	readonly replicateId: string;
	readonly count: number;
	readonly clock: SliceClock;
	readonly phase: string;
	readonly shouldStop: () => boolean;
	readonly onRoot: (trace: ForwardRootTraceResult, ordinal: number) => void;
}): Promise<boolean> {
	const { transport, replicateId, count, clock, shouldStop } = input;
	const binding = validateForwardProducerBinding(transport, replicateId, 0, count);
	if (!binding.ok)
		throw new Error(`Producer binding refused (${binding.reason}): ${binding.message}`);
	clock.beginUnit(input.phase);
	for (let ordinal = 0; ordinal < count; ordinal++) {
		if (ordinal % WS6_PILOT_MICRO_BATCH_ROOTS === 0 && !(await clock.checkpoint(shouldStop)))
			return false;
		input.onRoot(traceForwardRoot(transport, replicateId, ordinal, binding), ordinal);
	}
	clock.endUnit();
	return !shouldStop();
}

/** Mean root work `1 + traversed interactions + evaluated guide boxes`, summed over roots. */
export class Ws6PilotWork {
	#roots = 0;
	#interactions = 0;
	readonly #guideBoxes: number;

	constructor(guideBoxes: number) {
		this.#guideBoxes = guideBoxes;
	}

	add(trace: ForwardRootTraceResult): void {
		this.#roots += 1;
		this.#interactions += trace.stats.queries + trace.stats.triangles;
	}

	get mean(): number {
		return this.#roots === 0 ? 1 : 1 + this.#interactions / this.#roots + this.#guideBoxes;
	}
}

/** Distinct scored roots and weight ESS grouped by the first caster actually hit. */
export class Ws6CasterTally {
	readonly #groups = new Map<string, { roots: number; sum: number; squares: number }>();

	add(casterId: string, rootScore: number): void {
		if (!(Number.isFinite(rootScore) && rootScore > 0)) return;
		const group = this.#groups.get(casterId) ?? { roots: 0, sum: 0, squares: 0 };
		group.roots += 1;
		group.sum += rootScore;
		group.squares += rootScore * rootScore;
		this.#groups.set(casterId, group);
	}

	casters(): readonly string[] {
		return [...this.#groups.keys()].sort();
	}

	evidence(): Record<string, Ws6CasterEvidence> {
		return Object.fromEntries(
			this.casters().map((casterId) => {
				const group = this.#groups.get(casterId)!;
				return [
					casterId,
					{ scoredRoots: group.roots, ess: (group.sum * group.sum) / group.squares },
				];
			}),
		);
	}

	/** Whether every named caster has at least 64 distinct scored roots and ESS 64. */
	proves(casterIds: readonly string[]): boolean {
		const evidence = this.evidence();
		return casterIds.every((casterId) => {
			const entry = evidence[casterId];
			return (
				entry !== undefined &&
				entry.scoredRoots >= WS6_CASTER_EVIDENCE_MINIMUM &&
				entry.ess >= WS6_CASTER_EVIDENCE_MINIMUM - 1e-9
			);
		});
	}
}

/** Total chart-resident ranking score of one root. */
export function ws6RootScore(trace: ForwardRootTraceResult): number {
	let total = 0;
	for (const deposit of trace.closedRoot?.deposits ?? []) {
		if (deposit.address.chart.kind !== 's1-chart') continue;
		const { ranking } = ws6PilotDepositScores(deposit.payload);
		if (Number.isFinite(ranking) && ranking > 0) total += ranking;
	}
	return total;
}

/** Fold one root into receiver observations; returns its total ranking score. */
export function collectWs6PilotObservations(
	trace: ForwardRootTraceResult,
	rootId: string,
	target: Ws6ReceiverObservation[],
	options: { readonly channels: boolean },
): number {
	const casterId = trace.firstCasterOccurrencePath ?? 'unknown';
	let total = 0;
	for (const deposit of trace.closedRoot?.deposits ?? []) {
		if (deposit.address.chart.kind !== 's1-chart') continue;
		const scores = ws6PilotDepositScores(deposit.payload);
		if (!(Number.isFinite(scores.ranking) && scores.ranking > 0)) continue;
		total += scores.ranking;
		target.push({
			cellId: deposit.leafId,
			pointChart: [deposit.address.chart.u, deposit.address.chart.v],
			weight: scores.ranking,
			...(options.channels ? { lumaWeight: scores.luma, channelWeights: scores.channels } : {}),
			rootId,
			casterId,
		});
	}
	return total;
}
