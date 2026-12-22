/**
 * G4 Stage 6b WS6-correct · production targets from the validation block.
 *
 * Every mean, variance, peak and work figure comes from the same fresh R=8
 * validation block, zeros included. The block never enters the estimate.
 */
import type { ReceiverMesh } from './receiver-coverage';
import { drainSteps } from './receiver-support-forest';
import type { Ws6ValidationRegionSummary, Ws6ValidationVarianceSummary } from './ws6-adaptive-mesh';
import type { Ws6TerminalObjective, Ws6TerminalTargets } from './ws6-terminal-checks';
import {
	allocateWs6Targets,
	applyWs6SparseScreen,
	createWs6FluxObjective,
	createWs6IntegratedShapeObjective,
	createWs6PeakObjective,
	type Ws6AllocationObjective,
	type Ws6AllocationResult,
	type Ws6ObjectiveCreateResult,
	type Ws6PilotMoments,
} from './ws6-allocation';

export type Ws6ValidationAllocationSource = {
	readonly sourceId: string;
	/** Validation mean work per root. */
	readonly meanWork: number;
	/** Admitted casters without an analytic exclusion for this source. */
	readonly requiredCasters: readonly string[];
	/** Downstream root sums per caster per validation replicate (positive roots only). */
	readonly casterRootSums: ReadonlyMap<string, readonly (readonly number[])[]>;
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
	readonly sources: readonly Ws6ValidationAllocationSource[];
	/** Charts scored by any pilot of this design, including discovery and A/B. */
	readonly litChartKeys: ReadonlySet<string>;
	readonly replicateCount: number;
};

export type Ws6ValidationAllocation = {
	readonly result: Ws6AllocationResult;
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
	const flux = (region: Ws6ValidationRegionSummary, channel: number): number =>
		sourceIds.reduce((sum, id) => sum + (region.channelsBySource[id]?.[channel]?.mean ?? 0), 0);

	const charts = input.regions.filter((region) => region.regionKind === 'chart-component');
	const chartByLeaf = new Map<string, Ws6ValidationRegionSummary>();
	for (const chart of charts) for (const leafId of chart.leafIds) chartByLeaf.set(leafId, chart);

	const objectives: Ws6AllocationObjective[] = [];
	const leafIndex = new Map([...areaByLeaf.keys()].sort().map((id, index) => [id, index] as const));
	const terminal: Ws6TerminalObjective[] = [];
	const fluxBySource = (region: Ws6ValidationRegionSummary, channel: number) =>
		sourceIds.map((id) => Math.abs(region.channelsBySource[id]?.[channel]?.mean ?? 0));
	const densityBySource = (leafId: string, channel: number) =>
		sourceIds.map(
			(id) => Math.abs(leafSummary(id, leafId, channel).mean) / areaByLeaf.get(leafId)!,
		);
	/** Freeze the scale of a linear objective the allocator just accepted. */
	const freezeLinear = (
		leafIds: readonly string[],
		channel: number,
		scaleBySource: readonly number[],
		floorBySource: readonly number[],
	): void => {
		const objective = objectives.at(-1);
		if (failure || !objective || (objective.kind !== 'flux' && objective.kind !== 'peak')) return;
		terminal.push({
			objectiveId: objective.objectiveId,
			kind: objective.kind,
			regionKind: objective.regionKind,
			channel,
			leaves: leafIds.map((id) => leafIndex.get(id)!),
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
			const chartAbsoluteFlux = flux(chart, channel);
			const pilotRootValuesBySource: Record<string, Ws6PilotMoments> = {};
			for (const id of sourceIds)
				pilotRootValuesBySource[id] = region.channelsBySource[id]?.[channel] ?? ZERO;
			push(
				createWs6FluxObjective({
					objectiveId: `flux:${region.regionId}:c${channel}`,
					regionId: region.regionId,
					regionKind: region.regionKind,
					pilotRootValuesBySource,
					gainsBySource,
					chartAbsoluteFlux,
					// A chart lit in another pilot but empty here is sparse support, not darkness.
					potentiallyLit: isChart && !observed && litElsewhere,
				}),
			);
			freezeLinear(
				region.leafIds,
				channel,
				fluxBySource(region, channel),
				fluxBySource(chart, channel),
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
			labels: [],
			terminalTargets: null,
		};

	yield;
	const result = allocateWs6Targets({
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
	return {
		result,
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
