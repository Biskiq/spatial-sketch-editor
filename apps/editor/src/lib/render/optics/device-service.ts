/**
 * G4 · gives the optical scene worker the device that draws the Canvas.
 *
 * The commands arrive in the order the worker wrote them (`gpu-view/device-relay.ts`), and are given to
 * the device in that order. All work of its queue, writes too, waits for the one GPU slot of the Canvas,
 * and what follows it waits too. Whatever was made for a worker is freed when it goes.
 */
import { gpuDone, type SlotRun } from './gpu-slot';
import type {
	GpuBuffer,
	GpuDevice,
	GpuEncoder,
	GpuTexture,
	ResidentPassLoan,
	ResidentPassTextures,
} from '../gpu-view/device';
import { MAP_READ, USAGE } from '../gpu-view/device';
import { RELAY_FAILED } from './relay-recovery';
import { holdDevice } from '../gpu-view/device-leave';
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
	readonly objects: number;
	readonly bindGroups: number;
	readonly bufferBytes: number;
	readonly peakBufferBytes: number;
	readonly writtenBytes: number;
	readonly mappedBytes: number;
	readonly maps: number;
	/** Per-(owner:purpose) mapped byte attribution reconciled against `mappedBytes` and `maps`. */
	readonly mappedByOwner?: Readonly<
		Record<string, { readonly maps: number; readonly bytes: number }>
	>;
	/** Longest that one message held this thread, in milliseconds. */
	readonly longestTurnMs: number;
	/** Of the time from asking for the GPU slot to having it. */
	readonly slotWaitMs: number;
	/** The part of it in which the GPU had nothing left of what was here before. */
	readonly heldMs: number;
};

/** Submissions of one group: together they stay below 25 ms. */
const GROUP = 2;
/** Bytes written in one group, unless a single write is longer. */
const GROUP_BYTES = 8 * 2 ** 20;

/** Why a service ends when its World goes on in another view. */
export const LEFT = 'left';

export function serveDevice(options: {
	readonly port: RelayPort;
	readonly device: GpuDevice | null;
	/**
	 * Runs `submit`, once at most, when the GPU slot of the Canvas is free, and resolves when it has run;
	 * `null` when this device takes no more work.
	 */
	readonly group: (submit: () => void) => Promise<SlotRun | null>;
	/** Told once, when it ends for whatever reason. */
	readonly ended?: (reason: string) => void;
}) {
	const { port, device, group } = options;
	const objects = new Map<number, unknown>();
	const buffers = new Set<GpuBuffer>();
	const bufferLabels = new WeakMap<GpuBuffer, string>();
	const mappedByOwner = new Map<string, { maps: number; bytes: number }>();
	const textures = new Map<GpuTexture, number>();
	const textureViews = new Map<number, Set<number>>();
	const residentPasses = new Map<string, ResidentPassTextures>();
	/** How many readers on the Canvas have each texture on loan. */
	const loans = new Map<GpuTexture, number>();
	/** Dropped by the worker while on loan. */
	const awaited = new Set<GpuTexture>();
	const bindGroups = new Set<number>();
	/** Maps a buffer's remote id to bind group remote ids that reference it, for automatic pruning. */
	const bufferBindGroups = new Map<number, Set<number>>();
	const bindGroupBuffers = new Map<number, readonly number[]>();
	/**
	 * Scopes that the worker has open. Declared before `close` so null-device teardown cannot hit TDZ.
	 */
	const scopes: {
		readonly filter: 'out-of-memory' | 'validation';
		readonly errors: Promise<{ readonly message: string } | null>[];
	}[] = [];
	const queue: RelayCommand[] = [];
	let along: readonly RemoteRef[] = [];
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
		objects: 0,
		bindGroups: 0,
		bufferBytes: 0,
		peakBufferBytes: 0,
		writtenBytes: 0,
		mappedBytes: 0,
		maps: 0,
		longestTurnMs: 0,
		slotWaitMs: 0,
		heldMs: 0,
	};
	/** Since when the GPU is done with the last group. */
	let freeSince = 0;
	const reply = (message: RelayReply, transfer: Transferable[] = []) => {
		if (!closed) port.postMessage(message, transfer);
	};
	function syncObjectCounts(): void {
		stats = { ...stats, objects: objects.size, bindGroups: bindGroups.size };
	}
	function forgetBindGroup(id: number): void {
		if (!bindGroups.delete(id)) return;
		const refs = bindGroupBuffers.get(id);
		if (refs) {
			for (const bufId of refs) {
				const owners = bufferBindGroups.get(bufId);
				if (owners) {
					owners.delete(id);
					if (owners.size === 0) bufferBindGroups.delete(bufId);
				}
			}
			bindGroupBuffers.delete(id);
		}
	}
	function collectRefIds(value: unknown, out: number[]): void {
		if (typeof value !== 'object' || value === null) return;
		if (Array.isArray(value)) {
			for (const item of value) collectRefIds(item, out);
			return;
		}
		if (typeof (value as RemoteRef).gpu === 'number') {
			out.push((value as RemoteRef).gpu);
			return;
		}
		for (const part of Object.values(value)) collectRefIds(part, out);
	}
	/**
	 * Ends it for the worker at once. What was made for it is freed, and no longer counted, when the GPU is
	 * done with the work that uses it; the promise tells when.
	 */
	function close(reason: string): Promise<void> {
		if (freed) return freed;
		reply({ kind: 'lost', reason });
		closed = true;
		if (options.ended) queueMicrotask(() => options.ended!(reason));
		const going = reason === LEFT ? takeAlong() : null;
		port.onmessage = null;
		queue.length = 0;
		objects.clear();
		bindGroups.clear();
		bufferBindGroups.clear();
		bindGroupBuffers.clear();
		textureViews.clear();
		residentPasses.clear();
		scopes.length = 0;
		syncObjectCounts();
		if (going) {
			freed = Promise.all([going, busy ? gpuDone(device!, retired) : null]).then(free);
			holdDevice(device!, freed);
			return freed;
		}
		if (busy) return (freed = gpuDone(device!, retired).then(free));
		free();
		return (freed = Promise.resolve());
	}
	/** Copies what was named, and sends it once it can be read. A buffer that fails stays behind. */
	function takeAlong(): Promise<unknown> | null {
		const named = along.flatMap(({ gpu }) => {
			const buffer = objects.get(gpu) as GpuBuffer | undefined;
			return buffer && buffers.has(buffer) ? [{ gpu, buffer }] : [];
		});
		if (!device || !named.length) return null;
		try {
			const encoder = device.createCommandEncoder();
			const copies = named.map(({ gpu, buffer }) => {
				const copy = device.createBuffer({ size: buffer.size, usage: USAGE.read | USAGE.to });
				buffers.add(copy);
				count(copy.size);
				encoder.copyBufferToBuffer(buffer, 0, copy, 0, buffer.size);
				return { gpu, copy };
			});
			device.queue.submit([encoder.finish()]);
			return Promise.allSettled(
				copies.map(async ({ gpu, copy }) => {
					await copy.mapAsync(MAP_READ, 0, copy.size);
					const bytes = copy.getMappedRange(0, copy.size).slice(0);
					copy.unmap();
					port.postMessage({ kind: 'taken', buffer: gpu, bytes } satisfies RelayReply, [bytes]);
				}),
			);
		} catch {
			return null;
		}
	}
	function free(): void {
		for (const buffer of buffers) {
			buffer.destroy();
			count(-buffer.size);
		}
		buffers.clear();
		// What a reader still has on loan goes when the reader is done, which the worker need not await.
		for (const texture of [...textures.keys()]) dropTexture(texture);
		count(0);
		try {
			port.postMessage({ kind: 'freed' } satisfies RelayReply, []);
		} catch {
			// Port already closed by peer.
		}
		port.close();
	}
	function dropTexture(texture: GpuTexture): void {
		if (loans.has(texture)) {
			awaited.add(texture);
			return;
		}
		awaited.delete(texture);
		const bytes = textures.get(texture);
		if (bytes === undefined) return;
		textures.delete(texture);
		texture.destroy();
		count(-bytes);
	}
	function lend(
		key: string,
		names: readonly (keyof ResidentPassTextures)[] = ['color', 'albedo', 'normal', 'display'],
	): ResidentPassLoan | null {
		const pass = closed ? undefined : residentPasses.get(key);
		// The export may name what the worker has dropped since.
		if (!pass || names.some((name) => !textures.has(pass[name]) || awaited.has(pass[name])))
			return null;
		const lent = names.map((name) => pass[name]);
		for (const texture of lent) loans.set(texture, (loans.get(texture) ?? 0) + 1);
		let released = false;
		return {
			...Object.fromEntries(names.map((name) => [name, pass[name]])),
			release() {
				if (released) return;
				released = true;
				const back = () => {
					for (const texture of lent) {
						const others = loans.get(texture)! - 1;
						if (others > 0) loans.set(texture, others);
						else {
							loans.delete(texture);
							if (awaited.has(texture)) dropTexture(texture);
						}
					}
				};
				// The reader has submitted its last work by now; a device that is lost has none.
				void device!.queue.onSubmittedWorkDone().then(back, back);
			},
		};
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
		return {
			close,
			stats: () => stats,
			residentPass: (): ResidentPassLoan | null => null,
		};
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
				const buf = made as GpuBuffer;
				buffers.add(buf);
				const lbl = (command.from as { label?: string } | undefined)?.label;
				if (lbl) bufferLabels.set(buf, lbl);
				count(buf.size);
			} else if (command.make === 'createBindGroup') {
				bindGroups.add(command.id);
				const refIds: number[] = [];
				collectRefIds(command.from, refIds);
				const bufIds = refIds.filter((refId) => buffers.has(objects.get(refId) as GpuBuffer));
				if (bufIds.length > 0) {
					bindGroupBuffers.set(command.id, bufIds);
					for (const bufId of bufIds) {
						let set = bufferBindGroups.get(bufId);
						if (!set) {
							set = new Set();
							bufferBindGroups.set(bufId, set);
						}
						set.add(command.id);
					}
				}
			}
			syncObjectCounts();
		} else if ('layoutOf' in command) {
			objects.set(
				command.id,
				objectOf<{ getBindGroupLayout(index: number): unknown }>(
					command.layoutOf,
				).getBindGroupLayout(command.index),
			);
			syncObjectCounts();
		} else if ('compile' in command)
			answer(
				command.reply,
				device!.createComputePipelineAsync(real(command.compile) as object).then((pipeline) => {
					objects.set(command.id, pipeline);
					syncObjectCounts();
				}),
			);
		else if ('write' in command) {
			device!.queue.writeBuffer(objectOf(command.write), command.at, command.data);
			stats = { ...stats, writtenBytes: stats.writtenBytes + command.data.byteLength };
		} else if ('settled' in command)
			answer(
				command.settled,
				confirmed().then(() => stats.heldMs),
			);
		else if ('map' in command) {
			const buffer = objectOf<GpuBuffer>(command.map);
			const { offset, size, reply: id } = command;
			buffer.mapAsync(MAP_READ, offset, size).then(
				() => {
					const bytes = buffer.getMappedRange(offset, size).slice(0);
					buffer.unmap();
					const ownerKey = bufferLabels.get(buffer) ?? buffer.label ?? 'unlabeled';
					const prevOwner = mappedByOwner.get(ownerKey);
					if (prevOwner) {
						prevOwner.maps += 1;
						prevOwner.bytes += size;
					} else {
						mappedByOwner.set(ownerKey, { maps: 1, bytes: size });
					}
					stats = {
						...stats,
						maps: stats.maps + 1,
						mappedBytes: stats.mappedBytes + size,
						mappedByOwner: Object.fromEntries(
							[...mappedByOwner.entries()].map(([k, v]) => [k, { maps: v.maps, bytes: v.bytes }]),
						),
					};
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
		else if ('makeTexture' in command) {
			const tex = device!.createTexture!(command.makeTexture);
			objects.set(command.id, tex);
			const [w, h] = command.makeTexture.size;
			const bpp = command.makeTexture.format === 'rgba16float' ? 8 : 16;
			const texBytes = w * h * bpp;
			textures.set(tex, texBytes);
			count(texBytes);
			syncObjectCounts();
		} else if ('viewOf' in command) {
			const tex = objectOf<GpuTexture>(command.viewOf);
			objects.set(command.id, tex.createView());
			let set = textureViews.get(command.viewOf.gpu);
			if (!set) {
				set = new Set();
				textureViews.set(command.viewOf.gpu, set);
			}
			set.add(command.id);
			syncObjectCounts();
		} else if ('exportPass' in command) {
			residentPasses.set(command.exportPass, {
				color: objectOf<GpuTexture>(command.color),
				albedo: objectOf<GpuTexture>(command.albedo),
				normal: objectOf<GpuTexture>(command.normal),
				display: objectOf<GpuTexture>(command.display),
			});
		} else if ('takeAlong' in command) {
			along = command.takeAlong;
		} else if ('dropPass' in command) {
			residentPasses.delete(command.dropPass);
		} else if ('reclaimPass' in command) {
			// Asked and taken in one turn: nobody can borrow it in between.
			const free = !command.textures.some((ref) => loans.has(objectOf<GpuTexture>(ref)));
			if (free) residentPasses.delete(command.reclaimPass);
			reply({ kind: 'answer', reply: command.reply, value: free });
		} else if ('dropTexture' in command) {
			const texId = command.dropTexture.gpu;
			const tex = objects.get(texId) as GpuTexture | undefined;
			objects.delete(texId);
			const views = textureViews.get(texId);
			if (views) {
				for (const viewId of views) objects.delete(viewId);
				textureViews.delete(texId);
			}
			syncObjectCounts();
			if (tex) {
				const drop = () => dropTexture(tex);
				if (busy) void gpuDone(device!, retired).then(drop);
				else drop();
			}
		} else if ('dropObject' in command) {
			objects.delete(command.dropObject.gpu);
			forgetBindGroup(command.dropObject.gpu);
			syncObjectCounts();
		} else {
			const bufId = command.drop.gpu;
			const buffer = objectOf<GpuBuffer>(command.drop);
			objects.delete(bufId);
			const dependentGroups = bufferBindGroups.get(bufId);
			if (dependentGroups) {
				for (const groupId of [...dependentGroups]) {
					objects.delete(groupId);
					forgetBindGroup(groupId);
				}
				bufferBindGroups.delete(bufId);
			}
			syncObjectCounts();
			const drop = () => {
				if (!buffers.delete(buffer)) return;
				buffer.destroy();
				count(-buffer.size);
			};
			if (busy) void gpuDone(device!, retired).then(drop);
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
					const now = performance.now();
					stats = {
						...stats,
						groups: stats.groups + 1,
						slotWaitMs: stats.slotWaitMs + now - asked,
						heldMs: stats.heldMs + now - Math.max(asked, freeSince),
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
					if (reason === null) {
						busy = false;
						freeSince = performance.now();
					} else void close(reason);
				});
				if (ran.error) throw ran.error;
			}
		} catch (error) {
			reply({ kind: 'error', message: String(error).slice(0, 300) });
			void close(RELAY_FAILED);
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
	return {
		close,
		stats: () => stats,
		residentPass: lend,
	};
}
