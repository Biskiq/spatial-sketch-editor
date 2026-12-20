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
import { compareCodeUnits, freezeContract } from './contract';
import type { SliceClock } from '../optics/cooperative';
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
	const seeds: BandwidthSeedCell[] = mesh.cells
		.filter((cell) => cell.isLeaf)
		.map((cell) => ({
			cellId: cell.cellId,
			areaM2: cell.coveredAreaM2,
			cellResolutionM: Math.sqrt(Math.max(cell.coveredAreaM2, 1e-30)),
			curvature: options.curvatureByCell?.[cell.cellId] ?? 0,
			noiseVariance: options.noiseVarianceByCell?.[cell.cellId] ?? 0,
			featureScaleM: options.featureScaleByCell?.[cell.cellId] ?? 2 * Math.sqrt(cell.coveredAreaM2),
			neighborIds: mesh.neighbors[cell.cellId] ?? [],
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
			neighborIds: mesh.neighbors[cell.cellId] ?? [],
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
