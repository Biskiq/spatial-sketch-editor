import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Scene } from 'three';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createOpticalCoordinator } from '$lib/render/optics/coordinator';
import type { ResidentPassLoan } from '$lib/render/gpu-view/device';
import type { GpuRetirement } from '$lib/render/optics/gpu-completion';
import { inGpuSlot } from '$lib/render/optics/gpu-slot';
import {
	createDisplayDenoiser,
	denoiserBytes,
	type DisplayDenoiser,
} from '$lib/render/transport/display-denoiser';
import { createGuideImages, GUIDE_CHANNELS } from '$lib/render/transport/guide-images';
import type { TraceJob, TraceOutcome, TracePass } from '$lib/render/transport/host';
import { createG3Stage, REST_MS } from '$lib/render/transport/stage';

/** What the network does with the device it was given. */
const network = vi.hoisted(() => ({
	load: async (_: { queue: { writeBuffer(...of: unknown[]): void } }) => {},
	denoiseTextures: async (_: object) => {},
}));
vi.mock('denoiser/core', () => ({
	Denoiser: class {
		constructor(private readonly of: { runtime: { device: never } }) {}
		ensureEngine = () => network.load(this.of.runtime.device);
		denoiseTextures = (images: object) => network.denoiseTextures(images);
		destroyDevice() {}
	},
}));
vi.mock('denoiser/wgsl', () => ({
	WgslRuntime: class {
		readonly device: unknown;
		constructor(of: { device: unknown }) {
			this.device = of.device;
		}
	},
}));

const EPOCH = { source: 1, acceptance: 1, geometry: 1 } as never;

const passOf = (view: string, spp: number, final: boolean): TracePass => ({
	view,
	width: 48,
	height: 32,
	spp,
	samples: spp * 48 * 32,
	radiance: new Float32Array(48 * 32 * 4).fill(1),
	guides: new Float32Array(48 * 32 * GUIDE_CHANNELS),
	owned: 48 * 32,
	unresolved: 0,
	final,
	labels: [],
	closure: 'd1',
	stats: {} as never,
	milliseconds: 1,
	bytes: 0,
});

describe('guide images', () => {
	it('average the colour and normal of what a pixel sees, and stay plain without a surface', () => {
		const shading = new Map([['oak', { rho: [0.5, 0.4, 0.3], f0: [0.04, 0.04, 0.04], metalness: 0 }]]);
		const guides = createGuideImages(2, 1, shading as never);
		const bounce = { surface: 'floor|oak|diffuse', normal: [0, 1, 0] };
		guides.add(0, bounce as never);
		guides.add(0, bounce as never);
		guides.add(1, null);
		const means = guides.read(Uint32Array.of(2, 1));
		[0.54, 0.44, 0.34, 0, 1, 0, 1, 1, 1, 0, 0, 0].forEach((v, i) => expect(means[i]).toBeCloseTo(v, 6));
	});
});

describe('display denoiser', () => {
	const pass = passOf('v', 1, true);

	it('leaves the pass as it is without WebGPU or half floats', async () => {
		const none = createDisplayDenoiser({ device: () => null, capacity: () => null, owner: 'd' });
		expect(await none.clean(pass)).toBeNull();
		expect(none.status().skipped).toBe('no-webgpu');
		const device = { features: new Set<string>() };
		const plain = createDisplayDenoiser({ device: () => device, capacity: () => null, owner: 'd' });
		expect(await plain.clean(pass)).toBeNull();
		expect(plain.status().skipped).toBe('no-shader-f16');
	});

	it('allocates nothing when the optical budget has no room', async () => {
		const createTexture = vi.fn();
		const device = { features: new Set(['shader-f16']), createTexture };
		const capacity = createOpticalCapacity({ gpu: denoiserBytes(48, 32) - 1, cpu: 1024 });
		const denoiser = createDisplayDenoiser({
			device: () => device,
			capacity: () => capacity,
			owner: 'd',
		});
		expect(await denoiser.clean(pass)).toBeNull();
		expect(denoiser.status().skipped).toBe('optical-budget');
		expect(createTexture).not.toHaveBeenCalled();
	});

	it('gives its budget back when it fails, and shows the pass as traced', async () => {
		const createTexture = () => {
			throw new Error('lost');
		};
		const device = { features: new Set(['shader-f16']), createTexture };
		const capacity = createOpticalCapacity({ gpu: 2 ** 30, cpu: 1024 });
		const denoiser = createDisplayDenoiser({
			device: () => device,
			capacity: () => capacity,
			owner: 'd',
		});
		expect(await denoiser.clean(pass)).toBeNull();
		expect(denoiser.status().skipped).toBe('lost');
		denoiser.rest();
		await denoiser.clean(pass); // the queue ran the release first
		denoiser.dispose();
		await Promise.resolve();
		await Promise.resolve();
		expect(capacity.stats().used.gpu).toBe(0);
	});
});

describe('the turn of the display denoiser at the GPU slot', () => {
	const pass = passOf('v', 1, true);
	afterEach(() => {
		network.load = async () => {};
		network.denoiseTextures = async () => {};
	});
	const turn = () => new Promise((resolve) => setImmediate(resolve));
	/** Waits for something that has to happen, however long a busy machine takes over it. */
	const until = async (happened: () => boolean) => {
		while (!happened()) await turn();
	};
	/** What must not happen would have by now: with the modules loaded nothing here waits for a clock. */
	const settled = async () => {
		for (let i = 0; i < 50; i++) await turn();
	};
	// Loading a module takes as long as the disk does.
	beforeAll(() => Promise.all([import('denoiser/core'), import('denoiser/wgsl')]));

	/** A device that writes down the work of its queue, and the real slot, whose GPU finishes when told. */
	function setup(lend?: () => ResidentPassLoan | null) {
		const log: string[] = [];
		network.load = async (device) => {
			log.push('load');
			device.queue.writeBuffer({}, 0, new Uint8Array(4));
		};
		network.denoiseTextures = async () => {
			log.push('network');
			await turn();
		};
		const nothing = () => ({});
		let lose!: () => void;
		const device = {
			features: new Set(['shader-f16']),
			lost: new Promise<void>((resolve) => (lose = resolve)),
			queue: {
				writeBuffer: () => void log.push('weights'),
				writeTexture: () => void log.push('image'),
				submit: () => void log.push('submit'),
				onSubmittedWorkDone: async () => {},
			},
			createTexture: () => ({ createView: nothing, destroy: () => void log.push('destroy') }),
			createShaderModule: nothing,
			createComputePipeline: () => ({ getBindGroupLayout: nothing }),
			createBindGroup: nothing,
			createCommandEncoder: () => ({
				beginComputePass: () => ({
					setPipeline() {},
					setBindGroup() {},
					dispatchWorkgroups() {},
					end() {},
				}),
				finish: nothing,
			}),
		};
		const retire: ((how: GpuRetirement) => void)[] = [];
		const coordinator = createOpticalCoordinator({
			gpuCompletion: () => new Promise((resolve) => retire.push(resolve)),
		});
		const inSlot = (work: () => void | Promise<void>) =>
			inGpuSlot(
				coordinator,
				() => ({
					epoch: { source: 1, acceptance: 1, geometry: 1 },
					deviceGeneration: 0,
					producer: 'optical-gpu',
					purpose: 'refined',
					targetKey: 'gpu',
					dependencySignature: '1',
					qualityKey: '',
				}) as never,
				() => false,
				work,
			);
		const capacity = createOpticalCapacity();
		const denoiser = createDisplayDenoiser({
			device: () => device,
			capacity: () => capacity,
			owner: 'd',
			group: inSlot,
			...(lend ? { residentTextures: lend } : {}),
		});
		return { denoiser, log, coordinator, capacity, inSlot, retire, lose };
	}
	const ALL = ['weights', 'image', 'image', 'image', 'network', 'submit'];

	it('gives the queue nothing while the worker has the slot, then all in one group', async () => {
		const { denoiser, log, inSlot, retire, coordinator } = setup();
		await inSlot(() => {});
		const clean = denoiser.clean(pass);
		await until(() => log.includes('load'));
		await settled();
		// Loading waits for nobody, but what it writes does.
		expect(log).toEqual(['load']);
		retire.shift()!({ status: 'retired' });
		await until(() => retire.length > 0);
		expect(log.slice(1)).toEqual(ALL);
		let others = false;
		void inSlot(() => void (others = true));
		await settled();
		expect(others).toBe(false);
		retire.shift()!({ status: 'retired' });
		expect(await clean).not.toBeNull();
		await until(() => retire.length > 0);
		expect(others).toBe(true);
		expect(coordinator.stats().peakActiveGpuGroups).toBe(1);
		expect(denoiser.status()).toMatchObject({ cleaned: 1, skipped: null });
		retire.shift()!({ status: 'retired' });
	});

	it('shows the pass as traced, and keeps its memory charged, when its work does not retire', async () => {
		const { denoiser, log, capacity, retire, lose } = setup();
		const clean = denoiser.clean(pass);
		await until(() => retire.length > 0);
		retire.shift()!({ status: 'unconfirmed', reason: 'timeout' });
		expect(await clean).toBeNull();
		expect(denoiser.status().skipped).toContain('unconfirmed');
		denoiser.dispose();
		await settled();
		expect(log).not.toContain('destroy');
		expect(capacity.stats().used.gpu).toBe(denoiserBytes(48, 32));
		lose();
		await until(() => log.includes('destroy'));
		await settled();
		expect(log).toContain('destroy');
		expect(capacity.stats().used.gpu).toBe(0);
	});

	it('holds the images of a pass from its arrival until the GPU has retired the work on them', async () => {
		const lent = { alive: false, times: 0 };
		const texture = () => ({
			createView() {
				if (!lent.alive) throw new Error('destroyed-texture');
				return {};
			},
			destroy() {},
		});
		const { denoiser, log, inSlot, retire } = setup(() => {
			lent.alive = true;
			lent.times += 1;
			return {
				color: texture() as never,
				albedo: texture() as never,
				normal: texture() as never,
				release: () => void (lent.alive = false),
			};
		});
		// The worker has the slot when the pass arrives.
		await inSlot(() => {});
		const clean = denoiser.clean({ ...pass, residentKey: 'pass', radiance: new Float32Array() });
		expect(lent).toEqual({ alive: true, times: 1 });
		await until(() => log.includes('load'));
		retire.shift()!({ status: 'retired' });
		await until(() => retire.length > 0);
		await settled();
		expect(log).toContain('submit');
		expect(lent.alive).toBe(true);
		retire.shift()!({ status: 'retired' });
		expect(await clean).not.toBeNull();
		expect(lent).toEqual({ alive: false, times: 1 });
	});

	it('returns the images it never came to read', async () => {
		let alive = true;
		const { denoiser, retire, inSlot } = setup(() => ({ release: () => void (alive = false) }));
		await inSlot(() => {});
		const clean = denoiser.clean({ ...pass, residentKey: 'pass' });
		denoiser.dispose();
		retire.shift()!({ status: 'retired' });
		await until(() => !alive || retire.length > 0);
		retire.shift()?.({ status: 'retired' });
		expect(await clean).toBeNull();
		expect(alive).toBe(false);
	});

	it('never writes the tile on screen, and frees it only once another is shown', async () => {
		const { denoiser, retire, log } = setup();
		const clean = async (of = pass) => {
			const tile = denoiser.clean(of);
			await until(() => retire.length > 0);
			retire.shift()!({ status: 'retired' });
			return (await tile)!;
		};
		const first = await clean();
		denoiser.shown(first);
		// These come while the view refuses what it gets: the first stays on screen.
		const second = await clean();
		expect(second).not.toBe(first);
		expect(await clean()).toBe(second);
		expect(await clean()).toBe(second);
		denoiser.shown(second);
		expect(await clean()).toBe(first);

		// Another size: three inputs, a clean image and the tile that is not shown go now.
		const other = await clean({ ...pass, width: 24, height: 16 });
		expect(log.filter((step) => step === 'destroy')).toHaveLength(5);
		denoiser.shown(other);
		expect(log.filter((step) => step === 'destroy')).toHaveLength(6);
		denoiser.dispose();
		await until(() => log.filter((step) => step === 'destroy').length === 12);
	});

	it('gives the slot back when the network fails', async () => {
		const { denoiser, inSlot, retire } = setup();
		network.denoiseTextures = async () => {
			throw new Error('network failed');
		};
		const clean = denoiser.clean(pass);
		await until(() => retire.length > 0);
		retire.shift()!({ status: 'retired' });
		expect(await clean).toBeNull();
		expect(denoiser.status().skipped).toBe('network failed');
		expect((await inSlot(() => {}))!.error).toBeNull();
		await until(() => retire.length > 0);
		retire.shift()!({ status: 'retired' });
	});

	it('does not touch the queue when it went away while it waited', async () => {
		const { denoiser, log, inSlot, retire } = setup();
		await inSlot(() => {});
		const clean = denoiser.clean(pass);
		await until(() => log.includes('load'));
		await settled();
		denoiser.dispose();
		retire.shift()!({ status: 'retired' });
		await until(() => retire.length > 0);
		retire.shift()!({ status: 'retired' });
		expect(await clean).toBeNull();
		expect(log.filter((line) => ALL.includes(line))).toEqual([]);
	});

	it('finds in the library the step that loads the network', async () => {
		const { Denoiser } = await vi.importActual<typeof import('denoiser/core')>('denoiser/core');
		expect(typeof (Denoiser.prototype as unknown as Record<string, unknown>).ensureEngine).toBe(
			'function',
		);
	});
});

describe('stage with a display denoiser', () => {
	afterEach(() => vi.useRealTimers());

	function harness() {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		const jobs: {
			job: TraceJob;
			onPass: (o: TraceOutcome) => void;
			resolve: (o: TraceOutcome) => void;
		}[] = [];
		const cleaning: { pass: TracePass; done: (tile: object | null) => void }[] = [];
		const denoiser = {
			clean: (pass: TracePass) =>
				new Promise<object | null>((done) => cleaning.push({ pass, done })),
			shown: vi.fn(),
			rest: vi.fn(),
			dispose: vi.fn(),
			status: () => ({ cleaned: 0, skipped: null, milliseconds: 0, bytes: 0 }),
		} satisfies DisplayDenoiser;
		const camera = new PerspectiveCamera(40, 1.5, 0.1, 100);
		const scene = new Scene();
		const seen: TracePass[] = [];
		const invalidate = vi.fn();
		const stage = createG3Stage({
			client: {
				epoch: () => EPOCH,
				trace: (job, onPass) => new Promise((resolve) => jobs.push({ job, onPass, resolve })),
			},
			scene: () => scene,
			camera: () => camera,
			roots: () => [],
			settled: () => ({ serial: 1, sources: { key: 's' }, reflectance: [], labels: [] }) as never,
			size: () => [48, 32],
			denoiser,
			onPass: (pass) => seen.push(pass),
			invalidate,
		});
		const settle = async () => {
			stage.frame();
			vi.advanceTimersByTime(REST_MS + 1);
			stage.frame();
			await Promise.resolve();
		};
		const flush = async () => {
			for (let i = 0; i < 8; i++) await Promise.resolve();
		};
		const outcome = (spp: number, final: boolean): TraceOutcome => ({
			status: 'pass',
			epoch: EPOCH,
			pass: passOf(jobs.at(-1)!.job.view.key, spp, final),
		});
		return { stage, scene, invalidate, jobs, cleaning, denoiser, camera, seen, settle, flush, outcome };
	}

	it('shows the cleaned tile, reports the traced pass, and rests after the last one', async () => {
		const h = harness();
		await h.settle();
		const last = h.outcome(4, true);
		h.jobs[0]!.resolve(last);
		await h.flush();
		expect(h.stage.stats().shown).toBe(false);
		const tile = {};
		h.cleaning[0]!.done(tile);
		await h.flush();
		expect(h.stage.stats()).toMatchObject({ shown: true, finals: 1, textureBytes: 48 * 32 * 16 });
		expect(h.denoiser.shown.mock.calls).toEqual([[tile]]);
		const { colorNode } = h.stage.overlay.material as unknown as { colorNode: object };
		expect(colorNode).toBeTruthy();
		expect(h.seen[0]).toBe(last.status === 'pass' && last.pass);
		expect(h.denoiser.rest).toHaveBeenCalledTimes(1);
		await h.settle();
		expect(h.jobs).toHaveLength(1);
	});

	it('comes over the drawn picture little by little, and goes at once', async () => {
		const h = harness();
		await h.settle();
		h.jobs[0]!.resolve(h.outcome(4, true));
		await h.flush();
		h.cleaning[0]!.done({});
		await h.flush();
		const { overlay } = h.stage;
		const { colorNode } = overlay.material as unknown as { colorNode: { bNode: { value: number } } };
		const draw = () => {
			overlay.onBeforeRender(
				null as never,
				h.scene,
				h.camera,
				null as never,
				null as never,
				null as never,
			);
			return colorNode.bNode.value;
		};
		const shares: number[] = [];
		const asked = h.invalidate.mock.calls.length;
		for (let i = 0; i < 40; i++) {
			h.stage.frame();
			shares.push(draw());
			vi.advanceTimersByTime(20);
		}
		const steps = shares.map((share, i) => share - (shares[i - 1] ?? 0));
		expect(Math.max(...steps)).toBeLessThanOrEqual(1 / 30 + 1e-9);
		expect(steps[0]).toBeGreaterThan(0);
		expect(shares.at(-1)).toBe(1);
		// It asks for a frame before each draw until all of it is there, and then for no more.
		const draws = shares.findIndex((share) => share === 1) + 1;
		expect(h.invalidate.mock.calls.length - asked).toBe(draws);
		// A picture to keep has all of it from the start.
		h.camera.position.x += 1;
		h.stage.frame();
		expect(overlay.visible).toBe(false);
		await h.settle();
		h.jobs[1]!.resolve(h.outcome(4, true));
		await h.flush();
		h.cleaning.at(-1)!.done({});
		await h.flush();
		overlay.userData.whole = true;
		expect(draw()).toBe(1);
		overlay.userData.whole = false;
		expect(draw()).toBeLessThan(0.1);
	});

	it('shows the pass as traced when it cannot be cleaned', async () => {
		const h = harness();
		await h.settle();
		h.jobs[0]!.resolve(h.outcome(4, true));
		await h.flush();
		h.cleaning[0]!.done(null);
		await h.flush();
		expect(h.stage.stats()).toMatchObject({ shown: true, textureBytes: 48 * 32 * 8 });
	});

	it('never shows a tile whose view changed while it was cleaned', async () => {
		const h = harness();
		await h.settle();
		h.jobs[0]!.onPass(h.outcome(1, false));
		h.jobs[0]!.resolve(h.outcome(4, true));
		await h.flush();
		h.camera.position.x += 1;
		h.stage.frame();
		for (const { done } of h.cleaning) done({});
		await h.flush();
		expect(h.stage.stats()).toMatchObject({ shown: false, published: 0 });
		await h.settle();
		expect(h.jobs).toHaveLength(2);
	});
});
