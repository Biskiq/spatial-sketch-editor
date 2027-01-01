/**
 * Stage 6b WS5 · worker cancellation-to-scratch-release measurement.
 *
 * Unit cases drive `measureWorkerCancellation` with a fake clock and a fake
 * worker status stream; the integration case runs it against the production
 * client + scene host in-process and a real superseding material edit.
 */
import { describe, expect, it } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import type { CausticWorkerExit, CausticWorkerStatus } from '$lib/render/optics/scene-recipes';
import { measureWorkerCancellation } from '../../../e2e/g4-stage-6b-ws5/cancellation-latency';
import {
	evaluateSabDisposition,
	nearestRankPercentile,
	summarizeCancellationTrials,
} from '../../../e2e/g4-stage-6b-ws5/cancellation-summary.mjs';
import { setup } from './stage-6a-worker-harness';

type Phase = (t: number, triggeredAt: number | null) => CausticWorkerStatus | null;

const EPOCH0 = 1_000_000;

function status(
	partial: Partial<Omit<CausticWorkerStatus, 'jobScratch'>> & { scratch?: number },
): CausticWorkerStatus {
	return {
		active: partial.active ?? null,
		jobScratch: { gpu: 0, cpu: partial.scratch ?? 0 },
		lastExit: partial.lastExit ?? null,
		recentExits: partial.recentExits ?? (partial.lastExit ? [partial.lastExit] : []),
		exits: partial.exits ?? 0,
		sampledAtMs: partial.sampledAtMs ?? 0,
	} as CausticWorkerStatus;
}

function exit(
	tokenId: number,
	at: number,
	scratchAtExit: number,
	aborted = true,
): CausticWorkerExit {
	return {
		serial: 1,
		tokenId,
		epoch: 1,
		aborted,
		stopObservedAtMs: at - 1,
		producerExitedAtMs: at,
		jobScratchAtExit: { gpu: 0, cpu: scratchAtExit },
	} as unknown as CausticWorkerExit;
}

const active = (tokenId: number) =>
	({ tokenId, epoch: 1, startedAtMs: EPOCH0, stopObservedAtMs: null }) as unknown as NonNullable<
		CausticWorkerStatus['active']
	>;

function fake(phase: Phase) {
	let t = 0;
	let triggeredAt: number | null = null;
	return {
		deps: {
			now: () => t,
			epochNow: () => EPOCH0 + t,
			sleep: async (ms: number) => {
				t += Math.max(1, ms);
			},
			queryStatus: async () => phase(t, triggeredAt),
			trigger: () => {
				triggeredAt = t;
			},
		},
		triggeredAt: () => triggeredAt,
	};
}

describe('measureWorkerCancellation (fake worker)', () => {
	it('does not confirm while the armed job still holds scratch, then resolves on release', async () => {
		const f = fake((t, trig) => {
			if (trig === null) return status({ active: active(7), scratch: 4096 });
			// Still running and holding scratch for 30 ms after the trigger.
			if (t < trig + 30) return status({ active: active(7), scratch: 4096 });
			return status({ lastExit: exit(7, EPOCH0 + trig + 30, 0), exits: 1 });
		});
		const r = await measureWorkerCancellation(f.deps, { releaseTimeoutMs: 1000 });
		expect(r.confirmed).toBe(true);
		if (!r.confirmed) return;
		expect(r.tokenId).toBe(7);
		expect(r.armedScratch.cpu).toBe(4096);
		expect(r.latencyMs).toBeGreaterThanOrEqual(30);
		expect(r.workerReportedMs).toBe(30);
	});

	it('refuses an exit whose sampled scratch was not released', async () => {
		const f = fake((t, trig) =>
			trig === null
				? status({ active: active(3), scratch: 1 << 20 })
				: status({ lastExit: exit(3, EPOCH0 + t, 1 << 20), exits: 1 }),
		);
		const r = await measureWorkerCancellation(f.deps, { releaseTimeoutMs: 50 });
		expect(r).toMatchObject({ armed: true, confirmed: false, reason: 'scratch-not-released' });
	});

	it('confirms even when a replacement job already holds fresh scratch', async () => {
		const f = fake((_t, trig) =>
			trig === null
				? status({ active: active(1), scratch: 2048 })
				: status({
						active: active(2),
						scratch: 8192,
						lastExit: exit(1, EPOCH0 + trig + 2, 0),
						exits: 1,
					}),
		);
		const r = await measureWorkerCancellation(f.deps);
		expect(r.confirmed).toBe(true);
	});

	it('ignores exits of other tokens and times out without the armed exit', async () => {
		const f = fake((_t, trig) =>
			trig === null
				? status({ active: active(5), scratch: 64, lastExit: exit(4, EPOCH0, 0), exits: 1 })
				: status({ active: active(5), scratch: 64, lastExit: exit(4, EPOCH0, 0), exits: 1 }),
		);
		const r = await measureWorkerCancellation(f.deps, { releaseTimeoutMs: 40 });
		expect(r).toMatchObject({ armed: true, confirmed: false, reason: 'timeout-no-exit' });
	});

	it('finds the armed exit in recentExits after later jobs replaced lastExit', async () => {
		const f = fake((_t, trig) =>
			trig === null
				? status({ active: active(3), scratch: 64 })
				: status({
						active: null,
						lastExit: { ...exit(5, EPOCH0 + 9, 0, false), serial: 3 },
						recentExits: [exit(3, EPOCH0 + 4, 0), exit(4, EPOCH0 + 6, 0)],
						exits: 3,
					}),
		);
		const r = await measureWorkerCancellation(f.deps);
		expect(r).toMatchObject({ confirmed: true, tokenId: 3 });
	});

	it('rejects a non-aborted exit of the armed token', async () => {
		const f = fake((_t, trig) =>
			trig === null
				? status({ active: active(9), scratch: 64 })
				: status({ lastExit: exit(9, EPOCH0 + 1, 0, false), exits: 1 }),
		);
		const r = await measureWorkerCancellation(f.deps, { releaseTimeoutMs: 40 });
		expect(r).toMatchObject({ confirmed: false, reason: 'exit-not-aborted' });
	});

	it('is not armed if scratch never becomes resident', async () => {
		const f = fake(() => status({ active: active(1), scratch: 0 }));
		const r = await measureWorkerCancellation(f.deps, { armTimeoutMs: 30 });
		expect(r).toMatchObject({
			armed: false,
			aborted: false,
			confirmed: false,
			reason: 'no-active-scratch',
		});
		expect(f.triggeredAt()).toBeNull();
	});

	it('reports status-unavailable when the worker never answers', async () => {
		const f = fake(() => null);
		const r = await measureWorkerCancellation(f.deps, { armTimeoutMs: 10 });
		expect(r).toMatchObject({ armed: false, aborted: false, confirmed: false, reason: 'status-unavailable' });
	});

	it('does NOT arm when only unrelated display tile scratch is resident (active token owns 0 CPU)', async () => {
		const tileBytes = 65_552;
		const f = fake(() => ({
			...status({
				active: {
					...active(11),
					kind: 'milestone',
					scratch: { gpu: 0, cpu: 0 },
					scratchOwners: {},
				},
				scratch: tileBytes,
			}),
			scratchOwners: { 'gpu-resident-tile': { gpu: 1_048_576, cpu: tileBytes } },
		}));
		const r = await measureWorkerCancellation(f.deps, { armTimeoutMs: 25 });
		expect(r).toMatchObject({
			armed: false,
			aborted: false,
			confirmed: false,
			reason: 'no-active-scratch',
			lastWorkerScratch: { gpu: 0, cpu: tileBytes },
		});
		expect(f.triggeredAt()).toBeNull();
	});

	it('arms and confirms when the active token owns CPU scratch alongside a resident display tile', async () => {
		const tileBytes = 65_552;
		const f = fake((t, trig) => {
			if (trig === null) {
				return {
					...status({
						active: {
							...active(12),
							kind: 'milestone',
							scratch: { gpu: 4096, cpu: 2048 },
							scratchOwners: { 'gpu-resident-light': { gpu: 4096, cpu: 2048 } },
						},
						scratch: tileBytes + 2048,
					}),
					scratchOwners: {
						'gpu-resident-tile': { gpu: 1_048_576, cpu: tileBytes },
						'gpu-resident-light': { gpu: 4096, cpu: 2048 },
					},
				};
			}
			if (t < trig + 12) {
				return status({
					active: {
						...active(12),
						kind: 'milestone',
						scratch: { gpu: 4096, cpu: 2048 },
					},
					scratch: tileBytes + 2048,
				});
			}
			return {
				...status({
					active: {
						...active(13),
						kind: 'allocate',
						scratch: { gpu: 8192, cpu: 4096 },
					},
					scratch: tileBytes + 4096,
					lastExit: {
						...exit(12, EPOCH0 + trig + 12, tileBytes),
						kind: 'milestone',
						tokenScratchAtExit: { gpu: 3276, cpu: 0 },
						tokenScratchOwnersAtExit: { 'gpu-resident-light': { gpu: 3276, cpu: 0 } },
						scratchOwnersAtExit: {
							'gpu-resident-tile': { gpu: 1_048_576, cpu: tileBytes },
							'gpu-resident-light': { gpu: 3276, cpu: 0 },
						},
					},
					exits: 1,
					sampledAtMs: EPOCH0 + t,
				}),
				// GPU work for token 12 retires at trig + 45 ms while replacement token 13 is active.
				pendingRetirement: t < trig + 45 ? { 12: { gpu: 3276, cpu: 0 } } : {},
			};
		});
		const r = await measureWorkerCancellation(f.deps, {
			releaseTimeoutMs: 500,
			gpuRetirementTimeoutMs: 500,
		});
		expect(r.confirmed).toBe(true);
		if (!r.confirmed) return;
		expect(r.tokenId).toBe(12);
		expect(r.kind).toBe('milestone');
		expect(r.armedScratch).toEqual({ gpu: 4096, cpu: 2048 });
		expect(r.exitScratch).toEqual({ gpu: 3276, cpu: 0 });
		expect(r.exitWorkerScratch.cpu).toBe(tileBytes);
		expect(r.workerReportedMs).toBe(12);
		expect(r.gpuRetiredMs).toBeGreaterThanOrEqual(33);
	});

	it('refuses confirmation when the armed token genuinely retains CPU scratch at exit', async () => {
		const f = fake((t, trig) =>
			trig === null
				? status({
						active: {
							...active(15),
							scratch: { gpu: 4096, cpu: 4380 },
						},
						scratch: 65_552 + 4380,
					})
				: status({
						lastExit: {
							...exit(15, EPOCH0 + t, 65_552 + 4380),
							tokenScratchAtExit: { gpu: 4096, cpu: 4380 },
							tokenScratchOwnersAtExit: { 'gpu-resident-light': { gpu: 4096, cpu: 4380 } },
						},
						exits: 1,
					}),
		);
		const r = await measureWorkerCancellation(f.deps, { releaseTimeoutMs: 50 });
		expect(r).toMatchObject({
			armed: true,
			aborted: true,
			confirmed: false,
			reason: 'scratch-not-released',
			exitScratch: { gpu: 4096, cpu: 4380 },
		});
	});
});

describe('OpticalCapacity explicit token ownership scoping', () => {
	it('attributes job-scratch by token scope without altering shared accounting or subtracting baselines', () => {
		const cap = createOpticalCapacity({ gpu: 1 << 20, cpu: 1 << 20 });
		// Unrelated resident display tile in shared job-scratch.
		const tile = cap.reserve('gpu-resident-tile', { gpu: 100_000, cpu: 65_552 }, 'job-scratch');
		expect(tile).not.toBeNull();

		let activeTag: string | null = 'caustic:10';
		const scoped = cap.scoped(() => activeTag);
		const solveA = scoped.reserve('gpu-resident-light', { gpu: 3276, cpu: 732 }, 'job-scratch');
		expect(solveA).not.toBeNull();

		// Shared totals include both.
		expect(cap.stats().byClass['job-scratch']).toEqual({ gpu: 103_276, cpu: 66_284 });
		// Token 10 sees only its own scratch.
		expect(cap.scratchFor('caustic:10')).toEqual({
			gpu: 3276,
			cpu: 732,
			owners: { 'gpu-resident-light': { gpu: 3276, cpu: 732 } },
		});

		// Host ownership ends (CPU=0) while GPU retirement is pending.
		solveA!.commit({ gpu: 3276, cpu: 0 });
		activeTag = 'caustic:11';
		const solveB = scoped.reserve('gpu-pilot-sums', { gpu: 8192, cpu: 1024 }, 'job-scratch');
		expect(solveB).not.toBeNull();

		expect(cap.scratchFor('caustic:10')).toEqual({
			gpu: 3276,
			cpu: 0,
			owners: { 'gpu-resident-light': { gpu: 3276, cpu: 0 } },
		});
		expect(cap.scratchFor('caustic:11')).toEqual({
			gpu: 8192,
			cpu: 1024,
			owners: { 'gpu-pilot-sums': { gpu: 8192, cpu: 1024 } },
		});
		expect(cap.scratchByTag()['caustic:10']?.gpu).toBe(3276);
		expect(cap.scratchByTag()['caustic:11']?.cpu).toBe(1024);

		// Retagging active CPU scratch (early look adoption) transfers ownership without moving GPU-only retirement.
		expect(cap.retag('caustic:10', 'caustic:12', { onlyJobScratch: true, onlyWithCpu: true })).toBe(0);
		expect(cap.retag('caustic:11', 'caustic:12', { onlyJobScratch: true, onlyWithCpu: true })).toBe(1);
		expect(cap.scratchFor('caustic:12').cpu).toBe(1024);

		// GPU retirement finishes for token 10.
		solveA!.release();
		expect(cap.scratchFor('caustic:10')).toEqual({ gpu: 0, cpu: 0, owners: {} });
		solveB!.release();
		tile!.release();
		expect(cap.held()).toEqual({ gpu: 0, cpu: 0 });
	});
});

describe('cancellation summary and SAB disposition (no false-success reporting)', () => {
	it('requires a valid worker time for every confirmed abort and an explicit backend status', () => {
		const valid = { armed: true, aborted: true, confirmed: true, workerReportedMs: 1 };
		for (const invalid of [undefined, NaN, -1]) {
			expect(summarizeCancellationTrials([valid, valid, { ...valid, workerReportedMs: invalid }]))
				.toMatchObject({ p95Ms: null, status: 'inconclusive' });
		}
		expect(summarizeCancellationTrials([valid, valid, { ...valid, aborted: false }]))
			.toMatchObject({ confirmed: 2, allArmedConfirmed: false });
		expect(evaluateSabDisposition({
			webgpu: { ok: true, cancelLatencyP95Ms: 1, targets: { cancelArmedTrialsAllConfirmed: true } },
		}).cancellationMechanism).toBe('inconclusive');
	});

	it('returns null percentile and inconclusive disposition when observations are missing or insufficient', () => {
		expect(nearestRankPercentile([], 95)).toBeNull();
		const empty = summarizeCancellationTrials([]);
		expect(empty).toMatchObject({
			attempted: 0,
			armed: 0,
			aborted: 0,
			confirmed: 0,
			p50Ms: null,
			p95Ms: null,
			maxMs: null,
			status: 'inconclusive',
			valid: false,
		});

		const oneArmedUnconfirmed = summarizeCancellationTrials([
			{ armed: true, aborted: true, confirmed: false, reason: 'scratch-not-released' },
			...Array.from({ length: 39 }, () => ({ armed: false, aborted: false, confirmed: false })),
		]);
		expect(oneArmedUnconfirmed).toMatchObject({
			attempted: 40,
			armed: 1,
			aborted: 1,
			confirmed: 0,
			p95Ms: null,
			status: 'inconclusive',
		});

		const disp = evaluateSabDisposition({
			webgpu: {
				ok: true,
				cancelLatencyP95Ms: oneArmedUnconfirmed.p95Ms,
				cancellation: oneArmedUnconfirmed,
				targets: { cancelArmedTrialsAllConfirmed: false },
			},
		});
		expect(disp.cancellationMechanism).toBe('inconclusive');
		expect(disp.maxCancelP95Ms).toBeNull();
		expect(disp.coopCoepRequired).toBeNull();
	});

	it('never claims message-channel-abort when any armed cancellation is unconfirmed', () => {
		const trials = [
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 5, latencyMs: 7 },
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 12, latencyMs: 14 },
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 18, latencyMs: 20 },
			{ armed: true, aborted: true, confirmed: false, reason: 'scratch-not-released' },
		];
		const summary = summarizeCancellationTrials(trials);
		expect(summary).toMatchObject({
			attempted: 4,
			armed: 4,
			aborted: 4,
			confirmed: 3,
			p95Ms: 18,
			status: 'failed',
			reason: 'unconfirmed-armed-cancellations',
		});
		const disp = evaluateSabDisposition({
			webgpu: {
				ok: true,
				cancelLatencyP95Ms: summary.p95Ms,
				cancellation: summary,
				targets: { cancelArmedTrialsAllConfirmed: false },
			},
		});
		expect(disp.cancellationMechanism).toBe('inconclusive');
		expect(disp.coopCoepRequired).toBeNull();
	});

	it('requires SAB evaluation when confirmed p95 exceeds 50 ms and passes only when <= 50 ms with all armed confirmed', () => {
		const slow = summarizeCancellationTrials([
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 10, latencyMs: 12 },
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 20, latencyMs: 22 },
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 55, latencyMs: 57 },
		]);
		expect(slow.status).toBe('failed');
		expect(
			evaluateSabDisposition({
				webgpu: {
					ok: true,
					cancelLatencyP95Ms: slow.p95Ms,
					cancellation: slow,
					targets: { cancelArmedTrialsAllConfirmed: true },
				},
			}),
		).toMatchObject({
			cancellationMechanism: 'shared-array-buffer-evaluation-required',
			maxCancelP95Ms: 55,
			coopCoepRequired: true,
		});

		const fast = summarizeCancellationTrials([
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 4, latencyMs: 6 },
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 12, latencyMs: 14 },
			{ armed: true, aborted: true, confirmed: true, workerReportedMs: 28, latencyMs: 30 },
		]);
		expect(fast.status).toBe('passed');
		expect(
			evaluateSabDisposition({
				webgpu: {
					ok: true,
					cancelLatencyP95Ms: fast.p95Ms,
					cancellation: fast,
					targets: { cancelArmedTrialsAllConfirmed: true },
				},
			}),
		).toMatchObject({
			cancellationMechanism: 'message-channel-abort',
			maxCancelP95Ms: 28,
			coopCoepRequired: false,
		});
	});
});

describe('measureWorkerCancellation (production client + scene host)', () => {
	it('confirms an aborted worker exit with job-scratch released after a superseding edit', async () => {
		// Larger than SMALL_BUDGET so the job is still mid-flight when armed.
		const state = setup({ replicates: 4, rootsPerReplicate: 4096, cellSizeM: 0.1 });
		try {
			await state.settle();
			state.frame();
			const result = await measureWorkerCancellation(
				{
					now: () => performance.now(),
					epochNow: () => performance.timeOrigin + performance.now(),
					sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
					queryStatus: () => state.queries.causticWorkerStatus(),
					trigger: () => {
						state.mirrorMaterial.roughness = 0.05;
						state.frame();
					},
				},
				{ armTimeoutMs: 30_000, releaseTimeoutMs: 30_000 },
			);
			expect(result.armed, JSON.stringify(result)).toBe(true);
			expect(result.confirmed, JSON.stringify(result)).toBe(true);
			const final = await state.queries.causticWorkerStatus();
			expect(final?.lastExit).not.toBeNull();
			if (result.confirmed) {
				expect(result.armedScratch.cpu).toBeGreaterThan(0);
				expect(result.workerReportedMs).toBeGreaterThanOrEqual(0);
			}
		} finally {
			state.dispose();
		}
	}, 120_000);
});
