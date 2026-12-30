/**
 * WS6 · what the allocator is told of a design: each goal with its target of all light, and what a
 * root of each source spreads over it. The targets are those that the drawn light is checked with,
 * with the gathered light as the pilot of the plan saw it.
 */
import { ws6PilotSignal, type Ws6FieldPilot } from './ws6-field-targets';
import type { Ws6GatherPilot } from './ws6-gather-pilot';
import { allocateWs6Photons, type Ws6PhotonObjective } from './ws6-photon-allocation';
import type { Ws6TerminalTargets } from './ws6-terminal-checks';

/** Goals are met channel by channel, in three. */
const CHANNELS = 3;

/** Samples that a cell takes of each gathered source, over all its batches. */
export type Ws6GatherSamples = {
	readonly direct: readonly number[];
	readonly reflected: readonly number[];
};

export type Ws6GoalLeaf = {
	readonly chartKey: string;
	readonly areaM2: number;
	/** Photon light on the cell by the pilots, of all sources, by channel. */
	readonly flux: ArrayLike<number>;
};

/** Gathered light by channel on an area of one chart, of all sources. */
function densityOf(gathered: Ws6GatherPilot | null, chartKey: string): number[] {
	const out = new Array<number>(CHANNELS).fill(0);
	const own = gathered?.density.get(chartKey);
	if (own) for (let i = 0; i < own.length; i++) out[i % CHANNELS]! += own[i]!;
	return out;
}

/** Variance by channel of the drawn gathered light on a cell of one chart. */
function drawnOf(
	gathered: Ws6GatherPilot | null,
	samples: Ws6GatherSamples | null,
	chartKey: string,
): number[] {
	const out = new Array<number>(CHANNELS).fill(0);
	for (const path of ['direct', 'reflected'] as const) {
		const own = samples && gathered?.[path].get(chartKey);
		if (!own) continue;
		for (let i = 0; i < own.length; i++) {
			const count = samples[path][Math.floor(i / CHANNELS)] ?? 0;
			if (count > 0) out[i % CHANNELS]! += own[i]! / count;
		}
	}
	return out;
}

export function ws6PhotonGoals(
	targets: Ws6TerminalTargets,
	/** In the order of the sorted cell ids that the targets count by. */
	leaves: readonly Ws6GoalLeaf[],
	gathered: Ws6GatherPilot | null,
	samples: Ws6GatherSamples | null = null,
): {
	readonly objectives: readonly Ws6PhotonObjective[];
	readonly gatheredSignal: number;
	readonly gatheredNoise: number;
} {
	const byChart = new Map<string, number[]>();
	const drawnByChart = new Map<string, number[]>();
	let gatheredNoise = 0;
	const areaOf = new Map<string, number>();
	/** What gathered light adds to the squared field over what the photons alone would have. */
	let gatheredSignal = 0;
	for (const leaf of leaves) {
		let density = byChart.get(leaf.chartKey);
		if (!density) byChart.set(leaf.chartKey, (density = densityOf(gathered, leaf.chartKey)));
		areaOf.set(leaf.chartKey, (areaOf.get(leaf.chartKey) ?? 0) + leaf.areaM2);
		let drawn = drawnByChart.get(leaf.chartKey);
		if (!drawn)
			drawnByChart.set(leaf.chartKey, (drawn = drawnOf(gathered, samples, leaf.chartKey)));
		for (let c = 0; c < CHANNELS; c++) gatheredNoise += drawn[c]! * leaf.areaM2;
		for (let c = 0; c < CHANNELS; c++)
			gatheredSignal += 2 * (leaf.flux[c] ?? 0) * density[c]! + density[c]! ** 2 * leaf.areaM2;
	}
	const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
	const objectives = targets.objectives.map((objective): Ws6PhotonObjective => {
		const { channel, leaves: own, kind } = objective;
		const chartKey = leaves[own[0]!]!.chartKey;
		let light = 0;
		if (kind === 'peak') light = byChart.get(chartKey)![channel]!;
		else
			for (const k of own) light += byChart.get(leaves[k]!.chartKey)![channel]! * leaves[k]!.areaM2;
		const chart = byChart.get(chartKey)![channel]! * (kind === 'peak' ? 1 : areaOf.get(chartKey)!);
		// Cells draw by themselves: a sum over them adds their variances.
		let fixed = 0;
		if (kind === 'peak') fixed = drawnByChart.get(chartKey)![channel]!;
		else
			for (const k of own)
				fixed += drawnByChart.get(leaves[k]!.chartKey)![channel]! * leaves[k]!.areaM2 ** 2;
		return {
			fixed,
			target: Math.max(
				objective.fraction * (total(objective.scaleBySource) + light),
				objective.floorFraction * (total(objective.floorBySource) + chart),
			),
			variance: objective.varianceBySource ?? [],
		};
	});
	return { objectives, gatheredSignal, gatheredNoise };
}

/** What a design keeps for the sealing of its plan, to give roots above the base count by. */
export type Ws6PhotonDesign = {
	readonly objectives: readonly Ws6PhotonObjective[];
	/** The order of the variances of each objective. */
	readonly sourceIds: readonly string[];
	/** Squared field value integrated over the receivers, gathered light and all. */
	readonly signal: number;
	/** Squared field error of the drawn gathered light. */
	readonly gatheredNoise: number;
	readonly fieldPilot: Ws6FieldPilot;
};

export function ws6PhotonDesign(
	targets: Ws6TerminalTargets,
	leaves: readonly Ws6GoalLeaf[],
	gathered: Ws6GatherPilot | null,
	fieldPilot: Ws6FieldPilot,
	samples: Ws6GatherSamples | null = null,
): Ws6PhotonDesign {
	const { objectives, gatheredSignal, gatheredNoise } = ws6PhotonGoals(
		targets,
		leaves,
		gathered,
		samples,
	);
	return {
		objectives,
		sourceIds: targets.sourceIds,
		signal: ws6PilotSignal(fieldPilot) + gatheredSignal,
		gatheredNoise,
		fieldPilot,
	};
}

/**
 * The roots of each source under its design. Only a source whose base count the budget cut at the
 * cap may have more, up to the headroom; all sources together keep to the work of the budget.
 */
export function ws6PhotonRoots(
	design: Ws6PhotonDesign,
	planned: ReadonlyMap<string, number>,
	budget: {
		/** Roots that the budget gives a source by itself. */
		readonly cap: number;
		readonly headroom: number;
		readonly workMultiple: number;
	},
): ReadonlyMap<string, number> {
	const pilots = new Map(design.fieldPilot.sources.map((source) => [source.sourceId, source]));
	const roots = allocateWs6Photons({
		sources: design.sourceIds.map((id) => {
			const base = planned.get(id)!;
			return {
				baseRoots: base,
				maxRoots: base >= budget.cap ? base * budget.headroom : base,
				broad: pilots.get(id)!.broad,
				rootNoise: pilots.get(id)!.rootNoise,
			};
		}),
		objectives: design.objectives,
		signal: design.signal,
		fixedNoise: design.gatheredNoise,
		workRoots: budget.workMultiple * budget.cap * design.sourceIds.length,
	});
	return new Map(design.sourceIds.map((id, i) => [id, roots[i]!] as const));
}
