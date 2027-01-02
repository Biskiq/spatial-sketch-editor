/**
 * G4 · the renderer's device as the optical scene worker uses it.
 *
 * A device cannot leave its thread, and buffers cannot pass between devices. So the worker writes its
 * commands down, and the page gives them to the device that draws the Canvas, in the order they were
 * written. What a kernel leaves in a buffer stays where the picture is made.
 *
 * Everything made here is a number that the page knows the object by. Descriptors are copied with
 * such numbers in place of the objects.
 */
import type { GpuBuffer, GpuDevice, GpuEncoder, GpuPipeline, GpuTexture } from './device';

/** Stands for an object of the device in a message. */
export type RemoteRef = { readonly gpu: number };

export type PassCommand =
	| readonly ['pipeline', RemoteRef]
	| readonly ['group', number, RemoteRef, readonly number[]]
	| readonly ['dispatch', number, number];
export type EncoderCommand =
	| { readonly pass: readonly PassCommand[] }
	| { readonly clear: readonly [RemoteRef, number, number] }
	| { readonly copy: readonly [RemoteRef, number, RemoteRef, number, number] };

/** One thing to do on the device. `id` names what it makes, `reply` who waits for its answer. */
export type RelayCommand =
	| { readonly make: MakeKind; readonly id: number; readonly from: unknown }
	| { readonly layoutOf: RemoteRef; readonly index: number; readonly id: number }
	| { readonly compile: unknown; readonly id: number; readonly reply: number }
	| { readonly write: RemoteRef; readonly at: number; readonly data: ArrayBuffer }
	| { readonly submit: readonly (readonly EncoderCommand[])[] }
	| { readonly settled: number }
	| {
			readonly map: RemoteRef;
			readonly offset: number;
			readonly size: number;
			readonly reply: number;
	  }
	| { readonly pushScope: 'out-of-memory' | 'validation' }
	| { readonly popScope: number }
	| { readonly drop: RemoteRef }
	| { readonly dropObject: RemoteRef }
	| {
			readonly makeTexture: {
				readonly size: readonly [number, number];
				readonly format: string;
				readonly usage: number;
			};
			readonly id: number;
	  }
	| { readonly viewOf: RemoteRef; readonly id: number }
	| { readonly dropTexture: RemoteRef }
	| {
			readonly exportPass: string;
			readonly color: RemoteRef;
			readonly albedo: RemoteRef;
			readonly normal: RemoteRef;
			readonly display: RemoteRef;
	  }
	| { readonly dropPass: string }
	| {
			readonly reclaimPass: string;
			readonly textures: readonly RemoteRef[];
			readonly reply: number;
	  }
	/** Replaces what was named before. */
	| { readonly takeAlong: readonly RemoteRef[] };
export const MAKES = [
	'createBuffer',
	'createShaderModule',
	'createBindGroupLayout',
	'createPipelineLayout',
	'createBindGroup',
] as const;
export type MakeKind = (typeof MAKES)[number];

export type RelayReply =
	| { readonly kind: 'device'; readonly limits: GpuDevice['limits'] | null }
	| { readonly kind: 'answer'; readonly reply: number; readonly value?: unknown }
	| { readonly kind: 'fault'; readonly reply: number; readonly reason: string }
	| { readonly kind: 'error'; readonly message: string }
	| { readonly kind: 'lost'; readonly reason: string }
	/** Of a buffer that went along, between `lost` and `freed`. */
	| { readonly kind: 'taken'; readonly buffer: number; readonly bytes: ArrayBuffer }
	| { readonly kind: 'freed' };

export type RelayPort = {
	postMessage(message: unknown, transfer: Transferable[]): void;
	onmessage: ((event: { readonly data: unknown }) => void) | null;
	close(): void;
};

/** What goes to the device in one message; more would hold up a frame. */
const WRITE_BYTES = 4 * 2 ** 20;

/**
 * The Canvas takes one group at a time, of two submissions at most: together they stay
 * below the 25 ms that a frame may wait for them.
 */
const SUBMISSION_MS = 12;

const isRemote = (value: unknown): value is RemoteRef =>
	typeof value === 'object' && value !== null && typeof (value as RemoteRef).gpu === 'number';

/** A descriptor with only the numbers of the objects in it. */
function plain(value: unknown): unknown {
	if (isRemote(value)) return { gpu: value.gpu };
	if (Array.isArray(value)) return value.map(plain);
	if (typeof value !== 'object' || value === null) return value;
	return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, plain(part)]));
}

/** The device behind a port once the page has named it; `null` where the Canvas has none. */
export function openRelayedDevice(port: RelayPort): Promise<GpuDevice | null> {
	let serial = 0;
	let gone: string | null = null;
	let pending: RelayCommand[] = [];
	let transfer: Transferable[] = [];
	let sending = false;
	let written = 0;
	const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
	const taken = new Map<number, ArrayBuffer>();
	const listeners = new Set<Parameters<GpuDevice['addEventListener']>[1]>();
	let lose!: (info: { readonly reason: string }) => void;
	const lost = new Promise<{ readonly reason: string }>((resolve) => (lose = resolve));
	let markFreed!: () => void;
	const freed = new Promise<void>((resolve) => (markFreed = resolve));

	const flush = () => {
		sending = false;
		if (!pending.length || gone) return;
		const [commands, buffers] = [pending, transfer];
		pending = [];
		transfer = [];
		written = 0;
		port.postMessage(commands, buffers);
	};
	const tell = (command: RelayCommand, now = false) => {
		if (gone) return;
		pending.push(command);
		if (now) return flush();
		if (sending) return;
		sending = true;
		queueMicrotask(flush);
	};
	/** As told with the last work that was done. */
	let heldMs = 0;
	const ask = <T>(command: (reply: number) => RelayCommand): Promise<T> => {
		if (gone) return Promise.reject(new Error(gone));
		const reply = ++serial;
		const answer = new Promise<T>((resolve, reject) =>
			waiting.set(reply, { resolve: resolve as (value: unknown) => void, reject }),
		);
		tell(command(reply));
		return answer;
	};
	const end = (reason: string, closePort = true) => {
		if (gone) return;
		gone = reason;
		pending = [];
		transfer = [];
		for (const { reject } of waiting.values()) reject(new Error(reason));
		waiting.clear();
		if (closePort) {
			port.close();
			markFreed();
		}
		lose({ reason });
	};
	const make = (kind: MakeKind, from: object): RemoteRef => {
		const id = ++serial;
		tell({ make: kind, id, from: plain(from) });
		return { gpu: id };
	};
	const refOf = (object: unknown): RemoteRef => ({ gpu: (object as RemoteRef).gpu });

	const createBuffer = (descriptor: { size: number; usage: number; label?: string }): GpuBuffer => {
		const ref = make('createBuffer', descriptor);
		let held: { readonly bytes: ArrayBuffer; readonly offset: number } | null = null;
		let dropped = false;
		return Object.assign(ref, {
			size: descriptor.size,
			...(descriptor.label ? { label: descriptor.label } : {}),
			destroy() {
				if (dropped) return;
				dropped = true;
				held = null;
				tell({ drop: refOf(ref) });
			},
			async mapAsync(_mode: number, offset: number, size: number) {
				const bytes = await ask<ArrayBuffer>((reply) => ({ map: refOf(ref), offset, size, reply }));
				held = { bytes, offset };
			},
			getMappedRange(offset: number, size: number) {
				if (!held) throw new Error('not-mapped');
				const from = offset - held.offset;
				return from === 0 && size === held.bytes.byteLength
					? held.bytes
					: held.bytes.slice(from, from + size);
			},
			unmap() {
				held = null;
			},
		});
	};
	const createTexture = (descriptor: {
		size: readonly [number, number];
		format: string;
		usage: number;
	}): GpuTexture => {
		const id = ++serial;
		const ref: RemoteRef = { gpu: id };
		tell({ makeTexture: descriptor, id });
		let dropped = false;
		return Object.assign(ref, {
			size: descriptor.size,
			format: descriptor.format,
			createView() {
				const viewId = ++serial;
				tell({ viewOf: refOf(ref), id: viewId });
				return { gpu: viewId };
			},
			destroy() {
				if (dropped) return;
				dropped = true;
				tell({ dropTexture: refOf(ref) });
			},
		});
	};
	const createCommandEncoder = (): GpuEncoder => {
		const commands: EncoderCommand[] = [];
		return {
			beginComputePass() {
				const pass: PassCommand[] = [];
				commands.push({ pass });
				return {
					setPipeline: (pipeline) => void pass.push(['pipeline', refOf(pipeline)]),
					setBindGroup: (index, group, offsets = []) =>
						void pass.push(['group', index, refOf(group), [...offsets]]),
					dispatchWorkgroups: (x, y = 1) => void pass.push(['dispatch', x, y]),
					end() {},
				};
			},
			clearBuffer: (buffer, offset, size) =>
				void commands.push({ clear: [refOf(buffer), offset, size] }),
			copyBufferToBuffer: (from, at, to, start, size) =>
				void commands.push({ copy: [refOf(from), at, refOf(to), start, size] }),
			finish: () => commands,
		};
	};
	const writeBuffer: GpuDevice['queue']['writeBuffer'] = (buffer, at, data, from = 0, size) => {
		if (gone) return;
		// As the device counts them: elements of a view, bytes of a buffer.
		const each = ArrayBuffer.isView(data)
			? ((data as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1)
			: 1;
		const [source, start, most] = ArrayBuffer.isView(data)
			? [data.buffer, data.byteOffset, data.byteLength]
			: [data, 0, data.byteLength];
		const first = from * each;
		const bytes = size === undefined ? most - first : size * each;
		if (first + bytes > most) throw new RangeError('write-range');
		for (let done = 0; done < bytes; done += WRITE_BYTES) {
			const count = Math.min(WRITE_BYTES, bytes - done);
			const part = new Uint8Array(count);
			part.set(new Uint8Array(source as ArrayBuffer, start + first + done, count));
			transfer.push(part.buffer);
			written += count;
			tell({ write: refOf(buffer), at: at + done, data: part.buffer }, written >= WRITE_BYTES);
		}
	};

	return new Promise((resolve) => {
		port.onmessage = ({ data }) => {
			const message = data as RelayReply;
			if (message.kind === 'answer') {
				waiting.get(message.reply)?.resolve(message.value);
				waiting.delete(message.reply);
			} else if (message.kind === 'fault') {
				waiting.get(message.reply)?.reject(new Error(message.reason));
				waiting.delete(message.reply);
			} else if (message.kind === 'error') {
				for (const listener of listeners) listener({ error: { message: message.message } });
			} else if (message.kind === 'lost') {
				end(message.reason, false);
				resolve(null);
			} else if (message.kind === 'taken') {
				taken.set(message.buffer, message.bytes);
			} else if (message.kind === 'freed') {
				port.close();
				markFreed();
			} else if (!message.limits) {
				end('no-webgpu');
				resolve(null);
			} else
				resolve({
					limits: message.limits,
					submissionMs: SUBMISSION_MS,
					relayed: true,
					heldMs: () => heldMs,
					lost,
					freed,
					queue: {
						writeBuffer,
						submit: (commands) =>
							tell({ submit: commands as readonly (readonly EncoderCommand[])[] }, true),
						onSubmittedWorkDone: async () => {
							heldMs = await ask<number>((settled) => ({ settled }));
						},
					},
					createBuffer,
					createTexture,
					createShaderModule: (descriptor) => make('createShaderModule', descriptor),
					createBindGroupLayout: (descriptor) => make('createBindGroupLayout', descriptor),
					createPipelineLayout: (descriptor) => make('createPipelineLayout', descriptor),
					createBindGroup: (descriptor) => make('createBindGroup', descriptor),
					exportResidentPass: (key, textures) =>
						tell({
							exportPass: key,
							color: refOf(textures.color),
							albedo: refOf(textures.albedo),
							normal: refOf(textures.normal),
							display: refOf(textures.display),
						}),
					dropResidentPass: (key) => tell({ dropPass: key }),
					reclaimResidentPass: (key, { color, albedo, normal, display }) =>
						ask<boolean>((reply) => ({
							reclaimPass: key,
							textures: [color, albedo, normal, display].map(refOf),
							reply,
						})),
					releaseObject: (object) => {
						if (isRemote(object)) tell({ dropObject: refOf(object) });
					},
					takeAlong: (buffers) => tell({ takeAlong: buffers.map(refOf) }),
					async takenAlong(buffer) {
						await freed;
						const { gpu } = refOf(buffer);
						const bytes = taken.get(gpu) ?? null;
						taken.delete(gpu);
						return bytes;
					},
					async createComputePipelineAsync(descriptor): Promise<GpuPipeline> {
						const id = ++serial;
						await ask<void>((reply) => ({ compile: plain(descriptor), id, reply }));
						return Object.assign(
							{ gpu: id },
							{
								getBindGroupLayout(index: number) {
									const layout = ++serial;
									tell({ layoutOf: { gpu: id }, index, id: layout });
									return { gpu: layout };
								},
							},
						);
					},
					createCommandEncoder,
					pushErrorScope: (filter) => tell({ pushScope: filter }),
					popErrorScope: () => ask<unknown>((popScope) => ({ popScope })),
					addEventListener: (_type, listener) => void listeners.add(listener),
					// The Canvas keeps its device: only what was made through here goes.
					destroy: () => end('destroyed'),
				});
		};
	});
}
