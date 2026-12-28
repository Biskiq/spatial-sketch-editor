import { describe, expect, it } from 'vitest';
import type { Operator } from '$lib/render/diffuse/operator';
import { createGpuD1Solver, packD1OperatorForGpu } from '$lib/render/gpu-photons/resident-d1-gpu';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { throwsAt } from '../gpu-view/break-device';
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

	const request = () => ({
		packed: packD1OperatorForGpu(operator(), new Float64Array(6).fill(0.5)),
		b: new Float64Array(6).fill(1),
		seed: null,
		tolerance: 1e-3,
	});
	const settle = () => new Promise((resolve) => setImmediate(resolve));

	it.each([
		['createBuffer', 2],
		['writeBuffer', 3],
	] as const)('leaves nothing behind where %s throws on call %i', async (what, at) => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const solver = await createGpuD1Solver(device, capacity);
		throwsAt(device, what, at);
		expect(await solver.solve(request())).toBeNull();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBe(0);
	});

	it('installs no operator that was asked for before a release', async () => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const solver = await createGpuD1Solver(device, capacity);
		const pending = solver.solve(request());
		solver.release();
		expect(await pending).toBeNull();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBe(0);
	});
});
