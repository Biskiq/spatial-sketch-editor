/**
 * G4 · gives the optical scene worker the device that draws the Canvas.
 *
 * The commands arrive in the order the worker wrote them (`gpu-view/device-relay.ts`), and are given to
 * the device in that order. All work of its queue, writes too, waits for the one GPU slot of the Canvas,
 * and what follows it waits too. Whatever was made for a worker is freed when it goes.
 */
import { REPLACED, type SlotRun } from './gpu-slot';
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
	readonly bufferBytes: number;
	readonly peakBufferBytes: number;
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
/** Bytes written in one group, unless a single write is longer. */
const GROUP_BYTES = 8 * 2 ** 20;

export function serveDevice(options: {
	readonly port: RelayPort;
	readonly device: GpuDevice | null;
	/**
	 * Runs `submit`, once at most, when the GPU slot of the Canvas is free, and resolves when it has run;
	 * `null` when this device takes no more work.
	 */
	readonly group: (submit: () => void) => Promise<SlotRun | null>;
}) {
	const { port, device, group } = options;
	const objects = new Map<number, unknown>();
	const buffers = new Set<GpuBuffer>();
	const queue: RelayCommand[] = [];
	let running = false;
	/** Of the last group: `null` once the GPU is done with it, or why that is not known. */
	let retired: Promise<string | null> = Promise.resolve(null);
	/** Whether the GPU may still be at it. */
	let busy = false;
	let freed: Promise<void> | null = null;
	let closed = false;
	let stats: DeviceServiceStats = {
		groups: 0,
		buffers: 0,
		bufferBytes: 0,
		peakBufferBytes: 0,
		writtenBytes: 0,
		mappedBytes: 0,
		maps: 0,
		longestTurnMs: 0,
		slotWaitMs: 0,
	};
	const reply = (message: RelayReply, transfer: Transferable[] = []) => {
		if (!closed) port.postMessage(message, transfer);
	};
	/**
	 * Ends it for the worker at once. What was made for it is freed, and no longer counted, when the GPU is
	 * done with the work that uses it; the promise tells when.
	 */
	function close(reason: string): Promise<void> {
		if (freed) return freed;
		reply({ kind: 'lost', reason });
		closed = true;
		port.onmessage = null;
		port.close();
		queue.length = 0;
		objects.clear();
		scopes.length = 0;
		if (busy) return (freed = gpuDone().then(free));
		free();
		return (freed = Promise.resolve());
	}
	function free(): void {
		for (const buffer of buffers) buffer.destroy();
		buffers.clear();
		count(-stats.bufferBytes);
	}
	/** Without the word of the coordinator only the end of the device, or its own word, will do. */
	async function gpuDone(): Promise<void> {
		const gone = device!.lost.then(
			() => null,
			() => null,
		);
		const reason = await Promise.race([retired, gone]);
		if (reason === null) return;
		if (reason !== REPLACED) return void (await gone);
		await Promise.race([gone, device!.queue.onSubmittedWorkDone().catch(() => gone)]);
	}
	function count(bytes: number) {
		const bufferBytes = stats.bufferBytes + bytes;
		stats = {
			...stats,
			buffers: buffers.size,
			bufferBytes,
			peakBufferBytes: Math.max(stats.peakBufferBytes, bufferBytes),
		};
	}
	if (!device) {
		reply({ kind: 'device', limits: null });
		return { close, stats: () => stats };
	}
	const { maxBufferSize, maxStorageBufferBindingSize, maxComputeWorkgroupsPerDimension } =
		device.limits;
	void device.lost.then(
		() => void close('device-lost'),
		() => void close('device-lost'),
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
	/**
	 * Scopes that the worker has open. They are kept here, since its commands may come in several
	 * messages, and an open scope of the device would catch what the renderer does in between.
	 */
	const scopes: {
		readonly filter: 'out-of-memory' | 'validation';
		readonly errors: Promise<{ readonly message: string } | null>[];
	}[] = [];
	const errorOf = (found: Promise<unknown>) =>
		found.then(
			(error) => (error ? { message: String((error as { message?: string }).message) } : null),
			// The device is gone, which it says itself.
			() => null,
		);
	/** The device also draws: an error is this worker's only when its own command made it. */
	function watched(run: () => void) {
		device!.pushErrorScope('out-of-memory');
		device!.pushErrorScope('validation');
		try {
			run();
		} finally {
			for (const filter of ['validation', 'out-of-memory'] as const) {
				const found = errorOf(device!.popErrorScope());
				const scope = scopes.findLast((open) => open.filter === filter);
				if (scope) scope.errors.push(found);
				else void found.then((error) => error && reply({ kind: 'error', ...error }));
			}
		}
	}
	function run(command: RelayCommand): void {
		if ('submit' in command) device!.queue.submit(command.submit.map(encode));
		else if ('make' in command) {
			const made = (device![command.make] as (from: never) => unknown)(real(command.from) as never);
			objects.set(command.id, made);
			if (command.make === 'createBuffer') {
				buffers.add(made as GpuBuffer);
				count((made as GpuBuffer).size);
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
		} else if ('settled' in command) answer(command.settled, confirmed());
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
		} else if ('pushScope' in command) scopes.push({ filter: command.pushScope, errors: [] });
		else if ('popScope' in command)
			answer(
				command.popScope,
				Promise.all(scopes.pop()?.errors ?? []).then(
					(errors) => errors.find((error) => error !== null) ?? null,
				),
			);
		else {
			const buffer = objectOf<GpuBuffer>(command.drop);
			objects.delete(command.drop.gpu);
			const drop = () => {
				if (!buffers.delete(buffer)) return;
				buffer.destroy();
				count(-buffer.size);
			};
			if (busy) void gpuDone().then(drop);
			else drop();
		}
	}
	/** Done as the GPU says, and as the slot of the Canvas has it. */
	async function confirmed(): Promise<void> {
		const last = retired;
		await device!.queue.onSubmittedWorkDone();
		const reason = await last;
		if (reason !== null) throw new Error(reason);
	}
	/** These end what is watched together. */
	const scoped = (command: RelayCommand) => 'pushScope' in command || 'popScope' in command;
	/**
	 * Runs commands in their order, up to the first that needs the slot, or in the slot up to what one group
	 * may hold. Each leaves the queue before it runs: one that fails is never run again.
	 */
	function runReady(inSlot: boolean): void {
		const started = performance.now();
		let submissions = 0;
		let written = 0;
		const ready = (command: RelayCommand | undefined): command is RelayCommand => {
			if (!command || closed) return false;
			if ('submit' in command) return inSlot && submissions < GROUP;
			if ('write' in command)
				return inSlot && (written === 0 || written + command.data.byteLength <= GROUP_BYTES);
			return true;
		};
		while (ready(queue[0])) {
			if (scoped(queue[0]!)) {
				run(queue.shift()!);
				continue;
			}
			watched(() => {
				while (ready(queue[0]) && !scoped(queue[0]!)) {
					const command = queue.shift()!;
					if ('submit' in command) submissions++;
					else if ('write' in command) written += command.data.byteLength;
					run(command);
				}
			});
		}
		const took = performance.now() - started;
		if (took > stats.longestTurnMs) stats = { ...stats, longestTurnMs: took };
	}
	async function drain() {
		if (running) return;
		running = true;
		try {
			while (queue.length && !closed) {
				runReady(false);
				if (!queue.length || closed) continue;
				const asked = performance.now();
				let retire!: (reason: string | null) => void;
				const mine = new Promise<string | null>((resolve) => (retire = resolve));
				const ran = await group(() => {
					if (closed) return;
					retired = mine;
					busy = true;
					stats = {
						...stats,
						groups: stats.groups + 1,
						slotWaitMs: stats.slotWaitMs + performance.now() - asked,
					};
					runReady(true);
				});
				if (!ran) {
					void close('no-gpu-slot');
					break;
				}
				void ran.retired.then((reason) => {
					retire(reason);
					if (retired !== mine) return;
					if (reason === null) busy = false;
					else void close(reason);
				});
				if (ran.error) throw ran.error;
			}
		} catch (error) {
			reply({ kind: 'error', message: String(error).slice(0, 300) });
			void close('relay-failed');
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
