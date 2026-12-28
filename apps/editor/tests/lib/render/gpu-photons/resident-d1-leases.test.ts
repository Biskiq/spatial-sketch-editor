import { describe, expect, it } from 'vitest';
import type { Operator } from '$lib/render/diffuse/operator';
import { createGpuD1Solver, packD1OperatorForGpu } from '$lib/render/gpu-photons/resident-d1-gpu';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

/** Two patches that see each other. */
const operator = () =>
	({
		generation: 1,
		n: 2,
		area: Float64Array.of(1, 1),
		rowPtr: Int32Array.of(0, 1, 2),
		col: Int32Array.of(1, 0),
		value: Float64Array.of(0.5, 0.5),
		rowSum: Float64Array.of(0.5, 0.5),
		observed: Float64Array.of(0.5, 0.5),
	}) as unknown as Operator;

describe('the exchange operator on the GPU', () => {
	it('goes with its last reader when another took its place', async () => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const solver = await createGpuD1Solver(device, capacity);
		const b = new Float64Array(6).fill(1);
		const solve = () =>
			solver.solve({
				packed: packD1OperatorForGpu(operator(), new Float64Array(6).fill(0.5)),
				b,
				seed: null,
				tolerance: 1e-3,
			});
		const solved = await Promise.all([solve(), solve(), solve()]);
		expect(solved.every((one) => one !== null)).toBe(true);
		await new Promise((resolve) => setImmediate(resolve));
		// Only the last operator stays for the next solve.
		expect(alive.size).toBe(4);
		solver.release();
		await new Promise((resolve) => setImmediate(resolve));
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBe(0);
	});
});
