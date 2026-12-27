// @vitest-environment node
/**
 * G4 Stage 6b WS8 · Stage and Preview take turns on one solved world.
 *
 * The real client, scene host and caustic controller on both sides; only the worker boundary is in
 * process. What must hold: the next view shows the same light without solving it again, under the
 * epoch it was solved in, and never when anything that light depends on differs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drawableIdOf } from '$lib/render/optics/drawable-id';
import { createWorldShelf, matchDrawables } from '$lib/render/optics/world-shelf';
import { openRelayedDevice, type RelayPort } from '$lib/render/gpu-view/device-relay';
import { fakeDevice } from '../gpu-view/fake-device';
import { setup, SMALL_BUDGET, until } from './stage-6a-worker-harness';

type View = ReturnType<typeof setup>;

async function solved(view: View): Promise<string> {
	await view.settle();
	view.frame();
	await until(() => view.controller.stats().published === 1, 'publication');
	expect(view.frame().state).toBe('valid');
	return view.controller.stats().generationId!;
}

/** The first job of a view finds the world on the shelf; the driver then asks again. */
async function settleAgain(view: View): Promise<void> {
	await expect(view.settle()).rejects.toThrow('superseded');
	await view.settle();
}

describe('a solved world handed from view to view', () => {
	afterEach(() => vi.useRealTimers());

	it('goes to the next view as it is, and back', async () => {
		const shelf = createWorldShelf();
		const stage = setup(SMALL_BUDGET, { shelf });
		const preview = setup(SMALL_BUDGET, { shelf });
		try {
			const generation = await solved(stage);
			const epoch = stage.queries.epoch();
			const worker = stage.worker();
			expect(stage.queries.handOver()).toBe(true);
			expect(shelf.holds()).toBe(true);
			// The view that left it shows nothing of it any more.
			expect(stage.controller.read()).toBeNull();
			expect(stage.queries.residencyKey()).toBeNull();

			await settleAgain(preview);
			expect(shelf.holds()).toBe(false);
			expect(preview.queries.epoch()).toEqual(epoch);
			expect(preview.frame().state).toBe('valid');
			expect(preview.controller.stats()).toMatchObject({ generationId: generation, starts: 0 });
			expect(drawableIdOf(preview.floorMaterial)).toBe(stage.floorMaterial.uuid);
			expect(worker.terminated).toBe(false);

			expect(preview.queries.handOver()).toBe(true);
			await settleAgain(stage);
			expect(stage.frame().state).toBe('valid');
			expect(stage.controller.stats()).toMatchObject({ generationId: generation, starts: 1 });
		} finally {
			stage.dispose();
			preview.dispose();
		}
	}, 120_000);

	it('outlives the view that solved it', async () => {
		const shelf = createWorldShelf();
		const stage = setup(SMALL_BUDGET, { shelf });
		const preview = setup(SMALL_BUDGET, { shelf });
		try {
			const generation = await solved(stage);
			stage.dispose();
			await settleAgain(preview);
			expect(preview.frame().state).toBe('valid');
			expect(preview.controller.stats().generationId).toBe(generation);
			// It is this view's now: an edit here ends it like any other.
			preview.mirrorMaterial.roughness = 0.1;
			expect(preview.frame().state).not.toBe('valid');
		} finally {
			preview.dispose();
		}
	}, 120_000);

	it.each([
		{ first: 'stays', left: false, crash: 'after' },
		{ first: 'is gone', left: true, crash: 'after' },
		{ first: 'stays', left: false, crash: 'on the shelf' },
	])(
		'has the device of the view that shows it when its worker is replaced $crash; the first view $first',
		async ({ left, crash }) => {
			const shelf = createWorldShelf();
			const [ofStage, ofPreview] = [fakeDevice(), fakeDevice()];
			const stage = setup(SMALL_BUDGET, { shelf, canvasDevice: async () => ofStage.device });
			const preview = setup(SMALL_BUDGET, { shelf, canvasDevice: async () => ofPreview.device });
			const deviceOf = async (view: View) => {
				const port = view.worker().devicePort as unknown as RelayPort;
				return (await openRelayedDevice(port))!;
			};
			try {
				await solved(stage);
				const moved = stage.worker();
				const die = () => moved.onerror!({ message: 'crash' });
				if (left) stage.dispose();
				else expect(stage.queries.handOver()).toBe(true);
				if (crash === 'on the shelf') die();
				await settleAgain(preview);
				if (crash === 'after') {
					const before = await deviceOf(stage);
					before.createBuffer({ size: 128, usage: 1 });
					await before.queue.onSubmittedWorkDone();
					expect(ofPreview.alive.size).toBe(1);
					die();
					// At once, also if no other ever comes.
					expect(ofPreview.alive.size).toBe(0);
					expect(preview.queries.deviceStats()).toBeNull();
					await preview.settle();
				}
				// Whoever made the first worker also makes the one in its place.
				const replacement = stage.worker();
				expect(replacement).not.toBe(moved);
				const device = await deviceOf(stage);
				device.createBuffer({ size: 64, usage: 1 });
				await device.queue.onSubmittedWorkDone();
				expect(ofPreview.alive.size).toBe(1);
				expect(ofStage.alive.size).toBe(0);
				expect(preview.queries.deviceStats()).toMatchObject({ buffers: 1 });
				if (left) return;
				// The first view starts over on its own device, and neither ends the other's.
				stage.floorMaterial.color.setRGB(0.4, 0.4, 0.4);
				stage.queries.invalidate('source');
				await stage.settle();
				const own = await deviceOf(stage);
				own.createBuffer({ size: 32, usage: 1 });
				await own.queue.onSubmittedWorkDone();
				expect(ofStage.alive.size).toBe(1);
				expect(ofPreview.alive.size).toBe(1);
			} finally {
				if (!left) stage.dispose();
				preview.dispose();
			}
		},
		120_000,
	);

	it('charges what a dead worker leaves on the GPU until that work has retired', async () => {
		const real = fakeDevice();
		const canvasCapacity = createOpticalCapacity();
		const retire: (() => void)[] = [];
		const view = setup(SMALL_BUDGET, {
			canvasDevice: async () => real.device,
			canvasCapacity,
			gpuCompletion: () =>
				new Promise((resolve) => retire.push(() => resolve({ status: 'retired' }))),
		});
		try {
			await solved(view);
			const device = (await openRelayedDevice(view.worker().devicePort as unknown as RelayPort))!;
			const before = canvasCapacity.stats().used.gpu;
			device.createBuffer({ size: 4096, usage: 1 });
			device.queue.submit([device.createCommandEncoder().finish()]);
			await until(() => view.coordinator.stats().activeGpuGroups === 1, 'the group');
			view.worker().onerror!({ message: 'crash' });
			expect(view.queries.deviceStats()).toBeNull();
			expect(real.alive.size).toBe(1);
			expect(canvasCapacity.stats().used.gpu).toBe(before + 4096);
			retire.shift()!();
			await until(() => real.alive.size === 0, 'the retirement');
			await until(() => canvasCapacity.stats().used.gpu === before, 'the release');
			expect(view.coordinator.stats()).toMatchObject({
				gpuConfirmedRetirements: 1,
				activeGpuGroups: 0,
			});
		} finally {
			for (const done of retire) done();
			view.dispose();
		}
	}, 120_000);

	it('is solved again when the surfaces answer light differently', async () => {
		const shelf = createWorldShelf();
		const stage = setup(SMALL_BUDGET, { shelf });
		const preview = setup(SMALL_BUDGET, { shelf });
		try {
			const generation = await solved(stage);
			preview.mirrorMaterial.roughness = 0.1;
			stage.queries.handOver();
			await settleAgain(preview);
			expect(preview.frame().state).not.toBe('valid');
			expect(preview.controller.stats().starts).toBe(1);
			await until(() => preview.controller.stats().published === 1, 'its own publication');
			expect(preview.controller.stats().generationId).not.toBe(generation);
		} finally {
			stage.dispose();
			preview.dispose();
		}
	}, 120_000);

	it('stays on the shelf when the scene is another one', async () => {
		const shelf = createWorldShelf();
		const stage = setup(SMALL_BUDGET, { shelf });
		const preview = setup(SMALL_BUDGET, { shelf });
		try {
			await solved(stage);
			const worker = stage.worker();
			preview.mirror.position.x = -1.2;
			preview.mirror.updateMatrixWorld();
			stage.queries.handOver();
			await preview.settle();
			expect(preview.queries.epoch()).not.toEqual(stage.queries.epoch());
			expect(shelf.holds()).toBe(true);
			expect(worker.terminated).toBe(false);
		} finally {
			stage.dispose();
			preview.dispose();
		}
	}, 120_000);

	it('ends on the shelf when no view takes it', async () => {
		const shelf = createWorldShelf();
		const stage = setup(SMALL_BUDGET, { shelf });
		try {
			await solved(stage);
			const worker = stage.worker();
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			stage.queries.handOver();
			vi.advanceTimersByTime(59_000);
			expect(worker.terminated).toBe(false);
			vi.advanceTimersByTime(1_000);
			expect(worker.terminated).toBe(true);
			expect(shelf.holds()).toBe(false);
		} finally {
			vi.useRealTimers();
			stage.dispose();
		}
	}, 120_000);

	it('leaves nothing after an edit that has not been solved', async () => {
		const shelf = createWorldShelf();
		const stage = setup(SMALL_BUDGET, { shelf });
		try {
			await solved(stage);
			stage.queries.invalidate('source');
			expect(stage.queries.handOver()).toBe(false);
			expect(shelf.holds()).toBe(false);
		} finally {
			stage.dispose();
		}
	}, 120_000);

	it('disposes cleanly through the optical client when the Canvas has no WebGPU device', async () => {
		const view = setup(SMALL_BUDGET, { canvasDevice: async () => null });
		try {
			await view.settle();
			// Wait a microtask/turn for the async canvasDevice() -> serveDevice(null) binding to attach.
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(view.queries.deviceStats()).toMatchObject({ buffers: 0, objects: 0, bindGroups: 0 });
			expect(() => view.dispose()).not.toThrow();
		} finally {
			view.dispose();
		}
	}, 120_000);
});

describe('matching the materials of two captures', () => {
	const [a, b] = [{ uuid: 'a' }, { uuid: 'b' }];
	it('wants the same occurrences and one name for each material', () => {
		const older = new Map([
			['floor', ['x']],
			['wall', ['y', null]],
		]);
		const newer = new Map([
			['wall', ['b', null]],
			['floor', ['a']],
		]);
		const drawn = new Map([
			['floor', [a]],
			['wall', [b, a]],
		]);
		expect(matchDrawables(older, newer, drawn)).toEqual(
			new Map([
				[b, 'y'],
				[a, 'x'],
			]),
		);
		expect(matchDrawables(new Map([['floor', ['x']]]), newer, drawn)).toBeNull();
		// Two materials that were one, and one that was two.
		expect(matchDrawables(new Map([...older, ['wall', ['x', null]]]), newer, drawn)).toBeNull();
		expect(
			matchDrawables(older, new Map([...newer, ['wall', ['a', null]]]), new Map([...drawn, ['wall', [a, a]]])),
		).toBeNull();
		// Two looks of one surface, bound to other reflections, have one name.
		expect(
			matchDrawables(
				new Map([['floor', ['x']], ['wall', ['x']]]),
				new Map([['floor', ['a']], ['wall', ['a']]]),
				new Map([['floor', [a]], ['wall', [b]]]),
			),
		).toEqual(new Map([[a, 'x'], [b, 'x']]));
	});
});
