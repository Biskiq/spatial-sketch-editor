/** Who traces with D1's light goes on when only the place it is shown in is another. */
import { Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { createD1Stage } from '$lib/render/skylight/bounce-d1';

const EPOCH = { project: 'p', source: 1, assets: 1, acceptance: 1 };

describe('the settled light of a D1 stage', () => {
	function open() {
		let reused = false;
		let epoch = EPOCH;
		const seen: (object | null)[] = [];
		const jobs: (string | null)[] = [];
		const client = {
			epoch: () => epoch,
			async diffuse(job: { display?: { level: 'coarse' | 'fine' } }) {
				jobs.push(job.display?.level ?? null);
				await Promise.resolve();
				seen.push(stage.settled());
				return {
					status: 'published' as const,
					epoch,
					result: {
						...(reused ? { reused } : {}),
						display: { level: job.display?.level, irradiance: new Uint16Array(0), exponent: 1, surface: null, direct: null, components: null, stats: { rays: 0, recast: 0, retained: 0, direct: null } },
						quality: 'qualified', status: 'converged', labels: [],
						work: { exchange: { rays: 1 }, shadow: { rays: 0 }, milliseconds: { solve: 0, display: 0 }, retainedBytes: 0, memory: null },
					},
				};
			},
		};
		const scene = new Scene();
		const stage = createD1Stage({
			owner: { backend: 'webgpu' } as never,
			receiver: { installDisplay: () => undefined, displayBytes: () => 0 } as never,
			roots: () => [], scene: () => scene, surface: () => undefined, current: () => true,
			acceptedAt: () => 0, publish: () => undefined, request: () => undefined, optical: client as never,
		});
		const sky = { field: { sample: () => null }, skyIrradiance: [0, 0, 0], opticalKey: 'k' } as never;
		return {
			stage, seen, jobs, sky,
			set: (next: { reused?: boolean; epoch?: typeof EPOCH }) => {
				reused = next.reused ?? reused;
				epoch = next.epoch ?? epoch;
			},
			run: (light: string, layout: number) => stage.run(light, layout, { sites: [] }, sky, new AbortController().signal),
		};
	}

	it('stays through a new layout of the same solution', async () => {
		const { stage, seen, set, run } = open();
		await run('sky', 1);
		const settled = stage.settled();
		expect(settled).not.toBeNull();
		set({ reused: true });
		stage.forget('sky');
		await run('sky', 2);
		expect(seen.slice(-2)).toEqual([settled, settled]);
		expect(stage.settled()).toBe(settled);
	});

	it('is another after a new solve, a new light, a new world or a lost surface', async () => {
		const { stage, seen, set, run } = open();
		await run('sky', 1);
		const first = stage.settled();
		await run('sky', 2);
		const solved = stage.settled();
		expect(solved).not.toBe(first);
		set({ reused: true });
		await run('dusk', 2);
		expect(seen.at(-1)).toBeNull();
		const dusk = stage.settled();
		expect(dusk).not.toBe(solved);
		set({ epoch: { ...EPOCH, acceptance: 2 } });
		await run('dusk', 3);
		expect(stage.settled()).not.toBe(dusk);
		stage.forget();
		expect(stage.settled()).toBeNull();
	});

	it('solves ahead of the capture once at a time, and shows only after that', async () => {
		const { stage, jobs, sky, run } = open();
		stage.prepare('sky', sky);
		stage.prepare('sky', sky);
		await run('sky', 1);
		expect(jobs).toEqual([null, 'coarse', 'fine']);
	});

	it('is there as soon as it is solved, and the same once it is shown', async () => {
		const { stage, sky, set, run } = open();
		stage.prepare('sky', sky);
		expect(stage.settled('sky')).toBeNull();
		await new Promise((resolve) => setTimeout(resolve));
		const ahead = stage.settled('sky');
		expect(ahead).not.toBeNull();
		expect(stage.settled('dusk')).toBeNull();
		// The place it is shown in arrives, and then its display.
		set({ reused: true });
		stage.forget('sky');
		await run('sky', 1);
		expect(stage.settled('sky')).toBe(ahead);
		stage.forget('dusk');
		expect(stage.settled()).toBeNull();
	});

	it('is not taken from a solve that something overtook', async () => {
		for (const overtake of ['surface', 'world'] as const) {
			const { stage, sky, set } = open();
			stage.prepare('sky', sky);
			if (overtake === 'surface') stage.forget();
			else set({ epoch: { ...EPOCH, acceptance: 2 } });
			await new Promise((resolve) => setTimeout(resolve));
			expect(stage.settled()).toBeNull();
		}
	});
});
