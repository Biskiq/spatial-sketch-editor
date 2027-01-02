/**
 * G4 WS9 · kernels that write down what became of each thing they were asked.
 *
 * A session asks for blocks, as it does of any helper. Many of them go to the GPU in one batch, cut
 * into submissions that let the page draw in between. Every item leaves one record of fixed size
 * and any number of rows; blocks are made from both on the thread that asked.
 */
import { groupsOf } from '../gpu-view/folding';
import { createPacer, UNIFORM_STRIDE, type Pace } from '../gpu-view/batches';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	openDevice,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
	wasLeft,
} from '../gpu-view/device';
import { createFaults, keepOpening } from '../gpu-view/faults';
import { letGo } from '../gpu-view/let-go';
import { holdTable, type SharedTable, type TableKind } from '../gpu-view/shared-tables';
import { ROOT_BITS } from '../g4/photon-records';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { yieldBehind } from '../optics/yield';

/** Items of one batch, unless a kernel says otherwise. */
const BATCH_ITEMS = 16_384;
/** Batches under way: one is read while the next is traced. */
const BATCHES = 2;
/** Fewest items of one submission, which bounds how many a batch may need. */
const FEWEST = 256;
/** Uniform words that hold the first item of a submission, their number and the room for rows. */
const PIECE_WORD = 8;
/** Longest stretch of its own on the thread that it shares, in milliseconds. */
const SLICE_MS = 6;
const LANDED_BYTES = 16;
/** Buffers that a task brings along. */
const PARTS = 3;

export type RecordKernel = {
	readonly owner: string;
	readonly code: string;
	readonly entry: string;
	readonly uniformWords: number;
	/** Words of what is asked of an item, of its record, and of each row it leaves. */
	readonly asked: number;
	readonly record: number;
	readonly row: number;
	/** Word of a row that says whose it is: the item, and above `ROOT_BITS` its place there. */
	readonly key: number;
	/** Items of one batch, and rows for each: twice what most Worlds leave. */
	readonly items?: number;
	readonly rowsPerItem?: number;
	/** Initial items per submission before pacing adapts. */
	readonly initialUnits?: number;
};

export type RecordStatus = {
	/** Why the last task was left to the CPU. */
	readonly refused: string | null;
	readonly packMs: number;
	readonly bytes: number;
	readonly submissions: number;
	readonly longestSubmissionMs: number;
	readonly items: number;
	/** Time spent on turning records into blocks. */
	readonly blockMs: number;
	/** Readback maps completed and total bytes mapped across this runner. */
	readonly mapCount: number;
	readonly mappedBytes: number;
};

/** What a request left: the records of its items in order, and their rows in order. */
export type Records = {
	readonly records: Uint32Array;
	readonly rows: Uint32Array;
	/** First row of each item, and one more entry for the end. */
	readonly starts: Uint32Array;
};

export type Sink = {
	readonly rows: GpuBuffer;
	readonly landed: GpuBuffer;
	readonly records: GpuBuffer | null;
};

export type RecordTask<Request, Block> = {
	/** Read-only tables of the kernel, in the order of its bindings. */
	readonly parts: readonly (Uint32Array | Float32Array)[];
	/** What each of them is of, where others read the very same table. The last is always its own. */
	readonly shared?: readonly (TableKind | null)[];
	/** Bytes kept free at the end of the last table. */
	readonly spare?: number;
	readonly uniforms: Uint32Array;
	/** What the kernel leaves stays in two buffers of these sizes, and nothing is read of a request. */
	readonly sink?: {
		readonly rows: number;
		readonly landed: number;
		/** Bytes of a third buffer in place of the records, if there is one. */
		readonly records?: number;
		/** Bytes that the task keeps here for as long as the session. */
		readonly host?: number;
		/** Fills them before the first request, for whoever knows a part already. */
		readonly prepare?: (device: GpuDevice, sink: Sink) => Promise<void>;
	};
	readonly accepts: (request: Request) => boolean;
	/** What each item is asked. `write` fills the spare bytes. */
	readonly ask: (
		request: Request,
		write: (offset: number, data: Float32Array) => void,
	) => Generator<void, Uint32Array, undefined>;
	readonly assemble: (
		request: Request,
		records: Records,
	) => Generator<void, Block | null, undefined>;
	/** Once, when the session is over and none of the above runs any more. */
	readonly close?: () => void;
};

type Kernels = {
	readonly device: GpuDevice;
	readonly pipeline: GpuPipeline;
	readonly layout: unknown;
};
type Slot = {
	readonly asked: GpuBuffer;
	readonly uniform: GpuBuffer;
	readonly result: GpuBuffer;
	readonly landedRead: GpuBuffer;
	readonly records: GpuBuffer;
	readonly rows: GpuBuffer;
	readonly landed: GpuBuffer;
	readonly group: unknown;
};
type Open<Request, Block> = {
	readonly held: Kernels;
	readonly task: RecordTask<Request, Block>;
	readonly tables: readonly GpuBuffer[];
	readonly slots: readonly Slot[];
	readonly sink: Sink | null;
	/** One for the session: nobody reads what goes to a sink, so nothing else would hold it back. */
	readonly pacer: ReturnType<typeof createPacer>;
};
type Order<Request, Block> = {
	readonly request: Request;
	readonly answer: (block: Block | null) => void;
};

export type RecordSession<Request, Block> = {
	/** Whether the kernels came to stand. */
	readonly ready: Promise<boolean>;
	/** What a task with a `sink` has left so far. Every holder has to let go of it. */
	readonly kept: () => {
		readonly device: GpuDevice;
		readonly rows: GpuBuffer;
		readonly landed: GpuBuffer;
		readonly records: GpuBuffer | null;
		/** Whether the GPU has reported a fault since, which may have left any of it unwritten. */
		failed(): boolean;
		/** Makes the records the caller's own, with what they are charged: the session lets go of them. */
		takeRecords(): CapacityLease | null;
		letGo(): void;
	} | null;
	/** `null` when there are no kernels, or no longer. */
	readonly helper: () => {
		/** None until the kernels stand. */
		readonly room: number;
		take(request: Request): Promise<Block | null>;
	} | null;
	end(): void;
};

/** What a session has on the GPU; `sink` outlives the rest while somebody reads it. */
type Own = {
	buffers: GpuBuffer[];
	sink: GpuBuffer[];
	/** Tables that others read too. */
	shared: SharedTable[];
	groups: unknown[];
	device: GpuDevice | null;
	lease: CapacityLease | null;
	sinkLease: CapacityLease | null;
	/** The records of the sink, which somebody may take over. */
	records: GpuBuffer[];
	recordsLease: CapacityLease | null;
	/** Lets go of what the task holds here. */
	closeTask: (() => void) | null;
};

/** Whether anything went wrong. It is made here so that whoever keeps it keeps nothing of the session. */
const toldBy = (fault: () => string | null) => () => fault() !== null;

export function createRecordRunner(
	kernel: RecordKernel,
	options: {
		readonly capacity?: OpticalCapacity;
		readonly device?: () => Promise<GpuDevice | null>;
		readonly onMap?: (event: {
			readonly owner: string;
			readonly entry: string;
			readonly bytes: number;
			readonly items: number;
			readonly rows: number;
		}) => void;
	},
) {
	const { capacity } = options;
	const { items: batchItems = BATCH_ITEMS, rowsPerItem = 2 } = kernel;
	const fewest = Math.min(FEWEST, batchItems);
	const pace: Pace = { units: kernel.initialUnits ?? Math.min(2048, batchItems) };
	const hasRows = rowsPerItem > 0;
	const batchRows = Math.floor(batchItems * rowsPerItem);
	const sizes = {
		asked: batchItems * kernel.asked * 4,
		uniform: Math.ceil(batchItems / fewest) * UNIFORM_STRIDE,
		records: batchItems * kernel.record * 4,
		// A binding cannot be empty.
		rows: Math.max(16, batchRows * kernel.row * 4),
	};
	const resultBytes = LANDED_BYTES + sizes.records + (hasRows ? sizes.rows : 0);
	const sunkBytes = 3 * LANDED_BYTES + sizes.asked + sizes.uniform;
	const slotBytes =
		2 * LANDED_BYTES + sizes.asked + sizes.uniform + sizes.records + sizes.rows + resultBytes;
	const faults = createFaults();
	let status: RecordStatus = {
		refused: null,
		packMs: 0,
		bytes: 0,
		submissions: 0,
		longestSubmissionMs: 0,
		items: 0,
		blockMs: 0,
		mapCount: 0,
		mappedBytes: 0,
	};

	const opening = keepOpening('gpu-kernels', faults, async (gone) => {
		const device = await (options.device ?? openDevice)();
		return device && build(device, gone);
	});
	const kernels = () => opening.get();
	async function build(device: GpuDevice, gone: () => boolean): Promise<Kernels> {
		const storage = (binding: number, type: string) => ({
			binding,
			visibility: COMPUTE,
			buffer: { type },
		});
		const layout = device.createBindGroupLayout({
			entries: [
				{
					binding: 0,
					visibility: COMPUTE,
					buffer: {
						type: 'uniform',
						hasDynamicOffset: true,
						minBindingSize: 4 * kernel.uniformWords,
					},
				},
				...[1, 2, 3, 4].map((binding) => storage(binding, 'read-only-storage')),
				...[5, 6, 7].map((binding) => storage(binding, 'storage')),
			],
		});
		void device.lost.then(() => {
			if (!gone()) return;
			faults.note('gpu-lost');
		});
		device.addEventListener('uncapturederror', ({ error }) => {
			faults.note(`gpu-error: ${error.message}`);
		});
		const pipeline = await device.createComputePipelineAsync({
			layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
			compute: {
				module: device.createShaderModule({ code: kernel.code }),
				entryPoint: kernel.entry,
			},
		});
		return { device, pipeline, layout };
	}

	const refuse = (refused: string) => {
		status = { ...status, refused };
		return null;
	};

	/** Runs steps in slices; `null` when it was stopped. */
	async function run<T>(
		steps: Generator<void, T, undefined>,
		ended: () => boolean,
	): Promise<T | null> {
		let since = performance.now();
		for (let step = steps.next(); ; step = steps.next()) {
			if (step.done) return step.value;
			if (performance.now() - since < SLICE_MS) continue;
			await yieldBehind();
			if (ended()) {
				// Whatever it holds it lets go of on its way out.
				steps.return(undefined as never);
				return null;
			}
			since = performance.now();
		}
	}

	async function open<Request, Block>(
		packing: () => Generator<void, RecordTask<Request, Block> | string, undefined>,
		ended: () => boolean,
		own: Omit<Own, 'groups'>,
		fault: () => string | null,
	): Promise<Open<Request, Block> | null> {
		const held = await kernels();
		if (ended()) return null;
		if (!held) return refuse(fault() ?? 'no-gpu');
		const started = performance.now();
		const task = await run(packing(), ended);
		if (task === null) return null;
		if (typeof task === 'string') return refuse(task);
		own.closeTask = task.close ?? null;
		const { device, layout } = held;
		const { parts, spare = 0 } = task;
		if (parts.length !== PARTS) throw new Error('record-parts');
		const bytes = parts.map((part, i) => part.byteLength + (i === PARTS - 1 ? spare : 0));
		if (Math.max(...bytes) > device.limits.maxStorageBufferBindingSize)
			return refuse('buffer-size');
		if (
			Math.max(0, task.sink?.rows ?? 0, task.sink?.records ?? 0) >
			device.limits.maxStorageBufferBindingSize
		)
			return refuse('buffer-size');
		const kindOf = (i: number) => (i < PARTS - 1 && task.shared?.[i]) || null;
		const gpu =
			bytes.reduce((sum, size, i) => sum + (kindOf(i) ? 0 : size), 0) +
			BATCHES * (task.sink ? sunkBytes : slotBytes);
		// What a batch brings is copied out of its buffer, and its rows once more into their order.
		const cpu = BATCHES * 2 * (task.sink ? LANDED_BYTES : resultBytes) + (task.sink?.host ?? 0);
		own.lease = capacity?.reserve(kernel.owner, { gpu, cpu }, 'job-scratch') ?? null;
		if (capacity && !own.lease) return refuse('optical-budget');
		if (task.sink) {
			const { rows, landed, records = 0 } = task.sink;
			const chargeOf = (gpu: number) =>
				capacity?.reserve(kernel.owner, { gpu, cpu: 0 }, 'job-scratch') ?? null;
			own.sinkLease = chargeOf(rows + landed);
			if (capacity && !own.sinkLease) return refuse('optical-budget');
			own.recordsLease = records ? chargeOf(records) : null;
			if (capacity && records && !own.recordsLease) return refuse('optical-budget');
		}
		own.device = device;
		const buffer = (size: number, usage: number, into = own.buffers, label?: string) => {
			const made = device.createBuffer({ size, usage, ...(label ? { label } : {}) });
			into.push(made);
			return made;
		};
		const slots: Slot[] = [];
		const common: (GpuBuffer | null)[] = [];
		for (const [i, part] of parts.entries()) {
			const kind = kindOf(i);
			const table = kind && (await holdTable(device, kind, part, capacity));
			if (typeof table === 'string') return refuse(table);
			if (table) own.shared.push(table);
			if (ended()) return null;
			common.push(table ? table.buffer : null);
		}
		let tables: GpuBuffer[] = [];
		let sink: Open<Request, Block>['sink'] = null;
		const room = await hasRoom(device, () => {
			tables = bytes.map((size, i) => common[i] ?? buffer(size, USAGE.storage | USAGE.to));
			for (const [i, part] of parts.entries())
				if (!common[i]) device.queue.writeBuffer(tables[i]!, 0, part);
			if (task.sink) {
				const written = USAGE.storage | USAGE.from | USAGE.to;
				sink = {
					rows: buffer(task.sink.rows, written, own.sink),
					landed: buffer(task.sink.landed, written, own.sink),
					records: task.sink.records ? buffer(task.sink.records, written, own.records) : null,
				};
			}
			for (let i = 0; i < BATCHES; i++) {
				const asked = buffer(sizes.asked, USAGE.storage | USAGE.to);
				const uniform = buffer(sizes.uniform, USAGE.uniform | USAGE.to);
				const written = USAGE.storage | USAGE.from | USAGE.to;
				const records = sink?.records ?? buffer(sink ? LANDED_BYTES : sizes.records, written);
				const rows = sink?.rows ?? buffer(sizes.rows, written);
				const landed = sink?.landed ?? buffer(LANDED_BYTES, written);
				const bound = [uniform, ...tables, asked, records, rows, landed];
				slots.push({
					asked,
					uniform,
					records,
					rows,
					landed,
					result: buffer(
						sink ? LANDED_BYTES : resultBytes,
						USAGE.read | USAGE.to,
						own.buffers,
						`${kernel.owner}:records`,
					),
					landedRead: buffer(
						LANDED_BYTES,
						USAGE.read | USAGE.to,
						own.buffers,
						`${kernel.owner}:landed`,
					),
					group: device.createBindGroup({
						layout,
						entries: bound.map((part, binding) => ({
							binding,
							resource:
								binding === 0 ? { buffer: part, size: 4 * kernel.uniformWords } : { buffer: part },
						})),
					}),
				});
			}
		}).catch(() => false);
		if (ended()) return null;
		if (!room) {
			if (!wasLeft(device)) capacity?.noteShortage();
			return refuse('out-of-memory');
		}
		if (sink && task.sink?.prepare) {
			await task.sink.prepare(device, sink);
			if (ended()) return null;
		}
		status = { ...status, refused: null, packMs: performance.now() - started, bytes: gpu };
		const pacer = createPacer(device, pace, (ms) => {
			status = {
				...status,
				submissions: status.submissions + 1,
				longestSubmissionMs: Math.max(status.longestSubmissionMs, ms),
			};
		});
		return { held, task, tables, slots, sink, pacer };
	}

	/** Runs the items on one slot; `null` when the GPU is gone, `'full'` when they left too much. */
	async function trace(
		{ held: { device, pipeline }, task: { uniforms }, sink, pacer }: Open<never, never>,
		slot: Slot,
		asked: readonly Uint32Array[],
		fault: () => string | null,
	): Promise<{ records: Uint32Array; rows: Uint32Array } | 'full' | null> {
		const total = asked.reduce((sum, { length }) => sum + length, 0) / kernel.asked;
		const nothing = new Uint32Array(0);
		if (total === 0) return fault() ? null : { records: nothing, rows: nothing };
		const all = new Uint32Array(total * kernel.asked);
		let at = 0;
		for (const part of asked) {
			all.set(part, at);
			at += part.length;
		}
		device.queue.writeBuffer(slot.asked, 0, all);
		const recordBytes = total * kernel.record * 4;
		for (let first = 0, piece = 0; first < total; piece++) {
			const fits = fewest * Math.max(1, Math.round(pace.units / fewest));
			const count = Math.min(fits, total - first);
			const words = uniforms.slice();
			words.set([first, count, batchRows], PIECE_WORD);
			device.queue.writeBuffer(slot.uniform, piece * UNIFORM_STRIDE, words);
			const encoder = device.createCommandEncoder();
			if (first === 0 && !sink) {
				encoder.clearBuffer(slot.landed, 0, LANDED_BYTES);
				encoder.clearBuffer(slot.records, 0, recordBytes);
			}
			const pass = encoder.beginComputePass();
			pass.setPipeline(pipeline);
			pass.setBindGroup(0, slot.group, [piece * UNIFORM_STRIDE]);
			pass.dispatchWorkgroups(...groupsOf(count, device));
			pass.end();
			first += count;
			if (first === total && !sink) {
				if (hasRows) {
					encoder.copyBufferToBuffer(slot.landed, 0, slot.landedRead, 0, LANDED_BYTES);
				} else {
					encoder.copyBufferToBuffer(slot.landed, 0, slot.result, 0, LANDED_BYTES);
					encoder.copyBufferToBuffer(slot.records, 0, slot.result, LANDED_BYTES, recordBytes);
				}
			}
			await pacer.submit(encoder.finish(), count);
		}
		if (fault()) return null;
		if (sink) {
			status = { ...status, items: status.items + total };
			return { records: nothing, rows: nothing };
		}
		let landed = 0;
		let mapBytes = LANDED_BYTES + recordBytes;
		let read: { records: Uint32Array; rows: Uint32Array } | null = null;
		if (hasRows) {
			await slot.landedRead.mapAsync(MAP_READ, 0, LANDED_BYTES);
			landed = new Uint32Array(slot.landedRead.getMappedRange(0, LANDED_BYTES), 0, 1)[0]!;
			slot.landedRead.unmap();
			if (landed > batchRows) {
				status = {
					...status,
					mapCount: status.mapCount + 1,
					mappedBytes: status.mappedBytes + LANDED_BYTES,
				};
				return 'full';
			}
			const activeRowBytes = landed * kernel.row * 4;
			const copyEnc = device.createCommandEncoder();
			copyEnc.copyBufferToBuffer(slot.records, 0, slot.result, 0, recordBytes);
			if (activeRowBytes > 0) {
				copyEnc.copyBufferToBuffer(slot.rows, 0, slot.result, recordBytes, activeRowBytes);
			}
			device.queue.submit([copyEnc.finish()]);
			const compactBytes = recordBytes + activeRowBytes;
			mapBytes = LANDED_BYTES + compactBytes;
			await slot.result.mapAsync(MAP_READ, 0, compactBytes);
			const mapped = slot.result.getMappedRange(0, compactBytes);
			read = {
				records: new Uint32Array(mapped, 0, recordBytes / 4).slice(),
				rows:
					activeRowBytes > 0
						? new Uint32Array(mapped, recordBytes, landed * kernel.row).slice()
						: nothing,
			};
			slot.result.unmap();
		} else {
			await slot.result.mapAsync(MAP_READ, 0, mapBytes);
			const mapped = slot.result.getMappedRange(0, mapBytes);
			read = {
				records: new Uint32Array(mapped, LANDED_BYTES, recordBytes / 4).slice(),
				rows: nothing,
			};
			slot.result.unmap();
		}
		status = {
			...status,
			mapCount: status.mapCount + (hasRows ? 2 : 1),
			mappedBytes: status.mappedBytes + mapBytes,
		};
		options.onMap?.({
			owner: kernel.owner,
			entry: kernel.entry,
			bytes: mapBytes,
			items: total,
			rows: landed,
		});
		if (!read) return 'full';
		status = { ...status, items: status.items + total };
		return read;
	}

	/** What each request left: its items in their places, and rows in the order they fell. */
	function sorted(
		asked: readonly Uint32Array[],
		{ records, rows }: { readonly records: Uint32Array; readonly rows: Uint32Array },
	): Records[] {
		const { key, row, record } = kernel;
		const starts = new Uint32Array(records.length / record + 1);
		const mask = 2 ** ROOT_BITS - 1;
		for (let at = 0; at < rows.length; at += row) starts[(rows[at + key]! & mask) + 1]!++;
		for (let i = 1; i < starts.length; i++) starts[i]! += starts[i - 1]!;
		const inOrder = new Uint32Array(rows.length);
		for (let at = 0; at < rows.length; at += row) {
			const word = rows[at + key]!;
			const place = starts[word & mask]! + (word >>> ROOT_BITS);
			inOrder.set(rows.subarray(at, at + row), place * row);
		}
		let first = 0;
		return asked.map(({ length }) => {
			const last = first + length / kernel.asked;
			const from = starts[first]!;
			const mine = {
				records: records.subarray(first * record, last * record),
				rows: inOrder.subarray(from * row, starts[last]! * row),
				starts: starts.slice(first, last + 1).map((start) => start - from),
			};
			first = last;
			return mine;
		});
	}

	return {
		/** Compiles the kernels ahead of the first task. */
		warm: () => void kernels(),
		status: (): RecordStatus => status,
		/** Works for one session until `end`. A request has at most `most` items. */
		begin<Request, Block>(input: {
			readonly most: number;
			readonly pack: () => Generator<void, RecordTask<Request, Block> | string, undefined>;
			readonly onRoom?: () => void;
		}): RecordSession<Request, Block> {
			const { most, pack, onRoom } = input;
			const together = Math.floor(batchItems / most);
			let ended = false;
			const fault = faults.since();
			let busy = 0;
			let now: Open<Request, Block> | null = null;
			const idle: Slot[] = [];
			const orders: Order<Request, Block>[] = [];
			let out = 0;
			let flushing = false;
			const own: Own = {
				buffers: [],
				sink: [],
				shared: [],
				groups: [],
				device: null,
				lease: null,
				sinkLease: null,
				records: [],
				recordsLease: null,
				closeTask: null,
			};
			/** Who still reads what was left. */
			let holders = 0;
			const close = () => {
				if (busy) return;
				const { device, lease, sinkLease, recordsLease } = own;
				own.lease = null;
				own.closeTask?.();
				own.closeTask = null;
				const [objects, buffers] = [own.groups.splice(0), own.buffers.splice(0)];
				if (device) void letGo(device, { objects, buffers, leases: [lease] });
				else lease?.release();
				for (const table of own.shared.splice(0)) table.release();
				if (holders) return;
				own.sinkLease = own.recordsLease = null;
				const left = [...own.sink.splice(0), ...own.records.splice(0)];
				if (device) void letGo(device, { buffers: left, leases: [sinkLease, recordsLease] });
				else for (const lease of [sinkLease, recordsLease]) lease?.release();
			};
			const end = () => {
				ended = true;
				now = null;
				for (const { answer } of orders.splice(0)) answer(null);
				close();
			};
			busy++;
			const ready = open(pack, () => ended, own, fault)
				.catch((error) => refuse(`gpu-pack: ${String(error).slice(0, 200)}`))
				.then((opened) => {
					busy--;
					if (!opened || ended) {
						if (opened) {
							for (const slot of opened.slots) own.groups.push(slot.group);
						}
						end();
						return false;
					}
					for (const slot of opened.slots) own.groups.push(slot.group);
					now = opened;
					idle.push(...opened.slots);
					onRoom?.();
					return true;
				});

			/** Answers every order of the batch, in halves if together they leave too much. */
			async function serve(
				opened: Open<Request, Block>,
				batch: readonly Order<Request, Block>[],
				slot: Slot,
				known?: readonly Uint32Array[],
			): Promise<void> {
				const { task, held, tables } = opened;
				const asked = known ? [...known] : [];
				const write = (offset: number, data: Float32Array) => {
					const [table, start] = [PARTS - 1, task.parts[PARTS - 1]!.byteLength];
					held.device.queue.writeBuffer(tables[table]!, start + offset, data);
				};
				if (!known)
					for (const { request } of batch) {
						const words = await run(task.ask(request, write), () => ended);
						if (words) asked.push(words);
						if (!words || ended) return refuseAll(batch);
					}
				const read = await trace(opened as unknown as Open<never, never>, slot, asked, fault);
				if (ended || !read) return refuseAll(batch);
				if (read === 'full') {
					if (batch.length === 1) return refuseAll(batch);
					const half = batch.length >> 1;
					await serve(opened, batch.slice(0, half), slot, asked.slice(0, half));
					return serve(opened, batch.slice(half), slot, asked.slice(half));
				}
				const none: Records = { records: read.records, rows: read.rows, starts: read.rows };
				const parts = opened.sink ? batch.map(() => none) : sorted(asked, read);
				let since = performance.now();
				const lap = () => {
					status = { ...status, blockMs: status.blockMs + performance.now() - since };
				};
				for (const [i, { request, answer }] of batch.entries()) {
					const steps = task.assemble(request, parts[i]!);
					let step = steps.next();
					for (; !step.done && !ended; step = steps.next())
						if (performance.now() - since > SLICE_MS) {
							lap();
							await yieldBehind();
							since = performance.now();
						}
					answer(step.done ? step.value : null);
				}
				lap();
			}
			function refuseAll(batch: readonly Order<Request, Block>[]): void {
				for (const { answer } of batch) answer(null);
			}
			function flush(): void {
				flushing = false;
				while (now && idle.length && orders.length) {
					const slot = idle.pop()!;
					const batch = orders.splice(0, together);
					busy++;
					void serve(now, batch, slot)
						.catch(() => {
							refuseAll(batch);
							// The device is gone, or a block could not be made here: the session says why.
							now = null;
						})
						.finally(() => {
							busy--;
							if (ended) return close();
							if (!now) return end();
							idle.push(slot);
							flush();
							onRoom?.();
						});
				}
			}

			const helper = {
				get room() {
					return now && !fault() ? BATCHES * together - out : 0;
				},
				take(request: Request) {
					if (!now?.task.accepts(request)) return Promise.resolve(null);
					out++;
					return new Promise<Block | null>((resolve) => {
						let open_ = true;
						orders.push({
							request,
							answer: (block) => {
								if (open_) out--;
								open_ = false;
								resolve(block);
							},
						});
						// Whoever hands out blocks hands out many: they go together.
						if (!flushing) {
							flushing = true;
							queueMicrotask(flush);
						}
					});
				},
			};
			const kept = () => {
				if (ended || fault() || !now?.sink) return null;
				holders++;
				let held = true;
				return {
					device: now.held.device,
					...now.sink,
					// Somebody may have taken them before.
					records: own.records[0] ?? null,
					failed: toldBy(fault),
					takeRecords() {
						const lease = own.recordsLease;
						own.recordsLease = null;
						own.records.length = 0;
						return lease;
					},
					letGo() {
						if (!held) return;
						held = false;
						holders--;
						if (ended) close();
					},
				};
			};
			return { ready, kept, helper: () => (ended || fault() ? null : helper), end };
		},
	};
}
