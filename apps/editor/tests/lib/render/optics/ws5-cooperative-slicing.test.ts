/**
 * G4 Stage 6b WS5 · cooperative slicing, MessageChannel yield, byte-identical
 * parity vs sync paths, mid-phase cancellation latency and zero-polling
 * `waitUntilIdle`.
 */
import { describe, expect, it } from 'vitest';
import { yieldCooperative } from '$lib/render/optics/yield';
import { createSliceClock } from '$lib/render/optics/cooperative';
import {
	buildV1ReceiverGeometry,
	buildV1ReceiverGeometryCooperative,
} from '$lib/render/g4/receiver-v1-geometry';
import {
	createReceiverMesh,
	createReceiverMeshCooperative,
	type ReceiverLeafSpec,
} from '$lib/render/g4/receiver-coverage';
import {
	buildDeferredReconstructionField,
	buildDeferredReconstructionFieldCooperative,
	type RawReceiverField,
} from '$lib/render/g4/receiver-reconstruction';
import { buildCausticQOnlyRhs, buildCausticQOnlyRhsCooperative } from '$lib/render/g4/caustic-rhs';
import { solve as solveDiffuse, solveCooperative } from '$lib/render/diffuse/solve';
import { buildOperator, operatorSteps } from '$lib/render/diffuse/operator';
import { emptyRow } from '$lib/render/diffuse/exchange';
import { createDiffuseHost } from '$lib/render/diffuse/host';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { mirrorScene } from '../g4/stage-6a-fixtures';

describe('WS5 cooperative slicing & parity', () => {
	it('counts what another clock measured, too', () => {
		let now = 0;
		const measured = (...units: number[]) => {
			const clock = createSliceClock({ now: () => now });
			for (const ms of units) {
				clock.beginUnit('unit');
				now += ms;
				clock.endUnit();
			}
			return clock;
		};
		const own = measured(3, 5);
		const before = own.stats();
		const other = measured(40, 2).finish();
		expect(other.watchdogBreaches).toBe(1);
		own.absorb(other);
		expect(own.stats()).toMatchObject({
			longestUnitMs: 40,
			totalWorkMs: before.totalWorkMs + other.totalWorkMs,
			sliceCount: before.sliceCount + other.sliceCount,
			watchdogBreaches: 1,
		});
		expect(own.stats().breaches).toEqual(other.breaches);
	});

	it('yieldCooperative never starves timers across a long chain of slices', async () => {
		let ticks = 0;
		const timer = setInterval(() => (ticks += 1), 1);
		try {
			for (let i = 0; i < 50; i++) {
				const until = performance.now() + 1;
				while (performance.now() < until);
				await yieldCooperative();
			}
		} finally {
			clearInterval(timer);
		}
		expect(ticks).toBeGreaterThan(5);
	});

	it('yieldCooperative uses MessageChannel fast path and resolves promptly', async () => {
		expect(typeof MessageChannel).toBe('function');
		const t0 = performance.now();
		for (let i = 0; i < 16; i++) {
			await yieldCooperative();
		}
		const elapsed = performance.now() - t0;
		expect(elapsed).toBeLessThan(100);
	});

	it('buildV1ReceiverGeometryCooperative matches sync build byte-for-byte and records slices', async () => {
		const fixture = await mirrorScene();
		const opts = {
			scene: fixture.world.scene,
			partitionGeneration: 'ws5-parity-gen',
			coverageRevision: 'ws5-parity-cov',
			contactRevision: 'ws5-parity-cnt',
			patchSizeM: 0.5,
			cellSizeM: 0.25,
			maxLeaves: 8192,
		} as const;
		const sync = buildV1ReceiverGeometry(opts);
		expect(sync.ok).toBe(true);
		if (!sync.ok) return;

		const clock = createSliceClock({ softBudgetMs: 8, watchdogMs: 16 });
		const coop = await buildV1ReceiverGeometryCooperative(opts, clock);
		const stats = clock.stats();
		expect(coop.ok).toBe(true);
		if (!coop.ok) return;

		expect(coop.mesh.leafCount).toBe(sync.mesh.leafCount);
		expect(coop.mesh.leafIds).toEqual(sync.mesh.leafIds);
		expect(coop.mesh.faceLinks).toEqual(sync.mesh.faceLinks);
		expect(coop.mesh.components).toEqual(sync.mesh.components);
		expect(coop.mesh.neighbors).toEqual(sync.mesh.neighbors);
		expect(coop.mesh.areaErrorM2).toBe(sync.mesh.areaErrorM2);
		expect(coop.mesh.estimatedBytes).toBe(sync.mesh.estimatedBytes);
		expect(coop.leafPatchKeys).toEqual(sync.leafPatchKeys);
		expect(coop.accountedBytes).toBe(sync.accountedBytes);
		expect(coop.wrapperAccountedBytes).toBe(sync.wrapperAccountedBytes);
		expect(stats.yieldCount).toBeGreaterThan(0);
		// Parallel Vitest workers and shared CI runners can briefly preempt a single slice;
		// physical M2 AB/BA enforces the <=16 ms slice budget exclusively.
		expect(stats.longestUnitMs).toBeLessThanOrEqual(process.env.CI ? 100 : 50);
	});

	it('createReceiverMeshCooperative matches sync createReceiverMesh identically and yields across loops', async () => {
		const chart = { kind: 's1-chart' as const, chartId: 'chart-grid' };
		const specs: ReceiverLeafSpec[] = [];
		const cols = 24;
		const rows = 24;
		for (let j = 0; j < rows; j++) {
			for (let i = 0; i < cols; i++) {
				specs.push({
					leaf: {
						leafId: `c-${j.toString().padStart(2, '0')}-${i.toString().padStart(2, '0')}`,
						domainKey: 'dom-grid',
						occurrencePath: 'floor',
						meshRevision: 'm1',
						side: 'front',
						component: 'comp-0',
						chart,
						bounds: { uMin: i, uMax: i + 1, vMin: j, vMax: j + 1 },
						geometricAreaM2: 1,
						coveredAreaM2: 1,
						supportErrorM2: 0,
						coverageStatus: 'supported',
					},
					chartAreaScaleM2: 1,
				});
			}
		}
		const input = {
			partitionGeneration: 'p1',
			coverageRevision: 'c1',
			contactRevision: 'k1',
			cells: specs,
		};
		const sync = createReceiverMesh(input);
		expect(sync.ok).toBe(true);
		if (!sync.ok) return;

		// Force checkpoints every slice boundary so we verify cooperative slicing executes.
		const clock = createSliceClock({ softBudgetMs: 0, watchdogMs: 16 });
		const coop = await createReceiverMeshCooperative(input, clock);
		expect(coop.ok).toBe(true);
		if (!coop.ok) return;

		expect(coop.mesh.leafCount).toBe(sync.mesh.leafCount);
		expect(coop.mesh.faceLinks).toEqual(sync.mesh.faceLinks);
		expect(coop.mesh.components).toEqual(sync.mesh.components);
		expect(coop.mesh.neighbors).toEqual(sync.mesh.neighbors);
		expect(coop.mesh.estimatedBytes).toBe(sync.mesh.estimatedBytes);
		expect(clock.stats().yieldCount).toBeGreaterThan(0);
	});

	it('diffuse solveCooperative is bit-identical to synchronous solve', async () => {
		const n = 12;
		const rho = new Float64Array(n * 3).fill(0.5);
		const h0 = new Float64Array(n * 3);
		for (let i = 0; i < n; i++) {
			h0[i * 3] = 0.2 + (i % 5) * 0.05;
			h0[i * 3 + 1] = 0.15 + (i % 3) * 0.07;
			h0[i * 3 + 2] = 0.1 + (i % 4) * 0.04;
		}
		const rowPtr = new Int32Array(n + 1);
		const col = new Int32Array(n * 2);
		const value = new Float64Array(n * 2);
		for (let i = 0; i < n; i++) {
			rowPtr[i] = i * 2;
			col[i * 2] = (i + n - 1) % n;
			col[i * 2 + 1] = (i + 1) % n;
			value[i * 2] = 0.25;
			value[i * 2 + 1] = 0.25;
		}
		rowPtr[n] = n * 2;
		const op = {
			n,
			area: new Float64Array(n).fill(1),
			rowPtr,
			col,
			value,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
		} as any;
		const options = { tolerance: 1e-8, maxSweeps: 20, solver: 'sweep' as const };
		const sync = solveDiffuse(op, rho, h0, null, options);
		let yields = 0;
		// A solve keeps its weight with the operator, so each cooperative run gets an unsolved copy.
		const coop = await solveCooperative({ ...op }, rho, h0, null, options, async () => {
			yields += 1;
			await yieldCooperative();
		});
		expect(coop.sweeps).toBe(sync.sweeps);
		expect(coop.residual).toBe(sync.residual);
		expect(Array.from(coop.x)).toEqual(Array.from(sync.x));
		// The weight alone costs many operator products, so it must pause between them too.
		expect(yields).toBeGreaterThan(32);

		const cg = { ...options, maxSweeps: 60, solver: 'cg' as const };
		const syncCg = solveDiffuse(op, rho, h0, null, cg);
		const beforeCg = yields;
		const coopCg = await solveCooperative({ ...op }, rho, h0, null, cg, async () => {
			yields += 1;
		});
		expect(Array.from(coopCg.x)).toEqual(Array.from(syncCg.x));
		expect(coopCg.sweeps).toBe(syncCg.sweeps);
		// Every conjugate-gradient iteration offers a pause of its own.
		expect(yields - beforeCg).toBeGreaterThanOrEqual(32 + syncCg.sweeps);

		// Solving the same operator again reuses the weight: fewer pauses, the same answer.
		const beforeReuse = yields;
		const reused = await solveCooperative(op, rho, h0, null, cg, async () => {
			yields += 1;
		});
		expect(Array.from(reused.x)).toEqual(Array.from(syncCg.x));
		expect(reused.bound).toBe(syncCg.bound);
		expect(yields - beforeReuse).toBeLessThan(32);
	});

	it.each([
		['one colour', false],
		['coloured chords', true],
	])('assembles the exchange operator in short steps (%s)', (_, chromatic) => {
		const n = 160;
		const cast = 256;
		const rows = Array.from({ length: n }, (_row, i) => ({
			...emptyRow(`p${i}`),
			cast,
			accepted: cast,
			target: Int32Array.from({ length: cast }, (_t, k) =>
				k % 7 === 0 ? -1 : (i + 1 + ((k * 13) % (n - 1))) % n,
			),
			weight: new Float32Array(cast).fill(1),
			chord: new Uint8Array(cast).fill(chromatic ? 1 : 0),
			transmission: Float32Array.from({ length: cast * 3 }, (_c, k) => 0.5 + (k % 3) * 0.2),
		}));
		const set = {
			patches: Array.from({ length: n }, (_p, i) => ({ area: 1 + (i % 4) * 0.25 })),
		} as unknown as Parameters<typeof operatorSteps>[0];
		const steps = operatorSteps(set, rows, 1);
		let pauses = 0;
		let step = steps.next();
		while (!step.done) {
			pauses += 1;
			step = steps.next();
		}
		const whole = buildOperator(set, rows, 1);
		expect(step.value).toEqual(whole);
		expect(Boolean(whole.valueRgb)).toBe(chromatic);
		// Counting alone reads n × cast entries, at most 4,096 of them between two pauses.
		expect(pauses).toBeGreaterThan((n * cast) / 4096);
		for (let i = 0; i < n; i++)
			for (let e = whole.rowPtr[i]!; e < whole.rowPtr[i + 1]!; e++) {
				const j = whole.col[e]!;
				let back = -1;
				for (let k = whole.rowPtr[j]!; k < whole.rowPtr[j + 1]!; k++)
					if (whole.col[k] === i) back = k;
				expect(whole.area[i]! * whole.value[e]!).toBeCloseTo(
					whole.area[j]! * whole.value[back]!,
					10,
				);
			}
	});

	it('cooperative reconstruction & RHS match sync output and abort promptly', async () => {
		const fixture = await mirrorScene();
		const settled = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		expect(settled.status).toBe('published');
		const closure = fixture.host.closure(fixture.epoch(), fixture.sources.key);
		expect(closure).not.toBeNull();

		const geom = buildV1ReceiverGeometry({
			scene: fixture.world.scene,
			partitionGeneration: 'ws5-rhs-gen',
			coverageRevision: 'ws5-rhs-cov',
			contactRevision: 'ws5-rhs-cnt',
			patchSizeM: 0.5,
			cellSizeM: 0.25,
			maxLeaves: 8192,
		});
		expect(geom.ok).toBe(true);
		if (!geom.ok) return;

		const leaves = geom.mesh.cells.filter((c) => c.isLeaf);
		const cellsRaw: Record<string, RawReceiverField['cells'][string]> = {};
		const roots = 128;
		for (let i = 0; i < leaves.length; i++) {
			const cell = leaves[i]!;
			const val = 0.05 + (i % 7) * 0.02;
			const density = [val, val * 0.9, val * 0.8];
			const flux = density.map((d) => d * roots * cell.coveredAreaM2);
			cellsRaw[cell.cellId] = {
				cellId: cell.cellId,
				supportLeafId: cell.measureLeafId,
				coveredAreaM2: cell.coveredAreaM2,
				perSource: {
					s0: {
						sourceId: 's0',
						roots,
						fluxBase: flux,
						densityBase: density,
						collapsedFraction: 0,
						inheritedCount: 0,
					},
				},
			};
		}
		const rawField: RawReceiverField = {
			contract: 'g4-raw-receiver-field/v1',
			generation: 1,
			status: 'measured',
			basisKey: 'basis-ws5',
			dimension: 3,
			channelSignedness: [false, false, false],
			channelUnits: ['W', 'W', 'W'],
			sources: {
				s0: { sourceId: 's0', baseGain: 1, roots, misses: 0 },
			},
			cells: cellsRaw,
			omittedMassBound: 0,
		};
		const reconInput = {
			mesh: geom.mesh,
			rawField,
			gains: { s0: 1 },
			method: 'neumann-diffusion' as const,
		};
		const syncRecon = buildDeferredReconstructionField(reconInput);
		expect(syncRecon.ok).toBe(true);
		if (!syncRecon.ok) return;

		const clock = createSliceClock({ softBudgetMs: 8, watchdogMs: 16 });
		const coopRecon = await buildDeferredReconstructionFieldCooperative(reconInput, clock);
		expect(coopRecon.ok).toBe(true);
		if (!coopRecon.ok) return;

		expect(coopRecon.field.cellIds).toEqual(syncRecon.field.cellIds);
		for (const id of syncRecon.field.cellIds) {
			const sv = syncRecon.field.cells[id]!.combinedValues;
			const cv = coopRecon.field.cells[id]!.combinedValues;
			for (let c = 0; c < 3; c++) {
				expect(Math.abs(cv[c]! - sv[c]!)).toBeLessThanOrEqual(1e-12);
			}
		}

		// Cancel test on reconstruction
		let reconStops = 0;
		const cancelStart = performance.now();
		const cancelledRecon = await buildDeferredReconstructionFieldCooperative(
			reconInput,
			createSliceClock({ softBudgetMs: 0, watchdogMs: 16 }),
			() => {
				reconStops += 1;
				return reconStops >= 2;
			},
		);
		expect(cancelledRecon.ok).toBe(false);
		if (!cancelledRecon.ok) expect(cancelledRecon.reason).toBe('cancelled');
		expect(performance.now() - cancelStart).toBeLessThanOrEqual(50);

		// Cancel test on RHS
		const identity = {
			snapshotKey: 'snap-ws5',
			partitionGeneration: 'ws5-rhs-gen',
			coverageRevision: 'ws5-rhs-cov',
			contactRevision: 'ws5-rhs-cnt',
			basisKey: 'basis-ws5',
		};
		const set = fixture.host.patches(fixture.epoch(), fixture.sources.key);
		expect(set).not.toBeNull();
		const reflectanceByDrawable = new Map(fixture.causticJob().reflectance);
		const reflectance = new Map<string, { rho: [number, number, number] }>();
		for (const occurrence of fixture.world.scene.occurrences.values())
			for (const material of occurrence.materials) {
				const entry = material?.drawableId ? reflectanceByDrawable.get(material.drawableId) : null;
				if (material && entry)
					reflectance.set(material.id, { rho: [...entry.rho] as [number, number, number] });
			}
		const rhsInput = {
			mesh: geom.mesh,
			field: syncRecon.field,
			set: set!,
			bindings: geom.patchBindings,
			reflectance,
			identity,
			expected: identity,
		};
		const syncRhs = buildCausticQOnlyRhs(rhsInput);
		expect(syncRhs.ok).toBe(true);
		if (!syncRhs.ok) return;

		const rhsClock = createSliceClock({ softBudgetMs: 0, watchdogMs: 16 });
		const coopRhs = await buildCausticQOnlyRhsCooperative(rhsInput, rhsClock);
		expect(coopRhs.ok).toBe(true);
		if (!coopRhs.ok) return;
		expect(Array.from(coopRhs.rhs)).toEqual(Array.from(syncRhs.rhs));
		expect(Array.from(coopRhs.incident)).toEqual(Array.from(syncRhs.incident));
		expect(Array.from(coopRhs.naiveProduct)).toEqual(Array.from(syncRhs.naiveProduct));
		expect(Array.from(coopRhs.restrictionDifference)).toEqual(
			Array.from(syncRhs.restrictionDifference),
		);

		let rhsStops = 0;
		const rhsCancelStart = performance.now();
		const cancelledRhs = await buildCausticQOnlyRhsCooperative(
			rhsInput,
			createSliceClock({ softBudgetMs: 0, watchdogMs: 16 }),
			() => {
				rhsStops += 1;
				return rhsStops >= 2;
			},
		);
		expect(cancelledRhs.ok).toBe(false);
		if (!cancelledRhs.ok) expect(cancelledRhs.reason).toBe('cancelled');
		expect(performance.now() - rhsCancelStart).toBeLessThanOrEqual(50);
	});

	it('produceCaustic emits sliceTelemetry with bounded units and cancels promptly', async () => {
		const fixture = await mirrorScene();
		const settled = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		expect(settled.status).toBe('published');

		const outcome = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			2,
			fixture.epoch(),
			fixture.causticJob({ replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 }),
			() => false,
		);
		expect(outcome.status).toBe('published');
		if (outcome.status !== 'published') return;
		expect(outcome.report.sliceTelemetry).toBeDefined();
		expect(outcome.report.sliceTelemetry!.yieldCount).toBeGreaterThan(0);

		let cancelled = false;
		let cancelRequestedAt = 0;
		const cancelOutcome = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			3,
			fixture.epoch(),
			fixture.causticJob({ replicates: 2, rootsPerReplicate: 256, cellSizeM: 0.25 }),
			() => cancelled,
			{
				onPhase: (phase) => {
					if (phase === 'forward' && !cancelled) {
						cancelled = true;
						cancelRequestedAt = performance.now();
					}
				},
			},
		);
		expect(cancelOutcome.status).toBe('cancelled');
		expect(performance.now() - cancelRequestedAt).toBeLessThanOrEqual(50);
	});

	it('diffuse waitUntilIdle resolves immediately when idle and aborts cleanly', async () => {
		const fixture = await mirrorScene();
		const host = fixture.host;
		const idleStart = performance.now();
		await host.waitUntilIdle();
		expect(performance.now() - idleStart).toBeLessThan(20);

		const abortStart = performance.now();
		await host.waitUntilIdle(() => true);
		expect(performance.now() - abortStart).toBeLessThan(20);
		expect(typeof createDiffuseHost).toBe('function');
	});

	it('SliceClock counts consecutive phases in one task as one slice, and finish flushes', () => {
		let t = 0;
		const clock = createSliceClock({ softBudgetMs: 8, watchdogMs: 16, now: () => t });
		t = 5;
		clock.beginUnit('next'); // same task: only relabels, so nothing is hidden between phases
		t = 12;
		clock.endUnit(); // records [0..12] = 12 ms unit
		t = 30; // idle gap (e.g. await yieldTask) must NOT be charged while inactive
		clock.beginUnit(); // starts new unit at t=30
		t = 34;
		const final = clock.finish(); // flushes [30..34] = 4 ms unit
		expect(final.sliceCount).toBe(2);
		expect(final.longestUnitMs).toBe(12);
		expect(final.totalWorkMs).toBe(16);
		expect(final.watchdogBreaches).toBe(0);
	});

	it('SliceClock carries an earlier stage of the same job into its own totals', () => {
		let t = 0;
		const design = createSliceClock({ softBudgetMs: 8, watchdogMs: 16, now: () => t });
		t = 20;
		const first = design.finish();
		const production = createSliceClock({
			softBudgetMs: 8,
			watchdogMs: 16,
			now: () => t,
			resume: first,
		});
		t = 25;
		const total = production.finish();
		expect(total).toMatchObject({
			sliceCount: 2,
			longestUnitMs: 20,
			watchdogBreaches: 1,
			totalWorkMs: 25,
		});
		expect(total.breaches).toHaveLength(1);
	});
});
