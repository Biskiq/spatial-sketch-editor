import { describe, expect, it } from 'vitest';
import { createKeptRestrictions } from '$lib/render/gpu-photons/kept-restrictions';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Two patches that share three cells; `rho` tells one World from another. */
const restriction = (rho = 0.5) => ({
	rowPtr: Uint32Array.of(0, 2, 3),
	cellIdx: Uint32Array.of(0, 1, 2),
	areaShare: Float32Array.of(0.25, 0.75, 1),
	cellRho: new Float32Array(9).fill(rho),
});

describe('restrictions kept on the GPU', () => {
	it('writes the same one once, for an undo too, and frees all of it', async () => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const kept = createKeptRestrictions(device, capacity);
		for (const rho of [0.5, 0.5, 0.25, 0.5]) (await kept.hold(restriction(rho)))!.release();
		expect(kept.status()).toMatchObject({ made: 2, reused: 2, kept: 2 });
		(await kept.hold(restriction(0.75)))!.release();
		await settle();
		expect(kept.status()).toMatchObject({ made: 3, kept: 2 });
		expect(alive.size).toBe(8);
		kept.clear();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used).toMatchObject({ gpu: 0, cpu: 0 });
	});

	it('compares what it holds, not arrays that their owner writes to again', async () => {
		const kept = createKeptRestrictions(fakeDevice().device);
		const own = restriction();
		(await kept.hold(own))!.release();
		own.cellRho[4] = 0.125;
		(await kept.hold(own))!.release();
		expect(kept.status()).toMatchObject({ made: 2, reused: 0 });
	});

	it('leaves one that is being read until its reader is done', async () => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const kept = createKeptRestrictions(device, capacity);
		const read = (await kept.hold(restriction()))!;
		kept.clear();
		await settle();
		expect(alive.size).toBe(4);
		expect(capacity.stats().used.gpu).toBeGreaterThan(0);
		read.release();
		read.release();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBe(0);
	});

	it('makes one of several that are asked for at once, and none on a device that is gone', async () => {
		const { device, alive } = fakeDevice();
		const kept = createKeptRestrictions(device);
		const all = await Promise.all([1, 2, 3].map(() => kept.hold(restriction())));
		for (const one of all) one!.release();
		await settle();
		expect(kept.status().made).toBe(1);
		expect(alive.size).toBe(4);
		kept.clear(true);
		await settle();
		expect(alive.size).toBe(0);
		expect(await kept.hold(restriction())).toBeNull();
	});
});
