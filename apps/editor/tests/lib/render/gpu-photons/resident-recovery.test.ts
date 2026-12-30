import { describe, expect, it } from 'vitest';
import { keepWhole, type LightKeeper } from '$lib/render/gpu-photons/kept-light';
import { createRecordRunner, type RecordTask } from '$lib/render/gpu-photons/record-runner';
import { createResidentFieldGpuOps } from '$lib/render/gpu-photons/resident-field-gpu';
import { createFaults, keepOpening } from '$lib/render/gpu-view/faults';
import type { GpuBuffer } from '$lib/render/gpu-view/device';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('light that had no room once', () => {
	it('is refused then and kept again by the next, on the same device', async () => {
		const fake = fakeDevice();
		const capacity = createOpticalCapacity({ gpu: 2 ** 20, cpu: 2 ** 20 });
		const ops = await createResidentFieldGpuOps(fake.device, capacity);
		const keeper: LightKeeper = {
			ops, capacity, replicates: 1, cells: 4, leafQ: 1, momentQ: 1, ended: () => false,
		};
		const buffer = () => fake.device.createBuffer({ size: 16, usage: 0 }) as GpuBuffer;
		const fields = { leaf: buffer(), moment: buffer() };
		const standing = fake.alive.size;
		const outcomes: boolean[] = [];
		for (const fails of [false, true, false, false]) {
			if (fails) fake.failNext('no room');
			const light = await keepWhole(keeper, fields);
			outcomes.push(light !== null);
			light?.letGo();
		}
		expect(outcomes).toEqual([true, false, true, true]);
		await settled();
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
		expect(fake.alive.size).toBe(standing);
	});

	it('spoils all that was asked in its scope, and nothing beside it', async () => {
		const fake = fakeDevice();
		const ops = await createResidentFieldGpuOps(fake.device);
		const field = fake.device.createBuffer({ size: 64, usage: 0 }) as GpuBuffer;
		const [one, other] = [ops.scope(), ops.scope()];
		fake.failNext('no room');
		await one.countRows([{ field, rows: 2, words: 6 }]);
		expect(await one.sure()).toBe(false);
		// What came of the first is read by the second.
		await one.countRows([{ field, rows: 2, words: 6 }]);
		expect(await one.sure()).toBe(false);
		await other.countRows([{ field, rows: 2, words: 6 }]);
		expect(await other.sure()).toBe(true);
		expect(await one.scope().sure()).toBe(true);
	});
});

describe('kernels that were refused', () => {
	it('are built again, though not for ever, and anew on another device', async () => {
		const faults = createFaults();
		let tries = 0;
		let works = false;
		const opening = keepOpening('kernels', faults, async () => {
			tries++;
			if (!works) throw new Error('does not compile');
			return 'kernels';
		});
		const fault = faults.since();
		expect(await opening.get()).toBeNull();
		expect(fault()).toContain('does not compile');
		expect(faults.since()()).toBeNull();
		await opening.get();
		await opening.get();
		await opening.get();
		expect(tries).toBe(3);
		works = true;
		expect(await opening.get()).toBeNull();
		opening.forget();
		expect(await opening.get()).toBe('kernels');
		expect(await opening.get()).toBe('kernels');
		expect(tries).toBe(4);
	});

	it('are asked for again when there was no device for a while', async () => {
		const faults = createFaults();
		const since = faults.since();
		let device = false;
		let builds = 0;
		const opening = keepOpening('kernels', faults, async () => (builds++, device ? { builds } : null));
		// More often than kernels may be refused, and each time only for whoever asks.
		for (let k = 1; k <= 7; k++) {
			const both = [opening.get(), opening.get()];
			expect(both[0]).toBe(both[1]);
			expect(await both[0]).toBeNull();
			expect(builds).toBe(k);
		}
		expect(since()).toBeNull();
		device = true;
		const kernels = await opening.get();
		expect(kernels).toEqual({ builds: 8 });
		expect(await opening.get()).toBe(kernels);
		expect(builds).toBe(8);
	});

	it('are not taken from a device that is lost while they are built, nor counted against the next', async () => {
		const faults = createFaults();
		const builds: { done(kernels: string | null): void; fail(error: Error): void; gone(): boolean }[] = [];
		const opening = keepOpening<string>('kernels', faults, (gone) =>
			new Promise((done, fail) => void builds.push({ done, fail, gone })));
		const first = opening.get();
		expect(builds[0]!.gone()).toBe(true);
		const second = opening.get();
		expect(builds).toHaveLength(2);
		builds[0]!.done('of a lost device');
		expect(await first).toBeNull();
		// The late end of the first leaves the second alone.
		expect(opening.get()).toBe(second);
		builds[1]!.done('kernels');
		expect(await second).toBe('kernels');
		expect(builds[0]!.gone()).toBe(false);
		expect(await opening.get()).toBe('kernels');
		expect(builds).toHaveLength(2);
	});

	it('count a refusal only against the device that refused', async () => {
		const faults = createFaults();
		const builds: { fail(error: Error): void; gone(): boolean }[] = [];
		const opening = keepOpening<string>('kernels', faults, (gone) =>
			new Promise((_, fail) => void builds.push({ fail, gone })));
		const refuse = async () => {
			const asked = opening.get();
			builds.at(-1)!.fail(new Error('refused'));
			expect(await asked).toBeNull();
		};
		// Lost while it opened: its late refusal is nobody's.
		const late = opening.get();
		opening.forget();
		const since = faults.since();
		builds[0]!.fail(new Error('late'));
		expect(await late).toBeNull();
		expect(since()).toBeNull();
		await refuse();
		await refuse();
		await refuse();
		await opening.get();
		expect(builds).toHaveLength(4);
		// The device of the last of them goes, and with it all three.
		expect(builds.at(-1)!.gone()).toBe(true);
		await refuse();
		expect(builds).toHaveLength(5);
	});

	it('come back for a runner whose device was away', async () => {
		const fake = fakeDevice();
		Object.assign(fake.device.limits, { maxStorageBufferBindingSize: 2 ** 20 });
		let away = 4;
		const runner = createRecordRunner(
			{ owner: 'test', code: '', entry: 'main', uniformWords: 16, asked: 1, record: 1, row: 1, key: 0, items: 64 },
			{ device: async () => (away-- > 0 ? null : fake.device) },
		);
		const ready: boolean[] = [];
		for (let k = 0; k < 6; k++) {
			const session = runner.begin<number, number>({
				most: 8,
				*pack() {
					return {
						parts: [new Uint32Array(4), new Uint32Array(4), new Uint32Array(4)],
						uniforms: new Uint32Array(16),
						accepts: () => true,
						*ask() { return Uint32Array.of(1); },
						*assemble() { return 1; },
					} satisfies RecordTask<number, number>;
				},
			});
			ready.push(await session.ready);
			session.end();
		}
		expect(ready).toEqual([false, false, false, false, true, true]);
	});
});

describe('a session of records', () => {
	const setup = () => {
		const devices = [fakeDevice(), fakeDevice()];
		for (const { device } of devices)
			Object.assign(device.limits, { maxStorageBufferBindingSize: 2 ** 20 });
		let present = 0;
		const capacity = createOpticalCapacity({ gpu: 2 ** 24, cpu: 2 ** 24 });
		const runner = createRecordRunner(
			{ owner: 'test', code: '', entry: 'main', uniformWords: 16, asked: 1, record: 1, row: 1, key: 0, items: 64 },
			{ capacity, device: async () => devices[present]!.device },
		);
		let closed = 0;
		const begin = () =>
			runner.begin<number, number>({
				most: 8,
				*pack() {
					return {
						parts: [new Uint32Array(4), new Uint32Array(4), new Uint32Array(4)],
						uniforms: new Uint32Array(16),
						accepts: () => true,
						*ask() { return Uint32Array.of(1); },
						*assemble() { return 1; },
						close: () => void closed++,
					} satisfies RecordTask<number, number>;
				},
			});
		return { devices, capacity, begin, next: () => present++, closed: () => closed };
	};

	it('fails with an error that nobody caught, and the next one goes on', async () => {
		const { devices, capacity, begin, closed } = setup();
		const one = begin();
		expect(await one.ready).toBe(true);
		devices[0]!.fault('of somebody');
		expect(one.helper()).toBeNull();
		one.end();
		const two = begin();
		expect(await two.ready).toBe(true);
		expect(two.helper()!.room).toBeGreaterThan(0);
		two.end();
		two.end();
		await settled();
		expect(closed()).toBe(2);
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
	});

	it('fails with its device, and the next one stands on another', async () => {
		const { devices, capacity, begin, next } = setup();
		const one = begin();
		await one.ready;
		devices[0]!.lose({ reason: 'gone' });
		await settled();
		expect(one.helper()).toBeNull();
		one.end();
		next();
		const two = begin();
		expect(await two.ready).toBe(true);
		two.end();
		await settled();
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
	});
});
