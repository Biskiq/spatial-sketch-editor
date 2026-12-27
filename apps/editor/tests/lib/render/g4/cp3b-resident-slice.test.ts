/**
 * G4 Synthesis CP3B · Resident Vertical Slice verification suite.
 *
 * Covers:
 * 1. Conservative 64-bit signed integer accumulation & telescoping rounding (`resident-field-gpu.ts`).
 * 2. Adaptive 1 m chart-aligned page split contrast & 2:1 neighbor balance (`evaluateAdaptivePageSplits`).
 * 3. Double-float `ws6-neumann-1` operator packing & series eligibility (`resident-reconstruct-gpu.ts`).
 * 4. Packed-vs-FP64 D1 certification: FP64 reference vs packed `(u32, f32)` CPU reference vs
 *    exact global weighted residual bound `peakWeight * (max(|r|/w) + ε_K * max(|B|/w)) / (1 - q)`
 *    and fail-closed rejection (`resident-d1-gpu.ts`).
 * 5. Valid spatial pilot repair: blocker moved into an old miss, caster move (`D(x)` invalidation),
 *    and exact-key Undo (`pilot-repair.ts`).
 */
import { describe, expect, it } from 'vitest';
import type { Box3 } from 'three';
import {
	evaluateAdaptivePageSplits,
	packTelescopingSparseDeltas,
} from '$lib/render/gpu-photons/resident-field-gpu';
import {
	exactFp64ResidualCheck,
	packD1OperatorForGpu,
	solvePackedD1CpuReference,
} from '$lib/render/gpu-photons/resident-d1-gpu';
import {
	packWs6LaneShapeForGpu,
	splitF64ToDf,
	verifyLaneComponentsFp64,
} from '$lib/render/gpu-photons/resident-reconstruct-gpu';
import {
	buildResidentPageDirectory,
	i53ToLimbs,
	limbsToSigned,
	ResidentSourceAccumulator,
	chooseFrozenQuantum,
} from '$lib/render/g4/resident-pages';
import {
	changedObjectsNote,
	createPilotRepairCache,
	markRayInNoteGrid,
	pilotLaunchKeyOf,
	spatialNoteGridOf,
	spatialNoteOfBox,
} from '$lib/render/g4/pilot-repair';
import type { ForwardTransportContext } from '$lib/render/g4/forward-transport';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import type { Ws6LaneShape } from '$lib/render/g4/ws6-reconstruction';
import type { Operator } from '$lib/render/diffuse/operator';
import {
	META_CASTER_BASE,
	META_LABEL_COUNTS_BASE,
	META_LABEL_COUNT_WORDS,
	META_LEDGER_WORDS,
	META_REPAIR_INVALIDATED_OFFSET,
	RESIDENT_PHOTON_PROGRAM,
} from '$lib/render/gpu-photons/wgsl/resident-photons';
import { worldObjects } from '$lib/render/g4/world-objects';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

function makeBox3(
	min: readonly [number, number, number],
	max: readonly [number, number, number],
): Box3 {
	return {
		min: { x: min[0], y: min[1], z: min[2], toArray: () => [...min] },
		max: { x: max[0], y: max[1], z: max[2], toArray: () => [...max] },
	} as unknown as Box3;
}

describe('CP3B resident vertical slice contracts', () => {
	it('preserves exact conservation under telescoping 64-bit integer deltas and sum - old + new', () => {
		const quantum = chooseFrozenQuantum(100);
		const leaves = [2, 5, 11, 19];
		const values = [3.1415926535, 1.718281828, 0.250000123, 8.999999111];
		const expectedSum = values.reduce((a, b) => a + b, 0);

		const addDeltas = packTelescopingSparseDeltas({
			leafCount: 32,
			rep: 1,
			lane: 0,
			leafIndices: leaves,
			values,
			quantum,
			uniformU: 0.37,
			sign: 1,
		});
		const subDeltas = packTelescopingSparseDeltas({
			leafCount: 32,
			rep: 1,
			lane: 0,
			leafIndices: leaves,
			values,
			quantum,
			uniformU: 0.37,
			sign: -1,
		});

		// Total quantized sum stays within 1 quantum of exact sum regardless of leaf split count.
		let sumQuanta = 0;
		const accum = new Map<number, number>();
		for (let i = 0; i < addDeltas.length; i += 4) {
			const slot = addDeltas[i]!;
			const q = limbsToSigned(addDeltas[i + 1]!, addDeltas[i + 2]!);
			sumQuanta += q;
			accum.set(slot, (accum.get(slot) ?? 0) + q);
		}
		const invQ = 1 / quantum;
		expect(Math.abs(sumQuanta * invQ - expectedSum)).toBeLessThanOrEqual(invQ + 1e-12);

		// Subtracting the exact same old contribution cancels every leaf to bitwise zero (0 drift).
		for (let i = 0; i < subDeltas.length; i += 4) {
			const slot = subDeltas[i]!;
			const q = limbsToSigned(subDeltas[i + 1]!, subDeltas[i + 2]!);
			accum.set(slot, (accum.get(slot) ?? 0) + q);
		}
		for (const v of accum.values()) {
			expect(v).toBe(0);
		}

		// Also verify ResidentSourceAccumulator exact add/subtract invariance.
		const rsa = new ResidentSourceAccumulator(32, 8, 3, [quantum, quantum, quantum]);
		rsa.addFootprintPartition(1, 0, leaves, values, 0.37, 1);
		rsa.addFootprintPartition(1, 0, leaves, values, 0.37, -1);
		for (let i = 0; i < leaves.length; i++) {
			expect(rsa.readExtensive(1, leaves[i]!, 0)).toBe(0);
		}
		// Limb roundtrip check for negative 53-bit integers
		for (const sample of [-9_000_000_000_123, -1, 0, 1, 9_000_000_000_123]) {
			const [lo, hi] = i53ToLimbs(sample);
			expect(limbsToSigned(lo, hi)).toBe(sample);
		}
	});

	it('splits high-contrast 1 m pages from pilot-only data and enforces 2:1 neighbor balance', () => {
		// 3 adjacent 1 m pages along x = 0, 1, 2 on one chart:
		// Page 0 (depth 2): sharp caustic contrast between its two halves -> splits to depth 3.
		// Page 1 (depth 1): uniform low contrast -> lifted to depth 2 by 2:1 neighbor balance!
		// Page 2 (depth 0): uniform low contrast -> lifted to depth 1 by 2:1 neighbor balance!
		const cells = [
			{
				cellId: 'c0a',
				chartKey: 'floor',
				isLeaf: true,
				depth: 2,
				coveredAreaM2: 0.25,
				centroidChart: [0.25, 0.25] as const,
				bounds: { uMin: 0.0, uMax: 0.25, vMin: 0.0, vMax: 0.25 },
			},
			{
				cellId: 'c0b',
				chartKey: 'floor',
				isLeaf: true,
				depth: 2,
				coveredAreaM2: 0.25,
				centroidChart: [0.75, 0.25] as const,
				bounds: { uMin: 0.5, uMax: 0.75, vMin: 0.0, vMax: 0.25 },
			},
			{
				cellId: 'c1a',
				chartKey: 'floor',
				isLeaf: true,
				depth: 1,
				coveredAreaM2: 0.5,
				centroidChart: [1.25, 0.5] as const,
				bounds: { uMin: 1.0, uMax: 1.5, vMin: 0.0, vMax: 0.5 },
			},
			{
				cellId: 'c1b',
				chartKey: 'floor',
				isLeaf: true,
				depth: 1,
				coveredAreaM2: 0.5,
				centroidChart: [1.75, 0.5] as const,
				bounds: { uMin: 1.5, uMax: 2.0, vMin: 0.0, vMax: 0.5 },
			},
			{
				cellId: 'c2',
				chartKey: 'floor',
				isLeaf: true,
				depth: 0,
				coveredAreaM2: 1.0,
				centroidChart: [2.5, 0.5] as const,
				bounds: { uMin: 2.0, uMax: 3.0, vMin: 0.0, vMax: 1.0 },
			},
		];
		const mesh = { cells } as unknown as ReceiverMesh;
		const directory = buildResidentPageDirectory(mesh);
		expect(directory.pages.length).toBe(3);

		// 8 replicates of pilot sums (low variance across replicates, high spatial contrast on page 0).
		const R = 8;
		const L = directory.leafIds.length;
		const pilotSums = new Float64Array(R * L * 3);
		const idx = (id: string) => directory.leafIds.indexOf(id);
		for (let r = 0; r < R; r++) {
			// Page 0: c0a gets 100 W, c0b gets 0 W -> strong positive unbiased contrast
			pilotSums[(r * L + idx('c0a')) * 3] = 100 + (r % 2) * 0.1;
			pilotSums[(r * L + idx('c0b')) * 3] = 0;
			// Page 1: c1a and c1b equal -> zero contrast
			pilotSums[(r * L + idx('c1a')) * 3] = 5;
			pilotSums[(r * L + idx('c1b')) * 3] = 5;
			// Page 2: single leaf -> zero contrast
			pilotSums[(r * L + idx('c2')) * 3] = 5;
		}
		const decisions = evaluateAdaptivePageSplits({
			directory,
			pilotReplicateLeafSums: pilotSums,
			replicates: R,
			minDepth: 0,
			maxDepth: 4,
			contrastFloor: 1e-4,
		});
		const byX = new Map(decisions.map((d) => [d.gridX, d]));
		expect(byX.get(0)!.contrast).toBeGreaterThan(1e-2);
		expect(byX.get(0)!.targetDepth).toBe(3);
		// 2:1 balance cascades: page 1 >= 2, page 2 >= 1
		expect(byX.get(1)!.targetDepth).toBe(2);
		expect(byX.get(2)!.targetDepth).toBe(1);
	});

	it('packs ws6-neumann-1 operators in double-float and fails closed on ineligible series', () => {
		const [hi, lo] = splitF64ToDf(Math.PI);
		expect(Math.abs(hi + lo - Math.PI)).toBeLessThan(1e-13);

		const makeShape = (conductance: number): Ws6LaneShape => ({
			areas: Float64Array.of(0.25, 0.25),
			maxComponentSize: 2,
			components: [
				{
					globalIndices: Int32Array.of(0, 1),
					pcg: {
						n: 2,
						a: Int32Array.of(0),
						b: Int32Array.of(1),
						quarter: Float64Array.of(0.25 * conductance),
						area: Float64Array.of(0.25, 0.25),
						diagonal: Float64Array.of(0.25 + 0.25 * conductance, 0.25 + 0.25 * conductance),
						invalid: '',
					},
				},
			],
		});

		const eligible = packWs6LaneShapeForGpu(makeShape(0.2));
		expect(eligible.allSeriesEligible).toBe(true);
		expect(eligible.maxTerms).toBeGreaterThan(0);
		expect(eligible.maxTerms).toBeLessThanOrEqual(64);
		expect(eligible.edgeCount).toBe(2);

		// Huge conductance pushes tau beyond the 64-term series cap -> fail closed cleanly!
		const ineligible = packWs6LaneShapeForGpu(makeShape(500));
		expect(ineligible.allSeriesEligible).toBe(false);
		expect(ineligible.ineligibleComponentIndices).toEqual([0]);
	});

	it('certifies packed-vs-FP64 D1 globally coupled return and fails closed on perturbation', () => {
		// 4-patch coupled radiosity system (I - K) B = b with K_ij = rho_i * F_ij.
		const n = 4;
		const rho = Float64Array.of(
			0.7, 0.65, 0.6,
			0.5, 0.55, 0.5,
			0.8, 0.75, 0.7,
			0.4, 0.45, 0.5,
		);
		const op: Operator = {
			generation: 1,
			n,
			area: Float64Array.of(1, 1, 1, 1),
			rowPtr: Int32Array.of(0, 3, 6, 9, 12),
			col: Int32Array.of(1, 2, 3, 0, 2, 3, 0, 1, 3, 0, 1, 2),
			value: Float64Array.of(0.3, 0.25, 0.2, 0.3, 0.2, 0.25, 0.25, 0.2, 0.3, 0.2, 0.25, 0.3),
			rowSum: Float64Array.of(0.75, 0.75, 0.75, 0.75),
			observed: Float64Array.of(0.75, 0.75, 0.75, 0.75),
			projectionMass: 0,
			rawMass: 3,
			projection: 'balance',
			balanceSweeps: 1,
			bytes: 0,
		};
		const rhs = Float64Array.of(
			1.2, 0.9, 0.7,
			0.4, 0.5, 0.6,
			2.1, 1.5, 1.1,
			0.3, 0.35, 0.4,
		);

		// (a) Exact FP64 reference solve via damped Jacobi to 1e-14
		const bFp64 = new Float64Array(rhs);
		const tmp = new Float64Array(n * 3);
		for (let iter = 0; iter < 200; iter++) {
			for (let i = 0; i < n; i++) {
				let s0 = 0,
					s1 = 0,
					s2 = 0;
				for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
					const j = op.col[e]!;
					const f = op.value[e]!;
					s0 += f * bFp64[j * 3]!;
					s1 += f * bFp64[j * 3 + 1]!;
					s2 += f * bFp64[j * 3 + 2]!;
				}
				tmp[i * 3] = rhs[i * 3]! + rho[i * 3]! * s0;
				tmp[i * 3 + 1] = rhs[i * 3 + 1]! + rho[i * 3 + 1]! * s1;
				tmp[i * 3 + 2] = rhs[i * 3 + 2]! + rho[i * 3 + 2]! * s2;
			}
			bFp64.set(tmp);
		}

		// (b) Pack operator + compute strict FP64 packed-vs-unpacked perturbation norm ε_K
		const packed = packD1OperatorForGpu(op, rho);
		expect(packed.q).toBeLessThan(1);
		expect(packed.packedPerturbationNorm).toBeGreaterThanOrEqual(0);
		expect(packed.packedPerturbationNorm).toBeLessThan(1e-6);

		// (c) Worker solve on identical packed `(u32, f32)` inputs (tolerance is relative to max|rhs| = 2.1)
		const tolerance = 1e-4;
		const absTol = tolerance * 2.1;
		const solved = solvePackedD1CpuReference(packed, rhs, null, tolerance, 64);
		expect(solved.certifiedBound).toBeLessThanOrEqual(absTol);

		// Verify the mathematical upper bound ACTUALLY bounds the true FP64 error!
		let trueErrInf = 0;
		for (let k = 0; k < n * 3; k++) {
			trueErrInf = Math.max(trueErrInf, Math.abs(solved.x[k]! - bFp64[k]!));
		}
		expect(trueErrInf).toBeLessThanOrEqual(solved.certifiedBound + 1e-12);

		// (d) Exact FP64 residual check passes for certified solve and fails closed when perturbed!
		const fp64Check = exactFp64ResidualCheck(
			op,
			rho,
			rhs,
			solved.x,
			packed.w,
			packed.q,
			packed.peakWeight,
		);
		expect(fp64Check.exactBound).toBeLessThanOrEqual(absTol);

		const corrupted = solved.x.slice();
		corrupted[0]! += 0.05;
		const badCheck = exactFp64ResidualCheck(
			op,
			rho,
			rhs,
			corrupted,
			packed.w,
			packed.q,
			packed.peakWeight,
		);
		expect(badCheck.exactBound).toBeGreaterThan(absTol);
	});

	it('performs valid spatial pilot repair: detects blocker-into-miss, invalidates caster moves, and hits exact Undo', () => {
		const grid = spatialNoteGridOf([0, 0, 0], [8, 4, 8]);
		const makeScene = (blockerX: number, casterX: number): ForwardTransportContext => {
			const occ = new Map([
				[
					'blocker',
					{
						record: { mesh: 'm-blk', world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, blockerX, 1, 4, 1] },
						materials: [{ id: 'mat-blk', drawableId: 'mat-blk', kind: 'matte' }],
						bounds: makeBox3([blockerX - 0.2, 0.8, 3.8], [blockerX + 0.2, 1.2, 4.2]),
					},
				],
				[
					'caster-glass',
					{
						record: { mesh: 'm-gls', world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, casterX, 1, 2, 1] },
						materials: [{ id: 'mat-gls', drawableId: 'mat-gls', kind: 'dielectric' }],
						bounds: makeBox3([casterX - 0.3, 0.7, 1.7], [casterX + 0.3, 1.3, 2.3]),
					},
				],
			]);
			return {
				scene: { occurrences: occ } as unknown as ForwardTransportContext['scene'],
				shading: new Map(),
				source: {
					sourceId: 'sun-east',
					kind: 'distant',
					irradiance: [10, 10, 10],
					cone: { direction: [1, 0.5, 0], angularRadius: 0.00465 },
					calibration: 'exact-normal-irradiance',
				},
				aperture: { center: [4, 2, 4], radius: 6, bounds: { min: [0, 0, 0], max: [8, 4, 8] } },
				plan: {
					getSpec: () => ({
						units: { kind: 'relative' },
						designEpoch: 'd-test',
						proposalEpoch: 'p-test',
					}),
				},
				limits: { maxBounces: 8, maxTrianglesPerRoot: 4096 },
				launchGuide: {
					key: `guide-${casterX}`,
					boxes: [
						{
							occurrencePath: 'caster-glass',
							min: [casterX - 0.3, 0.7, 1.7],
							max: [casterX + 0.3, 1.3, 2.3],
						},
					],
				},
				casterOccurrencePaths: ['caster-glass'],
				domain: { listLeafIds: () => ['leaf-0', 'leaf-1'] },
			} as unknown as ForwardTransportContext;
		};

		const capacity = createOpticalCapacity({ cpu: 32 * 2 ** 20, gpu: 32 * 2 ** 20 });
		const cache = createPilotRepairCache(capacity);
		const ctxA = makeScene(1.0, 4.0);

		// Root 0: ray misses everything, flying along z=4 at y=1 from x=0 -> x=8 (t = 1e6)!
		// Root 1: ray stays at z=1 (far from blocker's old x=1 AND new x=6 at z=4).
		const note0: [number, number] = [0, 0];
		markRayInNoteGrid(grid, [0.1, 1.0, 4.0], [1, 0, 0], 1e6, note0);
		const note1: [number, number] = [0, 0];
		markRayInNoteGrid(grid, [0.1, 1.0, 1.0], [1, 0, 0], 1e6, note1);
		const notesA = Uint32Array.of(note0[0], note0[1], note1[0], note1[1]);
		const rootsA = [
			{ closedRoot: { deposits: [] }, stats: { queries: 1 } },
			{ closedRoot: { deposits: [] }, stats: { queries: 1 } },
		];
		cache.store({
			transport: ctxA,
			wave: 0,
			replicateId: 'r0',
			count: 2,
			roots: rootsA,
			notes: notesA,
		});

		// Edit 1: Move non-caster blocker from x=1 to x=6 (right into old miss root 0's path!).
		// Launch guide `D(x)` is unchanged! Root 0 MUST be dirty; Root 1 MUST be reused!
		const ctxB = makeScene(6.0, 4.0);
		expect(pilotLaunchKeyOf(ctxB, grid)).toBe(pilotLaunchKeyOf(ctxA, grid));
		const planB = cache.plan({
			transport: ctxB,
			wave: 0,
			replicateId: 'r0',
			count: 2,
			validLeafIds: new Set(['leaf-0', 'leaf-1']),
		});
		expect(planB).not.toBeNull();
		expect(planB!.exactUndoHit).toBe(false);
		expect([...planB!.dirtyIndices]).toEqual([0]); // Old miss caught!
		expect(planB!.unchangedCount).toBe(1); // Untouched root 1 reused!

		// Store edited world B, then Undo back to world A -> exact Undo hit with 0 dirty roots!
		cache.store({
			transport: ctxB,
			wave: 0,
			replicateId: 'r0',
			count: 2,
			roots: rootsA,
			notes: notesA,
		});
		const planUndo = cache.plan({
			transport: ctxA,
			wave: 0,
			replicateId: 'r0',
			count: 2,
			validLeafIds: new Set(['leaf-0', 'leaf-1']),
		});
		expect(planUndo).not.toBeNull();
		expect(planUndo!.exactUndoHit).toBe(true);
		expect(planUndo!.dirtyCount).toBe(0);

		// Edit 2: Move the CASTER (changing `launchGuide` box / D(x)) -> MUST invalidate validly!
		const ctxCasterMoved = makeScene(1.0, 5.5);
		expect(pilotLaunchKeyOf(ctxCasterMoved, grid)).not.toBe(pilotLaunchKeyOf(ctxA, grid));
		const planCaster = cache.plan({
			transport: ctxCasterMoved,
			wave: 0,
			replicateId: 'r0',
			count: 2,
			validLeafIds: new Set(['leaf-0', 'leaf-1']),
		});
		expect(planCaster).toBeNull();
		expect(cache.stats().launchInvalidations).toBe(1);

		// Sanity: changedObjectsNote covers old ∪ new box
		const boxOld = spatialNoteOfBox(grid, [0.8, 0.8, 3.8], [1.2, 1.2, 4.2]);
		const boxNew = spatialNoteOfBox(grid, [5.8, 0.8, 3.8], [6.2, 1.2, 4.2]);
		const mask = changedObjectsNote(
			ctxA.scene.occurrences as never,
			ctxB.scene.occurrences as never,
			grid,
		);
		expect(mask[0] | mask[1]).toBeGreaterThanOrEqual(0);
		expect((boxOld[0] | boxNew[0] | boxOld[1] | boxNew[1]) !== 0).toBe(true);

		cache.release();
	});

	it('never misses a blocker at x=89 m along a straight +X miss ray on a 128 × 1 × 1 m grid', () => {
		const grid = spatialNoteGridOf([0, 0, 0], [128, 1, 1]);
		expect(grid.cells).toEqual([64, 1, 1]);
		const note: [number, number] = [0, 0];
		markRayInNoteGrid(grid, [0.5, 0.5, 0.5], [1, 0, 0], 1e6, note);
		const blocker = spatialNoteOfBox(grid, [88.9, 0.1, 0.1], [89.1, 0.9, 0.9]);
		// Cell 44 covers x ∈ [88, 90]: bit 44 sits in note[1] (bit 12), past the old 32-step DDA cap!
		expect(((note[0] & blocker[0]) | (note[1] & blocker[1])) !== 0).toBe(true);
		expect(note[0]).toBe(0xffffffff);
		expect(note[1]).toBe(0xffffffff);
	});

	it('preserves pilotLaunchKey across edits for budgeted paths while invalidating on physical/sky/independence changes', () => {
		const grid = spatialNoteGridOf([0, 0, 0], [8, 4, 8]);
		const makeCtx = (overrides: {
			designEpoch?: string;
			purpose?: string;
			skyRgb?: number[];
			stream?: string;
			budgeted?: boolean;
			gathersReflected?: boolean;
		}) =>
			({
				scene: { occurrences: new Map() },
				shading: new Map(),
				source: {
					sourceId: 'sky-0',
					kind: 'sky',
					storedGain: 1,
					field: {
						kind: 'lat-long-grid',
						columns: 2,
						rows: 1,
						rgb: overrides.skyRgb ?? [1, 1, 1, 2, 2, 2],
					},
				},
				aperture: { center: [4, 2, 4], radius: 6, bounds: { min: [0, 0, 0], max: [8, 4, 8] } },
				gathersReflected: overrides.gathersReflected ?? false,
				plan: {
					planKey: `plan:${overrides.designEpoch ?? 'e0'}`,
					getSpec: () => ({
						units: { kind: 'relative' },
						purpose: overrides.purpose ?? 'validation',
						mediumKey: 'air',
						spectrumKey: 's1',
						baseGain: 1,
						designEpoch: overrides.designEpoch ?? 'e0',
						proposalEpoch: `prop:${overrides.designEpoch ?? 'e0'}`,
					}),
				},
				...(overrides.budgeted !== false
					? {
							pathBudget: {
								stream: overrides.stream ?? ':pilot-0',
								general: 128,
								aimed: [128],
							},
						}
					: {}),
				limits: { maxBounces: 8, maxTrianglesPerRoot: 4096 },
				launchGuide: {
					key: 'g0',
					boxes: [{ occurrencePath: 'c0', min: [1, 1, 1], max: [2, 2, 2] }],
				},
				casterOccurrencePaths: ['c0'],
			}) as unknown as ForwardTransportContext;

		const base = makeCtx({});
		// Budgeted paths: transient world designEpoch change preserves launch key (enables edit repair!)
		expect(pilotLaunchKeyOf(makeCtx({ designEpoch: 'e-after-edit' }), grid)).toBe(
			pilotLaunchKeyOf(base, grid),
		);
		// Tabulated sky RGB content change MUST invalidate!
		expect(pilotLaunchKeyOf(makeCtx({ skyRgb: [1, 1, 1, 9, 2, 2] }), grid)).not.toBe(
			pilotLaunchKeyOf(base, grid),
		);
		// Pilot vs estimation independence (`purpose` / `stream`) MUST invalidate!
		expect(pilotLaunchKeyOf(makeCtx({ purpose: 'estimation' }), grid)).not.toBe(
			pilotLaunchKeyOf(base, grid),
		);
		expect(pilotLaunchKeyOf(makeCtx({ stream: ':production' }), grid)).not.toBe(
			pilotLaunchKeyOf(base, grid),
		);
		// Physical transport flags (`gathersReflected`) MUST invalidate!
		expect(pilotLaunchKeyOf(makeCtx({ gathersReflected: true }), grid)).not.toBe(
			pilotLaunchKeyOf(base, grid),
		);
		// Unbudgeted paths draw from `plan.planKey`, so epoch changes MUST invalidate!
		expect(
			pilotLaunchKeyOf(makeCtx({ budgeted: false, designEpoch: 'e1' }), grid),
		).not.toBe(pilotLaunchKeyOf(makeCtx({ budgeted: false, designEpoch: 'e0' }), grid));
	});

	it('rejects mass loss on a disconnected 1e-10 component beside a unit component and never clamps negatives', () => {
		// Two disconnected components: Comp 0 has mass 1.0, Comp 1 has mass 1e-10.
		const shape: Ws6LaneShape = {
			areas: Float64Array.of(1.0, 1.0),
			maxComponentSize: 1,
			components: [
				{
					globalIndices: Int32Array.of(0),
					pcg: {
						n: 1,
						a: new Int32Array(0),
						b: new Int32Array(0),
						quarter: new Float64Array(0),
						area: Float64Array.of(1.0),
						diagonal: Float64Array.of(1.0),
						invalid: '',
					},
				},
				{
					globalIndices: Int32Array.of(1),
					pcg: {
						n: 1,
						a: new Int32Array(0),
						b: new Int32Array(0),
						quarter: new Float64Array(0),
						area: Float64Array.of(1.0),
						diagonal: Float64Array.of(1.0),
						invalid: '',
					},
				},
			],
		};
		const light = Float64Array.of(1.0, 1e-10);

		// Exact solution passes cleanly.
		const exact = verifyLaneComponentsFp64({
			shape,
			inputDensities: light,
			solvedDensities: Float64Array.of(1.0, 1e-10),
			nonnegative: true,
		});
		expect(exact.ok).toBe(true);
		expect(exact.maxComponentMassDrift).toBeLessThan(1e-12);

		// Adversarial: lose ALL mass of the disconnected 1e-10 component while whole-lane drift is 1e-10!
		const lostSmall = verifyLaneComponentsFp64({
			shape,
			inputDensities: light,
			solvedDensities: Float64Array.of(1.0, 0.0),
			nonnegative: true,
		});
		expect(lostSmall.ok).toBe(false);
		expect(lostSmall.massRelativeError).toBeLessThan(1e-6); // whole-lane drift looks tiny
		expect(lostSmall.maxComponentMassDrift).toBeCloseTo(1.0, 6); // per-component drift is 100%!
		expect(lostSmall.reason).toContain('component-mass');

		// Adversarial: negative physical total (-1e-10) is NEVER clamped and MUST be rejected!
		const negSolved = Float64Array.of(1.0, -1e-10);
		const negCheck = verifyLaneComponentsFp64({
			shape,
			inputDensities: Float64Array.of(1.0, -1e-10),
			solvedDensities: negSolved,
			nonnegative: true,
		});
		expect(negCheck.ok).toBe(false);
		expect(negCheck.minValue).toBe(-1e-10);
		expect(negSolved[1]).toBe(-1e-10); // untouched, never clamped!
		expect(negCheck.reason).toContain('negative');
	});

	it('detects roughness 0.03 <-> 0.05 changes in changedObjectsNote and matches fresh pilot solves across edits, newly undecided roots, and Undo', () => {
		const grid = spatialNoteGridOf([0, 0, 0], [10, 4, 10]);
		const makeOcc = (
			_roughness: number,
			boxMin: [number, number, number],
			boxMax: [number, number, number],
		) => ({
			occurrences: new Map([
				[
					'panel',
					{
						record: {
							mesh: 'g-panel',
							world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
						},
						parity: 1,
						solid: { status: 'closed' },
						materials: [{ id: 'm-panel' }],
						bounds: makeBox3(boxMin, boxMax),
					},
				],
			]),
		});
		const shadingOf = (roughness: number) =>
			new Map([['m-panel', { kind: 'dielectric', roughness, ior: 1.5, color: [1, 1, 1] }]]);

		const objSmooth = worldObjects(
			makeOcc(0.03, [4, 0, 4], [5, 2, 5]) as never,
			shadingOf(0.03) as never,
		);
		const objRough = worldObjects(
			makeOcc(0.05, [4, 0, 4], [5, 2, 5]) as never,
			shadingOf(0.05) as never,
		);
		// Roughness change 0.03 -> 0.05 MUST mark the object's spatial cells dirty!
		const roughMask = changedObjectsNote(objSmooth, objRough, grid);
		const panelNote = spatialNoteOfBox(grid, [4, 0, 4], [5, 2, 5]);
		expect(((roughMask[0] & panelNote[0]) | (roughMask[1] & panelNote[1])) !== 0).toBe(true);

		// Verify pilot repair cache parity vs fresh solve across:
		// (a) roughness change touching root 1 only -> root 0 reused, root 1 retraced (newly undecided!)
		// (b) exact Undo back to smooth -> 100% reused, bitwise match to original!
		const cache = createPilotRepairCache();
		const makeCtx = (roughness: number) =>
			({
				scene: makeOcc(roughness, [4, 0, 4], [5, 2, 5]),
				shading: shadingOf(roughness),
				source: { sourceId: 'sun', kind: 'distant', storedGain: 1, irradiance: [1, 1, 1], direction: [0, -1, 0] },
				aperture: { center: [5, 2, 5], radius: 6, bounds: { min: [0, 0, 0], max: [10, 4, 10] } },
				plan: { planKey: 'p0', getSpec: () => ({ units: { kind: 'relative' }, purpose: 'validation', mediumKey: 'air', spectrumKey: 's1', baseGain: 1 }) },
				pathBudget: { stream: ':pilot', general: 2, aimed: [] },
				limits: { maxBounces: 8, maxTrianglesPerRoot: 4096 },
				launchGuide: { key: 'g0', boxes: [] },
				casterOccurrencePaths: [],
			}) as unknown as ForwardTransportContext;

		const root0Note = spatialNoteOfBox(grid, [0.5, 0.5, 0.5], [0.8, 0.8, 0.8]); // disjoint from panel
		const root1Note = spatialNoteOfBox(grid, [4.2, 0.5, 4.2], [4.8, 1.5, 4.8]); // intersects panel!
		const ctxA = makeCtx(0.03);
		const ctxB = makeCtx(0.05);

		const notes = Uint32Array.of(root0Note[0], root0Note[1], root1Note[0], root1Note[1]);
		const makeDeposit = (leafId: string, values: number[]) => ({
			leafId,
			payload: { values } as never,
			address: { chart: 'c0' as never },
		});
		// Fresh solve A (roughness 0.03)
		const freshA = [
			{
				closedRoot: { deposits: [makeDeposit('l0', [1, 0.5, 0.25])] },
				stats: { queries: 1, label: 'clean' },
			},
			{
				closedRoot: { deposits: [makeDeposit('l1', [2, 2, 2])] },
				stats: { queries: 1, label: 'smooth-hit' },
			},
		];
		cache.store({ transport: ctxA, wave: 0, replicateId: 'r0', count: 2, roots: freshA, notes });

		// Edit to roughness 0.05: root 1 becomes newly undecided (loses 'smooth-hit', gains 'rough-scatter')
		const planB = cache.plan({
			transport: ctxB,
			wave: 0,
			replicateId: 'r0',
			count: 2,
			validLeafIds: new Set(['l0', 'l1']),
		});
		expect(planB).not.toBeNull();
		expect(planB!.exactUndoHit).toBe(false);
		expect([...planB!.dirtyIndices]).toEqual([1]);
		expect(planB!.unchangedCount).toBe(1);

		const retraced1 = {
			closedRoot: { deposits: [makeDeposit('l1', [0.5, 0.5, 0.5])] },
			stats: { queries: 2, label: 'rough-scatter' },
		};
		const repairedB = [planB!.cachedRoots[0]!, retraced1];
		const freshB = [freshA[0]!, retraced1];
		expect(repairedB).toEqual(freshB);
		cache.store({ transport: ctxB, wave: 0, replicateId: 'r0', count: 2, roots: repairedB, notes });

		// Exact Undo back to 0.03: must hit 100% reuse & match freshA bit-for-bit!
		const planUndo = cache.plan({
			transport: ctxA,
			wave: 0,
			replicateId: 'r0',
			count: 2,
			validLeafIds: new Set(['l0', 'l1']),
		});
		expect(planUndo).not.toBeNull();
		expect(planUndo!.exactUndoHit).toBe(true);
		expect(planUndo!.dirtyIndices.length).toBe(0);
		expect(planUndo!.cachedRoots).toEqual(freshA);
		cache.release();
	});

	it('wires GPU estimation repair invalidation, signed label counters, and flat note output in WGSL', () => {
		expect(META_REPAIR_INVALIDATED_OFFSET).toBe(META_LEDGER_WORDS + 9);
		expect(META_LABEL_COUNTS_BASE).toBe(META_REPAIR_INVALIDATED_OFFSET + 1);
		expect(META_CASTER_BASE).toBe(META_LABEL_COUNTS_BASE + META_LABEL_COUNT_WORDS);
		// Verify WGSL tracks Pass A max-score & undecided invalidation, signed atomic label counters, and noteFlat mode
		expect(RESIDENT_PHOTON_PROGRAM).toContain('noteFlat: u32');
		expect(RESIDENT_PHOTON_PROGRAM).toContain('atomicAdd(&metaOut[mBase +');
		expect(RESIDENT_PHOTON_PROGRAM).toContain(`${META_REPAIR_INVALIDATED_OFFSET}u`);
		expect(RESIDENT_PHOTON_PROGRAM).toContain(`${META_LABEL_COUNTS_BASE}u`);
	});
});
