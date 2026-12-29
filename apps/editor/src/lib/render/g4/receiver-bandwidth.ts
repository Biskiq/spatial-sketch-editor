/**
 * G4 Stage 2b · spatially adaptive bandwidth seeds and the cumulative-emission
 * publication schedule.
 *
 * For support area Z = π h² the schedule is
 *   Z_C(N_i) = max(Z_min,C, Z_0,C (1 + N_i / N_ref)^(-1/3))
 * so radius h drops as N_i^(-1/6) before the floor binds. The AMSE seed uses
 * h_0 = (v_C / (2 a_C N_ref))^(1/6). Neighbour radii are bounded by a
 * deterministic log-space projection on connected cells. Achieved second
 * moment is calibrated as h²/4 for a uniform 2D interior disk.
 */
import { receiverNeighbors } from './receiver-links';
import { compareCodeUnits, encodeCanonicalTuple, freezeContract } from './contract';
import { digestCanonicalTablesSteps, hashString128 } from './measure-stage';

import { drainSteps, type SliceClock } from '../optics/cooperative';
import type { ReceiverMesh } from './receiver-coverage';

export type BandwidthMode = 'fixed' | 'feature-half' | 'feature' | 'amse';

export type BandwidthSeedCell = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly cellResolutionM?: number;
	readonly curvature?: number;
	readonly noiseVariance?: number;
	readonly featureScaleM?: number;
	readonly floorRadiusM?: number;
	readonly ceilingRadiusM?: number;
	readonly neighborIds?: readonly string[];
};

export type AdaptiveBandwidthOptions = {
	readonly mode: BandwidthMode;
	readonly fixedRadiusM?: number;
	readonly featureFraction?: number;
	readonly nRef: number;
	readonly floorRadiusM?: number;
	readonly ceilingRadiusM?: number;
	readonly neighborRatioLimit?: number;
	readonly neighbors?: Readonly<Record<string, readonly string[]>>;
	readonly maxProjectionIterations?: number;
};

export type BandwidthPlanCell = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly unprojectedRadiusM: number;
	readonly initialRadiusM: number;
	readonly initialSupportAreaM2: number;
	readonly floorRadiusM: number;
	readonly ceilingRadiusM: number;
	readonly achievedSecondMomentM2: number;
	readonly projectedByNeighborLimit: boolean;
};

export type BandwidthPlan = {
	readonly contract: 'g4-bandwidth-plan/v1';
	readonly mode: BandwidthMode;
	readonly nRef: number;
	readonly neighborRatioLimit: number;
	readonly projectionIterations: number;
	readonly projectionConverged: boolean;
	readonly cells: readonly BandwidthPlanCell[];
};

export type BandwidthSchedulePoint = {
	readonly roots: number;
	readonly supportAreaM2: number;
	readonly radiusM: number;
	readonly achievedSecondMomentM2: number;
	readonly floorBound: boolean;
	readonly initialSupportAreaM2: number;
	readonly floorSupportAreaM2: number;
	readonly ceilingSupportAreaM2: number;
};

function logisticRadius(
	seed: BandwidthSeedCell,
	options: AdaptiveBandwidthOptions,
): { readonly raw: number; readonly floor: number; readonly ceiling: number } {
	const resolution = seed.cellResolutionM ?? Math.sqrt(seed.areaM2);
	const floor = seed.floorRadiusM ?? options.floorRadiusM ?? 0.5 * resolution;
	const ceiling = seed.ceilingRadiusM ?? options.ceilingRadiusM ?? 8 * resolution;
	const featureScale = seed.featureScaleM ?? 2 * resolution;
	const fixed = options.fixedRadiusM ?? resolution;
	const curvature = seed.curvature ?? 0;
	const noiseVariance = seed.noiseVariance ?? 0;
	let raw: number;
	if (options.mode === 'fixed') raw = fixed;
	else if (options.mode === 'feature-half') raw = (options.featureFraction ?? 0.5) * featureScale;
	else if (options.mode === 'feature') raw = (options.featureFraction ?? 1) * featureScale;
	else {
		if (curvature > 0 && noiseVariance > 0)
			raw = (noiseVariance / (2 * curvature * options.nRef)) ** (1 / 6);
		else if (curvature <= 0) raw = ceiling;
		else raw = floor;
	}
	return { raw, floor, ceiling };
}

export function selectAdaptiveBandwidths(
	cells: readonly BandwidthSeedCell[],
	options: AdaptiveBandwidthOptions,
): BandwidthPlan {
	if (!(options.nRef > 0) || !Number.isFinite(options.nRef))
		throw new Error('Bandwidth plan requires positive finite nRef.');
	const ratioLimit = options.neighborRatioLimit ?? 2;
	if (!(ratioLimit >= 1) || !Number.isFinite(ratioLimit))
		throw new Error('Neighbor ratio limit must be finite and >= 1.');
	const seeds = [...cells].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	for (const seed of seeds) {
		if (seed.curvature !== undefined && (!Number.isFinite(seed.curvature) || seed.curvature < 0))
			throw new Error(`Bandwidth curvature for ${seed.cellId} must be finite and nonnegative.`);
		if (
			seed.noiseVariance !== undefined &&
			(!Number.isFinite(seed.noiseVariance) || seed.noiseVariance < 0)
		)
			throw new Error(`Bandwidth noiseVariance for ${seed.cellId} must be finite and nonnegative.`);
	}
	const radii = new Map<string, number>();
	const floors = new Map<string, number>();
	const ceilings = new Map<string, number>();
	const unprojected = new Map<string, number>();
	for (const seed of seeds) {
		const computed = logisticRadius(seed, options);
		if (
			!(computed.floor > 0) ||
			!(computed.ceiling >= computed.floor) ||
			!Number.isFinite(computed.floor) ||
			!Number.isFinite(computed.ceiling) ||
			!Number.isFinite(computed.raw)
		)
			throw new Error('Bandwidth bounds must be finite with 0 < floor <= ceiling.');
		const clamped = Math.max(computed.floor, Math.min(computed.ceiling, computed.raw));
		radii.set(seed.cellId, clamped);
		floors.set(seed.cellId, computed.floor);
		ceilings.set(seed.cellId, computed.ceiling);
		unprojected.set(seed.cellId, clamped);
	}
	const adjacency = new Map<string, Set<string>>();
	const addEdge = (a: string, b: string): void => {
		if (a === b) return;
		if (!radii.has(a) || !radii.has(b)) return;
		const left = a <= b ? a : b;
		const right = a <= b ? b : a;
		const setLeft = adjacency.get(left) ?? new Set<string>();
		setLeft.add(right);
		adjacency.set(left, setLeft);
		const setRight = adjacency.get(right) ?? new Set<string>();
		setRight.add(left);
		adjacency.set(right, setRight);
	};
	if (options.neighbors) {
		for (const [cellId, neighbors] of Object.entries(options.neighbors)) {
			for (const neighborId of neighbors) addEdge(cellId, neighborId);
		}
	} else {
		for (const seed of seeds)
			for (const neighborId of seed.neighborIds ?? []) addEdge(seed.cellId, neighborId);
	}
	const edges: [string, string][] = [];
	for (const [a, neighbors] of adjacency) {
		for (const b of neighbors) if (a < b) edges.push([a, b]);
	}
	edges.sort((a, b) => compareCodeUnits(a[0], b[0]) || compareCodeUnits(a[1], b[1]));
	const logLimit = Math.log(ratioLimit);
	const maxIterations = options.maxProjectionIterations ?? 64;
	const minLog = new Map<string, number>();
	const maxLog = new Map<string, number>();
	for (const seed of seeds) {
		const floor = floors.get(seed.cellId)!;
		const ceiling = ceilings.get(seed.cellId)!;
		minLog.set(seed.cellId, Math.log(Math.max(floor, 1e-12)));
		maxLog.set(seed.cellId, Math.log(Math.max(ceiling, 1e-12)));
	}
	let iterations = 0;
	for (; iterations < maxIterations; iterations++) {
		for (const [a, b] of edges) {
			const la = Math.log(radii.get(a)!);
			const lb = Math.log(radii.get(b)!);
			const diff = la - lb;
			const violation = Math.abs(diff) - logLimit;
			if (violation > 1e-12) {
				const excess = violation / 2;
				const nextA = diff > 0 ? la - excess : la + excess;
				const nextB = diff > 0 ? lb + excess : lb - excess;
				radii.set(a, Math.exp(Math.max(minLog.get(a)!, Math.min(maxLog.get(a)!, nextA))));
				radii.set(b, Math.exp(Math.max(minLog.get(b)!, Math.min(maxLog.get(b)!, nextB))));
			}
		}
		for (const seed of seeds) {
			const id = seed.cellId;
			radii.set(
				id,
				Math.exp(Math.max(minLog.get(id)!, Math.min(maxLog.get(id)!, Math.log(radii.get(id)!)))),
			);
		}
		// Check convergence after all edge corrections and clamps: a later edge
		// update can reintroduce a violation on an earlier neighbour pair.
		let maxViolation = 0;
		for (const [a, b] of edges) {
			const currentViolation =
				Math.abs(Math.log(radii.get(a)!) - Math.log(radii.get(b)!)) - logLimit;
			if (currentViolation > maxViolation) maxViolation = currentViolation;
		}
		if (maxViolation <= 1e-10) {
			iterations++;
			break;
		}
	}
	let finalViolation = 0;
	for (const [a, b] of edges) {
		finalViolation = Math.max(
			finalViolation,
			Math.abs(Math.log(radii.get(a)!) - Math.log(radii.get(b)!)) - logLimit,
		);
	}
	const projectionConverged = finalViolation <= 1e-7;
	const planCells: BandwidthPlanCell[] = seeds.map((seed) => {
		const initialRadiusM = radii.get(seed.cellId)!;
		const initialSupportAreaM2 = Math.PI * initialRadiusM * initialRadiusM;
		return freezeContract({
			cellId: seed.cellId,
			areaM2: seed.areaM2,
			unprojectedRadiusM: unprojected.get(seed.cellId)!,
			initialRadiusM,
			initialSupportAreaM2,
			floorRadiusM: floors.get(seed.cellId)!,
			ceilingRadiusM: ceilings.get(seed.cellId)!,
			achievedSecondMomentM2: (initialRadiusM * initialRadiusM) / 4,
			projectedByNeighborLimit: Math.abs(initialRadiusM - unprojected.get(seed.cellId)!) > 1e-9,
		});
	});
	return freezeContract({
		contract: 'g4-bandwidth-plan/v1',
		mode: options.mode,
		nRef: options.nRef,
		neighborRatioLimit: ratioLimit,
		projectionIterations: iterations,
		projectionConverged,
		cells: planCells,
	});
}

export function createDefaultBandwidthPlan(
	mesh: ReceiverMesh,
	options: Partial<AdaptiveBandwidthOptions> & {
		readonly curvatureByCell?: Readonly<Record<string, number>>;
		readonly noiseVarianceByCell?: Readonly<Record<string, number>>;
		readonly featureScaleByCell?: Readonly<Record<string, number>>;
	} = {},
): BandwidthPlan {
	const neighborsOf = receiverNeighbors(mesh);
	const seeds: BandwidthSeedCell[] = mesh.cells
		.filter((cell) => cell.isLeaf)
		.map((cell) => ({
			cellId: cell.cellId,
			areaM2: cell.coveredAreaM2,
			cellResolutionM: Math.sqrt(Math.max(cell.coveredAreaM2, 1e-30)),
			curvature: options.curvatureByCell?.[cell.cellId] ?? 0,
			noiseVariance: options.noiseVarianceByCell?.[cell.cellId] ?? 0,
			featureScaleM: options.featureScaleByCell?.[cell.cellId] ?? 2 * Math.sqrt(cell.coveredAreaM2),
			neighborIds: neighborsOf(cell.cellId),
		}));
	return selectAdaptiveBandwidths(seeds, {
		mode: options.mode ?? 'feature-half',
		nRef: options.nRef ?? 1000,
		...(options.fixedRadiusM !== undefined ? { fixedRadiusM: options.fixedRadiusM } : {}),
		...(options.featureFraction !== undefined ? { featureFraction: options.featureFraction } : {}),
		...(options.floorRadiusM !== undefined ? { floorRadiusM: options.floorRadiusM } : {}),
		...(options.ceilingRadiusM !== undefined ? { ceilingRadiusM: options.ceilingRadiusM } : {}),
		...(options.neighborRatioLimit !== undefined
			? { neighborRatioLimit: options.neighborRatioLimit }
			: {}),
		...(options.maxProjectionIterations !== undefined
			? { maxProjectionIterations: options.maxProjectionIterations }
			: {}),
	});
}

/**
 * WS5/C20 cooperative adaptive bandwidth plan selection. Identical math and
 * output to `selectAdaptiveBandwidths`, yielding across `clock` checkpoints.
 */
export async function selectAdaptiveBandwidthsCooperative(
	cells: readonly BandwidthSeedCell[],
	options: AdaptiveBandwidthOptions,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<BandwidthPlan | null> {
	if (!(options.nRef > 0) || !Number.isFinite(options.nRef))
		throw new Error('Bandwidth plan requires positive finite nRef.');
	const ratioLimit = options.neighborRatioLimit ?? 2;
	if (!(ratioLimit >= 1) || !Number.isFinite(ratioLimit))
		throw new Error('Neighbor ratio limit must be finite and >= 1.');
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	const seeds = [...cells].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	const radii = new Map<string, number>();
	const floors = new Map<string, number>();
	const ceilings = new Map<string, number>();
	const unprojected = new Map<string, number>();
	for (let i = 0; i < seeds.length; i++) {
		if (i > 0 && i % 256 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const seed = seeds[i]!;
		if (seed.curvature !== undefined && (!Number.isFinite(seed.curvature) || seed.curvature < 0))
			throw new Error(`Bandwidth curvature for ${seed.cellId} must be finite and nonnegative.`);
		if (
			seed.noiseVariance !== undefined &&
			(!Number.isFinite(seed.noiseVariance) || seed.noiseVariance < 0)
		)
			throw new Error(`Bandwidth noiseVariance for ${seed.cellId} must be finite and nonnegative.`);
		const computed = logisticRadius(seed, options);
		if (
			!(computed.floor > 0) ||
			!(computed.ceiling >= computed.floor) ||
			!Number.isFinite(computed.floor) ||
			!Number.isFinite(computed.ceiling) ||
			!Number.isFinite(computed.raw)
		)
			throw new Error('Bandwidth bounds must be finite with 0 < floor <= ceiling.');
		const clamped = Math.max(computed.floor, Math.min(computed.ceiling, computed.raw));
		radii.set(seed.cellId, clamped);
		floors.set(seed.cellId, computed.floor);
		ceilings.set(seed.cellId, computed.ceiling);
		unprojected.set(seed.cellId, clamped);
	}
	const adjacency = new Map<string, Set<string>>();
	const addEdge = (a: string, b: string): void => {
		if (a === b) return;
		if (!radii.has(a) || !radii.has(b)) return;
		const left = a <= b ? a : b;
		const right = a <= b ? b : a;
		const setLeft = adjacency.get(left) ?? new Set<string>();
		setLeft.add(right);
		adjacency.set(left, setLeft);
		const setRight = adjacency.get(right) ?? new Set<string>();
		setRight.add(left);
		adjacency.set(right, setRight);
	};
	if (options.neighbors) {
		let idx = 0;
		for (const [cellId, neighbors] of Object.entries(options.neighbors)) {
			if (
				idx > 0 &&
				idx % 256 === 0 &&
				clock.shouldYield() &&
				!(await clock.checkpoint(shouldStop))
			)
				return null;
			idx++;
			for (const neighborId of neighbors) addEdge(cellId, neighborId);
		}
	} else {
		for (let i = 0; i < seeds.length; i++) {
			if (i > 0 && i % 256 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			const seed = seeds[i]!;
			for (const neighborId of seed.neighborIds ?? []) addEdge(seed.cellId, neighborId);
		}
	}
	const edges: [string, string][] = [];
	let adjIdx = 0;
	for (const [a, neighbors] of adjacency) {
		if (
			adjIdx > 0 &&
			adjIdx % 256 === 0 &&
			clock.shouldYield() &&
			!(await clock.checkpoint(shouldStop))
		)
			return null;
		adjIdx++;
		for (const b of neighbors) if (a < b) edges.push([a, b]);
	}
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	edges.sort((a, b) => compareCodeUnits(a[0], b[0]) || compareCodeUnits(a[1], b[1]));
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	const logLimit = Math.log(ratioLimit);
	const maxIterations = options.maxProjectionIterations ?? 64;
	const minLog = new Map<string, number>();
	const maxLog = new Map<string, number>();
	for (let i = 0; i < seeds.length; i++) {
		if (i > 0 && i % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const seed = seeds[i]!;
		const floor = floors.get(seed.cellId)!;
		const ceiling = ceilings.get(seed.cellId)!;
		minLog.set(seed.cellId, Math.log(Math.max(floor, 1e-12)));
		maxLog.set(seed.cellId, Math.log(Math.max(ceiling, 1e-12)));
	}
	let iterations = 0;
	for (; iterations < maxIterations; iterations++) {
		for (let ei = 0; ei < edges.length; ei++) {
			if (ei > 0 && ei % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			const [a, b] = edges[ei]!;
			const la = Math.log(radii.get(a)!);
			const lb = Math.log(radii.get(b)!);
			const diff = la - lb;
			const violation = Math.abs(diff) - logLimit;
			if (violation > 1e-12) {
				const excess = violation / 2;
				const nextA = diff > 0 ? la - excess : la + excess;
				const nextB = diff > 0 ? lb + excess : lb - excess;
				radii.set(a, Math.exp(Math.max(minLog.get(a)!, Math.min(maxLog.get(a)!, nextA))));
				radii.set(b, Math.exp(Math.max(minLog.get(b)!, Math.min(maxLog.get(b)!, nextB))));
			}
		}
		for (let i = 0; i < seeds.length; i++) {
			if (i > 0 && i % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			const id = seeds[i]!.cellId;
			radii.set(
				id,
				Math.exp(Math.max(minLog.get(id)!, Math.min(maxLog.get(id)!, Math.log(radii.get(id)!)))),
			);
		}
		let maxViolation = 0;
		for (let ei = 0; ei < edges.length; ei++) {
			if (ei > 0 && ei % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			const [a, b] = edges[ei]!;
			const currentViolation =
				Math.abs(Math.log(radii.get(a)!) - Math.log(radii.get(b)!)) - logLimit;
			if (currentViolation > maxViolation) maxViolation = currentViolation;
		}
		if (maxViolation <= 1e-10) {
			iterations++;
			break;
		}
	}
	let finalViolation = 0;
	for (let ei = 0; ei < edges.length; ei++) {
		if (ei > 0 && ei % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const [a, b] = edges[ei]!;
		finalViolation = Math.max(
			finalViolation,
			Math.abs(Math.log(radii.get(a)!) - Math.log(radii.get(b)!)) - logLimit,
		);
	}
	const projectionConverged = finalViolation <= 1e-7;
	const planCells: BandwidthPlanCell[] = new Array(seeds.length);
	for (let i = 0; i < seeds.length; i++) {
		if (i > 0 && i % 256 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const seed = seeds[i]!;
		const initialRadiusM = radii.get(seed.cellId)!;
		const initialSupportAreaM2 = Math.PI * initialRadiusM * initialRadiusM;
		planCells[i] = Object.freeze({
			cellId: seed.cellId,
			areaM2: seed.areaM2,
			unprojectedRadiusM: unprojected.get(seed.cellId)!,
			initialRadiusM,
			initialSupportAreaM2,
			floorRadiusM: floors.get(seed.cellId)!,
			ceilingRadiusM: ceilings.get(seed.cellId)!,
			achievedSecondMomentM2: (initialRadiusM * initialRadiusM) / 4,
			projectedByNeighborLimit: Math.abs(initialRadiusM - unprojected.get(seed.cellId)!) > 1e-9,
		});
	}
	return Object.freeze({
		contract: 'g4-bandwidth-plan/v1',
		mode: options.mode,
		nRef: options.nRef,
		neighborRatioLimit: ratioLimit,
		projectionIterations: iterations,
		projectionConverged,
		cells: Object.freeze(planCells),
	});
}

export async function createDefaultBandwidthPlanCooperative(
	mesh: ReceiverMesh,
	options: Partial<AdaptiveBandwidthOptions> & {
		readonly curvatureByCell?: Readonly<Record<string, number>>;
		readonly noiseVarianceByCell?: Readonly<Record<string, number>>;
		readonly featureScaleByCell?: Readonly<Record<string, number>>;
	},
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<BandwidthPlan | null> {
	const neighborsOf = receiverNeighbors(mesh);
	const seeds: BandwidthSeedCell[] = [];
	for (let i = 0; i < mesh.cells.length; i++) {
		if (i > 0 && i % 256 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const cell = mesh.cells[i]!;
		if (!cell.isLeaf) continue;
		seeds.push({
			cellId: cell.cellId,
			areaM2: cell.coveredAreaM2,
			cellResolutionM: Math.sqrt(Math.max(cell.coveredAreaM2, 1e-30)),
			curvature: options.curvatureByCell?.[cell.cellId] ?? 0,
			noiseVariance: options.noiseVarianceByCell?.[cell.cellId] ?? 0,
			featureScaleM: options.featureScaleByCell?.[cell.cellId] ?? 2 * Math.sqrt(cell.coveredAreaM2),
			neighborIds: neighborsOf(cell.cellId),
		});
	}
	return selectAdaptiveBandwidthsCooperative(
		seeds,
		{
			mode: options.mode ?? 'feature-half',
			nRef: options.nRef ?? 1000,
			...(options.fixedRadiusM !== undefined ? { fixedRadiusM: options.fixedRadiusM } : {}),
			...(options.featureFraction !== undefined
				? { featureFraction: options.featureFraction }
				: {}),
			...(options.floorRadiusM !== undefined ? { floorRadiusM: options.floorRadiusM } : {}),
			...(options.ceilingRadiusM !== undefined ? { ceilingRadiusM: options.ceilingRadiusM } : {}),
			...(options.neighborRatioLimit !== undefined
				? { neighborRatioLimit: options.neighborRatioLimit }
				: {}),
			...(options.maxProjectionIterations !== undefined
				? { maxProjectionIterations: options.maxProjectionIterations }
				: {}),
		},
		clock,
		shouldStop,
	);
}

const BANDWIDTH_CELL_INDEX = new WeakMap<BandwidthPlan, Map<string, BandwidthPlanCell>>();

function bandwidthCellsById(plan: BandwidthPlan): Map<string, BandwidthPlanCell> {
	let index = BANDWIDTH_CELL_INDEX.get(plan);
	if (!index) {
		index = new Map(plan.cells.map((cell) => [cell.cellId, cell]));
		BANDWIDTH_CELL_INDEX.set(plan, index);
	}
	return index;
}

export function evaluateBandwidthSchedule(
	plan: BandwidthPlan,
	cellId: string,
	roots: number,
): BandwidthSchedulePoint {
	const cell = bandwidthCellsById(plan).get(cellId);
	if (!cell) throw new Error(`Unknown bandwidth cell ${cellId}.`);
	const n = Math.max(0, Number.isFinite(roots) ? roots : 0);
	const floorSupportAreaM2 = Math.PI * cell.floorRadiusM * cell.floorRadiusM;
	const ceilingSupportAreaM2 = Math.PI * cell.ceilingRadiusM * cell.ceilingRadiusM;
	let supportAreaM2: number;
	if (plan.mode === 'fixed') {
		supportAreaM2 = Math.max(
			floorSupportAreaM2,
			Math.min(ceilingSupportAreaM2, cell.initialSupportAreaM2),
		);
	} else {
		const scheduled = cell.initialSupportAreaM2 * (1 + n / plan.nRef) ** (-1 / 3);
		supportAreaM2 = Math.max(floorSupportAreaM2, Math.min(ceilingSupportAreaM2, scheduled));
	}
	const radiusM = Math.sqrt(supportAreaM2 / Math.PI);
	return {
		roots: n,
		supportAreaM2,
		radiusM,
		achievedSecondMomentM2: supportAreaM2 / (4 * Math.PI),
		floorBound:
			Math.abs(supportAreaM2 - floorSupportAreaM2) <= 1e-12 * Math.max(1, floorSupportAreaM2),
		initialSupportAreaM2: cell.initialSupportAreaM2,
		floorSupportAreaM2,
		ceilingSupportAreaM2,
	};
}

export function bandwidthRadiusMapForRoots(
	plan: BandwidthPlan,
	roots: number,
): Record<string, number> {
	const map: Record<string, number> = {};
	for (const cell of plan.cells)
		map[cell.cellId] = evaluateBandwidthSchedule(plan, cell.cellId, roots).radiusM;
	return map;
}

/**
 * WS6-correct production bandwidth recipe (`ws6-neumann-1`).
 *
 * The goal radius decays to zero as `(1 + N/1000)^(-1/6)` and a deterministic
 * 2:1 projection on the permeable face graph removes the merged 0.5h floor:
 *   s_i = min(h_i, sqrt(A_i))
 *   b_i = min_j 2^dist(i,j) s_j
 *   r_i = b_i (1 + N/1000)^(-1/6)
 * Sliver fragments keep their true area; the nominal tile side is only an upper
 * bound in `s_i`.
 */
export const WS6_NEUMANN_RECIPE = 'ws6-neumann-1' as const;
export type Ws6NeumannRecipe = typeof WS6_NEUMANN_RECIPE;

export type Ws6BandwidthCellInput = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly nominalSideM: number;
};

export type Ws6BandwidthFaceInput = {
	readonly cellA: string;
	readonly cellB: string;
};

export type Ws6BandwidthInput = {
	readonly cells: readonly Ws6BandwidthCellInput[];
	/** Permeable face pairs only; barriers and exterior are absent. */
	readonly faces: readonly Ws6BandwidthFaceInput[];
	readonly minimumCumulativeRoots: number;
	readonly topologyRevision?: string;
	readonly metricRevision?: string;
	readonly barrierRevision?: string;
};

export type Ws6BandwidthCell = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly nominalSideM: number;
	/** `min(h, sqrt(A))` in metres. */
	readonly sM: number;
	/** `min_j 2^dist(i,j) s_j` in metres. */
	readonly bM: number;
	readonly radiusM: number;
	readonly supportAreaM2: number;
	readonly secondMomentM2: number;
};

export type Ws6BandwidthResult =
	| {
			readonly ok: true;
			readonly contract: 'g4-ws6-bandwidth/v2';
			readonly recipe: Ws6NeumannRecipe;
			readonly minimumCumulativeRoots: number;
			readonly decayFactor: number;
			readonly cells: readonly Ws6BandwidthCell[];
			readonly radiiByCell: Readonly<Record<string, number>>;
			readonly topologyRevision: string;
			readonly metricRevision: string;
			readonly barrierRevision: string;
			readonly bandwidthKey: string;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
	  };

function ws6BandwidthFailure(reason: string, message: string): Ws6BandwidthResult {
	return freezeContract({ ok: false as const, reason, message });
}

/**
 * Multi-source Dijkstra computing the 2:1 minorant `b_i = min_j 2^dist s_j`
 * on an unweighted permeable graph, with indexed heap and canonical ties.
 */
export function projectWs6TwoOneRadii(
	cellIds: readonly string[],
	sByIndex: Float64Array,
	adjacency: readonly (readonly number[])[],
): Float64Array {
	return drainSteps(projectWs6TwoOneRadiiSteps(cellIds, sByIndex, adjacency));
}

/** Neighbour order and repeats do not matter: the minorant is unique. */
export function* projectWs6TwoOneRadiiSteps(
	cellIds: readonly string[],
	sByIndex: Float64Array,
	adjacency: readonly (readonly number[])[],
): Generator<void, Float64Array, void> {
	const n = cellIds.length;
	const b = Float64Array.from(sByIndex);
	// 1-based heap of cell indices; pos[i] is the heap position, or -1 finalized.
	const heap = new Int32Array(n + 1);
	const pos = new Int32Array(n);
	const less = (a: number, c: number): boolean => {
		if (b[a]! < b[c]!) return true;
		if (b[a]! > b[c]!) return false;
		return cellIds[a]! < cellIds[c]!;
	};
	const swap = (p: number, q: number): void => {
		const a = heap[p]!;
		const c = heap[q]!;
		heap[p] = c;
		heap[q] = a;
		pos[c] = p;
		pos[a] = q;
	};
	const siftUp = (p: number): number => {
		let cur = p;
		while (cur > 1) {
			const parent = cur >> 1;
			if (!less(heap[cur]!, heap[parent]!)) break;
			swap(cur, parent);
			cur = parent;
		}
		return cur;
	};
	const siftDown = (p: number, activeSize: number): void => {
		let cur = p;
		for (;;) {
			let child = cur << 1;
			if (child > activeSize) break;
			if (child + 1 <= activeSize && less(heap[child + 1]!, heap[child]!)) child += 1;
			if (!less(heap[child]!, heap[cur]!)) break;
			swap(cur, child);
			cur = child;
		}
	};
	for (let i = 0; i < n; i++) {
		heap[i + 1] = i;
		pos[i] = i + 1;
	}
	for (let i = n >> 1; i >= 1; i--) {
		if (i % 4096 === 0) yield;
		siftDown(i, n);
	}
	let size = n;
	while (size > 0) {
		if (size % 2048 === 0) yield;
		const i = heap[1]!;
		const last = heap[size]!;
		heap[1] = last;
		pos[last] = size > 1 ? 1 : -1;
		pos[i] = -1;
		size -= 1;
		if (size > 0) {
			// Restore the active heap of length `size`.
			siftDown(1, size);
		}
		const bi = b[i]!;
		const candidate = bi * 2;
		if (!Number.isFinite(candidate)) continue;
		for (const j of adjacency[i]!) {
			if (pos[j]! < 0) continue;
			if (candidate < b[j]!) {
				b[j] = candidate;
				const newPos = siftUp(pos[j]!);
				pos[j] = newPos;
			}
		}
	}
	return b;
}

export function ws6BandwidthDecayFactor(minimumCumulativeRoots: number): number {
	return Math.pow(1 + minimumCumulativeRoots / 1000, -1 / 6);
}

/**
 * The sky fills a hemisphere, so what it lights has no edge as sharp as a lamp's or the sun's.
 * It is reconstructed over a radius this many times wider. Measured on the exhibition against
 * independent samples: 2 leaves more noise, 8 blurs the light beside a window.
 */
export const WS6_BROAD_RADIUS_SCALE = 4;

/**
 * Share of the squared noise of raw cell densities that `ws6-neumann-1` leaves, for equal cells
 * away from edges. Its four steps damp a wave of the grid by (1 + r²/(32 h²) · λ)^-4 each way,
 * and r/h depends on the root count alone.
 */
export function ws6RetainedNoise(minimumCumulativeRoots: number, radiusScale = 1): number {
	const c = (radiusScale * ws6BandwidthDecayFactor(minimumCumulativeRoots)) ** 2 / 32;
	const waves = Array.from({ length: 32 }, (_, i) => 4 * Math.sin((Math.PI * (i + 0.5)) / 64) ** 2);
	let sum = 0;
	for (const x of waves) for (const y of waves) sum += (1 + c * (x + y)) ** -8;
	return sum / waves.length ** 2;
}

export function computeWs6BandwidthRadii(input: Ws6BandwidthInput): Ws6BandwidthResult {
	return drainSteps(ws6BandwidthRadiiSteps(input));
}

/** What the radii of any root count follow from: each is `b` times the decay of that count. */
export type Ws6BandwidthTopology = {
	readonly ok: true;
	/** Ascending ids; `s` and `b` follow this order. */
	readonly cells: readonly Ws6BandwidthCellInput[];
	readonly s: Float64Array;
	readonly b: Float64Array;
	readonly digest: string;
};

type Ws6BandwidthRevisions = Pick<
	Ws6BandwidthInput,
	'topologyRevision' | 'metricRevision' | 'barrierRevision'
>;

/** Checks cells and faces and projects `b`, paused between its stages. */
export function* ws6BandwidthTopologySteps(
	input: Pick<Ws6BandwidthInput, 'cells' | 'faces'>,
): Generator<void, Ws6BandwidthTopology | Exclude<Ws6BandwidthResult, { ok: true }>, void> {
	const fail = (reason: string, message: string) =>
		freezeContract({ ok: false as const, reason, message });
	const cells = [...input.cells].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	yield;
	const indexById = new Map<string, number>();
	const s = new Float64Array(cells.length);
	for (let i = 0; i < cells.length; i++) {
		if (i % 8192 === 8191) yield;
		const cell = cells[i]!;
		if (typeof cell.cellId !== 'string' || cell.cellId.length === 0)
			return fail('invalid-cell', 'WS6 bandwidth cellId must be nonempty.');
		if (indexById.has(cell.cellId))
			return fail('duplicate-cell', `Duplicate WS6 bandwidth cell ${cell.cellId}.`);
		if (!(Number.isFinite(cell.areaM2) && cell.areaM2 > 0))
			return fail(
				'invalid-area',
				`WS6 bandwidth area for ${cell.cellId} must be finite and positive.`,
			);
		if (!(Number.isFinite(cell.nominalSideM) && cell.nominalSideM > 0))
			return fail(
				'invalid-nominal-side',
				`WS6 bandwidth nominalSideM for ${cell.cellId} must be finite and positive.`,
			);
		indexById.set(cell.cellId, i);
		s[i] = Math.min(cell.nominalSideM, Math.sqrt(cell.areaM2));
	}
	yield;
	const adjacency: number[][] = cells.map(() => []);
	let linked = 0;
	for (const face of input.faces) {
		if (++linked % 1024 === 0) yield;
		const ia = indexById.get(face.cellA);
		const ib = indexById.get(face.cellB);
		if (ia === undefined || ib === undefined)
			return fail(
				'unknown-face-cell',
				`WS6 bandwidth face references unknown cell ${face.cellA}/${face.cellB}.`,
			);
		if (ia === ib) continue;
		adjacency[ia]!.push(ib);
		adjacency[ib]!.push(ia);
	}
	yield;
	return yield* ws6BandwidthTopologyOfSteps(cells, s, adjacency);
}

/** The same for checked cells in ascending order and the neighbours of each. */
export function* ws6BandwidthTopologyOfSteps(
	cells: readonly Ws6BandwidthCellInput[],
	s: Float64Array,
	adjacency: readonly (readonly number[])[],
): Generator<void, Ws6BandwidthTopology, void> {
	const b = yield* projectWs6TwoOneRadiiSteps(
		cells.map((cell) => cell.cellId),
		s,
		adjacency,
	);
	yield;
	const digest = yield* digestCanonicalTablesSteps(
		['g4-ws6-bandwidth-topology/v2'],
		[
			{
				count: cells.length,
				row: (i) => {
					const cell = cells[i]!;
					return [cell.cellId, cell.areaM2, cell.nominalSideM, b[i]!];
				},
			},
		],
	);
	return { ok: true, cells, s, b, digest };
}

/** The radii of one root count, by cell, or why there are none; and what names them. */
export function ws6BandwidthOf(
	{ cells, b, digest }: Ws6BandwidthTopology,
	minimumCumulativeRoots: number,
	revisions: Ws6BandwidthRevisions,
) {
	const N = minimumCumulativeRoots;
	const fail = (reason: string, message: string) =>
		freezeContract({ ok: false as const, reason, message });
	if (!Number.isSafeInteger(N) || N <= 0)
		return fail(
			'invalid-root-count',
			'WS6 bandwidth requires a positive safe integer minimum cumulative root count.',
		);
	const decayFactor = ws6BandwidthDecayFactor(N);
	const radii = new Float64Array(cells.length);
	for (let i = 0; i < cells.length; i++) {
		const radiusM = b[i]! * decayFactor;
		if (!(Number.isFinite(radiusM) && radiusM > 0))
			return fail(
				'invalid-radius',
				`Decayed WS6 bandwidth radius for ${cells[i]!.cellId} is not finite and positive.`,
			);
		radii[i] = radiusM;
	}
	const topologyRevision = revisions.topologyRevision ?? 'ws6-topology/default';
	const metricRevision = revisions.metricRevision ?? 'ws6-metric/default';
	const barrierRevision = revisions.barrierRevision ?? 'ws6-barrier/default';
	const content = hashString128(
		encodeCanonicalTuple([
			'g4-ws6-bandwidth/v2',
			WS6_NEUMANN_RECIPE,
			N,
			topologyRevision,
			metricRevision,
			barrierRevision,
			digest,
		]),
	);
	return {
		ok: true as const,
		decayFactor,
		radii,
		topologyRevision,
		metricRevision,
		barrierRevision,
		bandwidthKey: `g4-ws6-bandwidth/v2:${WS6_NEUMANN_RECIPE}:${content}`,
	};
}

/** The same computation, paused between its stages. */
export function* ws6BandwidthRadiiSteps(
	input: Ws6BandwidthInput,
): Generator<void, Ws6BandwidthResult, void> {
	if (!Array.isArray(input.cells) || input.cells.length === 0)
		return ws6BandwidthFailure(
			'empty-topology',
			'WS6 bandwidth requires at least one measured leaf.',
		);
	const N = input.minimumCumulativeRoots;
	if (!Number.isSafeInteger(N) || N <= 0)
		return ws6BandwidthFailure(
			'invalid-root-count',
			'WS6 bandwidth requires a positive safe integer minimum cumulative root count.',
		);
	const topology = yield* ws6BandwidthTopologySteps(input);
	if (!topology.ok) return topology;
	const own = ws6BandwidthOf(topology, N, input);
	if (!own.ok) return own;
	const cells: Ws6BandwidthCell[] = [];
	const radiiByCell: Record<string, number> = {};
	for (const [i, { cellId, areaM2, nominalSideM }] of topology.cells.entries()) {
		if (i % 512 === 0) yield;
		const radiusM = own.radii[i]!;
		cells.push(
			Object.freeze({
				cellId,
				areaM2,
				nominalSideM,
				sM: topology.s[i]!,
				bM: topology.b[i]!,
				radiusM,
				supportAreaM2: Math.PI * radiusM * radiusM,
				secondMomentM2: (radiusM * radiusM) / 4,
			}),
		);
		radiiByCell[cellId] = radiusM;
	}
	return Object.freeze({
		ok: true as const,
		contract: 'g4-ws6-bandwidth/v2' as const,
		recipe: WS6_NEUMANN_RECIPE,
		minimumCumulativeRoots: N,
		decayFactor: own.decayFactor,
		cells: Object.freeze(cells),
		radiiByCell: Object.freeze(radiiByCell),
		topologyRevision: own.topologyRevision,
		metricRevision: own.metricRevision,
		barrierRevision: own.barrierRevision,
		bandwidthKey: own.bandwidthKey,
	});
}
