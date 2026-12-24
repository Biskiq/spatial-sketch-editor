/**
 * WS8 · the samples of a view tile, traced on the GPU.
 *
 * The same paths as the CPU traces, by the same draws, so either can take over from the other. The
 * GPU gives back every pixel it cannot settle, and all pixels when it is gone. Its work is cut into
 * short submissions, so that the page can draw between them; how much goes into one follows from
 * how long the last ones took, whatever the machine.
 *
 * The world stays on the GPU between views, charged to the optical capacity as something that can
 * be made again, and leaves when others need the room.
 */
import type { CausticTraceRuntime } from '../g4/publication';
import type { SolvedCaustic } from '../g4/caustic-closure';
import type { UReceiverStoreIdentity } from '../g4/u-receiver-types';
import type { DiffuseSources } from '../diffuse/types';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { flatSheets } from '../optics/flat-sheet';
import type { StackEntry, TraceContext } from '../transport/context';
import type { BounceFilter } from '../transport/bounce-filter';
import type { TileBlock } from '../transport/tile-block';
import type { TraceView } from '../transport/view-rays';
import {
	COMPUTE,
	MAP_READ,
	openDevice,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from './device';
import { createGpuFilter, type GpuFilter } from './filter-gpu';
import type { PackedEntry } from './scene-pack';
import { sumsReader } from './sums-reader';
import { packView, packWorldSteps, UNIFORM_BYTES } from './view-pack';
import { LISTS_PROGRAM, VIEW_PROGRAM } from './wgsl/program';
import { SUM_ROWS } from './wgsl/sums';

/** Pixels whose sums are on the GPU at a time, twice: one batch is read while the next is traced. */
const BATCH = 16_384;
const BATCHES = 2;
const SUM_BYTES = SUM_ROWS * 16;
/** Samples of a pixel before its sums are read; its surfaces are counted anew after that. */
const RUN = 16;
/** What one submission should take, in milliseconds, and how many may wait on the GPU. */
const SUBMISSION_MS = 6;
const AHEAD = 2;
/** Patches whose lists one submission makes at first. */
const FIRST_LISTS = 512;
/** Uniforms of one sample, at an offset that every device takes. */
const UNIFORM_STRIDE = 512;
const OWNER = 'gpu-view';

/** What a view reads. The same objects mean the same world. */
export type GpuWorldInput = {
	readonly ctx: TraceContext;
	readonly sources: DiffuseSources;
	readonly caustic: {
		readonly runtime: CausticTraceRuntime;
		readonly identity: UReceiverStoreIdentity | null;
		readonly solved: SolvedCaustic;
	} | null;
};
export type GpuTileInput = {
	readonly view: TraceView;
	readonly width: number;
	readonly height: number;
	readonly samples: number;
	readonly seed: number;
	/** 0 without caustic light. */
	readonly eyeSeed: number;
	readonly stack: readonly StackEntry[];
	/** Pixels that only the caustic light brings in. */
	readonly only: ReadonlySet<number>;
};
export type GpuTile = {
	/** Adds samples `from … to` of the pixels and gives back those it could not; `null` when stopped. */
	trace(input: {
		readonly pixels: readonly number[];
		readonly from: number;
		readonly to: number;
		readonly stopped: () => boolean;
		readonly add: (block: TileBlock) => void;
	}): Promise<readonly number[] | null>;
	/** What `correctionSteps` of the filter gives, or `null` when the CPU has to work it out. */
	average(filter: BounceFilter): Promise<Float32Array | null>;
	/** Whether it can trace more. */
	live(): boolean;
	/** Nothing keeps its world on the GPU after this. */
	end(): void;
};
export type GpuViewStatus = {
	/** Why the last view was left to the CPU. */
	readonly refused: string | null;
	readonly packMs: number;
	readonly listsMs: number;
	readonly bytes: number;
	readonly submissions: number;
	readonly longestSubmissionMs: number;
	/** Samples the GPU gave back, and all it was asked for. */
	readonly returned: number;
	readonly asked: number;
};

type Kernels = {
	readonly device: GpuDevice;
	readonly view: Promise<{ readonly pipeline: GpuPipeline; readonly layout: unknown }>;
	readonly lists: Promise<GpuPipeline>;
	readonly filter: Promise<GpuFilter>;
	lost: boolean;
};
type World = {
	readonly key: readonly unknown[];
	readonly buffers: readonly GpuBuffer[];
	readonly entries: readonly PackedEntry[];
	readonly uniforms: Parameters<typeof packView>[0];
	readonly lease: CapacityLease | null;
	readonly aimed: boolean;
	gone: boolean;
};

export type GpuView = ReturnType<typeof createGpuView>;

export function createGpuView(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}) {
	const { capacity } = options;
	let opening: Promise<Kernels | null> | null = null;
	let world: World | null = null;
	/** Whether a tile reads the world now. */
	let busy = 0;
	/** Units of work that fill one submission: pixels times samples, and patches. */
	const samplePace = { units: BATCH / 4 };
	const listPace = { units: FIRST_LISTS };
	let status: GpuViewStatus = {
		refused: null,
		packMs: 0,
		listsMs: 0,
		bytes: 0,
		submissions: 0,
		longestSubmissionMs: 0,
		returned: 0,
		asked: 0,
	};

	async function kernels(): Promise<Kernels | null> {
		opening ??= (options.device ?? openDevice)()
			.then((device) => device && build(device))
			.catch(() => null);
		const held = await opening;
		return held?.lost ? null : held;
	}
	function build(device: GpuDevice): Kernels {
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
					buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNIFORM_BYTES },
				},
				...[1, 2, 3, 4, 5, 6].map((binding) => storage(binding, 'read-only-storage')),
				storage(7, 'storage'),
			],
		});
		const compile = (code: string, entryPoint: string, how: unknown) =>
			device.createComputePipelineAsync({
				layout: how,
				compute: { module: device.createShaderModule({ code }), entryPoint },
			});
		const made: Kernels = {
			device,
			view: compile(
				VIEW_PROGRAM,
				'addSample',
				device.createPipelineLayout({ bindGroupLayouts: [layout] }),
			).then((pipeline) => ({ pipeline, layout })),
			lists: compile(LISTS_PROGRAM, 'aimLists', 'auto'),
			filter: createGpuFilter(device, capacity),
			lost: false,
		};
		// Whoever uses them finds out; until then nobody listens.
		made.view.catch(() => {});
		made.lists.catch(() => {});
		made.filter.catch(() => {});
		void device.lost.then(() => {
			made.lost = true;
			drop();
			// A device that was lost may come back once.
			if (opening) opening = null;
		});
		return made;
	}

	function drop(): void {
		if (!world) return;
		world.gone = true;
		for (const buffer of world.buffers) buffer.destroy();
		if (world.lease && !world.lease.released()) world.lease.release();
		capacity?.unregisterCache(OWNER);
		world = null;
		status = { ...status, bytes: 0 };
	}

	/** Submits work in pieces that take about as long as they should. */
	function pacer(device: GpuDevice, pace: { units: number }) {
		const waiting: Promise<void>[] = [];
		let since = 0;
		return {
			async submit(commands: unknown, units: number): Promise<void> {
				const idle = waiting.length === 0;
				device.queue.submit([commands]);
				const sent = performance.now();
				waiting.push(
					device.queue.onSubmittedWorkDone().then(() => {
						const now = performance.now();
						const ms = now - Math.max(since, sent);
						since = now;
						status = {
							...status,
							submissions: status.submissions + 1,
							longestSubmissionMs: Math.max(status.longestSubmissionMs, ms),
						};
						// After a pause the answer takes a while whatever the work: that says nothing.
						if (idle) return;
						const fits = (units * SUBMISSION_MS) / Math.max(0.1, ms);
						pace.units = Math.max(64, Math.min(2 * pace.units, 0.5 * (pace.units + fits)));
					}),
				);
				while (waiting.length >= AHEAD) await waiting.shift();
			},
			async done(): Promise<void> {
				await Promise.all(waiting.splice(0));
			},
		};
	}

	/** The world on the GPU, made anew when anything it is made from has changed. */
	async function worldFor(
		input: GpuWorldInput,
		{ device, lists }: Kernels,
		pause: () => Promise<boolean>,
		due: () => boolean,
	): Promise<World | string | null> {
		const { ctx, sources, caustic } = input;
		const key = [
			ctx.scene.epoch(),
			ctx.closure?.solution ?? null,
			sources.key,
			JSON.stringify([...ctx.shading]),
			caustic?.runtime.provider ?? null,
			caustic?.solved ?? null,
		];
		if (world && !world.gone && world.key.every((part, i) => part === key[i])) {
			capacity?.touchCache(OWNER);
			return world;
		}
		drop();
		const started = performance.now();
		const steps = packWorldSteps(
			ctx,
			sources,
			caustic && {
				runtime: caustic.runtime,
				identity: caustic.identity,
				exitance: caustic.solved.exitance,
			},
			[...flatSheets(ctx.scene)],
		);
		let step = steps.next();
		for (; !step.done; step = steps.next()) if (due() && !(await pause())) return null;
		const packed = step.value;
		if ('refused' in packed) return packed.refused;
		const parts = [packed.geometry, packed.world, packed.patches, packed.patchLight];
		const sizes = [...parts.map((part) => part.byteLength), packed.listBytes];
		if (Math.max(...sizes) > device.limits.maxStorageBufferBindingSize) return 'buffer-size';
		const bytes = sizes.reduce((sum, size) => sum + size, 0);
		const lease = capacity?.reserve(OWNER, { gpu: bytes, cpu: 0 }, 'reproducible-cache') ?? null;
		if (capacity && !lease) return 'optical-budget';
		const buffers = sizes.map((size) =>
			device.createBuffer({ size: Math.max(16, size), usage: USAGE.storage | USAGE.to }),
		);
		const aimed = packed.patchCount > 0;
		const made: World = {
			key,
			buffers,
			entries: packed.scene.entries,
			uniforms: packed,
			lease,
			aimed,
			gone: false,
		};
		world = made;
		for (const [i, part] of parts.entries()) device.queue.writeBuffer(buffers[i]!, 0, part);
		const packMs = performance.now() - started;
		if (aimed) {
			const pipeline = await lists;
			const view = { key: '', width: 1, height: 1, inverseProjection: UNIT, world: UNIT };
			const words = new Uint32Array(packView(packed, { view, samples: 1, seed: 0, stack: [] }));
			const pace = pacer(device, listPace);
			const spent: GpuBuffer[] = [];
			for (let first = 0; first < packed.patchCount && !made.gone; ) {
				const wanted = 16 * Math.ceil(listPace.units / 16);
				const count = Math.min(wanted, packed.patchCount - first);
				words[41] = first;
				words[42] = count;
				const uniform = device.createBuffer({
					size: UNIFORM_BYTES,
					usage: USAGE.uniform | USAGE.to,
				});
				spent.push(uniform);
				device.queue.writeBuffer(uniform, 0, words);
				const encoder = device.createCommandEncoder();
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline);
				pass.setBindGroup(
					0,
					device.createBindGroup({
						layout: pipeline.getBindGroupLayout(0),
						entries: [uniform, ...buffers].map((buffer, i) => ({
							binding: i === 5 ? 6 : i,
							resource: { buffer },
						})),
					}),
				);
				pass.dispatchWorkgroups(Math.ceil(count / 16));
				pass.end();
				await pace.submit(encoder.finish(), count);
				first += count;
				if (due() && !(await pause())) drop();
			}
			await pace.done();
			for (const uniform of spent) uniform.destroy();
			if (made.gone) return null;
		}
		status = { ...status, packMs, listsMs: performance.now() - started - packMs, bytes };
		capacity?.registerCache({
			id: OWNER,
			owner: OWNER,
			bytes: { gpu: bytes, cpu: 0 },
			recomputeCostMs: performance.now() - started,
			isPinned: () => busy > 0,
			evict: drop,
		});
		return made;
	}

	function tileOf(
		held: World,
		ready: Kernels,
		{ pipeline, layout }: Awaited<Kernels['view']>,
		input: GpuTileInput,
	): GpuTile | null {
		const { device, filter } = ready;
		const { view, width, height, samples, seed, eyeSeed, stack, only } = input;
		const uniforms = new Uint32Array(
			packView(held.uniforms, {
				view: { ...view, width, height },
				samples,
				seed,
				eyeSeed,
				aimed: held.aimed,
				stack,
			}),
		);
		const bytes = BATCHES * (2 * BATCH * SUM_BYTES + 4 * BATCH + RUN * UNIFORM_STRIDE);
		// In use from here on, so that making room for the batches does not evict the world.
		busy++;
		const lease = capacity?.reserve(OWNER, { gpu: bytes, cpu: 0 }, 'job-scratch') ?? null;
		if (capacity && !lease) {
			busy--;
			return null;
		}
		const buffer = (size: number, usage: number) => device.createBuffer({ size, usage });
		const slots = Array.from({ length: BATCHES }, () => {
			const list = buffer(4 * BATCH, USAGE.storage | USAGE.to);
			const sums = buffer(BATCH * SUM_BYTES, USAGE.storage | USAGE.from | USAGE.to);
			const uniform = buffer(RUN * UNIFORM_STRIDE, USAGE.uniform | USAGE.to);
			return {
				list,
				sums,
				uniform,
				result: buffer(BATCH * SUM_BYTES, USAGE.read | USAGE.to),
				group: device.createBindGroup({
					layout,
					entries: [uniform, ...held.buffers, list, sums].map((part, binding) => ({
						binding,
						resource: binding === 0 ? { buffer: part, size: UNIFORM_BYTES } : { buffer: part },
					})),
				}),
				reading: Promise.resolve(),
			};
		});
		const read = sumsReader(held.entries, only, eyeSeed !== 0);
		let ended = false;
		return {
			end() {
				if (ended) return;
				ended = true;
				busy--;
				for (const { list, sums, uniform, result } of slots)
					for (const part of [list, sums, uniform, result]) part.destroy();
				lease?.release();
			},
			live: () => !ended && !held.gone && !ready.lost,
			average: (layers) =>
				filter.then(
					(held) => held.average(layers),
					() => null,
				),
			async trace({ pixels, from, to, stopped, add }) {
				const left: number[] = [];
				status = { ...status, asked: status.asked + pixels.length * (to - from) };
				const pace = pacer(device, samplePace);
				const order = tiled(pixels, width);
				let at = 0;
				for (let turn = 0; at < order.length; turn++) {
					const slot = slots[turn % BATCHES]!;
					await slot.reading;
					if (stopped()) return null;
					if (held.gone) break;
					const batch = order.subarray(at, at + BATCH);
					const sample = new Uint32Array((RUN * UNIFORM_STRIDE) / 4);
					for (let s = from; s < to; s++) {
						const o = ((s - from) * UNIFORM_STRIDE) / 4;
						sample.set(uniforms, o);
						sample.set([0, batch.length, s], o + 41);
					}
					device.queue.writeBuffer(slot.list, 0, batch);
					device.queue.writeBuffer(slot.uniform, 0, sample);
					const size = batch.length * SUM_BYTES;
					for (let s = from; s < to; ) {
						const encoder = device.createCommandEncoder();
						if (s === from) encoder.clearBuffer(slot.sums, 0, size);
						const pass = encoder.beginComputePass();
						pass.setPipeline(pipeline);
						const until = Math.min(
							to,
							s + Math.max(1, Math.round(samplePace.units / batch.length)),
						);
						const units = (until - s) * batch.length;
						for (; s < until; s++) {
							pass.setBindGroup(0, slot.group, [(s - from) * UNIFORM_STRIDE]);
							pass.dispatchWorkgroups(Math.ceil(batch.length / 64));
						}
						pass.end();
						if (s === to) encoder.copyBufferToBuffer(slot.sums, 0, slot.result, 0, size);
						await pace.submit(encoder.finish(), units);
						if (stopped()) return null;
					}
					slot.reading = slot.result.mapAsync(MAP_READ, 0, size).then(
						() => {
							if (stopped()) return;
							const sums = new Float32Array(slot.result.getMappedRange(0, size));
							const { block, undecided } = read(batch, sums, to - from);
							slot.result.unmap();
							add(block);
							for (const pixel of undecided) left.push(pixel);
						},
						// The device is gone, and what it had with it.
						() => {
							for (const pixel of batch) left.push(pixel);
						},
					);
					at += batch.length;
				}
				await Promise.all(slots.map(({ reading }) => reading));
				if (stopped()) return null;
				for (const pixel of order.subarray(at)) left.push(pixel);
				status = { ...status, returned: status.returned + left.length * (to - from) };
				return left;
			},
		};
	}

	return {
		/** Samples of one `trace` at most. */
		run: RUN,
		/** Get the kernels ready, in the background. */
		async warm(): Promise<void> {
			const ready = await kernels();
			if (!ready) return;
			try {
				const { device } = ready;
				// A driver may put off some of its work until a program first runs, so run them on nothing.
				const usage = USAGE.uniform | USAGE.storage;
				const parts = Array.from({ length: 8 }, () =>
					device.createBuffer({ size: UNIFORM_STRIDE, usage }),
				);
				const { pipeline, layout } = await ready.view;
				const lists = await ready.lists;
				const entry = (binding: number) => ({
					binding,
					resource: { buffer: parts[binding]!, size: binding ? UNIFORM_STRIDE : UNIFORM_BYTES },
				});
				const encoder = device.createCommandEncoder();
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline);
				const all = [0, 1, 2, 3, 4, 5, 6, 7].map(entry);
				pass.setBindGroup(0, device.createBindGroup({ layout, entries: all }), [0]);
				pass.dispatchWorkgroups(1);
				pass.setPipeline(lists);
				const some = [0, 1, 2, 3, 4, 6].map(entry);
				const group = { layout: lists.getBindGroupLayout(0), entries: some };
				pass.setBindGroup(0, device.createBindGroup(group));
				pass.dispatchWorkgroups(1);
				pass.end();
				device.queue.submit([encoder.finish()]);
				await device.queue.onSubmittedWorkDone();
				for (const part of parts) part.destroy();
			} catch {
				// A view finds out for itself what does not work.
			}
		},
		/** A tile the GPU traces, or `null` when the CPU has to. */
		async begin(
			input: GpuWorldInput,
			tile: GpuTileInput,
			clock: { readonly due: () => boolean; readonly pause: () => Promise<boolean> },
		): Promise<GpuTile | null> {
			const refuse = (refused: string) => {
				status = { ...status, refused };
				return null;
			};
			const ready = await kernels();
			if (!ready) return refuse('no-webgpu');
			try {
				const held = await worldFor(input, ready, clock.pause, clock.due);
				if (held === null) return refuse('stopped');
				if (typeof held === 'string') return refuse(held);
				const view = await ready.view;
				if (held.gone) return refuse('evicted');
				status = { ...status, refused: null };
				return tileOf(held, ready, view, tile) ?? refuse('optical-budget');
			} catch (error) {
				drop();
				return refuse(error instanceof Error ? error.message : 'gpu-view-failed');
			}
		},
		release: drop,
		status: () => status,
	};
}

const UNIT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Pixels in the order of small squares, whose paths run alike. */
function tiled(pixels: readonly number[], width: number): Uint32Array {
	const keys = Float64Array.from(pixels, (pixel) => {
		const [x, y] = [pixel % width, Math.floor(pixel / width)];
		const square = (y >> 3) * (Math.floor(width / 8) + 1) + (x >> 3);
		return (square * 64 + (y & 7) * 8 + (x & 7)) * 2 ** 24 + pixel;
	}).sort();
	return Uint32Array.from(keys, (key) => key % 2 ** 24);
}
