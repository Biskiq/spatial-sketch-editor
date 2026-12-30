/**
 * G4 Stage 6b WS6-correct · production targets from the design pilot.
 *
 * Every mean, variance, peak and work figure comes from the same R=8 pilot
 * block, zeros included. The block never enters the estimate.
 */
import type { ReceiverMesh } from './receiver-coverage';
import { drainSteps, sortedSteps } from '../optics/cooperative';

import type { Ws6ValidationRegionSummary, Ws6ValidationVarianceSummary } from './ws6-adaptive-mesh';
import { ws6FieldTargetsUnder, type Ws6FieldPilot } from './ws6-field-targets';
import type {
	Ws6TerminalObjective,
	Ws6TerminalTargets,
	Ws6SparseReplicateSums,
} from './ws6-terminal-checks';
import {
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
	/** What those targets follow from, also under other gains. */
	readonly fieldPilot: Ws6FieldPilot | null;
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
			varianceBySource: sourceIds.map((id) => objective.vBySource[id]!),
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
			freezeLinear(region.leafIds, channel, fluxBySource(region, channel), floors);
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
			fieldPilot: null,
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
	/** Of each pair of sources; the field is lit by all of them together. */
	const products = new Float64Array(sourceIds.length ** 2);
	const rootNoise = sourceIds.map(() => 0);
	const channelsOf = sourceIds.map((id) => input.leafChannelsBySource[id]);
	let summed = 0;
	for (const [leafId, area] of areaByLeaf) {
		if (++summed % 1024 === 0) yield;
		const own = channelsOf.map((leaves) => leaves?.[leafId]);
		for (let channel = 0; channel < input.channelCount; channel++) {
			for (let i = 0; i < own.length; i++) {
				const summary = own[i]?.[channel];
				if (!summary) continue;
				rootNoise[i]! += summary.variance / area;
				for (let j = 0; j < own.length; j++)
					products[i * own.length + j]! += (summary.mean * (own[j]?.[channel]?.mean ?? 0)) / area;
				// The square of a noisy mean overstates the signal by its own variance.
				products[i * own.length + i]! -= summary.variance / summary.roots / area;
			}
		}
	}
	const fieldPilot: Ws6FieldPilot = {
		sources: input.sources.map((source, i) => ({
			sourceId: source.sourceId,
			meanWork: source.meanWork,
			rootNoise: rootNoise[i]! * (source.noiseRatio ?? 1),
			broad: source.broad === true,
		})),
		products: [...products],
	};
	return {
		result,
		fieldTargets: ws6FieldTargetsUnder(fieldPilot, input.maxRootsPerSource),
		fieldPilot,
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
