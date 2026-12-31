import { describe, expect, it } from 'vitest';
import { createGpuD1Solver } from '$lib/render/gpu-photons/resident-d1-gpu';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { throwsAt } from '../gpu-view/break-device';
import { fakeDevice } from '../gpu-view/fake-device';

/** Two patches with a cell each. */
const request = () => ({
	patchCount: 2,
	rowPtr: Uint32Array.of(0, 1, 2),
	cellIdx: Uint32Array.of(0, 1),
	areaShare: Float32Array.of(1, 1),
	cellRho: new Float32Array(6).fill(0.5),
	cellIrradiance: new Float32Array(6).fill(1),
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('the caustic light of patches on the GPU', () => {
	it('keeps nothing after a release', async () => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const solver = await createGpuD1Solver(device, capacity);
		const found = await solver.projectQToPatchesFull(request());
		expect(found?.rhs).toHaveLength(6);
		await settle();
		expect(alive.size).toBeGreaterThan(0);
		solver.release();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBe(0);
	});

	it.each([1, 2, 3, 4, 5, 6, 7, 8])('leaves nothing behind where buffer %i cannot be made', async (at) => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const solver = await createGpuD1Solver(device, capacity);
		throwsAt(device, 'createBuffer', at);
		await solver.projectQToPatchesFull(request()).catch(() => null);
		solver.release();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBe(0);
	});
});
