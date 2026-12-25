/**
 * G4 Stage 2b · conservative finite-volume reconstruction, matched candidates
 * and deferred reconstruction from raw Stage 2a measurements.
 *
 * M = diag(A_C), a = M 1 and R acts on densities. Both production candidates
 * satisfy R ≥ 0, R 1 = 1 and aᵀ R = aᵀ per connected component. The primary
 * candidate is m implicit Neumann steps (M + L/m) x_{k+1} = M x_k on a
 * symmetric graph Laplacian with harmonic face conductances. The comparator is
 * a compact symmetric nonnegative affinity W with Sinkhorn diagonal scaling
 * P = D W D to row and column margins a, then R = M⁻¹ P. Inexact solves keep
 * positivity, residual and mass checks. Controls and fallback labels stay
 * explicit; unsupported/inexact results are never published as physical fields.
 */
import { receiverFaces } from './receiver-links';
import { compareCodeUnits, encodeCanonicalTuple, freezeContract } from './contract';
import type { Point2 } from './chart-geometry';
import type { SliceClock } from '../optics/cooperative';
import {
	createDefaultBandwidthPlan,
	createDefaultBandwidthPlanCooperative,
	evaluateBandwidthSchedule,
	type BandwidthPlan,
} from './receiver-bandwidth';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
import type { RawMeasureReader, ScopedFunctional, ScopedRawReadResult } from './measure-types';
import { resolveGain } from './units';
import type { FieldDaylight } from './received-daylight';

export type FiniteVolumeCellInput = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly centroidChart?: Point2;
	readonly chartAreaScaleM2?: number;
};

export type FiniteVolumeFaceInput = {
	readonly cellA: string;
	readonly cellB: string;
	readonly sharedEdgeLengthM?: number;
	readonly centerToFaceA?: number;
	readonly centerToFaceB?: number;
	readonly diffusivityA?: number;
	readonly diffusivityB?: number;
	readonly bandwidthRadiusA?: number;
	readonly bandwidthRadiusB?: number;
	readonly conductance?: number;
	readonly centroidDistanceM?: number;
};

export type FiniteVolumeGraphCell = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly connectedComponentId: string;
	readonly centroidChart: Point2;
	readonly chartAreaScaleM2: number;
};

export type FiniteVolumeGraphFace = {
	readonly cellA: string;
	readonly cellB: string;
	readonly conductance: number;
	readonly sharedEdgeLengthM: number;
	readonly centerToFaceA: number;
	readonly centerToFaceB: number;
	readonly centroidDistanceM: number;
};

export type FiniteVolumeGraph = {
	readonly contract: 'g4-finite-volume-graph/v1';
	readonly cells: readonly FiniteVolumeGraphCell[];
	readonly faces: readonly FiniteVolumeGraphFace[];
	readonly components: readonly {
		readonly componentId: string;
		readonly cellIds: readonly string[];
	}[];
};

type GraphFaceInternal = {
	readonly i: number;
	readonly j: number;
	readonly conductance: number;
	readonly centroidDistanceM: number;
};

type GraphRuntime = {
	readonly cellIndexById: ReadonlyMap<string, number>;
	readonly faces: readonly GraphFaceInternal[];
	readonly neighbors: readonly (readonly GraphFaceInternal[])[];
	readonly componentIndices: readonly (readonly number[])[];
};

const GRAPH_RUNTIME = new WeakMap<FiniteVolumeGraph, GraphRuntime>();

function isRegisteredGraph(value: unknown): value is FiniteVolumeGraph {
	return (
		typeof value === 'object' && value !== null && GRAPH_RUNTIME.has(value as FiniteVolumeGraph)
	);
}

function validatePositiveFinite(value: number, label: string): number {
	if (!(Number.isFinite(value) && value > 0))
		throw new Error(`${label} must be positive and finite.`);
	return value;
}

export function createFiniteVolumeGraph(
	cellsInput: readonly FiniteVolumeCellInput[],
	facesInput: readonly FiniteVolumeFaceInput[],
): FiniteVolumeGraph {
	const sorted = [...cellsInput].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	const cellIndexById = new Map<string, number>();
	const cells: FiniteVolumeGraphCell[] = [];
	sorted.forEach((cell, index) => {
		if (cellIndexById.has(cell.cellId))
			throw new Error(`Duplicate finite-volume cell ${cell.cellId}.`);
		cellIndexById.set(cell.cellId, index);
		const areaM2 = validatePositiveFinite(cell.areaM2, `Area for ${cell.cellId}`);
		const chartScale =
			cell.chartAreaScaleM2 === undefined
				? 1
				: validatePositiveFinite(cell.chartAreaScaleM2, `Chart scale for ${cell.cellId}`);
		const centroidChart = cell.centroidChart ?? [0, 0];
		if (!Number.isFinite(centroidChart[0]) || !Number.isFinite(centroidChart[1]))
			throw new Error(`Centroid for ${cell.cellId} must be finite.`);
		cells.push({
			cellId: cell.cellId,
			areaM2,
			connectedComponentId: '',
			centroidChart: [centroidChart[0], centroidChart[1]],
			chartAreaScaleM2: chartScale,
		});
	});
	const areaByIndex = cells.map((cell) => cell.areaM2);
	const faceAggregate = new Map<
		string,
		{
			a: number;
			b: number;
			conductance: number;
			sharedEdgeLengthM: number;
			centerToFaceA: number;
			centerToFaceB: number;
			centroidDistanceM: number;
			weightedDistance: number;
			count: number;
		}
	>();
	for (const face of facesInput) {
		const ia = cellIndexById.get(face.cellA);
		const ib = cellIndexById.get(face.cellB);
		if (ia === undefined || ib === undefined)
			throw new Error(`Face references unknown cell ${face.cellA}/${face.cellB}.`);
		if (ia === ib) continue;
		const swapped = ia > ib;
		const [a, b] = swapped ? [ib, ia] : [ia, ib];
		const key = encodeCanonicalTuple([a, b]);
		const cellA = cells[a]!;
		const cellB = cells[b]!;
		const edgeLength = face.sharedEdgeLengthM ?? 0;
		const dA = (swapped ? face.centerToFaceB : face.centerToFaceA) ?? 0;
		const dB = (swapped ? face.centerToFaceA : face.centerToFaceB) ?? 0;
		const kA = (swapped ? face.diffusivityB : face.diffusivityA) ?? 1;
		const kB = (swapped ? face.diffusivityA : face.diffusivityB) ?? 1;
		if (!(kA > 0) || !(kB > 0) || !Number.isFinite(kA) || !Number.isFinite(kB))
			throw new Error('Diffusivities must be positive and finite.');
		const rawRadiusA = swapped ? face.bandwidthRadiusB : face.bandwidthRadiusA;
		const rawRadiusB = swapped ? face.bandwidthRadiusA : face.bandwidthRadiusB;
		const radiusA =
			rawRadiusA === undefined
				? Math.sqrt(areaByIndex[a]!)
				: validatePositiveFinite(rawRadiusA, `Radius for ${cellA.cellId}`);
		const radiusB =
			rawRadiusB === undefined
				? Math.sqrt(areaByIndex[b]!)
				: validatePositiveFinite(rawRadiusB, `Radius for ${cellB.cellId}`);
		const tau = (radiusA * radiusA + radiusB * radiusB) / 16;
		let conductance: number;
		if (face.conductance !== undefined) {
			if (!(face.conductance >= 0) || !Number.isFinite(face.conductance))
				throw new Error('Explicit face conductance must be finite and nonnegative.');
			conductance = face.conductance;
		} else {
			const denom = dA / kA + dB / kB;
			conductance = edgeLength > 0 && denom > 0 ? (tau * edgeLength) / denom : 0;
		}
		if (!(conductance > 0)) continue;
		const scaleA = Math.sqrt(cellA.chartAreaScaleM2);
		const scaleB = Math.sqrt(cellB.chartAreaScaleM2);
		const geometricDistance =
			Math.hypot(
				cellA.centroidChart[0] - cellB.centroidChart[0],
				cellA.centroidChart[1] - cellB.centroidChart[1],
			) *
			((scaleA + scaleB) / 2);
		const centroidDistanceM =
			face.centroidDistanceM !== undefined && face.centroidDistanceM > 0
				? face.centroidDistanceM
				: geometricDistance > 0
					? geometricDistance
					: dA + dB > 0
						? dA + dB
						: 1;
		const existing = faceAggregate.get(key);
		if (existing) {
			// Sum hanging subfaces.
			existing.conductance += conductance;
			existing.sharedEdgeLengthM += edgeLength;
			existing.centerToFaceA = Math.max(existing.centerToFaceA, dA);
			existing.centerToFaceB = Math.max(existing.centerToFaceB, dB);
			existing.weightedDistance += centroidDistanceM;
			existing.count += 1;
			existing.centroidDistanceM = existing.weightedDistance / existing.count;
		} else {
			faceAggregate.set(key, {
				a,
				b,
				conductance,
				sharedEdgeLengthM: edgeLength,
				centerToFaceA: dA,
				centerToFaceB: dB,
				centroidDistanceM,
				weightedDistance: centroidDistanceM,
				count: 1,
			});
		}
	}
	const faces: FiniteVolumeGraphFace[] = [...faceAggregate.values()]
		.map((entry) => ({
			cellA: cells[entry.a]!.cellId,
			cellB: cells[entry.b]!.cellId,
			conductance: entry.conductance,
			sharedEdgeLengthM: entry.sharedEdgeLengthM,
			centerToFaceA: entry.centerToFaceA,
			centerToFaceB: entry.centerToFaceB,
			centroidDistanceM: entry.centroidDistanceM,
		}))
		.sort((a, b) => compareCodeUnits(a.cellA, b.cellA) || compareCodeUnits(a.cellB, b.cellB));
	// Connected components via face conductance.
	const parent = cells.map((_, index) => index);
	const find = (x: number): number => {
		let root = x;
		while (parent[root] !== root) root = parent[root]!;
		let cur = x;
		while (parent[cur] !== root) {
			const next = parent[cur]!;
			parent[cur] = root;
			cur = next;
		}
		return root;
	};
	const faceIndices: GraphFaceInternal[] = faces.map((face) => ({
		i: cellIndexById.get(face.cellA)!,
		j: cellIndexById.get(face.cellB)!,
		conductance: face.conductance,
		centroidDistanceM: face.centroidDistanceM,
	}));
	for (const face of faceIndices) {
		const ra = find(face.i);
		const rb = find(face.j);
		if (ra !== rb) {
			const chosen = ra < rb ? ra : rb;
			parent[ra] = chosen;
			parent[rb] = chosen;
		}
	}
	const componentGroups = new Map<number, number[]>();
	for (let index = 0; index < cells.length; index++) {
		const root = find(index);
		const list = componentGroups.get(root) ?? [];
		list.push(index);
		componentGroups.set(root, list);
	}
	const componentIdByIndex = new Map<number, string>();
	const components: { componentId: string; cellIds: readonly string[] }[] = [];
	for (const list of componentGroups.values()) {
		const sortedIndices = [...list].sort((a, b) => a - b);
		const ids = sortedIndices.map((index) => cells[index]!.cellId);
		const componentId = encodeCanonicalTuple(['g4-fv-component/v1', ids[0]!]);
		for (const index of sortedIndices) componentIdByIndex.set(index, componentId);
		components.push({ componentId, cellIds: Object.freeze(ids) });
	}
	components.sort((a, b) => compareCodeUnits(a.componentId, b.componentId));
	const finalCells: FiniteVolumeGraphCell[] = cells.map((cell, index) =>
		Object.freeze({
			...cell,
			connectedComponentId: componentIdByIndex.get(index)!,
		}),
	);
	const frozenFaces = faces.map((f) => Object.freeze(f));
	const frozenComponents = components.map((c) => Object.freeze(c));
	const neighbors: GraphFaceInternal[][] = finalCells.map(() => []);
	for (const face of faceIndices) {
		neighbors[face.i]!.push(face);
		neighbors[face.j]!.push(face);
	}
	const componentIndices: number[][] = [];
	for (const component of components) {
		componentIndices.push(component.cellIds.map((id) => cellIndexById.get(id)!));
	}
	const graph: FiniteVolumeGraph = Object.freeze({
		contract: 'g4-finite-volume-graph/v1' as const,
		cells: Object.freeze(finalCells),
		faces: Object.freeze(frozenFaces),
		components: Object.freeze(frozenComponents),
	});
	GRAPH_RUNTIME.set(graph, {
		cellIndexById,
		faces: faceIndices,
		neighbors: neighbors.map((list) => list.sort((a, b) => a.j - b.j || a.i - b.i)),
		componentIndices,
	});
	return graph;
}

export function finiteVolumeGraphFromReceiverMesh(
	mesh: ReceiverMesh,
	options: {
		readonly diffusivityByCell?: Readonly<Record<string, number>>;
		readonly bandwidthRadiusByCell?: Readonly<Record<string, number>>;
	} = {},
): FiniteVolumeGraph {
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	const leafById = new Map(leaves.map((cell) => [cell.cellId, cell]));
	const cellInputs: FiniteVolumeCellInput[] = leaves.map((cell) => ({
		cellId: cell.cellId,
		areaM2: cell.coveredAreaM2,
		centroidChart: cell.centroidChart,
		chartAreaScaleM2: cell.chartAreaScaleM2,
	}));
	const faces = receiverFaces(mesh);
	const faceInputs = Array.from({ length: faces.count }, (_, k): FiniteVolumeFaceInput => {
		const link = faces.at(k);
		return {
			cellA: link.cellA,
			cellB: link.cellB,
			sharedEdgeLengthM: link.sharedEdgeLengthM,
			centerToFaceA: link.centerToFaceA,
			centerToFaceB: link.centerToFaceB,
			diffusivityA: options.diffusivityByCell?.[link.cellA] ?? 1,
			diffusivityB: options.diffusivityByCell?.[link.cellB] ?? 1,
			bandwidthRadiusA:
				options.bandwidthRadiusByCell?.[link.cellA] ??
				Math.sqrt(leafById.get(link.cellA)?.coveredAreaM2 ?? 1),
			bandwidthRadiusB:
				options.bandwidthRadiusByCell?.[link.cellB] ??
				Math.sqrt(leafById.get(link.cellB)?.coveredAreaM2 ?? 1),
			centroidDistanceM: link.centroidDistanceM,
		};
	});
	return createFiniteVolumeGraph(cellInputs, faceInputs);
}

/**
 * WS5/C20 cooperative finite-volume graph construction. Slices cell/face/link
 * conversion across `clock` checkpoints while returning an identical graph.
 */
export async function finiteVolumeGraphFromReceiverMeshCooperative(
	mesh: ReceiverMesh,
	options: {
		readonly diffusivityByCell?: Readonly<Record<string, number>>;
		readonly bandwidthRadiusByCell?: Readonly<Record<string, number>>;
	},
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<FiniteVolumeGraph | null> {
	if (shouldStop?.() || !(await clock.checkpoint(shouldStop))) return null;
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	const leafById = new Map<string, ReceiverMesh['cells'][number]>();
	const cellInputs: FiniteVolumeCellInput[] = new Array(leaves.length);
	for (let i = 0; i < leaves.length; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop))) return null;
		const cell = leaves[i]!;
		leafById.set(cell.cellId, cell);
		cellInputs[i] = {
			cellId: cell.cellId,
			areaM2: cell.coveredAreaM2,
			centroidChart: cell.centroidChart,
			chartAreaScaleM2: cell.chartAreaScaleM2,
		};
	}
	const faces = receiverFaces(mesh);
	const faceInputs: FiniteVolumeFaceInput[] = new Array(faces.count);
	for (let i = 0; i < faces.count; i++) {
		if (i > 0 && i % 512 === 0 && !(await clock.checkpoint(shouldStop))) return null;
		const link = faces.at(i);
		faceInputs[i] = {
			cellA: link.cellA,
			cellB: link.cellB,
			sharedEdgeLengthM: link.sharedEdgeLengthM,
			centerToFaceA: link.centerToFaceA,
			centerToFaceB: link.centerToFaceB,
			diffusivityA: options.diffusivityByCell?.[link.cellA] ?? 1,
			diffusivityB: options.diffusivityByCell?.[link.cellB] ?? 1,
			bandwidthRadiusA:
				options.bandwidthRadiusByCell?.[link.cellA] ??
				Math.sqrt(leafById.get(link.cellA)?.coveredAreaM2 ?? 1),
			bandwidthRadiusB:
				options.bandwidthRadiusByCell?.[link.cellB] ??
				Math.sqrt(leafById.get(link.cellB)?.coveredAreaM2 ?? 1),
			centroidDistanceM: link.centroidDistanceM,
		};
	}
	if (!(await clock.checkpoint(shouldStop))) return null;
	const graph = await createFiniteVolumeGraphCooperative(cellInputs, faceInputs, clock, shouldStop);
	if (!graph) return null;
	if (!(await clock.checkpoint(shouldStop))) return null;
	return graph;
}

async function createFiniteVolumeGraphCooperative(
	cellsInput: readonly FiniteVolumeCellInput[],
	facesInput: readonly FiniteVolumeFaceInput[],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<FiniteVolumeGraph | null> {
	const sorted = [...cellsInput].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	const cellIndexById = new Map<string, number>();
	const cells: FiniteVolumeGraphCell[] = new Array(sorted.length);
	for (let index = 0; index < sorted.length; index++) {
		if (
			index > 0 &&
			index % 256 === 0 &&
			clock.shouldYield() &&
			!(await clock.checkpoint(shouldStop))
		)
			return null;
		const cell = sorted[index]!;
		if (cellIndexById.has(cell.cellId))
			throw new Error(`Duplicate finite-volume cell ${cell.cellId}.`);
		cellIndexById.set(cell.cellId, index);
		const areaM2 = validatePositiveFinite(cell.areaM2, `Area for ${cell.cellId}`);
		const chartScale =
			cell.chartAreaScaleM2 === undefined
				? 1
				: validatePositiveFinite(cell.chartAreaScaleM2, `Chart scale for ${cell.cellId}`);
		const centroidChart = cell.centroidChart ?? [0, 0];
		if (!Number.isFinite(centroidChart[0]) || !Number.isFinite(centroidChart[1]))
			throw new Error(`Centroid for ${cell.cellId} must be finite.`);
		cells[index] = {
			cellId: cell.cellId,
			areaM2,
			connectedComponentId: '',
			centroidChart: [centroidChart[0], centroidChart[1]],
			chartAreaScaleM2: chartScale,
		};
	}
	const areaByIndex = cells.map((cell) => cell.areaM2);
	const faceAggregate = new Map<
		string,
		{
			a: number;
			b: number;
			conductance: number;
			sharedEdgeLengthM: number;
			centerToFaceA: number;
			centerToFaceB: number;
			centroidDistanceM: number;
			weightedDistance: number;
			count: number;
		}
	>();
	for (let fi = 0; fi < facesInput.length; fi++) {
		if (fi > 0 && fi % 64 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const face = facesInput[fi]!;
		const ia = cellIndexById.get(face.cellA);
		const ib = cellIndexById.get(face.cellB);
		if (ia === undefined || ib === undefined)
			throw new Error(`Face references unknown cell ${face.cellA}/${face.cellB}.`);
		if (ia === ib) continue;
		const swapped = ia > ib;
		const [a, b] = swapped ? [ib, ia] : [ia, ib];
		const key = encodeCanonicalTuple([a, b]);
		const cellA = cells[a]!;
		const cellB = cells[b]!;
		const edgeLength = face.sharedEdgeLengthM ?? 0;
		const dA = (swapped ? face.centerToFaceB : face.centerToFaceA) ?? 0;
		const dB = (swapped ? face.centerToFaceA : face.centerToFaceB) ?? 0;
		const kA = (swapped ? face.diffusivityB : face.diffusivityA) ?? 1;
		const kB = (swapped ? face.diffusivityA : face.diffusivityB) ?? 1;
		if (!(kA > 0) || !(kB > 0) || !Number.isFinite(kA) || !Number.isFinite(kB))
			throw new Error('Diffusivities must be positive and finite.');
		const rawRadiusA = swapped ? face.bandwidthRadiusB : face.bandwidthRadiusA;
		const rawRadiusB = swapped ? face.bandwidthRadiusA : face.bandwidthRadiusB;
		const radiusA =
			rawRadiusA === undefined
				? Math.sqrt(areaByIndex[a]!)
				: validatePositiveFinite(rawRadiusA, `Radius for ${cellA.cellId}`);
		const radiusB =
			rawRadiusB === undefined
				? Math.sqrt(areaByIndex[b]!)
				: validatePositiveFinite(rawRadiusB, `Radius for ${cellB.cellId}`);
		const tau = (radiusA * radiusA + radiusB * radiusB) / 16;
		let conductance: number;
		if (face.conductance !== undefined) {
			if (!(face.conductance >= 0) || !Number.isFinite(face.conductance))
				throw new Error('Explicit face conductance must be finite and nonnegative.');
			conductance = face.conductance;
		} else {
			const denom = dA / kA + dB / kB;
			conductance = edgeLength > 0 && denom > 0 ? (tau * edgeLength) / denom : 0;
		}
		if (!(conductance > 0)) continue;
		const scaleA = Math.sqrt(cellA.chartAreaScaleM2);
		const scaleB = Math.sqrt(cellB.chartAreaScaleM2);
		const geometricDistance =
			Math.hypot(
				cellA.centroidChart[0] - cellB.centroidChart[0],
				cellA.centroidChart[1] - cellB.centroidChart[1],
			) *
			((scaleA + scaleB) / 2);
		const centroidDistanceM =
			face.centroidDistanceM !== undefined && face.centroidDistanceM > 0
				? face.centroidDistanceM
				: geometricDistance > 0
					? geometricDistance
					: dA + dB > 0
						? dA + dB
						: 1;
		const existing = faceAggregate.get(key);
		if (existing) {
			existing.conductance += conductance;
			existing.sharedEdgeLengthM += edgeLength;
			existing.centerToFaceA = Math.max(existing.centerToFaceA, dA);
			existing.centerToFaceB = Math.max(existing.centerToFaceB, dB);
			existing.weightedDistance += centroidDistanceM;
			existing.count += 1;
			existing.centroidDistanceM = existing.weightedDistance / existing.count;
		} else {
			faceAggregate.set(key, {
				a,
				b,
				conductance,
				sharedEdgeLengthM: edgeLength,
				centerToFaceA: dA,
				centerToFaceB: dB,
				centroidDistanceM,
				weightedDistance: centroidDistanceM,
				count: 1,
			});
		}
	}
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	const faces: FiniteVolumeGraphFace[] = [];
	let aggIdx = 0;
	for (const entry of faceAggregate.values()) {
		if (
			aggIdx > 0 &&
			aggIdx % 512 === 0 &&
			clock.shouldYield() &&
			!(await clock.checkpoint(shouldStop))
		)
			return null;
		aggIdx++;
		faces.push({
			cellA: cells[entry.a]!.cellId,
			cellB: cells[entry.b]!.cellId,
			conductance: entry.conductance,
			sharedEdgeLengthM: entry.sharedEdgeLengthM,
			centerToFaceA: entry.centerToFaceA,
			centerToFaceB: entry.centerToFaceB,
			centroidDistanceM: entry.centroidDistanceM,
		});
	}
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	faces.sort((a, b) => compareCodeUnits(a.cellA, b.cellA) || compareCodeUnits(a.cellB, b.cellB));
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	const parent = cells.map((_, index) => index);
	const find = (x: number): number => {
		let root = x;
		while (parent[root] !== root) root = parent[root]!;
		let cur = x;
		while (parent[cur] !== root) {
			const next = parent[cur]!;
			parent[cur] = root;
			cur = next;
		}
		return root;
	};
	const faceIndices: GraphFaceInternal[] = new Array(faces.length);
	for (let fi = 0; fi < faces.length; fi++) {
		if (fi > 0 && fi % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		const face = faces[fi]!;
		const i = cellIndexById.get(face.cellA)!;
		const j = cellIndexById.get(face.cellB)!;
		faceIndices[fi] = {
			i,
			j,
			conductance: face.conductance,
			centroidDistanceM: face.centroidDistanceM,
		};
		const ra = find(i);
		const rb = find(j);
		if (ra !== rb) {
			const chosen = ra < rb ? ra : rb;
			parent[ra] = chosen;
			parent[rb] = chosen;
		}
	}
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	const componentGroups = new Map<number, number[]>();
	for (let index = 0; index < cells.length; index++) {
		if (
			index > 0 &&
			index % 512 === 0 &&
			clock.shouldYield() &&
			!(await clock.checkpoint(shouldStop))
		)
			return null;
		const root = find(index);
		const list = componentGroups.get(root) ?? [];
		list.push(index);
		componentGroups.set(root, list);
	}
	const componentIdByIndex = new Map<number, string>();
	const components: { componentId: string; cellIds: readonly string[] }[] = [];
	for (const list of componentGroups.values()) {
		const sortedIndices = [...list].sort((a, b) => a - b);
		const ids = sortedIndices.map((index) => cells[index]!.cellId);
		const componentId = encodeCanonicalTuple(['g4-fv-component/v1', ids[0]!]);
		for (const index of sortedIndices) componentIdByIndex.set(index, componentId);
		components.push({ componentId, cellIds: Object.freeze(ids) });
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	}
	components.sort((a, b) => compareCodeUnits(a.componentId, b.componentId));
	const finalCells: FiniteVolumeGraphCell[] = new Array(cells.length);
	for (let index = 0; index < cells.length; index++) {
		if (
			index > 0 &&
			index % 256 === 0 &&
			clock.shouldYield() &&
			!(await clock.checkpoint(shouldStop))
		)
			return null;
		finalCells[index] = Object.freeze({
			...cells[index]!,
			connectedComponentId: componentIdByIndex.get(index)!,
		});
	}
	const frozenFaces: FiniteVolumeGraphFace[] = new Array(faces.length);
	for (let fi = 0; fi < faces.length; fi++) {
		if (fi > 0 && fi % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		frozenFaces[fi] = Object.freeze(faces[fi]!);
	}
	const frozenComponents = components.map((c) => Object.freeze(c));
	const neighbors: GraphFaceInternal[][] = finalCells.map(() => []);
	for (let fi = 0; fi < faceIndices.length; fi++) {
		const face = faceIndices[fi]!;
		neighbors[face.i]!.push(face);
		neighbors[face.j]!.push(face);
	}
	for (let ni = 0; ni < neighbors.length; ni++) {
		if (ni > 0 && ni % 512 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return null;
		neighbors[ni]!.sort((a, b) => a.j - b.j || a.i - b.i);
	}
	const componentIndices: number[][] = [];
	for (const component of components) {
		componentIndices.push(component.cellIds.map((id) => cellIndexById.get(id)!));
	}
	const graph: FiniteVolumeGraph = Object.freeze({
		contract: 'g4-finite-volume-graph/v1' as const,
		cells: Object.freeze(finalCells),
		faces: Object.freeze(frozenFaces),
		components: Object.freeze(frozenComponents),
	});
	GRAPH_RUNTIME.set(graph, {
		cellIndexById,
		faces: faceIndices,
		neighbors,
		componentIndices,
	});
	return graph;
}

function lazyLaplacian(runtime: GraphRuntime, n: number) {
	const actionInto = (values: ArrayLike<number>, output: Float64Array): Float64Array => {
		output.fill(0);
		const faces = runtime.faces;
		for (let f = 0; f < faces.length; f++) {
			const face = faces[f]!;
			const diff = values[face.i]! - values[face.j]!;
			const flux = face.conductance * diff;
			output[face.i] = output[face.i]! + flux;
			output[face.j] = output[face.j]! - flux;
		}
		return output;
	};
	const action = (values: readonly number[]): number[] => {
		const buf = actionInto(values, new Float64Array(n));
		return Array.from(buf);
	};
	const diagonal = (): Float64Array => {
		const diag = new Float64Array(n);
		const faces = runtime.faces;
		for (let f = 0; f < faces.length; f++) {
			const face = faces[f]!;
			diag[face.i] = diag[face.i]! + face.conductance;
			diag[face.j] = diag[face.j]! + face.conductance;
		}
		return diag;
	};
	return { action, actionInto, diagonal };
}

export type OperatorApplyResult = {
	readonly ok: boolean;
	readonly values: readonly number[];
	readonly iterations: number;
	readonly residualInf: number;
	readonly massBefore: number;
	readonly massAfter: number;
	readonly massRelativeError: number;
	readonly minValue: number;
	readonly reason?: string;
};

export type ReconstructionOperatorMetadata = {
	readonly requestedMethod: 'neumann-diffusion' | 'symmetric-sinkhorn' | 'identity';
	readonly fallbackUsed: boolean;
	readonly label?: 'unsmoothed';
	readonly steps?: number;
	readonly iterations?: number;
	readonly marginalResidual?: number;
	readonly warmUsed?: boolean;
	readonly affinityEntries?: number;
	readonly reason?: string;
};

export type ReconstructionOperator = {
	readonly contract: 'g4-reconstruction-operator/v1';
	readonly method: 'neumann-diffusion' | 'symmetric-sinkhorn' | 'identity';
	readonly cellIds: readonly string[];
	readonly metadata: ReconstructionOperatorMetadata;
	apply(values: readonly number[]): OperatorApplyResult;
	/** Optional WS5 cooperative sliced apply yielding via `SliceClock` (C20). */
	applyCooperative?(
		values: readonly number[],
		clock: SliceClock,
		shouldStop?: () => boolean,
	): Promise<OperatorApplyResult>;
};

function weightedMass(graph: FiniteVolumeGraph, values: readonly number[]): number {
	let total = 0;
	for (let index = 0; index < graph.cells.length; index++)
		total += graph.cells[index]!.areaM2 * values[index]!;
	return total;
}

function weightedAbsMass(graph: FiniteVolumeGraph, values: readonly number[]): number {
	let total = 0;
	for (let index = 0; index < graph.cells.length; index++)
		total += graph.cells[index]!.areaM2 * Math.abs(values[index]!);
	return total;
}

function finalizeOperatorResult(
	graph: FiniteVolumeGraph,
	input: readonly number[],
	values: number[],
	options: {
		readonly iterations: number;
		readonly residualInf: number;
		readonly requestedNonnegative: boolean;
		readonly maxMassRelativeError?: number;
		readonly positivityTolerance?: number;
		readonly reason?: string;
	},
): OperatorApplyResult {
	const massBefore = weightedMass(graph, input);
	const massAfter = weightedMass(graph, values);
	// Zero-mean signed fields have massBefore near zero; use the weighted L1
	// flux scale so roundoff is not judged against an arbitrarily tiny mean.
	const massScale = Math.max(1e-30, Math.abs(massBefore), weightedAbsMass(graph, input));
	const massRelativeError = Math.abs(massAfter - massBefore) / massScale;
	const minValue = values.reduce((min, value) => Math.min(min, value), Number.POSITIVE_INFINITY);
	const finite = values.every(Number.isFinite);
	let reason = options.reason;
	if (!finite) reason = reason ?? 'nonfinite-solution';
	if (options.requestedNonnegative && finite) {
		const scale = Math.max(
			1,
			values.reduce((max, value) => Math.max(max, Math.abs(value)), 0),
		);
		const tol = options.positivityTolerance ?? 1e-9 * scale;
		if (minValue < -tol) reason = reason ?? 'positivity-violation';
	}
	const massTol = options.maxMassRelativeError ?? 1e-8;
	if (Number.isFinite(massRelativeError) && massRelativeError > massTol)
		reason = reason ?? 'mass-conservation-violation';
	const ok = reason === undefined;
	return Object.freeze({
		ok,
		values: Object.freeze(ok ? [...values] : new Array<number>(values.length).fill(0)),
		iterations: options.iterations,
		residualInf: options.residualInf,
		massBefore,
		massAfter: ok ? massAfter : massBefore,
		massRelativeError,
		minValue: Number.isFinite(minValue) ? minValue : 0,
		...(reason ? { reason } : {}),
	});
}

type PcgOptions = {
	readonly relativeTolerance?: number;
	readonly absoluteTolerance?: number;
	readonly maxIterations?: number;
	readonly residualGuard?: number;
};

type PcgWorkspace = {
	readonly x: Float64Array;
	readonly r: Float64Array;
	readonly z: Float64Array;
	readonly p: Float64Array;
	readonly ap: Float64Array;
	readonly lap: Float64Array;
};

function createPcgWorkspace(n: number): PcgWorkspace {
	return {
		x: new Float64Array(n),
		r: new Float64Array(n),
		z: new Float64Array(n),
		p: new Float64Array(n),
		ap: new Float64Array(n),
		lap: new Float64Array(n),
	};
}

function solveSymmetricSPD(
	n: number,
	matvecInto: (values: Float64Array, out: Float64Array) => void,
	diagonal: Float64Array,
	rhs: Float64Array,
	initialGuess: Float64Array | null,
	options: PcgOptions,
	ws: PcgWorkspace = createPcgWorkspace(n),
): {
	readonly ok: boolean;
	readonly values: Float64Array;
	readonly iterations: number;
	readonly residualInf: number;
	readonly converged: boolean;
	readonly reason?: string;
} {
	let rhsMax = 0;
	for (let i = 0; i < n; i++) {
		const abs = Math.abs(rhs[i]!);
		if (abs > rhsMax) rhsMax = abs;
	}
	const { x, r, z, p, ap } = ws;
	if (rhsMax === 0) {
		x.fill(0);
		return {
			ok: true,
			values: x,
			iterations: 0,
			residualInf: 0,
			converged: true,
		};
	}
	const relTol = options.relativeTolerance ?? 1e-12;
	const absTol = options.absoluteTolerance ?? 1e-15;
	const target = Math.max(absTol, relTol * rhsMax);
	const guard = options.residualGuard ?? 1e-8 * rhsMax;
	const maxIterations = options.maxIterations ?? Math.max(100, Math.min(2000, n * 4));
	if (initialGuess) x.set(initialGuess);
	else x.fill(0);
	matvecInto(x, ap);
	let residualInf = 0;
	for (let i = 0; i < n; i++) {
		const ri = rhs[i]! - ap[i]!;
		r[i] = ri;
		const abs = Math.abs(ri);
		if (abs > residualInf) residualInf = abs;
	}
	if (residualInf <= target)
		return {
			ok: residualInf <= guard,
			values: x,
			iterations: 0,
			residualInf,
			converged: true,
			...(residualInf <= guard ? {} : { reason: 'residual-guard' }),
		};
	let rz = 0;
	for (let i = 0; i < n; i++) {
		const zi = r[i]! / diagonal[i]!;
		z[i] = zi;
		p[i] = zi;
		rz += r[i]! * zi;
	}
	let iterations = 0;
	let converged = false;
	while (iterations < maxIterations) {
		iterations++;
		matvecInto(p, ap);
		let pAp = 0;
		for (let i = 0; i < n; i++) pAp += p[i]! * ap[i]!;
		if (!(pAp > 0) || !Number.isFinite(pAp)) {
			x.fill(0);
			return {
				ok: false,
				values: x,
				iterations,
				residualInf,
				converged: false,
				reason: 'non-spd-iteration',
			};
		}
		const alpha = rz / pAp;
		residualInf = 0;
		for (let i = 0; i < n; i++) {
			x[i] = x[i]! + alpha * p[i]!;
			const ri = r[i]! - alpha * ap[i]!;
			r[i] = ri;
			const abs = Math.abs(ri);
			if (abs > residualInf) residualInf = abs;
		}
		if (residualInf <= target) {
			converged = true;
			break;
		}
		let rzNext = 0;
		for (let i = 0; i < n; i++) {
			const zi = r[i]! / diagonal[i]!;
			z[i] = zi;
			rzNext += r[i]! * zi;
		}
		const beta = rzNext / rz;
		for (let i = 0; i < n; i++) p[i] = z[i]! + beta * p[i]!;
		rz = rzNext;
	}
	if (!converged || residualInf > guard) {
		x.fill(0);
		return {
			ok: false,
			values: x,
			iterations,
			residualInf,
			converged,
			reason: residualInf > guard ? 'residual-guard' : 'max-iterations',
		};
	}
	return { ok: true, values: x, iterations, residualInf, converged };
}

async function solveSymmetricSPDCooperative(
	n: number,
	matvecInto: (values: Float64Array, out: Float64Array) => void,
	diagonal: Float64Array,
	rhs: Float64Array,
	initialGuess: Float64Array | null,
	options: PcgOptions,
	ws: PcgWorkspace,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<{
	readonly ok: boolean;
	readonly cancelled?: boolean;
	readonly values: Float64Array;
	readonly iterations: number;
	readonly residualInf: number;
	readonly converged: boolean;
	readonly reason?: string;
}> {
	let rhsMax = 0;
	for (let i = 0; i < n; i++) {
		const abs = Math.abs(rhs[i]!);
		if (abs > rhsMax) rhsMax = abs;
	}
	const { x, r, z, p, ap } = ws;
	if (rhsMax === 0) {
		x.fill(0);
		return { ok: true, values: x, iterations: 0, residualInf: 0, converged: true };
	}
	const relTol = options.relativeTolerance ?? 1e-12;
	const absTol = options.absoluteTolerance ?? 1e-15;
	const target = Math.max(absTol, relTol * rhsMax);
	const guard = options.residualGuard ?? 1e-8 * rhsMax;
	const maxIterations = options.maxIterations ?? Math.max(100, Math.min(2000, n * 4));
	if (initialGuess) x.set(initialGuess);
	else x.fill(0);
	matvecInto(x, ap);
	let residualInf = 0;
	for (let i = 0; i < n; i++) {
		const ri = rhs[i]! - ap[i]!;
		r[i] = ri;
		const abs = Math.abs(ri);
		if (abs > residualInf) residualInf = abs;
	}
	if (residualInf <= target)
		return {
			ok: residualInf <= guard,
			values: x,
			iterations: 0,
			residualInf,
			converged: true,
			...(residualInf <= guard ? {} : { reason: 'residual-guard' }),
		};
	let rz = 0;
	for (let i = 0; i < n; i++) {
		const zi = r[i]! / diagonal[i]!;
		z[i] = zi;
		p[i] = zi;
		rz += r[i]! * zi;
	}
	let iterations = 0;
	let converged = false;
	while (iterations < maxIterations) {
		if (!(await clock.checkpoint(shouldStop))) {
			x.fill(0);
			return {
				ok: false,
				cancelled: true,
				values: x,
				iterations,
				residualInf,
				converged: false,
				reason: 'cancelled',
			};
		}
		iterations++;
		matvecInto(p, ap);
		let pAp = 0;
		for (let i = 0; i < n; i++) pAp += p[i]! * ap[i]!;
		if (!(pAp > 0) || !Number.isFinite(pAp)) {
			x.fill(0);
			return {
				ok: false,
				values: x,
				iterations,
				residualInf,
				converged: false,
				reason: 'non-spd-iteration',
			};
		}
		const alpha = rz / pAp;
		residualInf = 0;
		for (let i = 0; i < n; i++) {
			x[i] = x[i]! + alpha * p[i]!;
			const ri = r[i]! - alpha * ap[i]!;
			r[i] = ri;
			const abs = Math.abs(ri);
			if (abs > residualInf) residualInf = abs;
		}
		if (residualInf <= target) {
			converged = true;
			break;
		}
		let rzNext = 0;
		for (let i = 0; i < n; i++) {
			const zi = r[i]! / diagonal[i]!;
			z[i] = zi;
			rzNext += r[i]! * zi;
		}
		const beta = rzNext / rz;
		for (let i = 0; i < n; i++) p[i] = z[i]! + beta * p[i]!;
		rz = rzNext;
	}
	if (!converged || residualInf > guard) {
		x.fill(0);
		return {
			ok: false,
			values: x,
			iterations,
			residualInf,
			converged,
			reason: residualInf > guard ? 'residual-guard' : 'max-iterations',
		};
	}
	return { ok: true, values: x, iterations, residualInf, converged };
}

export type NeumannOptions = {
	readonly steps?: number;
	readonly relativeTolerance?: number;
	readonly absoluteTolerance?: number;
	readonly maxIterations?: number;
	readonly residualGuard?: number;
	readonly maxMassRelativeError?: number;
	readonly positivityTolerance?: number;
};

export function createNeumannOperator(
	graphInput: FiniteVolumeGraph,
	options: NeumannOptions = {},
): ReconstructionOperator {
	if (!isRegisteredGraph(graphInput))
		throw new Error('createNeumannOperator requires a registered FiniteVolumeGraph.');
	const steps = options.steps ?? 4;
	if (!Number.isInteger(steps) || steps < 1)
		throw new Error('Neumann steps must be a positive integer.');
	const runtime = GRAPH_RUNTIME.get(graphInput)!;
	const graph = graphInput;
	const n = graph.cells.length;
	const areas = Float64Array.from(graph.cells, (cell) => cell.areaM2);
	const laplacian = lazyLaplacian(runtime, n);
	const laplacianDiagonal = laplacian.diagonal();
	const invSteps = 1 / steps;
	const diag = new Float64Array(n);
	for (let i = 0; i < n; i++) diag[i] = areas[i]! + invSteps * laplacianDiagonal[i]!;
	const ws = createPcgWorkspace(n);
	const rhs = new Float64Array(n);
	const current = new Float64Array(n);
	const matvecInto = (values: Float64Array, out: Float64Array): void => {
		laplacian.actionInto(values, ws.lap);
		for (let i = 0; i < n; i++) out[i] = areas[i]! * values[i]! + invSteps * ws.lap[i]!;
	};
	const apply = (input: readonly number[]): OperatorApplyResult => {
		if (input.length !== n)
			return freezeContract({
				ok: false,
				values: new Array<number>(n).fill(0),
				iterations: 0,
				residualInf: Number.POSITIVE_INFINITY,
				massBefore: 0,
				massAfter: 0,
				massRelativeError: Number.POSITIVE_INFINITY,
				minValue: 0,
				reason: 'dimension-mismatch',
			});
		const requestedNonnegative = input.every((value) => value >= 0);
		for (let i = 0; i < n; i++) current[i] = input[i]!;
		let iterations = 0;
		let maxResidual = 0;
		for (let step = 0; step < steps; step++) {
			let rhsMax = 0;
			for (let i = 0; i < n; i++) {
				const v = areas[i]! * current[i]!;
				rhs[i] = v;
				const abs = Math.abs(v);
				if (abs > rhsMax) rhsMax = abs;
			}
			if (rhsMax === 0) {
				current.fill(0);
				continue;
			}
			const solved = solveSymmetricSPD(
				n,
				matvecInto,
				diag,
				rhs,
				current,
				{
					relativeTolerance: options.relativeTolerance,
					absoluteTolerance: options.absoluteTolerance,
					maxIterations: options.maxIterations,
					residualGuard: options.residualGuard,
				},
				ws,
			);
			iterations += solved.iterations;
			if (!solved.ok)
				return finalizeOperatorResult(graph, input, Array.from(solved.values), {
					iterations,
					residualInf: solved.residualInf,
					requestedNonnegative,
					maxMassRelativeError: options.maxMassRelativeError,
					positivityTolerance: options.positivityTolerance,
					reason: solved.reason ?? 'solve-failed',
				});
			maxResidual = Math.max(maxResidual, solved.residualInf);
			current.set(solved.values);
		}
		return finalizeOperatorResult(graph, input, Array.from(current), {
			iterations,
			residualInf: maxResidual,
			requestedNonnegative,
			maxMassRelativeError: options.maxMassRelativeError,
			positivityTolerance: options.positivityTolerance,
		});
	};
	const applyCooperative = async (
		input: readonly number[],
		clock: SliceClock,
		shouldStop?: () => boolean,
	): Promise<OperatorApplyResult> => {
		if (input.length !== n) return apply(input);
		const requestedNonnegative = input.every((value) => value >= 0);
		for (let i = 0; i < n; i++) current[i] = input[i]!;
		let iterations = 0;
		let maxResidual = 0;
		for (let step = 0; step < steps; step++) {
			let rhsMax = 0;
			for (let i = 0; i < n; i++) {
				const v = areas[i]! * current[i]!;
				rhs[i] = v;
				const abs = Math.abs(v);
				if (abs > rhsMax) rhsMax = abs;
			}
			if (rhsMax === 0) {
				current.fill(0);
				continue;
			}
			const solved = await solveSymmetricSPDCooperative(
				n,
				matvecInto,
				diag,
				rhs,
				current,
				{
					relativeTolerance: options.relativeTolerance,
					absoluteTolerance: options.absoluteTolerance,
					maxIterations: options.maxIterations,
					residualGuard: options.residualGuard,
				},
				ws,
				clock,
				shouldStop,
			);
			iterations += solved.iterations;
			if (!solved.ok)
				return finalizeOperatorResult(graph, input, Array.from(solved.values), {
					iterations,
					residualInf: solved.residualInf,
					requestedNonnegative,
					maxMassRelativeError: options.maxMassRelativeError,
					positivityTolerance: options.positivityTolerance,
					reason: solved.reason ?? 'solve-failed',
				});
			maxResidual = Math.max(maxResidual, solved.residualInf);
			current.set(solved.values);
		}
		return finalizeOperatorResult(graph, input, Array.from(current), {
			iterations,
			residualInf: maxResidual,
			requestedNonnegative,
			maxMassRelativeError: options.maxMassRelativeError,
			positivityTolerance: options.positivityTolerance,
		});
	};
	return Object.freeze({
		contract: 'g4-reconstruction-operator/v1' as const,
		method: 'neumann-diffusion' as const,
		cellIds: Object.freeze(graph.cells.map((cell) => cell.cellId)),
		metadata: freezeContract({
			requestedMethod: 'neumann-diffusion' as const,
			fallbackUsed: false,
			steps,
		}),
		apply,
		applyCooperative,
	});
}

export function createIdentityOperator(graph: FiniteVolumeGraph): ReconstructionOperator {
	const n = graph.cells.length;
	return Object.freeze({
		contract: 'g4-reconstruction-operator/v1' as const,
		method: 'identity' as const,
		cellIds: Object.freeze(graph.cells.map((cell) => cell.cellId)),
		metadata: freezeContract({
			requestedMethod: 'identity' as const,
			fallbackUsed: false,
			label: 'unsmoothed' as const,
		}),
		apply: (input: readonly number[]): OperatorApplyResult => {
			if (input.length !== n)
				return freezeContract({
					ok: false,
					values: new Array<number>(n).fill(0),
					iterations: 0,
					residualInf: Number.POSITIVE_INFINITY,
					massBefore: 0,
					massAfter: 0,
					massRelativeError: Number.POSITIVE_INFINITY,
					minValue: 0,
					reason: 'dimension-mismatch',
				});
			const finite = input.every(Number.isFinite);
			const requestedNonnegative = input.every((value) => value >= 0);
			const minValue = input.reduce((min, value) => Math.min(min, value), Number.POSITIVE_INFINITY);
			const mass = weightedMass(graph, input);
			const negativeViolation = requestedNonnegative && minValue < 0;
			return freezeContract({
				ok: finite && !negativeViolation,
				values: finite && !negativeViolation ? [...input] : new Array<number>(n).fill(0),
				iterations: 0,
				residualInf: 0,
				massBefore: mass,
				massAfter: mass,
				massRelativeError: 0,
				minValue: Number.isFinite(minValue) ? minValue : 0,
				...(finite && !negativeViolation
					? {}
					: { reason: !finite ? 'nonfinite-solution' : 'positivity-violation' }),
			});
		},
	});
}

export type SinkhornOptions = {
	readonly maxIterations?: number;
	readonly tolerance?: number;
	readonly damping?: number;
	readonly maxHops?: number;
	readonly warmStartByCell?: Readonly<Record<string, number>>;
	readonly fallback?: 'identity' | 'neumann';
	readonly fallbackNeumannSteps?: number;
	readonly maxMassRelativeError?: number;
	readonly positivityTolerance?: number;
};

type SparseAffinity = {
	readonly rows: readonly (readonly { readonly j: number; readonly w: number }[])[];
	readonly entries: number;
};

function buildCompactAffinity(
	graph: FiniteVolumeGraph,
	runtime: GraphRuntime,
	bandwidthRadiusByCell: Readonly<Record<string, number>>,
	maxHops: number,
): SparseAffinity {
	const n = graph.cells.length;
	const radii = graph.cells.map((cell) => {
		const radius = bandwidthRadiusByCell[cell.cellId];
		if (!(radius !== undefined && Number.isFinite(radius) && radius > 0))
			throw new Error(`Missing positive bandwidth radius for Sinkhorn cell ${cell.cellId}.`);
		return radius;
	});
	const rows: Map<number, number>[] = Array.from({ length: n }, () => new Map<number, number>());
	for (let i = 0; i < n; i++) rows[i]!.set(i, 1);
	const seenPairs = new Set<string>();
	for (let source = 0; source < n; source++) {
		// Bounded-hop shortest distances over the face graph.
		const best = new Map<number, number>([[source, 0]]);
		let frontier = new Map<number, number>([[source, 0]]);
		for (let hop = 0; hop < maxHops; hop++) {
			const next = new Map<number, number>();
			for (const [node, dist] of frontier) {
				for (const face of runtime.neighbors[node] ?? []) {
					const other = face.i === node ? face.j : face.i;
					if (other === source) continue;
					const candidate = dist + face.centroidDistanceM;
					const previousBest = best.get(other);
					if (previousBest !== undefined && candidate >= previousBest - 1e-12) continue;
					const previousFrontier = next.get(other);
					if (previousFrontier === undefined || candidate < previousFrontier) {
						best.set(other, candidate);
						next.set(other, candidate);
					}
				}
			}
			if (next.size === 0) break;
			frontier = next;
		}
		for (const [other, distance] of best) {
			if (other === source) continue;
			const pairKey = source < other ? `${source}:${other}` : `${other}:${source}`;
			if (seenPairs.has(pairKey)) continue;
			const radiusI = radii[source]!;
			const radiusJ = radii[other]!;
			if (distance > radiusI + radiusJ + 1e-12) continue;
			// Match the Neumann pair diffusion variance: tau = (rA² + rB²)/16,
			// so each Gaussian axis has variance 2·tau = (rA² + rB²)/8 and
			// standard deviation sqrt((rA² + rB²)/8) (= h/2 for uniform h cells).
			const sigma = Math.max(1e-12, Math.sqrt((radiusI * radiusI + radiusJ * radiusJ) / 8));
			const weight = Math.exp(-(distance * distance) / (2 * sigma * sigma));
			if (!(weight > 0) || !Number.isFinite(weight)) continue;
			seenPairs.add(pairKey);
			rows[source]!.set(other, weight);
			rows[other]!.set(source, weight);
		}
	}
	let entries = 0;
	const frozenRows = rows.map((row) => {
		const list = [...row.entries()].map(([j, w]) => ({ j, w })).sort((a, b) => a.j - b.j);
		entries += list.length;
		return list;
	});
	return { rows: frozenRows, entries };
}

export function createSymmetricSinkhornOperator(
	graphInput: FiniteVolumeGraph,
	bandwidthRadiusByCell: Readonly<Record<string, number>>,
	options: SinkhornOptions = {},
): ReconstructionOperator {
	if (!isRegisteredGraph(graphInput))
		throw new Error('createSymmetricSinkhornOperator requires a registered FiniteVolumeGraph.');
	const graph = graphInput;
	const runtime = GRAPH_RUNTIME.get(graphInput)!;
	const n = graph.cells.length;
	const maxIterations = options.maxIterations ?? 500;
	const tolerance = options.tolerance ?? 1e-10;
	const damping = options.damping ?? 1;
	const rawMaxHops = options.maxHops ?? 1;
	if (!Number.isInteger(rawMaxHops) || rawMaxHops < 1)
		throw new Error('Sinkhorn maxHops must be a positive integer.');
	const maxHops = rawMaxHops;
	const areas = graph.cells.map((cell) => cell.areaM2);
	let affinity: SparseAffinity | null = null;
	let failureReason = '';
	try {
		affinity = buildCompactAffinity(graph, runtime, bandwidthRadiusByCell, maxHops);
	} catch (error) {
		failureReason = error instanceof Error ? error.message : String(error);
	}
	let d = new Array<number>(n).fill(1);
	let warmUsed = false;
	if (affinity && options.warmStartByCell) {
		const warm = graph.cells.map((cell) => options.warmStartByCell![cell.cellId]);
		if (
			warm.every((value) => value !== undefined && Number.isFinite(value) && (value as number) > 0)
		) {
			d = warm as number[];
			warmUsed = true;
		}
	}
	let iterations = 0;
	let marginalResidual = Number.POSITIVE_INFINITY;
	if (affinity) {
		// Scale initial guess to the row support when cold-starting.
		if (!warmUsed) {
			for (let i = 0; i < n; i++) {
				const rowSum = affinity.rows[i]!.reduce((sum, entry) => sum + entry.w, 0);
				d[i] = Math.sqrt(areas[i]! / Math.max(rowSum, 1e-30));
			}
		}
		let converged = false;
		for (; iterations < maxIterations; iterations++) {
			const wd = new Array<number>(n).fill(0);
			for (let i = 0; i < n; i++) {
				let sum = 0;
				for (const entry of affinity.rows[i]!) sum += entry.w * d[entry.j]!;
				wd[i] = sum;
			}
			let maxResidual = 0;
			let finite = true;
			const nextD = new Array<number>(n).fill(0);
			for (let i = 0; i < n; i++) {
				const product = d[i]! * wd[i]!;
				if (!(product > 0) || !Number.isFinite(product)) {
					finite = false;
					break;
				}
				const ratio = areas[i]! / product;
				if (!(ratio > 0) || !Number.isFinite(ratio)) {
					finite = false;
					break;
				}
				nextD[i] = d[i]! * ratio ** (0.5 * damping);
				if (!Number.isFinite(nextD[i])) {
					finite = false;
					break;
				}
			}
			if (!finite) {
				failureReason = 'nonfinite-scaling';
				break;
			}
			d = nextD;
			for (let i = 0; i < n; i++) {
				let sum = 0;
				for (const entry of affinity.rows[i]!) sum += entry.w * d[entry.j]!;
				const rowMargin = d[i]! * sum;
				const residual = Math.abs(rowMargin - areas[i]!) / Math.max(areas[i]!, 1e-30);
				if (!Number.isFinite(residual)) {
					finite = false;
					break;
				}
				maxResidual = Math.max(maxResidual, residual);
			}
			if (!finite) {
				failureReason = 'nonfinite-scaling';
				break;
			}
			marginalResidual = maxResidual;
			if (maxResidual <= tolerance) {
				converged = true;
				iterations++;
				break;
			}
		}
		if (!converged && failureReason === '') failureReason = 'insufficient-iterations';
	}
	if (!affinity || failureReason !== '') {
		const fallback = options.fallback ?? 'identity';
		if (fallback === 'neumann') {
			const neumann = createNeumannOperator(graph, {
				steps: options.fallbackNeumannSteps ?? 4,
				maxMassRelativeError: options.maxMassRelativeError,
				positivityTolerance: options.positivityTolerance,
			});
			return Object.freeze({
				contract: 'g4-reconstruction-operator/v1' as const,
				method: neumann.method,
				cellIds: neumann.cellIds,
				metadata: freezeContract({
					...(neumann.metadata as ReconstructionOperatorMetadata),
					requestedMethod: 'symmetric-sinkhorn' as const,
					fallbackUsed: true,
					iterations,
					marginalResidual: Number.isFinite(marginalResidual) ? marginalResidual : undefined,
					warmUsed,
					...(failureReason ? { reason: failureReason } : {}),
				}),
				apply: neumann.apply,
			});
		}
		const identity = createIdentityOperator(graph);
		return Object.freeze({
			contract: 'g4-reconstruction-operator/v1' as const,
			method: 'identity' as const,
			cellIds: identity.cellIds,
			metadata: freezeContract({
				requestedMethod: 'symmetric-sinkhorn' as const,
				fallbackUsed: true,
				label: 'unsmoothed' as const,
				iterations,
				marginalResidual: Number.isFinite(marginalResidual) ? marginalResidual : undefined,
				warmUsed,
				...(failureReason ? { reason: failureReason } : {}),
			}),
			apply: identity.apply,
		});
	}
	const solvedAffinity = affinity!;
	const solvedD = [...d];
	const apply = (input: readonly number[]): OperatorApplyResult => {
		if (input.length !== n)
			return freezeContract({
				ok: false,
				values: new Array<number>(n).fill(0),
				iterations: 0,
				residualInf: Number.POSITIVE_INFINITY,
				massBefore: 0,
				massAfter: 0,
				massRelativeError: Number.POSITIVE_INFINITY,
				minValue: 0,
				reason: 'dimension-mismatch',
			});
		const requestedNonnegative = input.every((value) => value >= 0);
		const output = new Array<number>(n).fill(0);
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (const entry of solvedAffinity.rows[i]!) {
				sum += entry.w * solvedD[entry.j]! * input[entry.j]!;
			}
			output[i] = (solvedD[i]! * sum) / areas[i]!;
		}
		return finalizeOperatorResult(graph, input, output, {
			iterations,
			residualInf:
				marginalResidual *
				Math.max(
					1,
					areas.reduce((max, value) => Math.max(max, value), 0),
				),
			requestedNonnegative,
			maxMassRelativeError: options.maxMassRelativeError,
			positivityTolerance: options.positivityTolerance,
		});
	};
	return Object.freeze({
		contract: 'g4-reconstruction-operator/v1' as const,
		method: 'symmetric-sinkhorn' as const,
		cellIds: Object.freeze(graph.cells.map((cell) => cell.cellId)),
		metadata: freezeContract({
			requestedMethod: 'symmetric-sinkhorn' as const,
			fallbackUsed: false,
			iterations,
			marginalResidual,
			warmUsed,
			affinityEntries: solvedAffinity.entries,
		}),
		apply,
	});
}

export function materializeReconstructionOperator(
	operator: ReconstructionOperator,
): readonly (readonly number[])[] {
	const n = operator.cellIds.length;
	const matrix: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
	for (let col = 0; col < n; col++) {
		const basis = new Array<number>(n).fill(0);
		basis[col] = 1;
		const result = operator.apply(basis);
		if (!result.ok)
			throw new Error(
				`Operator materialization failed for column ${col}: ${result.reason ?? 'unknown'}`,
			);
		for (let row = 0; row < n; row++) matrix[row]![col] = result.values[row]!;
	}
	return matrix;
}

export type ReconstructionLawCheck = {
	readonly matrix: readonly (readonly number[])[];
	readonly minEntry: number;
	readonly nonnegative: boolean;
	readonly forbiddenCrossComponentTransfer: number;
	readonly constantRightError: number;
	readonly weightedLeftError: number;
	readonly componentConstantErrors: Readonly<Record<string, number>>;
	readonly componentWeightedErrors: Readonly<Record<string, number>>;
	readonly maxComponentConstantError: number;
	readonly maxComponentWeightedError: number;
};

export function verifyReconstructionOperatorLaws(
	operator: ReconstructionOperator,
	graph: FiniteVolumeGraph,
	tolerance = 1e-8,
): ReconstructionLawCheck {
	const matrix = materializeReconstructionOperator(operator);
	const n = graph.cells.length;
	if (operator.cellIds.length !== n || graph.cells.length !== n)
		throw new Error('Operator and graph cell counts disagree.');
	const graphIndexOfOperatorIndex = operator.cellIds.map((id) => {
		const index = graph.cells.findIndex((cell) => cell.cellId === id);
		if (index < 0) throw new Error(`Operator cell ${id} missing from graph.`);
		return index;
	});
	const operatorIndexOfGraphIndex = new Array<number>(n).fill(-1);
	for (let index = 0; index < n; index++)
		operatorIndexOfGraphIndex[graphIndexOfOperatorIndex[index]!] = index;
	let minEntry = Number.POSITIVE_INFINITY;
	let forbiddenCrossComponentTransfer = 0;
	for (let row = 0; row < n; row++) {
		for (let col = 0; col < n; col++) {
			const value = matrix[row]![col]!;
			minEntry = Math.min(minEntry, value);
			const graphRow = graphIndexOfOperatorIndex[row]!;
			const graphCol = graphIndexOfOperatorIndex[col]!;
			if (
				graph.cells[graphRow]!.connectedComponentId !== graph.cells[graphCol]!.connectedComponentId
			)
				forbiddenCrossComponentTransfer = Math.max(
					forbiddenCrossComponentTransfer,
					Math.abs(value),
				);
		}
	}
	let constantRightError = 0;
	for (let row = 0; row < n; row++) {
		let sum = 0;
		for (let col = 0; col < n; col++) sum += matrix[row]![col]!;
		constantRightError = Math.max(constantRightError, Math.abs(sum - 1));
	}
	let weightedLeftError = 0;
	for (let col = 0; col < n; col++) {
		const graphCol = graphIndexOfOperatorIndex[col]!;
		let sum = 0;
		for (let row = 0; row < n; row++) {
			const graphRow = graphIndexOfOperatorIndex[row]!;
			sum += graph.cells[graphRow]!.areaM2 * matrix[row]![col]!;
		}
		const error = Math.abs(sum - graph.cells[graphCol]!.areaM2);
		weightedLeftError = Math.max(weightedLeftError, error);
	}
	const componentConstantErrors: Record<string, number> = {};
	const componentWeightedErrors: Record<string, number> = {};
	let maxComponentConstantError = 0;
	let maxComponentWeightedError = 0;
	for (const component of graph.components) {
		const graphIndices = component.cellIds.map(
			(id) => graphIndexOfOperatorIndex.find((_, i) => operator.cellIds[i] === id)!,
		);
		const localIndices = component.cellIds.map((id) => operator.cellIds.indexOf(id));
		let constantError = 0;
		let weightedError = 0;
		for (let localRow = 0; localRow < localIndices.length; localRow++) {
			const row = localIndices[localRow]!;
			let sum = 0;
			for (const col of localIndices) sum += matrix[row]![col]!;
			constantError = Math.max(constantError, Math.abs(sum - 1));
			const graphCol = graphIndices[localRow]!;
			let weightedSum = 0;
			for (let localInner = 0; localInner < localIndices.length; localInner++) {
				const innerRow = localIndices[localInner]!;
				weightedSum += graph.cells[graphIndices[localInner]!]!.areaM2 * matrix[innerRow]![row]!;
			}
			const weighted = Math.abs(weightedSum - graph.cells[graphCol]!.areaM2);
			weightedError = Math.max(weightedError, weighted);
		}
		componentConstantErrors[component.componentId] = constantError;
		componentWeightedErrors[component.componentId] = weightedError;
		maxComponentConstantError = Math.max(maxComponentConstantError, constantError);
		maxComponentWeightedError = Math.max(maxComponentWeightedError, weightedError);
	}
	return freezeContract({
		matrix,
		minEntry: Number.isFinite(minEntry) ? minEntry : 0,
		nonnegative: minEntry >= -Math.max(tolerance, 1e-9),
		forbiddenCrossComponentTransfer,
		constantRightError,
		weightedLeftError,
		componentConstantErrors,
		componentWeightedErrors,
		maxComponentConstantError,
		maxComponentWeightedError,
	});
}

export type UniformDiskControlResult = {
	readonly values: readonly number[];
	readonly radiusM: number;
	readonly massBefore: number;
	readonly massAfter: number;
	readonly massRelativeError: number;
};

/** Fixed uniform-disk gather control on cell centroids, normalized by included cell area. */
export function uniformDiskControl(
	graph: FiniteVolumeGraph,
	values: readonly number[],
	radiusM: number,
): UniformDiskControlResult {
	if (!isRegisteredGraph(graph)) throw new Error('uniformDiskControl requires a registered graph.');
	if (values.length !== graph.cells.length)
		throw new Error('Uniform disk control dimension mismatch.');
	const n = graph.cells.length;
	const output = new Array<number>(n).fill(0);
	for (let i = 0; i < n; i++) {
		const center = graph.cells[i]!;
		let weighted = 0;
		let totalArea = 0;
		for (let j = 0; j < n; j++) {
			const other = graph.cells[j]!;
			if (other.connectedComponentId !== center.connectedComponentId) continue;
			const scaleA = Math.sqrt(center.chartAreaScaleM2);
			const scaleB = Math.sqrt(other.chartAreaScaleM2);
			const distance =
				Math.hypot(
					center.centroidChart[0] - other.centroidChart[0],
					center.centroidChart[1] - other.centroidChart[1],
				) *
				((scaleA + scaleB) / 2);
			if (distance > radiusM + 1e-12) continue;
			weighted += other.areaM2 * values[j]!;
			totalArea += other.areaM2;
		}
		output[i] = totalArea > 0 ? weighted / totalArea : 0;
	}
	const massBefore = weightedMass(graph, values);
	const massAfter = weightedMass(graph, output);
	return {
		values: Object.freeze(output),
		radiusM,
		massBefore,
		massAfter,
		massRelativeError: Math.abs(massAfter - massBefore) / Math.max(1e-30, Math.abs(massBefore)),
	};
}

export type RawReceiverFieldSource = {
	readonly sourceId: string;
	readonly baseGain: number;
	readonly roots: number;
	readonly misses: number;
};

export type RawReceiverCellSource = {
	readonly sourceId: string;
	readonly roots: number;
	/** Cumulative integrated flux over all `roots` roots: `roots · coveredArea · density`. */
	readonly fluxBase: readonly number[];
	readonly densityBase: readonly number[];
	readonly absFluxBase?: readonly number[];
	/** Equivalent inherited root count in [0, roots]; fractional values are valid after merged remaps. */
	readonly inheritedCount?: number;
	readonly collapsedFraction?: number;
};

export type RawReceiverFieldCell = {
	readonly cellId: string;
	readonly supportLeafId: string;
	readonly coveredAreaM2: number;
	readonly perSource: Readonly<Record<string, RawReceiverCellSource>>;
};

export type RawReceiverField = {
	readonly contract: 'g4-raw-receiver-field/v1';
	readonly generation: number;
	readonly status: 'measured' | 'provisional';
	readonly basisKey: string;
	readonly dimension: number;
	readonly channelSignedness: readonly boolean[];
	readonly channelUnits: readonly string[];
	readonly sources: Readonly<Record<string, RawReceiverFieldSource>>;
	readonly cells: Readonly<Record<string, RawReceiverFieldCell>>;
	readonly omittedMassBound: number;
};

export type RawReceiverFieldReadResult =
	| { readonly ok: true; readonly field: RawReceiverField }
	| {
			readonly ok: false;
			readonly status: 'pending' | 'unavailable' | 'unsupported';
			readonly reason: string;
			readonly message: string;
			readonly pendingSourceIds?: readonly string[];
			readonly missingReplicates?: readonly {
				readonly sourceId: string;
				readonly replicateId: string;
			}[];
	  };

export function readRawReceiverField(input: {
	readonly reader: RawMeasureReader;
	readonly mesh: ReceiverMesh;
	readonly functional: ScopedFunctional;
	readonly sourceFilter: readonly string[] | null;
	readonly gains: Readonly<Record<string, number>>;
	readonly channelSignedness?: readonly boolean[];
	readonly allowProvisional?: boolean;
	readonly expectedPartitionGeneration?: string;
}): RawReceiverFieldReadResult {
	const { reader, mesh } = input;
	const leafCells = mesh.cells.filter((cell) => cell.isLeaf);
	if (leafCells.length === 0)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'empty-mesh',
			message: 'Cannot read a raw receiver field for an empty mesh.',
		};
	const baseCellsById = new Map<string, ReceiverCell>();
	for (const cell of mesh.cells)
		if (cell.cellId === cell.baseCellId) baseCellsById.set(cell.cellId, cell);
	const uniqueMeasureLeafIds = [...new Set(leafCells.map((cell) => cell.measureLeafId))].sort();
	let dimension = 0;
	let channelUnits: readonly string[] = [];
	let basisKey = '';
	let generation = 0;
	let status: 'measured' | 'provisional' = 'measured';
	let omittedMassBound = 0;
	const sourceSummaries = new Map<string, RawReceiverFieldSource>();
	const leafReads = new Map<
		string,
		ScopedRawReadResult & { readonly status: 'measured' | 'provisional' }
	>();
	for (const leafId of uniqueMeasureLeafIds) {
		const read = reader.readRawMeasure({
			support: {
				kind: 'leaf',
				leafId,
				...(input.expectedPartitionGeneration
					? { expectedPartitionGeneration: input.expectedPartitionGeneration }
					: {}),
			},
			covariance: false,
			functional: input.functional,
			sourceFilter: input.sourceFilter,
			gains: input.gains,
			...(input.allowProvisional !== undefined ? { allowProvisional: input.allowProvisional } : {}),
		});
		if (read.status === 'pending')
			return {
				ok: false,
				status: 'pending',
				reason: 'measure-pending',
				message: read.reason,
				pendingSourceIds: read.pendingSourceIds,
				missingReplicates: read.missingReplicates,
			};
		if (read.status === 'unavailable')
			return {
				ok: false,
				status: 'unavailable',
				reason: read.reason,
				message: read.message,
			};
		if (leafReads.size === 0) {
			basisKey = read.basisKey;
			channelUnits = read.channelUnits;
			dimension = read.combinedDensity.length;
			generation = read.generation;
		} else if (
			read.basisKey !== basisKey ||
			read.channelUnits.length !== channelUnits.length ||
			read.combinedDensity.length !== dimension
		)
			return {
				ok: false,
				status: 'unsupported',
				reason: 'inconsistent-leaf-basis',
				message: 'Leaf raw reads disagree on basis key, units or dimension.',
			};
		if (read.status === 'provisional') status = 'provisional';
		omittedMassBound = Math.max(omittedMassBound, read.omittedMassBound);
		leafReads.set(leafId, read);
		for (const contribution of read.sourceContributions) {
			const existing = sourceSummaries.get(contribution.sourceId);
			if (existing) {
				if (
					existing.baseGain !== contribution.baseGain ||
					existing.roots !== contribution.roots ||
					existing.misses !== contribution.misses
				)
					return {
						ok: false,
						status: 'unsupported',
						reason: 'inconsistent-source-counts',
						message: `Leaf raw reads disagree on source ${contribution.sourceId} counts or gain.`,
					};
			} else {
				sourceSummaries.set(contribution.sourceId, {
					sourceId: contribution.sourceId,
					baseGain: contribution.baseGain,
					roots: contribution.roots,
					misses: contribution.misses,
				});
			}
		}
	}
	const signedness =
		input.channelSignedness !== undefined
			? [...input.channelSignedness]
			: new Array<boolean>(dimension).fill(false);
	if (signedness.length !== dimension || !signedness.every((value) => typeof value === 'boolean'))
		return {
			ok: false,
			status: 'unsupported',
			reason: 'invalid-channel-signedness',
			message: 'channelSignedness must match the raw field dimension.',
		};
	const cells: Record<string, RawReceiverFieldCell> = {};
	for (const cell of leafCells) {
		const read = leafReads.get(cell.measureLeafId)!;
		const baseCell = baseCellsById.get(cell.baseCellId);
		if (!baseCell)
			return {
				ok: false,
				status: 'unsupported',
				reason: 'missing-base-cell',
				message: `Mesh cell ${cell.cellId} has no base measurement cell ${cell.baseCellId}.`,
			};
		const areaTolerance = Math.max(1e-9, 1e-8 * Math.max(1, read.support.coveredAreaM2));
		if (Math.abs(baseCell.coveredAreaM2 - read.support.coveredAreaM2) > areaTolerance)
			return {
				ok: false,
				status: 'unsupported',
				reason: 'coverage-area-mismatch',
				message: `Receiver coverage area for ${baseCell.cellId} disagrees with accepted measure support.`,
			};
		const ratio =
			cell.cellId === baseCell.cellId
				? 1
				: cell.coveredAreaM2 / Math.max(baseCell.coveredAreaM2, 1e-30);
		const perSource: Record<string, RawReceiverCellSource> = {};
		for (const contribution of read.sourceContributions) {
			const roots = contribution.roots;
			const fluxBase = contribution.integratedFluxBase.map((value) => value * roots * ratio);
			const densityBase = [...contribution.rawDensityBase];
			const absFluxBase = fluxBase.map((value) => Math.abs(value));
			perSource[contribution.sourceId] = {
				sourceId: contribution.sourceId,
				roots,
				fluxBase,
				densityBase,
				absFluxBase,
				inheritedCount: ratio < 1 ? roots : 0,
				collapsedFraction: ratio < 1 ? 1 : 0,
			};
		}
		cells[cell.cellId] = {
			cellId: cell.cellId,
			supportLeafId: cell.measureLeafId,
			coveredAreaM2: cell.coveredAreaM2,
			perSource,
		};
	}
	const sources: Record<string, RawReceiverFieldSource> = {};
	for (const sourceId of [...sourceSummaries.keys()].sort(compareCodeUnits))
		sources[sourceId] = sourceSummaries.get(sourceId)!;
	const field: RawReceiverField = freezeContract({
		contract: 'g4-raw-receiver-field/v1' as const,
		generation,
		status,
		basisKey,
		dimension,
		channelSignedness: signedness,
		channelUnits,
		sources,
		cells,
		omittedMassBound,
	});
	return { ok: true, field };
}

/**
 * WS5/C20 cooperative raw receiver field reader. Identical validation and
 * output to `readRawReceiverField`, slicing leaf reads, per-cell assembly,
 * and freezing across `clock` checkpoints so no worker unit exceeds 16 ms.
 */
export async function readRawReceiverFieldCooperative(
	input: Parameters<typeof readRawReceiverField>[0],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<
	| RawReceiverFieldReadResult
	| {
			readonly ok: false;
			readonly status: 'cancelled';
			readonly reason: 'cancelled';
			readonly message: string;
	  }
> {
	const cancelled = {
		ok: false,
		status: 'cancelled',
		reason: 'cancelled',
		message: 'Cooperative raw receiver field read cancelled.',
	} as const;
	const stop = async () => clock.shouldYield() && !(await clock.checkpoint(shouldStop));
	if (shouldStop?.() || (await stop())) return cancelled;
	const { reader, mesh } = input;
	const leafCells: ReceiverCell[] = [];
	const baseCellsById = new Map<string, ReceiverCell>();
	const measureLeafIds = new Set<string>();
	for (let index = 0; index < mesh.cells.length; index++) {
		if (index % 512 === 0 && (await stop())) return cancelled;
		const cell = mesh.cells[index]!;
		if (cell.cellId === cell.baseCellId) baseCellsById.set(cell.cellId, cell);
		if (!cell.isLeaf) continue;
		leafCells.push(cell);
		measureLeafIds.add(cell.measureLeafId);
	}
	if (leafCells.length === 0)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'empty-mesh',
			message: 'Cannot read a raw receiver field for an empty mesh.',
		};
	if (await stop()) return cancelled;
	// In mesh order: nothing below depends on it, and sorting them takes one long step.
	const uniqueMeasureLeafIds = [...measureLeafIds];
	let dimension = 0;
	let channelUnits: readonly string[] = [];
	let basisKey = '';
	let generation = 0;
	let status: 'measured' | 'provisional' = 'measured';
	let omittedMassBound = 0;
	const sourceSummaries = new Map<string, RawReceiverFieldSource>();
	type MeasuredRead = ScopedRawReadResult & { readonly status: 'measured' | 'provisional' };
	const leafReads = new Map<string, MeasuredRead>();
	// Light lands on few cells. One full read of an unlit leaf checks the request and
	// gives the zero record of every source; the other unlit leaves share it.
	let unlitRead: MeasuredRead | null = null;
	const unlitAreas = new Map<string, number>();
	for (let li = 0; li < uniqueMeasureLeafIds.length; li++) {
		if (clock.shouldYield() && (await stop())) return cancelled;
		const leafId = uniqueMeasureLeafIds[li]!;
		const unlit = reader.readUnlitSupport?.(leafId, input.expectedPartitionGeneration) ?? null;
		if (unlit && unlitRead) {
			unlitAreas.set(leafId, unlit.coveredAreaM2);
			continue;
		}
		const read = reader.readRawMeasure({
			support: {
				kind: 'leaf',
				leafId,
				...(input.expectedPartitionGeneration
					? { expectedPartitionGeneration: input.expectedPartitionGeneration }
					: {}),
			},
			covariance: false,
			functional: input.functional,
			sourceFilter: input.sourceFilter,
			gains: input.gains,
			...(input.allowProvisional !== undefined ? { allowProvisional: input.allowProvisional } : {}),
		});
		if (read.status === 'pending')
			return {
				ok: false,
				status: 'pending',
				reason: 'measure-pending',
				message: read.reason,
				pendingSourceIds: read.pendingSourceIds,
				missingReplicates: read.missingReplicates,
			};
		if (read.status === 'unavailable')
			return {
				ok: false,
				status: 'unavailable',
				reason: read.reason,
				message: read.message,
			};
		if (leafReads.size === 0) {
			basisKey = read.basisKey;
			channelUnits = read.channelUnits;
			dimension = read.combinedDensity.length;
			generation = read.generation;
		} else if (
			read.basisKey !== basisKey ||
			read.channelUnits.length !== channelUnits.length ||
			read.combinedDensity.length !== dimension
		)
			return {
				ok: false,
				status: 'unsupported',
				reason: 'inconsistent-leaf-basis',
				message: 'Leaf raw reads disagree on basis key, units or dimension.',
			};
		if (read.status === 'provisional') status = 'provisional';
		omittedMassBound = Math.max(omittedMassBound, read.omittedMassBound);
		leafReads.set(leafId, read);
		if (unlit) unlitRead = read;
		for (const contribution of read.sourceContributions) {
			const existing = sourceSummaries.get(contribution.sourceId);
			if (existing) {
				if (
					existing.baseGain !== contribution.baseGain ||
					existing.roots !== contribution.roots ||
					existing.misses !== contribution.misses
				)
					return {
						ok: false,
						status: 'unsupported',
						reason: 'inconsistent-source-counts',
						message: `Leaf raw reads disagree on source ${contribution.sourceId} counts or gain.`,
					};
			} else {
				sourceSummaries.set(contribution.sourceId, {
					sourceId: contribution.sourceId,
					baseGain: contribution.baseGain,
					roots: contribution.roots,
					misses: contribution.misses,
				});
			}
		}
	}
	const signedness =
		input.channelSignedness !== undefined
			? [...input.channelSignedness]
			: new Array<boolean>(dimension).fill(false);
	if (signedness.length !== dimension || !signedness.every((value) => typeof value === 'boolean'))
		return {
			ok: false,
			status: 'unsupported',
			reason: 'invalid-channel-signedness',
			message: 'channelSignedness must match the raw field dimension.',
		};
	const cells: Record<string, RawReceiverFieldCell> = {};
	let unlitSources: RawReceiverFieldCell['perSource'] | null = null;
	for (let ci = 0; ci < leafCells.length; ci++) {
		if (ci > 0 && ci % 32 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return {
				ok: false,
				status: 'cancelled',
				reason: 'cancelled',
				message: 'Cooperative raw receiver field read cancelled.',
			};
		const cell = leafCells[ci]!;
		const unlitArea = unlitAreas.get(cell.measureLeafId);
		const read = unlitArea === undefined ? leafReads.get(cell.measureLeafId)! : unlitRead!;
		const supportAreaM2 = unlitArea ?? read.support.coveredAreaM2;
		const baseCell = baseCellsById.get(cell.baseCellId);
		if (!baseCell)
			return {
				ok: false,
				status: 'unsupported',
				reason: 'missing-base-cell',
				message: `Mesh cell ${cell.cellId} has no base measurement cell ${cell.baseCellId}.`,
			};
		const areaTolerance = Math.max(1e-9, 1e-8 * Math.max(1, supportAreaM2));
		if (Math.abs(baseCell.coveredAreaM2 - supportAreaM2) > areaTolerance)
			return {
				ok: false,
				status: 'unsupported',
				reason: 'coverage-area-mismatch',
				message: `Receiver coverage area for ${baseCell.cellId} disagrees with accepted measure support.`,
			};
		const ratio =
			cell.cellId === baseCell.cellId
				? 1
				: cell.coveredAreaM2 / Math.max(baseCell.coveredAreaM2, 1e-30);
		const shares = read === unlitRead && ratio === 1;
		const perSource: Record<string, RawReceiverCellSource> = {};
		for (const contribution of shares && unlitSources ? [] : read.sourceContributions) {
			const roots = contribution.roots;
			const fluxBase = Object.freeze(
				contribution.integratedFluxBase.map((value) => value * roots * ratio),
			);
			const densityBase = Object.freeze([...contribution.rawDensityBase]);
			const absFluxBase = Object.freeze(fluxBase.map((value) => Math.abs(value)));
			perSource[contribution.sourceId] = Object.freeze({
				sourceId: contribution.sourceId,
				roots,
				fluxBase,
				densityBase,
				absFluxBase,
				inheritedCount: ratio < 1 ? roots : 0,
				collapsedFraction: ratio < 1 ? 1 : 0,
			});
		}
		if (shares) unlitSources ??= Object.freeze(perSource);
		cells[cell.cellId] = Object.freeze({
			cellId: cell.cellId,
			supportLeafId: cell.measureLeafId,
			coveredAreaM2: cell.coveredAreaM2,
			perSource: shares ? unlitSources! : Object.freeze(perSource),
		});
	}
	const sources: Record<string, RawReceiverFieldSource> = {};
	for (const sourceId of [...sourceSummaries.keys()].sort(compareCodeUnits))
		sources[sourceId] = Object.freeze(sourceSummaries.get(sourceId)!);
	const field: RawReceiverField = Object.freeze({
		contract: 'g4-raw-receiver-field/v1' as const,
		generation,
		status,
		basisKey,
		dimension,
		channelSignedness: Object.freeze(signedness),
		channelUnits: Object.freeze([...channelUnits]),
		sources: Object.freeze(sources),
		cells: Object.freeze(cells),
		omittedMassBound,
	});
	return { ok: true, field };
}

/**
 * `identity` is Stage 6a's reasoned fallback: the raw per-cell density
 * itself, unbiased and unsmoothed, published where diffusion bias is excessive.
 */
export type ReconstructionMethod = 'neumann-diffusion' | 'symmetric-sinkhorn' | 'identity';

export type ReconstructedCellSource = {
	readonly sourceId: string;
	readonly valuesBase: readonly number[];
	readonly densityBase: readonly number[];
	readonly roots: number;
	readonly gainFactor: number;
	readonly bandwidthRadiusM: number;
	readonly supportAreaM2: number;
	readonly collapsedFraction: number;
	readonly inheritedCountFraction: number;
};

export type ReconstructedReceiverCell = {
	readonly cellId: string;
	readonly coveredAreaM2: number;
	readonly combinedValues: readonly number[];
	readonly perSource: Readonly<Record<string, ReconstructedCellSource>>;
};

export type ReconstructedReceiverField = {
	readonly contract: 'g4-reconstructed-receiver-field/v1';
	readonly status: 'measured' | 'provisional';
	readonly method: ReconstructionMethod;
	readonly effectiveMethodBySource: Readonly<Record<string, string>>;
	readonly basisKey: string;
	readonly dimension: number;
	readonly channelSignedness: readonly boolean[];
	readonly channelUnits: readonly string[];
	readonly cellIds: readonly string[];
	readonly cells: Readonly<Record<string, ReconstructedReceiverCell>>;
	readonly sources: Readonly<
		Record<
			string,
			{
				readonly baseGain: number;
				readonly roots: number;
				readonly gainFactor: number;
				/** Per-root mean integrated flux Σ_C area_C · density_C (not scaled by roots). */
				readonly totalFluxBase: readonly number[];
				readonly totalFluxReconstructed: readonly number[];
				readonly conservationRelativeError: readonly number[];
				readonly bandwidthRadiusMByCell: Readonly<Record<string, number>>;
			}
		>
	>;
	readonly collapsedHistoryFraction: number;
	readonly omittedMassBound: number;
	readonly diagnostics: {
		readonly operatorFallbackSources: readonly string[];
		readonly maxResidual: number;
		readonly minPhysicalValue: number;
		readonly negativePhysicalThreshold: number;
		readonly hasNegativePublishedTotal: boolean;
		readonly maxInheritedCountFraction: number;
	};
	/** The part of the values that receivers gathered, when any did. */
	readonly daylight?: FieldDaylight;
};

export type DeferredReconstructionResult =
	| { readonly ok: true; readonly field: ReconstructedReceiverField }
	| {
			readonly ok: false;
			readonly status: 'unavailable' | 'withheld';
			readonly reason: string;
			readonly message: string;
	  };

function zeroVector(d: number): number[] {
	return new Array<number>(d).fill(0);
}

export function buildDeferredReconstructionField(input: {
	readonly mesh: ReceiverMesh;
	readonly rawField: RawReceiverField;
	readonly gains: Readonly<Record<string, number>>;
	readonly sourceFilter?: readonly string[] | null;
	readonly method: ReconstructionMethod;
	readonly bandwidthPlan?: BandwidthPlan;
	readonly allowProvisional?: boolean;
	/** Maximum collapsed-history fraction accepted for publication (default 0: replay required). */
	readonly certifiedMaxCollapsedFraction?: number;
	/** Maximum inherited-count fraction accepted for publication (default 0: replay required). */
	readonly certifiedMaxInheritedCountFraction?: number;
	readonly neumann?: NeumannOptions;
	readonly sinkhorn?: SinkhornOptions;
	readonly diffusivityByCell?: Readonly<Record<string, number>>;
}): DeferredReconstructionResult {
	const { mesh, rawField } = input;
	if (
		input.method !== 'neumann-diffusion' &&
		input.method !== 'symmetric-sinkhorn' &&
		input.method !== 'identity'
	)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'invalid-reconstruction-method',
			message: 'Reconstruction method must be neumann-diffusion, symmetric-sinkhorn or identity.',
		};
	if (rawField.status === 'provisional' && input.allowProvisional !== true)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'provisional-not-permitted',
			message: 'Raw receiver field is provisional; allowProvisional is required.',
		};
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	if (leaves.length === 0)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'empty-mesh',
			message: 'Deferred reconstruction requires receiver cells.',
		};
	const registeredSources = Object.keys(rawField.sources).sort(compareCodeUnits);
	let selectedSources: string[];
	if (input.sourceFilter === undefined || input.sourceFilter === null) {
		selectedSources = registeredSources;
	} else {
		if (!Array.isArray(input.sourceFilter) || input.sourceFilter.length === 0)
			return {
				ok: false,
				status: 'unavailable',
				reason: 'empty-source-filter',
				message: 'Explicit sourceFilter must be nonempty (use null for all).',
			};
		const seen = new Set<string>();
		for (const sourceId of input.sourceFilter) {
			if (seen.has(sourceId) || !rawField.sources[sourceId])
				return {
					ok: false,
					status: 'unavailable',
					reason: 'invalid-source-filter',
					message: `Unknown or duplicate source filter id "${sourceId}".`,
				};
			seen.add(sourceId);
		}
		selectedSources = [...input.sourceFilter].sort(compareCodeUnits);
	}
	if (selectedSources.length === 0)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'no-sources',
			message: 'Raw receiver field has no registered sources.',
		};
	for (const sourceId of selectedSources) {
		const gain = input.gains[sourceId];
		if (!(gain !== undefined && Number.isFinite(gain) && gain >= 0))
			return {
				ok: false,
				status: 'unavailable',
				reason: 'invalid-gain',
				message: `Gain for "${sourceId}" must be finite and nonnegative.`,
			};
	}
	const dimension = rawField.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'invalid-raw-dimension',
			message: 'Raw receiver field needs a positive integer dimension.',
		};
	if (
		!Array.isArray(rawField.channelSignedness) ||
		rawField.channelSignedness.length !== dimension ||
		!rawField.channelSignedness.every((value) => typeof value === 'boolean') ||
		!Array.isArray(rawField.channelUnits) ||
		rawField.channelUnits.length !== dimension ||
		!rawField.channelUnits.every((unit) => typeof unit === 'string' && unit.length > 0)
	)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'invalid-raw-field-metadata',
			message: 'Raw receiver field channel signedness or units disagree with its dimension.',
		};
	const collapsedBound = input.certifiedMaxCollapsedFraction ?? 0;
	const inheritedBound = input.certifiedMaxInheritedCountFraction ?? 0;
	if (
		!(collapsedBound >= 0 && collapsedBound <= 1 && Number.isFinite(collapsedBound)) ||
		!(inheritedBound >= 0 && inheritedBound <= 1 && Number.isFinite(inheritedBound))
	)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'invalid-collapsed-history-bound',
			message: 'Certified collapsed and inherited history bounds must be in [0, 1].',
		};
	for (const cell of leaves) {
		const rawCell = rawField.cells[cell.cellId];
		if (!rawCell)
			return {
				ok: false,
				status: 'unavailable',
				reason: 'raw-field-missing-cell',
				message: `Raw receiver field is missing receiver cell ${cell.cellId}.`,
			};
		const areaTolerance = Math.max(
			1e-9,
			1e-8 * Math.max(1, cell.coveredAreaM2, Math.abs(rawCell.coveredAreaM2 ?? 0)),
		);
		if (
			!Number.isFinite(rawCell.coveredAreaM2) ||
			Math.abs(rawCell.coveredAreaM2 - cell.coveredAreaM2) > areaTolerance
		)
			return {
				ok: false,
				status: 'unavailable',
				reason: 'coverage-area-mismatch',
				message: `Raw cell ${cell.cellId} covered area disagrees with receiver mesh leaf area.`,
			};
		for (const sourceId of selectedSources) {
			const entry = rawCell.perSource[sourceId];
			if (!entry)
				return {
					ok: false,
					status: 'unavailable',
					reason: 'raw-field-missing-source',
					message: `Raw receiver field is missing source ${sourceId} for cell ${cell.cellId}.`,
				};
			const source = rawField.sources[sourceId];
			if (
				!source ||
				!Number.isInteger(source.roots) ||
				source.roots <= 0 ||
				entry.roots !== source.roots
			)
				return {
					ok: false,
					status: 'unavailable',
					reason: 'raw-source-roots-mismatch',
					message: `Raw source ${sourceId} roots disagree with cell ${cell.cellId}.`,
				};
			if (
				!Array.isArray(entry.densityBase) ||
				entry.densityBase.length !== dimension ||
				!Array.isArray(entry.fluxBase) ||
				entry.fluxBase.length !== dimension
			)
				return {
					ok: false,
					status: 'unavailable',
					reason: 'raw-dimension-mismatch',
					message: `Raw cell ${cell.cellId} source ${sourceId} density or flux disagrees with dimension ${dimension}.`,
				};
			if (!entry.densityBase.every((value) => Number.isFinite(value)))
				return {
					ok: false,
					status: 'withheld',
					reason: 'nonfinite-raw-density',
					message: `Raw cell ${cell.cellId} source ${sourceId} contains a non-finite density.`,
				};
			if (
				!entry.fluxBase.every((value) => Number.isFinite(value)) ||
				(entry.absFluxBase !== undefined &&
					(!Array.isArray(entry.absFluxBase) ||
						entry.absFluxBase.length !== dimension ||
						!entry.absFluxBase.every((value) => Number.isFinite(value))))
			)
				return {
					ok: false,
					status: 'unavailable',
					reason: 'invalid-raw-flux',
					message: `Raw cell ${cell.cellId} source ${sourceId} flux is not finite.`,
				};
			if (
				entry.collapsedFraction !== undefined &&
				(!Number.isFinite(entry.collapsedFraction) ||
					entry.collapsedFraction < 0 ||
					entry.collapsedFraction > 1)
			)
				return {
					ok: false,
					status: 'unavailable',
					reason: 'invalid-collapsed-history',
					message: `Raw cell ${cell.cellId} source ${sourceId} collapsed fraction is outside [0, 1].`,
				};
			if (
				entry.inheritedCount !== undefined &&
				(!Number.isFinite(entry.inheritedCount) ||
					entry.inheritedCount < 0 ||
					entry.inheritedCount > entry.roots)
			)
				return {
					ok: false,
					status: 'unavailable',
					reason: 'invalid-inherited-history',
					message: `Raw cell ${cell.cellId} source ${sourceId} inherited count is invalid.`,
				};
		}
	}
	let maxCollapsedBeforeOperator = 0;
	let maxInheritedBeforeOperator = 0;
	for (const cell of leaves) {
		const rawCell = rawField.cells[cell.cellId]!;
		for (const sourceId of selectedSources) {
			const entry = rawCell.perSource[sourceId]!;
			maxCollapsedBeforeOperator = Math.max(
				maxCollapsedBeforeOperator,
				entry.collapsedFraction ?? 0,
			);
			if (entry.roots > 0)
				maxInheritedBeforeOperator = Math.max(
					maxInheritedBeforeOperator,
					(entry.inheritedCount ?? 0) / entry.roots,
				);
		}
	}
	if (
		maxCollapsedBeforeOperator > collapsedBound + 1e-12 ||
		maxInheritedBeforeOperator > inheritedBound + 1e-12
	)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'collapsed-history-requires-replay',
			message: `Collapsed history (fraction ${maxCollapsedBeforeOperator}, inherited-count fraction ${maxInheritedBeforeOperator}) exceeds certified bounds (${collapsedBound}, ${inheritedBound}); replay raw events or certify the bound.`,
		};
	const bandwidthPlan = input.bandwidthPlan ?? createDefaultBandwidthPlan(mesh);
	const bandwidthPlanCellIds = new Set(bandwidthPlan.cells.map((cell) => cell.cellId));
	for (const cell of leaves) {
		if (!bandwidthPlanCellIds.has(cell.cellId))
			return {
				ok: false,
				status: 'unavailable',
				reason: 'bandwidth-plan-missing-cell',
				message: `Bandwidth plan is missing receiver cell ${cell.cellId}.`,
			};
	}
	const cellIds = leaves.map((cell) => cell.cellId);
	const sourceResults: Record<
		string,
		{
			baseGain: number;
			roots: number;
			gainFactor: number;
			totalFluxBase: number[];
			totalFluxReconstructed: number[];
			conservationRelativeError: number[];
			bandwidthRadiusMByCell: Record<string, number>;
		}
	> = {};
	const perCellSourceValues = new Map<string, Map<string, ReconstructedCellSource>>();
	for (const cellId of cellIds) perCellSourceValues.set(cellId, new Map());
	const effectiveMethodBySource: Record<string, string> = {};
	const operatorFallbackSources: string[] = [];
	let maxResidual = 0;
	for (const sourceId of selectedSources) {
		const sourceInfo = rawField.sources[sourceId]!;
		const gainRes = resolveGain(input.gains[sourceId]!, sourceInfo.baseGain);
		if (!gainRes.ok)
			return {
				ok: false,
				status: 'unavailable',
				reason: gainRes.issues[0]?.code ?? 'invalid-gain',
				message: gainRes.issues[0]?.message ?? 'Invalid gain.',
			};
		const gainFactor = gainRes.value.factor;
		const roots = sourceInfo.roots;
		const bandwidthByCell: Record<string, number> = {};
		const supportAreaByCell: Record<string, number> = {};
		for (const cell of leaves) {
			const schedule = evaluateBandwidthSchedule(bandwidthPlan, cell.cellId, roots);
			bandwidthByCell[cell.cellId] = schedule.radiusM;
			supportAreaByCell[cell.cellId] = schedule.supportAreaM2;
		}
		const graph = finiteVolumeGraphFromReceiverMesh(mesh, {
			bandwidthRadiusByCell: bandwidthByCell,
			...(input.diffusivityByCell ? { diffusivityByCell: input.diffusivityByCell } : {}),
		});
		let operator: ReconstructionOperator;
		if (input.method === 'neumann-diffusion') {
			operator = createNeumannOperator(graph, input.neumann ?? {});
		} else if (input.method === 'identity') {
			operator = createIdentityOperator(graph);
		} else {
			operator = createSymmetricSinkhornOperator(graph, bandwidthByCell, input.sinkhorn ?? {});
		}
		effectiveMethodBySource[sourceId] = operator.method;
		if (operator.metadata.fallbackUsed) operatorFallbackSources.push(sourceId);
		const densities: number[][] = leaves.map((cell) => {
			const entry = rawField.cells[cell.cellId]!.perSource[sourceId]!;
			return [...entry.densityBase];
		});
		const reconstructed: number[][] = Array.from({ length: leaves.length }, () =>
			zeroVector(dimension),
		);
		for (let channel = 0; channel < dimension; channel++) {
			const inputChannel = leaves.map((_, index) => densities[index]![channel]!);
			const result = operator.apply(inputChannel);
			maxResidual = Math.max(maxResidual, result.residualInf);
			if (!result.ok)
				return {
					ok: false,
					status: 'withheld',
					reason: `operator-failure:${result.reason ?? 'unknown'}`,
					message: `Reconstruction operator failed for source ${sourceId}, channel ${channel}: ${result.reason ?? 'unknown'}.`,
				};
			for (let index = 0; index < leaves.length; index++)
				reconstructed[index]![channel] = result.values[index]!;
		}
		const totalFluxBase = zeroVector(dimension);
		const totalFluxReconstructed = zeroVector(dimension);
		const totalFluxAbsBase = zeroVector(dimension);
		for (let index = 0; index < leaves.length; index++) {
			const cell = leaves[index]!;
			const rawEntry = rawField.cells[cell.cellId]?.perSource[sourceId];
			const collapsedFraction = rawEntry?.collapsedFraction ?? 0;
			const inheritedCountFraction =
				rawEntry && rawEntry.roots > 0 ? (rawEntry.inheritedCount ?? 0) / rawEntry.roots : 0;
			const values = reconstructed[index]!;
			for (let channel = 0; channel < dimension; channel++) {
				totalFluxBase[channel] =
					totalFluxBase[channel]! + cell.coveredAreaM2 * densities[index]![channel]!;
				totalFluxReconstructed[channel] =
					totalFluxReconstructed[channel]! + cell.coveredAreaM2 * values[channel]!;
				totalFluxAbsBase[channel] =
					totalFluxAbsBase[channel]! + cell.coveredAreaM2 * Math.abs(densities[index]![channel]!);
			}
			perCellSourceValues.get(cell.cellId)!.set(sourceId, {
				sourceId,
				valuesBase: Object.freeze([...values]),
				densityBase: Object.freeze([...densities[index]!]),
				roots,
				gainFactor,
				bandwidthRadiusM: bandwidthByCell[cell.cellId]!,
				supportAreaM2: supportAreaByCell[cell.cellId]!,
				collapsedFraction,
				inheritedCountFraction,
			});
		}
		const conservationRelativeError = totalFluxBase.map((value, channel) => {
			const reconstructedValue = totalFluxReconstructed[channel]!;
			const scale = Math.max(1e-30, Math.abs(value), totalFluxAbsBase[channel]!);
			return Math.abs(reconstructedValue - value) / scale;
		});
		sourceResults[sourceId] = {
			baseGain: sourceInfo.baseGain,
			roots,
			gainFactor,
			totalFluxBase,
			totalFluxReconstructed,
			conservationRelativeError,
			bandwidthRadiusMByCell: bandwidthByCell,
		};
	}
	const cells: Record<string, ReconstructedReceiverCell> = {};
	let maxChannelAbs = 0;
	for (const cell of leaves) {
		const perSource: Record<string, ReconstructedCellSource> = {};
		const combined = zeroVector(dimension);
		for (const sourceId of selectedSources) {
			const entry = perCellSourceValues.get(cell.cellId)!.get(sourceId)!;
			perSource[sourceId] = entry;
			for (let channel = 0; channel < dimension; channel++) {
				combined[channel] = combined[channel]! + entry.gainFactor * entry.valuesBase[channel]!;
				maxChannelAbs = Math.max(maxChannelAbs, Math.abs(combined[channel]!));
			}
		}
		cells[cell.cellId] = {
			cellId: cell.cellId,
			coveredAreaM2: cell.coveredAreaM2,
			combinedValues: Object.freeze(combined),
			perSource,
		};
	}
	const negativeThreshold = 1e-9 * Math.max(1, maxChannelAbs);
	let minPhysicalValue = Number.POSITIVE_INFINITY;
	let hasNegativePublishedTotal = false;
	let maxCollapsedFraction = 0;
	let maxInheritedCountFraction = 0;
	for (const cellId of cellIds) {
		const cellField = cells[cellId]!;
		for (let channel = 0; channel < dimension; channel++) {
			if (rawField.channelSignedness[channel] === true) continue;
			const value = cellField.combinedValues[channel]!;
			minPhysicalValue = Math.min(minPhysicalValue, value);
			if (value < -negativeThreshold) hasNegativePublishedTotal = true;
		}
		for (const sourceId of selectedSources) {
			const entry = cellField.perSource[sourceId]!;
			maxCollapsedFraction = Math.max(maxCollapsedFraction, entry.collapsedFraction);
			maxInheritedCountFraction = Math.max(maxInheritedCountFraction, entry.inheritedCountFraction);
		}
	}
	if (hasNegativePublishedTotal)
		return {
			ok: false,
			status: 'withheld',
			reason: 'negative-physical-value',
			message:
				'Reconstructed nonnegative physical channel contains a negative value beyond numerical tolerance.',
		};
	const field: ReconstructedReceiverField = freezeContract({
		contract: 'g4-reconstructed-receiver-field/v1' as const,
		status: rawField.status,
		method: input.method,
		effectiveMethodBySource,
		basisKey: rawField.basisKey,
		dimension,
		channelSignedness: rawField.channelSignedness,
		channelUnits: rawField.channelUnits,
		cellIds,
		cells,
		sources: sourceResults,
		collapsedHistoryFraction: maxCollapsedFraction,
		omittedMassBound: rawField.omittedMassBound,
		diagnostics: {
			operatorFallbackSources: [...operatorFallbackSources].sort(compareCodeUnits),
			maxResidual,
			minPhysicalValue: Number.isFinite(minPhysicalValue) ? minPhysicalValue : 0,
			negativePhysicalThreshold: negativeThreshold,
			hasNegativePublishedTotal,
			maxInheritedCountFraction,
		},
	});
	return { ok: true, field };
}

/**
 * WS5/C20 cooperative deferred reconstruction. Identical validation, operator
 * math and scaling to `buildDeferredReconstructionField`, yielding through
 * `clock` during Neumann CG iterations and between sources/channels so no
 * worker slice exceeds `softBudgetMs`.
 */
export async function buildDeferredReconstructionFieldCooperative(
	input: Parameters<typeof buildDeferredReconstructionField>[0],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<DeferredReconstructionResult> {
	const cancelledReconstruction = (): DeferredReconstructionResult => ({
		ok: false,
		status: 'withheld',
		reason: 'cancelled',
		message: 'Cooperative reconstruction cancelled.',
	});
	if (shouldStop?.()) {
		return {
			ok: false,
			status: 'withheld',
			reason: 'cancelled',
			message: 'Cooperative reconstruction cancelled before start.',
		};
	}
	if (!(await clock.checkpoint(shouldStop))) {
		return {
			ok: false,
			status: 'withheld',
			reason: 'cancelled',
			message: 'Cooperative reconstruction cancelled.',
		};
	}
	const { mesh, rawField } = input;
	if (input.method !== 'neumann-diffusion' && input.method !== 'identity') {
		return buildDeferredReconstructionField(input);
	}
	if (rawField.status === 'provisional' && input.allowProvisional !== true)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'provisional-not-permitted',
			message: 'Raw receiver field is provisional; allowProvisional is required.',
		};
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	if (leaves.length === 0)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'empty-mesh',
			message: 'Deferred reconstruction requires receiver cells.',
		};
	const registeredSources = Object.keys(rawField.sources).sort(compareCodeUnits);
	let selectedSources: string[];
	if (input.sourceFilter === undefined || input.sourceFilter === null) {
		selectedSources = registeredSources;
	} else {
		if (!Array.isArray(input.sourceFilter) || input.sourceFilter.length === 0)
			return {
				ok: false,
				status: 'unavailable',
				reason: 'empty-source-filter',
				message: 'Explicit sourceFilter must be nonempty (use null for all).',
			};
		const seen = new Set<string>();
		for (const sourceId of input.sourceFilter) {
			if (seen.has(sourceId) || !rawField.sources[sourceId])
				return {
					ok: false,
					status: 'unavailable',
					reason: 'invalid-source-filter',
					message: `Unknown or duplicate source filter id "${sourceId}".`,
				};
			seen.add(sourceId);
		}
		selectedSources = [...input.sourceFilter].sort(compareCodeUnits);
	}
	if (selectedSources.length === 0)
		return {
			ok: false,
			status: 'unavailable',
			reason: 'no-sources',
			message: 'Raw receiver field has no registered sources.',
		};
	for (const sourceId of selectedSources) {
		const gain = input.gains[sourceId];
		if (!(gain !== undefined && Number.isFinite(gain) && gain >= 0))
			return {
				ok: false,
				status: 'unavailable',
				reason: 'invalid-gain',
				message: `Gain for "${sourceId}" must be finite and nonnegative.`,
			};
	}
	const bandwidthPlan =
		input.bandwidthPlan ??
		(await createDefaultBandwidthPlanCooperative(mesh, {}, clock, shouldStop));
	if (!bandwidthPlan) return cancelledReconstruction();
	const dimension = rawField.dimension;
	const cellIds = leaves.map((cell) => cell.cellId);
	const sourceResults: Record<
		string,
		{
			baseGain: number;
			roots: number;
			gainFactor: number;
			totalFluxBase: number[];
			totalFluxReconstructed: number[];
			conservationRelativeError: number[];
			bandwidthRadiusMByCell: Record<string, number>;
		}
	> = {};
	const perCellSourceValues = new Map<string, Map<string, ReconstructedCellSource>>();
	for (const cell of leaves) perCellSourceValues.set(cell.cellId, new Map());
	const effectiveMethodBySource: Record<
		string,
		'neumann-diffusion' | 'symmetric-sinkhorn' | 'identity'
	> = {};
	let maxResidual = 0;

	for (const sourceId of selectedSources) {
		const sourceInfo = rawField.sources[sourceId];
		if (!sourceInfo || !rawField.cells[leaves[0]!.cellId]?.perSource[sourceId]) {
			return buildDeferredReconstructionField(input);
		}
		const gainRes = resolveGain(input.gains[sourceId]!, sourceInfo.baseGain);
		if (!gainRes.ok) return buildDeferredReconstructionField(input);
		const gainFactor = gainRes.value.factor;
		const roots = sourceInfo.roots;
		const bandwidthByCell: Record<string, number> = {};
		const supportAreaByCell: Record<string, number> = {};
		for (let li = 0; li < leaves.length; li++) {
			if (li > 0 && li % 128 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return cancelledReconstruction();
			const cell = leaves[li]!;
			const schedule = evaluateBandwidthSchedule(bandwidthPlan, cell.cellId, roots);
			bandwidthByCell[cell.cellId] = schedule.radiusM;
			supportAreaByCell[cell.cellId] = schedule.supportAreaM2;
		}
		const densities: number[][] = new Array(leaves.length);
		for (let li = 0; li < leaves.length; li++) {
			if (li > 0 && li % 256 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return cancelledReconstruction();
			densities[li] = [...rawField.cells[leaves[li]!.cellId]!.perSource[sourceId]!.densityBase];
		}
		let reconstructed: number[][];
		if (input.method === 'identity') {
			effectiveMethodBySource[sourceId] = 'identity';
			reconstructed = new Array(leaves.length);
			for (let li = 0; li < leaves.length; li++) {
				if (
					li > 0 &&
					li % 256 === 0 &&
					clock.shouldYield() &&
					!(await clock.checkpoint(shouldStop))
				)
					return cancelledReconstruction();
				const row = densities[li]!;
				for (let channel = 0; channel < dimension; channel++) {
					if (!Number.isFinite(row[channel]!)) {
						return {
							ok: false,
							status: 'withheld',
							reason: 'operator-failure:non-finite-input',
							message: `Reconstruction operator failed for source ${sourceId}, channel ${channel}: non-finite-input.`,
						};
					}
				}
				reconstructed[li] = [...row];
			}
		} else {
			if (!(await clock.checkpoint(shouldStop))) {
				return cancelledReconstruction();
			}
			const graph = await finiteVolumeGraphFromReceiverMeshCooperative(
				mesh,
				{
					bandwidthRadiusByCell: bandwidthByCell,
					...(input.diffusivityByCell ? { diffusivityByCell: input.diffusivityByCell } : {}),
				},
				clock,
				shouldStop,
			);
			if (!graph) {
				return cancelledReconstruction();
			}
			const operator = createNeumannOperator(graph, input.neumann ?? {});
			effectiveMethodBySource[sourceId] = operator.method;
			reconstructed = Array.from({ length: leaves.length }, () => zeroVector(dimension));
			for (let channel = 0; channel < dimension; channel++) {
				const inputChannel = leaves.map((_, index) => densities[index]![channel]!);
				const result = operator.applyCooperative
					? await operator.applyCooperative(inputChannel, clock, shouldStop)
					: operator.apply(inputChannel);
				maxResidual = Math.max(maxResidual, result.residualInf);
				if (!result.ok) {
					return {
						ok: false,
						status: 'withheld',
						reason:
							result.reason === 'cancelled'
								? 'cancelled'
								: `operator-failure:${result.reason ?? 'unknown'}`,
						message: `Reconstruction operator failed for source ${sourceId}, channel ${channel}: ${result.reason ?? 'unknown'}.`,
					};
				}
				for (let index = 0; index < leaves.length; index++) {
					reconstructed[index]![channel] = result.values[index]!;
				}
			}
		}
		const totalFluxBase = zeroVector(dimension);
		const totalFluxReconstructed = zeroVector(dimension);
		const totalFluxAbsBase = zeroVector(dimension);
		for (let index = 0; index < leaves.length; index++) {
			if (
				index > 0 &&
				index % 128 === 0 &&
				clock.shouldYield() &&
				!(await clock.checkpoint(shouldStop))
			)
				return cancelledReconstruction();
			const cell = leaves[index]!;
			const rawEntry = rawField.cells[cell.cellId]?.perSource[sourceId];
			const collapsedFraction = rawEntry?.collapsedFraction ?? 0;
			const inheritedCountFraction =
				rawEntry && rawEntry.roots > 0 ? (rawEntry.inheritedCount ?? 0) / rawEntry.roots : 0;
			const values = reconstructed[index]!;
			for (let channel = 0; channel < dimension; channel++) {
				totalFluxBase[channel] =
					totalFluxBase[channel]! + cell.coveredAreaM2 * densities[index]![channel]!;
				totalFluxReconstructed[channel] =
					totalFluxReconstructed[channel]! + cell.coveredAreaM2 * values[channel]!;
				totalFluxAbsBase[channel] =
					totalFluxAbsBase[channel]! + cell.coveredAreaM2 * Math.abs(densities[index]![channel]!);
			}
			perCellSourceValues.get(cell.cellId)!.set(sourceId, {
				sourceId,
				valuesBase: Object.freeze([...values]),
				densityBase: Object.freeze([...densities[index]!]),
				roots,
				gainFactor,
				bandwidthRadiusM: bandwidthByCell[cell.cellId]!,
				supportAreaM2: supportAreaByCell[cell.cellId]!,
				collapsedFraction,
				inheritedCountFraction,
			});
		}
		const conservationRelativeError = totalFluxBase.map((value, channel) => {
			const reconstructedValue = totalFluxReconstructed[channel]!;
			const scale = Math.max(1e-30, Math.abs(value), totalFluxAbsBase[channel]!);
			return Math.abs(reconstructedValue - value) / scale;
		});
		sourceResults[sourceId] = {
			baseGain: sourceInfo.baseGain,
			roots,
			gainFactor,
			totalFluxBase,
			totalFluxReconstructed,
			conservationRelativeError,
			bandwidthRadiusMByCell: bandwidthByCell,
		};
	}
	const cells: Record<string, ReconstructedReceiverCell> = {};
	let maxChannelAbs = 0;
	for (let li = 0; li < leaves.length; li++) {
		if (li > 0 && li % 128 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return cancelledReconstruction();
		const cell = leaves[li]!;
		const perSource: Record<string, ReconstructedCellSource> = {};
		const combined = zeroVector(dimension);
		for (const sourceId of selectedSources) {
			const entry = perCellSourceValues.get(cell.cellId)!.get(sourceId)!;
			perSource[sourceId] = Object.freeze(entry);
			for (let channel = 0; channel < dimension; channel++) {
				combined[channel] = combined[channel]! + entry.gainFactor * entry.valuesBase[channel]!;
				maxChannelAbs = Math.max(maxChannelAbs, Math.abs(combined[channel]!));
			}
		}
		cells[cell.cellId] = Object.freeze({
			cellId: cell.cellId,
			coveredAreaM2: cell.coveredAreaM2,
			combinedValues: Object.freeze(combined),
			perSource: Object.freeze(perSource),
		});
	}
	const negativeThreshold = 1e-9 * Math.max(1, maxChannelAbs);
	let minPhysicalValue = Number.POSITIVE_INFINITY;
	let hasNegativePublishedTotal = false;
	let maxCollapsedFraction = 0;
	let maxInheritedCountFraction = 0;
	for (let ci = 0; ci < cellIds.length; ci++) {
		if (ci > 0 && ci % 256 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
			return cancelledReconstruction();
		const cellId = cellIds[ci]!;
		const cellField = cells[cellId]!;
		for (let channel = 0; channel < dimension; channel++) {
			if (rawField.channelSignedness[channel] === true) continue;
			const value = cellField.combinedValues[channel]!;
			minPhysicalValue = Math.min(minPhysicalValue, value);
			if (value < -negativeThreshold) hasNegativePublishedTotal = true;
		}
		for (const sourceId of selectedSources) {
			const entry = cellField.perSource[sourceId]!;
			maxCollapsedFraction = Math.max(maxCollapsedFraction, entry.collapsedFraction);
			maxInheritedCountFraction = Math.max(maxInheritedCountFraction, entry.inheritedCountFraction);
		}
	}
	if (hasNegativePublishedTotal)
		return {
			ok: false,
			status: 'withheld',
			reason: 'negative-physical-value',
			message:
				'Reconstructed nonnegative physical channel contains a negative value beyond numerical tolerance.',
		};
	// Freeze remaining top-level containers cooperatively (cells are already frozen above).
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
		return cancelledReconstruction();
	for (const sourceId of selectedSources) {
		const s = sourceResults[sourceId]!;
		Object.freeze(s.totalFluxBase);
		Object.freeze(s.totalFluxReconstructed);
		Object.freeze(s.conservationRelativeError);
		Object.freeze(s.bandwidthRadiusMByCell);
		Object.freeze(s);
	}
	const field: ReconstructedReceiverField = Object.freeze({
		contract: 'g4-reconstructed-receiver-field/v1' as const,
		status: rawField.status,
		method: input.method,
		effectiveMethodBySource: Object.freeze({ ...effectiveMethodBySource }),
		basisKey: rawField.basisKey,
		dimension,
		channelSignedness: Object.freeze([...rawField.channelSignedness]),
		channelUnits: Object.freeze([...rawField.channelUnits]),
		cellIds: Object.freeze([...cellIds]),
		cells: Object.freeze(cells),
		sources: Object.freeze(sourceResults),
		collapsedHistoryFraction: maxCollapsedFraction,
		omittedMassBound: rawField.omittedMassBound,
		diagnostics: Object.freeze({
			operatorFallbackSources: Object.freeze([]),
			maxResidual,
			minPhysicalValue: Number.isFinite(minPhysicalValue) ? minPhysicalValue : 0,
			negativePhysicalThreshold: negativeThreshold,
			hasNegativePublishedTotal,
			maxInheritedCountFraction,
		}),
	});
	return { ok: true, field };
}
