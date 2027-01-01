import { afterEach, describe, expect, it, vi } from 'vitest';
import { releaseGpuObject, type GpuDevice } from '$lib/render/gpu-view/device';
import { openRelayedDevice, type RelayPort } from '$lib/render/gpu-view/device-relay';
import { createResidentFieldGpuOps } from '$lib/render/gpu-photons/resident-field-gpu';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createOpticalCoordinator, opticalRequest } from '$lib/render/optics/coordinator';
import type { GpuRetirement } from '$lib/render/optics/gpu-completion';
import { inGpuSlot, type SlotRun } from '$lib/render/optics/gpu-slot';
import { deviceFromOwner, lendDevice } from '$lib/render/optics/device-port';
import { LEFT, serveDevice } from '$lib/render/optics/device-service';
import { deviceUnheld } from '$lib/render/gpu-view/device-leave';
import { fakeDevice } from './fake-device';

const ports: MessagePort[] = [];
afterEach(() => {
	for (const port of ports.splice(0)) port.close();
});
/** The GPU is done with it at once. */
const DONE: SlotRun = { error: null, retired: Promise.resolve(null) };
function connect(
	device: GpuDevice | null,
	group: Parameters<typeof serveDevice>[0]['group'] = async (submit) => (submit(), DONE),
) {
	const { port1, port2 } = new MessageChannel();
	ports.push(port1, port2);
	const service = serveDevice({ port: port1 as unknown as RelayPort, device, group });
	return { service, relayed: openRelayedDevice(port2 as unknown as RelayPort) };
}
const buffer = (device: GpuDevice, size = 64) => device.createBuffer({ size, usage: 1 });

/** The real slot of a Canvas whose GPU finishes when told. */
function slot() {
	const retire: ((how: GpuRetirement) => void)[] = [];
	const coordinator = createOpticalCoordinator({
		gpuCompletion: () => new Promise((resolve) => retire.push(resolve)),
	});
	const epoch = { project: 'p', source: 1, assets: 0, acceptance: 1 };
	coordinator.bindAccepted({ project: 'p', epoch, acceptedRevision: 'r' });
	const inSlot = (run: () => void) =>
		inGpuSlot(
			coordinator,
			() =>
				opticalRequest({
					project: 'p',
					epoch,
					acceptedRevision: 'r',
					dependencySignature: 'gpu',
					producer: 'optical-gpu',
					producerVersion: '1',
					purpose: 'refined',
					deviceGeneration: coordinator.stats().deviceGeneration,
				}),
			() => false,
			run,
		);
	return { coordinator, retire, inSlot };
}

describe('the renderer device as the worker uses it', () => {
	it('gives the device the same commands in the same order', async () => {
		const real = fakeDevice();
		const device = (await connect(real.device).relayed)!;
		expect(device.limits).toEqual(real.device.limits);
		const [a, b] = [buffer(device), buffer(device)];
		const module = device.createShaderModule({ code: '' });
		const pipeline = await device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'main' },
		} as never);
		const group = device.createBindGroup({
			layout: pipeline.getBindGroupLayout(0),
			entries: [{ binding: 0, resource: { buffer: a } }],
		} as never);
		device.queue.writeBuffer(a, 8, Uint32Array.of(1, 2, 3, 4), 1, 2);
		const encoder = device.createCommandEncoder();
		encoder.clearBuffer(b, 0, 16);
		const pass = encoder.beginComputePass();
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, group, [256]);
		pass.dispatchWorkgroups(3);
		pass.end();
		encoder.copyBufferToBuffer(a, 8, b, 0, 8);
		device.queue.submit([encoder.finish()]);
		// Written after the work that must not see it.
		device.queue.writeBuffer(a, 8, Uint32Array.of(9));
		await device.queue.onSubmittedWorkDone();
		expect(real.log).toEqual([
			'group buffer1',
			'write buffer1 8+8',
			'submit clear buffer2 0+16 pipeline4 0:group6@256 3x1 end copy buffer1@8 buffer2@0 8',
			'write buffer1 8+4',
			'settled',
		]);
		await a.mapAsync(1, 8, 8);
		expect([...new Uint32Array(a.getMappedRange(8, 8))]).toEqual([9, 3]);
		a.unmap();
		expect(() => a.getMappedRange(8, 8)).toThrow('not-mapped');
	});

	it('keeps what follows a submission behind it while the slot is taken', async () => {
		const real = fakeDevice();
		let open!: () => void;
		const free = new Promise<void>((resolve) => (open = resolve));
		const { relayed } = connect(real.device, async (submit) => (await free, submit(), DONE));
		const device = (await relayed)!;
		const a = buffer(device);
		device.queue.submit([device.createCommandEncoder().finish()]);
		device.queue.writeBuffer(a, 0, Uint32Array.of(7));
		const settled = device.queue.onSubmittedWorkDone();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(real.log).toEqual([]);
		open();
		await settled;
		expect(real.log).toEqual(['submit ', 'write buffer1 0+4', 'settled']);
	});

	it('writes nothing to the queue outside the slot, also when nothing is submitted', async () => {
		const real = fakeDevice();
		const turns: (() => void)[] = [];
		const { relayed } = connect(
			real.device,
			(submit) => new Promise((resolve) => turns.push(() => (submit(), resolve(DONE)))),
		);
		const device = (await relayed)!;
		const a = buffer(device);
		device.queue.writeBuffer(a, 0, Uint32Array.of(7));
		device.queue.submit([device.createCommandEncoder().finish()]);
		await new Promise((resolve) => setTimeout(resolve, 20));
		// What is no work of the queue needs no slot.
		expect(real.alive.size).toBe(1);
		expect(real.log).toEqual([]);
		turns.shift()!();
		expect(real.log).toEqual(['write buffer1 0+4', 'submit ']);

		device.queue.writeBuffer(a, 4, Uint32Array.of(8));
		const settled = device.queue.onSubmittedWorkDone();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(real.log).toHaveLength(2);
		turns.shift()!();
		await settled;
		expect(real.log.slice(2)).toEqual(['write buffer1 4+4', 'settled']);
	});

	it('gives a long run of writes several turns', async () => {
		const real = fakeDevice();
		const seen: number[] = [];
		const { relayed } = connect(real.device, async (submit) => {
			const before = real.log.length;
			submit();
			seen.push(real.log.length - before);
			return DONE;
		});
		const device = (await relayed)!;
		const a = buffer(device, 4 * 2 ** 20);
		for (let i = 0; i < 5; i++) device.queue.writeBuffer(a, 0, new Uint8Array(4 * 2 ** 20));
		await device.queue.onSubmittedWorkDone();
		expect(real.log.filter((line) => line.startsWith('write'))).toHaveLength(5);
		expect(Math.max(...seen)).toBeLessThanOrEqual(3);
		expect(seen.length).toBeGreaterThanOrEqual(3);
	});

	it('tells how long work was held back while the GPU was free, and not how long it was busy', async () => {
		const real = fakeDevice();
		let now = 0;
		vi.spyOn(performance, 'now').mockImplementation(() => now);
		try {
			/** Each group waits, runs, and is done as long after as these say. */
			const turns = [
				{ wait: 0, work: 20 },
				{ wait: 150, work: 20 },
			];
			const { relayed } = connect(real.device, async (submit) => {
				const { wait, work } = turns.shift()!;
				now += wait;
				submit();
				now += work;
				return DONE;
			});
			const device = (await relayed)!;
			expect(device.heldMs!()).toBe(0);
			for (const held of [0, 150]) {
				device.queue.submit([device.createCommandEncoder().finish()]);
				await device.queue.onSubmittedWorkDone();
				expect(device.heldMs!()).toBe(held);
			}
		} finally {
			vi.restoreAllMocks();
		}
	});

	it('writes nothing for a hidden Canvas, nor after a retirement that was not confirmed', async () => {
		const real = fakeDevice();
		const { coordinator, retire, inSlot } = slot();
		const device = (await connect(real.device, inSlot).relayed)!;
		const a = buffer(device);
		const rest = () => new Promise((resolve) => setTimeout(resolve, 150));
		coordinator.setHidden(true);
		device.queue.writeBuffer(a, 0, Uint32Array.of(1));
		await rest();
		expect(real.log).toEqual([]);
		coordinator.setHidden(false);
		await rest();
		expect(real.log).toEqual(['write buffer1 0+4']);
		// The write is work that has to retire like any other.
		device.queue.writeBuffer(a, 4, Uint32Array.of(2));
		await rest();
		expect(real.log).toHaveLength(1);
		retire.shift()!({ status: 'unconfirmed', reason: 'timeout' });
		expect(((await device.lost) as { reason: string }).reason).toMatch(/unconfirmed|no-gpu-slot/);
		await rest();
		expect(real.log).toHaveLength(1);
		expect(real.alive.size).toBe(1);
	});

	it.each(['the first', 'a later'])(
		'ends when %s submission of a group fails, and gives the device nothing twice',
		async (which) => {
			const real = fakeDevice();
			const fails = which === 'the first' ? 1 : 2;
			let calls = 0;
			const { submit } = real.device.queue;
			real.device.queue.submit = (commands) => {
				if (++calls === fails) throw new Error('refused');
				submit(commands);
			};
			const { coordinator, retire, inSlot } = slot();
			// Another user has the slot, so that all of it is one group.
			await inSlot(() => {});
			const { service, relayed } = connect(real.device, inSlot);
			const device = (await relayed)!;
			const a = buffer(device);
			const lost = device.lost as Promise<{ reason: string }>;
			device.queue.submit([device.createCommandEncoder().finish()]);
			device.queue.submit([device.createCommandEncoder().finish()]);
			device.queue.submit([device.createCommandEncoder().finish()]);
			device.queue.writeBuffer(a, 0, Uint32Array.of(1));
			const settled = device.queue.onSubmittedWorkDone();
			settled.catch(() => {});
			await new Promise((resolve) => setTimeout(resolve, 10));
			retire.shift()!({ status: 'retired' });
			await expect(settled).rejects.toThrow('relay-failed');
			expect((await lost).reason).toBe('relay-failed');
			await new Promise((resolve) => setTimeout(resolve, 30));
			expect(calls).toBe(fails);
			expect(real.log).toEqual(fails === 1 ? [] : ['submit ']);
			// What did reach the GPU holds the slot, and the memory, until it retires; then others go on.
			expect(real.alive.size).toBe(1);
			expect(service.stats().bufferBytes).toBe(64);
			expect(coordinator.stats().activeGpuGroups).toBe(1);
			const other = inSlot(() => {});
			retire.shift()!({ status: 'retired' });
			expect((await other)!.error).toBeNull();
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(real.alive.size).toBe(0);
			expect(service.stats().bufferBytes).toBe(0);
		},
	);

	it('reports nothing done, and frees nothing, while retirement is not confirmed', async () => {
		const real = fakeDevice();
		let retire!: (reason: string | null) => void;
		const { service, relayed } = connect(real.device, async (submit) => {
			submit();
			return { error: null, retired: new Promise((resolve) => (retire = resolve)) };
		});
		const device = (await relayed)!;
		buffer(device);
		device.queue.submit([device.createCommandEncoder().finish()]);
		let outcome = '';
		device.queue.onSubmittedWorkDone().then(
			() => (outcome = 'done'),
			() => (outcome = 'failed'),
		);
		const rest = () => new Promise((resolve) => setTimeout(resolve, 10));
		await rest();
		expect(outcome).toBe('');
		retire('gpu-retirement-unconfirmed:timeout');
		expect(((await device.lost) as { reason: string }).reason).toContain('unconfirmed');
		await rest();
		expect(outcome).toBe('failed');
		// Only the end of the device proves now that nothing uses it.
		expect(real.alive.size).toBe(1);
		expect(service.stats()).toMatchObject({ buffers: 1, bufferBytes: 64 });
		real.lose({ reason: 'destroyed' });
		await rest();
		expect(real.alive.size).toBe(0);
		expect(service.stats()).toMatchObject({ buffers: 0, bufferBytes: 0 });
	});

	it('keeps what a worker leaves behind until the GPU is done with it', async () => {
		const real = fakeDevice();
		let retire!: (reason: string | null) => void;
		const { service, relayed } = connect(real.device, async (submit) => {
			submit();
			return { error: null, retired: new Promise((resolve) => (retire = resolve)) };
		});
		const device = (await relayed)!;
		buffer(device);
		device.queue.submit([device.createCommandEncoder().finish()]);
		await new Promise((resolve) => setTimeout(resolve, 10));
		let freed = false;
		void service.close('left').then(() => (freed = true));
		expect(((await device.lost) as { reason: string }).reason).toBe('left');
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect([freed, real.alive.size, service.stats().bufferBytes]).toEqual([false, 1, 64]);
		retire(null);
		await service.close('left');
		expect([freed, real.alive.size, service.stats().bufferBytes]).toEqual([true, 0, 0]);
	});

	it('counts a buffer that was let go until the work before it has retired', async () => {
		const real = fakeDevice();
		let retire!: (reason: string | null) => void;
		const { service, relayed } = connect(real.device, async (submit) => {
			submit();
			return { error: null, retired: new Promise((resolve) => (retire = resolve)) };
		});
		const device = (await relayed)!;
		const a = buffer(device);
		device.queue.submit([device.createCommandEncoder().finish()]);
		a.destroy();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(service.stats().bufferBytes).toBe(64);
		retire(null);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect([service.stats().bufferBytes, real.alive.size]).toEqual([0, 0]);
	});

	it('tells the worker of an error in its own commands and of a failed compile', async () => {
		const real = fakeDevice();
		const device = (await connect(real.device).relayed)!;
		const errors: string[] = [];
		device.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
		real.failNext('too many bindings');
		buffer(device);
		await device.queue.onSubmittedWorkDone();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(errors).toEqual(['too many bindings']);
		await expect(
			device.createComputePipelineAsync({ compute: { entryPoint: 'bad' } } as never),
		).rejects.toThrow('does not compile');
	});

	it('frees everything of a worker that goes, and leaves the device to the Canvas', async () => {
		const real = fakeDevice();
		const { service, relayed } = connect(real.device);
		const device = (await relayed)!;
		const a = buffer(device);
		buffer(device);
		a.destroy();
		await device.queue.onSubmittedWorkDone();
		expect(real.alive.size).toBe(1);
		service.close('left');
		expect(real.alive.size).toBe(0);
		expect(real.log).not.toContain('destroyed');
		expect(((await device.lost) as { reason: string }).reason).toBe('left');
		await expect(device.queue.onSubmittedWorkDone()).rejects.toThrow('left');
	});

	it('ends for the worker when the Canvas loses its device or takes no more work', async () => {
		const real = fakeDevice();
		const lost = (await connect(real.device).relayed)!;
		const waiting = lost.queue.onSubmittedWorkDone();
		await waiting;
		real.lose({ reason: 'unknown' });
		expect(((await lost.lost) as { reason: string }).reason).toBe('device-lost');

		const refused = (await connect(fakeDevice().device, async () => null).relayed)!;
		refused.queue.submit([refused.createCommandEncoder().finish()]);
		expect(((await refused.lost) as { reason: string }).reason).toBe('no-gpu-slot');
		expect(await connect(null).relayed).toBeNull();
	});

	it('keeps the scopes of the worker apart from what the renderer does', async () => {
		const real = fakeDevice();
		let open = 0;
		const { pushErrorScope, popErrorScope } = real.device;
		real.device.pushErrorScope = (filter) => (open++, pushErrorScope(filter));
		real.device.popErrorScope = () => (open--, popErrorScope());
		const { service, relayed } = connect(real.device);
		const device = (await relayed)!;
		device.pushErrorScope('validation');
		device.pushErrorScope('out-of-memory');
		real.failNext('no memory');
		buffer(device, 64);
		await device.queue.onSubmittedWorkDone();
		// The worker still has both open, and the device has none.
		expect(open).toBe(0);
		const found = [await device.popErrorScope(), await device.popErrorScope()];
		expect(found.filter(Boolean)).toEqual([{ message: 'no memory' }]);
		expect(service.stats()).toMatchObject({ buffers: 1, bufferBytes: 64, peakBufferBytes: 64 });
		service.close('left');
		expect(service.stats()).toMatchObject({ buffers: 0, bufferBytes: 0, peakBufferBytes: 64 });
	});

	it('gives a helper the device of its owner, and another when the owner gets one', async () => {
		/** A worker seen from outside: what is posted to it reaches its listeners. */
		const worker = () => {
			const listeners: ((event: MessageEvent) => void)[] = [];
			return {
				addEventListener: (_: 'message', listener: (event: MessageEvent) => void) =>
					void listeners.push(listener),
				postMessage: (data: unknown) => {
					for (const listener of listeners)
						listener({ data, stopImmediatePropagation() {} } as MessageEvent);
				},
			};
		};
		const [canvas, other] = [fakeDevice(), fakeDevice()];
		const owner = worker();
		const name = (device: GpuDevice) => {
			const { port1, port2 } = new MessageChannel();
			ports.push(port1, port2);
			owner.postMessage({ kind: 'gpu-device', port: port2 });
			return serveDevice({
				port: port1 as unknown as RelayPort,
				device,
				group: async (submit) => (submit(), DONE),
			});
		};
		let again = () => {};
		const own = deviceFromOwner(owner, () => again());
		const helper = worker();
		const helpers = deviceFromOwner(helper);
		let take = lendDevice(helper, own);
		again = () => {
			void take();
			take = lendDevice(helper, own);
		};
		const service = name(canvas.device);
		const first = (await helpers())!;
		buffer(first);
		first.queue.submit([first.createCommandEncoder().finish()]);
		await first.queue.onSubmittedWorkDone();
		expect(canvas.log[0]).toBe('submit ');
		expect(canvas.log.filter((line) => line !== 'settled')).toHaveLength(1);
		expect(canvas.alive.size).toBe(1);

		service.close('left');
		await first.lost;
		expect(canvas.alive.size).toBe(0);
		name(other.device);
		const second = (await helpers())!;
		buffer(second);
		await second.queue.onSubmittedWorkDone();
		expect(other.alive.size).toBe(1);
		// A helper that goes leaves nothing behind, and tells when that is so.
		second.queue.submit([second.createCommandEncoder().finish()]);
		await second.queue.onSubmittedWorkDone();
		await take();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(other.alive.size).toBe(0);
	});

	it('closes cleanly when the Canvas has no device without throwing a ReferenceError', async () => {
		const { service, relayed } = connect(null);
		expect(await relayed).toBeNull();
		await expect(service.close('disposed')).resolves.toBeUndefined();
		expect(service.stats()).toMatchObject({ buffers: 0, objects: 0, bindGroups: 0 });
	});

	it('releases temporary bind groups across 100 batches with zero retained bind groups', async () => {
		const real = fakeDevice();
		const { service, relayed } = connect(real.device);
		const device = (await relayed)!;
		const persistent = buffer(device, 128);
		const layout = device.createBindGroupLayout({ entries: [] });
		const module = device.createShaderModule({ code: '' });
		const pipeline = await device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'main' },
		} as never);
		for (let batch = 0; batch < 100; batch++) {
			const g1 = device.createBindGroup({
				layout,
				entries: [{ binding: 0, resource: { buffer: persistent } }],
			});
			const g2 = device.createBindGroup({
				layout,
				entries: [{ binding: 0, resource: { buffer: persistent } }],
			});
			const encoder = device.createCommandEncoder();
			const pass = encoder.beginComputePass();
			pass.setPipeline(pipeline);
			pass.setBindGroup(0, g1);
			pass.dispatchWorkgroups(1);
			pass.setBindGroup(0, g2);
			pass.dispatchWorkgroups(1);
			pass.end();
			device.queue.submit([encoder.finish()]);
			releaseGpuObject(device, g1);
			releaseGpuObject(device, g2);
		}
		await device.queue.onSubmittedWorkDone();
		expect(service.stats().bindGroups).toBe(0);

		// Also verify dropping a buffer automatically prunes bind groups bound to it.
		const tempBuf = buffer(device, 64);
		device.createBindGroup({
			layout,
			entries: [{ binding: 0, resource: { buffer: tempBuf } }],
		});
		await device.queue.onSubmittedWorkDone();
		expect(service.stats().bindGroups).toBe(1);
		tempBuf.destroy();
		await device.queue.onSubmittedWorkDone();
		expect(service.stats().bindGroups).toBe(0);
		await service.close('done');
	});

	it('exports, resolves, drops, and retires resident display textures cleanly', async () => {
		const real = fakeDevice();
		const { service, relayed } = connect(real.device);
		const device = (await relayed)!;
		const mkTex = (format: string) =>
			device.createTexture!({ size: [16, 16], format, usage: 0x0c });
		const color = mkTex('rgba32float');
		const albedo = mkTex('rgba32float');
		const normal = mkTex('rgba32float');
		const display = mkTex('rgba16float');
		const colorView = color.createView();
		const layout = device.createBindGroupLayout({ entries: [] });
		const bg = device.createBindGroup({
			layout,
			entries: [{ binding: 0, resource: colorView }],
		});
		device.exportResidentPass!('tile:1:1:1', { color, albedo, normal, display });
		await device.queue.onSubmittedWorkDone();
		const exported = service.residentPass('tile:1:1:1');
		expect(exported).not.toBeNull();
		expect(exported!.display).toBeDefined();
		exported!.release();
		// Texture bytes are tracked in bufferBytes: 3×16×16×16 + 16×16×8 = 14,336 B.
		expect(service.stats().bufferBytes).toBe(14336);
		releaseGpuObject(device, bg);
		device.dropResidentPass!('tile:1:1:1');
		color.destroy();
		albedo.destroy();
		normal.destroy();
		display.destroy();
		await device.queue.onSubmittedWorkDone();
		expect(service.residentPass('tile:1:1:1')).toBeNull();
		expect(service.stats().bindGroups).toBe(0);
		expect(service.stats().bufferBytes).toBe(0);
		expect(real.alive.size).toBe(0);
		await service.close('done');
	});

	it('keeps what a reader has on loan until the reader is done and the GPU with it', async () => {
		const real = fakeDevice();
		const { service, relayed } = connect(real.device);
		const device = (await relayed)!;
		const names = ['color', 'albedo', 'normal', 'display'] as const;
		const made = names.map((name) =>
			device.createTexture!({
				size: [16, 16],
				format: name === 'display' ? 'rgba16float' : 'rgba32float',
				usage: 0x0c,
			}),
		);
		const [color, albedo, normal, display] = made as [never, never, never, never];
		device.exportResidentPass!('pass', { color, albedo, normal, display });
		await device.queue.onSubmittedWorkDone();
		const guides = service.residentPass('pass', ['color', 'albedo', 'normal'])!;
		const shown = service.residentPass('pass', ['display'])!;
		const again = service.residentPass('pass', ['display'])!;
		expect(shown.display).toBe(again.display);
		expect(shown.color).toBeUndefined();

		// A new view stops the trace while the picture is being cleaned.
		device.dropResidentPass!('pass');
		for (const texture of made) texture.destroy();
		await device.queue.onSubmittedWorkDone();
		expect(real.alive.size).toBe(4);
		expect(service.stats().bufferBytes).toBe(14336);
		expect(service.residentPass('pass')).toBeNull();

		let done!: () => void;
		vi.spyOn(real.device.queue, 'onSubmittedWorkDone').mockReturnValueOnce(
			new Promise((resolve) => (done = () => resolve(undefined as never))),
		);
		guides.release();
		guides.release();
		await new Promise((resolve) => setTimeout(resolve));
		// It has submitted its last work, which the GPU still reads them for.
		expect(real.alive.size).toBe(4);
		done();
		await vi.waitFor(() => expect(real.alive.size).toBe(1));
		shown.release();
		await new Promise((resolve) => setTimeout(resolve));
		expect(real.alive.size).toBe(1);

		// The worker leaves; the picture on screen outlives it, and nobody waits for it.
		await service.close('done');
		expect(real.alive.size).toBe(1);
		again.release();
		await vi.waitFor(() => expect(real.alive.size).toBe(0));
		expect(service.stats().bufferBytes).toBe(0);
	});

	it('keeps relayed planner reservations charged across unconfirmed retirement until actual device loss', async () => {
		const worker = () => {
			const listeners: ((event: MessageEvent) => void)[] = [];
			return {
				addEventListener: (_: 'message', listener: (event: MessageEvent) => void) =>
					void listeners.push(listener),
				postMessage: (data: unknown) => {
					for (const listener of listeners)
						listener({ data, stopImmediatePropagation() {} } as MessageEvent);
				},
			};
		};
		const real = fakeDevice();
		let retire!: (reason: string | null) => void;
		const owner = worker();
		const own = deviceFromOwner(owner);
		const { port1, port2 } = new MessageChannel();
		ports.push(port1, port2);
		owner.postMessage({ kind: 'gpu-device', port: port2 });
		const service = serveDevice({
			port: port1 as unknown as RelayPort,
			device: real.device,
			group: async (submit) => {
				submit();
				return { error: null, retired: new Promise((resolve) => (retire = resolve)) };
			},
		});
		const helper = worker();
		const helpers = deviceFromOwner(helper);
		const take = lendDevice(helper, own);
		const device = (await helpers())!;
		buffer(device, 128);
		device.queue.submit([device.createCommandEncoder().finish()]);
		await new Promise((resolve) => setTimeout(resolve, 15));

		// Simulate helper termination while GPU retirement is still unconfirmed!
		let released = false;
		const taking = take().then(() => {
			released = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 15));
		// MUST NOT release while retirement is pending!
		expect(released).toBe(false);
		expect(real.alive.size).toBe(1);
		expect(service.stats().bufferBytes).toBe(128);

		// Unconfirmed retirement: MUST STILL NOT release until actual device loss!
		retire('gpu-retirement-unconfirmed:timeout');
		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(released).toBe(false);
		expect(real.alive.size).toBe(1);
		expect(service.stats().bufferBytes).toBe(128);

		// Actual device loss finally frees resources and settles retirement!
		real.lose({ reason: 'destroyed' });
		await taking;
		await new Promise((resolve) => setTimeout(resolve, 15));
		expect(released).toBe(true);
		expect(real.alive.size).toBe(0);
		expect(service.stats().bufferBytes).toBe(0);
		await service.close('done');
	});

	it.each(['retired', 'unconfirmed'] as const)(
		'charges the scratch of an operation until it is freed, when its retirement is %s',
		async (status) => {
			const real = fakeDevice();
			const { retire, inSlot } = slot();
			const { service, relayed } = connect(real.device, inSlot);
			const device = (await relayed)!;
			const capacity = createOpticalCapacity({ cpu: 2 ** 20, gpu: 2 ** 20 });
			const ops = await createResidentFieldGpuOps(device, capacity);
			const target = buffer(device, 64);
			const rest = () => new Promise((resolve) => setTimeout(resolve, 30));
			const added = ops.addSparseI64(target, 8, Uint32Array.of(0, 1, 0, 0)).then(
				() => 'done',
				() => 'failed',
			);
			await rest();
			expect(capacity.stats().used.gpu).toBe(32);
			expect(real.alive.size).toBe(3);
			retire.shift()!(
				status === 'retired' ? { status } : { status, reason: 'timeout' },
			);
			await rest();
			if (status === 'retired') {
				while (retire.length > 0) {
					retire.shift()!({ status });
					await rest();
				}
				expect(await added).toBe('done');
			} else {
				expect(await added).toBe('failed');
				// The Canvas still holds the buffers, so they are still charged.
				expect(real.alive.size).toBe(3);
				expect(capacity.stats().used.gpu).toBe(32);
				real.lose({ reason: 'destroyed' });
				await rest();
				expect(real.alive.size).toBe(0);
			}
			await rest();
			expect(capacity.stats().used.gpu).toBe(0);
			await service.close('done');
		},
	);

	it('reconciles per-owner mapped byte attribution byte-for-byte with total mappedBytes', async () => {
		const real = fakeDevice();
		const { service, relayed } = connect(real.device);
		const device = (await relayed)!;
		const a = device.createBuffer({
			size: 64,
			usage: 1,
			label: 'gpu-resident-photons:meta',
		});
		const b = device.createBuffer({
			size: 128,
			usage: 1,
			label: 'gpu-d1:project-q-rhs',
		});
		await a.mapAsync(1, 0, 64);
		a.unmap();
		await b.mapAsync(1, 0, 128);
		b.unmap();
		await a.mapAsync(1, 0, 32);
		a.unmap();
		const stats = service.stats();
		expect(stats.maps).toBe(3);
		expect(stats.mappedBytes).toBe(224);
		expect(stats.mappedByOwner).toEqual({
			'gpu-resident-photons:meta': { maps: 2, bytes: 96 },
			'gpu-d1:project-q-rhs': { maps: 1, bytes: 128 },
		});
		await service.close('done');
	});
});

describe('light that goes along with a World', () => {
	const setUp = async () => {
		const real = fakeDevice();
		const { service, relayed } = connect(real.device);
		const device = (await relayed)!;
		const [kept, other] = [buffer(device, 8), buffer(device, 8)];
		device.queue.writeBuffer(kept, 0, Uint32Array.of(5, 6));
		device.takeAlong!([kept]);
		await device.queue.onSubmittedWorkDone();
		return { real, service, device, kept, other };
	};

	it('is copied once when the World leaves, and then all is freed', async () => {
		const { real, service, device, kept, other } = await setUp();
		const freed = service.close(LEFT);
		// The Canvas is still charged for the copy.
		expect(real.alive.size).toBe(3);
		let ended = false;
		const unheld = deviceUnheld(real.device).then(() => (ended = true));
		expect(ended).toBe(false);
		await freed;
		await unheld;
		expect(real.alive.size).toBe(0);
		expect((await device.takenAlong!(kept))!.byteLength).toBe(8);
		expect(await device.takenAlong!(other)).toBeNull();
		expect(real.log.filter((line) => line.startsWith('submit copy'))).toHaveLength(1);
	});

	it.each(['replaced', 'disposed', 'device-lost'])('stays behind when it is %s', async (reason) => {
		const { real, service, device, kept } = await setUp();
		await service.close(reason);
		expect(await device.takenAlong!(kept)).toBeNull();
		expect(real.log.some((line) => line.startsWith('submit copy'))).toBe(false);
	});
});
