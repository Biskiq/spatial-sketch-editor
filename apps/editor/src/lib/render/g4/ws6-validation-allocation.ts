/**
 * G4 Stage 6b WS6-correct · production targets from the design pilot.
 *
 * Every mean, variance, peak and work figure comes from the same R=8 pilot
 * block, zeros included. The block never enters the estimate.
 */
import type { ReceiverMesh } from './receiver-coverage';
import { WS6_BROAD_RADIUS_SCALE, ws6RetainedNoise } from './receiver-bandwidth';
import { drainSteps, sortedSteps } from '../optics/cooperative';

import type { Ws6ValidationRegionSummary, Ws6ValidationVarianceSummary } from './ws6-adaptive-mesh';
import type {
	Ws6TerminalObjective,
	Ws6TerminalTargets,
	Ws6SparseReplicateSums,
} from './ws6-terminal-checks';
import {
	WS6_BASE_ROOTS,
	WS6_TARGET_CAP_ROOTS,
	allocateWs6TargetsSteps,
	applyWs6SparseScreen,
	createWs6FluxObjective,
	createWs6IntegratedShapeObjective,
	createWs6PeakObjective,
	plainWs6FluxObjective,
	type Ws6AllocationObjective,
	type Ws6AllocationResult,
	type Ws6ObjectiveCreateResult,
	type Ws6PilotMoments,
} from './ws6-allocation';

export type Ws6ValidationAllocationSource = {
	readonly sourceId: string;
	/** Validation mean work per root. */
	readonly meanWork: number;
	/** Reconstructed over the wider radius of `WS6_BROAD_RADIUS_SCALE`. */
	readonly broad?: boolean;
	/** Field noise of a production root against one of the pilot, when paths aim differently. */
	readonly noiseRatio?: number;
	/** Admitted casters without an analytic exclusion for this source. */
	readonly requiredCasters: readonly string[];
	/** Downstream root sums per caster per validation replicate (positive roots only), or what they add up to. */
	readonly casterRootSums: ReadonlyMap<
		string,
		readonly (readonly number[] | Readonly<Ws6SparseReplicateSums>)[]
	>;
	/** Casters scored by any pilot of this design. */
	readonly observedCasters: readonly string[];
};

const ZERO: Ws6ValidationVarianceSummary = {
	roots: 2,
	observedRoots: 0,
	mean: 0,
	variance: 0,
	allZero: true,
};

/**
 * Relative RMS noise of the reconstructed field at which more roots stop paying. How much of the
 * raw noise reconstruction leaves depends on the radius, so it is predicted per source.
 */
export const WS6_FIELD_NOISE_TARGET = 0.05;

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

/** Relative slack that still counts as a tie with the highest pilot density. */
const PEAK_TIE_SLACK = 1e-12;

export type Ws6ValidationAllocationInput = {
	readonly mesh: ReceiverMesh;
	readonly regions: readonly Ws6ValidationRegionSummary[];
	readonly leafChannelsBySource: Readonly<
		Record<string, Readonly<Record<string, readonly Ws6ValidationVarianceSummary[]>>>
	>;
	readonly channelCount: number;
	/** Budget ceiling per source; field targets stay on the 32,768 × 2^e ladder below it. */
	readonly maxRootsPerSource: number;
	readonly sources: readonly Ws6ValidationAllocationSource[];
	/** Charts scored by any pilot of this design, including discovery and A/B. */
	readonly litChartKeys: ReadonlySet<string>;
	readonly replicateCount: number;
};

export type Ws6ValidationAllocation = {
	readonly result: Ws6AllocationResult;
	/** Roots per source at which the predicted field noise meets its target; may exceed the budget. */
	readonly fieldTargets: Readonly<Record<string, number>>;
	readonly labels: readonly string[];
	readonly terminalTargets: Ws6TerminalTargets | null;
};

export function allocateWs6FromValidation(
	input: Ws6ValidationAllocationInput,
): Ws6ValidationAllocation {
	return drainSteps(ws6ValidationAllocationSteps(input));
}

/** The same allocation, paused after every region. */
export function* ws6ValidationAllocationSteps(
	input: Ws6ValidationAllocationInput,
): Generator<void, Ws6ValidationAllocation, void> {
	const sourceIds = input.sources.map((source) => source.sourceId);
	const gainsBySource = Object.fromEntries(sourceIds.map((id) => [id, 1]));
	const labels = new Set<string>();
	const areaByLeaf = new Map(
		input.mesh.cells
			.filter((cell) => cell.isLeaf)
			.map((cell) => [cell.cellId, Math.max(1e-12, cell.coveredAreaM2)] as const),
	);
	const leafSummary = (sourceId: string, leafId: string, channel: number) =>
		input.leafChannelsBySource[sourceId]?.[leafId]?.[channel] ?? ZERO;
	const density = (leafId: string, channel: number): number => {
		let sum = 0;
		for (const sourceId of sourceIds) sum += leafSummary(sourceId, leafId, channel).mean;
		return sum / areaByLeaf.get(leafId)!;
	};
	const peakOf = (leafIds: readonly string[], channel: number) => {
		let peak = 0;
		for (const leafId of leafIds) peak = Math.max(peak, density(leafId, channel));
		return peak;
	};
	const charts = input.regions.filter((region) => region.regionKind === 'chart-component');
	const sortedSourceIds = [...sourceIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	/** Of each chart and channel its light, and how much of it each source brings. */
	const chartLight = new Map(
		charts.map((chart) => [
			chart,
			Array.from({ length: input.channelCount }, (_, channel) => ({
				flux: sourceIds.reduce(
					(sum, id) => sum + (chart.channelsBySource[id]?.[channel]?.mean ?? 0),
					0,
				),
				floors: sourceIds.map((id) =>
					Math.abs(chart.channelsBySource[id]?.[channel]?.mean ?? 0),
				) as readonly number[],
			})),
		]),
	);
	const chartByLeaf = new Map<string, Ws6ValidationRegionSummary>();
	for (const chart of charts) for (const leafId of chart.leafIds) chartByLeaf.set(leafId, chart);

	const objectives: Ws6AllocationObjective[] = [];
	yield;
	const sortedLeafIds = yield* sortedSteps([...areaByLeaf.keys()], (a, b) =>
		a < b ? -1 : a > b ? 1 : 0,
	);
	const leafIndex = new Map(sortedLeafIds.map((id, index) => [id, index] as const));
	const terminal: Ws6TerminalObjective[] = [];
	const fluxBySource = (region: Ws6ValidationRegionSummary, channel: number) =>
		sourceIds.map((id) => Math.abs(region.channelsBySource[id]?.[channel]?.mean ?? 0));
	const densityBySource = (leafId: string, channel: number) =>
		sourceIds.map(
			(id) => Math.abs(leafSummary(id, leafId, channel).mean) / areaByLeaf.get(leafId)!,
		);
	/** Freeze the scale of a linear objective the allocator just accepted. */
	const placesOf = new Map<readonly string[], readonly number[]>();
	const freezeLinear = (
		leafIds: readonly string[],
		channel: number,
		scaleBySource: readonly number[],
		floorBySource: readonly number[],
	): void => {
		const objective = objectives.at(-1);
		if (failure || !objective || (objective.kind !== 'flux' && objective.kind !== 'peak')) return;
		let leaves = placesOf.get(leafIds);
		if (!leaves) {
			leaves = leafIds.map((id) => leafIndex.get(id)!);
			placesOf.set(leafIds, leaves);
		}
		terminal.push({
			objectiveId: objective.objectiveId,
			kind: objective.kind,
			regionKind: objective.regionKind,
			channel,
			leaves,
			areasM2: objective.kind === 'peak' ? leafIds.map((id) => areaByLeaf.get(id)!) : null,
			fraction: objective.targetFraction ?? 0,
			scaleBySource,
			floorFraction: objective.regionKind === 'chart-component' ? 0 : 0.01,
			floorBySource,
		});
	};
	let failure: { readonly reason: string; readonly message: string } | null = null;
	const push = (created: Ws6ObjectiveCreateResult): void => {
		if (created.ok) objectives.push(created.objective);
		else failure ??= { reason: `objective-${created.reason}`, message: created.message };
	};
	yield;
	for (const region of input.regions) {
		yield;
		const isChart = region.regionKind === 'chart-component';
		const observed = sourceIds.some((id) => (region.bySource[id]?.observedRoots ?? 0) > 0);
		const litElsewhere =
			isChart && region.chartKey !== null && input.litChartKeys.has(region.chartKey);
		// A local region without a validation root has zero mean and variance; its
		// chart objective already accounts for the support.
		if (!observed && !isChart) continue;
		if (!observed) labels.add('ws6-unobserved-chart');
		const chart = isChart ? region : chartByLeaf.get(region.leafIds[0]!);
		if (!chart) continue;
		for (let channel = 0; channel < input.channelCount; channel++) {
			const { flux: chartAbsoluteFlux, floors } = chartLight.get(chart)![channel]!;
			const pilots = sortedSourceIds.map((id) => region.channelsBySource[id]?.[channel] ?? ZERO);
			const named = {
				objectiveId: `flux:${region.regionId}:c${channel}`,
				regionId: region.regionId,
				regionKind: region.regionKind,
				chartAbsoluteFlux,
			};
			// A chart lit in another pilot but empty here is sparse support, not darkness.
			const potentiallyLit = isChart && !observed && litElsewhere;
			const plain = potentiallyLit
				? null
				: plainWs6FluxObjective({ ...named, sourceIds: sortedSourceIds, pilots });
			if (plain) objectives.push(plain);
			else
				push(
					createWs6FluxObjective({
						...named,
						pilotRootValuesBySource: Object.fromEntries(
							sortedSourceIds.map((id, i) => [id, pilots[i]!]),
						),
						gainsBySource,
						potentiallyLit,
					}),
				);
			freezeLinear(
				region.leafIds,
				channel,
				fluxBySource(region, channel),
				floors,
			);
			if (region.regionKind !== 'voted-interior') continue;
			const leafFluxVariancesBySource: Record<string, Record<string, number>> = {};
			const pilotFluxBySource: Record<string, number> = {};
			for (const id of sourceIds) {
				const variances: Record<string, number> = {};
				let leafFlux = 0;
				for (const leafId of region.leafIds) {
					const summary = leafSummary(id, leafId, channel);
					variances[leafId] = summary.variance;
					leafFlux += summary.mean;
				}
				leafFluxVariancesBySource[id] = variances;
				pilotFluxBySource[id] = leafFlux;
			}
			push(
				createWs6IntegratedShapeObjective({
					objectiveId: `shape:${region.regionId}:c${channel}`,
					regionId: region.regionId,
					regionKind: region.regionKind,
					leafFluxVariancesBySource,
					pilotFluxBySource,
					gainsBySource,
					chartAbsoluteFlux,
				}),
			);
			const pilotPeakDensity = peakOf(region.leafIds, channel);
			const chartPeakDensity = peakOf(chart.leafIds, channel);
			const peakLeaves = region.leafIds.filter(
				(leafId) => density(leafId, channel) >= pilotPeakDensity * (1 - PEAK_TIE_SLACK),
			);
			const peakLeafRootDensitiesBySource: Record<string, Record<string, Ws6PilotMoments>> = {};
			for (const id of sourceIds)
				peakLeafRootDensitiesBySource[id] = Object.fromEntries(
					peakLeaves.map((leafId) => {
						const summary = leafSummary(id, leafId, channel);
						const area = areaByLeaf.get(leafId)!;
						return [
							leafId,
							{
								roots: summary.roots,
								mean: summary.mean / area,
								variance: summary.variance / (area * area),
								allZero: summary.allZero,
							},
						];
					}),
				);
			push(
				createWs6PeakObjective({
					objectiveId: `peak:${region.regionId}:c${channel}`,
					regionId: region.regionId,
					regionKind: region.regionKind,
					peakLeafRootDensitiesBySource,
					gainsBySource,
					pilotPeakDensity,
					chartPeakDensity,
				}),
			);
			const chartPeakLeaf = chart.leafIds.find(
				(leafId) => density(leafId, channel) === chartPeakDensity,
			);
			freezeLinear(
				peakLeaves,
				channel,
				densityBySource(peakLeaves[0]!, channel),
				chartPeakLeaf ? densityBySource(chartPeakLeaf, channel) : sourceIds.map(() => 0),
			);
		}
	}
	if (failure)
		return {
			result: { ok: false, ...(failure as { reason: string; message: string }) },
			fieldTargets: {},
			labels: [],
			terminalTargets: null,
		};

	yield;
	const result = yield* allocateWs6TargetsSteps({
		sources: input.sources.map((source) => {
			const observed = new Set(source.observedCasters);
			const flags: string[] = [];
			let sparse = false;
			for (const casterId of source.requiredCasters) {
				if (!observed.has(casterId)) flags.push(`unobserved-caster:${casterId}`);
				const screen = applyWs6SparseScreen(
					source.casterRootSums.get(casterId) ??
						Array.from({ length: input.replicateCount }, () => []),
				);
				if (!screen.sparse) continue;
				sparse = true;
				flags.push(`sparse-caster:${casterId}`);
			}
			if (sparse) labels.add('ws6-sparse-pilot-view');
			return {
				sourceId: source.sourceId,
				validationWork: source.meanWork,
				sparseCasterSupport: sparse,
				whollyUnobservedActiveSupportNoExclusion:
					source.requiredCasters.length > 0 && observed.size === 0,
				unresolvedFlags: flags,
			};
		}),
		objectives,
		replicateCount: input.replicateCount,
	});
	yield;
	let signal = 0;
	const rootNoise = sourceIds.map(() => 0);
	const channelsOf = sourceIds.map((id) => input.leafChannelsBySource[id]);
	let summed = 0;
	for (const [leafId, area] of areaByLeaf) {
		if (++summed % 1024 === 0) yield;
		const own = channelsOf.map((leaves) => leaves?.[leafId]);
		for (let channel = 0; channel < input.channelCount; channel++) {
			let mean = 0;
			let pilotNoise = 0;
			for (let i = 0; i < own.length; i++) {
				const summary = own[i]?.[channel] ?? ZERO;
				mean += summary.mean;
				pilotNoise += summary.variance / summary.roots;
				rootNoise[i]! += summary.variance / area;
			}
			// The square of a noisy mean overstates the signal by its own variance.
			signal += (mean * mean - pilotNoise) / area;
		}
	}
	return {
		result,
		fieldTargets: ws6FieldTargets({
			sources: input.sources.map((source, i) => ({
				sourceId: source.sourceId,
				meanWork: source.meanWork,
				rootNoise: rootNoise[i]! * (source.noiseRatio ?? 1),
				broad: source.broad === true,
			})),
			signal,
			maxRootsPerSource: input.maxRootsPerSource,
		}),
		labels: [...labels].sort(),
		terminalTargets: {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds,
			leafCount: leafIndex.size,
			objectives: terminal,
			requiredCasters: input.sources.map((source) => [...source.requiredCasters]),
		},
	};
}
