import { describe, expect, it } from 'vitest';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import {
	buildDeferredReconstructionField,
	createFiniteVolumeGraph,
	createIdentityOperator,
	createNeumannOperator,
	createSymmetricSinkhornOperator,
	finiteVolumeGraphFromReceiverMesh,
	materializeReconstructionOperator,
	readRawReceiverField,
	uniformDiskControl,
	verifyReconstructionOperatorLaws,
	type FiniteVolumeGraph,
	type RawReceiverField,
	type ReconstructionOperator,
} from '$lib/render/g4/receiver-reconstruction';
import {
	createReceiverMeshFromDomain,
	refineReceiverMesh,
	receiverMeshLeaves,
} from '$lib/render/g4/receiver-coverage';
import { createDefaultBandwidthPlan } from '$lib/render/g4/receiver-bandwidth';
import {
	HALL_TRIAL_CEILINGS,
	makeClosedRoot,
	makeSamplingPlan,
	makeSmallAllocationPlan,
	makeSnapshot,
	makeWorkedExampleDomain,
	scalarPowerBasis,
} from './g4-fixtures';
import { makeGridMesh } from './receiver-test-helpers';

function fixtureGraph(): FiniteVolumeGraph {
	return createFiniteVolumeGraph(
		[
			{ cellId: 'a', areaM2: 1, centroidChart: [0, 0] },
			{ cellId: 'b', areaM2: 3, centroidChart: [1, 0] },
			{ cellId: 'c', areaM2: 2, centroidChart: [2, 0] },
			{ cellId: 'd', areaM2: 4, centroidChart: [10, 10] },
		],
		[
			{ cellA: 'a', cellB: 'b', conductance: 2, centroidDistanceM: 1 },
			{ cellA: 'b', cellB: 'c', conductance: 1, centroidDistanceM: 1 },
		],
	);
}

function chainGraph(): FiniteVolumeGraph {
	return createFiniteVolumeGraph(
		[
			{ cellId: 'a', areaM2: 1, centroidChart: [0, 0] },
			{ cellId: 'b', areaM2: 3, centroidChart: [1, 0] },
			{ cellId: 'c', areaM2: 2, centroidChart: [2, 0] },
			{ cellId: 'd', areaM2: 4, centroidChart: [10, 10] },
		],
		[
			{ cellA: 'a', cellB: 'b', sharedEdgeLengthM: 1, centerToFaceA: 0.5, centerToFaceB: 0.5, centroidDistanceM: 1 },
			{ cellA: 'b', cellB: 'c', sharedEdgeLengthM: 1, centerToFaceA: 0.5, centerToFaceB: 0.5, centroidDistanceM: 1 },
		],
	);
}

function makeRawMeasureFixture() {
	const snapshot = makeSnapshot();
	const domain = makeWorkedExampleDomain(snapshot);
	const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
	const plan = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 3 });
	const store = createRawMeasureStore({
		domain,
		ownership,
		basisLayout: scalarPowerBasis(),
		plans: [plan],
	});
	const reservation = ownership.reserveRange({
		snapshot,
		plan,
		replicateId: 'rep-0',
		firstOrdinal: 0,
		count: 5,
		attemptId: 'att-a',
		allocationPlan: makeSmallAllocationPlan('p-a'),
	});
	if (!reservation.ok) throw new Error(reservation.message);
	const roots = [
		makeClosedRoot({
			plan,
			ordinal: 0,
			events: [{ eventId: 'e0', u: 0.2, v: 0.2, power: 1 }],
		}),
		makeClosedRoot({
			plan,
			ordinal: 1,
			events: [{ eventId: 'e1', u: 0.3, v: 0.3, power: 2 }],
		}),
		makeClosedRoot({
			plan,
			ordinal: 2,
			events: [{ eventId: 'e2', u: 1.5, v: 0.5, power: 4 }],
		}),
		makeClosedRoot({ plan, ordinal: 3, events: [] }),
		makeClosedRoot({ plan, ordinal: 4, events: [] }),
	];
	const commit = store.commitRange(reservation.handle, roots);
	if (!commit.ok) throw new Error(commit.message);
	return { snapshot, domain, plan, store };
}

describe('G4 Stage 2b C4/C5/C6/C7/C10/C12: finite-volume graph and conservative operators', () => {
	it('builds harmonic face conductances, sums hanging subfaces and prevents cross-component links', () => {
		const harmonic = createFiniteVolumeGraph(
			[
				{ cellId: 'a', areaM2: 1 },
				{ cellId: 'b', areaM2: 3 },
				{ cellId: 'c', areaM2: 2 },
			],
			[
				{
					cellA: 'a',
					cellB: 'b',
					sharedEdgeLengthM: 0.5,
					centerToFaceA: 0.25,
					centerToFaceB: 0.75,
					diffusivityA: 1,
					diffusivityB: 3,
					bandwidthRadiusA: 1,
					bandwidthRadiusB: 2,
				},
				// Two hanging subfaces between b and c must sum.
				{ cellA: 'b', cellB: 'c', conductance: 0.2, sharedEdgeLengthM: 0.25 },
				{ cellA: 'c', cellB: 'b', conductance: 0.3, sharedEdgeLengthM: 0.25 },
				{ cellA: 'a', cellB: 'b', conductance: 0, sharedEdgeLengthM: 1 },
			],
		);
		expect(harmonic.faces).toHaveLength(2);
		const ab = harmonic.faces.find((face) => face.cellA === 'a' && face.cellB === 'b')!;
		expect(ab.conductance).toBeCloseTo(5 / 16, 12);
		const bc = harmonic.faces.find((face) => face.cellA === 'b' && face.cellB === 'c')!;
		expect(bc.conductance).toBeCloseTo(0.5, 12);
		expect(bc.sharedEdgeLengthM).toBeCloseTo(0.5, 12);

		const worked = createReceiverMeshFromDomain(makeWorkedExampleDomain(makeSnapshot()));
		expect(worked.ok).toBe(true);
		if (!worked.ok) return;
		const meshGraph = finiteVolumeGraphFromReceiverMesh(worked.mesh, {
			diffusivityByCell: { 'leaf-1': 1, 'leaf-2': 2 },
		});
		expect(meshGraph.cells.map((cell) => cell.areaM2)).toEqual([1, 3, 2]);
		expect(meshGraph.components).toHaveLength(2);
		expect(meshGraph.faces).toHaveLength(1);
		expect(meshGraph.faces[0]!.cellA).toBe('leaf-1');
		expect(meshGraph.faces[0]!.cellB).toBe('leaf-2');
		expect(meshGraph.faces[0]!.conductance).toBeGreaterThan(0);
		expect(meshGraph.faces[0]!.centroidDistanceM).toBeGreaterThan(0);
		expect(() =>
			createFiniteVolumeGraph([{ cellId: 'bad', areaM2: -1 }], []),
		).toThrow();
		expect(() =>
			createFiniteVolumeGraph(
				[
					{ cellId: 'a', areaM2: 1 },
					{ cellId: 'b', areaM2: 1 },
				],
				[{ cellA: 'a', cellB: 'b', conductance: -1 }],
			),
		).toThrow();
	});

	it('is invariant to reversed face endpoint order for conductances, radii and face distances', () => {
		const cells = [
			{ cellId: 'a', areaM2: 1, centroidChart: [0, 0] as const },
			{ cellId: 'b', areaM2: 4, centroidChart: [1, 0] as const },
		];
		const forward = createFiniteVolumeGraph(cells, [
			{
				cellA: 'a',
				cellB: 'b',
				sharedEdgeLengthM: 1,
				centerToFaceA: 0.25,
				centerToFaceB: 0.75,
				diffusivityA: 1,
				diffusivityB: 3,
				bandwidthRadiusA: 3,
			},
		]);
		const reversed = createFiniteVolumeGraph(cells, [
			{
				cellA: 'b',
				cellB: 'a',
				sharedEdgeLengthM: 1,
				centerToFaceA: 0.75,
				centerToFaceB: 0.25,
				diffusivityA: 3,
				diffusivityB: 1,
				bandwidthRadiusB: 3,
			},
		]);
		expect(reversed.faces).toEqual(forward.faces);
		const forwardConductance = forward.faces[0]!.conductance;
		expect(reversed.faces[0]!.conductance).toBeCloseTo(forwardConductance, 12);
		expect(forwardConductance).toBeCloseTo(1.625, 12);
		expect(reversed.faces[0]!.centerToFaceA).toBeCloseTo(0.25, 12);
		expect(reversed.faces[0]!.centerToFaceB).toBeCloseTo(0.75, 12);
	});

	it('matches the Neumann pair diffusion variance in the compact Sinkhorn affinity', () => {
		const graph = createFiniteVolumeGraph(
			[
				{ cellId: 'a', areaM2: 1, centroidChart: [0, 0] },
				{ cellId: 'b', areaM2: 1, centroidChart: [1, 0] },
			],
			[
				{
					cellA: 'a',
					cellB: 'b',
					sharedEdgeLengthM: 1,
					centerToFaceA: 0.5,
					centerToFaceB: 0.5,
					centroidDistanceM: 1,
				},
			],
		);
		const sinkhorn = createSymmetricSinkhornOperator(
			graph,
			{ a: 1, b: 1 },
			{ maxHops: 1, maxIterations: 2000, tolerance: 1e-12 },
		);
		const matrix = materializeReconstructionOperator(sinkhorn);
		const weight = Math.exp(-2);
		expect(matrix[0]![1]).toBeCloseTo(weight / (1 + weight), 12);
		expect(matrix[0]![1]).not.toBeCloseTo(Math.exp(-0.5) / (1 + Math.exp(-0.5)), 3);
	});

	it('reproduces the pinned Neumann impulse, constant/left-action laws and mass conservation', () => {
		const graph = fixtureGraph();
		const oneStep = createNeumannOperator(graph, { steps: 1 });
		const impulse = oneStep.apply([1, 0, 0, 0]);
		expect(impulse.ok).toBe(true);
		expect(impulse.values[0]).toBeCloseTo(0.4358974358974359, 12);
		expect(impulse.values[1]).toBeCloseTo(0.15384615384615385, 12);
		expect(impulse.values[2]).toBeCloseTo(0.05128205128205128, 12);
		expect(impulse.values[3]).toBe(0);
		expect(impulse.massBefore).toBeCloseTo(1, 12);
		expect(impulse.massAfter).toBeCloseTo(1, 12);
		expect(impulse.massRelativeError).toBeLessThan(1e-12);
		expect(impulse.minValue).toBeGreaterThanOrEqual(0);
		const laws = verifyReconstructionOperatorLaws(oneStep, graph);
		expect(laws.nonnegative).toBe(true);
		expect(laws.forbiddenCrossComponentTransfer).toBe(0);
		expect(laws.constantRightError).toBeLessThan(1e-12);
		expect(laws.weightedLeftError).toBeLessThan(1e-12);
		expect(laws.maxComponentConstantError).toBeLessThan(1e-12);
		expect(laws.maxComponentWeightedError).toBeLessThan(1e-12);
		// Row sums one and area-weighted column sums equal source areas for every component.
		for (const row of laws.matrix) {
			expect(row.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 12);
		}
		expect(laws.matrix[3]).toEqual([0, 0, 0, 1]);

		const fourStep = createNeumannOperator(graph, { steps: 4 });
		const laws4 = verifyReconstructionOperatorLaws(fourStep, graph);
		expect(laws4.nonnegative).toBe(true);
		expect(laws4.constantRightError).toBeLessThan(1e-12);
		expect(laws4.weightedLeftError).toBeLessThan(1e-12);
		expect(laws4.forbiddenCrossComponentTransfer).toBe(0);
		const highStep = createNeumannOperator(graph, { steps: 64 });
		const lawsHigh = verifyReconstructionOperatorLaws(highStep, graph);
		expect(lawsHigh.nonnegative).toBe(true);
		expect(lawsHigh.weightedLeftError).toBeLessThan(1e-10);
		expect(lawsHigh.constantRightError).toBeLessThan(1e-10);
		const spread1 = oneStep.apply([1, 0, 0, 0]).values;
		const spread4 = fourStep.apply([1, 0, 0, 0]).values;
		const spreadHigh = highStep.apply([1, 0, 0, 0]).values;
		expect(spread4[2]!).toBeGreaterThanOrEqual(spread1[2]!);
		expect(spreadHigh[2]!).toBeGreaterThanOrEqual(spread4[2]!);
		expect(oneStep.apply([1, 0, 0]).ok).toBe(false);
		expect(() => createNeumannOperator(graph, { steps: 0 })).toThrow();
	});

	it('guard residual, mass and positivity failures without publishing invalid fields', () => {
		const graph = fixtureGraph();
		const residualGuard = createNeumannOperator(graph, {
			steps: 2,
			maxIterations: 1,
			residualGuard: 1e-30,
		});
		const guardResult = residualGuard.apply([1, 0, 0, 0]);
		expect(guardResult.ok).toBe(false);
		expect(guardResult.reason).toBe('residual-guard');
		expect(guardResult.values).toEqual([0, 0, 0, 0]);

		const massGuard = createNeumannOperator(graph, { steps: 1, maxMassRelativeError: 1e-20 });
		const massResult = massGuard.apply([1, 0, 0, 0]);
		expect(massResult.ok).toBe(false);
		expect(massResult.reason).toBe('mass-conservation-violation');

		const positivityGuard = createNeumannOperator(graph, { steps: 1, positivityTolerance: -1 });
		const bad = positivityGuard.apply([1, 0, 0, 0]);
		expect(bad.ok).toBe(false);
		expect(bad.reason).toBe('positivity-violation');
	});

	it('conserves zero-net-mass signed dipole flux relative to the area-weighted L1 scale', () => {
		const graph = createFiniteVolumeGraph(
			[
				{ cellId: 'a', areaM2: 1, centroidChart: [0, 0] },
				{ cellId: 'b', areaM2: 2, centroidChart: [1, 0] },
			],
			[{ cellA: 'a', cellB: 'b', conductance: 1, centroidDistanceM: 1 }],
		);
		const input = [10, -5];
		const operators: ReconstructionOperator[] = [
			createNeumannOperator(graph, { steps: 1 }),
			createSymmetricSinkhornOperator(
				graph,
				{ a: 1, b: 1 },
				{ maxIterations: 2000, tolerance: 1e-12, maxHops: 1 },
			),
		];
		for (const operator of operators) {
			const result = operator.apply(input);
			expect(result.ok).toBe(true);
			expect(result.reason).toBeUndefined();
			expect(Math.abs(result.massBefore)).toBeLessThan(1e-12);
			expect(result.massRelativeError).toBeLessThan(1e-8);
		}
	});

	it('implements symmetric Sinkhorn with damped area margins, self support, warm start and fallbacks', () => {
		const graph = chainGraph();
		const radii = { a: 1, b: 1, c: 1, d: 1 };
		const sinkhorn = createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 2000,
			tolerance: 1e-12,
			maxHops: 2,
		});
		expect(sinkhorn.method).toBe('symmetric-sinkhorn');
		expect(sinkhorn.metadata.requestedMethod).toBe('symmetric-sinkhorn');
		expect(sinkhorn.metadata.fallbackUsed).toBe(false);
		expect(sinkhorn.metadata.iterations!).toBeGreaterThan(0);
		expect(sinkhorn.metadata.marginalResidual!).toBeLessThan(1e-9);
		expect(sinkhorn.metadata.affinityEntries!).toBeGreaterThan(4);
		const laws = verifyReconstructionOperatorLaws(sinkhorn, graph);
		expect(laws.nonnegative).toBe(true);
		expect(laws.minEntry).toBeGreaterThanOrEqual(0);
		expect(laws.forbiddenCrossComponentTransfer).toBe(0);
		expect(laws.constantRightError).toBeLessThan(1e-10);
		expect(laws.weightedLeftError).toBeLessThan(1e-10);
		expect(laws.matrix[3]).toEqual([0, 0, 0, 1]);
		for (let i = 0; i < 4; i++) expect(laws.matrix[i]![i]).toBeGreaterThan(0);
		const oneHop = createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 2000,
			tolerance: 1e-12,
			maxHops: 1,
		});
		expect(oneHop.metadata.fallbackUsed).toBe(false);
		expect(oneHop.metadata.affinityEntries!).toBeLessThan(sinkhorn.metadata.affinityEntries!);
		const defaultSinkhorn = createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 2000,
			tolerance: 1e-12,
		});
		expect(defaultSinkhorn.metadata.fallbackUsed).toBe(false);
		expect(defaultSinkhorn.metadata.affinityEntries).toBe(oneHop.metadata.affinityEntries);
		expect(defaultSinkhorn.metadata.iterations).toBe(oneHop.metadata.iterations);
		for (const maxHops of [Number.NaN, 0, -1, 1.5])
			expect(() => createSymmetricSinkhornOperator(graph, radii, { maxHops })).toThrow(/maxHops/);
		const oneHopLaws = verifyReconstructionOperatorLaws(oneHop, graph);
		expect(oneHopLaws.nonnegative).toBe(true);
		expect(oneHopLaws.constantRightError).toBeLessThan(1e-10);
		expect(oneHopLaws.weightedLeftError).toBeLessThan(1e-10);
		expect(oneHopLaws.forbiddenCrossComponentTransfer).toBe(0);
		const impulse = sinkhorn.apply([1, 0, 0, 0]);
		expect(impulse.ok).toBe(true);
		expect(impulse.values[0]!).toBeGreaterThan(0);
		expect(impulse.values[0]!).toBeLessThan(1);
		expect(impulse.values[1]!).toBeGreaterThan(0);
		expect(impulse.values[2]!).toBeGreaterThan(0);
		expect(impulse.values[3]).toBe(0);
		expect(impulse.massAfter).toBeCloseTo(impulse.massBefore, 10);

		const damped = createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 2000,
			tolerance: 1e-10,
			damping: 0.5,
		});
		expect(damped.metadata.fallbackUsed).toBe(false);
		expect(damped.metadata.iterations!).toBeGreaterThan(sinkhorn.metadata.iterations!);
		expect(verifyReconstructionOperatorLaws(damped, graph).weightedLeftError).toBeLessThan(1e-9);

		const warm = createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 2000,
			tolerance: 1e-12,
			warmStartByCell: { a: 1, b: 1, c: 1, d: 1 },
		});
		expect(warm.metadata.warmUsed).toBe(true);
		expect(warm.metadata.fallbackUsed).toBe(false);
		const invalidWarm = createSymmetricSinkhornOperator(graph, radii, {
			warmStartByCell: { a: -1, b: 1, c: 1, d: 1 },
		});
		expect(invalidWarm.metadata.warmUsed).toBe(false);

		const identityFallback = createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 1,
			tolerance: 1e-30,
			fallback: 'identity',
		});
		expect(identityFallback.method).toBe('identity');
		expect(identityFallback.metadata.requestedMethod).toBe('symmetric-sinkhorn');
		expect(identityFallback.metadata.fallbackUsed).toBe(true);
		expect(identityFallback.metadata.label).toBe('unsmoothed');
		expect(identityFallback.metadata.reason).toBe('insufficient-iterations');
		expect(identityFallback.apply([1, 0, 0, 0]).values).toEqual([1, 0, 0, 0]);

		const neumannFallback = createSymmetricSinkhornOperator(graph, radii, {
			maxIterations: 1,
			tolerance: 1e-30,
			fallback: 'neumann',
			fallbackNeumannSteps: 2,
		});
		expect(neumannFallback.method).toBe('neumann-diffusion');
		expect(neumannFallback.metadata.requestedMethod).toBe('symmetric-sinkhorn');
		expect(neumannFallback.metadata.fallbackUsed).toBe(true);
		const fallbackLaws = verifyReconstructionOperatorLaws(neumannFallback, graph);
		expect(fallbackLaws.weightedLeftError).toBeLessThan(1e-10);
		expect(() =>
			createSymmetricSinkhornOperator(graph, { a: 1 }, { maxIterations: 1 }),
		).not.toThrow();
	});

	it('materializes the same operator as apply and keeps uniform-disk control mass accounting', () => {
		const graph = fixtureGraph();
		const op = createNeumannOperator(graph, { steps: 2 });
		const matrix = materializeReconstructionOperator(op);
		for (let col = 0; col < 4; col++) {
			const basis = [0, 0, 0, 0];
			basis[col] = 1;
			const applied = op.apply(basis).values;
			for (let row = 0; row < 4; row++)
				expect(matrix[row]![col]).toBeCloseTo(applied[row]!, 12);
		}
		const mesh = makeGridMesh({ nx: 4, ny: 4 });
		const gridGraph = finiteVolumeGraphFromReceiverMesh(mesh, {
			bandwidthRadiusByCell: Object.fromEntries(
				receiverMeshLeaves(mesh).map((cell) => [cell.cellId, 2]),
			),
		});
		const values = receiverMeshLeaves(mesh).map((_, index) => index + 1);
		const control = uniformDiskControl(gridGraph, values, 100);
		const weightedMean =
			values.reduce((sum, value, index) => sum + gridGraph.cells[index]!.areaM2 * value, 0) /
			gridGraph.cells.reduce((sum, cell) => sum + cell.areaM2, 0);
		expect(control.values.every((value) => Math.abs(value - weightedMean) < 1e-12)).toBe(true);
		expect(control.massRelativeError).toBeLessThan(1e-12);
		// Negative control for unweighted averaging: unequal-area cells conserve area-weighted mass.
		const unequal = createFiniteVolumeGraph(
			[
				{ cellId: 'a', areaM2: 1, centroidChart: [0, 0] },
				{ cellId: 'b', areaM2: 3, centroidChart: [1, 0] },
			],
			[{ cellA: 'a', cellB: 'b', conductance: 1, centroidDistanceM: 1 }],
		);
		const unequalControl = uniformDiskControl(unequal, [8, 0], 100);
		expect(unequalControl.values[0]).toBeCloseTo(2, 12);
		expect(unequalControl.values[0]).not.toBeCloseTo(4, 3);
		expect(unequalControl.massAfter).toBeCloseTo(8, 12);
		const selfOnly = uniformDiskControl(gridGraph, values, 0);
		expect(selfOnly.values).toEqual(values);
		expect(selfOnly.massRelativeError).toBeLessThan(1e-12);
		// Clipped/irregular boundary control reports its actual measured mismatch, never silently hides it.
		const clippedControl = uniformDiskControl(gridGraph, values, 1.01);
		const massAfter = clippedControl.values.reduce(
			(sum, value, index) => sum + gridGraph.cells[index]!.areaM2 * value,
			0,
		);
		expect(clippedControl.massAfter).toBeCloseTo(massAfter, 12);
		const expectedError =
			Math.abs(clippedControl.massAfter - clippedControl.massBefore) /
			Math.max(1e-30, Math.abs(clippedControl.massBefore));
		expect(clippedControl.massRelativeError).toBeCloseTo(expectedError, 12);
	});
});

describe('G4 Stage 2b C1/C4/C5/C6/C12: deferred reconstruction from frozen Stage 2a raw measurements', () => {
	it('reads and reconstructs complete raw measure histories with gains, conservation and isolated components', () => {
		const { domain, store } = makeRawMeasureFixture();
		const meshResult = createReceiverMeshFromDomain(domain);
		expect(meshResult.ok).toBe(true);
		if (!meshResult.ok) return;
		const mesh = meshResult.mesh;
		const reader = store.createReadSnapshot();
		const raw = readRawReceiverField({
			reader,
			mesh,
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2 },
		});
		expect(raw.ok).toBe(true);
		if (!raw.ok) return;
		expect(raw.field.status).toBe('measured');
		expect(raw.field.sources.A).toMatchObject({ baseGain: 3, roots: 5, misses: 2 });
		expect(raw.field.cells['leaf-1']!.perSource.A!.densityBase[0]).toBeCloseTo(0.6, 12);
		expect(raw.field.cells['leaf-2']!.perSource.A!.densityBase[0]).toBeCloseTo(4 / 15, 12);
		expect(raw.field.cells['leaf-3']!.perSource.A!.densityBase[0]).toBe(0);
		expect(raw.field.cells['leaf-1']!.perSource.A!.fluxBase[0]).toBeCloseTo(3, 12);
		expect(raw.field.cells['leaf-2']!.perSource.A!.fluxBase[0]).toBeCloseTo(4, 12);

		const deferred = buildDeferredReconstructionField({
			mesh,
			rawField: raw.field,
			gains: { A: 2 },
			sourceFilter: null,
			method: 'neumann-diffusion',
			bandwidthPlan: createDefaultBandwidthPlan(mesh, {
				mode: 'fixed',
				fixedRadiusM: 1,
				nRef: 1000,
			}),
			neumann: { steps: 1 },
		});
		expect(deferred.ok).toBe(true);
		if (!deferred.ok) return;
		const field = deferred.field;
		expect(field.status).toBe('measured');
		expect(field.method).toBe('neumann-diffusion');
		expect(field.effectiveMethodBySource.A).toBe('neumann-diffusion');
		expect(field.sources.A!.gainFactor).toBeCloseTo(2 / 3, 12);
		expect(field.sources.A!.roots).toBe(5);
		expect(field.sources.A!.totalFluxBase[0]).toBeCloseTo(7 / 5, 12);
		expect(field.sources.A!.totalFluxReconstructed[0]).toBeCloseTo(7 / 5, 12);
		expect(field.sources.A!.conservationRelativeError[0]).toBeLessThan(1e-12);
		for (const cellId of ['leaf-1', 'leaf-2', 'leaf-3']) {
			const cell = field.cells[cellId]!;
			const entry = cell.perSource.A!;
			expect(entry.roots).toBe(5);
			expect(entry.collapsedFraction).toBe(0);
			expect(entry.inheritedCountFraction).toBe(0);
			expect(entry.densityBase[0]).toBeCloseTo(
				raw.field.cells[cellId]!.perSource.A!.densityBase[0]!,
				12,
			);
			expect(cell.combinedValues[0]).toBeCloseTo(entry.valuesBase[0]! * (2 / 3), 12);
		}
		// Compare with direct operator application on the raw densities from Stage 2a.
		const graph = finiteVolumeGraphFromReceiverMesh(mesh, {
			bandwidthRadiusByCell: Object.fromEntries(
				receiverMeshLeaves(mesh).map((cell) => [cell.cellId, 1]),
			),
		});
		const direct = createNeumannOperator(graph, { steps: 1 }).apply([0.6, 4 / 15, 0]);
		expect(direct.ok).toBe(true);
		expect(field.cells['leaf-1']!.perSource.A!.valuesBase[0]).toBeCloseTo(direct.values[0]!, 12);
		expect(field.cells['leaf-2']!.perSource.A!.valuesBase[0]).toBeCloseTo(direct.values[1]!, 12);
		expect(field.cells['leaf-3']!.perSource.A!.valuesBase[0]).toBeCloseTo(direct.values[2]!, 12);
		// Isolated component leaf-3 cannot receive mass from the main component.
		expect(direct.values[0]! + 3 * direct.values[1]!).toBeCloseTo(0.6 + 0.8, 12);
		expect(direct.values[2]).toBe(0);

		const sinkhorn = buildDeferredReconstructionField({
			mesh,
			rawField: raw.field,
			gains: { A: 2 },
			sourceFilter: ['A'],
			method: 'symmetric-sinkhorn',
		});
		expect(sinkhorn.ok).toBe(true);
		if (sinkhorn.ok) {
			expect(sinkhorn.field.method).toBe('symmetric-sinkhorn');
			expect(sinkhorn.field.diagnostics.operatorFallbackSources).toEqual([]);
			expect(sinkhorn.field.sources.A!.conservationRelativeError[0]).toBeLessThan(1e-9);
			expect(sinkhorn.field.cells['leaf-3']!.perSource.A!.valuesBase[0]).toBeCloseTo(0, 12);
		}
	});

	it('publishes zero-sum signed dipole reconstructions with signed channel metadata', () => {
		const { domain, store } = makeRawMeasureFixture();
		const meshResult = createReceiverMeshFromDomain(domain);
		expect(meshResult.ok).toBe(true);
		if (!meshResult.ok) return;
		const mesh = meshResult.mesh;
		const raw = readRawReceiverField({
			reader: store.createReadSnapshot(),
			mesh,
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2 },
		});
		expect(raw.ok).toBe(true);
		if (!raw.ok) return;
		const densities = { 'leaf-1': 10, 'leaf-2': -10 / 3, 'leaf-3': 0 } as const;
		const signedCells = Object.fromEntries(
			Object.entries(raw.field.cells).map(([cellId, cell]) => {
				const density = densities[cellId as keyof typeof densities]!;
				return [
					cellId,
					{
						...cell,
						perSource: {
							A: {
								sourceId: 'A',
								roots: raw.field.sources.A!.roots,
								fluxBase: [raw.field.sources.A!.roots * cell.coveredAreaM2 * density],
								densityBase: [density],
								inheritedCount: 0,
								collapsedFraction: 0,
							},
						},
					},
				];
			}),
		);
		const signedField: RawReceiverField = {
			...raw.field,
			channelSignedness: [true],
			cells: signedCells,
		};
		for (const method of ['neumann-diffusion', 'symmetric-sinkhorn'] as const) {
			const deferred = buildDeferredReconstructionField({
				mesh,
				rawField: signedField,
				gains: { A: 1 },
				sourceFilter: ['A'],
				method,
			});
			expect(deferred.ok).toBe(true);
			if (!deferred.ok) continue;
			expect(Math.abs(deferred.field.sources.A!.totalFluxBase[0]!)).toBeLessThan(1e-12);
			expect(deferred.field.sources.A!.conservationRelativeError[0]).toBeLessThan(1e-8);
			expect(deferred.field.diagnostics.hasNegativePublishedTotal).toBe(false);
		}
	});

	it('withholds collapsed inherited history until an explicit certified bound is supplied', () => {
		const { domain, store } = makeRawMeasureFixture();
		const base = createReceiverMeshFromDomain(domain);
		expect(base.ok).toBe(true);
		if (!base.ok) return;
		const refined = refineReceiverMesh(base.mesh, [{ cellId: 'leaf-1', mode: 'quad' }]);
		expect(refined.ok).toBe(true);
		if (!refined.ok) return;
		const raw = readRawReceiverField({
			reader: store.createReadSnapshot(),
			mesh: refined.mesh,
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2 },
		});
		expect(raw.ok).toBe(true);
		if (!raw.ok) return;
		const child = refined.mesh.cells.find((cell) => cell.cellId === 'leaf-1:q0')!;
		expect(child.isLeaf).toBe(true);
		const childRaw = raw.field.cells['leaf-1:q0']!.perSource.A!;
		expect(childRaw.collapsedFraction).toBe(1);
		expect(childRaw.inheritedCount).toBe(5);
		expect(childRaw.densityBase[0]).toBeCloseTo(0.6, 12);
		expect(childRaw.fluxBase[0]).toBeCloseTo(0.75, 12);
		expect(raw.field.cells['leaf-2']!.perSource.A!.collapsedFraction).toBe(0);

		const refused = buildDeferredReconstructionField({
			mesh: refined.mesh,
			rawField: raw.field,
			gains: { A: 2 },
			sourceFilter: null,
			method: 'neumann-diffusion',
		});
		expect(refused.ok).toBe(false);
		if (!refused.ok) {
			expect(refused.status).toBe('unavailable');
			expect(refused.reason).toBe('collapsed-history-requires-replay');
		}
		const certified = buildDeferredReconstructionField({
			mesh: refined.mesh,
			rawField: raw.field,
			gains: { A: 2 },
			sourceFilter: null,
			method: 'neumann-diffusion',
			certifiedMaxCollapsedFraction: 1,
			certifiedMaxInheritedCountFraction: 1,
		});
		expect(certified.ok).toBe(true);
		if (!certified.ok) return;
		expect(certified.field.collapsedHistoryFraction).toBe(1);
		expect(certified.field.diagnostics.maxInheritedCountFraction).toBe(1);
		expect(certified.field.sources.A!.totalFluxBase[0]).toBeCloseTo(7 / 5, 12);
		expect(certified.field.sources.A!.conservationRelativeError[0]).toBeLessThan(1e-9);
		const invalidBound = buildDeferredReconstructionField({
			mesh: refined.mesh,
			rawField: raw.field,
			gains: { A: 2 },
			method: 'neumann-diffusion',
			certifiedMaxCollapsedFraction: 2,
		});
		expect(invalidBound.ok).toBe(false);
		if (!invalidBound.ok) expect(invalidBound.reason).toBe('invalid-collapsed-history-bound');
	});

	it('withholds pending/provisional reads and rejects missing sources, negative gains and negative physical outputs', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const plan = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 3 });
		const pendingStore = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const meshResult = createReceiverMeshFromDomain(domain);
		expect(meshResult.ok).toBe(true);
		if (!meshResult.ok) return;
		const mesh = meshResult.mesh;
		const pending = readRawReceiverField({
			reader: pendingStore.createReadSnapshot(),
			mesh,
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2 },
		});
		expect(pending.ok).toBe(false);
		if (!pending.ok) {
			expect(pending.status).toBe('pending');
			expect(pending.reason).toBe('measure-pending');
		}

		const { store } = makeRawMeasureFixture();
		const raw = readRawReceiverField({
			reader: store.createReadSnapshot(),
			mesh,
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2 },
		});
		expect(raw.ok).toBe(true);
		if (!raw.ok) return;
		const provisionalRaw: RawReceiverField = {
			...raw.field,
			status: 'provisional',
		};
		const refused = buildDeferredReconstructionField({
			mesh,
			rawField: provisionalRaw,
			gains: { A: 2 },
			method: 'neumann-diffusion',
		});
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe('provisional-not-permitted');
		const allowed = buildDeferredReconstructionField({
			mesh,
			rawField: provisionalRaw,
			gains: { A: 2 },
			method: 'neumann-diffusion',
			allowProvisional: true,
		});
		expect(allowed.ok).toBe(true);
		if (allowed.ok) expect(allowed.field.status).toBe('provisional');

		const badGain = buildDeferredReconstructionField({
			mesh,
			rawField: raw.field,
			gains: { A: -1 },
			method: 'neumann-diffusion',
		});
		expect(badGain.ok).toBe(false);
		const badFilter = buildDeferredReconstructionField({
			mesh,
			rawField: raw.field,
			gains: { A: 2 },
			sourceFilter: ['Z'],
			method: 'neumann-diffusion',
		});
		expect(badFilter.ok).toBe(false);
		const negativeCells = Object.fromEntries(
			Object.entries(raw.field.cells).map(([cellId, cell]) => {
				const source = cell.perSource.A!;
				return [
					cellId,
					{
						...cell,
						perSource: {
							A: {
								...source,
								densityBase: [-1],
								fluxBase: [-cell.coveredAreaM2],
							},
						},
					},
				];
			}),
		);
		const negativeRaw: RawReceiverField = {
			...raw.field,
			channelSignedness: [false],
			cells: negativeCells,
		};
		const withheld = buildDeferredReconstructionField({
			mesh,
			rawField: negativeRaw,
			gains: { A: 2 },
			method: 'neumann-diffusion',
		});
		expect(withheld.ok).toBe(false);
		if (!withheld.ok) expect(withheld.reason).toBe('negative-physical-value');
		const nonFiniteCells = Object.fromEntries(
			Object.entries(raw.field.cells).map(([cellId, cell], index) => [
				cellId,
				index === 0
					? {
							...cell,
							perSource: {
								A: { ...cell.perSource.A!, densityBase: [Number.NaN] },
							},
						}
					: cell,
			]),
		);
		const nonFinite = buildDeferredReconstructionField({
			mesh,
			rawField: { ...raw.field, cells: nonFiniteCells },
			gains: { A: 2 },
			method: 'neumann-diffusion',
		});
		expect(nonFinite.ok).toBe(false);
		if (!nonFinite.ok) {
			expect(nonFinite.status).toBe('withheld');
			expect(nonFinite.reason).toBe('nonfinite-raw-density');
		}
		const badRawDimension = buildDeferredReconstructionField({
			mesh,
			rawField: { ...raw.field, dimension: 2 },
			gains: { A: 2 },
			method: 'neumann-diffusion',
		});
		expect(badRawDimension.ok).toBe(false);
		if (!badRawDimension.ok)
			expect(badRawDimension.reason).toBe('invalid-raw-field-metadata');
		const badRawCellDimension = buildDeferredReconstructionField({
			mesh,
			rawField: {
				...raw.field,
				cells: {
					...raw.field.cells,
					'leaf-1': {
						...raw.field.cells['leaf-1']!,
						perSource: {
							A: { ...raw.field.cells['leaf-1']!.perSource.A!, densityBase: [] },
						},
					},
				},
			},
			gains: { A: 2 },
			method: 'neumann-diffusion',
		});
		expect(badRawCellDimension.ok).toBe(false);
		if (!badRawCellDimension.ok)
			expect(badRawCellDimension.reason).toBe('raw-dimension-mismatch');
		const badCoveredArea = buildDeferredReconstructionField({
			mesh,
			rawField: {
				...raw.field,
				cells: {
					...raw.field.cells,
					'leaf-1': { ...raw.field.cells['leaf-1']!, coveredAreaM2: 99 },
				},
			},
			gains: { A: 2 },
			method: 'neumann-diffusion',
		});
		expect(badCoveredArea.ok).toBe(false);
		if (!badCoveredArea.ok) expect(badCoveredArea.reason).toBe('coverage-area-mismatch');
		const badMethod = buildDeferredReconstructionField({
			mesh,
			rawField: raw.field,
			gains: { A: 2 },
			method: 'bogus' as never,
		});
		expect(badMethod.ok).toBe(false);
		if (!badMethod.ok) expect(badMethod.reason).toBe('invalid-reconstruction-method');
	});

	it('matches conservative fine history with the direct operator and records work/conditioning metadata', () => {
		const mesh = makeGridMesh({ nx: 5, ny: 1 });
		const leaves = receiverMeshLeaves(mesh);
		const graph = finiteVolumeGraphFromReceiverMesh(mesh, {
			bandwidthRadiusByCell: Object.fromEntries(leaves.map((cell) => [cell.cellId, 1])),
		});
		const values = leaves.map((_, index) => (index === 2 ? 5 : 0));
		const neumann = createNeumannOperator(graph, { steps: 4 });
		const result = neumann.apply(values);
		expect(result.ok).toBe(true);
		expect(result.iterations).toBeGreaterThan(0);
		expect(result.residualInf).toBeLessThan(1e-9);
		expect(result.massRelativeError).toBeLessThan(1e-12);
		const laws = verifyReconstructionOperatorLaws(neumann, graph);
		expect(laws.constantRightError).toBeLessThan(1e-12);
		expect(laws.weightedLeftError).toBeLessThan(1e-12);
		expect(laws.forbiddenCrossComponentTransfer).toBe(0);
		const matrix = materializeReconstructionOperator(neumann);
		const conditionProxy =
			matrix.reduce((sum, row) => sum + row.reduce((inner, value) => inner + Math.abs(value), 0), 0) /
			matrix.length;
		expect(Number.isFinite(conditionProxy)).toBe(true);
		expect(conditionProxy).toBeGreaterThan(0);
	});

	it('uses raw identity as a labeled unsmoothed control, not a hidden production operator', () => {
		const graph = fixtureGraph();
		const identity = createIdentityOperator(graph);
		expect(identity.method).toBe('identity');
		expect(identity.metadata.label).toBe('unsmoothed');
		const impulse = identity.apply([1, 0, 0, 0]);
		expect(impulse.values).toEqual([1, 0, 0, 0]);
		const laws = verifyReconstructionOperatorLaws(identity, graph);
		expect(laws.weightedLeftError).toBeLessThan(1e-15);
		expect(laws.constantRightError).toBeLessThan(1e-15);
		expect(laws.forbiddenCrossComponentTransfer).toBe(0);
	});
});
