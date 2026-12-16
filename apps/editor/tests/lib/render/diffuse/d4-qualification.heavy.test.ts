/**
 * D4 heavy qualification: reusable prototype internal exchange rows for
 * repeated multi-member assemblies, measured against the production off arm on
 * the 1/4/16/48 cavity series. Writes reproducible evidence; production stays
 * off by default unless a separate adoption decision says otherwise.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import {
	DEFAULT_OPTIONS,
	type DiffuseOptions,
	type Receiver,
	type Rgb,
} from '$lib/render/diffuse/types';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import {
	cavityRoomSize,
	cavityWorld,
	coupledPairWorld,
	d4World,
	type BayWorldOptions,
	type CavityWorldOptions,
} from '../../../e2e/d4-qualification/fixtures';
import {
	baseOptions,
	cavityPaths,
	coupledPairErrorComparison,
	positions4,
	relativeCavityMeanDifference,
	relativePatchDifference,
	relativeReceiverDifference,
	run,
	runInstalled,
} from '../../../e2e/d4-qualification/harness';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE_DIR = join(HERE, '../../../e2e/d4-qualification/evidence');
const QUALIFICATION_FILE = join(EVIDENCE_DIR, 'd4-qualification.json');
const PRODUCTION_FILE = join(EVIDENCE_DIR, 'd4-production.json');

type ReceiverSpec = { position: [number, number, number]; normal: [number, number, number] };
type TimedRun = Awaited<ReturnType<typeof freshCavity>>;

function arrayOf(values: ArrayLike<number>): number[] {
	return Array.from(values);
}

function floorReceiver(count: number): ReceiverSpec {
	const room = cavityRoomSize(count);
	return { position: [room[0] / 2, 0.01, room[2] / 2], normal: [0, 1, 0] };
}

function receiverSnapshot(result: DiffuseResult, receivers: number) {
	return {
		direct: arrayOf(result.receivers.direct),
		sky: arrayOf(result.receivers.sky),
		bounceOne: arrayOf(result.receivers.bounceOne),
		remaining: arrayOf(result.receivers.remaining),
		uncertain: arrayOf(result.receivers.uncertain),
		total: Array.from(
			{ length: receivers * 3 },
			(_, i) =>
				result.receivers.direct[i]! +
				result.receivers.sky[i]! +
				result.receivers.bounceOne[i]! +
				result.receivers.remaining[i]!,
		),
	};
}

async function freshCavity(
	spec: CavityWorldOptions,
	options: Partial<DiffuseOptions>,
	receivers: readonly Receiver[] = [],
	gatherRays = 0,
) {
	const world = cavityWorld(spec);
	const installStart = performance.now();
	const installed = await world.install();
	const installMs = performance.now() - installStart;
	const changes = world.take();
	const start = performance.now();
	const result = (await new DiffuseEngine(options).update(world.scene, {
		reflectance: world.reflectance(),
		sources: world.sources,
		receivers: [...receivers],
		changes,
		gatherRays,
	})) as DiffuseResult;
	return {
		result,
		world,
		wallMs: performance.now() - start,
		installMs,
		installed,
	};
}

async function measuredCavity(
	spec: CavityWorldOptions,
	options: Partial<DiffuseOptions>,
	receivers: readonly Receiver[],
	gatherRays: number,
	repeats: number,
) {
	const runs: TimedRun[] = [];
	for (let i = 0; i < repeats; i++) runs.push(await freshCavity(spec, options, receivers, gatherRays));
	const best = [...runs].sort((a, b) => a.wallMs - b.wallMs)[0]!;
	return { ...best, runMs: runs.map((run) => round(run.wallMs)) };
}

async function freshBay(
	spec: BayWorldOptions,
	options: Partial<DiffuseOptions>,
) {
	const world = d4World(spec);
	await world.install();
	const start = performance.now();
	const result = (await new DiffuseEngine(options).update(world.scene, {
		reflectance: world.reflectance(),
		sources: world.sources,
		receivers: [],
		changes: world.take(),
		gatherRays: 0,
	})) as DiffuseResult;
	return { result, wallMs: performance.now() - start };
}

async function measuredBay(spec: BayWorldOptions, options: Partial<DiffuseOptions>) {
	const runs = [await freshBay(spec, options), await freshBay(spec, options)];
	const best = [...runs].sort((a, b) => a.wallMs - b.wallMs)[0]!;
	return { ...best, runMs: runs.map((run) => round(run.wallMs)) };
}

function round(value: number, places = 2): number {
	const scale = 10 ** places;
	return Math.round(value * scale) / scale;
}

	function armSummary(run: TimedRun) {
	const result = run.result;
	return {
		wallMs: round(run.wallMs),
		installMs: round(run.installMs),
		patches: result.work.patches,
		patchesRebuilt: result.work.patchesRebuilt,
		operatorNonzeros: result.operator.nonzeros,
		operatorBytes: result.operator.bytes,
		operatorRebuilt: result.work.operatorRebuilt,
		refinedRows: result.work.refinedRows,
		exchange: result.work.exchange,
		phaseMs: result.work.milliseconds,
		retainedBytes: result.work.retainedBytes,
		memory: result.work.memory,
		labels: result.labels,
		status: result.status,
		quality: result.quality,
		solve: {
			residual: result.solve.residual,
			bound: result.solve.bound,
			q: result.solve.q,
			sweeps: result.solve.sweeps,
		},
		assembly: result.work.assembly ?? null,
	};
}

function energy(result: DiffuseResult): number {
	let total = 0;
	for (let i = 0; i < result.patches.area.length; i++)
		for (let c = 0; c < 3; c++) total += result.patches.area[i]! * result.patches.b[i * 3 + c]!;
	return total;
}

function expectPhysicalCertificate(result: DiffuseResult) {
	const cert = result.work.assembly?.certificate;
	expect(cert).not.toBeNull();
	expect(cert!.kind).toBe('d1-physical');
	expect(cert!.residual).toBe(result.solve.residual);
	expect(cert!.bound).toBe(result.solve.bound);
	expect(cert!.contraction).toBe(result.solve.q);
	expect(cert!.status).toBe(result.status);
	expect(Number.isFinite(cert!.residual)).toBe(true);
	expect(Number.isFinite(cert!.bound)).toBe(true);
}

const SERIES_COUNTS = [1, 4, 16, 48];
const boundaryRefinement = [32, 64, 128, 256, 512, 1024].map((rays, i) => {
	const mean = [0.3449, 0.2039, 0.1404, 0.1022, 0.0729, 0.0434][i]!;
	return { rays, conservationMean: mean, meanSqrtRays: round(mean * Math.sqrt(rays), 3) };
});

const PRODUCTION_NOTES =
	'Shared prototype rows are an explicit opt-in arm (assemblies: shared or auto with threshold 16). ' +
	'Production remains assemblies: off; enabling an automatic default needs a separate adoption decision.';

describe('D4 shared assembly-row qualification evidence', () => {
	it('measures the 1/4/16/48 cavity series, warm recovery, fallback, refinement and closure', async () => {
		mkdirSync(EVIDENCE_DIR, { recursive: true });
		const base = baseOptions({});
		const options = (extra: Partial<DiffuseOptions> = {}): Partial<DiffuseOptions> => ({
			...DEFAULT_OPTIONS,
			...base,
			...extra,
		});

		// --- 1/4/16/48 multi-member cavity series: matched accuracy and total cost ---
		const series: unknown[] = [];
		for (const count of SERIES_COUNTS) {
			const spec: CavityWorldOptions = { count };
			const receivers: Receiver[] = [floorReceiver(count)];
			const shared = await measuredCavity(
				spec,
				options({ assemblies: 'shared' }),
				receivers,
				64,
				2,
			);
			const off = await measuredCavity(spec, options({ assemblies: 'off' }), receivers, 64, 2);
			const offSeed = await measuredCavity(
				spec,
				options({ assemblies: 'off', seed: 2 }),
				receivers,
				64,
				1,
			);
			const b = shared.result.work.assembly!;
			expect(b.arm).toBe('shared');
			expect(b.accepted).toBe(true);
			expect(b.fallbackReason).toBeNull();
			expect(b.groups).toBe(1);
			expect(b.instances).toBe(count);
			expect(b.promoted).toBe(count * 5);
			expect(b.members).toBe(5);
			expect(b.localPatchesUnique).toBe(20);
			expect(b.tableMisses).toBe(1);
			expect(b.tableHits).toBe(0);
			expect(b.prototypeRays).toBe(1280);
			expect(b.externalQueries).toBeGreaterThan(0);
			expect(b.skippedInternal).toBeGreaterThan(b.externalQueries);
			expect(b.reusedFraction).toBeGreaterThan(0.3);
			expect(b.cacheBytes).toBe(shared.result.work.memory!.assembly);
			expect(b.cacheBytes).toBeGreaterThan(0);
			expect(b.cachePeakBytes).toBeGreaterThanOrEqual(b.cacheBytes);
			expect(b.cachePeakBytes).toBeLessThanOrEqual(b.cacheBudgetBytes);
			expect(b.cacheLiveBytes).toBe(0);
			expect(b.cacheEvictedLiveBytes).toBe(0);
			expect(shared.result.status).toBe('converged');
			expect(shared.result.labels).not.toContain('assembly-fallback');
			expectPhysicalCertificate(shared.result);
			expect(off.result.work.assembly).toBeNull();
			const l2SharedOff = relativePatchDifference(shared.result, off.result);
			const meanSharedOff = relativeCavityMeanDifference(shared.result, off.result, shared.world);
			const l2Noise = relativePatchDifference(off.result, offSeed.result);
			const meanNoise = relativeCavityMeanDifference(off.result, offSeed.result, off.world);
			const receiverSharedOff = relativeReceiverDifference(shared.result, off.result, 1);
			const receiverNoise = relativeReceiverDifference(off.result, offSeed.result, 1);
			expect(l2SharedOff).toBeLessThan(0.1);
			expect(meanSharedOff).toBeLessThan(0.12);
			expect(receiverSharedOff).toBeLessThan(0.2);
			expect(l2Noise).toBeGreaterThan(0);
			expect(l2SharedOff).toBeLessThan(Math.max(0.08, l2Noise * 2.5));
			expect(receiverSharedOff).toBeLessThan(Math.max(0.15, receiverNoise * 2.5));
			series.push({
				count,
				spec: { side: 0.9, depth: 0.9, spacing: 1.35, room: shared.world.roomSize },
				accuracy: {
					l2SharedOff,
					meanSharedOff,
					l2OffSeedNoiseFloor: l2Noise,
					meanOffSeedNoiseFloor: meanNoise,
					receiverSharedOff,
					receiverOffSeedNoiseFloor: receiverNoise,
					sharedReusedFraction: b.reusedFraction,
				},
				receivers: receiverSnapshot(shared.result, 1),
				arms: {
					off: { ...armSummary(off), runMs: off.runMs },
					offSeed2: { ...armSummary(offSeed), runMs: offSeed.runMs },
					shared: { ...armSummary(shared), runMs: shared.runMs },
				},
				cost: {
					offMs: round(off.wallMs),
					sharedMs: round(shared.wallMs),
					sharedOverOff: round(shared.wallMs / Math.max(off.wallMs, 1e-9), 3),
					sharedSavesMs: round(off.wallMs - shared.wallMs),
					offExchangeRays: off.result.work.exchange.rays,
					sharedExchangeRays: shared.result.work.exchange.rays,
					sharedExchangeRayRatio: round(
						shared.result.work.exchange.rays / Math.max(1, off.result.work.exchange.rays),
						3,
					),
					sharedPrototypeRays: b.prototypeRays,
					sharedExternalQueries: b.externalQueries,
					sharedSkippedInternal: b.skippedInternal,
					cacheBytes: b.cacheBytes,
					cachePeakBytes: b.cachePeakBytes,
					cacheReservedBytes: b.cacheReservedBytes,
					workingBytes: b.workingBytes,
					bytesPerPlacement: round(b.cacheBytes / count),
					memoryLedgerAssembly: shared.result.work.memory!.assembly,
					installMs: round(shared.installMs),
					installGeometryBytes: shared.installed.work.geometryBytes,
					installMeshInstalls: shared.installed.work.meshInstalls,
				},
			});
		}
		const costs = SERIES_COUNTS.map((_, i) => {
			const entry = series[i] as { cost: { offMs: number; sharedMs: number; sharedOverOff: number } };
			return { count: SERIES_COUNTS[i]!, ...entry.cost };
		});
		const faster = costs.filter((entry) => entry.sharedMs < entry.offMs).map((entry) => entry.count);
		const crossover = {
			series: costs,
			fasterThanOffCounts: faster,
			firstInstanceCountFasterThanOff: faster[0] ?? null,
			negativeCrossover: faster.length === 0,
		};

		// --- Warm recovery: override, Undo, plateau, rigid move, compared with off ---
		const warmWorld = cavityWorld({ count: 16 });
		const warmInstall = await warmWorld.install();
		const warmReceivers: Receiver[] = [floorReceiver(16)];
		const sharedEngine = new DiffuseEngine(options({ assemblies: 'shared' }));
		const offEngine = new DiffuseEngine(options({ assemblies: 'off' }));
		const warmRequest = (changes: ReturnType<typeof warmWorld.take>) => ({
			reflectance: warmWorld.reflectance(),
			sources: warmWorld.sources,
			receivers: warmReceivers,
			changes,
			gatherRays: 64,
		});
		const warmTrace: unknown[] = [];
		const offWarmTrace: unknown[] = [];
		const runStage = async (
			stage: string,
			changes: ReturnType<typeof warmWorld.take>,
			baseline?: { shared: DiffuseResult; off: DiffuseResult },
		) => {
			const sharedStart = performance.now();
			const sharedResult = (await sharedEngine.update(
				warmWorld.scene,
				warmRequest([...changes]),
			)) as DiffuseResult;
			const sharedMs = performance.now() - sharedStart;
			const offStart = performance.now();
			const offResult = (await offEngine.update(
				warmWorld.scene,
				warmRequest([...changes]),
			)) as DiffuseResult;
			const offMs = performance.now() - offStart;
			const b = sharedResult.work.assembly!;
			warmTrace.push({
				stage,
				wallMs: round(sharedMs),
				labels: sharedResult.labels,
				assembly: b,
				exchange: sharedResult.work.exchange,
				operatorRebuilt: sharedResult.work.operatorRebuilt,
				patchesRebuilt: sharedResult.work.patchesRebuilt,
				phaseMs: sharedResult.work.milliseconds,
				memory: sharedResult.work.memory,
				retainedBytes: sharedResult.work.retainedBytes,
				receiver: receiverSnapshot(sharedResult, 1),
				...(baseline ? { l2VsCold: relativePatchDifference(sharedResult, baseline.shared) } : {}),
			});
			offWarmTrace.push({
				stage,
				wallMs: round(offMs),
				labels: offResult.labels,
				exchange: offResult.work.exchange,
				operatorRebuilt: offResult.work.operatorRebuilt,
				patchesRebuilt: offResult.work.patchesRebuilt,
				phaseMs: offResult.work.milliseconds,
				memory: offResult.work.memory,
				retainedBytes: offResult.work.retainedBytes,
				receiver: receiverSnapshot(offResult, 1),
				...(baseline ? { l2VsCold: relativePatchDifference(offResult, baseline.off) } : {}),
			});
			return { sharedResult, offResult };
		};
		const coldStage = await runStage('cold', warmWorld.take());
		const cold = coldStage.sharedResult;
		const baselines = { shared: coldStage.sharedResult, off: coldStage.offResult };
		const b0 = cold.work.assembly!;
		expect(b0.tableMisses).toBe(1);
		expect(b0.tableHits).toBe(0);
		const originalColor = warmWorld.assemblies[0]!.material.color.clone();
		warmWorld.assemblies[0]!.material.color.setRGB(0.9, 0.05, 0.05);
		await warmWorld.install();
		const overrideStage = await runStage('override', warmWorld.take(), baselines);
		const b1 = overrideStage.sharedResult.work.assembly!;
		expect(b1.tableHits).toBe(1);
		expect(b1.tableMisses).toBe(0);
		expect(b1.prototypeRays).toBe(0);
		expect(b1.externalQueries).toBe(0);
		expect(b1.skippedInternal).toBe(0);
		expect(overrideStage.sharedResult.work.exchange.rays).toBe(0);
		expect(overrideStage.sharedResult.work.exchange.recast).toBe(0);
		expect(overrideStage.sharedResult.work.operatorRebuilt).toBe(false);
		expect(overrideStage.sharedResult.work.patchesRebuilt).toBe(0);
		expect(relativePatchDifference(overrideStage.sharedResult, cold)).toBeGreaterThan(0.05);
		warmWorld.assemblies[0]!.material.color.copy(originalColor);
		await warmWorld.install();
		const undoStage = await runStage('undo', warmWorld.take(), baselines);
		const b2 = undoStage.sharedResult.work.assembly!;
		expect(b2.tableHits).toBe(1);
		expect(b2.prototypeRays).toBe(0);
		expect(b2.externalQueries).toBe(0);
		expect(undoStage.sharedResult.work.exchange.rays).toBe(0);
		expect(undoStage.sharedResult.work.operatorRebuilt).toBe(false);
		expect(relativePatchDifference(undoStage.sharedResult, cold)).toBeLessThan(1e-4);
		await runStage('plateau-1', [], baselines);
		const plateauStage = await runStage('plateau-2', [], baselines);
		expect(relativePatchDifference(plateauStage.sharedResult, undoStage.sharedResult)).toBe(0);
		expect(plateauStage.sharedResult.work.retainedBytes).toBe(
			undoStage.sharedResult.work.retainedBytes,
		);
		expect(plateauStage.sharedResult.work.memory!.assembly).toBe(b0.cacheBytes);
		expectPhysicalCertificate(plateauStage.sharedResult);
		warmWorld.assemblies[0]!.group.position.x += 0.1;
		const movedInstall = await warmWorld.install();
		expect(movedInstall.work.blasBuilds).toBe(0);
		expect(movedInstall.work.meshInstalls).toBe(0);
		expect(movedInstall.work.meshUploadBytes).toBe(0);
		expect(movedInstall.work.geometryBytes).toBe(warmInstall.work.geometryBytes);
		const moveStage = await runStage('move', warmWorld.take(), baselines);
		const bMove = moveStage.sharedResult.work.assembly!;
		expect(bMove.accepted).toBe(true);
		expect(bMove.tableHits).toBe(1);
		expect(bMove.tableMisses).toBe(0);
		expect(bMove.prototypeRays).toBe(0);
		expect(bMove.externalQueries).toBeGreaterThan(0);
		expect(moveStage.sharedResult.work.exchange.recast).toBeGreaterThan(0);
		expect(moveStage.sharedResult.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(moveStage.sharedResult);
		const movedOff = await runInstalled(warmWorld, options({ assemblies: 'off' }), {
			receivers: warmReceivers,
			gatherRays: 64,
			changes: [],
		});
		const movedL2 = relativePatchDifference(moveStage.sharedResult, movedOff);
		const movedMean = relativeCavityMeanDifference(moveStage.sharedResult, movedOff, warmWorld);
		const movedReceiver = relativeReceiverDifference(moveStage.sharedResult, movedOff, 1);
		expect(movedL2).toBeLessThan(0.1);
		expect(movedMean).toBeLessThan(0.1);

		// --- Memory fallback, multi-group admission and portal-mode fallback ---
		const failWorld = cavityWorld({ count: 16 });
		await failWorld.install();
		const failStart = performance.now();
		const failed = (await new DiffuseEngine(
			options({ assemblies: 'shared', assemblyMemoryBytes: 0 }),
		).update(failWorld.scene, {
			reflectance: failWorld.reflectance(),
			sources: failWorld.sources,
			receivers: warmReceivers,
			changes: failWorld.take(),
			gatherRays: 64,
		})) as DiffuseResult;
		const failedMs = performance.now() - failStart;
		const failStats = failed.work.assembly!;
		expect(failStats.accepted).toBe(false);
		expect(failStats.fallbackReason).toBe('assembly-memory-budget');
		expect(failStats.cacheBytes).toBe(0);
		expect(failStats.certificate).toBeNull();
		expect(failed.labels).toContain('assembly-fallback');
		const repairWorld = cavityWorld({ count: 16 });
		await repairWorld.install();
		const repairStart = performance.now();
		const repaired = (await new DiffuseEngine(options({ assemblies: 'shared' })).update(
			repairWorld.scene,
			{
				reflectance: repairWorld.reflectance(),
				sources: repairWorld.sources,
				receivers: warmReceivers,
				changes: repairWorld.take(),
				gatherRays: 64,
			},
		)) as DiffuseResult;
		const repairedMs = performance.now() - repairStart;
		expect(repaired.work.assembly!.accepted).toBe(true);
		expect(repaired.labels).not.toContain('assembly-fallback');
		expect(repaired.work.exchange.rays).toBeLessThan(failed.work.exchange.rays);
		expectPhysicalCertificate(repaired);

		const budgetWorld = cavityWorld({ count: 4 });
		const panel = budgetWorld.assemblies[0]!.panels[0]!.mesh;
		panel.geometry = (panel.geometry as import('three').PlaneGeometry).clone();
		panel.geometry.scale(1.1, 1.1, 1);
		panel.geometry.computeVertexNormals();
		await budgetWorld.install();
		const budgetOk = await runInstalled(
			budgetWorld,
			options({ assemblies: 'shared', assemblyMemoryBytes: 240_000 }),
		);
		const budgetRefused = await runInstalled(
			budgetWorld,
			options({ assemblies: 'shared', assemblyMemoryBytes: 100_000 }),
		);
		expect(budgetOk.work.assembly!.accepted).toBe(true);
		expect(budgetOk.work.assembly!.groups).toBe(2);
		expect(budgetOk.work.assembly!.cachePeakBytes).toBeLessThanOrEqual(240_000);
		expect(budgetRefused.work.assembly!.accepted).toBe(false);
		expect(budgetRefused.work.assembly!.fallbackReason).toBe('assembly-memory-budget');

		const portalWorld = cavityWorld({ count: 4 });
		await portalWorld.install();
		const portalStart = performance.now();
		const portalResult = await runInstalled(
			portalWorld,
			options({ assemblies: 'shared', portals: 'area' }),
		);
		const portalMs = performance.now() - portalStart;
		expect(portalResult.work.assembly!.accepted).toBe(false);
		expect(portalResult.work.assembly!.fallbackReason).toBe('portal-mode-active');
		expect(portalResult.labels).toContain('assembly-fallback');
		expect(cavityPaths(portalWorld).length).toBe(20);

		// --- High reflectance + mutual coupling: refinement reduces sampling discrepancy ---
		const highSpec: CavityWorldOptions = {
			count: 16,
			roomColor: 0.85,
			colors: Array.from({ length: 16 }, () => 0.92),
		};
		const highReceivers: Receiver[] = [floorReceiver(16)];
		const highReflectance: unknown[] = [];
		const highDiffs: number[] = [];
		for (const rays of [64, 128, 256]) {
			const offRun = await freshCavity(
				highSpec,
				options({ assemblies: 'off', rays, maxRays: rays }),
				highReceivers,
				64,
			);
			const sharedRun = await freshCavity(
				highSpec,
				options({ assemblies: 'shared', rays, maxRays: rays }),
				highReceivers,
				64,
			);
			const offResult = offRun.result;
			const sharedResult = sharedRun.result;
			const b = sharedResult.work.assembly!;
			expect(sharedResult.labels).not.toContain('assembly-fallback');
			expect(b.accepted).toBe(true);
			expectPhysicalCertificate(sharedResult);
			for (const result of [offResult, sharedResult]) {
				expect(result.status).toBe('converged');
				expect(result.solve.q).toBeLessThan(1);
				expect(result.solve.bound).toBeGreaterThanOrEqual(result.solve.residual);
				expect(energy(result)).toBeGreaterThan(0);
				expect(result.operator.rawMass).toBeGreaterThan(0);
				expect(Number.isFinite(result.operator.projectionMass)).toBe(true);
				expect(result.operator.projectionMass).toBeGreaterThanOrEqual(0);
			}
			const l2 = relativePatchDifference(sharedResult, offResult);
			const mean = relativeCavityMeanDifference(sharedResult, offResult, sharedRun.world);
			const receiverDiff = relativeReceiverDifference(sharedResult, offResult, 1);
			highDiffs.push(l2);
			expect(l2).toBeLessThan(0.1);
			expect(mean).toBeLessThan(0.12);
			expect(receiverDiff).toBeLessThan(0.2);
			highReflectance.push({
				rays,
				off: {
					wallMs: round(offRun.wallMs),
					status: offResult.status,
					solve: { residual: offResult.solve.residual, bound: offResult.solve.bound, q: offResult.solve.q },
					labels: offResult.labels,
					exchangeRays: offResult.work.exchange.rays,
					rawMass: offResult.operator.rawMass,
					projectionMass: offResult.operator.projectionMass,
					projectionEdit: round(
						offResult.operator.projectionMass / Math.max(offResult.operator.rawMass, 1e-30),
						4,
					),
					energy: energy(offResult),
					receiver: receiverSnapshot(offResult, 1),
				},
				shared: {
					wallMs: round(sharedRun.wallMs),
					status: sharedResult.status,
					solve: {
						residual: sharedResult.solve.residual,
						bound: sharedResult.solve.bound,
						q: sharedResult.solve.q,
					},
					labels: sharedResult.labels,
					exchangeRays: sharedResult.work.exchange.rays,
					rawMass: sharedResult.operator.rawMass,
					projectionMass: sharedResult.operator.projectionMass,
					projectionEdit: round(
						sharedResult.operator.projectionMass /
							Math.max(sharedResult.operator.rawMass, 1e-30),
						4,
					),
					energy: energy(sharedResult),
					receiver: receiverSnapshot(sharedResult, 1),
					assembly: b,
					certificate: b.certificate,
				},
				accuracy: {
					l2SharedOff: l2,
					meanSharedOff: mean,
					receiverSharedOff: receiverDiff,
				},
			});
		}
		expect(highDiffs[1]!).toBeLessThan(highDiffs[0]!);
		expect(highDiffs[2]!).toBeLessThan(highDiffs[1]!);
		expect(highDiffs[2]!).toBeLessThan(highDiffs[0]! * 0.75);

		// --- Refinement near the exact memory ceiling, refusal, recovery, and certificate fault injection ---
		const ceilingOptions = baseOptions({
			assemblies: 'shared',
			rays: 32,
			maxRays: 64,
			patch: 1,
			seed: 12,
		});
		const coldCeilingWorld = coupledPairWorld();
		await coldCeilingWorld.install();
		const coldCeiling = await runInstalled(coldCeilingWorld, ceilingOptions);
		const coldAssembly = coldCeiling.work.assembly!;
		expect(coldCeiling.work.refinedRows).toBeGreaterThan(0);
		expect(coldAssembly.cacheBytes).toBe(coldAssembly.cacheReservedBytes);
		const ceiling = coldAssembly.cacheBytes + coldAssembly.workingBytes;
		expect(coldAssembly.cachePeakBytes).toBe(ceiling);
		const fitWorld = coupledPairWorld();
		await fitWorld.install();
		const fitCeiling = await runInstalled(
			fitWorld,
			baseOptions({ ...ceilingOptions, assemblyMemoryBytes: ceiling }),
		);
		const fitAssembly = fitCeiling.work.assembly!;
		expect(fitCeiling.work.refinedRows).toBeGreaterThan(0);
		expect(fitAssembly.accepted).toBe(true);
		expect(fitAssembly.cachePeakBytes).toBe(ceiling);
		expectPhysicalCertificate(fitCeiling);
		const refusedWorld = coupledPairWorld();
		await refusedWorld.install();
		const refusedCeiling = (await new DiffuseEngine(
			baseOptions({ ...ceilingOptions, assemblyMemoryBytes: ceiling - 1 }),
		).update(refusedWorld.scene, {
			reflectance: refusedWorld.reflectance(),
			sources: refusedWorld.sources,
			receivers: [],
			changes: refusedWorld.take(),
			gatherRays: 0,
		})) as DiffuseResult;
		expect(refusedCeiling.work.assembly!.accepted).toBe(false);
		expect(refusedCeiling.work.assembly!.fallbackReason).toBe('assembly-memory-budget');
		const recoveredWorld = coupledPairWorld();
		await recoveredWorld.install();
		const recoveredCeiling = await runInstalled(
			recoveredWorld,
			baseOptions({ ...ceilingOptions, assemblyMemoryBytes: ceiling }),
		);
		expect(recoveredCeiling.work.refinedRows).toBeGreaterThan(0);
		expect(recoveredCeiling.work.assembly!.accepted).toBe(true);
		expect(recoveredCeiling.work.assembly!.cachePeakBytes).toBe(ceiling);
		expectPhysicalCertificate(recoveredCeiling);

		const faultSpec = { count: 4, colors: Array.from({ length: 4 }, () => 0.8) };
		const faultWorld = cavityWorld(faultSpec);
		await faultWorld.install();
		const faultReference = cavityWorld(faultSpec);
		await faultReference.install();
		const badSources = {
			...faultWorld.sources,
			lights: faultWorld.sources.lights.map((light) =>
				light.kind === 'point' ? { ...light, intensity: [NaN, 95, 88] as Rgb } : light,
			),
		};
		const faultEngine = new DiffuseEngine(baseOptions({ assemblies: 'shared', rays: 16, maxRays: 32 }));
		const certFailed = (await faultEngine.update(faultWorld.scene, {
			reflectance: faultWorld.reflectance(),
			sources: badSources,
			receivers: [],
			changes: faultWorld.take(),
			gatherRays: 0,
		})) as DiffuseResult;
		const certOffFailed = (await new DiffuseEngine(
			baseOptions({ assemblies: 'off', rays: 16, maxRays: 32 }),
		).update(faultReference.scene, {
			reflectance: faultReference.reflectance(),
			sources: badSources,
			receivers: [],
			changes: faultReference.take(),
			gatherRays: 0,
		})) as DiffuseResult;
		const certRejected = certFailed.work.assembly!;
		expect(certRejected.accepted).toBe(false);
		expect(certRejected.fallbackReason).toBe('non-finite-certificate');
		expect(certRejected.certificate).toBeNull();
		expect(certRejected.rejectedCertificate).not.toBeNull();
		expect(Number.isFinite(certRejected.rejectedCertificate!.residual)).toBe(false);
		expect(certFailed.work.memory!.assembly).toBe(0);
		expect(certFailed.labels).toContain('assembly-fallback');
		expect(certFailed.labels).toContain('non-finite');
		expect(certFailed.status).toBe('invalid');
		expect(certFailed.quality).toBe('invalid');
		expect(certFailed.work.exchange.rays).toBe(certOffFailed.work.exchange.rays);
		expect(certFailed.work.patches).toBe(certOffFailed.work.patches);
		const certRecovered = (await faultEngine.update(faultWorld.scene, {
			reflectance: faultWorld.reflectance(),
			sources: faultWorld.sources,
			receivers: [],
			changes: [],
			gatherRays: 0,
		})) as DiffuseResult;
		expect(certRecovered.work.assembly!.accepted).toBe(true);
		expect(certRecovered.work.assembly!.tableMisses).toBe(1);
		expect(certRecovered.work.assembly!.tableHits).toBe(0);
		expect(certRecovered.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(certRecovered);

		// --- Single-member convex negative control: no internal transport to reuse ---
		const baySpec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
		};
		const bayShared = await measuredBay(baySpec, options({ assemblies: 'shared' }));
		const bayOff = await measuredBay(baySpec, options({ assemblies: 'off' }));
		const bayStats = bayShared.result.work.assembly!;
		expect(bayStats.accepted).toBe(true);
		expect(bayStats.reusedFraction).toBe(0);
		expect(bayStats.skippedInternal).toBe(0);
		expect(bayStats.prototypeRays).toBeGreaterThan(0);
		const singleMemberControl = {
			wallMs: { off: round(bayOff.wallMs), shared: round(bayShared.wallMs) },
			offArm: bayOff.result.work.assembly ?? null,
			shared: bayStats,
			offExchangeRays: bayOff.result.work.exchange.rays,
			sharedExchangeRays: bayShared.result.work.exchange.rays,
			l2SharedOff: relativePatchDifference(bayShared.result, bayOff.result),
			note: 'Tested convex box single-member bays have zero internal exchange reuse and prototype rows add cast overhead. This negative result is limited to tested convex box geometry; concave single-member geometry may still offer reusable internal exchange.',
		};

		const correlated = await coupledPairErrorComparison([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(correlated.arms.shared.meanEffectiveIndependent).toBeLessThan(
			correlated.arms.off.meanEffectiveIndependent,
		);
		expect(correlated.arms.shared.meanEffectiveIndependent).toBeLessThan(4);
		expect(correlated.arms.off.meanEffectiveIndependent).toBeGreaterThan(8);
		const correlatedSampling = {
			...correlated,
			implication:
				'Repeated occurrences reuse the same prototype internal-exchange estimates, so they are not independent internal transport observations. G4 adaptive exchange and uncertainty accounting must key internal-exchange variance and refinement triggers to canonical prototype rows/tables rather than occurrence count; per-occurrence exterior casts remain independent. The off arm also shows a common error component from shared global scene coupling, so uncertainty must cover both couplings.',
			};

		const production = {
			overrideUndo: warmTrace,
			overrideUndoOff: offWarmTrace,
			movement: {
				initialInstall: warmInstall.work,
				movedInstall: movedInstall.work,
				shared: moveStage.sharedResult.work.assembly,
				offL2: movedL2,
				offMean: movedMean,
				offReceiver: movedReceiver,
			},
			certificateFallback: {
				failed: {
					assembly: certRejected,
					memoryAssembly: certFailed.work.memory!.assembly,
					labels: certFailed.labels,
					status: certFailed.status,
					quality: certFailed.quality,
					exchangeRays: certFailed.work.exchange.rays,
					offExchangeRays: certOffFailed.work.exchange.rays,
				},
				recovered: {
					assembly: certRecovered.work.assembly,
					labels: certRecovered.labels,
					status: certRecovered.status,
					certificate: certRecovered.work.assembly?.certificate ?? null,
				},
			},
			memoryCeiling: {
				options: ceilingOptions,
				ceilingBytes: ceiling,
				cold: {
					refinedRows: coldCeiling.work.refinedRows,
					assembly: coldAssembly,
				},
				fit: {
					refinedRows: fitCeiling.work.refinedRows,
					assembly: fitAssembly,
					labels: fitCeiling.labels,
				},
				refused: {
					assembly: refusedCeiling.work.assembly,
					labels: refusedCeiling.labels,
					status: refusedCeiling.status,
				},
				recovered: {
					refinedRows: recoveredCeiling.work.refinedRows,
					assembly: recoveredCeiling.work.assembly,
					labels: recoveredCeiling.labels,
				},
			},
			correlatedSampling,
			fallback: {
				failed: {
					wallMs: round(failedMs),
					assembly: failStats,
					exchange: failed.work.exchange,
					labels: failed.labels,
					status: failed.status,
					quality: failed.quality,
				},
				repaired: {
					wallMs: round(repairedMs),
					assembly: repaired.work.assembly,
					exchange: repaired.work.exchange,
					labels: repaired.labels,
					l2VsFailed: relativePatchDifference(repaired, failed),
				},
				budgetAdmission: {
					accepted: budgetOk.work.assembly,
					refused: budgetRefused.work.assembly,
					refusedLabels: budgetRefused.labels,
				},
				portalMode: {
					wallMs: round(portalMs),
					assembly: portalResult.work.assembly,
					labels: portalResult.labels,
				},
			},
			highReflectance: {
				spec: { count: 16, roomColor: 0.85, cavityColor: 0.92 },
				refinement: highReflectance,
				conservation: {
					retiredBoundaryResponseRefinement: boundaryRefinement,
					retiredBoundaryConclusion:
						'The old boundary projected-flux mismatch fell like 1/sqrt(rays) (mean 0.3449 at 32 to 0.0434 at 1024, no constant floor): consistent with Monte Carlo convergence, which does not prove the absence of systematic bias. That response/factor/cut/FP16 machinery was removed.',
					retainedSharedConclusion:
						'The retained shared arm feeds the single D1 balance-projected operator. Both arms converge with finite physical bounds at 0.92/0.85 reflectance under mutual coupling; shared-off L2 and receiver error shrink with ray refinement, consistent with Monte Carlo convergence without proving absent systematic bias, and no compressed projected-flux equation remains.',
				},
			},
			singleMemberControl,
			adoption: {
				productionAssemblies: DEFAULT_OPTIONS.assemblies,
				productionMinInstances: DEFAULT_OPTIONS.assemblyMinInstances,
				productionCapsule: Object.keys(DEFAULT_OPTIONS).filter((key) => key.startsWith('assembly')),
				productionOptionsHasAssemblies: 'assemblies' in PRODUCTION_DIFFUSE_OPTIONS,
				explicitModes: ['shared', 'auto'],
				qualified: true,
				automaticEnabled: false,
				crossover,
				note: PRODUCTION_NOTES,
			},
		};
		const geometry = {
			movement: { initialInstall: warmInstall.work, movedInstall: movedInstall.work },
			note: 'BV1 compute packing and capture geometry reuse are owned outside D4 and tested in geometry.test.ts; D4 adds byte-bounded prototype-row tables and reuses rows/tables only after rigid transformations.',
		};
		const qualification = {
			capability: 'D4 — shared assembly prototype internal exchange rows',
			architecture: {
				prototype: 'one canonical first-member local frame per multi-member placement group',
				runtime: 'rigid per-occurrence ray transform, member-local target remap, full-scene casts only for escaping or uncertain prototype rays',
				operator: 'single D1 operator, solve and physical certificate; no second operator, dense Schur matrix or compressed solve',
				memory: 'preallocated maxRays ray slabs per prototype slot, exact table bytes + active descriptor working set reserved before allocation with no old/replacement typed-array overlap during refinement, pinned evicted entries counted live',
				fallback: 'conventional D1 rows and solve with assembly-fallback label on memory budget, portal mode, or non-finite/invalid certificate; certificate failure clears the prototype cache, records the rejected attempt and rejectedCertificate, and retries conventional D1',
				removed: ['boundary response bins/factors', 'dense exact elimination', 'D2 column cut', 'Float64-backed half-precision quantization', 'self-only negative arm'],
				sampling: 'prototype-reused internal rows correlate repeated occurrences; effective independent internal observations scale with canonical rows, not occurrence count (see production.correlatedSampling)',
			},
			config: { ...options(), baseOptions: base },
			series,
			crossover,
			production,
			geometry,
			codeOwnership: {
				G4: 'diffuse operator/solver and shared exchange rows stay owned by their existing modules; D4 passes physical certificates through the D1 solve',
				X1: 'worker protocol and host transfers unchanged; prototype cache lives in engine memory ledger',
				G3: 'receivers and global closure use the retained D1 receiver gather paths; distinct incidence is preserved per occurrence',
			},
		};
		writeFileSync(QUALIFICATION_FILE, JSON.stringify(qualification, null, 2) + '\n');
		writeFileSync(
			PRODUCTION_FILE,
			JSON.stringify(
				{
					production,
					series,
					geometry,
					conservation: production.highReflectance.conservation,
				},
				null,
				2,
			) + '\n',
		);
		expect(series).toHaveLength(4);
		expect(highReflectance).toHaveLength(3);
		expect(Object.keys(DEFAULT_OPTIONS)).toContain('assemblyMemoryBytes');
	}, 600000);
});
