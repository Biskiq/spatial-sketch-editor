/**
 * G3 view-tile host and main-thread stage: ownership (one producer per
 * pixel), progressive passes, cancellation, epoch and view identity, and the
 * stage's invalidation across camera motion, Undo (a new epoch) and dispose.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, MeshStandardMaterial, PerspectiveCamera, Scene } from 'three';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { Epoch } from '$lib/render/optics/types';
import { createTraceHost, type TraceJob, type TraceOutcome, type TracePass } from '$lib/render/transport/host';
import { createG3Stage, REST_MS, type TraceClient } from '$lib/render/transport/stage';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';
import { uniformSky } from '../diffuse/fixtures';
import { glass, world } from './fixtures';

const EPOCH: Epoch = { project: 'g3', source: 1, assets: 0, acceptance: 1 };
const L = 2;
const sources = {
	fog: [],
	skyIrradiance: [0, 0, 0],
	sky: uniformSky(L),
	lights: [],
	key: 'sky',
} as unknown as DiffuseSources & D1Settled['sources'];

function view(width: number, height: number) {
	const camera = new PerspectiveCamera(40, width / height, 0.1, 100);
	camera.position.set(0, 0, 6);
	camera.lookAt(0, 0, 0);
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();
	return {
		key: `v${width}x${height}`,
		width,
		height,
		inverseProjection: camera.projectionMatrixInverse.elements.slice(),
		world: camera.matrixWorld.elements.slice(),
	};
}

async function scene() {
	const floor = new MeshStandardMaterial();
	const built = await world([
		// A glass box in the middle third of the view, a diffuse wall behind it.
		{ geometry: new BoxGeometry(1, 1, 1), material: createOpticalSolidMaterial(glass()), at: [0, 0, 0] },
		{ geometry: new BoxGeometry(20, 20, 0.5), material: floor, at: [0, 0, -3] },
	]);
	const shading: TraceJob['shading'] = [
		[floor.uuid, { rho: [0.5, 0.5, 0.5], f0: [0.04, 0.04, 0.04], roughness: 1, metalness: 0, emission: [0, 0, 0], labels: [] }],
	];
	return { ...built, shading };
}

describe('G3 trace host', () => {
	it('gives samples beyond the whole passes to a share of the pixels, and does not touch the passes before', async () => {
		const { scene: s, shading } = await scene();
		const run = async (refinement?: TraceJob['refinement']) => {
			const passes: TracePass[] = [];
			const out = await createTraceHost(s, () => null).run(
				1,
				EPOCH,
				{ view: view(48, 32), sources, shading, passes: [1, 4, 16], ...(refinement ? { refinement } : {}) },
				(p) => p.status === 'pass' && passes.push(p.pass),
			);
			if (out.status === 'pass') passes.push(out.pass);
			return passes;
		};
		const whole = await run();
		const part = await run({ whole: 4, share: 0.25 });
		expect(part[1]!.radiance).toEqual(whole[1]!.radiance);
		expect(whole[2]!.samples).toBe(whole[2]!.owned * 16);
		const [, before, after] = part as [TracePass, TracePass, TracePass];
		expect(after.samples).toBe(after.owned * 4 + Math.ceil(after.owned * 0.25) * 12);
		expect([after.spp, after.final, after.owned]).toEqual([16, true, before.owned]);
	});

	it('owns exactly the pixels whose centre ray meets the solid and publishes cumulative passes', async () => {
		const { scene: s, shading } = await scene();
		const host = createTraceHost(s, () => null);
		const passes: TraceOutcome[] = [];
		const out = await host.run(1, EPOCH, { view: view(48, 32), sources, shading, passes: [1, 4] }, (p) =>
			passes.push(p),
		);
		expect(passes.map((p) => p.status === 'pass' && p.pass.spp)).toEqual([1]);
		expect(out.status).toBe('pass');
		if (out.status !== 'pass') return;
		const { pass } = out;
		expect(pass.final).toBe(true);
		expect(pass.spp).toBe(4);
		// The box (1 m at 6 m, 40° fov over 32 px) covers ≈ 7.6 px tall; wall pixels stay raster.
		let owned = 0;
		for (let i = 3; i < pass.radiance.length; i += 4) owned += pass.radiance[i]!;
		expect(owned).toBe(pass.owned);
		expect(pass.owned).toBeGreaterThan(30);
		expect(pass.owned).toBeLessThan(48 * 32 * 0.1);
		// Unowned pixels carry no radiance at all (no second producer).
		for (let i = 0; i < pass.radiance.length; i += 4)
			if (pass.radiance[i + 3] === 0) expect(pass.radiance[i]).toBe(0);
		// No D1 closure was offered: the tile traces indirect itself and says so.
		expect(pass.closure).toBe('traced');
		expect(pass.labels).toEqual(expect.arrayContaining(['closure-unavailable', 'traced-indirect']));
	});

	it('is deterministic per view key (continuation across chunks and runs)', async () => {
		const { scene: s, shading } = await scene();
		const host = createTraceHost(s, () => null);
		const job = { view: view(24, 16), sources, shading, passes: [3] };
		const a = await host.run(1, EPOCH, job, () => {});
		const b = await host.run(2, EPOCH, job, () => {});
		expect(a.status === 'pass' && b.status === 'pass').toBe(true);
		if (a.status === 'pass' && b.status === 'pass') expect(b.pass.radiance).toEqual(a.pass.radiance);
	});

	it('stops on cancel, on a superseding install, and refuses an obsolete epoch', async () => {
		const { scene: s, shading } = await scene();
		const host = createTraceHost(s, () => null);
		const job = { view: view(96, 64), sources, shading, passes: [64] };
		const running = host.run(1, EPOCH, job, () => {});
		host.cancel(1);
		expect(await running).toMatchObject({ status: 'cancelled' });
		const interrupted = host.run(2, EPOCH, job, () => {});
		host.interrupt();
		expect(await interrupted).toMatchObject({ status: 'cancelled' });
		const old = await host.run(3, { ...EPOCH, acceptance: 0 }, job, () => {});
		expect(old).toMatchObject({ status: 'superseded', reason: 'obsolete-acceptance' });
	});

	it('refuses a D1 closure whose reflectance differs from the tile’s shading', async () => {
		const { scene: s, shading } = await scene();
		const host = createTraceHost(s, () => ({
			closure: { radiance: () => [1, 1, 1], patches: 1 },
			reflectance: JSON.stringify([[shading[0]![0], { rho: [0.9, 0.9, 0.9] }]]),
		}));
		const out = await host.run(1, EPOCH, { view: view(24, 16), sources, shading, passes: [1] }, () => {});
		expect(out.status === 'pass' && out.pass.labels).toEqual(
			expect.arrayContaining(['closure-reflectance-mismatch', 'traced-indirect']),
		);
	});
});

describe('G3 stage lifetime', () => {
	afterEach(() => vi.useRealTimers());

	function harness() {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		let epoch: Epoch = EPOCH;
		const jobs: { job: TraceJob; signal?: AbortSignal; resolve: (o: TraceOutcome) => void }[] = [];
		const client: TraceClient = {
			epoch: () => epoch,
			trace: (job, _onPass, signal) =>
				new Promise((resolve) => {
					jobs.push({ job, signal, resolve });
					signal?.addEventListener('abort', () =>
						resolve({ status: 'cancelled', epoch, reason: 'cancelled' }),
					);
				}),
		};
		const camera = new PerspectiveCamera(40, 1.5, 0.1, 100);
		camera.position.set(0, 0, 6);
		const world3 = new Scene();
		let settled: D1Settled | null = { serial: 1, sources, reflectance: [], labels: [] };
		let updating = false;
		const stage = createG3Stage({
			client,
			scene: () => world3,
			camera: () => camera,
			roots: () => [],
			settled: () => settled,
			size: () => [48, 32],
			caustic: { read: () => null, updating: () => updating },
			invalidate: () => {},
		});
		const pass = (job: TraceJob): TraceOutcome => ({
			status: 'pass',
			epoch,
			pass: {
				view: job.view.key,
				width: 48,
				height: 32,
				spp: 1,
				samples: 1,
				radiance: new Float32Array(48 * 32 * 4).fill(1),
				guides: new Float32Array(0),
				owned: 48 * 32,
				unresolved: 0,
				final: true,
				labels: [],
				closure: 'd1',
				stats: {} as never,
				milliseconds: 1,
				bytes: 0,
			},
		});
		const settle = async () => {
			stage.frame();
			vi.advanceTimersByTime(REST_MS + 1);
			stage.frame();
			await Promise.resolve();
		};
		return {
			stage,
			jobs,
			camera,
			pass,
			settle,
			setEpoch: (e: Epoch) => (epoch = e),
			setSettled: (s: D1Settled | null) => (settled = s),
			setUpdating: (value: boolean) => (updating = value),
			world: world3,
		};
	}

	it('requests only after the view rests, and shows the tile for exactly that view', async () => {
		const h = harness();
		h.stage.frame();
		expect(h.jobs).toHaveLength(0); // still inside REST_MS of the first frame
		await h.settle();
		expect(h.jobs).toHaveLength(1);
		h.jobs[0]!.resolve(h.pass(h.jobs[0]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);
		expect(h.stage.overlay.parent).toBe(h.world);
	});

	it('leaves the worker to a running caustic update, then traces once', async () => {
		const h = harness();
		await h.settle();
		expect(h.jobs).toHaveLength(1);
		h.setUpdating(true);
		await h.settle();
		expect(h.jobs[0]!.signal?.aborted).toBe(true);
		expect(h.jobs).toHaveLength(1);

		h.setUpdating(false);
		await h.settle();
		expect(h.jobs).toHaveLength(2);
		h.jobs[1]!.resolve(h.pass(h.jobs[1]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);
		expect(h.stage.stats().last?.final).toBe(true);
		await h.settle();
		expect(h.jobs).toHaveLength(2);
	});

	it('camera motion hides the tile, aborts the job and restarts only at rest', async () => {
		const h = harness();
		await h.settle();
		const first = h.jobs[0]!;
		h.camera.position.x += 0.1;
		h.stage.frame();
		expect(first.signal?.aborted).toBe(true);
		expect(h.jobs).toHaveLength(1);
		await h.settle();
		expect(h.jobs).toHaveLength(2);
		expect(h.jobs[1]!.job.view.key).not.toBe(first.job.view.key);
	});

	it('an Undo (new epoch) hides a shown tile on the next frame and traces the new epoch', async () => {
		const h = harness();
		await h.settle();
		h.jobs[0]!.resolve(h.pass(h.jobs[0]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);
		h.setEpoch({ ...EPOCH, source: 2 });
		h.stage.frame();
		expect(h.stage.stats().shown).toBe(false);
		await h.settle();
		expect(h.jobs).toHaveLength(2);
	});

	it('a new D1 serial or no settled D1 hides the tile; dispose detaches once', async () => {
		const h = harness();
		await h.settle();
		h.jobs[0]!.resolve(h.pass(h.jobs[0]!.job));
		await Promise.resolve();
		await Promise.resolve();
		h.setSettled({ serial: 2, sources, reflectance: [], labels: [] });
		h.stage.frame();
		expect(h.stage.stats().shown).toBe(false);
		h.setSettled(null);
		h.stage.frame();
		expect(h.jobs.at(-1)!.signal?.aborted ?? true).toBe(true);
		h.stage.dispose();
		h.stage.dispose();
		expect(h.stage.overlay.parent).toBeNull();
	});
});
