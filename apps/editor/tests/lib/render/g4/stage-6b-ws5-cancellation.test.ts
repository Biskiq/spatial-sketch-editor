/**
 * Stage 6b WS5 · worker cancellation-to-scratch-release measurement.
 *
 * Unit cases drive `measureWorkerCancellation` with a fake clock and a fake
 * worker status stream; the integration case runs it against the production
 * client + scene host in-process and a real superseding material edit.
 */
import { describe, expect, it } from 'vitest';
import type { CausticWorkerExit, CausticWorkerStatus } from '$lib/render/optics/scene-recipes';
import { measureWorkerCancellation } from '../../../e2e/g4-stage-6b-ws5/cancellation-latency';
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
		expect(r).toEqual({ armed: false, confirmed: false, reason: 'no-active-scratch' });
		expect(f.triggeredAt()).toBeNull();
	});

	it('reports status-unavailable when the worker never answers', async () => {
		const f = fake(() => null);
		const r = await measureWorkerCancellation(f.deps, { armTimeoutMs: 10 });
		expect(r).toMatchObject({ armed: false, reason: 'status-unavailable' });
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
