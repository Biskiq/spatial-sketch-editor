import { afterEach, describe, expect, it } from 'vitest';
import type { GpuDevice } from '$lib/render/gpu-view/device';
import { openRelayedDevice, type RelayPort } from '$lib/render/gpu-view/device-relay';
import { deviceFromOwner, lendDevice } from '$lib/render/optics/device-port';
import { serveDevice } from '$lib/render/optics/device-service';

/** A device that writes down what it was told; a buffer holds what was written to it. */
function fakeDevice() {
	const log: string[] = [];
	let names = 0;
	let scopeError: { message: string } | null = null;
	let lose!: (info: { reason: string }) => void;
	const lost = new Promise<{ reason: string }>((resolve) => (lose = resolve));
	const alive = new Set<string>();
	const named = (kind: string) => ({ name: `${kind}${++names}` });
	const nameOf = (object: unknown) => (object as { name: string }).name;
	const device = {
		limits: {
			maxBufferSize: 1024,
			maxStorageBufferBindingSize: 512,
			maxComputeWorkgroupsPerDimension: 64,
		},
		lost,
		queue: {
			writeBuffer(buffer: { bytes: Uint8Array }, at: number, data: ArrayBuffer) {
				buffer.bytes.set(new Uint8Array(data), at);
				log.push(`write ${nameOf(buffer)} ${at}+${data.byteLength}`);
			},
			submit(commands: { steps: string[] }[]) {
				log.push(`submit ${commands.map(({ steps }) => steps.join(' ')).join('|')}`);
			},
			onSubmittedWorkDone: async () => void log.push('settled'),
		},
		createBuffer({ size }: { size: number }) {
			const own = named('buffer');
			alive.add(own.name);
			const bytes = new Uint8Array(size);
			return {
				...own,
				size,
				bytes,
				mapAsync: async () => {},
				getMappedRange: (offset: number, count: number) =>
					bytes.buffer.slice(offset, offset + count),
				unmap() {},
				destroy: () => void alive.delete(own.name),
			};
		},
		createShaderModule: () => named('module'),
		createBindGroupLayout: () => named('layout'),
		createPipelineLayout: ({ bindGroupLayouts }: { bindGroupLayouts: unknown[] }) => {
			log.push(`pipeline-layout ${bindGroupLayouts.map(nameOf)}`);
			return named('pipelineLayout');
		},
		createBindGroup: ({ entries }: { entries: { resource: { buffer: unknown } }[] }) => {
			log.push(`group ${entries.map(({ resource }) => nameOf(resource.buffer))}`);
			return named('group');
		},
		createComputePipelineAsync: async ({ compute }: { compute: { entryPoint: string } }) => {
			if (compute.entryPoint === 'bad') throw new Error('does not compile');
			return { ...named('pipeline'), getBindGroupLayout: (i: number) => named(`own${i}-`) };
		},
		createCommandEncoder() {
			const steps: string[] = [];
			return {
				beginComputePass: () => ({
					setPipeline: (p: unknown) => void steps.push(nameOf(p)),
					setBindGroup: (i: number, g: unknown, offsets: number[]) =>
						void steps.push(`${i}:${nameOf(g)}@${offsets}`),
					dispatchWorkgroups: (x: number, y: number) => void steps.push(`${x}x${y}`),
					end: () => void steps.push('end'),
				}),
				clearBuffer: (b: unknown, at: number, size: number) =>
					void steps.push(`clear ${nameOf(b)} ${at}+${size}`),
				copyBufferToBuffer: (a: unknown, at: number, b: unknown, to: number, size: number) =>
					void steps.push(`copy ${nameOf(a)}@${at} ${nameOf(b)}@${to} ${size}`),
				finish: () => ({ steps }),
			};
		},
		pushErrorScope() {},
		popErrorScope: async () => {
			const found = scopeError;
			scopeError = null;
			return found;
		},
		addEventListener() {},
		destroy: () => void log.push('destroyed'),
	};
	return {
		device: device as unknown as GpuDevice,
		log,
		alive,
		lose,
		failNext: (message: string) => (scopeError = { message }),
	};
}

const ports: MessagePort[] = [];
afterEach(() => {
	for (const port of ports.splice(0)) port.close();
});
function connect(
	device: GpuDevice | null,
	group: (submit: () => void) => Promise<boolean> = async (submit) => (submit(), true),
) {
	const { port1, port2 } = new MessageChannel();
	ports.push(port1, port2);
	const service = serveDevice({ port: port1 as unknown as RelayPort, device, group });
	return { service, relayed: openRelayedDevice(port2 as unknown as RelayPort) };
}
const buffer = (device: GpuDevice, size = 64) => device.createBuffer({ size, usage: 1 });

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
		const { relayed } = connect(real.device, async (submit) => (await free, submit(), true));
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

		const refused = (await connect(fakeDevice().device, async () => false).relayed)!;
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
				group: async (submit) => (submit(), true),
			});
		};
		let again = () => {};
		const own = deviceFromOwner(owner, () => again());
		const helper = worker();
		const helpers = deviceFromOwner(helper);
		let take = lendDevice(helper, own);
		again = () => {
			take();
			take = lendDevice(helper, own);
		};
		const service = name(canvas.device);
		const first = (await helpers())!;
		buffer(first);
		first.queue.submit([first.createCommandEncoder().finish()]);
		await first.queue.onSubmittedWorkDone();
		expect(canvas.log).toEqual(['submit ', 'settled']);
		expect(canvas.alive.size).toBe(1);

		service.close('left');
		await first.lost;
		expect(canvas.alive.size).toBe(0);
		name(other.device);
		const second = (await helpers())!;
		buffer(second);
		await second.queue.onSubmittedWorkDone();
		expect(other.alive.size).toBe(1);
		// A helper that goes leaves nothing behind.
		take();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(other.alive.size).toBe(0);
	});
});
