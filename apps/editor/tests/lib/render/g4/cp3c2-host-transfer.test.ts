import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Transfer from '$lib/render/g4/ws6-transfer-report';

/** What the worker may send of a report; the shipped limit unless a test takes its place. */
const limit = vi.hoisted(() => ({ bytes: null as number | null, areas: 0, sent: [] as number[] }));
vi.mock('$lib/render/g4/ws6-transfer-report', async (original) => {
	const real = await original<typeof Transfer>();
	return {
		...real,
		transferableCausticReport: (report: Parameters<typeof real.transferableCausticReport>[0]) => {
			// A World of many areas, without the time to solve one.
			const coarserAreas = Array.from({ length: limit.areas }, (_, i) => ({ area: `area-${i}`, edgeM: 0.5 }));
			const own = limit.areas ? { ...report, coarserAreas: coarserAreas as unknown as typeof report.coarserAreas } : report;
			const out = real.transferableCausticReport(own, limit.bytes ?? undefined);
			limit.sent.push(real.encodedBytesWithin(out.report, Number.MAX_SAFE_INTEGER)!);
			return out;
		},
	};
});
const { SceneWorker, setup, SMALL_BUDGET, until } = await import('./stage-6a-worker-harness');

beforeEach(() => {
	limit.bytes = null;
	limit.areas = 0;
	limit.sent.length = 0;
	SceneWorker.residency = [];
	SceneWorker.generationEvents = [];
});

describe('CP3C.2 a report too large for the way from the scene host to the page', () => {
	it('withholds the light, holds none of it, and gives the next edit a fair start', async () => {
		const state = setup(SMALL_BUDGET);
		try {
			limit.bytes = 9000;
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().lastStatus === 'withheld', 'the refusal');
			const refused = state.controller.stats();
			expect(refused.lastReason).toBe('report-exceeds-transfer-limit');
			expect(refused.lastReport?.labels).toEqual(['report-exceeds-transfer-limit']);
			expect(Math.max(...limit.sent)).toBeLessThanOrEqual(9000);
			expect(state.frame().state).not.toBe('valid');
			expect(refused.generationId).toBeNull();
			expect(SceneWorker.generationEvents).toEqual([]);

			limit.bytes = null;
			const { sources } = state as unknown as { sources: { key: string; lights: { irradiance: number[] }[] } };
			sources.lights[0]!.irradiance = [20, 20, 20];
			sources.key = 'sun-2';
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().lastStatus === 'published', 'the next light');
			expect(state.frame().state).toBe('valid');
			expect(state.worker().inspectGeneration(state.controller.stats().generationId!)).not.toBeNull();
		} finally {
			state.dispose();
		}
	}, 60_000);

	it('draws light whose details stayed behind, and says which', async () => {
		const state = setup(SMALL_BUDGET);
		try {
			limit.areas = 10_000;
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().lastStatus === 'published', 'the shortened report');
			expect(state.frame().state).toBe('valid');
			const report = state.controller.stats().lastReport!;
			expect(report.transportElision).toMatchObject({
				limitBytes: 256 * 1024,
				elided: expect.arrayContaining([{ path: 'coarserAreas', entries: 10_000 }]),
			});
			expect(report.coarserAreas).toEqual([]);
			expect(report.labels.length).toBeGreaterThan(1);
			expect(limit.sent.at(-1)).toBeLessThanOrEqual(256 * 1024);
		} finally {
			state.dispose();
		}
	}, 60_000);

	it('leaves nothing behind when the edit is stopped before its report is weighed', async () => {
		const state = setup(SMALL_BUDGET);
		limit.bytes = 9000;
		await state.settle();
		state.frame();
		await until(() => state.controller.stats().running, 'the start');
		const worker = state.worker();
		state.dispose();
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(SceneWorker.residency.at(-1) ?? 0).toBe(0);
		expect(worker.relightStats().entries).toBe(0);
	}, 60_000);
});
