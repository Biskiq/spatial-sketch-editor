import { Scene, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createD1Stage, transportMeter } from '$lib/render/skylight/bounce-d1';

const EPOCH = { project: 'p', source: 1, assets: 1, acceptance: 1 };

describe('I2 · D1 retained overrun during the coarse level', () => {
	it('sheds once and skips the fine solve of the replaced layout', async () => {
		const grid = {
			origin: [0, 0, 0] as [number, number, number],
			dimensions: [2, 2, 2] as [number, number, number],
			spacing: 4,
			count: 8,
			bounds: { min: [0, 0, 0] as [number, number, number], max: [4, 3, 4] as [number, number, number] },
			far: 8,
		};
		const display = (level: 'coarse' | 'fine') =>
			({
				level,
				irradiance: new Uint16Array(0),
				exponent: 1,
				surface: null,
				direct: null,
				weather: null,
				components: null,
				stats: { rays: 0, recast: 0, retained: 0, direct: null },
			}) as never;
		const levels: string[] = [];
		const client = {
			diffuse: async (job: { display: { level: 'coarse' | 'fine' } }) => {
				levels.push(job.display.level);
				return {
					status: 'published' as const,
					epoch: EPOCH,
					result: {
						display: display(job.display.level),
						quality: job.display.level === 'fine' ? 'qualified' : 'provisional',
						status: job.display.level === 'fine' ? 'converged' : 'unconverged',
						labels: [],
						work: {
							exchange: { rays: 1 },
							shadow: { rays: 0 },
							milliseconds: { solve: 0, display: 0 },
							retainedBytes: 0,
							// Retained transport over the 100-byte CPU limit.
							memory: { peak: 300, retained: 200 },
						},
					},
				};
			},
		};
		const capacity = createOpticalCapacity({ gpu: 2 ** 20, cpu: 100 });
		let halvings = 0;
		let requests = 0;
		const meter = transportMeter({ capacity: () => capacity, onPressure: () => (halvings++, true) });
		const roots: Object3D[] = [];
		const scene = new Scene();
		const stage = createD1Stage({
			owner: { backend: 'webgpu' } as never,
			receiver: { installDisplay: () => undefined, displayBytes: () => 0 } as never,
			roots: () => roots,
			scene: () => scene,
			surface: () => undefined,
			current: () => true,
			acceptedAt: () => 0,
			publish: () => undefined,
			request: () => void requests++,
			optical: client as never,
			meter,
		});
		const direct = {
			field: { sample: () => null },
			skyIrradiance: [0, 0, 0],
			opticalKey: 'k',
		} as never;
		await stage.run('k', 1, { sites: [], grid }, direct, new AbortController().signal);
		expect(levels).toEqual(['coarse']);
		expect(halvings).toBe(1);
		// The rebuild the shed queued solves both levels; still over, it sheds once more.
		await stage.run('k', 2, { sites: [], grid }, direct, new AbortController().signal);
		expect(levels).toEqual(['coarse', 'coarse']);
		expect(halvings).toBe(2);
	});
});
