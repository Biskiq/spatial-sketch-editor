/**
 * G4 Stage 6b WS6-correct · production adaptive transport mesh selection.
 *
 * Runs the blind independent A/B discovery contrast selector on per-root
 * receiver observations, turns strong votes into haloed refinement requests
 * with `buildRefinementRequestSet`, and applies the accepted quad splits
 * through `refineReceiverMesh`. The returned ordered split rounds are an
 * immutable replay descriptor: a continuation rebuilds the same base mesh
 * and applies the same rounds to obtain the identical adaptive partition.
 */
import { encodeCanonicalTuple } from './contract';
import { clipPolygonToRect, polygonArea, type Point2 } from './chart-geometry';
import type { SliceClock } from '../optics/cooperative';
import {
	refineReceiverMesh,
	refineReceiverMeshCooperative,
	type ReceiverCell,
	type ReceiverMesh,
	type ReceiverRefineOptions,
	type ReceiverRefineRequest,
	type ReceiverRefineResult,
} from './receiver-coverage';
import {
	buildRefinementRequestSet,
	evaluateBoxContrast,
	discoveryVoteSteps,
	WS6_MAX_SUPPORT_DEPTH,
	type DiscoveryObservation,
	type DiscoveryVote,
} from './receiver-support-forest';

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

export type Ws6DiscoveryStream = {
	readonly sourceId: string;
	readonly roots: number;
	readonly a: readonly Ws6ReceiverObservation[];
	readonly b: readonly Ws6ReceiverObservation[];
	/** Casters proved during discovery; a validation caster outside this set is newly found. */
	readonly knownCasters?: readonly string[];
	/** Per-caster scored-root and ESS evidence from the independent A/B split pilots. */
	readonly splitCasterEvidence?: {
		readonly a: Readonly<Record<string, Ws6CasterEvidence>>;
		readonly b: Readonly<Record<string, Ws6CasterEvidence>>;
	};
	/** Requested source gain relative to its reference gain for cross-source priority. */
	readonly relativeGain?: number;
};

export type Ws6WeakBitMap = Readonly<Record<string, number>>;

export type Ws6AdaptivePrior = {
	readonly splitRounds: readonly (readonly string[])[];
	readonly weakBits: Ws6WeakBitMap;
};

export type Ws6AdaptivePartitionResult =
	| {
			readonly ok: true;
			readonly refined: boolean;
			readonly mesh: ReceiverMesh;
			readonly splitRounds: readonly (readonly string[])[];
			readonly votes: readonly DiscoveryVote[];
			readonly rejectedRequests: readonly { readonly cellId: string; readonly reason: string }[];
			readonly labels: readonly string[];
			readonly weakBits: Ws6WeakBitMap;
			readonly coarsenedCellIds: readonly string[];
			readonly retainedPriorCellIds: readonly string[];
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

/**
 * Stable base-quadrant identity (chart, level, i, j) of a receiver point: the
 * same virtual quadrants the spatial planner votes on at its base level. The
 * identity depends only on the base mesh, never on later splits.
 */
export function createWs6BaseQuadrantLocator(baseMesh: ReceiverMesh): {
	readonly quadrantCount: number;
	locate(chartKey: string, point: readonly [number, number]): string | null;
} {
	const layouts = new Map(chartLayouts(baseMesh).map((layout) => [layout.chartKey, layout]));
	return {
		quadrantCount: 4 * baseMesh.leafCount,
		locate(chartKey, point) {
			const layout = layouts.get(chartKey);
			if (!layout) return null;
			const level = 2 * layout.baseResolution;
			const pitch = layout.sideM / level;
			const i = Math.floor((point[0] - layout.minU) / pitch);
			const j = Math.floor((point[1] - layout.minV) / pitch);
			if (!Number.isFinite(i) || !Number.isFinite(j)) return null;
			const clamp = (index: number) => Math.min(level - 1, Math.max(0, index));
			return encodeCanonicalTuple([chartKey, level, clamp(i), clamp(j)]);
		},
	};
}

function probeLevels(layout: ChartLayout, floorM: number): readonly number[] {
	const maxLevel = Math.min(
		layout.baseResolution * 2 ** MAX_ADAPTIVE_DEPTH,
		Math.max(layout.baseResolution, Math.floor(layout.sideM / (8 * Math.max(floorM, 1e-9)))),
	);
	const levels: number[] = [];
	for (let level = layout.baseResolution; level <= maxLevel; level *= 2) {
		levels.push(level);
		if (level > maxLevel / 2) break;
	}
	return levels;
}

function cellChildFractions(cell: ReceiverCell): readonly number[] {
	const bounds = cell.bounds;
	const uMid = (bounds.uMin + bounds.uMax) / 2;
	const vMid = (bounds.vMin + bounds.vMax) / 2;
	const quadrants = [
		{ uMin: bounds.uMin, uMax: uMid, vMin: bounds.vMin, vMax: vMid },
		{ uMin: uMid, uMax: bounds.uMax, vMin: bounds.vMin, vMax: vMid },
		{ uMin: bounds.uMin, uMax: uMid, vMin: vMid, vMax: bounds.vMax },
		{ uMin: uMid, uMax: bounds.uMax, vMin: vMid, vMax: bounds.vMax },
	];
	const areas = quadrants.map((rect) => {
		const clipped = clipPolygonToRect(cell.polygon, rect);
		return clipped.length >= 3 ? Math.max(0, polygonArea(clipped)) : 0;
	});
	const total = areas.reduce((sum, value) => sum + value, 0);
	if (!(total > 0)) return [0.25, 0.25, 0.25, 0.25];
	return areas.map((value) => value / total);
}

function localObservations(
	observations: readonly Ws6ReceiverObservation[],
	layout: ChartLayout,
	leafIds: ReadonlySet<string>,
): readonly DiscoveryObservation[] {
	const out: DiscoveryObservation[] = [];
	for (const observation of observations) {
		if (!leafIds.has(observation.cellId)) continue;
		if (
			!Number.isFinite(observation.pointChart[0]) ||
			!Number.isFinite(observation.pointChart[1]) ||
			!Number.isFinite(observation.weight) ||
			!(observation.weight > 0)
		)
			continue;
		const u = observation.pointChart[0] - layout.minU;
		const v = observation.pointChart[1] - layout.minV;
		if (u < 0 || u >= layout.sideM || v < 0 || v >= layout.sideM) continue;
		out.push({ u, v, weight: observation.weight, rootId: observation.rootId });
	}
	return out;
}

function observationMeanScale(
	observations: readonly DiscoveryObservation[],
	roots: number,
): number {
	if (!(roots > 0) || observations.length === 0) return 0;
	let sum = 0;
	for (const observation of observations) sum += Math.abs(observation.weight);
	return sum / roots;
}

type MergedVote = DiscoveryVote & { readonly chartKey: string; readonly chartSideM: number };

export type Ws6CostRankedCandidate = {
	readonly cellId: string;
	readonly priority: number;
	readonly deltaWork: number;
	readonly deltaBytes: number;
	readonly depth: number;
	readonly chartKey: string;
	readonly row: number;
	readonly column: number;
};

export type Ws6ReservationAnchor = {
	readonly groupKey: string;
	readonly cellId: string;
};

export type Ws6CostRankedOrder = {
	readonly orderedCellIds: readonly string[];
	readonly reservedCellIds: readonly string[];
};

function costRankedCandidateScore(
	candidate: Ws6CostRankedCandidate,
	workFree: number,
	bytesFree: number,
): number {
	const benefit = Math.max(0, candidate.priority);
	if (!(benefit > 0)) return 0;
	const workTerm = Number.isFinite(workFree)
		? Math.max(1, candidate.deltaWork) / Math.max(1e-300, workFree)
		: 0;
	const byteTerm =
		Number.isFinite(bytesFree) && bytesFree > 0 ? Math.max(1, candidate.deltaBytes) / bytesFree : 0;
	const cost = Math.max(1e-300, byteTerm + workTerm);
	return benefit / cost;
}

/**
 * Rank indivisible single splits by normalized benefit divided by weighted
 * work/byte cost, after reserving 1/8 of the round quota for the first
 * feasible strong vote per source/caster/remote-component group in code-unit
 * order. Unspent reservation quota is released back to the general ranking.
 */
export function orderWs6CostRankedSplits(input: {
	readonly candidates: readonly Ws6CostRankedCandidate[];
	readonly anchors: readonly Ws6ReservationAnchor[];
	readonly workFree: number;
	readonly bytesFree: number;
	readonly workBudget: number;
	readonly bytesBudget: number | null;
}): Ws6CostRankedOrder {
	const workFree =
		Number.isFinite(input.workFree) && input.workFree > 0
			? input.workFree
			: Number.POSITIVE_INFINITY;
	const bytesFree =
		Number.isFinite(input.bytesFree) && input.bytesFree > 0
			? input.bytesFree
			: Number.POSITIVE_INFINITY;
	const byId = new Map(input.candidates.map((candidate) => [candidate.cellId, candidate] as const));
	const sorted = [...input.candidates].sort((a, b) => {
		const scoreA = costRankedCandidateScore(a, workFree, bytesFree);
		const scoreB = costRankedCandidateScore(b, workFree, bytesFree);
		if (scoreB !== scoreA) return scoreB - scoreA;
		if (b.priority !== a.priority) return b.priority - a.priority;
		if (a.depth !== b.depth) return a.depth - b.depth;
		const chart = compareCodeUnits(a.chartKey, b.chartKey);
		if (chart !== 0) return chart;
		if (a.row !== b.row) return a.row - b.row;
		if (a.column !== b.column) return a.column - b.column;
		return compareCodeUnits(a.cellId, b.cellId);
	});
	const reserved: string[] = [];
	const reservedSet = new Set<string>();
	const workQuota = Math.max(0, Number.isFinite(input.workBudget) ? input.workBudget : 0) / 8;
	const bytesQuota =
		input.bytesBudget !== null && Number.isFinite(input.bytesBudget)
			? Math.max(0, input.bytesBudget) / 8
			: Number.POSITIVE_INFINITY;
	let reservedWork = 0;
	let reservedBytes = 0;
	const anchors = [...input.anchors].sort((a, b) => compareCodeUnits(a.groupKey, b.groupKey));
	for (const anchor of anchors) {
		const candidate = byId.get(anchor.cellId);
		if (!candidate || reservedSet.has(candidate.cellId)) continue;
		const costWork = Math.max(1, candidate.deltaWork);
		const costBytes = Math.max(1, candidate.deltaBytes);
		if (
			reservedWork + costWork <= workQuota + 1e-9 &&
			reservedBytes + costBytes <= bytesQuota + 1e-9
		) {
			reservedSet.add(candidate.cellId);
			reserved.push(candidate.cellId);
			reservedWork += costWork;
			reservedBytes += costBytes;
		}
	}
	const ordered = [
		...reserved,
		...sorted
			.filter((candidate) => !reservedSet.has(candidate.cellId))
			.map((candidate) => candidate.cellId),
	];
	return Object.freeze({
		orderedCellIds: Object.freeze(ordered),
		reservedCellIds: Object.freeze(reserved),
	});
}

function compareGroupVotes(a: MergedVote, b: MergedVote): number {
	if (b.priority !== a.priority) return b.priority - a.priority;
	const chart = compareCodeUnits(a.chartKey, b.chartKey);
	if (chart !== 0) return chart;
	if (a.level !== b.level) return a.level - b.level;
	if (a.j !== b.j) return a.j - b.j;
	if (a.i !== b.i) return a.i - b.i;
	return 0;
}

function dominantVoteGroup(input: {
	readonly stream: Ws6DiscoveryStream;
	readonly vote: DiscoveryVote;
	readonly layout: ChartLayout;
	readonly leafById: ReadonlyMap<string, ReceiverCell>;
}): { readonly casterId: string; readonly component: string } {
	const { stream, vote, layout, leafById } = input;
	const pitch = layout.sideM / vote.level;
	const uMin = layout.minU + vote.i * pitch;
	const vMin = layout.minV + vote.j * pitch;
	const uMax = uMin + pitch;
	const vMax = vMin + pitch;
	const casterTotals = new Map<string, number>();
	const componentTotals = new Map<string, number>();
	for (const half of [stream.a, stream.b]) {
		for (const observation of half) {
			if (!observation || typeof observation.cellId !== 'string') continue;
			const cell = leafById.get(observation.cellId);
			if (!cell) continue;
			const point = observation.pointChart;
			if (
				!Array.isArray(point) ||
				!Number.isFinite(point[0]) ||
				!Number.isFinite(point[1]) ||
				!Number.isFinite(observation.weight) ||
				!(observation.weight > 0)
			)
				continue;
			if (point[0] < uMin || point[0] >= uMax || point[1] < vMin || point[1] >= vMax) continue;
			const weight = observation.weight;
			const caster =
				typeof observation.casterId === 'string' && observation.casterId.length > 0
					? observation.casterId
					: 'unknown';
			casterTotals.set(caster, (casterTotals.get(caster) ?? 0) + weight);
			const component = cell.connectedComponentId || layout.chartKey;
			componentTotals.set(component, (componentTotals.get(component) ?? 0) + weight);
		}
	}
	const choose = (totals: ReadonlyMap<string, number>, fallback: string): string => {
		let best = fallback;
		let bestWeight = -1;
		for (const [key, weight] of totals) {
			if (
				weight > bestWeight + 1e-15 ||
				(Math.abs(weight - bestWeight) <= 1e-15 && compareCodeUnits(key, best) < 0)
			) {
				best = key;
				bestWeight = weight;
			}
		}
		return best;
	};
	return {
		casterId: choose(casterTotals, 'unknown'),
		component: choose(componentTotals, layout.chartKey),
	};
}

function mergeVotes(
	target: Map<string, MergedVote>,
	chartKey: string,
	chartSideM: number,
	votes: readonly DiscoveryVote[],
): void {
	for (const vote of votes) {
		const key = encodeCanonicalTuple([chartKey, vote.level, vote.i, vote.j]);
		const existing = target.get(key);
		if (existing && existing.priority >= vote.priority) continue;
		target.set(key, { ...vote, chartKey, chartSideM });
	}
}

const WS6_RETAIN_J_MIN = 0.0425;
const WS6_RETAIN_EJ_MIN = 10;

function evaluatePriorNodeEvidence(
	node: ReceiverCell,
	layout: ChartLayout,
	prepared: readonly {
		readonly stream: Ws6DiscoveryStream;
		readonly streamA: readonly DiscoveryObservation[];
		readonly streamB: readonly DiscoveryObservation[];
		readonly z: number;
	}[],
): 'retained' | 'weak' | 'unknown' {
	const localUMin = node.bounds.uMin - layout.minU;
	const localVMin = node.bounds.vMin - layout.minV;
	const pitchU = node.bounds.uMax - node.bounds.uMin;
	const pitchV = node.bounds.vMax - node.bounds.vMin;
	if (!(pitchU > 0) || !(pitchV > 0)) return 'unknown';
	const baseDepth = layout.leaves[0]?.depth ?? 0;
	const fractions =
		node.depth === baseDepth ? cellChildFractions(node) : ([0.25, 0.25, 0.25, 0.25] as const);
	const areaM2 = pitchU * pitchV;
	const accumulate = (observations: readonly DiscoveryObservation[]) => {
		const childSums = [0, 0, 0, 0];
		const rootTotals = new Map<string, number>();
		for (const observation of observations) {
			const u = observation.u - localUMin;
			const v = observation.v - localVMin;
			if (u < 0 || u >= pitchU || v < 0 || v >= pitchV) continue;
			const qx = Math.min(1, Math.max(0, Math.floor((u / pitchU) * 2)));
			const qy = Math.min(1, Math.max(0, Math.floor((v / pitchV) * 2)));
			const digit = qx + 2 * qy;
			childSums[digit] = childSums[digit]! + observation.weight;
			rootTotals.set(
				observation.rootId,
				(rootTotals.get(observation.rootId) ?? 0) + observation.weight,
			);
		}
		let rootSquares = 0;
		for (const value of rootTotals.values()) rootSquares += value * value;
		return { childSums, rootSquares };
	};
	let sawRetained = false;
	let sawWeak = false;
	for (const entry of prepared) {
		const a = accumulate(entry.streamA);
		const b = accumulate(entry.streamB);
		const evaluation = evaluateBoxContrast({
			areaM2,
			childFractions: fractions,
			rootsA: entry.stream.roots,
			rootsB: entry.stream.roots,
			childSumsA: a.childSums,
			childSumsB: b.childSums,
			rootSquaresA: a.rootSquares,
			rootSquaresB: b.rootSquares,
		});
		if (evaluation.status === 'insufficient') continue;
		if (
			evaluation.e >= 64 &&
			evaluation.J >= WS6_RETAIN_J_MIN &&
			evaluation.e * evaluation.J >= WS6_RETAIN_EJ_MIN
		) {
			sawRetained = true;
			break;
		}
		if (evaluation.e >= 64) sawWeak = true;
	}
	if (sawRetained) return 'retained';
	if (sawWeak) return 'weak';
	return 'unknown';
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

/**
 * Select and apply the adaptive partition. The blind A/B streams are already
 * independent of production measurement; no production estimate enters.
 */
export function selectWs6AdaptivePartition(
	input: Ws6AdaptivePartitionInput,
): Ws6AdaptivePartitionResult {
	return drainMeshSteps(ws6AdaptivePartitionSteps(input));
}

export type Ws6AdaptivePartitionInput = {
	readonly mesh: ReceiverMesh;
	readonly streams: readonly Ws6DiscoveryStream[];
	readonly floorM?: number;
	readonly maxLiveCells?: number;
	readonly maxWork?: number;
	readonly maxBytes?: number;
	readonly workFree?: number;
	readonly priorRefinement?: Ws6AdaptivePrior;
};

/** The same selection as pausable steps. */
export function* ws6AdaptivePartitionSteps(
	input: Ws6AdaptivePartitionInput,
): Ws6MeshSteps<Ws6AdaptivePartitionResult> {
	const { mesh } = input;
	const floorM = input.floorM ?? WS6_ADAPTIVE_FLOOR_M;
	if (!(Number.isFinite(floorM) && floorM > 0))
		return {
			ok: false,
			reason: 'invalid-floor',
			message: 'WS6 adaptive discovery floor must be positive.',
		};
	if (
		input.maxBytes !== undefined &&
		input.maxBytes !== null &&
		!(Number.isFinite(input.maxBytes) && input.maxBytes >= 0)
	)
		return {
			ok: false,
			reason: 'invalid-max-bytes',
			message: 'WS6 adaptive byte budget must be nonnegative.',
		};
	const layouts = chartLayouts(mesh);
	const layoutByKey = new Map(layouts.map((layout) => [layout.chartKey, layout] as const));
	const votesByKey = new Map<string, MergedVote>();
	const levelsByChart = new Map<string, readonly number[]>();
	type VoteGroupCandidate = {
		readonly groupKey: string;
		readonly sourceId: string;
		readonly casterId: string;
		readonly component: string;
		readonly vote: MergedVote;
	};
	const groupCandidates = new Map<string, VoteGroupCandidate>();
	const preparedByChart = new Map<
		string,
		{
			readonly layout: ChartLayout;
			readonly prepared: readonly {
				readonly stream: Ws6DiscoveryStream;
				readonly streamA: readonly DiscoveryObservation[];
				readonly streamB: readonly DiscoveryObservation[];
				readonly z: number;
			}[];
		}
	>();
	for (const layout of layouts) {
		const levels = probeLevels(layout, floorM);
		levelsByChart.set(layout.chartKey, levels);
		const leafIdSet = new Set(layout.leaves.map((cell) => cell.cellId));
		const fractionByBounds = new Map<string, readonly number[]>();
		for (const cell of layout.leaves) {
			yield;
			const boundsKey = encodeCanonicalTuple([
				cell.bounds.uMin.toPrecision(15),
				cell.bounds.uMax.toPrecision(15),
				cell.bounds.vMin.toPrecision(15),
				cell.bounds.vMax.toPrecision(15),
			]);
			fractionByBounds.set(boundsKey, cellChildFractions(cell));
		}
		const cellFractionsAt = (
			uMin: number,
			uMax: number,
			vMin: number,
			vMax: number,
		): readonly number[] | null => {
			const key = encodeCanonicalTuple([
				uMin.toPrecision(15),
				uMax.toPrecision(15),
				vMin.toPrecision(15),
				vMax.toPrecision(15),
			]);
			return fractionByBounds.get(key) ?? null;
		};
		const childFractions = (box: {
			readonly level: number;
			readonly i: number;
			readonly j: number;
		}) => {
			const pitch = layout.sideM / box.level;
			const uMin = layout.minU + box.i * pitch;
			const vMin = layout.minV + box.j * pitch;
			const fractions = cellFractionsAt(uMin, uMin + pitch, vMin, vMin + pitch);
			return fractions ?? [0.25, 0.25, 0.25, 0.25];
		};
		const prepared: {
			readonly stream: Ws6DiscoveryStream;
			readonly streamA: readonly DiscoveryObservation[];
			readonly streamB: readonly DiscoveryObservation[];
			readonly z: number;
		}[] = [];
		for (const stream of input.streams) {
			if (!stream || typeof stream.sourceId !== 'string' || !(stream.roots > 0)) continue;
			yield;
			const streamA = localObservations(stream.a, layout, leafIdSet);
			yield;
			const streamB = localObservations(stream.b, layout, leafIdSet);
			if (streamA.length === 0 || streamB.length === 0) continue;
			const zA = observationMeanScale(streamA, stream.roots);
			const zB = observationMeanScale(streamB, stream.roots);
			const z = Math.max(1e-300, (zA + zB) / 2);
			prepared.push({ stream, streamA, streamB, z });
		}
		const Z = Math.max(
			1e-300,
			prepared.reduce((sum, entry) => sum + entry.z, 0),
		);
		const leafById = new Map(layout.leaves.map((cell) => [cell.cellId, cell] as const));
		preparedByChart.set(layout.chartKey, { layout, prepared });
		for (const entry of prepared) {
			const { stream, streamA, streamB } = entry;
			const votes = yield* paused(
				discoveryVoteSteps({
					sideM: layout.sideM,
					baseResolution: layout.baseResolution,
					probeLevels: levels,
					streamsA: streamA,
					streamsB: streamB,
					rootsA: stream.roots,
					rootsB: stream.roots,
					childFractions,
				}),
			);
			const relativeGain =
				typeof stream.relativeGain === 'number' &&
				Number.isFinite(stream.relativeGain) &&
				stream.relativeGain >= 0
					? stream.relativeGain
					: 1;
			const normalized = votes.map((vote) =>
				Object.freeze({
					...vote,
					priority: (Math.max(0, vote.G) * relativeGain * relativeGain) / (Z * Z),
				}),
			);
			for (const vote of normalized) {
				yield;
				const dominant = dominantVoteGroup({ stream, vote, layout, leafById });
				const groupKey = encodeCanonicalTuple([
					stream.sourceId,
					dominant.casterId,
					dominant.component,
				]);
				const merged: MergedVote = {
					...vote,
					chartKey: layout.chartKey,
					chartSideM: layout.sideM,
				};
				const existing = groupCandidates.get(groupKey);
				if (!existing || compareGroupVotes(merged, existing.vote) < 0)
					groupCandidates.set(groupKey, {
						groupKey,
						sourceId: stream.sourceId,
						casterId: dominant.casterId,
						component: dominant.component,
						vote: merged,
					});
			}
			mergeVotes(votesByKey, layout.chartKey, layout.sideM, normalized);
		}
	}

	let currentMesh = mesh;
	const rounds: (readonly string[])[] = [];
	const rejectedRequests: { readonly cellId: string; readonly reason: string }[] = [];
	const labels = new Set<string>(['ws6-discovery-ab']);
	const votes = [...votesByKey.values()].sort(
		(a, b) =>
			b.priority - a.priority ||
			compareCodeUnits(a.chartKey, b.chartKey) ||
			a.level - b.level ||
			a.i - b.i ||
			a.j - b.j,
	);
	labels.add(votes.length > 0 ? 'ws6-discovery-vote' : 'ws6-discovery-no-vote');
	const maxLiveCells = input.maxLiveCells ?? Math.max(mesh.leafCount * 4, 4096);
	const initialWork = input.maxWork ?? Math.max(64_000, mesh.leafCount * 4);
	let remainingWork = initialWork;
	const workFree =
		input.workFree !== undefined && Number.isFinite(input.workFree) && input.workFree > 0
			? input.workFree
			: Math.max(1, 2 * initialWork);
	const bytesBudget =
		input.maxBytes !== undefined && input.maxBytes !== null ? input.maxBytes : null;
	const bytesFree = bytesBudget === null ? Number.POSITIVE_INFINITY : Math.max(0, bytesBudget);
	let remainingBytes = bytesBudget === null ? Number.POSITIVE_INFINITY : bytesBudget;
	let reservedUsed = false;
	let limited = false;

	const votesByChart = new Map<string, DiscoveryVote[]>();
	for (const vote of votes) {
		const list = votesByChart.get(vote.chartKey) ?? [];
		list.push({
			level: vote.level,
			i: vote.i,
			j: vote.j,
			areaM2: vote.areaM2,
			e: vote.e,
			J: vote.J,
			G: vote.G,
			priority: vote.priority,
		});
		votesByChart.set(vote.chartKey, list);
	}
	type Request = {
		readonly chartKey: string;
		readonly level: number;
		readonly i: number;
		readonly j: number;
		readonly priority: number;
	};
	const requests: Request[] = [];
	for (const chartKey of [...votesByChart.keys()].sort(compareCodeUnits)) {
		const layout = layoutByKey.get(chartKey)!;
		const chartVotes = votesByChart.get(chartKey)!;
		const levels = levelsByChart.get(chartKey) ?? [layout.baseResolution];
		const maxLevel = Math.max(
			levels[levels.length - 1] ?? layout.baseResolution,
			...chartVotes.map((v) => v.level * 4),
		);
		const built = buildRefinementRequestSet(chartVotes, {
			baseResolution: layout.baseResolution,
			maxLevel,
		});
		for (const request of built)
			requests.push({
				chartKey,
				level: request.level,
				i: request.i,
				j: request.j,
				priority: request.priority,
			});
	}
	requests.sort(
		(a, b) =>
			b.priority - a.priority ||
			compareCodeUnits(a.chartKey, b.chartKey) ||
			a.level - b.level ||
			a.j - b.j ||
			a.i - b.i,
	);
	if (requests.length > 2048) {
		requests.length = 2048;
		limited = true;
	}

	const baseMaxDepth = mesh.maxDepth;
	let roundsRun = 0;
	while (requests.length > 0 && roundsRun < MAX_ADAPTIVE_DEPTH + 2) {
		const leaves = currentMesh.cells.filter((cell) => cell.isLeaf);
		const leafById = new Map(leaves.map((cell) => [cell.cellId, cell] as const));
		const neighborMap = new Map<string, readonly string[]>();
		for (const [cellId, list] of Object.entries(currentMesh.neighbors))
			neighborMap.set(cellId, list);
		const leavesByChart = new Map<string, ReceiverCell[]>();
		for (const leaf of leaves) {
			const list = leavesByChart.get(leaf.chartKey) ?? [];
			list.push(leaf);
			leavesByChart.set(leaf.chartKey, list);
		}
		const toSplit = new Set<string>();
		const cellPriority = new Map<string, number>();
		let stillNeeded = false;
		yield;
		for (const request of requests) {
			yield;
			const layout = layoutByKey.get(request.chartKey);
			if (!layout) continue;
			const pitch = layout.sideM / request.level;
			const uMin = layout.minU + request.i * pitch;
			const vMin = layout.minV + request.j * pitch;
			const uMax = uMin + pitch;
			const vMax = vMin + pitch;
			let anyNeedsSplit = false;
			for (const cell of leavesByChart.get(request.chartKey) ?? []) {
				const overlap =
					cell.bounds.uMax > uMin &&
					cell.bounds.uMin < uMax &&
					cell.bounds.vMax > vMin &&
					cell.bounds.vMin < vMax;
				if (!overlap) continue;
				const cellPitch = Math.max(
					cell.bounds.uMax - cell.bounds.uMin,
					cell.bounds.vMax - cell.bounds.vMin,
				);
				if (cellPitch > pitch * (1 + 1e-9)) {
					anyNeedsSplit = true;
					if (cell.depth - baseMaxDepth < MAX_ADAPTIVE_DEPTH) {
						toSplit.add(cell.cellId);
						cellPriority.set(
							cell.cellId,
							Math.max(cellPriority.get(cell.cellId) ?? 0, request.priority),
						);
					} else limited = true;
				}
			}
			if (anyNeedsSplit) stillNeeded = true;
		}
		if (toSplit.size === 0) {
			if (stillNeeded) limited = true;
			break;
		}
		const exhausted =
			currentMesh.leafCount >= maxLiveCells
				? 'live-cell-budget-exhausted'
				: remainingWork <= 0
					? 'work-budget-exhausted'
					: bytesBudget !== null && remainingBytes <= 0
						? 'max-bytes'
						: null;
		if (exhausted) {
			for (const cellId of [...toSplit].sort(compareCodeUnits))
				rejectedRequests.push({ cellId, reason: exhausted });
			limited = true;
			break;
		}
		const avgBytesPerLeaf = Math.max(1, currentMesh.estimatedBytes) / Math.max(1, leaves.length);
		const candidates: Ws6CostRankedCandidate[] = [];
		for (const cellId of [...toSplit].sort(compareCodeUnits)) {
			yield;
			const cell = leafById.get(cellId);
			if (!cell) continue;
			// Mirror refineReceiverMesh's coarser-neighbour 2:1 closure law.
			const closure = new Set<string>([cellId]);
			const queue: string[] = [cellId];
			while (queue.length > 0) {
				const currentId = queue.shift()!;
				const current = leafById.get(currentId);
				if (!current) continue;
				for (const neighborId of neighborMap.get(currentId) ?? []) {
					const neighbor = leafById.get(neighborId);
					if (!neighbor || closure.has(neighborId)) continue;
					if (neighbor.depth >= current.depth) continue;
					closure.add(neighborId);
					queue.push(neighborId);
				}
			}
			const deltaWork = closure.size * 4;
			const deltaBytes = Math.max(1, Math.ceil(avgBytesPerLeaf * deltaWork));
			candidates.push({
				cellId,
				priority: cellPriority.get(cellId) ?? 0,
				deltaWork,
				deltaBytes,
				depth: cell.depth,
				chartKey: cell.chartKey,
				row: cell.bounds.vMin,
				column: cell.bounds.uMin,
			});
		}
		const anchors: Ws6ReservationAnchor[] = [];
		for (const group of groupCandidates.values()) {
			yield;
			const vote = group.vote;
			const layout = layoutByKey.get(vote.chartKey);
			if (!layout) continue;
			const pitch = layout.sideM / vote.level;
			const uMin = layout.minU + vote.i * pitch;
			const vMin = layout.minV + vote.j * pitch;
			const uMax = uMin + pitch;
			const vMax = vMin + pitch;
			let bestCellId: string | null = null;
			let bestOverlap = -1;
			let bestDepth = Number.POSITIVE_INFINITY;
			for (const cell of leavesByChart.get(vote.chartKey) ?? []) {
				if (!toSplit.has(cell.cellId)) continue;
				const cellPitch = Math.max(
					cell.bounds.uMax - cell.bounds.uMin,
					cell.bounds.vMax - cell.bounds.vMin,
				);
				if (!(cellPitch > pitch * (1 + 1e-9))) continue;
				const overlapU = Math.min(cell.bounds.uMax, uMax) - Math.max(cell.bounds.uMin, uMin);
				const overlapV = Math.min(cell.bounds.vMax, vMax) - Math.max(cell.bounds.vMin, vMin);
				if (!(overlapU > 0 && overlapV > 0)) continue;
				const overlapArea = overlapU * overlapV;
				if (
					overlapArea > bestOverlap + 1e-15 ||
					(Math.abs(overlapArea - bestOverlap) <= 1e-15 && cell.depth < bestDepth)
				) {
					bestCellId = cell.cellId;
					bestOverlap = overlapArea;
					bestDepth = cell.depth;
				}
			}
			if (bestCellId !== null) anchors.push({ groupKey: group.groupKey, cellId: bestCellId });
		}
		const ordered = orderWs6CostRankedSplits({
			candidates,
			anchors,
			workFree,
			bytesFree,
			workBudget: remainingWork,
			bytesBudget: bytesBudget === null ? null : remainingBytes,
		});
		const candidateById = new Map(candidates.map((c) => [c.cellId, c] as const));
		let orderedIds = ordered.orderedCellIds;
		if (bytesBudget !== null) {
			let estimatedBytes = 0;
			orderedIds = orderedIds.filter((cellId) => {
				const cost = Math.max(1, candidateById.get(cellId)?.deltaBytes ?? 1);
				if (estimatedBytes + cost > remainingBytes + 1e-9) return false;
				estimatedBytes += cost;
				return true;
			});
		}
		if (orderedIds.length === 0) {
			limited = true;
			break;
		}
		const refined = yield* refineMesh(
			currentMesh,
			orderedIds.map((cellId) => ({ cellId, mode: 'quad' as const })),
			{
				maxDepth: baseMaxDepth + MAX_ADAPTIVE_DEPTH,
				maxLiveCells,
				maxWork: remainingWork,
			},
		);
		if (!refined.ok) {
			rejectedRequests.push(...orderedIds.map((cellId) => ({ cellId, reason: refined.reason })));
			limited = true;
			break;
		}
		const actualDeltaBytes = Math.max(0, refined.mesh.estimatedBytes - currentMesh.estimatedBytes);
		if (bytesBudget !== null && actualDeltaBytes > remainingBytes + 1e-9) {
			rejectedRequests.push(...orderedIds.map((cellId) => ({ cellId, reason: 'max-bytes' })));
			limited = true;
			break;
		}
		rejectedRequests.push(...refined.rejected);
		if (refined.rejected.length > 0) limited = true;
		remainingWork = Math.max(0, remainingWork - refined.work);
		if (bytesBudget !== null) remainingBytes = Math.max(0, remainingBytes - actualDeltaBytes);
		if (refined.splitCellIds.length === 0) {
			limited = true;
			break;
		}
		if (ordered.reservedCellIds.some((cellId) => refined.splitCellIds.includes(cellId)))
			reservedUsed = true;
		rounds.push(Object.freeze([...refined.splitCellIds]));
		currentMesh = refined.mesh;
		roundsRun += 1;
	}
	let finalMesh = currentMesh;
	let finalRounds: readonly (readonly string[])[] = rounds;
	const newSplitIds = new Set<string>();
	for (const round of rounds) for (const cellId of round) newSplitIds.add(cellId);
	let weakBits: Record<string, number> = {};
	let coarsenedCellIds: string[] = [];
	let retainedPriorCellIds: string[] = [];
	const prior = input.priorRefinement;
	let priorHandled = false;
	if (prior && prior.splitRounds.length > 0) {
		const priorReplay = yield* ws6PartitionReplaySteps(mesh, prior.splitRounds, {
			maxLiveCells,
		});
		if (!priorReplay.ok || !priorReplay.refined) {
			labels.add('ws6-adaptive-history-discarded');
		} else {
			priorHandled = true;
			const priorMesh = priorReplay.mesh;
			const priorCellById = new Map(priorMesh.cells.map((cell) => [cell.cellId, cell] as const));
			const internalNodes = priorMesh.cells
				.filter((cell) => !cell.isLeaf && cell.childCellIds.length > 0)
				.sort((a, b) => b.depth - a.depth || compareCodeUnits(a.cellId, b.cellId));
			const collapsed = new Set<string>();
			const retainedPrior = new Set<string>();
			const nextBits = new Map<string, number>();
			let sawWeakBit = false;
			for (const node of internalNodes) {
				yield;
				if ([...collapsed].some((collapsedId) => node.cellId.startsWith(`${collapsedId}:`)))
					continue;
				const layout = layoutByKey.get(node.chartKey);
				const prepared = preparedByChart.get(node.chartKey)?.prepared ?? [];
				const requiredByNew = [...newSplitIds].some(
					(cellId) => cellId === node.cellId || cellId.startsWith(`${node.cellId}:`),
				);
				const evidence =
					layout && prepared.length > 0
						? evaluatePriorNodeEvidence(node, layout, prepared)
						: 'unknown';
				if (requiredByNew) {
					nextBits.set(node.cellId, 0);
					retainedPrior.add(node.cellId);
					continue;
				}
				if (evidence === 'retained') {
					nextBits.set(node.cellId, 0);
					retainedPrior.add(node.cellId);
					continue;
				}
				if (evidence === 'weak') {
					const previous = Math.max(
						0,
						Math.min(1, Math.floor(Number(prior.weakBits[node.cellId] ?? 0))),
					);
					if (previous >= 1) {
						const children = node.childCellIds;
						const balanced =
							children.length === 4 &&
							children.every((childId) => {
								if (collapsed.has(childId)) return true;
								const child = priorCellById.get(childId);
								return !!child && child.isLeaf;
							});
						if (balanced) {
							collapsed.add(node.cellId);
							continue;
						}
					}
					nextBits.set(node.cellId, 1);
					retainedPrior.add(node.cellId);
					sawWeakBit = true;
					continue;
				}
				// Missing evidence is unknown: preserve the previous weak count.
				const previous = Math.max(
					0,
					Math.min(1, Math.floor(Number(prior.weakBits[node.cellId] ?? 0))),
				);
				nextBits.set(node.cellId, previous);
				retainedPrior.add(node.cellId);
				if (previous > 0) sawWeakBit = true;
			}
			for (const cellId of [...retainedPrior]) {
				if ([...collapsed].some((collapsedId) => cellId.startsWith(`${collapsedId}:`)))
					retainedPrior.delete(cellId);
			}
			const target = new Set<string>([...newSplitIds, ...retainedPrior]);
			const merged = yield* applyTargetedSplitSet(mesh, target, {
				maxLiveCells,
				maxWork: initialWork,
				maxBytes: bytesBudget,
				maxDepth: baseMaxDepth + MAX_ADAPTIVE_DEPTH,
			});
			if (merged.limited) {
				limited = true;
				rejectedRequests.push(...merged.rejected);
			}
			finalMesh = merged.mesh;
			finalRounds = merged.rounds;
			coarsenedCellIds = [...collapsed].sort(compareCodeUnits);
			const finalInternal = new Set(
				finalMesh.cells
					.filter((cell) => !cell.isLeaf && cell.childCellIds.length > 0)
					.map((cell) => cell.cellId),
			);
			retainedPriorCellIds = [...retainedPrior]
				.filter((cellId) => finalInternal.has(cellId))
				.sort(compareCodeUnits);
			for (const cellId of finalInternal) {
				const retained = retainedPrior.has(cellId) && finalInternal.has(cellId);
				weakBits[cellId] = retained ? Math.max(0, Math.min(1, nextBits.get(cellId) ?? 0)) : 0;
			}
			if (retainedPriorCellIds.length > 0) labels.add('ws6-adaptive-retained');
			if (coarsenedCellIds.length > 0) labels.add('ws6-adaptive-coarsened');
			if (sawWeakBit || Object.values(weakBits).some((value) => value > 0))
				labels.add('ws6-adaptive-weak-bit');
		}
	}
	if (!priorHandled) {
		for (const cell of finalMesh.cells)
			if (!cell.isLeaf && cell.childCellIds.length > 0) weakBits[cell.cellId] = 0;
	}
	if (finalRounds.length > 0) labels.add('ws6-adaptive-refined');
	if (finalRounds.length > 0) labels.add('ws6-adaptive-cost-ranked');
	if (reservedUsed) labels.add('ws6-adaptive-reserved');
	if (limited) labels.add('ws6-adaptive-limited');
	if (rejectedRequests.length > 0) labels.add('ws6-adaptive-rejected');
	return {
		ok: true,
		refined: finalRounds.length > 0,
		mesh: finalMesh,
		splitRounds: Object.freeze(finalRounds.map((round) => Object.freeze([...round]))),
		votes: Object.freeze(votes.map((vote) => Object.freeze({ ...vote }))),
		rejectedRequests: Object.freeze(rejectedRequests.map((entry) => Object.freeze({ ...entry }))),
		labels: Object.freeze([...labels].sort(compareCodeUnits)),
		weakBits: Object.freeze(weakBits),
		coarsenedCellIds: Object.freeze(coarsenedCellIds),
		retainedPriorCellIds: Object.freeze(retainedPriorCellIds),
	};
}

export type Ws6ValidationEvaluation =
	| {
			readonly ok: true;
			/** A strong vote, low evidence or new caster on validation requests one fresh design. */
			readonly requiresRetry: boolean;
			readonly limited: boolean;
			readonly labels: readonly string[];
			readonly votes: readonly DiscoveryVote[];
			readonly deficiencies: readonly string[];
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

const VALIDATION_MINIMUM_EVIDENCE = 64;

function validationHalfEvidence(observations: readonly Ws6ReceiverObservation[]): {
	readonly distinctRoots: number;
	readonly ess: number;
	readonly casters: readonly string[];
} {
	const roots = new Set<string>();
	const casters = new Set<string>();
	let sum = 0;
	let sumSquares = 0;
	for (const observation of observations) {
		if (
			!observation ||
			!Number.isFinite(observation.weight) ||
			!(observation.weight > 0) ||
			typeof observation.rootId !== 'string' ||
			observation.rootId.length === 0
		)
			continue;
		roots.add(observation.rootId);
		sum += observation.weight;
		sumSquares += observation.weight * observation.weight;
		if (typeof observation.casterId === 'string' && observation.casterId.length > 0)
			casters.add(observation.casterId);
	}
	return {
		distinctRoots: roots.size,
		ess: sumSquares > 0 ? (sum * sum) / sumSquares : 0,
		casters: [...casters].sort(compareCodeUnits),
	};
}

function streamEvidenceActive(stream: Ws6DiscoveryStream): boolean {
	return stream.a.length + stream.b.length > 0;
}

/**
 * Evaluate an independent validation block on the selected mesh. The block
 * uses the same strong-vote rule as discovery; a strong vote that would still
 * refine the selected mesh means the topology is unresolved and needs the one
 * allowed fresh design retry.
 */
export function evaluateWs6ValidationBlock(
	input: Ws6ValidationBlockInput,
): Ws6ValidationEvaluation {
	return drainMeshSteps(ws6ValidationBlockSteps(input));
}

export type Ws6ValidationBlockInput = {
	readonly mesh: ReceiverMesh;
	readonly streams: readonly Ws6DiscoveryStream[];
	readonly floorM?: number;
	readonly maxLiveCells?: number;
	readonly maxWork?: number;
};

/** The same evaluation as pausable steps. */
export function* ws6ValidationBlockSteps(
	input: Ws6ValidationBlockInput,
): Ws6MeshSteps<Ws6ValidationEvaluation> {
	const selection = yield* ws6AdaptivePartitionSteps({
		mesh: input.mesh,
		streams: input.streams,
		...(input.floorM !== undefined ? { floorM: input.floorM } : {}),
		...(input.maxLiveCells !== undefined ? { maxLiveCells: input.maxLiveCells } : {}),
		...(input.maxWork !== undefined ? { maxWork: input.maxWork } : {}),
	});
	if (!selection.ok) return { ok: false, reason: selection.reason, message: selection.message };
	const deficiencies: string[] = [];
	if (selection.refined) deficiencies.push('unresolved-split');
	for (const stream of input.streams) {
		if (!stream || typeof stream.sourceId !== 'string') continue;
		const known = new Set(stream.knownCasters ?? []);
		for (const half of ['a', 'b'] as const) {
			yield;
			const evidence = validationHalfEvidence(stream[half]);
			if (
				streamEvidenceActive(stream) &&
				(evidence.distinctRoots < VALIDATION_MINIMUM_EVIDENCE ||
					evidence.ess < VALIDATION_MINIMUM_EVIDENCE - 1e-9)
			)
				deficiencies.push(`low-evidence:${stream.sourceId}:${half}`);
			for (const caster of evidence.casters) {
				if (stream.knownCasters !== undefined && !known.has(caster))
					deficiencies.push(`new-caster:${stream.sourceId}:${caster}`);
			}
		}
		if (stream.splitCasterEvidence && stream.knownCasters !== undefined) {
			for (const caster of [...stream.knownCasters].sort(compareCodeUnits)) {
				for (const side of ['a', 'b'] as const) {
					const evidence = stream.splitCasterEvidence[side]?.[caster];
					if (
						!evidence ||
						evidence.scoredRoots < VALIDATION_MINIMUM_EVIDENCE ||
						evidence.ess < VALIDATION_MINIMUM_EVIDENCE - 1e-9
					)
						deficiencies.push(`unproved-caster:${stream.sourceId}:${side}:${caster}`);
				}
			}
		}
	}
	deficiencies.sort(compareCodeUnits);
	const requiresRetry = deficiencies.length > 0;
	const limited = selection.labels.includes('ws6-adaptive-limited');
	const labels = ['ws6-adaptive-validation'];
	labels.push(
		requiresRetry ? 'ws6-adaptive-validation-unresolved' : 'ws6-adaptive-validation-clear',
	);
	if (deficiencies.some((entry) => entry.startsWith('low-evidence:')))
		labels.push('ws6-adaptive-validation-low-evidence');
	if (deficiencies.some((entry) => entry.startsWith('new-caster:')))
		labels.push('ws6-adaptive-validation-new-caster');
	if (deficiencies.some((entry) => entry.startsWith('unproved-caster:')))
		labels.push('ws6-adaptive-validation-unproved-caster');
	if (limited) labels.push('ws6-adaptive-validation-limited');
	return {
		ok: true,
		requiresRetry,
		limited,
		labels: Object.freeze(labels),
		votes: selection.votes,
		deficiencies: Object.freeze(deficiencies),
	};
}

export type Ws6ValidationVarianceSummary = {
	readonly roots: number;
	readonly observedRoots: number;
	readonly mean: number;
	readonly variance: number;
	readonly allZero: boolean;
};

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
		allZero: observedRoots === 0,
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
export function fixedWs6DisplayFootprints(
	mesh: ReceiverMesh,
	edgeM: number,
): readonly Ws6DisplayFootprint[] {
	if (!(Number.isFinite(edgeM) && edgeM > 0)) return [];
	const footprints = new Map<string, Ws6DisplayFootprint>();
	for (const cell of mesh.cells) {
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

type RegionDef = {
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

export type Ws6ValidationRegionVarianceInput = {
	readonly mesh: ReceiverMesh;
	readonly streams: readonly Ws6DiscoveryStream[];
	readonly votes?: readonly Ws6ValidationRegionVote[];
	readonly leafPatchKeys?: Readonly<Record<string, string>>;
	readonly displayFootprints?: readonly Ws6DisplayFootprint[];
};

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
	let channelCount = 1;
	for (const stream of input.streams)
		for (const half of [stream.a, stream.b])
			for (const observation of half)
				channelCount = Math.max(channelCount, observation?.channelWeights?.length ?? 1);
	const leaves = input.mesh.cells.filter((cell) => cell.isLeaf);
	const leafById = new Map(leaves.map((cell) => [cell.cellId, cell] as const));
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
			const patchKey = input.leafPatchKeys[leaf.cellId] ?? input.leafPatchKeys[leaf.baseCellId];
			if (typeof patchKey === 'string' && patchKey.length > 0)
				patchByLeaf.set(leaf.cellId, patchKey);
		}
		const byPatch = new Map<string, string[]>();
		for (const [leafId, patchKey] of patchByLeaf) {
			const list = byPatch.get(patchKey) ?? [];
			list.push(leafId);
			byPatch.set(patchKey, list);
		}
		for (const patchKey of [...byPatch.keys()].sort(compareCodeUnits)) {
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
	const inside = (
		bounds: {
			readonly uMin: number;
			readonly uMax: number;
			readonly vMin: number;
			readonly vMax: number;
		},
		point: Point2,
	): boolean =>
		point[0] >= bounds.uMin &&
		point[0] <= bounds.uMax &&
		point[1] >= bounds.vMin &&
		point[1] <= bounds.vMax;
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
	for (const vote of input.votes ?? []) {
		yield;
		if (typeof vote.chartKey !== 'string' || !vote.chartKey) continue;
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
		const leafIds = leaves
			.filter((leaf) => leaf.chartKey === vote.chartKey && inside(bounds, leaf.centroidChart))
			.map((leaf) => leaf.cellId)
			.sort(compareCodeUnits);
		addSpatialRegion({
			regionId: `voted-interior:${vote.chartKey}:${vote.level}:${vote.i}:${vote.j}`,
			regionKind: 'voted-interior',
			chartKey: vote.chartKey,
			bounds,
			leafIds,
		});
	}
	for (const footprint of input.displayFootprints ?? []) {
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
		const leafIds = leaves
			.filter(
				(leaf) =>
					(!footprint.chartKey || leaf.chartKey === footprint.chartKey) &&
					inside(bounds, leaf.centroidChart),
			)
			.map((leaf) => leaf.cellId)
			.sort(compareCodeUnits);
		addSpatialRegion({
			regionId: `display-footprint:${footprint.footprintId}`,
			regionKind: 'display-footprint',
			chartKey: footprint.chartKey ?? null,
			bounds,
			leafIds,
		});
	}
	const regions = [...regionMap.values()].sort((a, b) => compareCodeUnits(a.regionId, b.regionId));
	const componentRegionByLeaf = new Map<string, string>();
	const baseRegionByBaseId = new Map<string, string>();
	const patchRegionByPatchKey = new Map<string, string>();
	for (const region of regions) {
		if (region.regionKind === 'chart-component') {
			for (const leafId of region.leafIds) componentRegionByLeaf.set(leafId, region.regionId);
		} else if (region.regionKind === 'base-tile') {
			const baseId = region.regionId.slice('base-tile:'.length);
			baseRegionByBaseId.set(baseId, region.regionId);
		} else if (region.regionKind === 'd1-patch') {
			patchRegionByPatchKey.set(region.regionId.slice('d1-patch:'.length), region.regionId);
		}
	}
	// Slot 0 is the luminance scalar; slots 1..channelCount are physical channels.
	type RootTotals = Map<string, Float64Array>;
	const regionTotalsBySource = new Map<string, Map<string, RootTotals>>();
	const leafTotalsBySource = new Map<string, Map<string, RootTotals>>();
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
	const observationRegions = (leaf: ReceiverCell, point: Point2 | null): readonly string[] => {
		const ids = new Set<string>();
		const componentId = componentRegionByLeaf.get(leaf.cellId);
		if (componentId) ids.add(componentId);
		const baseId = baseRegionByBaseId.get(leaf.baseCellId);
		if (baseId) ids.add(baseId);
		const patchKey = patchByLeaf.get(leaf.cellId);
		if (patchKey) {
			const patchId = patchRegionByPatchKey.get(patchKey);
			if (patchId) ids.add(patchId);
		}
		if (point) {
			for (const region of spatialRegionsByChart.get(leaf.chartKey) ?? [])
				if (region.bounds && inside(region.bounds, point)) ids.add(region.regionId);
			for (const region of spatialRegionsAllCharts)
				if (region.bounds && inside(region.bounds, point)) ids.add(region.regionId);
		}
		return [...ids];
	};
	for (const stream of input.streams) {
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
				const point: Point2 | null =
					Number.isFinite(observation.pointChart[0]) && Number.isFinite(observation.pointChart[1])
						? observation.pointChart
						: null;
				for (const regionId of observationRegions(leaf, point))
					accumulate(regionTotals, regionId, observation.rootId, raw, observation.channelWeights);
				accumulate(leafTotals, leaf.cellId, observation.rootId, raw, observation.channelWeights);
			}
		}
		regionTotalsBySource.set(stream.sourceId, regionTotals);
		leafTotalsBySource.set(stream.sourceId, leafTotals);
	}
	const channelSummaries = (totals: RootTotals | undefined, totalRoots: number) =>
		Object.freeze(
			Array.from({ length: channelCount }, (_, c) =>
				summarizeRootTotals(totals, c + 1, totalRoots),
			),
		);
	const summaries: Ws6ValidationRegionSummary[] = [];
	for (const region of regions) {
		yield;
		const bySource: Record<string, Ws6ValidationVarianceSummary> = {};
		const channelsBySource: Record<string, readonly Ws6ValidationVarianceSummary[]> = {};
		for (const stream of input.streams) {
			const totals = regionTotalsBySource.get(stream.sourceId)?.get(region.regionId);
			bySource[stream.sourceId] = summarizeRootTotals(totals, 0, stream.roots * 2);
			channelsBySource[stream.sourceId] = channelSummaries(totals, stream.roots * 2);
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
	const leafChannelsBySource: Record<
		string,
		Readonly<Record<string, readonly Ws6ValidationVarianceSummary[]>>
	> = {};
	for (const stream of input.streams) {
		const out: Record<string, readonly Ws6ValidationVarianceSummary[]> = {};
		const leafTotals = leafTotalsBySource.get(stream.sourceId);
		for (const leafId of [...(leafTotals?.keys() ?? [])].sort(compareCodeUnits)) {
			yield;
			out[leafId] = channelSummaries(leafTotals!.get(leafId), stream.roots * 2);
		}
		leafChannelsBySource[stream.sourceId] = Object.freeze(out);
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

/** The same replay as pausable steps. */
export function* ws6PartitionReplaySteps(
	baseMesh: ReceiverMesh,
	splitRounds: readonly (readonly string[])[],
	options: { readonly maxLiveCells?: number; readonly maxWork?: number } = {},
): Ws6MeshSteps<Ws6AdaptivePartitionResult> {
	let currentMesh = baseMesh;
	const rounds: (readonly string[])[] = [];
	let remainingWork = options.maxWork ?? Number.MAX_SAFE_INTEGER;
	for (const round of splitRounds) {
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
		if (refined.rejected.length > 0 || refined.splitCellIds.length === 0)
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
		votes: Object.freeze([]),
		rejectedRequests: Object.freeze([]),
		labels: Object.freeze(
			rounds.length > 0
				? ['ws6-adaptive-replayed', 'ws6-adaptive-replay']
				: ['ws6-discovery-no-vote'],
		),
		weakBits: Object.freeze({}),
		coarsenedCellIds: Object.freeze([]),
		retainedPriorCellIds: Object.freeze([]),
	};
}
