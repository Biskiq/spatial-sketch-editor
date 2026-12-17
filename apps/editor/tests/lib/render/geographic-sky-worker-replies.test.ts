/**
 * E1 evaluation-worker robustness: every evaluation and every directional
 * installation the scheduler's own worker client sends ends, even when the
 * evaluation realm answers with something unreadable or does not answer at
 * all. The realm is then abandoned (terminated), in-flight evaluations recover
 * on this thread as the labelled preview, installations settle as unreachable,
 * and no further table is prepared for a realm that cannot hold it.
 *
 * The client runs against the real `geographic-sky.worker.ts` handler; the stub
 * Worker only decides whether a message reaches it and how the reply comes back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import type { AtmospherePreparationRequest } from '$lib/render/atmosphere-preparation.worker';
import type { GeographicSkyWorkerRequest } from '$lib/render/geographic-sky.worker';

// The reply-handling contract runs against the real worker handler, but the
// directional preparation compute is not its subject: a cheap deterministic
// preparation delivers the same install message without solving every block.
vi.mock('$lib/render/atmosphere-preparation', () => {
	const keyOf = (recipe: unknown) => JSON.stringify(recipe);
	return {
		recipeKeyOf: keyOf,
		createDirectionalPreparation: ({ onReady }: { onReady: (recipe: unknown, blocks: never[]) => void }) => {
			let runningKey: string | null = null;
			let started = 0;
			let completed = 0;
			return {
				prepare(recipe: unknown) {
					started += 1;
					runningKey = keyOf(recipe);
					setTimeout(() => {
						if (runningKey === null) return;
						runningKey = null;
						completed += 1;
						onReady(recipe, []);
					}, 0);
				},
				abandon() {
					runningKey = null;
				},
				get runningKey() {
					return runningKey;
				},
				stats: () => ({
					supported: true, started, completed, abandoned: 0, failed: 0,
					liveWorkers: 0, peakWorkers: 0, lastDurationMs: 0,
					blocksDone: 0, blocksTotal: 0, stepsSolved: 0,
				}),
				dispose() {
					runningKey = null;
				},
			};
		},
	};
});

type Handler = ((event: { data: unknown }) => void) | null;
type Reply = 'normal' | 'silent' | 'unreadable' | 'malformed';
let replies: { evaluate: Reply; install: Reply } = { evaluate: 'normal', install: 'normal' };
let realm: { onmessage: Handler } | null = null;
const evaluationWorkers: StubWorker[] = [];
const posted: GeographicSkyWorkerRequest[] = [];

class StubWorker {
	onmessage: Handler = null;
	onerror: Handler = null;
	onmessageerror: Handler = null;
	terminated = false;
	readonly preparation: boolean;
	constructor(url: URL) {
		this.preparation = String(url).includes('atmosphere-preparation');
		if (!this.preparation) evaluationWorkers.push(this);
	}
	postMessage(message: unknown): void {
		if (this.terminated) return;
		if (this.preparation) {
			const request = message as AtmospherePreparationRequest;
			const empty = new Float32Array(1);
			setTimeout(() =>
				this.onmessage?.({
					data: {
						id: request.id,
						ok: true,
						ms: 1,
						solution: { bands: request.bands, rayleigh: empty, aerosol: empty, groundIrradiance: empty },
					},
				}),
			);
			return;
		}
		const request = message as GeographicSkyWorkerRequest;
		posted.push(request);
		const reply = request.kind === 'directional' ? replies.install : replies.evaluate;
		if (reply === 'silent') return;
		setTimeout(() => {
			if (this.terminated) return;
			if (reply === 'unreadable') this.onmessageerror?.({ data: null });
			else if (reply === 'malformed')
				this.onmessage?.({
					data: request.kind === 'directional' ? { kind: 'installed', id: request.id, ok: 'yes' } : null,
				});
			else realm!.onmessage?.({ data: message });
		});
	}
	terminate(): void {
		this.terminated = true;
	}
}

const BASE = Math.floor(Date.UTC(2025, 2, 3, 9) / 1000);
const skyAt = (offset: number, aerosolOpticalDepth?: number): SceneGeographicSky => {
	const sky = geographicSkyFrom({
		site: { latitude: 10, longitude: 20, elevation: 0, northBearing: 0 },
		instant: { utcSeconds: BASE + offset, offsetMinutes: 0 },
	});
	return aerosolOpticalDepth === undefined
		? sky
		: { ...sky, atmosphere: { ...sky.atmosphere, aerosolOpticalDepth } };
};

async function setup(mode: typeof replies) {
	replies = mode;
	evaluationWorkers.length = 0;
	posted.length = 0;
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	vi.stubGlobal('Worker', StubWorker);
	vi.stubGlobal('navigator', { hardwareConcurrency: 4 });
	// The realm's replies go to the stub that stands for its Worker object.
	vi.stubGlobal('postMessage', (message: unknown) =>
		setTimeout(() => {
			const worker = evaluationWorkers.at(-1)!;
			if (!worker.terminated) worker.onmessage?.({ data: message });
		}),
	);
	await import('$lib/render/geographic-sky.worker');
	realm = globalThis as unknown as { onmessage: Handler };
	return import('$lib/render/geographic-sky-scheduler');
}

/** Run timers (and the evaluations they start) until `done` or the budget is spent. */
async function settle(done: () => boolean, budgetMs: number): Promise<void> {
	for (let elapsed = 0; elapsed <= budgetMs && !done(); elapsed += 50)
		await vi.advanceTimersByTimeAsync(50);
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe('E1 evaluation worker replies', { timeout: 30_000 }, () => {
	for (const reply of ['unreadable', 'malformed'] as const)
		it(`an evaluation reply that is ${reply} abandons the realm and recovers a labelled preview`, async () => {
			const { createGeographicSkyScheduler } = await setup({ evaluate: reply, install: 'normal' });
			const scheduler = createGeographicSkyScheduler();
			const transports: string[] = [];
			scheduler.request(skyAt(0), 'coarse', (p) => transports.push(p.validity.transport));
			await settle(() => transports.length === 1, 1_000);
			expect(transports).toEqual(['preview']);
			expect(evaluationWorkers[0]!.terminated).toBe(true);
			// Recovery stays a labelled preview; no table is prepared for a realm that is gone.
			scheduler.request(skyAt(60), 'coarse', (p) => transports.push(p.validity.transport));
			await settle(() => transports.length === 2, 1_000);
			expect(transports).toEqual(['preview', 'preview']);
			expect(scheduler.stats().preparation).toMatchObject({ started: 0, liveWorkers: 0 });
			scheduler.dispose();
		});

	it('a missing evaluation reply times out, abandons the realm and recovers a labelled preview', async () => {
		const scheduler_ = await setup({ evaluate: 'silent', install: 'normal' });
		const scheduler = scheduler_.createGeographicSkyScheduler();
		const transports: string[] = [];
		scheduler.request(skyAt(0), 'coarse', (p) => transports.push(p.validity.transport));
		await vi.advanceTimersByTimeAsync(scheduler_.EVALUATION_REPLY_TIMEOUT_MS - 100);
		expect(transports).toEqual([]);
		expect(evaluationWorkers[0]!.terminated).toBe(false);
		await settle(() => transports.length === 1, 1_000);
		expect(transports).toEqual(['preview']);
		expect(evaluationWorkers[0]!.terminated).toBe(true);
		scheduler.dispose();
	});

	it('a superseded request whose reply never comes still ends, and only the latest is delivered', async () => {
		const scheduler_ = await setup({ evaluate: 'silent', install: 'normal' });
		const scheduler = scheduler_.createGeographicSkyScheduler();
		const delivered: number[] = [];
		scheduler.request(skyAt(0), 'full', () => delivered.push(0));
		scheduler.request(skyAt(60), 'full', () => delivered.push(60));
		await settle(() => delivered.length > 0, scheduler_.EVALUATION_REPLY_TIMEOUT_MS + 2_000);
		expect(delivered).toEqual([60]);
		expect(scheduler.stats()).toMatchObject({ started: 2, completed: 1 });
		scheduler.dispose();
	});

	for (const reply of ['silent', 'unreadable', 'malformed'] as const)
		it(`an installation acknowledgement that is ${reply} settles unreachable and stops preparation`, async () => {
			const scheduler_ = await setup({ evaluate: 'normal', install: reply });
			const scheduler = scheduler_.createGeographicSkyScheduler();
			const transports: string[] = [];
			scheduler.request(skyAt(0), 'coarse', (p) => transports.push(p.validity.transport));
			await settle(() => posted.some((m) => m.kind === 'directional'), 2_000);
			expect(posted.some((m) => m.kind === 'directional')).toBe(true);
			const budget = reply === 'silent' ? scheduler_.INSTALL_ACK_TIMEOUT_MS + 1_000 : 1_000;
			await settle(() => evaluationWorkers[0]!.terminated, budget);
			expect(evaluationWorkers[0]!.terminated).toBe(true);
			expect(scheduler.stats()).toMatchObject({ upgrades: 0, directionalRecipes: 0 });
			// Another recipe is a labelled preview from this thread and prepares nothing.
			scheduler.request(skyAt(0, 0.4), 'coarse', (p) => transports.push(p.validity.transport));
			await settle(() => transports.length === 2, 1_000);
			expect(transports).toEqual(['preview', 'preview']);
			expect(scheduler.stats().preparation).toMatchObject({ started: 1, liveWorkers: 0 });
			scheduler.dispose();
		});
});
