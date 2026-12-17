/**
 * E1 directional installation is acknowledged by the evaluation realm itself:
 * a delivered `postMessage` is not an installation. The scheduler's owned
 * worker client runs here against the real `geographic-sky.worker.ts` handler,
 * with a deterministic preparation whose empty blocks cannot assemble, so the
 * realm must answer `rejected` and the recipe stays a labelled preview that
 * never prepares again. (The acknowledged `installed` path with real blocks is the dial witness.)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { geographicSkyFrom } from '@portfolio/project-model/units';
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
const posted: GeographicSkyWorkerRequest[] = [];
let realm: { onmessage: Handler } | null = null;

class StubWorker {
	onmessage: Handler = null;
	onerror: Handler = null;
	onmessageerror: Handler = null;
	readonly preparation: boolean;
	constructor(url: URL) {
		this.preparation = String(url).includes('atmosphere-preparation');
		if (!this.preparation) evaluation = this;
	}
	postMessage(message: unknown): void {
		setTimeout(() => {
			if (this.preparation) {
				// Blocks of the wrong size: the realm cannot assemble a table from them.
				const request = message as AtmospherePreparationRequest;
				const empty = new Float32Array(1);
				this.onmessage?.({
					data: {
						id: request.id,
						ok: true,
						ms: 1,
						solution: { bands: request.bands, rayleigh: empty, aerosol: empty, groundIrradiance: empty },
					},
				});
				return;
			}
			posted.push(message as GeographicSkyWorkerRequest);
			realm!.onmessage?.({ data: message });
		}, 0);
	}
	terminate(): void {}
}
let evaluation: StubWorker | null = null;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe('E1 directional installation acknowledgement', { timeout: 15_000 }, () => {
	it('a posted table the realm cannot assemble is rejected, not counted as installed', async () => {
		vi.stubGlobal('Worker', StubWorker);
		vi.stubGlobal('navigator', { hardwareConcurrency: 4 });
		// The realm's replies go to the stub that stands for its Worker object.
		vi.stubGlobal('postMessage', (message: unknown) =>
			setTimeout(() => evaluation!.onmessage?.({ data: message }), 0),
		);
		await import('$lib/render/geographic-sky.worker');
		realm = globalThis as unknown as { onmessage: Handler };
		const { createGeographicSkyScheduler } = await import('$lib/render/geographic-sky-scheduler');
		const scheduler = createGeographicSkyScheduler();
		const sky = geographicSkyFrom({
			site: { latitude: 10, longitude: 20, elevation: 0, northBearing: 0 },
			instant: { utcSeconds: Math.floor(Date.UTC(2025, 2, 3, 9) / 1000), offsetMinutes: 0 },
		});
		const transports: string[] = [];
		scheduler.request(sky, 'coarse', (p) => transports.push(p.validity.transport));
		await vi.waitUntil(() => posted.some((m) => m.kind === 'directional'), { timeout: 10_000 });
		await new Promise((r) => setTimeout(r, 50));
		expect(scheduler.stats()).toMatchObject({ workerBacked: true, upgrades: 0, directionalRecipes: 0 });
		expect(scheduler.stats().preparation).toMatchObject({ started: 1, completed: 1 });
		// Another instant of the refused recipe is still a preview and does not prepare again.
		scheduler.request({ ...sky, instant: { ...sky.instant, utcSeconds: sky.instant.utcSeconds + 60 } }, 'coarse', (p) =>
			transports.push(p.validity.transport),
		);
		await vi.waitUntil(() => transports.length === 2, { timeout: 10_000 });
		expect(transports).toEqual(['preview', 'preview']);
		expect(scheduler.stats().preparation).toMatchObject({ started: 1 });
		scheduler.dispose();
	});
});
