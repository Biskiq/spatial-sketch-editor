/**
 * WS6 · the roots that bring the predicted noise of the whole field to its target, by the pilots of a
 * design: at the lights that it was made for, and for the same light under other gains.
 *
 * Kept light is recombined when a source only gets brighter or dimmer. Whether its roots are still
 * enough is asked of the pilots, which never enter the estimate: production draws that judged
 * themselves would keep the light that happened to look quiet. A gain changes the noise of its source
 * by its square, and the light of the field by the products of the sources, so those are what is kept.
 */
import { WS6_BROAD_RADIUS_SCALE, ws6RetainedNoise } from './receiver-bandwidth';
import type { CausticAllocationReport } from './caustic-producer';
import { compareCodeUnits } from './contract';
import {
	sameWs6Sources,
	WS6_BASE_ROOTS,
	WS6_TARGET_CAP_ROOTS,
	type Ws6ProductionPlan,
} from './ws6-allocation';
import { WS6_FIELD_NOISE_TARGET } from './ws6-terminal-checks';

export { WS6_FIELD_NOISE_TARGET };

type Ws6FieldTargetInput = {
	readonly sources: readonly {
		readonly sourceId: string;
		readonly meanWork: number;
		/** Squared field error of one root, integrated over the receivers. */
		readonly rootNoise: number;
		readonly broad?: boolean;
	}[];
	/** Squared field value integrated over the receivers. */
	readonly signal: number;
	readonly maxRootsPerSource: number;
};

/**
 * Roots per source that bring the predicted field noise to the target. When the
 * budget cannot reach it, the result asks for more than the budget admits, so
 * the plan reports the shortfall instead of calling the capped count enough.
 */
export function ws6FieldTargets(input: Ws6FieldTargetInput): Readonly<Record<string, number>> {
	const within = fieldRoots(input, input.maxRootsPerSource);
	const wanted = within.met ? within.roots : fieldRoots(input, WS6_TARGET_CAP_ROOTS).roots;
	return Object.fromEntries(
		input.sources.map((source, index) => [
			source.sourceId,
			Math.max(within.roots[index]!, wanted[index]!),
		]),
	);
}

/** Double the source that removes the most squared error per unit of work, until the target. */
function fieldRoots(
	input: Ws6FieldTargetInput,
	maxRootsPerSource: number,
): { readonly roots: readonly number[]; readonly met: boolean } {
	const roots = input.sources.map(() => WS6_BASE_ROOTS as number);
	const allowed = WS6_FIELD_NOISE_TARGET ** 2 * Math.max(0, input.signal);
	for (;;) {
		// Every source is smoothed by the radius of the smallest count.
		const fewest = Math.min(...roots);
		const retained = [ws6RetainedNoise(fewest), ws6RetainedNoise(fewest, WS6_BROAD_RADIUS_SCALE)];
		let noise = 0;
		let best = -1;
		let bestRate = 0;
		input.sources.forEach((source, index) => {
			const current = (source.rootNoise * retained[source.broad ? 1 : 0]!) / roots[index]!;
			noise += current;
			if (roots[index]! * 2 > maxRootsPerSource) return;
			const rate = current / (roots[index]! * source.meanWork);
			if (rate > bestRate) {
				best = index;
				bestRate = rate;
			}
		});
		if (noise <= allowed) return { roots, met: true };
		if (best < 0) return { roots, met: false };
		roots[best] = roots[best]! * 2;
	}
}

/** Most roots that a budget ever gives one source. */
export const ws6MostRoots = (budget: {
	readonly replicates: number;
	readonly rootsPerReplicate: number;
	readonly sourceHeadroom?: number;
}): number =>
	budget.replicates *
	budget.rootsPerReplicate *
	Math.max(1, Math.floor(budget.sourceHeadroom ?? 1));

export type Ws6FieldPilot = {
	readonly sources: readonly {
		readonly sourceId: string;
		readonly meanWork: number;
		/** Squared field error of one root at the gains of the design, integrated over the receivers. */
		readonly rootNoise: number;
		readonly broad: boolean;
	}[];
	/** Light of two sources multiplied and integrated over the receivers, by rows, without its own noise. */
	readonly products: readonly number[];
};

type Gains = Readonly<Record<string, number>>;

/** Squared light of the field under gains. */
export const ws6PilotSignal = ({ sources, products }: Ws6FieldPilot, gains: Gains = {}): number => {
	let signal = 0;
	for (const [i, a] of sources.entries())
		for (const [j, b] of sources.entries())
			signal +=
				(gains[a.sourceId] ?? 1) * (gains[b.sourceId] ?? 1) * products[i * sources.length + j]!;
	return signal;
};

const sourcesUnder = ({ sources }: Ws6FieldPilot, gains: Gains) =>
	sources.map((source) => ({
		...source,
		rootNoise: source.rootNoise * (gains[source.sourceId] ?? 1) ** 2,
	}));

/** What the pilots would have said of the same lights at these strengths. Later gains count from there. */
export const scaleWs6FieldPilot = (pilot: Ws6FieldPilot, gains: Gains): Ws6FieldPilot => {
	const by = pilot.sources.map(({ sourceId }) => gains[sourceId] ?? 1);
	return {
		sources: sourcesUnder(pilot, gains),
		products: pilot.products.map(
			(product, at) => product * by[Math.floor(at / by.length)]! * by[at % by.length]!,
		),
	};
};

/** Roots per source that the field asks for under gains; more than the budget where that falls short. */
export const ws6FieldTargetsUnder = (
	pilot: Ws6FieldPilot,
	maxRootsPerSource: number,
	gains: Gains = {},
): Readonly<Record<string, number>> =>
	ws6FieldTargets({
		sources: sourcesUnder(pilot, gains),
		signal: ws6PilotSignal(pilot, gains),
		maxRootsPerSource,
	});

/**
 * Sources whose kept roots are fewer than the pilots ask for under new gains. A gain edit traces
 * nothing: the roots that the plan committed to are its ceiling, so this is only ever said. Finer
 * light is another solve, declared as one.
 */
export function ws6GainShortfall(
	pilot: Ws6FieldPilot,
	keptRoots: Readonly<Record<string, number>>,
	maxRootsPerSource: number,
	gains: Gains,
): readonly string[] {
	const wanted = ws6FieldTargetsUnder(pilot, maxRootsPerSource, gains);
	return pilot.sources
		.map(({ sourceId }) => sourceId)
		.filter((id) => wanted[id]! > (keptRoots[id] ?? 0));
}

const SHORTFALL = 'predicted-target-shortfall:';
export const ws6ShortfallReason = (sourceId: string): string => `${SHORTFALL}${sourceId}`;

/** Whether the budget kept this source from its target, as the plan says; a reused plan says so too. */
const ws6BudgetCapped = (planReasons: readonly string[], sourceId: string): boolean =>
	planReasons.includes(ws6ShortfallReason(sourceId));

/** What a sealed plan says of its own allocation, for whoever was not there when it was made. */
export function ws6PlanAllocation(
	plan: Ws6ProductionPlan,
	reason: 'relight-reused' | 'frozen-production-plan',
	receiver: CausticAllocationReport['receiver'],
): CausticAllocationReport {
	const sources = plan.sources
		.map((source) => ({
			sourceId: source.sourceId,
			allocatedRoots: source.targetRoots,
			actualRootsPerReplicate: source.targetPerReplicate,
			budgetCapped: ws6BudgetCapped(plan.planReasons, source.sourceId),
			sparse: source.sparse,
			unresolvedFlags: source.unresolvedFlags,
		}))
		.sort((a, b) => compareCodeUnits(a.sourceId, b.sourceId));
	return {
		status: 'allocated',
		reason,
		planKey: plan.planKey,
		pilotReplicates: 0,
		pilotRootsPerReplicate: 0,
		sources,
		unresolvedFlags: [...plan.unresolvedFlags],
		budgetCapped: sources.some(({ budgetCapped }) => budgetCapped),
		receiver,
	};
}

/** Whether these are pilots of exactly these sources, each once. */
export function validWs6FieldPilot(
	value: unknown,
	sourceIds: readonly string[],
): value is Ws6FieldPilot {
	const pilot = value as Partial<Ws6FieldPilot> | null | undefined;
	if (!pilot || !Array.isArray(pilot.sources) || !Array.isArray(pilot.products)) return false;
	const { sources, products } = pilot;
	return (
		products.length === sources.length ** 2 &&
		products.every((entry) => Number.isFinite(entry)) &&
		sources.every(
			(source) =>
				typeof source?.sourceId === 'string' &&
				typeof source.broad === 'boolean' &&
				Number.isFinite(source.meanWork) &&
				source.meanWork > 0 &&
				Number.isFinite(source.rootNoise) &&
				source.rootNoise >= 0,
		) &&
		sameWs6Sources(
			sources.map(({ sourceId }) => sourceId),
			sourceIds,
		)
	);
}
