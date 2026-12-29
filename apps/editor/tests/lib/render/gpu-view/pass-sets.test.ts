import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GpuDevice, ResidentPassTextures } from '$lib/render/gpu-view/device';
import { openRelayedDevice, type RelayPort } from '$lib/render/gpu-view/device-relay';
import { openPassSets } from '$lib/render/gpu-view/pass-sets';
import type { SlotRun } from '$lib/render/optics/gpu-slot';
import { serveDevice } from '$lib/render/optics/device-service';
import { fakeDevice } from './fake-device';

const ports: MessagePort[] = [];
afterEach(() => {
	for (const port of ports.splice(0)) port.close();
});
const DONE: SlotRun = { error: null, retired: Promise.resolve(null) };
const SET_BYTES = 16 * 16 * (3 * 16 + 8);
const turn = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The worker's side with its two sets, through the relay, and the Canvas that lends them. */
async function opened() {
	const real = fakeDevice();
	const { port1, port2 } = new MessageChannel();
	ports.push(port1, port2);
	const service = serveDevice({
		port: port1 as unknown as RelayPort,
		device: real.device,
		group: async (submit) => (submit(), DONE),
	});
	const device = (await openRelayedDevice(port2 as unknown as RelayPort)) as GpuDevice;
	const texture = (format: string) => device.createTexture!({ size: [16, 16], format, usage: 0x0c });
	const made = [0, 1].map(
		(): ResidentPassTextures => ({
			color: texture('rgba32float'),
			albedo: texture('rgba32float'),
			normal: texture('rgba32float'),
			display: texture('rgba16float'),
		}),
	);
	const sets = openPassSets(device, made);
	/** What each set holds, as the GPU has it. */
	const holds: (string | null)[] = [null, null];
	const resolve = async (key: string, last = false, stopped = () => false) => {
		const set = await sets.take(last, stopped);
		if (set === null) return null;
		holds[set] = key;
		sets.name(set, key);
		await device.queue.onSubmittedWorkDone();
		return set;
	};
	/** Reads a pass for as long as it takes, as the denoiser does. */
	const read = (key: string) => {
		const loan = service.residentPass(key, ['color', 'albedo', 'normal']);
		return loan && { loan, set: holds.indexOf(key), done: () => loan.release() };
	};
	const leave = () => {
		sets.forget();
		for (const set of made) for (const one of Object.values(set)) one.destroy();
	};
	return { real, service, device, sets, holds, resolve, read, leave };
}

describe('the pictures of a view tile while others read them', () => {
	it('keeps a slowly cleaned pass as it was through three more', async () => {
		const { resolve, read, holds, service } = await opened();
		expect(await resolve('1')).toBe(0);
		const cleaning = read('1')!;
		// Each is dropped by the Canvas as soon as it comes, so only the first is being read.
		for (const key of ['2', '3', '4']) {
			expect(await resolve(key)).toBe(1);
			expect(holds[cleaning.set]).toBe('1');
		}
		// What was written over has no name left, and cannot be mistaken for the pass before.
		expect(service.residentPass('2')).toBeNull();
		expect(service.residentPass('3')).toBeNull();
		cleaning.done();
		await turn();
		expect(await resolve('5')).toBe(0);
		expect(read('4')).not.toBeNull();
	});

	it('leaves an interim pass out while all are read, and waits with the last one', async () => {
		const { resolve, read, holds } = await opened();
		await resolve('1');
		const first = read('1')!;
		await resolve('2');
		const second = read('2')!;
		expect(await resolve('3')).toBeNull();
		let last: number | null | undefined;
		const final = resolve('4', true).then((set) => (last = set));
		await turn();
		expect(last).toBeUndefined();
		expect(holds).toEqual(['1', '2']);
		second.done();
		await final;
		expect(last).toBe(second.set);
		expect(holds[first.set]).toBe('1');
	});

	it('waits for the GPU of a reader that has let go', async () => {
		const { real, resolve, read, service } = await opened();
		await resolve('1');
		await resolve('2');
		const [first, second] = [read('1')!, read('2')!];
		let done!: () => void;
		vi.spyOn(real.device.queue, 'onSubmittedWorkDone').mockReturnValueOnce(
			new Promise((resolved) => (done = () => resolved(undefined as never))),
		);
		first.done();
		expect(await resolve('3')).toBeNull();
		done();
		await turn();
		expect(await resolve('3')).toBe(first.set);
		second.done();
		expect(service.residentPass('3')).not.toBeNull();
	});

	it('stops waiting when the view changes, and frees all once the readers are done', async () => {
		const { real, resolve, read, service, leave } = await opened();
		await resolve('1');
		await resolve('2');
		const [first, second] = [read('1')!, read('2')!];
		let stopped = false;
		const final = resolve('3', true, () => stopped);
		await turn();
		stopped = true;
		expect(await final).toBeNull();
		leave();
		await turn();
		expect(service.residentPass('2')).toBeNull();
		// Three of each pass are on loan; the two that nobody asked for go at once.
		expect(real.alive.size).toBe(6);
		expect(service.stats().bufferBytes).toBe(2 * 16 * 16 * 48);
		first.done();
		second.done();
		await vi.waitFor(() => expect(real.alive.size).toBe(0));
		expect(service.stats()).toMatchObject({ bufferBytes: 0, peakBufferBytes: 2 * SET_BYTES });
	});

	it('ends the wait of the last pass when the device is lost', async () => {
		const { real, resolve, read, service } = await opened();
		await resolve('1');
		await resolve('2');
		const [first, second] = [read('1')!, read('2')!];
		const final = resolve('3', true).then(
			() => 'written',
			() => 'lost',
		);
		await turn();
		real.lose({ reason: 'destroyed' });
		expect(await final).toBe('lost');
		first.done();
		second.done();
		await vi.waitFor(() => expect(service.stats().bufferBytes).toBe(0));
	});
});
