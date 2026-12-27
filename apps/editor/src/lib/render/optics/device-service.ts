/**
 * G4 · gives the optical scene worker the device that draws the Canvas.
 *
 * The commands arrive in the order the worker wrote them (`gpu-view/device-relay.ts`), and are given to
 * the device in that order. Work that is submitted waits for the one GPU slot of the Canvas, and what
 * follows it waits too. Whatever was made for a worker is freed when it goes.
 */
import type { GpuBuffer, GpuDevice, GpuEncoder } from '../gpu-view/device';
import { MAP_READ } from '../gpu-view/device';
import type {
	EncoderCommand,
	RelayCommand,
	RelayPort,
	RelayReply,
	RemoteRef,
} from '../gpu-view/device-relay';

export type DeviceServiceStats = {
	readonly groups: number;
	readonly buffers: number;
	readonly writtenBytes: number;
	readonly mappedBytes: number;
	readonly maps: number;
	/** Longest that one message held this thread, in milliseconds. */
	readonly longestTurnMs: number;
	/** Of the time from asking for the GPU slot to having it. */
	readonly slotWaitMs: number;
};

/** Submissions of one group: together they stay below 25 ms. */
const GROUP = 2;

export function serveDevice(options: {
	readonly port: RelayPort;
	readonly device: GpuDevice | null;
	/**
	 * Runs `submit` once the GPU slot of the Canvas is free, and tells when it has run; false when this
	 * device takes no more work.
	 */
	readonly group: (submit: () => void) => Promise<boolean>;
}) {
	const { port, device, group } = options;
	const objects = new Map<number, unknown>();
	const buffers = new Set<GpuBuffer>();
	const queue: RelayCommand[] = [];
	let running = false;
	let closed = false;
	let stats: DeviceServiceStats = {
		groups: 0,
		buffers: 0,
		writtenBytes: 0,
		mappedBytes: 0,
		maps: 0,
		longestTurnMs: 0,
		slotWaitMs: 0,
	};
	const reply = (message: RelayReply, transfer: Transferable[] = []) => {
		if (!closed) port.postMessage(message, transfer);
	};
	function close(reason: string) {
		if (closed) return;
		reply({ kind: 'lost', reason });
		closed = true;
		port.onmessage = null;
		port.close();
		queue.length = 0;
		objects.clear();
		for (const buffer of buffers) buffer.destroy();
		buffers.clear();
	}
	if (!device) {
		reply({ kind: 'device', limits: null });
		return { close, stats: () => stats };
	}
	const { maxBufferSize, maxStorageBufferBindingSize, maxComputeWorkgroupsPerDimension } =
		device.limits;
	void device.lost.then(
		() => close('device-lost'),
		() => close('device-lost'),
	);

	const objectOf = <T>({ gpu }: RemoteRef): T => {
		const found = objects.get(gpu);
		if (found === undefined) throw new Error(`unknown-gpu-object:${gpu}`);
		return found as T;
	};
	/** A descriptor with the objects that its numbers stand for. */
	const real = (value: unknown): unknown => {
		if (typeof value !== 'object' || value === null) return value;
		if (Array.isArray(value)) return value.map(real);
		if (typeof (value as RemoteRef).gpu === 'number') return objectOf(value as RemoteRef);
		return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, real(part)]));
	};
	function encode(commands: readonly EncoderCommand[]): unknown {
		const encoder: GpuEncoder = device!.createCommandEncoder();
		for (const command of commands)
			if ('pass' in command) {
				const pass = encoder.beginComputePass();
				for (const step of command.pass)
					if (step[0] === 'pipeline') pass.setPipeline(objectOf(step[1]));
					else if (step[0] === 'group') pass.setBindGroup(step[1], objectOf(step[2]), [...step[3]]);
					else pass.dispatchWorkgroups(step[1], step[2]);
				pass.end();
			} else if ('clear' in command) {
				const [buffer, offset, size] = command.clear;
				encoder.clearBuffer(objectOf(buffer), offset, size);
			} else {
				const [from, at, to, start, size] = command.copy;
				encoder.copyBufferToBuffer(objectOf(from), at, objectOf(to), start, size);
			}
		return encoder.finish();
	}
	const answer = (id: number, work: Promise<unknown>) =>
		void work.then(
			(value) => reply({ kind: 'answer', reply: id, value }),
			(error: unknown) => reply({ kind: 'fault', reply: id, reason: String(error).slice(0, 300) }),
		);
	/** The device also draws: an error is this worker's only when its own command made it. */
	function watched(run: () => void) {
		device!.pushErrorScope('validation');
		try {
			run();
		} finally {
			device!.popErrorScope().then(
				(error) => {
					if (error)
						reply({ kind: 'error', message: String((error as { message?: string }).message) });
				},
				() => {},
			);
		}
	}
	function run(command: Exclude<RelayCommand, { readonly submit: unknown }>): void {
		if ('make' in command) {
			const made = (device![command.make] as (from: never) => unknown)(real(command.from) as never);
			objects.set(command.id, made);
			if (command.make === 'createBuffer') {
				buffers.add(made as GpuBuffer);
				stats = { ...stats, buffers: buffers.size };
			}
		} else if ('layoutOf' in command)
			objects.set(
				command.id,
				objectOf<{ getBindGroupLayout(index: number): unknown }>(
					command.layoutOf,
				).getBindGroupLayout(command.index),
			);
		else if ('compile' in command)
			answer(
				command.reply,
				device!
					.createComputePipelineAsync(real(command.compile) as object)
					.then((pipeline) => void objects.set(command.id, pipeline)),
			);
		else if ('write' in command) {
			device!.queue.writeBuffer(objectOf(command.write), command.at, command.data);
			stats = { ...stats, writtenBytes: stats.writtenBytes + command.data.byteLength };
		} else if ('settled' in command) answer(command.settled, device!.queue.onSubmittedWorkDone());
		else if ('map' in command) {
			const buffer = objectOf<GpuBuffer>(command.map);
			const { offset, size, reply: id } = command;
			buffer.mapAsync(MAP_READ, offset, size).then(
				() => {
					const bytes = buffer.getMappedRange(offset, size).slice(0);
					buffer.unmap();
					stats = { ...stats, maps: stats.maps + 1, mappedBytes: stats.mappedBytes + size };
					reply({ kind: 'answer', reply: id, value: bytes }, [bytes]);
				},
				(error: unknown) =>
					reply({ kind: 'fault', reply: id, reason: String(error).slice(0, 300) }),
			);
		} else if ('pushScope' in command) device!.pushErrorScope(command.pushScope);
		else if ('popScope' in command)
			answer(
				command.popScope,
				device!.popErrorScope().then((error) => (error ? { message: String(error) } : null)),
			);
		else {
			const buffer = objectOf<GpuBuffer>(command.drop);
			buffer.destroy();
			buffers.delete(buffer);
			objects.delete(command.drop.gpu);
			stats = { ...stats, buffers: buffers.size };
		}
	}
	/** What pops a scope answers to the worker, so it stands outside the scope of its message. */
	const scoped = (command: RelayCommand) => 'pushScope' in command || 'popScope' in command;
	/** What needs no slot, up to the next submission. */
	function runReady(): void {
		const started = performance.now();
		while (queue.length && !closed && !('submit' in queue[0]!)) {
			const command = queue.shift()! as Exclude<RelayCommand, { readonly submit: unknown }>;
			if (scoped(command)) run(command);
			else watched(() => run(command));
		}
		const took = performance.now() - started;
		if (took > stats.longestTurnMs) stats = { ...stats, longestTurnMs: took };
	}
	async function drain() {
		if (running) return;
		running = true;
		try {
			while (queue.length && !closed) {
				runReady();
				if (!queue.length) continue;
				const asked = performance.now();
				const ran = await group(() => {
					stats = {
						...stats,
						groups: stats.groups + 1,
						slotWaitMs: stats.slotWaitMs + performance.now() - asked,
					};
					for (let i = 0; i < GROUP && !closed && queue.length; i++) {
						const next = queue.shift()!;
						if ('submit' in next) watched(() => device!.queue.submit(next.submit.map(encode)));
						runReady();
					}
				});
				if (!ran) close('no-gpu-slot');
			}
		} catch (error) {
			reply({ kind: 'error', message: String(error).slice(0, 300) });
			close('relay-failed');
		} finally {
			running = false;
		}
	}
	port.onmessage = ({ data }) => {
		queue.push(...(data as RelayCommand[]));
		void drain();
	};
	reply({
		kind: 'device',
		limits: { maxBufferSize, maxStorageBufferBindingSize, maxComputeWorkgroupsPerDimension },
	});
	return { close, stats: () => stats };
}
