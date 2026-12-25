/**
 * G4 WS9 · the light paths of a solve, traced whole on the GPU.
 *
 * It takes blocks as any helper does and traces many of them in one batch, cut into submissions
 * that let the page draw in between. What the kernels cannot settle, a root or a whole source, is
 * left to the CPU, so a solve has the same light with it and without it.
 */
import type { ForwardBlock, ForwardBlockTracer, ForwardHelper } from '../g4/forward-blocks';
import { rootNodeLimit } from '../g4/forward-surface-address';
import type { ForwardTransportContext } from '../g4/forward-transport';
import type { OrderedRootRange } from '../g4/measure-types';
import {
	DEPOSIT,
	DEPOSIT_WORDS,
	ROOT,
	ROOT_BITS,
	ROOT_STATE,
	ROOT_WORDS,
	type PhotonRecords,
} from '../g4/photon-records';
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
} from '../gpu-view/device';
import { packScene, type PackedScene } from '../gpu-view/scene-pack';
import type { PhotonHelp } from '../g4/solve-help';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import { yieldCooperative } from '../optics/yield';
import {
	askPaths,
	noteGridOf,
	packLaunch,
	packPhotonMaterialsSteps,
	photonRefusal,
	sourceRefusal,
	type PackedLaunch,
} from './photon-pack';
import { PHOTON_PROGRAM, SURFACE_LABELS, WALK_LABELS } from './wgsl/photons';

/** Roots of one batch, and the deposits it has room for: twice what most Worlds leave. */
const BATCH_ROOTS = 16_384;
const BATCH_DEPOSITS = 2 * BATCH_ROOTS;
/** Batches under way: one is read while the next is traced. */
const BATCHES = 2;
/** Roots that a block has at most, and blocks taken at a time. */
const BLOCK_ROOTS = 256;
const AHEAD_BLOCKS = (BATCHES * BATCH_ROOTS) / BLOCK_ROOTS;
/** Fewest roots of one submission, which bounds how many a batch may need. */
const FEWEST = 256;
const PIECES = BATCH_ROOTS / FEWEST;
const UNIFORM_WORDS = 24;
/** Longest stretch of its own on the thread that it shares, in milliseconds. */
const SLICE_MS = 6;
const OWNER = 'gpu-photons';

export type GpuPhotonStatus = {
	/** Why the last solve was left to the CPU. */
	readonly refused: string | null;
	readonly packMs: number;
	readonly bytes: number;
	readonly submissions: number;
	readonly longestSubmissionMs: number;
	/** Roots traced here, and those that the CPU had to trace again. */
	readonly roots: number;
	readonly returned: number;
	/** Time spent on turning records into blocks. */
	readonly blockMs: number;
};

type Kernels = {
	readonly device: GpuDevice;
	readonly pipeline: GpuPipeline;
	readonly layout: unknown;
};
type Slot = {
	readonly asked: GpuBuffer;
	readonly uniform: GpuBuffer;
	readonly roots: GpuBuffer;
	readonly deposits: GpuBuffer;
	readonly landed: GpuBuffer;
	readonly result: GpuBuffer;
	readonly group: unknown;
};
type Order = {
	readonly range: OrderedRootRange;
	readonly answer: (block: ForwardBlock | null) => void;
};
/** What a solve needs of its session before it can hand out paths. */
type Task = {
	readonly tracer: ForwardBlockTracer;
	readonly launch: PackedLaunch;
	readonly scene: PackedScene;
	readonly labels: readonly string[];
	readonly uniforms: Uint32Array;
	readonly slots: readonly Slot[];
};
export type GpuPhotonTracer = ReturnType<typeof createGpuPhotonTracer>;

const SIZES = {
	asked: BATCH_ROOTS * 16,
	uniform: PIECES * UNIFORM_STRIDE,
	roots: BATCH_ROOTS * ROOT_WORDS * 4,
	deposits: BATCH_DEPOSITS * DEPOSIT_WORDS * 4,
	landed: 16,
} as const;
const RESULT_BYTES = SIZES.landed + SIZES.roots + SIZES.deposits;

export function createGpuPhotonTracer(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}) {
	const { capacity } = options;
	const pace: Pace = { units: 1024 };
	let opening: Promise<Kernels | null> | null = null;
	let failure: string | null = null;
	let status: GpuPhotonStatus = {
		refused: null,
		packMs: 0,
		bytes: 0,
		submissions: 0,
		longestSubmissionMs: 0,
		roots: 0,
		returned: 0,
		blockMs: 0,
	};

	function kernels(): Promise<Kernels | null> {
		opening ??= (options.device ?? openDevice)()
			.then((device) => device && build(device))
			.catch((error) => {
				failure = `gpu-kernels: ${String(error).slice(0, 200)}`;
				return null;
			});
		return opening.then((held) => (failure ? null : held));
	}
	async function build(device: GpuDevice): Promise<Kernels> {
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
					buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 4 * UNIFORM_WORDS },
				},
				...[1, 2, 3, 4].map((binding) => storage(binding, 'read-only-storage')),
				...[5, 6, 7].map((binding) => storage(binding, 'storage')),
			],
		});
		void device.lost.then(() => {
			// A device that was lost may come back once.
			opening = null;
		});
		device.addEventListener('uncapturederror', ({ error }) => {
			failure ??= `gpu-error: ${error.message.slice(0, 200)}`;
		});
		const pipeline = await device.createComputePipelineAsync({
			layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
			compute: {
				module: device.createShaderModule({ code: PHOTON_PROGRAM }),
				entryPoint: 'tracePhotons',
			},
		});
		return { device, pipeline, layout };
	}

	const refuse = (refused: string) => {
		status = { ...status, refused };
		return null;
	};

	/** Puts the World and its sources on the GPU; `null` when the CPU has to trace them. */
	async function open(
		scene: OpticalScene,
		tracer: ForwardBlockTracer,
		contexts: readonly ForwardTransportContext[],
		ended: () => boolean,
		own: { buffers: GpuBuffer[]; lease: CapacityLease | null },
	): Promise<(Task & { readonly held: Kernels }) | null> {
		const accepted = contexts.filter((ctx) => {
			const why = sourceRefusal(ctx);
			if (why) refuse(why);
			return !why;
		});
		if (!accepted.length) return null;
		const held = await kernels();
		if (ended()) return null;
		if (!held) return refuse(failure ?? 'no-gpu');
		const started = performance.now();
		const { shading } = accepted[0]!;
		const packed = packScene(scene);
		const refusal = photonRefusal(scene, packed.materials, shading);
		if (refusal) return refuse(refusal);
		const steps = packPhotonMaterialsSteps(packed.materials, shading);
		let since = performance.now();
		let step = steps.next();
		for (; !step.done; step = steps.next())
			if (performance.now() - since > SLICE_MS) {
				await yieldCooperative();
				if (ended()) return null;
				since = performance.now();
			}
		if (!step.value) return refuse('too-many-labels');
		const { rows, labels } = step.value;
		const launch = packLaunch(accepted, packed.paths);
		const { device, layout } = held;
		const parts = [packed.geometry, rows, launch.rows];
		if (
			Math.max(...parts.map((part) => part.byteLength)) > device.limits.maxStorageBufferBindingSize
		)
			return refuse('buffer-size');
		const world = parts.reduce((sum, part) => sum + part.byteLength, 0);
		const slotBytes = Object.values(SIZES).reduce((sum, size) => sum + size, 0) + RESULT_BYTES;
		const gpu = world + BATCHES * slotBytes;
		own.lease = capacity?.reserve(OWNER, { gpu, cpu: 0 }, 'job-scratch') ?? null;
		if (capacity && !own.lease) return refuse('optical-budget');
		const buffer = (size: number, usage: number) => {
			const made = device.createBuffer({ size, usage });
			own.buffers.push(made);
			return made;
		};
		const slots: Slot[] = [];
		const room = await hasRoom(device, () => {
			const shared = parts.map((part) => buffer(part.byteLength, USAGE.storage | USAGE.to));
			for (const [i, part] of parts.entries()) device.queue.writeBuffer(shared[i]!, 0, part);
			for (let i = 0; i < BATCHES; i++) {
				const asked = buffer(SIZES.asked, USAGE.storage | USAGE.to);
				const uniform = buffer(SIZES.uniform, USAGE.uniform | USAGE.to);
				const [roots, deposits, landed] = (['roots', 'deposits', 'landed'] as const).map((name) =>
					buffer(SIZES[name], USAGE.storage | USAGE.from | USAGE.to),
				) as [GpuBuffer, GpuBuffer, GpuBuffer];
				slots.push({
					asked,
					uniform,
					roots,
					deposits,
					landed,
					result: buffer(RESULT_BYTES, USAGE.read | USAGE.to),
					group: device.createBindGroup({
						layout,
						entries: [uniform, ...shared, asked, roots, deposits, landed].map((part, binding) => ({
							binding,
							resource:
								binding === 0 ? { buffer: part, size: 4 * UNIFORM_WORDS } : { buffer: part },
						})),
					}),
				});
			}
		}).catch(() => false);
		if (ended()) return null;
		if (!room) return refuse('out-of-memory');
		const { limits, aperture } = accepted[0]!;
		const uniforms = new Uint32Array(UNIFORM_WORDS);
		const bounces = limits!.maxBounces!;
		uniforms.set([
			packed.at.entries,
			packed.at.triangles,
			packed.at.normals,
			launch.basis,
			launch.rects,
			launch.rectCount,
			bounces,
			rootNodeLimit(bounces),
			0,
			0,
			BATCH_DEPOSITS,
			0,
		]);
		const grid = noteGridOf(aperture.bounds.min, aperture.bounds.max);
		const floats = new Float32Array(uniforms.buffer);
		floats.set(grid.from, 12);
		floats.set(grid.scale, 16);
		uniforms.set(grid.cells, 20);
		status = { ...status, refused: null, packMs: performance.now() - started, bytes: gpu };
		return {
			held,
			tracer,
			launch,
			scene: packed,
			labels: labelsByBit(labels),
			uniforms,
			slots,
		};
	}

	/** Traces the ranges on one slot; `null` when the GPU is gone, `'full'` when they left too much. */
	async function traceBatch(
		{ held: { device, pipeline }, launch, tracer, uniforms }: Task & { readonly held: Kernels },
		slot: Slot,
		ranges: readonly OrderedRootRange[],
	): Promise<{ roots: Uint32Array; deposits: Uint32Array }[] | 'full' | null> {
		const asked = new Uint32Array(BATCH_ROOTS * 4);
		const parts = ranges.map((range) => {
			const { sourceId } = range;
			return askPaths(tracer.transportOf(sourceId), range, launch.sources.get(sourceId)!);
		});
		let total = 0;
		for (const part of parts) {
			asked.set(part.asked, 4 * total);
			total += part.places.length;
		}
		const rootBytes = total * ROOT_WORDS * 4;
		if (total > 0) {
			device.queue.writeBuffer(slot.asked, 0, asked, 0, 4 * total);
			const pacer = createPacer(device, pace, (ms) => {
				status = {
					...status,
					submissions: status.submissions + 1,
					longestSubmissionMs: Math.max(status.longestSubmissionMs, ms),
				};
			});
			for (let first = 0, piece = 0; first < total; piece++) {
				const fits = FEWEST * Math.max(1, Math.round(pace.units / FEWEST));
				const count = Math.min(fits, total - first);
				const words = uniforms.slice();
				words.set([first, count], 8);
				device.queue.writeBuffer(slot.uniform, piece * UNIFORM_STRIDE, words);
				const encoder = device.createCommandEncoder();
				if (first === 0) {
					encoder.clearBuffer(slot.landed, 0, SIZES.landed);
					encoder.clearBuffer(slot.roots, 0, rootBytes);
				}
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, slot.group, [piece * UNIFORM_STRIDE]);
				pass.dispatchWorkgroups(Math.ceil(count / 64));
				pass.end();
				first += count;
				if (first === total) {
					encoder.copyBufferToBuffer(slot.landed, 0, slot.result, 0, SIZES.landed);
					encoder.copyBufferToBuffer(slot.roots, 0, slot.result, SIZES.landed, rootBytes);
					encoder.copyBufferToBuffer(
						slot.deposits,
						0,
						slot.result,
						SIZES.landed + SIZES.roots,
						SIZES.deposits,
					);
				}
				await pacer.submit(encoder.finish(), count);
			}
		}
		if (failure) return null;
		let roots = new Uint32Array(0);
		let deposits = roots;
		if (total > 0) {
			await slot.result.mapAsync(MAP_READ, 0, RESULT_BYTES);
			const mapped = slot.result.getMappedRange(0, RESULT_BYTES);
			const landed = new Uint32Array(mapped, 0, 1)[0]!;
			const full = landed > BATCH_DEPOSITS;
			if (!full) {
				roots = new Uint32Array(mapped, SIZES.landed, rootBytes / 4).slice();
				deposits = new Uint32Array(
					mapped,
					SIZES.landed + SIZES.roots,
					landed * DEPOSIT_WORDS,
				).slice();
			}
			slot.result.unmap();
			if (full) return 'full';
		}
		status = { ...status, roots: status.roots + total };
		return sortRecords(ranges, parts, roots, deposits);
	}

	return {
		/** Compiles the kernels ahead of the first solve. */
		warm: () => void kernels(),
		status: (): GpuPhotonStatus => status,
		/** Traces for one session until `end`. */
		begin({ scene, tracer, contexts, onRoom }) {
			let ended = false;
			let busy = 0;
			let task: (Task & { readonly held: Kernels }) | null = null;
			const idle: Slot[] = [];
			const orders: Order[] = [];
			let out = 0;
			let flushing = false;
			const own: { buffers: GpuBuffer[]; lease: CapacityLease | null } = {
				buffers: [],
				lease: null,
			};
			const close = () => {
				if (busy) return;
				for (const buffer of own.buffers.splice(0)) buffer.destroy();
				own.lease?.release();
				own.lease = null;
			};
			const end = () => {
				ended = true;
				task = null;
				for (const { answer } of orders.splice(0)) answer(null);
				close();
			};
			busy++;
			void open(scene, tracer, contexts, () => ended, own)
				.catch((error) => refuse(`gpu-pack: ${String(error).slice(0, 200)}`))
				.then((opened) => {
					busy--;
					if (!opened || ended) return end();
					task = opened;
					idle.push(...opened.slots);
					onRoom();
				});

			/** Answers every order of the batch, in halves if together they leave too much. */
			async function serve(batch: readonly Order[], slot: Slot): Promise<void> {
				const now = task;
				const records =
					now &&
					(await traceBatch(
						now,
						slot,
						batch.map(({ range }) => range),
					));
				if (records === 'full' && batch.length > 1) {
					const half = batch.length >> 1;
					await serve(batch.slice(0, half), slot);
					return serve(batch.slice(half), slot);
				}
				if (!now || ended || !records || records === 'full') {
					for (const { answer } of batch) answer(null);
					return;
				}
				await assemble(now, batch, records);
			}
			async function assemble(
				{ scene: packed, labels }: Task,
				batch: readonly Order[],
				records: readonly { roots: Uint32Array; deposits: Uint32Array }[],
			): Promise<void> {
				let since = performance.now();
				for (const [i, { range, answer }] of batch.entries()) {
					const { roots, deposits } = records[i]!;
					for (let at = ROOT.state; at < roots.length; at += ROOT_WORDS)
						if (!(roots[at]! & ROOT_STATE.settled))
							status = { ...status, returned: status.returned + 1 };
					const steps = tracer.recordedSteps(range, {
						roots,
						deposits,
						entries: packed.entries,
						paths: packed.paths,
						sourceTriangles: packed.sourceTriangles,
						labels,
					} satisfies PhotonRecords);
					let step = steps.next();
					for (; !step.done && !ended; step = steps.next())
						if (performance.now() - since > SLICE_MS) {
							status = { ...status, blockMs: status.blockMs + performance.now() - since };
							await yieldCooperative();
							since = performance.now();
						}
					answer(step.done ? step.value : null);
				}
				status = { ...status, blockMs: status.blockMs + performance.now() - since };
			}
			function flush(): void {
				flushing = false;
				while (task && idle.length && orders.length) {
					const slot = idle.pop()!;
					const batch = orders.splice(0, BATCH_ROOTS / BLOCK_ROOTS);
					busy++;
					void serve(batch, slot)
						.catch(() => {
							for (const { answer } of batch) answer(null);
							// The device is gone, or a root could not be traced here: the session says why.
							task = null;
						})
						.finally(() => {
							busy--;
							if (ended) return close();
							if (!task) return end();
							idle.push(slot);
							flush();
							onRoom();
						});
				}
			}

			const helper: ForwardHelper = {
				get room() {
					return task && !failure ? AHEAD_BLOCKS - out : 0;
				},
				trace(range) {
					if (!task?.launch.sources.has(range.sourceId) || range.count > BLOCK_ROOTS)
						return Promise.resolve(null);
					out++;
					return new Promise<ForwardBlock | null>((resolve) => {
						orders.push({
							range,
							answer: (block) => {
								out--;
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
			return { helpers: () => (task ? [helper] : []), end };
		},
	} satisfies PhotonHelp & Record<string, unknown>;
}

/** What each of the 32 bits says. */
function labelsByBit(surfaces: readonly string[]): string[] {
	const bits = Array.from(
		{ length: 32 },
		(_, bit) => (bit < SURFACE_LABELS ? surfaces[bit] : '') ?? '',
	);
	for (const [i, label] of WALK_LABELS.entries()) bits[31 - i] = label;
	return bits;
}

/** The records of each range: every root in its place, and deposits in the order they fell. */
function sortRecords(
	ranges: readonly OrderedRootRange[],
	parts: readonly { readonly places: Uint32Array }[],
	roots: Uint32Array,
	deposits: Uint32Array,
): { roots: Uint32Array; deposits: Uint32Array }[] {
	const counts = new Uint32Array(roots.length / ROOT_WORDS + 1);
	const rootOf = (i: number) =>
		deposits[i * DEPOSIT_WORDS + DEPOSIT.root]! & ((1 << ROOT_BITS) - 1);
	const total = deposits.length / DEPOSIT_WORDS;
	for (let i = 0; i < total; i++) counts[rootOf(i) + 1]!++;
	for (let i = 1; i < counts.length; i++) counts[i]! += counts[i - 1]!;
	const sorted = new Uint32Array(deposits.length);
	for (let i = 0; i < total; i++) {
		const from = i * DEPOSIT_WORDS;
		const place = counts[rootOf(i)]! + (deposits[from + DEPOSIT.root]! >>> ROOT_BITS);
		sorted.set(deposits.subarray(from, from + DEPOSIT_WORDS), place * DEPOSIT_WORDS);
	}
	let first = 0;
	return ranges.map(({ count }, k) => {
		const { places } = parts[k]!;
		const mine = new Uint32Array(count * ROOT_WORDS);
		// A path that never starts brings nothing and hits nothing.
		for (let i = 0; i < count; i++)
			mine.set([ROOT_STATE.settled | ROOT_STATE.missed, 0xffffffff], i * ROOT_WORDS + ROOT.state);
		const landed = sorted.slice(
			counts[first]! * DEPOSIT_WORDS,
			counts[first + places.length]! * DEPOSIT_WORDS,
		);
		for (const [i, place] of places.entries()) {
			const from = (first + i) * ROOT_WORDS;
			mine.set(roots.subarray(from, from + ROOT_WORDS), place * ROOT_WORDS);
			for (let d = counts[first + i]!; d < counts[first + i + 1]!; d++)
				landed[(d - counts[first]!) * DEPOSIT_WORDS + DEPOSIT.root] = place;
		}
		first += places.length;
		return { roots: mine, deposits: landed };
	});
}
