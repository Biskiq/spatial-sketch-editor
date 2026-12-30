import { describe, expect, it } from 'vitest';
import {
	WS6_NEUMANN_RECIPE,
	computeWs6BandwidthRadii,
	projectWs6TwoOneRadii,
	ws6BandwidthDecayFactor,
} from '$lib/render/g4/receiver-bandwidth';
import {
	combineIndependentWs6ReplicateSummaries,
	createWs6LaneSolver,
	createWs6NeumannOperator,
	createWs6NeumannOperatorFromMesh,
	projectWs6RetainedField,
	restrictWs6FieldToTargets,
	resolveWs6MinimumCumulativeRoots,
	solveWs6ComponentPcg,
	summarizeWs6ReplicateFunctionals,
	widerWs6OperatorSteps,
	ws6LaneShapeOf,
	type Ws6NeumannCell,
	type Ws6NeumannSubface,
	type Ws6PcgComponent,
} from '$lib/render/g4/ws6-reconstruction';
import {
	allocateWs6Targets,
	applyWs6SparseScreen,
	createWs6FluxObjective,
	createWs6IntegratedShapeObjective,
	createWs6Objective,
	createWs6PeakObjective,
	createWs6ProductionPlan,
	evaluateWs6Progress,
	summarizeWs6PilotVariance,
	verifyWs6ProductionPlan,
	type Ws6AllocationObjective,
	type Ws6ProductionPlan,
} from '$lib/render/g4/ws6-allocation';
import { drainSteps } from '$lib/render/optics/cooperative';
import { makeGridMesh } from '../receiver-test-helpers';

function gridInputs(n: number, h = 1): {
	cells: Ws6NeumannCell[];
	subfaces: Ws6NeumannSubface[];
} {
	const cells: Ws6NeumannCell[] = [];
	const subfaces: Ws6NeumannSubface[] = [];
	const id = (i: number, j: number) =>
		`c-${String(i).padStart(3, '0')}-${String(j).padStart(3, '0')}`;
	for (let i = 0; i < n; i++)
		for (let j = 0; j < n; j++)
			cells.push({ cellId: id(i, j), areaM2: h * h, nominalSideM: h });
	for (let i = 0; i < n; i++) {
		for (let j = 0; j < n; j++) {
			if (i + 1 < n)
				subfaces.push({
					cellA: id(i, j),
					cellB: id(i + 1, j),
					sharedEdgeLengthM: h,
					centerToFaceA: h / 2,
					centerToFaceB: h / 2,
				});
			if (j + 1 < n)
				subfaces.push({
					cellA: id(i, j),
					cellB: id(i, j + 1),
					sharedEdgeLengthM: h,
					centerToFaceA: h / 2,
					centerToFaceB: h / 2,
				});
		}
	}
	return { cells, subfaces };
}

function denseSolve(matrix: number[][], rhs: number[]): number[] {
	const n = rhs.length;
	const a = matrix.map((row, i) => [...row, rhs[i]!]);
	for (let col = 0; col < n; col++) {
		let pivot = col;
		for (let row = col + 1; row < n; row++)
			if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
		[a[col], a[pivot]] = [a[pivot]!, a[col]!];
		const div = a[col]![col]!;
		for (let k = col; k <= n; k++) a[col]![k] = a[col]![k]! / div;
		for (let row = 0; row < n; row++) {
			if (row === col) continue;
			const factor = a[row]![col]!;
			if (factor === 0) continue;
			for (let k = col; k <= n; k++) a[row]![k] = a[row]![k]! - factor * a[col]![k]!;
		}
	}
	return a.map((row) => row[n]!);
}

function denseFourStep(
	areas: readonly number[],
	faces: readonly { cellA: string; cellB: string; conductanceM2: number }[],
	cellIds: readonly string[],
	input: readonly number[],
): number[] {
	const index = new Map(cellIds.map((id, i) => [id, i]));
	const n = areas.length;
	const matrix = Array.from({ length: n }, (_, i) =>
		Array.from({ length: n }, (_, j) => (i === j ? areas[i]! : 0)),
	);
	for (const face of faces) {
		const i = index.get(face.cellA)!;
		const j = index.get(face.cellB)!;
		const q = 0.25 * face.conductanceM2;
		matrix[i]![i] = matrix[i]![i]! + q;
		matrix[j]![j] = matrix[j]![j]! + q;
		matrix[i]![j] = matrix[i]![j]! - q;
		matrix[j]![i] = matrix[j]![i]! - q;
	}
	let x = [...input];
	for (let step = 0; step < 4; step++) {
		const rhs = x.map((value, i) => areas[i]! * value);
		x = denseSolve(matrix, rhs);
	}
	return x;
}

function cosineNeumannExpected(input: {
	n: number;
	h: number;
	radius: number;
	i0: number;
	j0: number;
}): number[] {
	const { n, h, radius, i0, j0 } = input;
	const out = new Array<number>(n * n).fill(0);
	const phi = (u: number, i: number) => Math.cos((Math.PI * u * (i + 0.5)) / n);
	for (let ui = 0; ui < n; ui++) {
		for (let vj = 0; vj < n; vj++) {
			const lambda =
				(4 - 2 * Math.cos((Math.PI * ui) / n) - 2 * Math.cos((Math.PI * vj) / n)) /
				32;
			const multiplier = (1 + (radius / h) ** 2 * lambda) ** -4;
			const weightU = ui === 0 ? 1 / n : 2 / n;
			const weightV = vj === 0 ? 1 / n : 2 / n;
			for (let i = 0; i < n; i++) {
				for (let j = 0; j < n; j++) {
					out[i * n + j] =
						out[i * n + j]! +
						weightU *
							weightV *
							phi(ui, i) *
							phi(ui, i0) *
							phi(vj, j) *
							phi(vj, j0) *
							multiplier;
				}
			}
		}
	}
	return out;
}

function objective(
	id: string,
	vBySource: Record<string, number>,
	target: number,
	extra: Partial<Ws6AllocationObjective> = {},
): Ws6AllocationObjective {
	const created = createWs6Objective({
		objectiveId: id,
		kind: 'flux',
		regionId: `region-${id}`,
		regionKind: 'base-tile',
		target,
		vBySource,
		...extra,
	});
	if (!created.ok) throw new Error(created.message);
	return created.objective;
}

describe('WS6-correct Slice 4 · ws6-neumann-1 bandwidth', () => {
	it('decays as the sixth root without the merged 0.5h floor and keeps sliver areas', () => {
		const decay = ws6BandwidthDecayFactor(1000);
		expect(decay).toBeCloseTo(2 ** (-1 / 6), 15);
		const isolated = computeWs6BandwidthRadii({
			cells: [{ cellId: 'a', areaM2: 1, nominalSideM: 1 }],
			faces: [],
			minimumCumulativeRoots: 1000,
		});
		expect(isolated.ok).toBe(true);
		if (!isolated.ok) return;
		const cell = isolated.cells[0]!;
		expect(cell.sM).toBe(1);
		expect(cell.bM).toBe(1);
		expect(cell.radiusM).toBeCloseTo(decay, 15);
		expect(cell.supportAreaM2).toBeCloseTo(Math.PI * decay * decay, 15);
		expect(cell.secondMomentM2).toBeCloseTo((decay * decay) / 4, 15);
		const largeN = computeWs6BandwidthRadii({
			cells: [{ cellId: 'a', areaM2: 1, nominalSideM: 1 }],
			faces: [],
			minimumCumulativeRoots: 2 ** 24,
		});
		expect(largeN.ok).toBe(true);
		if (!largeN.ok) return;
		expect(largeN.cells[0]!.radiusM).toBeLessThan(0.5);
		const sliver = computeWs6BandwidthRadii({
			cells: [{ cellId: 'a', areaM2: 1e-4, nominalSideM: 1 }],
			faces: [],
			minimumCumulativeRoots: 1000,
		});
		expect(sliver.ok).toBe(true);
		if (!sliver.ok) return;
		expect(sliver.cells[0]!.sM).toBeCloseTo(0.01, 15);
		expect(sliver.cells[0]!.radiusM).toBeCloseTo(0.01 * decay, 15);
		expect(sliver.cells[0]!.areaM2).toBe(1e-4);
	});

	it('projects 2:1 radii on the permeable graph without inflating slivers', () => {
		const b = projectWs6TwoOneRadii(
			['a', 'b', 'c'],
			Float64Array.from([1, 8, 8]),
			[[1], [0, 2], [1]],
		);
		expect(Array.from(b)).toEqual([1, 2, 4]);
		const equal = projectWs6TwoOneRadii(
			['a', 'b', 'c'],
			Float64Array.from([4, 4, 4]),
			[[1], [0, 2], [1]],
		);
		expect(Array.from(equal)).toEqual([4, 4, 4]);
		const sliverGraph = computeWs6BandwidthRadii({
			cells: [
				{ cellId: 'a', areaM2: 0.0001, nominalSideM: 1 },
				{ cellId: 'b', areaM2: 1, nominalSideM: 1 },
			],
			faces: [{ cellA: 'a', cellB: 'b' }],
			minimumCumulativeRoots: 32768,
			topologyRevision: 'topo-1',
			metricRevision: 'metric-1',
			barrierRevision: 'barrier-1',
		});
		expect(sliverGraph.ok).toBe(true);
		if (!sliverGraph.ok) return;
		// b_a = min(0.01, 2*1)=0.01; b_b = min(1, 2*0.01)=0.02.
		expect(sliverGraph.cells[0]!.bM).toBeCloseTo(0.01, 15);
		expect(sliverGraph.cells[1]!.bM).toBeCloseTo(0.02, 15);
		expect(sliverGraph.recipe).toBe(WS6_NEUMANN_RECIPE);
		expect(sliverGraph.topologyRevision).toBe('topo-1');
		expect(sliverGraph.bandwidthKey).toContain('ws6-neumann-1');
	});

	it('rejects invalid bandwidth inputs', () => {
		expect(
			computeWs6BandwidthRadii({
				cells: [],
				faces: [],
				minimumCumulativeRoots: 32768,
			}).ok,
		).toBe(false);
		expect(
			computeWs6BandwidthRadii({
				cells: [{ cellId: 'a', areaM2: 1, nominalSideM: 1 }],
				faces: [],
				minimumCumulativeRoots: 0,
			}).ok,
		).toBe(false);
		expect(
			computeWs6BandwidthRadii({
				cells: [{ cellId: 'a', areaM2: 0, nominalSideM: 1 }],
				faces: [],
				minimumCumulativeRoots: 32768,
			}).ok,
		).toBe(false);
		expect(
			computeWs6BandwidthRadii({
				cells: [
					{ cellId: 'a', areaM2: 1, nominalSideM: 1 },
					{ cellId: 'a', areaM2: 2, nominalSideM: 1 },
				],
				faces: [],
				minimumCumulativeRoots: 32768,
			}).ok,
		).toBe(false);
		expect(
			computeWs6BandwidthRadii({
				cells: [{ cellId: 'a', areaM2: 1, nominalSideM: 1 }],
				faces: [{ cellA: 'a', cellB: 'missing' }],
				minimumCumulativeRoots: 32768,
			}).ok,
		).toBe(false);
	});
});

describe('WS6-correct Slice 4 · ws6-neumann-1 operator', () => {
	it('reproduces constants exactly and matches the cosine Neumann formula for centre and boundary impulses', () => {
		const n = 8;
		const h = 1;
		const { cells, subfaces } = gridInputs(n, h);
		const created = createWs6NeumannOperator({
			cells,
			subfaces,
			minimumCumulativeRoots: 1000,
		});
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const operator = created.operator;
		expect(operator.recipe).toBe('ws6-neumann-1');
		expect(operator.metadata.steps).toBe(4);
		expect(operator.cellIds).toHaveLength(n * n);
		expect(operator.faces).toHaveLength(2 * n * (n - 1));
		const expectedConductance = (() => {
			const r = operator.radiiM[0]!;
			return ((r * r + r * r) / 16) * 1;
		})();
		for (const face of operator.faces) {
			expect(face.conductanceM2).toBeCloseTo(expectedConductance, 15);
			expect(face.subfaceCount).toBe(1);
		}
		const constant = operator.apply(new Array<number>(n * n).fill(1));
		expect(constant.ok).toBe(true);
		for (const value of constant.values) expect(value).toBeCloseTo(1, 12);
		expect(constant.massDrift).toBeLessThan(1e-10);
		const radius = operator.radiiM[0]!;
		for (const [i0, j0] of [
			[Math.floor(n / 2), Math.floor(n / 2)],
			[0, 0],
		] as const) {
			const impulse = new Array<number>(n * n).fill(0);
			const cellId = `c-${String(i0).padStart(3, '0')}-${String(j0).padStart(3, '0')}`;
			const index = operator.cellIds.indexOf(cellId);
			expect(index).toBeGreaterThanOrEqual(0);
			impulse[index] = 1;
			const result = operator.apply(impulse);
			expect(result.ok).toBe(true);
			const expected = cosineNeumannExpected({ n, h, radius, i0, j0 });
			// Grid cells are stored in cellId order (i then j).
			let maxDiff = 0;
			for (let i = 0; i < n; i++)
				for (let j = 0; j < n; j++) {
					const gridIndex = i * n + j;
					const idx = operator.cellIds.indexOf(
						`c-${String(i).padStart(3, '0')}-${String(j).padStart(3, '0')}`,
					);
					maxDiff = Math.max(maxDiff, Math.abs(result.values[idx]! - expected[gridIndex]!));
				}
			expect(maxDiff).toBeLessThanOrEqual(1e-8);
			expect(result.minValue).toBeGreaterThanOrEqual(0);
			expect(result.massDrift).toBeLessThanOrEqual(1e-8);
		}
	});

	it('agrees with dense FP64 direct solves on an irregular mesh and sums hanging subfaces', () => {
		const cells: Ws6NeumannCell[] = [
			{ cellId: 'a', areaM2: 0.07, nominalSideM: 0.3 },
			{ cellId: 'b', areaM2: 0.041, nominalSideM: 0.2 },
			{ cellId: 'c', areaM2: 0.13, nominalSideM: 0.35 },
			{ cellId: 'd', areaM2: 0.09, nominalSideM: 0.3 },
		];
		const subfaces: Ws6NeumannSubface[] = [
			{ cellA: 'a', cellB: 'b', sharedEdgeLengthM: 0.2, centerToFaceA: 0.11, centerToFaceB: 0.04 },
			{ cellA: 'a', cellB: 'b', sharedEdgeLengthM: 0.07, centerToFaceA: 0.09, centerToFaceB: 0.06 },
			{ cellA: 'b', cellB: 'c', sharedEdgeLengthM: 0.25, centerToFaceA: 0.05, centerToFaceB: 0.12 },
			{ cellA: 'c', cellB: 'd', sharedEdgeLengthM: 0.16, centerToFaceA: 0.08, centerToFaceB: 0.07 },
		];
		const created = createWs6NeumannOperator({
			cells,
			subfaces,
			minimumCumulativeRoots: 32768,
		});
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const operator = created.operator;
		const ab = operator.faces.find((face) => face.cellA === 'a' && face.cellB === 'b')!;
		expect(ab.subfaceCount).toBe(2);
		const rA = operator.radiiM[operator.cellIds.indexOf('a')]!;
		const rB = operator.radiiM[operator.cellIds.indexOf('b')]!;
		const expectedAb =
			((rA * rA + rB * rB) / 16) *
			(0.2 / (0.11 + 0.04) + 0.07 / (0.09 + 0.06));
		expect(ab.conductanceM2).toBeCloseTo(expectedAb, 13);
		const input = [0.7, 0.2, 0.05, 0.9];
		const result = operator.apply(input);
		expect(result.ok).toBe(true);
		const denseInput = operator.cellIds.map((id) => input[cells.findIndex((c) => c.cellId === id)]!);
		const expected = denseFourStep(operator.areasM2, operator.faces, operator.cellIds, denseInput);
		let maxDiff = 0;
		for (let i = 0; i < expected.length; i++)
			maxDiff = Math.max(maxDiff, Math.abs(result.values[i]! - expected[i]!));
		expect(maxDiff).toBeLessThanOrEqual(1e-8);
		expect(result.massDrift).toBeLessThanOrEqual(1e-8);
	});

	it('takes the four steps at once as the four solves do, and never makes light negative', () => {
		// A strip whose cells shrink towards its end: the smaller they are, the further light goes.
		const strip = (count: number, least: number) => {
			const widths = Array.from({ length: count }, (_, i) => least ** (i / (count - 1)));
			const id = (i: number) => `s-${String(i).padStart(3, '0')}`;
			return createWs6NeumannOperator({
				cells: widths.map((width, i) => ({ cellId: id(i), areaM2: width, nominalSideM: 1 })),
				subfaces: widths.slice(1).map((width, i) => ({
					cellA: id(i),
					cellB: id(i + 1),
					sharedEdgeLengthM: 1,
					centerToFaceA: widths[i]! / 2,
					centerToFaceB: width / 2,
				})),
				minimumCumulativeRoots: 1000,
			});
		};
		const most = [];
		for (const least of [1, 0.02]) {
			const made = strip(60, least);
			if (!made.ok) throw new Error(made.message);
			const { cellIds, areasM2, faces } = made.operator;
			// Light on two cells, and none anywhere else.
			const light = cellIds.map((_, i) => (i === 3 ? 1e6 : i === 50 ? 1e-6 : 0));
			const lit = made.operator.apply(light);
			expect(lit.ok, lit.reason).toBe(true);
			expect(lit.maxRelativeResidualInf).toBeLessThan(1e-12);
			expect(lit.nonnegativeReSolved).toBe(false);
			expect(Math.min(...lit.values)).toBeGreaterThanOrEqual(0);
			const exact = denseFourStep(areasM2, faces, cellIds, light);
			for (const [i, value] of lit.values.entries())
				expect(Math.abs(value - exact[i]!)).toBeLessThan(1e-11 * 1e6);
			// Dim light beside it is as exact as it is by itself, and not lost in the bright one.
			const dim = cellIds.map((_, i) => (i === 50 ? 1 : 0));
			const alone = denseFourStep(areasM2, faces, cellIds, dim);
			const both = made.operator.apply(light.map((v, i) => (i === 50 ? 1 : v)));
			for (const [i, value] of made.operator.apply(dim).values.entries())
				expect(Math.abs(value - alone[i]!)).toBeLessThan(1e-11);
			for (let i = 48; i < 53; i++)
				expect(Math.abs(both.values[i]! / (exact[i]! + alone[i]!) - 1)).toBeLessThan(1e-4);
			most.push(lit.iterations);
		}
		expect(most[0]).toBeLessThan(most[1]!);
		expect(most[1]).toBeLessThanOrEqual(64);
	});

	it('leaves light that goes very far to the solver', () => {
		const made = createWs6NeumannOperator({ ...gridInputs(6), minimumCumulativeRoots: 1000 });
		if (!made.ok) throw new Error(made.message);
		const { areasM2, faces, cellIds } = made.operator;
		const shape = ws6LaneShapeOf(made.operator);
		const solver = createWs6LaneSolver({
			...shape,
			components: shape.components.map(({ globalIndices, pcg }) => ({
				globalIndices,
				pcg: {
					...pcg,
					quarter: pcg.quarter.map((value) => 1000 * value),
					diagonal: pcg.diagonal.map((value, i) => pcg.area[i]! + 1000 * (value - pcg.area[i]!)),
				},
			})),
		});
		const light = areasM2.map((_, i) => (i === 7 ? 1 : 0));
		const lane = drainSteps(
			solver.reconstructLaneSteps({
				laneId: 'far',
				extensiveSums: light.map((value, i) => value * areasM2[i]!),
				committedRoots: 1,
			}),
		);
		expect(lane.ok, lane.reason).toBe(true);
		const far = faces.map((face) => ({ ...face, conductanceM2: 1000 * face.conductanceM2 }));
		const exact = denseFourStep(areasM2, far, cellIds, light);
		for (let i = 0; i < exact.length; i++) expect(lane.values[i]).toBeCloseTo(exact[i]!, 10);
	});

	it('treats barriers as disconnected components, retains signed lanes and zero input', () => {
		const cells: Ws6NeumannCell[] = [
			{ cellId: 'a', areaM2: 1, nominalSideM: 1 },
			{ cellId: 'b', areaM2: 1, nominalSideM: 1 },
			{ cellId: 'c', areaM2: 1, nominalSideM: 1 },
			{ cellId: 'd', areaM2: 1, nominalSideM: 1 },
		];
		const subfaces: Ws6NeumannSubface[] = [
			{ cellA: 'a', cellB: 'b', sharedEdgeLengthM: 1, centerToFaceA: 0.5, centerToFaceB: 0.5 },
			{ cellA: 'c', cellB: 'd', sharedEdgeLengthM: 1, centerToFaceA: 0.5, centerToFaceB: 0.5 },
		];
		const created = createWs6NeumannOperator({
			cells,
			subfaces,
			minimumCumulativeRoots: 1000,
		});
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const operator = created.operator;
		expect(operator.metadata.componentCount).toBe(2);
		const zero = operator.apply([0, 0, 0, 0]);
		expect(zero.ok).toBe(true);
		expect(zero.values).toEqual([0, 0, 0, 0]);
		expect(zero.iterations).toBe(0);
		const isolated = operator.apply([2, 2, 0, 0]);
		expect(isolated.ok).toBe(true);
		expect(isolated.values[0]).toBeCloseTo(2, 14);
		expect(isolated.values[1]).toBeCloseTo(2, 14);
		expect(isolated.values[2]).toBe(0);
		expect(isolated.values[3]).toBe(0);
		const signed = operator.apply([1, -1, 0.5, -2.5]);
		expect(signed.ok).toBe(true);
		expect(signed.nonnegativeInput).toBe(false);
		expect(Math.min(...signed.values)).toBeLessThan(0);
		expect(signed.massDrift).toBeLessThanOrEqual(1e-8);
		const replay = operator.apply([1, -1, 0.5, -2.5]);
		expect(replay.values.every((value, i) => Object.is(value, signed.values[i]))).toBe(true);
	});

	it('retains true sliver area and rejects invalid geometry and nonnegative negatives', () => {
		const sliver = createWs6NeumannOperator({
			cells: [
				{ cellId: 'a', areaM2: 1e-4, nominalSideM: 1 },
				{ cellId: 'b', areaM2: 1, nominalSideM: 1 },
			],
			subfaces: [
				{ cellA: 'a', cellB: 'b', sharedEdgeLengthM: 1, centerToFaceA: 0.5, centerToFaceB: 0.5 },
			],
			minimumCumulativeRoots: 1000,
		});
		expect(sliver.ok).toBe(true);
		if (!sliver.ok) return;
		expect(sliver.operator.areasM2[0]).toBe(1e-4);
		expect(sliver.operator.radiiM[0]!).toBeCloseTo(0.01 * ws6BandwidthDecayFactor(1000), 15);
		const impulse = sliver.operator.apply([1, 0]);
		expect(impulse.ok).toBe(true);
		expect(impulse.massBefore).toBeCloseTo(1e-4, 18);
		const meshOp = createWs6NeumannOperatorFromMesh({
			mesh: makeGridMesh({ nx: 2, ny: 2 }),
			minimumCumulativeRoots: 32768,
		});
		expect(meshOp.ok).toBe(true);
		if (meshOp.ok) {
			expect(meshOp.operator.cellIds).toHaveLength(4);
			expect(meshOp.operator.faces).toHaveLength(4);
			const ones = meshOp.operator.apply([1, 1, 1, 1]);
			expect(ones.ok).toBe(true);
			for (const value of ones.values) expect(value).toBeCloseTo(1, 12);
		}
		expect(
			createWs6NeumannOperator({
				cells: [{ cellId: 'a', areaM2: 0, nominalSideM: 1 }],
				subfaces: [],
				minimumCumulativeRoots: 1000,
			}).ok,
		).toBe(false);
		expect(
			createWs6NeumannOperator({
				cells: [
					{ cellId: 'a', areaM2: 1, nominalSideM: 1 },
					{ cellId: 'b', areaM2: 1, nominalSideM: 1 },
				],
				subfaces: [
					{ cellA: 'a', cellB: 'b', sharedEdgeLengthM: 1, centerToFaceA: 0, centerToFaceB: 0.5 },
				],
				minimumCumulativeRoots: 1000,
			}).ok,
		).toBe(false);
		expect(
			createWs6NeumannOperator({
				cells: [{ cellId: 'a', areaM2: 1, nominalSideM: 1 }],
				subfaces: [],
				minimumCumulativeRoots: 0,
			}).ok,
		).toBe(false);
		const laneWithNegative = sliver.operator.reconstructLane({
			laneId: 'L0',
			extensiveSums: [-1, 0],
			committedRoots: 10,
			nonnegative: true,
		});
		expect(laneWithNegative.ok).toBe(false);
		expect(laneWithNegative.reason).toBe('negative-physical-sum');
		const missingRoots = sliver.operator.reconstructLane({
			laneId: 'L0',
			extensiveSums: [1, 0],
			committedRoots: 0,
		});
		expect(missingRoots.ok).toBe(false);
		expect(missingRoots.reason).toBe('missing-required-stratum-roots');
	});

	it('spreads broad light further with a wider radius and keeps its energy, sign and constants', () => {
		const mesh = makeGridMesh({ nx: 9, ny: 9 });
		const built = createWs6NeumannOperatorFromMesh({ mesh, minimumCumulativeRoots: 131_072 });
		if (!built.ok) throw new Error(built.reason);
		const plain = built.operator;
		const wide = drainSteps(widerWs6OperatorSteps(plain, 4));
		const impulse = plain.cellIds.map((_, i) => (i === 40 ? 1 : 0));
		const [a, c] = [plain, wide].map((operator) => operator.apply(impulse));
		// Conductances grow with the square of the radius, and nothing is rounded on the way.
		const { cells, subfaces } = gridInputs(9, 0.37);
		const direct = (scale: number) => {
			const made = createWs6NeumannOperator({
				cells,
				subfaces: subfaces.map((face) => ({
					...face,
					sharedEdgeLengthM: scale ** 2 * face.sharedEdgeLengthM,
				})),
				minimumCumulativeRoots: 131_072,
			});
			if (!made.ok) throw new Error(made.reason);
			return made.operator;
		};
		const derived = drainSteps(widerWs6OperatorSteps(direct(1), 4));
		expect(derived.faces).toEqual(direct(4).faces);
		expect(ws6LaneShapeOf(derived)).toEqual(ws6LaneShapeOf(direct(4)));
		expect(wide.operatorKey).not.toBe(plain.operatorKey);
		expect(wide.bandwidthKey).not.toBe(plain.bandwidthKey);
		wide.radiiM.forEach((radius, i) => expect(radius).toBeCloseTo(4 * plain.radiiM[i]!, 12));
		expect(c!.ok).toBe(true);
		expect(c!.values[40]!).toBeLessThan(a!.values[40]!);
		expect(Math.min(...c!.values)).toBeGreaterThanOrEqual(0);
		const mass = (values: readonly number[]) =>
			values.reduce((sum, value, i) => sum + value * wide.areasM2[i]!, 0);
		expect(mass(c!.values) / mass(impulse)).toBeCloseTo(1, 8);
		for (const value of wide.apply(impulse.map(() => 1)).values) expect(value).toBeCloseTo(1, 10);
	});

	it('reconstructs lanes from extensive sums and reuses the pooled operator across scopes', () => {
		const { cells, subfaces } = gridInputs(2, 1);
		const created = createWs6NeumannOperator({
			cells,
			subfaces,
			minimumCumulativeRoots: 100,
		});
		expect(created.ok).toBe(true);
		if (!created.ok) return;
		const sums = created.operator.cellIds.map(() => 10);
		const lane = created.operator.reconstructLane({
			laneId: 'power',
			extensiveSums: sums,
			committedRoots: 100,
			nonnegative: true,
		});
		expect(lane.ok).toBe(true);
		// density = 10 / (1 * 100) = 0.1; constant is reproduced.
		for (const value of Array.from(lane.values)) expect(value).toBeCloseTo(0.1, 12);
		expect(lane.massDrift).toBeLessThanOrEqual(1e-8);
		const scopes = created.operator.solveScopes({
			scopes: [
				{
					sourceId: 'sB',
					replicateId: 'r1',
					lanes: [{ laneId: 'power', extensiveSums: sums, committedRoots: 100 }],
				},
				{
					sourceId: 'sA',
					replicateId: 'r0',
					lanes: [{ laneId: 'power', extensiveSums: sums, committedRoots: 100 }],
				},
			],
		});
		expect(scopes.ok).toBe(true);
		expect(scopes.results.map((r) => r.sourceId)).toEqual(['sA', 'sB']);
	});

	it('solves PCG components deterministically and refuses cap exhaustion and invalid operators', () => {
		const component: Ws6PcgComponent = {
			n: 3,
			area: Float64Array.from([1, 1, 1]),
			diagonal: Float64Array.from([1.25, 1.5, 1.25]),
			edges: [
				{ a: 0, b: 1, conductance: 1 },
				{ a: 1, b: 2, conductance: 1 },
			],
		};
		const solved = solveWs6ComponentPcg(component, [1, 0, 0], null);
		expect(solved.ok).toBe(true);
		expect(solved.relativeResidualInf).toBeLessThanOrEqual(1e-12);
		const expected = (() => {
			const matrix = [
				[1.25, -0.25, 0],
				[-0.25, 1.5, -0.25],
				[0, -0.25, 1.25],
			];
			return denseSolve(matrix, [1, 0, 0]);
		})();
		for (let i = 0; i < 3; i++)
			expect(Math.abs(solved.values[i]! - expected[i]!)).toBeLessThanOrEqual(1e-9);
		const capped = solveWs6ComponentPcg(component, [1, 1, 1], null, { maxIterations: 1 });
		expect(capped.ok).toBe(false);
		expect(capped.reason).toBeDefined();
		const zeroRhs = solveWs6ComponentPcg(component, [0, 0, 0], [0, 0, 0]);
		expect(zeroRhs.ok).toBe(true);
		expect(Array.from(zeroRhs.values)).toEqual([0, 0, 0]);
		const badZero = solveWs6ComponentPcg(component, [0, 0, 0], [1, 0, 0]);
		expect(badZero.ok).toBe(false);
		expect(badZero.reason).toBe('inconsistent-zero-rhs');
		const breakdown = solveWs6ComponentPcg(
			{ ...component, edges: [{ a: 0, b: 1, conductance: -1 }] },
			[1, 0, 0],
			null,
		);
		expect(breakdown.ok).toBe(false);
		expect(breakdown.reason).toBe('invalid-component-edge');
		const badDiag = solveWs6ComponentPcg(
			{ ...component, diagonal: Float64Array.from([1, 0, 1]) },
			[1, 0, 0],
			null,
		);
		expect(badDiag.ok).toBe(false);
		expect(badDiag.reason).toBe('invalid-component-diagonal');
	});

	it('resolves minimum cumulative roots across source strata and blocks zero required strata', () => {
		const resolved = resolveWs6MinimumCumulativeRoots([
			{ stratumId: 'A', replicateRoots: [100, 100, 100, 100, 100, 100, 100, 100] },
			{ stratumId: 'B', replicateRoots: [50, 50, 50, 50, 50, 50, 50, 50] },
			{ stratumId: 'outside', replicateRoots: [0], contributing: false },
		]);
		expect(resolved.ok).toBe(true);
		if (resolved.ok) {
			expect(resolved.minimumCumulativeRoots).toBe(400);
			expect(resolved.byStratum.find((s) => s.stratumId === 'outside')?.roots).toBe(0);
		}
		const blocked = resolveWs6MinimumCumulativeRoots([
			{ stratumId: 'A', replicateRoots: [0, 0] },
		]);
		expect(blocked.ok).toBe(false);
		if (!blocked.ok) expect(blocked.reason).toBe('required-stratum-no-roots');
	});
});

describe('WS6-correct Slice 4 · replicate summaries and retained-field hooks', () => {
	it('computes linear replicate SE, joint covariance and independent source combination', () => {
		const replicateValues = [
			[1, 2],
			[2, 4],
			[3, 6],
			[4, 8],
			[5, 10],
			[6, 12],
			[7, 14],
			[8, 16],
		];
		const summary = summarizeWs6ReplicateFunctionals({
			functionalIds: ['flux', 'peak'],
			replicateValues,
		});
		expect(summary.ok).toBe(true);
		if (!summary.ok) return;
		expect(summary.R).toBe(8);
		expect(summary.mean[0]).toBeCloseTo(4.5, 15);
		expect(summary.mean[1]).toBeCloseTo(9, 15);
		const sampleVar = replicateValues.reduce((sum, row) => sum + (row[0]! - 4.5) ** 2, 0) / 7;
		expect(summary.standardError[0]).toBeCloseTo(Math.sqrt(sampleVar / 8), 15);
		expect(summary.standardError[1]).toBeCloseTo(2 * summary.standardError[0]!, 15);
		// Perfect correlation between the two fixed functionals.
		expect(summary.covarianceOfMean[0]![1]).toBeCloseTo(
			2 * summary.covarianceOfMean[0]![0]!,
			15,
		);
		const gained = summarizeWs6ReplicateFunctionals({
			functionalIds: ['flux', 'peak'],
			replicateValues,
			gain: 2,
		});
		expect(gained.ok).toBe(true);
		if (!gained.ok) return;
		expect(gained.mean[0]).toBeCloseTo(9, 15);
		expect(gained.standardError[0]).toBeCloseTo(2 * summary.standardError[0]!, 15);
		const combined = combineIndependentWs6ReplicateSummaries([
			{ summary, gain: 2 },
			{ summary, gain: 3 },
		]);
		expect(combined.ok).toBe(true);
		if (!combined.ok) return;
		expect(combined.mean[0]).toBeCloseTo(4.5 * 5, 15);
		expect(combined.covarianceOfMean[0]![0]).toBeCloseTo(
			summary.covarianceOfMean[0]![0]! * (4 + 9),
			14,
		);
	});

	it('restricts retained fields with positive area weights and projects fixed functionals', () => {
		const restricted = restrictWs6FieldToTargets({
			valuesByCell: { a: 2, b: 4, c: 1 },
			targets: [
				{
					targetId: 'footprint',
					terms: [
						{ cellId: 'a', areaM2: 0.5 },
						{ cellId: 'b', areaM2: 0.5 },
					],
				},
				{ targetId: 'gutter', terms: [{ cellId: 'c', areaM2: 0.25 }] },
			],
		});
		expect(restricted.ok).toBe(true);
		if (!restricted.ok) return;
		expect(restricted.targets[0]!.integral).toBeCloseTo(3, 15);
		expect(restricted.targets[0]!.average).toBeCloseTo(3, 15);
		expect(restricted.targets[1]!.integral).toBeCloseTo(0.25, 15);
		expect(restricted.totalIntegral).toBeCloseTo(3.25, 15);
		expect(
			restrictWs6FieldToTargets({
				valuesByCell: { a: 1 },
				targets: [{ targetId: 'bad', terms: [{ cellId: 'a', areaM2: 0 }] }],
			}).ok,
		).toBe(false);
		expect(
			restrictWs6FieldToTargets({
				valuesByCell: { a: 1 },
				targets: [{ targetId: 'bad', terms: [{ cellId: 'a', areaM2: -1 }] }],
			}).ok,
		).toBe(false);
		const projected = projectWs6RetainedField({
			valuesByCell: { a: 2, b: -1 },
			functionals: [{ functionalId: 'Y', weightsByCell: { a: 0.5, b: 2 } }],
		});
		expect(projected.ok).toBe(true);
		if (projected.ok) expect(projected.values.Y).toBeCloseTo(-1, 15);
	});
});

describe('WS6-correct Slice 4 · allocation objectives and targets', () => {
	it('builds flux, integrated-shape and peak objectives with the specified fractions and floors', () => {
		const footprint = createWs6FluxObjective({
			objectiveId: 'o-foot',
			regionId: 'foot',
			regionKind: 'display-footprint',
			pilotRootValuesBySource: { A: [1, 1, 1, 1] },
			gainsBySource: { A: 1 },
			chartAbsoluteFlux: 100,
		});
		expect(footprint.ok).toBe(true);
		if (footprint.ok) {
			expect(footprint.objective.targetFraction).toBe(0.02);
			expect(footprint.objective.scaleFloorApplied).toBe(true);
			expect(footprint.objective.target).toBeCloseTo(1, 15);
			expect(footprint.objective.vBySource.A).toBe(0);
		}
		const patch = createWs6FluxObjective({
			objectiveId: 'o-patch',
			regionId: 'patch',
			regionKind: 'd1-patch',
			pilotRootValuesBySource: { A: [2, 4, 2, 4] },
			gainsBySource: { A: 1 },
			chartAbsoluteFlux: 0,
		});
		expect(patch.ok).toBe(true);
		if (patch.ok) {
			expect(patch.objective.targetFraction).toBe(0.0075);
			expect(patch.objective.target).toBeCloseTo(0.0075 * 3, 15);
		}
		const whole = createWs6FluxObjective({
			objectiveId: 'o-whole',
			regionId: 'chart',
			regionKind: 'chart-component',
			pilotRootValuesBySource: { A: [1, 1, 1, 1] },
			gainsBySource: { A: 1 },
			chartAbsoluteFlux: 100,
		});
		expect(whole.ok).toBe(true);
		if (whole.ok) {
			expect(whole.objective.scaleFloorApplied).toBe(false);
			expect(whole.objective.target).toBeCloseTo(0.03, 15);
		}
		const signed = createWs6FluxObjective({
			objectiveId: 'o-signed',
			regionId: 'chart',
			regionKind: 'chart-component',
			pilotRootValuesBySource: { A: [-2, 2, -2, 2] },
			gainsBySource: { A: 2 },
			chartAbsoluteFlux: 10,
			signed: true,
		});
		expect(signed.ok).toBe(true);
		if (signed.ok) {
			// Mean 0, absolute integral scale 2 * gain 2 = 4.
			expect(signed.objective.target).toBeCloseTo(0.03 * 4, 15);
			expect(signed.objective.vBySource.A).toBeGreaterThan(0);
		}
		const shape = createWs6IntegratedShapeObjective({
			objectiveId: 'o-shape',
			regionId: 'interior',
			regionKind: 'voted-interior',
			leafFluxVariancesBySource: {
				A: { l1: 1, l2: 4 },
				B: { l1: 0 },
			},
			pilotFluxBySource: { A: 10, B: 0 },
			gainsBySource: { A: 2, B: 1 },
			chartAbsoluteFlux: 0,
		});
		expect(shape.ok).toBe(true);
		if (shape.ok) {
			// S = 2 sources, one contributing: (sqrt1+sqrt4)^2=9, gain^2=4, S=2 -> 72.
			expect(shape.objective.vBySource.A).toBeCloseTo(72, 15);
			expect(shape.objective.vBySource.B).toBe(0);
			expect(shape.objective.target).toBeCloseTo(0.03 * 20, 15);
		}
		const peak = createWs6PeakObjective({
			objectiveId: 'o-peak',
			regionId: 'interior',
			regionKind: 'voted-interior',
			peakLeafRootDensitiesBySource: {
				A: { l1: [1, 1, 1, 1], l2: [1, 3, 1, 3] },
			},
			gainsBySource: { A: 1 },
			pilotPeakDensity: 100,
			chartPeakDensity: 1000,
		});
		expect(peak.ok).toBe(true);
		if (peak.ok) {
			// Target 1% pilot peak = 1; local floor 1% chart peak = 10.
			expect(peak.objective.target).toBeCloseTo(10, 15);
			expect(peak.objective.scaleFloorApplied).toBe(true);
			expect(peak.objective.vBySource.A).toBeGreaterThan(0);
		}
	});

	it('solves the continuous cost relaxation, rounds targets and reports the 2^24 shortfall', () => {
		const input = allocateWs6Targets({
			sources: [
				{ sourceId: 'A', validationWork: 1 },
				{ sourceId: 'B', validationWork: 4 },
			],
			objectives: [
				objective('o1', { A: 100, B: 400 }, 0.01),
				objective('o2', { A: 0, B: 0 }, 5),
			],
		});
		expect(input.ok).toBe(true);
		if (!input.ok) return;
		const a = input.sources.find((s) => s.sourceId === 'A')!;
		const b = input.sources.find((s) => s.sourceId === 'B')!;
		// K = sqrt(100*1) + sqrt(400*4) = 50; n = sqrt(v/c)*50/1e-4 = 5e6.
		expect(a.desiredRoots).toBeCloseTo(5_000_000, 6);
		expect(b.desiredRoots).toBeCloseTo(5_000_000, 6);
		expect(a.targetRoots).toBe(32768 * 256);
		expect(b.targetRoots).toBe(32768 * 256);
		// Constraint tight: sum v_i / n_i = T^2.
		expect(100 / a.desiredRoots + 400 / b.desiredRoots).toBeCloseTo(0.0001, 12);
		expect(input.productionPlan.sources.map((s) => s.sourceId)).toEqual(['A', 'B']);
		expect(input.productionPlan.sources[0]!.milestones[0]!.cumulativePerReplicate).toBe(
			32768 / 8,
		);
		expect(verifyWs6ProductionPlan(input.productionPlan).ok).toBe(true);

		const capped = allocateWs6Targets({
			sources: [{ sourceId: 'A', validationWork: 1 }],
			objectives: [objective('o1', { A: 1 }, 0.0001)],
		});
		expect(capped.ok).toBe(true);
		if (!capped.ok) return;
		const ca = capped.sources[0]!;
		expect(ca.cappedAt2Pow24).toBe(true);
		expect(ca.targetRoots).toBe(2 ** 24);
		expect(ca.desiredRoots).toBeCloseTo(1e8, 3);
		expect(ca.predictedShortfall?.factor).toBeCloseTo(ca.desiredRoots / 2 ** 24, 12);
		expect(ca.predictedShortfall?.predictedSeRatio).toBeCloseTo(
			Math.sqrt(ca.desiredRoots / 2 ** 24),
			12,
		);
		expect(ca.unresolvedFlags).toContain('predicted-target-shortfall');
		expect(ca.planReasons).toContain('predicted-target-shortfall:A');
	});

	it('applies sparse caster floors and stops limited on wholly unobserved active support', () => {
		const sparse = allocateWs6Targets({
			sources: [
				{
					sourceId: 'A',
					validationWork: 1,
					sparseCasterSupport: true,
				},
			],
			objectives: [objective('o1', { A: 1 }, 100)],
		});
		expect(sparse.ok).toBe(true);
		if (!sparse.ok) return;
		const a = sparse.sources[0]!;
		expect(a.targetRoots).toBe(2 ** 21);
		expect(a.sparseFloorApplied).toBe(true);
		expect(a.unresolvedFlags).toContain('sparse-caster-support');
		const unobserved = allocateWs6Targets({
			sources: [
				{
					sourceId: 'A',
					validationWork: 1,
					whollyUnobservedActiveSupportNoExclusion: true,
				},
			],
			objectives: [objective('o1', { A: 1 }, 100)],
		});
		expect(unobserved.ok).toBe(true);
		if (!unobserved.ok) return;
		const ua = unobserved.sources[0]!;
		expect(ua.targetRoots).toBe(2 ** 21);
		expect(ua.stopLimitedAtSparseFloor).toBe(true);
		expect(ua.planReasons).toContain('wholly-unobserved-active-support');
		expect(ua.unresolvedFlags).toContain('wholly-unobserved-active-support');
	});

	it('treats zero-denominator objectives as sparse and deterministic zeros separately', () => {
		const zeroDen = allocateWs6Targets({
			sources: [{ sourceId: 'A', validationWork: 1 }],
			objectives: [objective('o-zero', { A: 4 }, 0)],
		});
		expect(zeroDen.ok).toBe(true);
		if (!zeroDen.ok) return;
		const a = zeroDen.sources[0]!;
		expect(a.targetRoots).toBe(2 ** 21);
		expect(a.unresolvedFlags).toContain('zero-denominator:o-zero');
		expect(a.planReasons).toContain('zero-denominator:o-zero');
		const deterministic = allocateWs6Targets({
			sources: [{ sourceId: 'A', validationWork: 1 }],
			objectives: [objective('o-det', { A: 0 }, 5)],
		});
		expect(deterministic.ok).toBe(true);
		if (!deterministic.ok) return;
		const da = deterministic.sources[0]!;
		expect(da.deterministicZeroOnly).toBe(true);
		expect(da.targetRoots).toBe(32768);
		expect(deterministic.productionPlan.deterministicZeroSources).toContain('A');
	});

	it('builds canonical milestone ranges and rejects misaligned production plans', () => {
		const planRes = createWs6ProductionPlan({
			sources: [
				{ sourceId: 'B', targetRoots: 32768, exponent: 0 },
				{ sourceId: 'A', targetRoots: 131072, exponent: 2 },
			],
		});
		expect(planRes.ok).toBe(true);
		if (!planRes.ok) return;
		const plan = planRes.plan;
		expect(plan.sources.map((s) => s.sourceId)).toEqual(['A', 'B']);
		expect(plan.milestones).toHaveLength(2);
		expect(plan.milestones[0]!.sources.map((s) => s.cumulativePerReplicate)).toEqual([
			4096, 4096,
		]);
		expect(plan.milestones[1]!.sources.map((s) => s.cumulativePerReplicate)).toEqual([
			16384, 4096,
		]);
		expect(plan.milestones[1]!.sources[1]!.appendPerReplicate).toBe(0);
		// Ranges only for sources with a new milestone; canonical source/replicate order.
		expect(plan.milestones[1]!.ranges).toHaveLength(8);
		expect(plan.milestones[1]!.ranges[0]).toEqual({
			sourceId: 'A',
			replicateIndex: 0,
			firstOrdinal: 4096,
			count: 12288,
		});
		for (const milestone of plan.milestones)
			for (const range of milestone.ranges)
				expect(range.count % 256).toBe(0);
		expect(verifyWs6ProductionPlan(plan).issues).toEqual([]);
		const bad = createWs6ProductionPlan({
			sources: [{ sourceId: 'A', targetRoots: 65536, exponent: 2 }],
		});
		expect(bad.ok).toBe(false);
	});
});

describe('WS6-correct Slice 4 · terminal stopping and progress', () => {
	const singleSourcePlan = (targetRoots = 32768, exponent = 0): Ws6ProductionPlan => {
		const res = createWs6ProductionPlan({
			sources: [{ sourceId: 'A', targetRoots, exponent }],
		});
		if (!res.ok) throw new Error(res.message);
		return res.plan;
	};

	it('reports first, refining, settled and limited states with terminal diagnostics', () => {
		const plan = singleSourcePlan();
		const first = evaluateWs6Progress({
			plan,
			committedBySource: { A: [0, 0, 0, 0, 0, 0, 0, 0] },
			realizationKey: 'real-1',
			pilotRootsBySource: { A: 32768 },
		});
		expect(first.ok).toBe(true);
		if (!first.ok || first.disposition !== 'publication') throw new Error('expected publication');
		expect(first.progress.state).toBe('first');
		expect(first.progress.step).toBe(0);
		expect(first.progress.completeRoots).toEqual([0]);
		expect(first.progress.pilotRoots).toEqual([32768]);

		const refiningZero = evaluateWs6Progress({
			plan,
			committedBySource: { A: [256, 0, 0, 0, 0, 0, 0, 0] },
			realizationKey: 'real-1',
		});
		expect(refiningZero.ok).toBe(true);
		if (!refiningZero.ok || refiningZero.disposition !== 'publication')
			throw new Error('expected publication');
		expect(refiningZero.progress.state).toBe('refining');
		expect(refiningZero.progress.step).toBe(0);

		const settled = evaluateWs6Progress({
			plan,
			committedBySource: { A: [4096, 4096, 4096, 4096, 4096, 4096, 4096, 4096] },
			realizationKey: 'real-1',
		});
		expect(settled.ok).toBe(true);
		if (!settled.ok || settled.disposition !== 'publication')
			throw new Error('expected publication');
		expect(settled.progress.state).toBe('settled');
		expect(settled.progress.step).toBe(1);
		expect(settled.progress.completeRoots).toEqual([32768]);

		const limited = evaluateWs6Progress({
			plan,
			committedBySource: { A: [4096, 4096, 4096, 4096, 4096, 4096, 4096, 4096] },
			realizationKey: 'real-1',
			unresolvedDiscovery: true,
			terminalLinearSeChecks: [
				{ objectiveId: 'flux', sourceId: 'A', se: 0.2, target: 0.1 },
				{ objectiveId: 'peak', sourceId: 'A', se: 0.05, target: 0.1 },
			],
		});
		expect(limited.ok).toBe(true);
		if (!limited.ok || limited.disposition !== 'publication')
			throw new Error('expected publication');
		expect(limited.progress.state).toBe('limited');
		expect(limited.progress.reason).toContain('unresolved-discovery');
		expect(limited.progress.reason).toContain('terminal-linear-se-missed:flux:A');

		const withheld = evaluateWs6Progress({
			plan,
			committedBySource: { A: [4096, 4096, 4096, 4096, 4096, 4096, 4096, 4096] },
			realizationKey: 'real-1',
			failedPhysicalLaw: true,
		});
		expect(withheld.ok).toBe(true);
		if (!withheld.ok) return;
		expect(withheld.disposition).toBe('withheld');
		if (withheld.disposition === 'withheld') {
			expect(withheld.reasons).toContain('failed-physical-law');
		}
	});

	it('counts completed milestones without stopping early for small SE or observed peaks', () => {
		const plan = singleSourcePlan(262144, 3);
		const partial = evaluateWs6Progress({
			plan,
			committedBySource: { A: [16384, 16384, 16384, 16384, 16384, 16384, 16384, 16384] },
			realizationKey: 'real-2',
			terminalLinearSeChecks: [
				{ objectiveId: 'flux', sourceId: 'A', se: 100, target: 0.1 },
			],
		});
		expect(partial.ok).toBe(true);
		if (!partial.ok || partial.disposition !== 'publication')
			throw new Error('expected publication');
		expect(partial.progress.step).toBe(2);
		expect(partial.progress.state).toBe('refining');
		expect(partial.progress.reason).toEqual([]);
		const full = evaluateWs6Progress({
			plan,
			committedBySource: { A: [32768, 32768, 32768, 32768, 32768, 32768, 32768, 32768] },
			realizationKey: 'real-2',
			terminalLinearSeChecks: [
				{ objectiveId: 'flux', sourceId: 'A', se: 100, target: 0.1 },
			],
		});
		expect(full.ok).toBe(true);
		if (!full.ok || full.disposition !== 'publication')
			throw new Error('expected publication');
		expect(full.progress.step).toBe(3);
		expect(full.progress.state).toBe('limited');
		expect(full.progress.reason).toContain('terminal-linear-se-missed:flux:A');
	});

	it('flags sparse caster root distributions per replicate', () => {
		const dense = Array.from({ length: 8 }, () =>
			Array.from({ length: 200 }, () => 1),
		);
		const denseScreen = applyWs6SparseScreen(dense);
		expect(denseScreen.ok).toBe(true);
		expect(denseScreen.sparse).toBe(false);
		expect(denseScreen.replicates[0]!.maxRootFraction).toBeCloseTo(1 / 200, 15);
		const fewPositive = Array.from({ length: 8 }, () =>
			Array.from({ length: 100 }, (_, i) => (i < 31 ? 1 : 0)),
		);
		const fewScreen = applyWs6SparseScreen(fewPositive);
		expect(fewScreen.ok).toBe(true);
		expect(fewScreen.sparse).toBe(true);
		expect(fewScreen.reasons.some((r) => r.includes('fewer-than-32'))).toBe(true);
		const dominant = Array.from({ length: 8 }, (_, r) =>
			Array.from({ length: 100 }, (_, i) => (r === 0 && i === 0 ? 50 : 1)),
		);
		const dominantScreen = applyWs6SparseScreen(dominant);
		expect(dominantScreen.ok).toBe(true);
		expect(dominantScreen.sparse).toBe(true);
		expect(dominantScreen.reasons.some((r) => r.includes('exceeds-1-percent'))).toBe(true);
		const zero = applyWs6SparseScreen([[0, 0, 0]]);
		expect(zero.sparse).toBe(true);
	});
});

describe('WS6-correct Slice 4 · pilot variance helper', () => {
	it('computes unbiased per-root variance with zeros, gain once in mean and squared in variance', () => {
		const summary = summarizeWs6PilotVariance([0, 2, 4, 0], 2);
		expect(summary.ok).toBe(true);
		if (!summary.ok) return;
		expect(summary.summary.roots).toBe(4);
		expect(summary.summary.mean).toBeCloseTo(3, 15);
		expect(summary.summary.variance).toBeCloseTo((11 / 3) * 4, 15);
		expect(summary.summary.absoluteIntegralScale).toBeCloseTo(3, 15);
		expect(summarizeWs6PilotVariance([], 1).ok).toBe(false);
		expect(summarizeWs6PilotVariance([1, Number.NaN], 1).ok).toBe(false);
	});
});
