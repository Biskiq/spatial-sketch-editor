import { describe, expect, it } from 'vitest';
import { createD1Projection, createGpuD1Solver } from '$lib/render/gpu-photons/resident-d1-gpu';
import type { GpuDevice } from '$lib/render/gpu-view/device';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { throwsAt } from '../gpu-view/break-device';
import { fakeDevice } from '../gpu-view/fake-device';

/** The light of the cells, which is the caller's. */
const light = (device: GpuDevice) => device.createBuffer({ size: 24, usage: 0 });
/** Two patches with a cell each. */
const request = (device: GpuDevice) => ({
	patchCount: 2,
	rowPtr: Uint32Array.of(0, 1, 2),
	cellIdx: Uint32Array.of(0, 1),
	areaShare: Float32Array.of(1, 1),
	cellRho: new Float32Array(6).fill(0.5),
	gpuCellIrradiance: light(device),
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('the caustic light of patches on the GPU', () => {
	it('keeps nothing after a release', async () => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const solver = await createGpuD1Solver(device, capacity);
		const asked = request(device);
		const found = await solver.project(asked);
		expect(found?.rhs).toHaveLength(6);
		await settle();
		expect(alive.size).toBeGreaterThan(1);
		solver.release();
		await settle();
		// The light is not its own.
		expect(alive.size).toBe(1);
		expect(capacity.stats().used.gpu).toBe(0);
	});

	it.each([1, 2, 3, 4, 5, 6, 7])('leaves nothing behind where buffer %i cannot be made', async (at) => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const solver = await createGpuD1Solver(device, capacity);
		const asked = request(device);
		throwsAt(device, 'createBuffer', at);
		expect(await solver.project(asked).catch(() => null)).toBeNull();
		solver.release();
		await settle();
		expect(alive.size).toBe(1);
		expect(capacity.stats().used.gpu).toBe(0);
	});
});

describe('the projection that the worker asks', () => {
	const open = (...made: (ReturnType<typeof fakeDevice> | null | Error)[]) => {
		const capacity = createOpticalCapacity();
		let calls = 0;
		const projection = createD1Projection(async () => {
			const next = made[calls++] ?? null;
			if (next instanceof Error) throw next;
			return next?.device ?? null;
		}, capacity);
		return { projection, capacity, calls: () => calls };
	};

	it.each([
		['there is none', null],
		['it cannot be opened', new Error('no adapter')],
	])('has no answer where %s, and asks for a device again', async (_, first) => {
		const gpu = fakeDevice();
		const { projection, calls } = open(first, gpu);
		expect(await projection.project(request(gpu.device))).toBeNull();
		expect((await projection.project(request(gpu.device)))?.rhs).toHaveLength(6);
		await projection.project(request(gpu.device));
		expect(calls()).toBe(2);
	});

	it('has no answer where the device fails under it, which is no error, and then goes on', async () => {
		const gpu = fakeDevice();
		const { projection, capacity } = open(gpu);
		const asked = request(gpu.device);
		throwsAt(gpu.device, 'createBuffer', 2);
		expect(await projection.project(asked)).toBeNull();
		expect(await projection.project(asked)).not.toBeNull();
		projection.release();
		await settle();
		expect(gpu.alive.size).toBe(1);
		expect(capacity.stats().used.gpu).toBe(0);
	});

	it('goes on with the next device after one was lost, and keeps nothing of the first', async () => {
		const [first, second] = [fakeDevice(), fakeDevice()];
		const { projection, capacity, calls } = open(first, second);
		await projection.project(request(first.device));
		expect(capacity.stats().used.gpu).toBeGreaterThan(0);
		first.lose({ reason: 'unknown' });
		await settle();
		expect(capacity.stats().used.gpu).toBe(0);
		expect((await projection.project(request(second.device)))?.rhs).toHaveLength(6);
		expect(calls()).toBe(2);
	});

	it('opens nothing for good once it was let go of, also while it was opening', async () => {
		const gpu = fakeDevice();
		const { projection, capacity } = open(gpu);
		const asked = projection.project(request(gpu.device));
		projection.release();
		expect(await asked).toBeNull();
		expect(await projection.project(request(gpu.device))).toBeNull();
		await settle();
		expect(capacity.stats().used.gpu).toBe(0);
	});
});
