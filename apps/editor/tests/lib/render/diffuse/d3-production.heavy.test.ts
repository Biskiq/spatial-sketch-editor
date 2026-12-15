/**
 * D3 production-scale qualification on a larger multi-opening interior.
 *
 * Four matched arms isolate exchange guidance, gather guidance, and both on the
 * same scene, seed, ray budget and solver. The scene has four real openings, a
 * screen and two partitions. The test records numerical agreement, variance,
 * phase cost, the variance-times-cost extrapolation (not a directly measured
 * matched-error speedup), retained memory and an edit-recovery trace.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import type { DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import { uniformSky } from '../../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../../e2e/d1-qualification/world';
import { hallRoom, matte, panel } from '../../../e2e/d3-qualification/fixtures';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '../../../e2e/d3-qualification/evidence/d3-production.json');
const SEEDS = 4;
const RECEIVERS: Receiver[] = [
	{ position: [1.5, 1.2, 7.6], normal: [0, 0, -1] },
	{ position: [3.0, 1.2, 7.6], normal: [0, 0, -1] },
	{ position: [4.5, 1.2, 7.6], normal: [0, 0, -1] },
];
const SOURCES: DiffuseSources = { sky: uniformSky(1), lights: [], key: 'hall-sky' };

type Arm = { name: string; portals: 'off' | 'area'; exchange: boolean; gather: boolean };
const ARMS: Arm[] = [
	{ name: 'off', portals: 'off', exchange: false, gather: false },
	{ name: 'exchange', portals: 'area', exchange: true, gather: false },
	{ name: 'gather', portals: 'area', exchange: false, gather: true },
	{ name: 'both', portals: 'area', exchange: true, gather: true },
];

function mean(values: readonly number[]) {
	const average = values.reduce((sum, value) => sum + value, 0) / values.length;
	const variance =
		values.length > 1
			? values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1)
			: 0;
	return { mean: average, variance, error: Math.sqrt(variance / Math.max(1, values.length)) };
}

async function run(arm: Arm, seed: number) {
	const { root } = hallRoom(matte([0.55, 0.55, 0.55]));
	const world = opticalWorld([root]);
	await world.install();
	const engine = new DiffuseEngine({
		patch: 0.6,
		rays: 128,
		maxRays: 128,
		seed,
		portals: arm.portals,
		portalShare: PRODUCTION_DIFFUSE_OPTIONS.portalShare,
		skyShare: PRODUCTION_DIFFUSE_OPTIONS.skyShare,
		portalExchange: arm.exchange,
		portalGather: arm.gather,
	});
	const started = performance.now();
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources: SOURCES,
		receivers: RECEIVERS,
		changes: world.take(),
		gatherRays: 4096,
	});
	if (result === 'cancelled') throw new Error('cancelled');
	const elapsed = performance.now() - started;
	return { result, elapsed, world, engine };
}

describe('D3 production-scale qualification', () => {
	it('compares conventional and guided exchange, gather and solve on a larger hall', { timeout: 600_000 }, async () => {
		expect(PRODUCTION_DIFFUSE_OPTIONS.portals).toBe('auto');
		expect(PRODUCTION_DIFFUSE_OPTIONS.portalShare).toBe(0.5);
		expect(PRODUCTION_DIFFUSE_OPTIONS.skyShare).toBe(0);
		const evidence: Record<string, unknown> = {
			seeds: SEEDS,
			receivers: RECEIVERS.length,
			productionMixture: PRODUCTION_DIFFUSE_OPTIONS,
			productionJob: {
				options: PRODUCTION_DIFFUSE_OPTIONS,
				gatherRays: 0,
				receivers: 0,
				portalExchange: true,
				portalGather: true,
				exchangeRowsOnly: true,
			},
			qualifiedArm: 'exchange',
			arms: {},
		};
		const values = new Map<string, number[][]>();
		const times = new Map<string, number[]>();
		for (const arm of ARMS) {
			const totals: number[][] = RECEIVERS.map(() => []);
			const elapsed: number[] = [];
			const stats: unknown[] = [];
			for (let seed = 1; seed <= SEEDS; seed++) {
				const { result, elapsed: ms } = await run(arm, seed);
				elapsed.push(ms);
				RECEIVERS.forEach((_, r) => {
					const sky = result.receivers.sky[r * 3]!;
					const first = result.receivers.bounceOne[r * 3]!;
					const rest = result.receivers.remaining[r * 3]!;
					totals[r]!.push(sky + first + rest);
				});
				if (seed === 1)
					stats.push({
						portal: result.work.portal,
						milliseconds: result.work.milliseconds,
						retainedBytes: result.work.retainedBytes,
						operator: result.operator.nonzeros,
						labels: result.labels,
					});
			}
			values.set(arm.name, totals);
			times.set(arm.name, elapsed);
			evidence.arms = {
				...(evidence.arms as Record<string, unknown>),
				[arm.name]: {
					mean: totals.map((list) => mean(list)),
					elapsedMsMedian: [...elapsed].sort((a, b) => a - b)[Math.floor(elapsed.length / 2)],
					firstRun: stats[0],
				},
			};
		}
		const off = values.get('off')!;
		const both = values.get('both')!;
		const exchange = values.get('exchange')!;
		const offTime = times.get('off')!;
		const bothTime = times.get('both')!;
		const exchangeTime = times.get('exchange')!;
		let worst = 0;
		let varianceRatioSum = 0;
		for (let r = 0; r < RECEIVERS.length; r++) {
			const a = mean(off[r]!);
			const b = mean(both[r]!);
			const sigma = Math.sqrt(a.error ** 2 + b.error ** 2) + 1e-12;
			worst = Math.max(worst, Math.abs(a.mean - b.mean) / sigma);
			varianceRatioSum += a.variance > 0 ? b.variance / a.variance : 0;
			expect(Math.abs(a.mean - b.mean)).toBeLessThan(3 * sigma);
		}
		const varianceRatio = varianceRatioSum / RECEIVERS.length;
		const offMs = [...offTime].sort((a, b) => a - b)[Math.floor(offTime.length / 2)]!;
		const bothMs = [...bothTime].sort((a, b) => a - b)[Math.floor(bothTime.length / 2)]!;
		// At equal error, guided needs `varianceRatio` times the samples. The
		// extrapolated equal-error cost ratio includes the measured per-run time.
		const equalErrorCost = varianceRatio * (bothMs / offMs);
		// The production solveLevel job uses exchange guidance only (gatherRays
		// 0). Its matched arm is the exchange-only one, not `both`.
		let exchangeRatioSum = 0;
		let worstExchange = 0;
		for (let r = 0; r < RECEIVERS.length; r++) {
			const a = mean(off[r]!);
			const b = mean(exchange[r]!);
			const sigma = Math.sqrt(a.error ** 2 + b.error ** 2) + 1e-12;
			worstExchange = Math.max(worstExchange, Math.abs(a.mean - b.mean) / sigma);
			expect(Math.abs(a.mean - b.mean)).toBeLessThan(3 * sigma);
			exchangeRatioSum += a.variance > 0 ? b.variance / a.variance : 0;
		}
		const exchangeVarianceRatio = exchangeRatioSum / RECEIVERS.length;
		const exchangeMs = [...exchangeTime].sort((a, b) => a - b)[Math.floor(exchangeTime.length / 2)]!;
		// This is an extrapolation from the measured variance ratio and run-time
		// ratio at equal error; it is not a directly measured matched-error sweep.
		const extrapolatedExchangeCost = exchangeVarianceRatio * (exchangeMs / offMs);
		evidence.agreement = {
			worstSigma: worst,
			worstExchangeSigma: worstExchange,
			varianceRatio,
			extrapolatedEqualErrorCost: equalErrorCost,
			offMs,
			bothMs,
		};
		evidence.productionPath = {
			exchangeWorstSigma: worstExchange,
			exchangeWithin3Sigma: worstExchange < 3,
			exchangeVarianceRatio,
			extrapolatedEqualErrorCost: extrapolatedExchangeCost,
			exchangeMs,
			directMatchedErrorSpeedup: null,
		};
		mkdirSync(dirname(EVIDENCE), { recursive: true });
		writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 1));
		expect(worst).toBeLessThan(3);
		expect(worstExchange).toBeLessThan(3);
		expect(varianceRatio).toBeGreaterThan(0);
		expect(Number.isFinite(equalErrorCost)).toBe(true);
		expect(exchangeVarianceRatio).toBeGreaterThan(0);
		expect(extrapolatedExchangeCost).toBeLessThan(1);
	});

	it('recovers a moving partition and a source-only edit', { timeout: 300_000 }, async () => {
		const { root } = hallRoom(matte([0.55, 0.55, 0.55]));
		// A movable partition, real geometry and a real occlusion change.
		const partition = panel([4.4, 1.5, 6.6], [0, 0, 1], 2.2, 3, matte([0.55, 0.55, 0.55]));
		root.add(partition);
		const world = opticalWorld([root]);
		await world.install();
		const engine = new DiffuseEngine({
			patch: 0.6,
			rays: 128,
			maxRays: 128,
			seed: 9,
			portals: 'area',
			portalShare: PRODUCTION_DIFFUSE_OPTIONS.portalShare,
			skyShare: PRODUCTION_DIFFUSE_OPTIONS.skyShare,
		});
		const request = (sources: DiffuseSources) => ({
			reflectance: world.reflectance(),
			sources,
			receivers: RECEIVERS,
			changes: world.take(),
			gatherRays: 2048,
		});
		const cold = await engine.update(world.scene, request(SOURCES));
		if (cold === 'cancelled') throw new Error('cancelled');
		const sourceEdit = await engine.update(world.scene, request({ ...SOURCES, sky: uniformSky(2), key: 'hall-sky-2' }));
		if (sourceEdit === 'cancelled') throw new Error('cancelled');
		expect(sourceEdit.work.exchange.recast).toBe(0);
		expect(sourceEdit.work.gather.recast).toBe(0);
		partition.position.z -= 0.4;
		partition.updateMatrixWorld(true);
		await world.install();
		const movingStart = performance.now();
		const moving = await engine.update(world.scene, request({ ...SOURCES, sky: uniformSky(2), key: 'hall-sky-2' }));
		if (moving === 'cancelled') throw new Error('cancelled');
		const movingMs = performance.now() - movingStart;
		const total = (result: typeof cold, index: number) =>
			result.receivers.sky[index]! +
			result.receivers.bounceOne[index]! +
			result.receivers.remaining[index]!;
		const edit = {
			source: {
				totalRatio: total(sourceEdit, 0) / total(cold, 0),
				exchangeRecast: sourceEdit.work.exchange.recast,
				gatherRecast: sourceEdit.work.gather.recast,
			},
			moving: {
				exchangeRecast: moving.work.exchange.recast,
				gatherRecast: moving.work.gather.recast,
				milliseconds: movingMs,
				portal: moving.work.portal,
				retainedBytes: moving.work.retainedBytes,
			},
		};
		const path = join(HERE, '../../../e2e/d3-qualification/evidence/d3-production-edit.json');
		writeFileSync(path, JSON.stringify(edit, null, 1));
		// The retained rows and operator are unchanged; only the solved field is
		// re-evaluated. The 1e-4 gap is the solver's tolerance, not resampling.
		expect(edit.source.totalRatio).toBeCloseTo(2, 3);
		expect(edit.source.exchangeRecast).toBe(0);
		expect(edit.source.gatherRecast).toBe(0);
		expect(edit.moving.exchangeRecast).toBeGreaterThan(0);
		expect(edit.moving.portal.portals).toBeGreaterThan(0);
	});
});
