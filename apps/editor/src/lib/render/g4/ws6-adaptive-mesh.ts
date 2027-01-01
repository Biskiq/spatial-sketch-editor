/**
 * G4 Stage 6b WS6-correct · applying and summarising the adaptive partition.
 *
 * `ws6-partition-choice` decides which cells split. This module applies those
 * splits with 2:1 closure through `refineReceiverMesh` and summarises pilot
 * variance on the result. The ordered split rounds are an immutable replay
 * descriptor: a continuation rebuilds the same base mesh and applies the same
 * rounds to obtain the identical partition.
 */
import { cellFinder } from './receiver-v1-geometry';
import { createChartBoxIndex, type ChartBoxIndex } from './chart-box-index';
import type { ChartBox } from './chart-geometry';
import { encodeCanonicalTuple } from './contract';
import { diffPageDirectories, type ResidentPageDirectory } from './resident-pages';
import type { Point2 } from './chart-geometry';
import { sortedSteps, type SliceClock } from '../optics/cooperative';
import {
	leafPatchKeyOf,
	refineReceiverMesh,
	refineReceiverMeshCooperative,
	type ReceiverCell,
	type ReceiverMesh,
	type ReceiverRefineOptions,
	type ReceiverRefineRequest,
	type ReceiverRefineResult,
} from './receiver-coverage';
import { WS6_MAX_SUPPORT_DEPTH } from './receiver-support-forest';
import {
	chooseWs6PartitionSteps,
	partitionMomentsSteps,
	type PartitionMoments,
} from './ws6-partition-choice';

export const WS6_ADAPTIVE_FLOOR_M = 0.0009765625;
const MAX_ADAPTIVE_DEPTH = WS6_MAX_SUPPORT_DEPTH;

/** A mesh refinement the running design needs; every other yield is a pause. */
type RefineCall = {
	readonly mesh: ReceiverMesh;
	readonly requests: readonly ReceiverRefineRequest[];
	readonly options: ReceiverRefineOptions;
};

/**
 * One design algorithm with two drivers. It yields `undefined` where it may
 * pause and a `RefineCall` where it needs a refined mesh, so the direct and the
 * cooperative entry points cannot diverge.
 */
export type Ws6MeshSteps<T> = Generator<
	RefineCall | undefined,
	T,
	ReceiverRefineResult | undefined
>;

function* refineMesh(
	mesh: ReceiverMesh,
	requests: readonly ReceiverRefineRequest[],
	options: ReceiverRefineOptions,
): Ws6MeshSteps<ReceiverRefineResult> {
	return (yield { mesh, requests, options })!;
}

function* paused<T>(steps: Generator<void, T, void>): Ws6MeshSteps<T> {
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
		yield undefined;
	}
}

function drainMeshSteps<T>(steps: Ws6MeshSteps<T>): T {
	let step = steps.next();
	while (!step.done) {
		const call = step.value;
		step = steps.next(call && refineReceiverMesh(call.mesh, call.requests, call.options));
	}
	return step.value;
}

/** Run a design algorithm on the slice clock; `null` when cancelled. */
export async function runWs6MeshSteps<T>(
	steps: Ws6MeshSteps<T>,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<{ readonly value: T } | null> {
	let step = steps.next();
	while (!step.done) {
		const call = step.value;
		if (call) {
			const refined = await refineReceiverMeshCooperative(
				call.mesh,
				call.requests,
				call.options,
				clock,
				shouldStop,
			);
			if (!refined) return null;
			step = steps.next(refined);
		} else {
			if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
			step = steps.next();
		}
	}
	return { value: step.value };
}

export type Ws6ReceiverObservation = {
	readonly cellId: string;
	readonly pointChart: Point2;
	/** Nonnegative ranking scalar for this root's deposit in this cell. */
	readonly weight: number;
	/** Optional luminance-weighted score used for validation variance proxies. */
	readonly lumaWeight?: number;
	/** Optional per-channel absolute scores (linear RGB or spectral lanes) for allocation. */
	readonly channelWeights?: readonly number[];
	readonly rootId: string;
	/** Optional first-caster attribution used by validation diagnostics. */
	readonly casterId?: string;
};

export type Ws6CasterEvidence = {
	readonly scoredRoots: number;
	readonly ess: number;
};

/** One source's pilot, split by replicate parity into independent halves. */
export type Ws6PilotStream = {
	readonly sourceId: string;
	/** Launched roots in each half, misses included. */
	readonly roots: number;
	readonly a: readonly Ws6ReceiverObservation[];
	readonly b: readonly Ws6ReceiverObservation[];
};

export type Ws6AdaptivePartitionResult =
	| {
			readonly ok: true;
			readonly refined: boolean;
			readonly mesh: ReceiverMesh;
			readonly splitRounds: readonly (readonly string[])[];
			/** Base cells that split, addressed on their chart's base grid. */
			readonly splitRegions: readonly Ws6ValidationRegionVote[];
			readonly rejectedRequests: readonly { readonly cellId: string; readonly reason: string }[];
			readonly labels: readonly string[];
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function compareCodeUnits(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

type ChartLayout = {
	readonly chartKey: string;
	readonly minU: number;
	readonly minV: number;
	readonly extentU: number;
	readonly extentV: number;
	readonly basePitchM: number;
	readonly sideM: number;
	readonly baseResolution: number;
	readonly leaves: readonly ReceiverCell[];
};

/**
 * Base tile edge of one chart: the largest leaf edge. Clipped boundary leaves and
 * already split leaves are smaller, so a median would drift with refinement.
 */
function geometryBasePitch(cells: readonly ReceiverCell[]): number {
	let pitch = 0;
	for (const cell of cells) {
		const edge = Math.max(cell.bounds.uMax - cell.bounds.uMin, cell.bounds.vMax - cell.bounds.vMin);
		if (Number.isFinite(edge) && edge > pitch) pitch = edge;
	}
	return pitch;
}

function chartLayouts(mesh: ReceiverMesh): readonly ChartLayout[] {
	const byChart = new Map<string, ReceiverCell[]>();
	for (const cell of mesh.cells) {
		if (!cell.isLeaf) continue;
		const list = byChart.get(cell.chartKey) ?? [];
		list.push(cell);
		byChart.set(cell.chartKey, list);
	}
	const layouts: ChartLayout[] = [];
	for (const chartKey of [...byChart.keys()].sort(compareCodeUnits)) {
		const leaves = byChart.get(chartKey)!.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
		let minU = Number.POSITIVE_INFINITY;
		let minV = Number.POSITIVE_INFINITY;
		let maxU = Number.NEGATIVE_INFINITY;
		let maxV = Number.NEGATIVE_INFINITY;
		for (const cell of leaves) {
			minU = Math.min(minU, cell.bounds.uMin);
			minV = Math.min(minV, cell.bounds.vMin);
			maxU = Math.max(maxU, cell.bounds.uMax);
			maxV = Math.max(maxV, cell.bounds.vMax);
		}
		const extentU = maxU - minU;
		const extentV = maxV - minV;
		const basePitchM = geometryBasePitch(leaves);
		if (!(extentU > 0) || !(extentV > 0) || !(basePitchM > 0)) continue;
		const sideExtent = Math.max(extentU, extentV);
		const baseResolution = Math.max(1, Math.ceil(sideExtent / basePitchM - 1e-9));
		layouts.push({
			chartKey,
			minU,
			minV,
			extentU,
			extentV,
			basePitchM,
			sideM: baseResolution * basePitchM,
			baseResolution,
			leaves,
		});
	}
	return layouts;
}

function* applyTargetedSplitSet(
	baseMesh: ReceiverMesh,
	targetIds: ReadonlySet<string>,
	options: {
		readonly maxLiveCells: number;
		readonly maxWork: number;
		readonly maxBytes: number | null;
		readonly maxDepth: number;
	},
): Ws6MeshSteps<{
	readonly mesh: ReceiverMesh;
	readonly rounds: readonly (readonly string[])[];
	readonly limited: boolean;
	readonly rejected: readonly { readonly cellId: string; readonly reason: string }[];
}> {
	let currentMesh = baseMesh;
	const rounds: (readonly string[])[] = [];
	const rejected: { cellId: string; reason: string }[] = [];
	let limited = false;
	let remainingWork = options.maxWork;
	let remainingBytes = options.maxBytes === null ? Number.POSITIVE_INFINITY : options.maxBytes;
	const remainingTarget = new Set(targetIds);
	for (let step = 0; step < MAX_ADAPTIVE_DEPTH + 3; step++) {
		const leaves = currentMesh.cells
			.filter((cell) => cell.isLeaf && remainingTarget.has(cell.cellId))
			.sort((a, b) => a.depth - b.depth || compareCodeUnits(a.cellId, b.cellId));
		if (leaves.length === 0) break;
		const refined = yield* refineMesh(
			currentMesh,
			leaves.map((cell) => ({ cellId: cell.cellId, mode: 'quad' as const })),
			{
				maxDepth: options.maxDepth,
				maxLiveCells: options.maxLiveCells,
				maxWork: remainingWork,
			},
		);
		if (!refined.ok) {
			limited = true;
			rejected.push(...leaves.map((cell) => ({ cellId: cell.cellId, reason: refined.reason })));
			break;
		}
		if (refined.rejected.length > 0) {
			limited = true;
			rejected.push(...refined.rejected);
			for (const rejection of refined.rejected) {
				remainingTarget.delete(rejection.cellId);
				for (const cellId of [...remainingTarget])
					if (cellId.startsWith(`${rejection.cellId}:`)) remainingTarget.delete(cellId);
			}
		}
		if (refined.splitCellIds.length === 0) break;
		const deltaBytes = Math.max(0, refined.mesh.estimatedBytes - currentMesh.estimatedBytes);
		if (options.maxBytes !== null && deltaBytes > remainingBytes + 1e-9) {
			limited = true;
			rejected.push(...leaves.map((cell) => ({ cellId: cell.cellId, reason: 'max-bytes' })));
			break;
		}
		if (options.maxBytes !== null) remainingBytes = Math.max(0, remainingBytes - deltaBytes);
		remainingWork = Math.max(0, remainingWork - refined.work);
		rounds.push(Object.freeze([...refined.splitCellIds]));
		currentMesh = refined.mesh;
	}
	return { mesh: currentMesh, rounds, limited, rejected };
}

export type Ws6AdaptivePartitionInput = {
	readonly mesh: ReceiverMesh;
	/** Production roots per source the partition is chosen for. */
	readonly productionRoots: number;
	readonly maxLiveCells: number;
	readonly maxBytes?: number;
	readonly floorM?: number;
	/** Additional pilot-selected resident-page leaf IDs (from `evaluateAdaptivePageSplits`). */
	readonly extraSplitCellIds?: readonly string[];
} & (
	| { readonly streams: readonly Ws6PilotStream[] }
	/** Whoever has added the pilots up already has these, of cells down to the same floor. */
	| { readonly moments: PartitionMoments }
);

/** Choose and apply the partition; no production estimate enters. */
export function selectWs6AdaptivePartition(
	input: Ws6AdaptivePartitionInput,
): Ws6AdaptivePartitionResult {
	return drainMeshSteps(ws6AdaptivePartitionSteps(input));
}

/** The same selection as pausable steps. */
export function* ws6AdaptivePartitionSteps(
	input: Ws6AdaptivePartitionInput,
): Ws6MeshSteps<Ws6AdaptivePartitionResult> {
	const { mesh } = input;
	const floorM = input.floorM ?? WS6_ADAPTIVE_FLOOR_M;
	if (!(Number.isFinite(floorM) && floorM > 0))
		return { ok: false, reason: 'invalid-floor', message: 'WS6 partition floor must be positive.' };
	if (input.maxBytes !== undefined && !(input.maxBytes >= 0))
		return {
			ok: false,
			reason: 'invalid-max-bytes',
			message: 'WS6 partition byte budget must be nonnegative.',
		};
	const moments =
		'moments' in input
			? input.moments
			: yield* paused(partitionMomentsSteps({ mesh, streams: input.streams, floorM }));
	const choice = yield* paused(
		chooseWs6PartitionSteps({
			mesh,
			moments,
			productionRoots: input.productionRoots,
			maxLeaves: input.maxLiveCells,
		}),
	);
	const mergedSplitIds: ReadonlySet<string> =
		input.extraSplitCellIds && input.extraSplitCellIds.length > 0
			? new Set([...choice.splitCellIds, ...input.extraSplitCellIds])
			: choice.splitCellIds;
	const applied = yield* applyTargetedSplitSet(mesh, mergedSplitIds, {
		maxLiveCells: input.maxLiveCells,
		maxWork: Number.MAX_SAFE_INTEGER,
		maxBytes: input.maxBytes ?? null,
		maxDepth: mesh.maxDepth + MAX_ADAPTIVE_DEPTH,
	});
	yield;
	const layouts = new Map(chartLayouts(mesh).map((layout) => [layout.chartKey, layout] as const));
	const refined = applied.rounds.length > 0;
	const labels = [refined ? 'ws6-adaptive-refined' : 'ws6-adaptive-base'];
	if (choice.capacityLimited || applied.limited) labels.push('ws6-adaptive-limited');
	return {
		ok: true,
		refined,
		mesh: applied.mesh,
		splitRounds: Object.freeze(applied.rounds.map((round) => Object.freeze([...round]))),
		splitRegions: Object.freeze(
			choice.splitBaseCells.flatMap((cell) => {
				const layout = layouts.get(cell.chartKey);
				if (!layout) return [];
				return [
					Object.freeze({
						chartKey: cell.chartKey,
						level: layout.baseResolution,
						i: Math.round((cell.bounds.uMin - layout.minU) / layout.basePitchM),
						j: Math.round((cell.bounds.vMin - layout.minV) / layout.basePitchM),
					}),
				];
			}),
		),
		rejectedRequests: Object.freeze(applied.rejected.map((entry) => Object.freeze({ ...entry }))),
		labels: Object.freeze(labels),
	};
}

export type Ws6ValidationVarianceSummary = {
	readonly roots: number;
	readonly observedRoots: number;
	readonly mean: number;
	readonly variance: number;
	readonly allZero: boolean;
};

/** What most lights leave in most regions: nothing. One object says so for all of them. */
const darkSummaries = new Map<number, Ws6ValidationVarianceSummary>();
function darkSummary(roots: number): Ws6ValidationVarianceSummary {
	let dark = darkSummaries.get(roots);
	if (!dark) {
		dark = Object.freeze({ roots, observedRoots: 0, mean: 0, variance: 0, allZero: true });
		darkSummaries.set(roots, dark);
	}
	return dark;
}

/** Per-root mean and unbiased variance over all launched roots, zeros included. */
function summarizeRootTotals(
	totals: ReadonlyMap<string, Float64Array> | undefined,
	channel: number,
	totalRoots: number,
): Ws6ValidationVarianceSummary {
	let sum = 0;
	let observedRoots = 0;
	for (const values of totals?.values() ?? []) {
		const value = values[channel]!;
		if (value > 0) {
			sum += value;
			observedRoots += 1;
		}
	}
	if (observedRoots === 0) return darkSummary(totalRoots);
	const mean = sum / totalRoots;
	let squares = (totalRoots - observedRoots) * mean * mean;
	for (const values of totals?.values() ?? []) {
		const value = values[channel]!;
		if (value > 0) squares += (value - mean) ** 2;
	}
	return Object.freeze({
		roots: totalRoots,
		observedRoots,
		mean,
		variance: totalRoots > 1 ? squares / (totalRoots - 1) : 0,
		allZero: false,
	});
}

export type Ws6ValidationRegionKind =
	| 'chart-component'
	| 'voted-interior'
	| 'base-tile'
	| 'd1-patch'
	| 'display-footprint';

export type Ws6DisplayFootprint = {
	readonly footprintId: string;
	readonly chartKey?: string;
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

/**
 * Fixed display footprints of the current support: world-aligned chart squares of
 * `edgeM` over every occupied chart. They depend on no camera and no pilot.
 */
export function* fixedWs6DisplayFootprintSteps(
	mesh: ReceiverMesh,
	edgeM: number,
): Generator<void, readonly Ws6DisplayFootprint[], void> {
	if (!(Number.isFinite(edgeM) && edgeM > 0)) return [];
	const footprints = new Map<string, Ws6DisplayFootprint>();
	let scanned = 0;
	for (const cell of mesh.cells) {
		if (++scanned % 256 === 0) yield;
		if (!cell.isLeaf) continue;
		const i = Math.floor(cell.centroidChart[0] / edgeM);
		const j = Math.floor(cell.centroidChart[1] / edgeM);
		const footprintId = encodeCanonicalTuple([cell.chartKey, edgeM, i, j]);
		if (footprints.has(footprintId)) continue;
		footprints.set(
			footprintId,
			Object.freeze({
				footprintId,
				chartKey: cell.chartKey,
				minU: i * edgeM,
				maxU: (i + 1) * edgeM,
				minV: j * edgeM,
				maxV: (j + 1) * edgeM,
			}),
		);
	}
	return Object.freeze([...footprints.values()]);
}

export type Ws6ValidationRegionVote = {
	readonly chartKey?: string;
	readonly level: number;
	readonly i: number;
	readonly j: number;
};

export type Ws6ValidationRegionSummary = {
	readonly regionId: string;
	readonly regionKind: Ws6ValidationRegionKind;
	readonly chartKey: string | null;
	readonly bounds: {
		readonly uMin: number;
		readonly uMax: number;
		readonly vMin: number;
		readonly vMax: number;
	} | null;
	readonly leafIds: readonly string[];
	/** Luminance-weighted summary per source. */
	readonly bySource: Readonly<Record<string, Ws6ValidationVarianceSummary>>;
	/** One summary per physical power channel per source. */
	readonly channelsBySource: Readonly<Record<string, readonly Ws6ValidationVarianceSummary[]>>;
};

export type Ws6ValidationRegionVarianceResult =
	| {
			readonly ok: true;
			readonly regions: readonly Ws6ValidationRegionSummary[];
			/** Per-source per-leaf channel summaries; unobserved leaves are omitted. */
			readonly leafChannelsBySource: Readonly<
				Record<string, Readonly<Record<string, readonly Ws6ValidationVarianceSummary[]>>>
			>;
			readonly channelCount: number;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

export type RegionDef = {
	readonly regionId: string;
	readonly regionKind: Ws6ValidationRegionKind;
	readonly chartKey: string | null;
	readonly bounds: {
		readonly uMin: number;
		readonly uMax: number;
		readonly vMin: number;
		readonly vMax: number;
	} | null;
	readonly leafIds: readonly string[];
};

function regionBounds(points: readonly Point2[]) {
	let uMin = Number.POSITIVE_INFINITY;
	let uMax = Number.NEGATIVE_INFINITY;
	let vMin = Number.POSITIVE_INFINITY;
	let vMax = Number.NEGATIVE_INFINITY;
	for (const point of points) {
		uMin = Math.min(uMin, point[0]);
		uMax = Math.max(uMax, point[0]);
		vMin = Math.min(vMin, point[1]);
		vMax = Math.max(vMax, point[1]);
	}
	return { uMin, uMax, vMin, vMax };
}

/**
 * Compute per-region per-root validation sums including unobserved zero roots:
 * each chart/component, each base tile, every nonempty D1 patch, each voted
 * interior box and any supplied fixed display footprints. The validation block
 * supplies both means and variances and never enters the estimate.
 */
export function summarizeWs6ValidationRegionVariance(
	input: Ws6ValidationRegionVarianceInput,
): Ws6ValidationRegionVarianceResult {
	return drainMeshSteps(ws6ValidationRegionVarianceSteps(input));
}

type Ws6ValidationRegionInput = {
	readonly mesh: ReceiverMesh;
	readonly votes?: readonly Ws6ValidationRegionVote[];
	readonly leafPatchKeys?: Readonly<Record<string, string>>;
	readonly displayFootprints?: readonly Ws6DisplayFootprint[];
	/** Optional unified immutable page directory for incremental chart-level reuse. */
	readonly directory?: ResidentPageDirectory;
	/** Optional previous validation regions for O(dirty charts) incremental reuse. */
	readonly previous?: {
		readonly directory: ResidentPageDirectory;
		readonly votesKey: string;
		readonly leafPatchKeys?: Readonly<Record<string, string>>;
		readonly regions: Ws6ValidationRegions;
	} | null;
};

export type Ws6ValidationRegionVarianceInput = Ws6ValidationRegionInput & {
	readonly streams: readonly Ws6PilotStream[];
};

/**
 * What one source left per root in each region and leaf that it lit: the luminance first, then every
 * physical channel. What it did not light is absent.
 */
export type Ws6PilotSpread = {
	readonly sourceId: string;
	/** Launched roots of both halves, misses included. */
	readonly roots: number;
	readonly regions: ReadonlyMap<string, readonly Ws6ValidationVarianceSummary[]>;
	readonly leaves: ReadonlyMap<string, readonly Ws6ValidationVarianceSummary[]>;
};

/** The regions of a mesh, and which of them a point of a leaf belongs to. */
export type Ws6ValidationRegions = {
	/** By id. */
	readonly regions: readonly RegionDef[];
	readonly leafById: ReadonlyMap<string, ReceiverCell>;
	/** Those that hold the leaf whole. */
	readonly ofLeaf: (leaf: ReceiverCell) => readonly string[];
	/** Those that are boxes on its chart, of which a leaf may lie half inside. */
	readonly boxesAt: (chartKey: string, point: Point2) => readonly string[];
	/** Those that touch these bounds. */
	readonly boxesOver: (chartKey: string, bounds: ChartBounds) => readonly RegionDef[];
};

type ChartBounds = {
	readonly uMin: number;
	readonly uMax: number;
	readonly vMin: number;
	readonly vMax: number;
};

const boxOf = ({ uMin, uMax, vMin, vMax }: ChartBounds): ChartBox => ({
	minU: uMin,
	maxU: uMax,
	minV: vMin,
	maxV: vMax,
});

/** The regions of `mesh`, as pausable steps. */
export function* ws6ValidationRegionsSteps(
	input: Ws6ValidationRegionInput,
): Ws6MeshSteps<Ws6ValidationRegions> {
	const votesKeyNow = input.previous ? JSON.stringify(input.votes ?? []) : '';
	let reusableCharts: ReadonlySet<string> | null = null;
	if (input.directory && input.previous && input.previous.votesKey === votesKeyNow) {
		const diff = diffPageDirectories(input.previous.directory, input.directory);
		const samePageAndLeafCounts =
			diff.dirtyPages.length === 0 &&
			input.previous.directory.pageCount === input.directory.pageCount &&
			diff.untouchedLeaves === input.previous.directory.leafCount;
		const resolvedPatch = (
			keys: Readonly<Record<string, string>> | undefined,
			dir: ResidentPageDirectory,
			i: number,
		): string | undefined =>
			keys
				? leafPatchKeyOf(keys, {
						cellId: dir.leafIds[i]!,
						baseCellId: dir.leafBaseCellIds[i]!,
					})
				: undefined;
		let samePatchKeys = input.leafPatchKeys === input.previous.leafPatchKeys;
		if (!samePatchKeys && samePageAndLeafCounts) {
			samePatchKeys = true;
			for (let i = 0; i < input.directory.leafCount; i++) {
				const old = diff.cellThen[i]!;
				if (
					old >= input.previous.directory.leafCount ||
					resolvedPatch(input.leafPatchKeys, input.directory, i) !==
						resolvedPatch(input.previous.leafPatchKeys, input.previous.directory, old)
				) {
					samePatchKeys = false;
					break;
				}
			}
		}
		const prevFpById = new Map<string, RegionDef>();
		for (const r of input.previous.regions.regions) {
			if (r.regionKind === 'display-footprint') {
				prevFpById.set(r.regionId.slice('display-footprint:'.length), r);
			}
		}
		const curFps = input.displayFootprints ?? [];
		const sameFootprints =
			prevFpById.size === curFps.length &&
			curFps.every((fp) => {
				const prev = prevFpById.get(fp.footprintId);
				return (
					prev !== undefined &&
					(prev.chartKey ?? null) === (fp.chartKey ?? null) &&
					prev.bounds !== null &&
					prev.bounds.uMin === fp.minU &&
					prev.bounds.uMax === fp.maxU &&
					prev.bounds.vMin === fp.minV &&
					prev.bounds.vMax === fp.maxV
				);
			});
		if (samePageAndLeafCounts && samePatchKeys && sameFootprints) {
			return input.previous.regions;
		}
		const dirtyCharts = new Set<string>();
		for (let k = 0; k < diff.dirtyPages.length; k++) {
			dirtyCharts.add(input.directory.pages[diff.dirtyPages[k]!]!.chartKey);
		}
		if (input.leafPatchKeys !== input.previous.leafPatchKeys) {
			for (let i = 0; i < input.directory.leafCount; i++) {
				const old = diff.cellThen[i]!;
				if (
					old >= input.previous.directory.leafCount ||
					resolvedPatch(input.leafPatchKeys, input.directory, i) !==
						resolvedPatch(input.previous.leafPatchKeys, input.previous.directory, old)
				) {
					dirtyCharts.add(input.directory.leafChartKeys[i]!);
				}
			}
		}
		const clean = new Set<string>();
		for (const [chartKey, pageIds] of input.directory.chartToPages) {
			const prevPages = input.previous.directory.chartToPages.get(chartKey);
			if (
				!dirtyCharts.has(chartKey) &&
				prevPages !== undefined &&
				prevPages.length === pageIds.length &&
				sameFootprints
			) {
				clean.add(chartKey);
			}
		}
		if (clean.size > 0) reusableCharts = clean;
	}
	const leaves = input.mesh.cells.filter((cell) => cell.isLeaf);
	const leafById = new Map(leaves.map((cell) => [cell.cellId, cell] as const));
	yield;
	const chartLayoutsMap = new Map<
		string,
		{
			readonly chartKey: string;
			readonly minU: number;
			readonly minV: number;
			readonly basePitchM: number;
			readonly baseResolution: number;
			readonly sideM: number;
		}
	>();
	const leavesByChart = new Map<string, ReceiverCell[]>();
	for (const leaf of leaves) {
		const list = leavesByChart.get(leaf.chartKey) ?? [];
		list.push(leaf);
		leavesByChart.set(leaf.chartKey, list);
	}
	for (const [chartKey, chartLeaves] of leavesByChart) {
		yield;
		let minU = Number.POSITIVE_INFINITY;
		let minV = Number.POSITIVE_INFINITY;
		let maxU = Number.NEGATIVE_INFINITY;
		let maxV = Number.NEGATIVE_INFINITY;
		for (const cell of chartLeaves) {
			minU = Math.min(minU, cell.bounds.uMin);
			minV = Math.min(minV, cell.bounds.vMin);
			maxU = Math.max(maxU, cell.bounds.uMax);
			maxV = Math.max(maxV, cell.bounds.vMax);
		}
		const basePitchM = geometryBasePitch(chartLeaves);
		if (!(basePitchM > 0)) continue;
		const baseResolution = Math.max(
			1,
			Math.ceil(Math.max(maxU - minU, maxV - minV) / basePitchM - 1e-9),
		);
		chartLayoutsMap.set(chartKey, {
			chartKey,
			minU,
			minV,
			basePitchM,
			baseResolution,
			sideM: baseResolution * basePitchM,
		});
	}
	const regionMap = new Map<string, RegionDef>();
	const addRegion = (def: RegionDef): void => {
		if (def.leafIds.length === 0 || regionMap.has(def.regionId)) return;
		regionMap.set(def.regionId, def);
	};
	const componentIdsByLeaf = new Map<string, string>();
	for (const component of input.mesh.components) {
		yield;
		const leafIds = component.cellIds
			.filter((cellId) => leafById.has(cellId))
			.sort(compareCodeUnits);
		if (leafIds.length === 0) continue;
		for (const leafId of leafIds) componentIdsByLeaf.set(leafId, component.componentId);
		const bounds = regionBounds(leafIds.map((id) => leafById.get(id)!.centroidChart));
		addRegion({
			regionId: `chart-component:${component.componentId}`,
			regionKind: 'chart-component',
			chartKey: component.chartKeys.length === 1 ? component.chartKeys[0]! : null,
			bounds,
			leafIds,
		});
	}
	const unassignedByComponent = new Map<string, string[]>();
	yield;
	for (const leaf of leaves) {
		if (componentIdsByLeaf.has(leaf.cellId)) continue;
		const key = leaf.connectedComponentId || leaf.chartKey;
		const list = unassignedByComponent.get(key) ?? [];
		list.push(leaf.cellId);
		unassignedByComponent.set(key, list);
	}
	for (const [componentId, ids] of unassignedByComponent) {
		const leafIds = ids.sort(compareCodeUnits);
		addRegion({
			regionId: `chart-component:${componentId}`,
			regionKind: 'chart-component',
			chartKey: null,
			bounds: regionBounds(leafIds.map((id) => leafById.get(id)!.centroidChart)),
			leafIds,
		});
	}
	yield;
	const byBaseTile = new Map<string, string[]>();
	for (const leaf of leaves) {
		const list = byBaseTile.get(leaf.baseCellId) ?? [];
		list.push(leaf.cellId);
		byBaseTile.set(leaf.baseCellId, list);
	}
	for (const baseId of [...byBaseTile.keys()].sort(compareCodeUnits)) {
		yield;
		const leafIds = byBaseTile.get(baseId)!.sort(compareCodeUnits);
		addRegion({
			regionId: `base-tile:${baseId}`,
			regionKind: 'base-tile',
			chartKey: leafById.get(leafIds[0]!)?.chartKey ?? null,
			bounds: regionBounds(leafIds.map((id) => leafById.get(id)!.centroidChart)),
			leafIds,
		});
	}
	const patchByLeaf = new Map<string, string>();
	if (input.leafPatchKeys) {
		for (const leaf of leaves) {
			const patchKey = leafPatchKeyOf(input.leafPatchKeys, leaf);
			if (typeof patchKey === 'string' && patchKey.length > 0)
				patchByLeaf.set(leaf.cellId, patchKey);
		}
		yield;
		const byPatch = new Map<string, string[]>();
		for (const [leafId, patchKey] of patchByLeaf) {
			const list = byPatch.get(patchKey) ?? [];
			list.push(leafId);
			byPatch.set(patchKey, list);
		}
		for (const patchKey of [...byPatch.keys()].sort(compareCodeUnits)) {
			yield;
			const leafIds = byPatch.get(patchKey)!.sort(compareCodeUnits);
			addRegion({
				regionId: `d1-patch:${patchKey}`,
				regionKind: 'd1-patch',
				chartKey: leafById.get(leafIds[0]!)?.chartKey ?? null,
				bounds: regionBounds(leafIds.map((id) => leafById.get(id)!.centroidChart)),
				leafIds,
			});
		}
	}
	const spatialRegionsByChart = new Map<string, RegionDef[]>();
	const spatialRegionsAllCharts: RegionDef[] = [];
	const inside = (bounds: ChartBounds, point: Point2): boolean =>
		point[0] >= bounds.uMin &&
		point[0] <= bounds.uMax &&
		point[1] >= bounds.vMin &&
		point[1] <= bounds.vMax;
	// A regular base has a footprint for every few cells, too many to test against every cell.
	// Skip building spatial grids for unchanged charts whose spatial regions are reused directly.
	const leafGrid = new Map<string, ChartBoxIndex>();
	for (const [chartKey, chartLeaves] of leavesByChart) {
		if (reusableCharts?.has(chartKey)) continue;
		yield;
		leafGrid.set(chartKey, createChartBoxIndex(chartLeaves.map((leaf) => boxOf(leaf.bounds))));
	}
	/** Leaves whose centroid lies in `bounds`, on one chart or on all of them. */
	const leavesInside = (bounds: ChartBounds, chartKey?: string): string[] => {
		const found: string[] = [];
		for (const key of chartKey ? [chartKey] : leavesByChart.keys()) {
			if (!leafGrid.has(key)) {
				leafGrid.set(
					key,
					createChartBoxIndex(leavesByChart.get(key)!.map((leaf) => boxOf(leaf.bounds))),
				);
			}
			for (const at of leafGrid.get(key)?.query(boxOf(bounds)) ?? []) {
				const leaf = leavesByChart.get(key)![at]!;
				if (inside(bounds, leaf.centroidChart)) found.push(leaf.cellId);
			}
		}
		return found.sort(compareCodeUnits);
	};
	const addSpatialRegion = (def: RegionDef): void => {
		if (def.leafIds.length === 0 || regionMap.has(def.regionId) || !def.bounds) return;
		regionMap.set(def.regionId, def);
		if (def.chartKey === null) spatialRegionsAllCharts.push(def);
		else {
			const list = spatialRegionsByChart.get(def.chartKey) ?? [];
			list.push(def);
			spatialRegionsByChart.set(def.chartKey, list);
		}
	};
	if (reusableCharts && input.previous) {
		for (const prevDef of input.previous.regions.regions) {
			if (
				(prevDef.regionKind === 'voted-interior' || prevDef.regionKind === 'display-footprint') &&
				prevDef.chartKey !== null &&
				reusableCharts.has(prevDef.chartKey)
			) {
				addSpatialRegion(prevDef);
			}
		}
	}
	for (const vote of input.votes ?? []) {
		yield;
		if (typeof vote.chartKey !== 'string' || !vote.chartKey) continue;
		if (reusableCharts?.has(vote.chartKey)) continue;
		const layout = chartLayoutsMap.get(vote.chartKey);
		if (!layout) continue;
		if (!Number.isInteger(vote.level) || vote.level <= 0) continue;
		if (!Number.isInteger(vote.i) || !Number.isInteger(vote.j)) continue;
		const pitch = layout.sideM / vote.level;
		if (!(pitch > 0)) continue;
		const bounds = {
			uMin: layout.minU + vote.i * pitch,
			uMax: layout.minU + (vote.i + 1) * pitch,
			vMin: layout.minV + vote.j * pitch,
			vMax: layout.minV + (vote.j + 1) * pitch,
		};
		const leafIds = leavesInside(bounds, vote.chartKey);
		addSpatialRegion({
			regionId: `voted-interior:${vote.chartKey}:${vote.level}:${vote.i}:${vote.j}`,
			regionKind: 'voted-interior',
			chartKey: vote.chartKey,
			bounds,
			leafIds,
		});
	}
	for (const footprint of input.displayFootprints ?? []) {
		if (footprint.chartKey && reusableCharts?.has(footprint.chartKey)) continue;
		yield;
		if (typeof footprint.footprintId !== 'string' || footprint.footprintId.length === 0) continue;
		if (
			!Number.isFinite(footprint.minU) ||
			!Number.isFinite(footprint.maxU) ||
			!Number.isFinite(footprint.minV) ||
			!Number.isFinite(footprint.maxV) ||
			!(footprint.maxU > footprint.minU) ||
			!(footprint.maxV > footprint.minV)
		)
			continue;
		const bounds = {
			uMin: footprint.minU,
			uMax: footprint.maxU,
			vMin: footprint.minV,
			vMax: footprint.maxV,
		};
		const leafIds = leavesInside(bounds, footprint.chartKey);
		addSpatialRegion({
			regionId: `display-footprint:${footprint.footprintId}`,
			regionKind: 'display-footprint',
			chartKey: footprint.chartKey ?? null,
			bounds,
			leafIds,
		});
	}
	yield;
	const regionGrid = new Map<string, ChartBoxIndex>();
	for (const [chartKey, list] of spatialRegionsByChart) {
		yield;
		regionGrid.set(chartKey, createChartBoxIndex(list.map((region) => boxOf(region.bounds!))));
	}
	const sorting = sortedSteps([...regionMap.values()], (a, b) =>
		compareCodeUnits(a.regionId, b.regionId),
	);
	let order = sorting.next();
	for (; !order.done; order = sorting.next()) yield;
	const regions = order.value;
	yield;
	const componentRegionByLeaf = new Map<string, string>();
	const baseRegionByBaseId = new Map<string, string>();
	const patchRegionByPatchKey = new Map<string, string>();
	let sorted = 0;
	for (const region of regions) {
		if ((sorted += 1 + region.leafIds.length) > 4096) {
			sorted = 0;
			yield;
		}
		if (region.regionKind === 'chart-component') {
			for (const leafId of region.leafIds) componentRegionByLeaf.set(leafId, region.regionId);
		} else if (region.regionKind === 'base-tile') {
			const baseId = region.regionId.slice('base-tile:'.length);
			baseRegionByBaseId.set(baseId, region.regionId);
		} else if (region.regionKind === 'd1-patch') {
			patchRegionByPatchKey.set(region.regionId.slice('d1-patch:'.length), region.regionId);
		}
	}
	return {
		regions,
		leafById,
		ofLeaf(leaf) {
			const patchKey = patchByLeaf.get(leaf.cellId);
			return [
				componentRegionByLeaf.get(leaf.cellId),
				baseRegionByBaseId.get(leaf.baseCellId),
				patchKey && patchRegionByPatchKey.get(patchKey),
			].filter((id) => id !== undefined && id !== '') as string[];
		},
		boxesOver: (chartKey, bounds) => [
			...(regionGrid.get(chartKey)?.query(boxOf(bounds)) ?? []).map(
				(index) => spatialRegionsByChart.get(chartKey)![index]!,
			),
			...spatialRegionsAllCharts,
		],
		boxesAt(chartKey, point) {
			const at = { minU: point[0], maxU: point[0], minV: point[1], maxV: point[1] };
			const found: string[] = [];
			for (const index of regionGrid.get(chartKey)?.query(at) ?? []) {
				const region = spatialRegionsByChart.get(chartKey)![index]!;
				if (inside(region.bounds!, point)) found.push(region.regionId);
			}
			for (const region of spatialRegionsAllCharts)
				if (region.bounds && inside(region.bounds, point)) found.push(region.regionId);
			return found;
		},
	};
}

/** What every source of `streams` left in the regions, from the observations themselves. */
export function* ws6PilotSpreadSteps(
	{ regions: _, leafById, ofLeaf, boxesAt }: Ws6ValidationRegions,
	streams: readonly Ws6PilotStream[],
): Ws6MeshSteps<{ readonly channelCount: number; readonly spread: readonly Ws6PilotSpread[] }> {
	let channelCount = 1;
	for (const stream of streams)
		for (const half of [stream.a, stream.b])
			for (const observation of half)
				channelCount = Math.max(channelCount, observation?.channelWeights?.length ?? 1);
	// Slot 0 is the luminance scalar; slots 1..channelCount are physical channels.
	type RootTotals = Map<string, Float64Array>;
	const accumulate = (
		groups: Map<string, RootTotals>,
		groupId: string,
		rootId: string,
		luma: number,
		channels: readonly number[] | undefined,
	): void => {
		let totals = groups.get(groupId);
		if (!totals) {
			totals = new Map();
			groups.set(groupId, totals);
		}
		let values = totals.get(rootId);
		if (!values) {
			values = new Float64Array(channelCount + 1);
			totals.set(rootId, values);
		}
		values[0] = values[0]! + luma;
		if (!channels) values[1] = values[1]! + luma;
		else
			for (let c = 0; c < channels.length; c++) {
				const value = channels[c]!;
				if (Number.isFinite(value) && value > 0) values[c + 1] = values[c + 1]! + value;
			}
	};
	const summarize = function* (groups: ReadonlyMap<string, RootTotals>, roots: number) {
		const summaries = new Map<string, readonly Ws6ValidationVarianceSummary[]>();
		for (const [id, totals] of groups) {
			yield;
			summaries.set(
				id,
				Array.from({ length: channelCount + 1 }, (_, slot) =>
					summarizeRootTotals(totals, slot, roots),
				),
			);
		}
		return summaries;
	};
	const spread: Ws6PilotSpread[] = [];
	for (const stream of streams) {
		const regionTotals = new Map<string, RootTotals>();
		const leafTotals = new Map<string, RootTotals>();
		for (const half of [stream.a, stream.b]) {
			let scanned = 0;
			for (const observation of half) {
				if (++scanned % 64 === 0) yield;
				if (
					!observation ||
					typeof observation.rootId !== 'string' ||
					observation.rootId.length === 0
				)
					continue;
				const leaf = leafById.get(observation.cellId);
				if (!leaf) continue;
				const raw = observation.lumaWeight ?? observation.weight;
				if (!Number.isFinite(raw) || raw <= 0) continue;
				const { rootId, pointChart, channelWeights } = observation;
				const placed = Number.isFinite(pointChart[0]) && Number.isFinite(pointChart[1]);
				const boxes = placed ? boxesAt(leaf.chartKey, pointChart) : [];
				for (const regionId of [...ofLeaf(leaf), ...boxes])
					accumulate(regionTotals, regionId, rootId, raw, channelWeights);
				accumulate(leafTotals, leaf.cellId, rootId, raw, channelWeights);
			}
		}
		const roots = stream.roots * 2;
		spread.push({
			sourceId: stream.sourceId,
			roots,
			regions: yield* paused(summarize(regionTotals, roots)),
			leaves: yield* paused(summarize(leafTotals, roots)),
		});
	}
	return { channelCount, spread };
}

/** The same summary as pausable steps. */
export function* ws6ValidationRegionVarianceSteps(
	input: Ws6ValidationRegionVarianceInput,
): Ws6MeshSteps<Ws6ValidationRegionVarianceResult> {
	if (!Array.isArray(input.streams))
		return { ok: false, reason: 'invalid-streams', message: 'Validation streams must be a list.' };
	const seenSources = new Set<string>();
	for (const stream of input.streams) {
		if (!stream || typeof stream.sourceId !== 'string' || stream.sourceId.length === 0)
			return {
				ok: false,
				reason: 'invalid-source',
				message: 'Validation region variance requires a nonempty source id.',
			};
		if (seenSources.has(stream.sourceId))
			return {
				ok: false,
				reason: 'duplicate-source',
				message: `Validation region variance received duplicate source ${stream.sourceId}.`,
			};
		seenSources.add(stream.sourceId);
		if (!Number.isSafeInteger(stream.roots) || stream.roots < 1)
			return {
				ok: false,
				reason: 'invalid-roots',
				message: 'Validation region variance requires positive integer root counts per half.',
			};
	}
	const regions = yield* ws6ValidationRegionsSteps(input);
	return yield* ws6RegionSummariesSteps(
		regions,
		yield* ws6PilotSpreadSteps(regions, input.streams),
	);
}

function sameVarianceSummary(
	a: Ws6ValidationVarianceSummary | undefined,
	b: Ws6ValidationVarianceSummary,
): boolean {
	if (a === b) return true;
	return (
		a !== undefined &&
		a.roots === b.roots &&
		a.observedRoots === b.observedRoots &&
		a.mean === b.mean &&
		a.variance === b.variance &&
		a.allZero === b.allZero
	);
}

/** Canonical signature of source ids, root counts, and channel count for region summary reuse. */
export function ws6RegionSummarySignature(
	channelCount: number,
	spread: readonly Pick<Ws6PilotSpread, 'sourceId' | 'roots'>[],
): string {
	return `${channelCount}|${spread.map(({ sourceId, roots }) => `${sourceId}:${roots}`).join(',')}`;
}

function sameRegionMembership(prev: Ws6ValidationRegionSummary, region: RegionDef): boolean {
	if (prev.regionKind !== region.regionKind || prev.chartKey !== region.chartKey) return false;
	if (prev.leafIds.length !== region.leafIds.length) return false;
	if (Boolean(prev.bounds) !== Boolean(region.bounds)) return false;
	if (
		prev.bounds &&
		region.bounds &&
		(prev.bounds.uMin !== region.bounds.uMin ||
			prev.bounds.uMax !== region.bounds.uMax ||
			prev.bounds.vMin !== region.bounds.vMin ||
			prev.bounds.vMax !== region.bounds.vMax)
	) {
		return false;
	}
	for (let i = 0; i < region.leafIds.length; i++) {
		if (prev.leafIds[i] !== region.leafIds[i]) return false;
	}
	return true;
}

/** Puts the spread of every source beside the region that it lies in. */
export function* ws6RegionSummariesSteps(
	{ regions }: Ws6ValidationRegions,
	{
		channelCount,
		spread,
	}: { readonly channelCount: number; readonly spread: readonly Ws6PilotSpread[] },
	previous?: {
		readonly summariesByRegionId: ReadonlyMap<string, Ws6ValidationRegionSummary>;
		readonly dirtyObjectives: ReadonlySet<string>;
		readonly signature: string;
	} | null,
	onSummary?: (stats: { readonly reusedRegions: number; readonly rebuiltRegions: number }) => void,
): Ws6MeshSteps<Ws6ValidationRegionVarianceResult> {
	const channelsOf = (slots: readonly Ws6ValidationVarianceSummary[]) =>
		Object.freeze(slots.slice(1));
	const dark = new Map(
		spread.map(({ roots }) => [
			roots,
			Object.freeze(Array.from({ length: channelCount }, () => darkSummary(roots))),
		]),
	);
	const canReuse =
		previous != null && previous.signature === ws6RegionSummarySignature(channelCount, spread);
	let reusedRegions = 0;
	let rebuiltRegions = 0;
	const summaries: Ws6ValidationRegionSummary[] = [];
	for (const region of regions) {
		yield;
		if (canReuse && !previous.dirtyObjectives.has(region.regionId)) {
			const prev = previous.summariesByRegionId.get(region.regionId);
			if (prev && sameRegionMembership(prev, region)) {
				let same = true;
				for (const { sourceId, roots, regions: lit } of spread) {
					const slots = lit.get(region.regionId);
					const main = slots?.[0] ?? darkSummary(roots);
					if (!sameVarianceSummary(prev.bySource[sourceId], main)) {
						same = false;
						break;
					}
					const prevChannels = prev.channelsBySource[sourceId];
					if (!prevChannels || prevChannels.length !== channelCount) {
						same = false;
						break;
					}
					if (!slots) {
						const d = darkSummary(roots);
						for (let c = 0; c < channelCount; c++) {
							if (!sameVarianceSummary(prevChannels[c], d)) {
								same = false;
								break;
							}
						}
					} else {
						for (let c = 0; c < channelCount; c++) {
							if (!sameVarianceSummary(prevChannels[c], slots[c + 1]!)) {
								same = false;
								break;
							}
						}
					}
					if (!same) break;
				}
				if (same) {
					summaries.push(prev);
					reusedRegions++;
					continue;
				}
			}
		}
		rebuiltRegions++;
		const bySource: Record<string, Ws6ValidationVarianceSummary> = {};
		const channelsBySource: Record<string, readonly Ws6ValidationVarianceSummary[]> = {};
		for (const { sourceId, roots, regions: lit } of spread) {
			const slots = lit.get(region.regionId);
			bySource[sourceId] = slots?.[0] ?? darkSummary(roots);
			channelsBySource[sourceId] = slots ? channelsOf(slots) : dark.get(roots)!;
		}
		summaries.push(
			Object.freeze({
				regionId: region.regionId,
				regionKind: region.regionKind,
				chartKey: region.chartKey,
				bounds: region.bounds ? Object.freeze({ ...region.bounds }) : null,
				leafIds: Object.freeze([...region.leafIds]),
				bySource: Object.freeze(bySource),
				channelsBySource: Object.freeze(channelsBySource),
			}),
		);
	}
	onSummary?.({ reusedRegions, rebuiltRegions });
	const leafChannelsBySource: Record<
		string,
		Readonly<Record<string, readonly Ws6ValidationVarianceSummary[]>>
	> = {};
	for (const { sourceId, leaves } of spread) {
		const out: Record<string, readonly Ws6ValidationVarianceSummary[]> = {};
		for (const leafId of [...leaves.keys()].sort(compareCodeUnits)) {
			yield;
			out[leafId] = channelsOf(leaves.get(leafId)!);
		}
		leafChannelsBySource[sourceId] = Object.freeze(out);
	}
	return {
		ok: true,
		regions: Object.freeze(summaries),
		leafChannelsBySource: Object.freeze(leafChannelsBySource),
		channelCount,
	};
}

/**
 * Replay an ordered split-round descriptor onto a freshly built base mesh.
 * Every requested cell must still be a leaf in the expected round.
 */
export function replayWs6PartitionRefinement(
	baseMesh: ReceiverMesh,
	splitRounds: readonly (readonly string[])[],
	options: { readonly maxLiveCells?: number; readonly maxWork?: number } = {},
): Ws6AdaptivePartitionResult {
	return drainMeshSteps(ws6PartitionReplaySteps(baseMesh, splitRounds, options));
}

/**
 * The same replay as pausable steps. With `carry` the rounds come from the receivers of an earlier
 * scene: each cell is found by its place, and a split that no longer applies is left out.
 */
export function* ws6PartitionReplaySteps(
	baseMesh: ReceiverMesh,
	splitRounds: readonly (readonly string[])[],
	options: {
		readonly maxLiveCells?: number;
		readonly maxWork?: number;
		readonly carry?: boolean;
	} = {},
): Ws6MeshSteps<Ws6AdaptivePartitionResult> {
	let currentMesh = baseMesh;
	const rounds: (readonly string[])[] = [];
	let remainingWork = options.maxWork ?? Number.MAX_SAFE_INTEGER;
	for (const planned of splitRounds) {
		let round = planned;
		if (options.carry) {
			const find = cellFinder(
				currentMesh.cells.filter((cell) => cell.isLeaf).map((cell) => cell.cellId),
			);
			round = [...new Set(planned.map(find))].filter((id) => id !== undefined);
			if (round.length === 0) continue;
		}
		if (round.length === 0)
			return {
				ok: false,
				reason: 'empty-split-round',
				message: 'Partition replay round is empty.',
			};
		const leafIds = new Set(
			currentMesh.cells.filter((cell) => cell.isLeaf).map((cell) => cell.cellId),
		);
		for (const cellId of round) {
			if (!leafIds.has(cellId))
				return {
					ok: false,
					reason: 'split-cell-not-leaf',
					message: `Partition replay expects leaf ${cellId} but it is not a current leaf.`,
				};
		}
		const refined = yield* refineMesh(
			currentMesh,
			round.map((cellId) => ({ cellId, mode: 'quad' as const })),
			{
				maxDepth: baseMesh.maxDepth + MAX_ADAPTIVE_DEPTH,
				maxLiveCells: options.maxLiveCells ?? Math.max(currentMesh.leafCount * 4, 4096),
				maxWork: remainingWork,
			},
		);
		if (!refined.ok) return { ok: false, reason: refined.reason, message: refined.message };
		if (options.carry && refined.splitCellIds.length === 0) continue;
		if ((refined.rejected.length > 0 && !options.carry) || refined.splitCellIds.length === 0)
			return {
				ok: false,
				reason: 'split-round-rejected',
				message: `Partition replay round was rejected: ${refined.rejected.map((r) => `${r.cellId}:${r.reason}`).join(',')}`,
			};
		remainingWork = Math.max(0, remainingWork - refined.work);
		rounds.push(Object.freeze([...refined.splitCellIds]));
		currentMesh = refined.mesh;
	}
	return {
		ok: true,
		refined: rounds.length > 0,
		mesh: currentMesh,
		splitRounds: Object.freeze(rounds),
		splitRegions: Object.freeze([]),
		rejectedRequests: Object.freeze([]),
		labels: Object.freeze(
			rounds.length > 0 ? ['ws6-adaptive-replayed', 'ws6-adaptive-replay'] : ['ws6-adaptive-base'],
		),
	};
}
