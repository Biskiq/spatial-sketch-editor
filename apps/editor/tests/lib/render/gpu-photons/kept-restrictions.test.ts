import { describe, expect, it } from 'vitest';
import { createKeptRestrictions } from '$lib/render/gpu-photons/kept-restrictions';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { throwsAt } from '../gpu-view/break-device';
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

	it.each([
		['createBuffer', 1],
		['createBuffer', 2],
		['writeBuffer', 1],
		['writeBuffer', 2],
	] as const)('leaves nothing behind where %s throws on call %i', async (what, at) => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const kept = createKeptRestrictions(device, capacity);
		throwsAt(device, what, at);
		expect(await kept.hold(restriction())).toBeNull();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used).toMatchObject({ gpu: 0, cpu: 0 });
		expect(kept.status()).toMatchObject({ made: 0, kept: 0 });
		// And it works again after.
		(await kept.hold(restriction()))!.release();
		expect(kept.status()).toMatchObject({ made: 1, kept: 1 });
	});

	it.each([false, true])(
		'installs nothing that was asked for before a teardown (device gone: %s)',
		async (gone) => {
			const { device, alive } = fakeDevice();
			const capacity = createOpticalCapacity();
			const kept = createKeptRestrictions(device, capacity);
			const pending = [kept.hold(restriction()), kept.hold(restriction(0.25))];
			kept.clear(gone);
			expect(await Promise.all(pending)).toEqual([null, null]);
			await settle();
			expect(alive.size).toBe(0);
			expect(capacity.stats().used).toMatchObject({ gpu: 0, cpu: 0 });
			expect(kept.status().kept).toBe(0);
		},
	);

	it('frees a replaced one with the last of its concurrent readers', async () => {
		const { device, alive } = fakeDevice();
		const capacity = createOpticalCapacity();
		const kept = createKeptRestrictions(device, capacity);
		const first = (await kept.hold(restriction()))!;
		const second = (await kept.hold(restriction()))!;
		for (const rho of [0.25, 0.75]) (await kept.hold(restriction(rho)))!.release();
		first.release();
		await settle();
		expect(alive.size).toBe(12);
		second.release();
		await settle();
		expect(alive.size).toBe(8);
	});

	it('takes nothing on a device without room, or under a limit that refuses it', async () => {
		const { device, alive, failNext } = fakeDevice();
		const capacity = createOpticalCapacity();
		const kept = createKeptRestrictions(device, capacity);
		failNext('out of memory');
		expect(await kept.hold(restriction())).toBeNull();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBe(0);
		const refusing = createKeptRestrictions(
			device,
			createOpticalCapacity({ gpu: 8, cpu: 8 }),
		);
		expect(await refusing.hold(restriction())).toBeNull();
		expect(alive.size).toBe(0);
	});

	it('keeps the charge while retirement is unconfirmed, until the device ends', async () => {
		const { device, alive, lose } = fakeDevice();
		const capacity = createOpticalCapacity();
		const kept = createKeptRestrictions(device, capacity);
		(await kept.hold(restriction()))!.release();
		device.queue.onSubmittedWorkDone = () => Promise.reject(new Error('unknown'));
		kept.clear();
		await settle();
		expect(alive.size).toBe(0);
		expect(capacity.stats().used.gpu).toBeGreaterThan(0);
		lose({ reason: 'destroyed' });
		await settle();
		expect(capacity.stats().used.gpu).toBe(0);
	});
});
