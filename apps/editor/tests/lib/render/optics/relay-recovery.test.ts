// @vitest-environment node
/**
 * A relay that fails on a device that still works is replaced, a bounded number of times, by another
 * for the same worker. The real client, coordinator, controller and device service; only the worker
 * boundary and the GPU are stood in for.
 */
import { describe, expect, it } from 'vitest';
import { openRelayedDevice, type RelayPort } from '$lib/render/gpu-view/device-relay';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createWorldShelf } from '$lib/render/optics/world-shelf';
import { healthyDevice, MOST_RECOVERIES } from '$lib/render/optics/relay-recovery';
import { fakeDevice } from '../gpu-view/fake-device';
import { setup, SMALL_BUDGET, until, type WorkerHarnessOptions } from '../g4/stage-6a-worker-harness';

type View = ReturnType<typeof setup>;
const TEXTURE = 1;

/** A device that refuses the next buffer outright when told, and is well again after it. */
function breakable() {
	const real = fakeDevice();
	const state = { broken: false };
	const make = real.device.createBuffer.bind(real.device);
	(real.device as { createBuffer: unknown }).createBuffer = (from: never) => {
		if (state.broken) {
			state.broken = false;
			throw new Error('refused');
		}
		return make(from);
	};
	return { ...real, state };
}

async function solved(view: View) {
	await view.settle();
	view.frame();
	await until(() => view.controller.stats().published >= 1, 'publication');
	expect(view.frame().state).toBe('valid');
}
const relayOf = async (view: View) =>
	(await openRelayedDevice(view.worker().devicePort as unknown as RelayPort))!;

/** The worker's next command fails on the page. */
async function fail(view: View, real: ReturnType<typeof breakable>) {
	const device = await relayOf(view);
	const port = view.worker().devicePort;
	real.state.broken = true;
	device.createBuffer({ size: 64, usage: TEXTURE });
	const { reason } = (await device.lost) as { reason: string };
	return { device, port, reason };
}
const open = (real: ReturnType<typeof breakable>, more: WorkerHarnessOptions = {}) =>
	setup(SMALL_BUDGET, { canvasDevice: async () => real.device, ...more });

describe('a relay that failed on a device that works', () => {
	it('is replaced for the same worker, and the light is solved again', async () => {
		const real = breakable();
		const capacity = createOpticalCapacity();
		const view = open(real, { canvasCapacity: capacity });
		try {
			await solved(view);
			const thread = view.worker();
			const before = await relayOf(view);
			before.createBuffer({ size: 128, usage: TEXTURE });
			await before.queue.onSubmittedWorkDone();
			expect(real.alive.size).toBe(1);
			const key = view.queries.residencyKey();
			const port = view.worker().devicePort;
			real.state.broken = true;
			before.createBuffer({ size: 64, usage: TEXTURE });
			expect(await before.lost).toMatchObject({ reason: 'relay-failed' });
					await until(() => view.worker().devicePort !== port, 'another relay');
			expect(view.worker()).toBe(thread);
			expect(view.queries.relayRecoveries()).toBe(1);
			expect(view.queries.residencyKey()).not.toBe(key);
			// What was shown is withdrawn at once, and comes back by a new solve.
			expect(view.controller.stats().generationId).toBeNull();
			const next = await relayOf(view);
			expect(real.alive.size).toBe(0);
			next.createBuffer({ size: 32, usage: TEXTURE });
			await next.queue.onSubmittedWorkDone();
			expect(real.alive.size).toBe(1);
			// The relay that failed is fenced.
			before.createBuffer({ size: 32, usage: TEXTURE });
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(real.alive.size).toBe(1);
			view.frame();
			await until(() => view.controller.stats().published === 2, 'the light again');
			expect(view.frame().state).toBe('valid');
		} finally {
			view.dispose();
		}
	}, 120_000);

	it('stops the solve that was under way, and its late answer is not shown', async () => {
		const real = breakable();
		const view = open(real);
		try {
			await view.settle();
			view.frame();
			expect(view.controller.stats().running).toBe(true);
			await fail(view, real);
			await until(() => view.queries.relayRecoveries() === 1, 'another relay');
			expect(view.controller.stats().running).toBe(false);
			expect(view.controller.stats().published).toBe(0);
			view.frame();
			await until(() => view.controller.stats().published === 1, 'the light');
			expect(view.frame().state).toBe('valid');
			expect(view.controller.stats().starts).toBe(2);
		} finally {
			view.dispose();
		}
	}, 120_000);

	it('waits with the next one until the GPU is done with the last', async () => {
		const real = breakable();
		const retire: (() => void)[] = [];
		const view = open(real, {
			gpuCompletion: () => new Promise((resolve) => retire.push(() => resolve({ status: 'retired' }))),
		});
		try {
			await view.settle();
			const device = await relayOf(view);
			device.createBuffer({ size: 128, usage: TEXTURE });
			device.queue.submit([device.createCommandEncoder().finish()]);
			await until(() => view.coordinator.stats().activeGpuGroups === 1, 'the group');
			const port = view.worker().devicePort;
			real.state.broken = true;
			device.createBuffer({ size: 64, usage: TEXTURE });
			await device.lost;
					await until(() => view.worker().devicePort !== port, 'another relay');
			let named = false;
			const next = relayOf(view).then((made) => ((named = true), made));
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect([named, real.alive.size]).toEqual([false, 1]);
			retire.shift()!();
			expect((await next).limits).toEqual(real.device.limits);
			expect(real.alive.size).toBe(0);
		} finally {
			for (const done of retire) done();
			view.dispose();
		}
	}, 120_000);

	it('is replaced a few times for one World', async () => {
		const real = breakable();
		const view = open(real);
		try {
			await view.settle();
			for (let round = 1; round <= MOST_RECOVERIES; round++) {
				const { port } = await fail(view, real);
				await until(() => view.worker().devicePort !== port, 'another relay');
				expect(view.queries.relayRecoveries()).toBe(round);
			}
			const { port } = await fail(view, real);
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(view.worker().devicePort).toBe(port);
			expect(view.queries.relayRecoveries()).toBe(MOST_RECOVERIES);
		} finally {
			view.dispose();
		}
	}, 120_000);

	it('leaves the World without caustics once no other is tried, until the World changes', async () => {
		const real = breakable();
		const view = open(real);
		try {
			await solved(view);
			for (let round = 1; round <= MOST_RECOVERIES; round++) {
				const { port } = await fail(view, real);
				await until(() => view.worker().devicePort !== port, 'another relay');
			}
			const { port } = await fail(view, real);
			await until(() => view.queries.relayFailed(), 'the last relay to be given up');
			const { starts } = view.controller.stats();
			for (let frame = 0; frame < 3; frame++) {
				expect(view.frame().state).not.toBe('valid');
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			expect(view.controller.stats()).toMatchObject({
				starts,
				running: false,
				generationId: null,
				lastReason: 'relay-failed',
			});
			view.queries.invalidate();
			await until(() => view.worker().devicePort !== port, 'another relay');
			expect(view.queries.relayFailed()).toBe(false);
			await view.settle();
			view.frame();
			await until(() => view.controller.stats().generationId !== null, 'the light again');
			expect(view.frame().state).toBe('valid');
		} finally {
			view.dispose();
		}
	}, 120_000);

	it('goes along with its World to the next view', async () => {
		const [ofStage, ofPreview] = [breakable(), breakable()];
		const shelf = createWorldShelf();
		const stage = open(ofStage, { shelf });
		const preview = open(ofPreview, { shelf });
		try {
			await solved(stage);
			const { port } = await fail(stage, ofStage);
			await until(() => stage.worker().devicePort !== port, 'another relay');
			stage.frame();
			await until(() => stage.controller.stats().published === 2, 'the light again');
			const generation = stage.controller.stats().generationId;
			expect(stage.queries.handOver()).toBe(true);
			await expect(preview.settle()).rejects.toThrow('superseded');
			await preview.settle();
			expect(preview.frame().state).toBe('valid');
			expect(preview.controller.stats()).toMatchObject({ generationId: generation, starts: 0 });
		} finally {
			stage.dispose();
			preview.dispose();
		}
	}, 120_000);
});

describe('whether a device still works', () => {
	const now = Promise.resolve();
	it('is known by work that it takes without an error', async () => {
		const real = fakeDevice();
		expect(await healthyDevice(real.device, now)).toBe(real.device);
		expect(real.alive.size).toBe(0);
		real.failNext('no room');
		expect(await healthyDevice(real.device, now)).toBeNull();
		expect(await healthyDevice(null, now)).toBeNull();
	});
	it('is no longer asked once it is lost, also when its work never retires', async () => {
		const real = fakeDevice();
		const asked = healthyDevice(real.device, new Promise(() => {}));
		real.lose({ reason: 'destroyed' });
		expect(await asked).toBeNull();
	});
});
