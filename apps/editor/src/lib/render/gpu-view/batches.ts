/**
 * WS8 · batches of GPU work whose results come back to the CPU.
 *
 * Work goes out in short submissions, so that the page can draw between them; how much goes into
 * one follows from how long the last ones took, whatever the machine. Two sets of buffers take
 * turns: one is read while the next is filled.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import {
	hasRoom,
	MAP_READ,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from './device';
import { letGo } from './let-go';
import { UNIFORM_BYTES } from './view-pack';
import { SUM_ROWS } from './wgsl/sums';

/** Pixels whose sums are on the GPU at a time, twice. */
export const BATCH = 16_384;
export const BATCHES = 2;
export const SUM_BYTES = SUM_ROWS * 16;
/** Samples of a pixel before its sums are read; its surfaces are counted anew after that. */
export const RUN = 16;
/** Uniforms of one sample, at an offset that every device takes. */
export const UNIFORM_STRIDE = 512;
/** What one submission should take, in milliseconds, and how many may wait on the GPU. */
const SUBMISSION_MS = 10;
const AHEAD = 2;

/**
 * How late a device that draws a page says that work is done: a frame at least, and as long as the
 * page's own frames take where they are slow, whatever the size of a piece. A piece that is judged
 * by that alone shrinks, takes as long all the same, and shrinks on.
 */
const FRAME_MS = 1000 / 60;
const MOST_LATE_MS = 150;
/** Units of the smallest piece. */
const LEAST = 256;
/** What a piece counts for when the next is done. */
const FADE = 0.85;

/** Learns from pieces of several sizes which part of their time does not depend on the size. */
function createDelay() {
	let late = FRAME_MS;
	let [n, u, m, uu, um] = [0, 0, 0, 0, 0];
	return (units: number, ms: number): { readonly late: number; readonly learned: boolean } => {
		n = FADE * n + 1;
		u = FADE * u + units;
		m = FADE * m + ms;
		uu = FADE * uu + units * units;
		um = FADE * um + units * ms;
		const spread = uu / n - (u / n) ** 2;
		// Pieces of one size say nothing about it: what was learned before stands.
		if (n < 3 || spread < 0.02 * (u / n) ** 2) return { late, learned: false };
		const each = Math.max(0, (um / n - (u / n) * (m / n)) / spread);
		late = Math.min(MOST_LATE_MS, Math.max(FRAME_MS, (m - each * u) / n));
		return { late, learned: true };
	};
}

/** Units of work that fill one submission. It is kept from job to job. */
export type Pace = { units: number };

/** A device that is gone answers nothing more; whoever reads its results finds out. */
const lost = () => {};

/**
 * When a device last had something done, and how long it had held work back by then. Work of several
 * kinds takes turns on it, and none of them may count the time of the others as its own: it would
 * shrink its pieces to nothing.
 */
const lastDone = new WeakMap<GpuDevice, { readonly at: number; readonly held: number }>();

/** Submits work in pieces that take about as long as they should. */
export function createPacer(device: GpuDevice, pace: Pace, onDone: (ms: number) => void) {
	const waiting: Promise<void>[] = [];
	let flying = 0;
	const aim = device.submissionMs ?? SUBMISSION_MS;
	const delay = device.submissionMs === undefined ? null : createDelay();
	/** Pieces are often done in pairs, and then the first has the time of both. */
	let last: { readonly units: number; readonly ms: number } | null = null;
	return {
		async submit(commands: unknown, units: number): Promise<void> {
			// When nothing is already in flight, the measured wall time includes Canvas RAF slot
			// scheduling wait (~16.7 ms), not just GPU execution time. Ignore normal idle latency
			// and only clamp on unmistakable GPU overruns (> 60 ms).
			const idle = flying === 0;
			const sent = { at: performance.now(), held: device.heldMs?.() ?? 0 };
			device.queue.submit([commands]);
			flying++;
			waiting.push(
				device.queue.onSubmittedWorkDone().then(() => {
					flying--;
					const now = { at: performance.now(), held: device.heldMs?.() ?? 0 };
					const before = lastDone.get(device);
					const since = before && before.at > sent.at ? before : sent;
					// Work that waits for a hand to rest does not take the GPU any longer for that.
					const ms = Math.max(0, now.at - since.at - (now.held - since.held));
					lastDone.set(device, now);
					onDone(ms);
					if (idle) return;
					const two = last ?? { units, ms };
					last = { units, ms };
					const size = (two.units + units) / 2;
					const known = delay?.(size, (two.ms + ms) / 2) ?? { late: 0, learned: true };
					const took = (two.ms + ms) / 2 - known.late;
					if (!known.learned && took > aim && pace.units <= LEAST) {
						// It cannot shrink, so only a larger piece can tell whether its size is what takes long.
						pace.units = 2 * LEAST;
						return;
					}
					const fits = (size * aim) / Math.max(0.1, took);
					// Too much is put right at once, too little step by step: what follows may be harder.
					const next = took > 2 * aim ? fits : 0.5 * (pace.units + fits);
					pace.units = Math.max(LEAST, Math.min(1.5 * pace.units, next));
				}, lost),
			);
			while (waiting.length >= AHEAD) await waiting.shift();
		},
		async done(): Promise<void> {
			await Promise.all(waiting.splice(0));
		},
	};
}

export type Slot = {
	readonly list: GpuBuffer;
	readonly sums: GpuBuffer;
	readonly uniform: GpuBuffer;
	readonly result: GpuBuffer;
	readonly group: unknown;
};
export type Batches = {
	readonly slots: readonly Slot[];
	/**
	 * Runs a kernel over `0 … total`, one invocation each, and reads what each wrote down, in order.
	 * False when it was stopped or the GPU is gone.
	 */
	sweep(input: {
		readonly pipeline: GpuPipeline;
		readonly pace: Pace;
		readonly total: number;
		/** Rows of four that one invocation writes. */
		readonly rows: number;
		readonly uniforms: Uint32Array;
		/** Uniform words 41 to 43 of a part. */
		readonly words: (first: number, count: number) => readonly number[];
		/** What `pixels` holds; a part reads its own piece from the start. */
		readonly list?: Uint32Array;
		readonly stopped: () => boolean;
		readonly read: (first: number, count: number, rows: Float32Array) => void;
		/** Says what becomes of the rows on the GPU; then nothing is read. */
		readonly keep?: (
			encoder: ReturnType<GpuDevice['createCommandEncoder']>,
			rows: GpuBuffer,
			first: number,
			count: number,
		) => void;
	}): Promise<boolean>;
	close(): void;
};

/** `null` when the capacity or the device has no room. */
export async function openBatches(options: {
	readonly device: GpuDevice;
	readonly layout: unknown;
	readonly world: readonly GpuBuffer[];
	readonly sources: GpuBuffer;
	readonly owner: string;
	readonly capacity: OpticalCapacity | undefined;
	readonly onDone: (ms: number) => void;
}): Promise<Batches | null> {
	const { device, layout, world, sources, owner, capacity } = options;
	const bytes = BATCHES * (2 * BATCH * SUM_BYTES + 4 * BATCH + RUN * UNIFORM_STRIDE);
	const lease: CapacityLease | null =
		capacity?.reserve(owner, { gpu: bytes, cpu: 0 }, 'job-scratch') ?? null;
	if (capacity && !lease) return null;
	const buffer = (size: number, usage: number, label?: string) =>
		device.createBuffer({ size, usage, ...(label ? { label } : {}) });
	const makeSlot = (): Slot => {
		const list = buffer(4 * BATCH, USAGE.storage | USAGE.to);
		const sums = buffer(BATCH * SUM_BYTES, USAGE.storage | USAGE.from | USAGE.to);
		const uniform = buffer(RUN * UNIFORM_STRIDE, USAGE.uniform | USAGE.to);
		const group = device.createBindGroup({
			layout,
			entries: [
				...[uniform, ...world, list, sums].map((part, binding) => ({
					binding,
					resource: binding === 0 ? { buffer: part, size: UNIFORM_BYTES } : { buffer: part },
				})),
				{ binding: 8, resource: { buffer: sources } },
			],
		});
		return {
			list,
			sums,
			uniform,
			group,
			result: buffer(BATCH * SUM_BYTES, USAGE.read | USAGE.to, 'gpu-view:tile-readback'),
		};
	};
	const slots: Slot[] = [];
	let closed = false;
	const close = () => {
		if (closed) return;
		closed = true;
		void letGo(device, {
			objects: slots.map(({ group }) => group),
			buffers: slots.flatMap(({ list, sums, uniform, result }) => [list, sums, uniform, result]),
			leases: [lease],
		});
	};
	const room = await hasRoom(device, () => {
		for (let i = 0; i < BATCHES; i++) slots.push(makeSlot());
	}).catch(() => false);
	if (!room) {
		close();
		return null;
	}
	return {
		slots,
		async sweep({ pipeline, pace, total, rows, uniforms, words, list, stopped, read, keep }) {
			const pacer = createPacer(device, pace, options.onDone);
			const most = Math.min(
				Math.floor((BATCH * SUM_ROWS) / rows),
				64 * device.limits.maxComputeWorkgroupsPerDimension,
				list ? BATCH : Number.POSITIVE_INFINITY,
			);
			const reads = slots.map(() => Promise.resolve(true));
			let last = reads[0]!;
			for (let first = 0, turn = 0; first < total; turn++) {
				const at = turn % BATCHES;
				const slot = slots[at]!;
				if (!(await reads[at]!) || stopped() || closed) return false;
				const count = Math.min(most, total - first, 64 * Math.ceil(pace.units / 64));
				const own = uniforms.slice();
				own.set(words(first, count), 41);
				device.queue.writeBuffer(slot.uniform, 0, own);
				if (list) device.queue.writeBuffer(slot.list, 0, list.subarray(first, first + count));
				const encoder = device.createCommandEncoder();
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, slot.group, [0]);
				pass.dispatchWorkgroups(Math.ceil(count / 64));
				pass.end();
				const size = count * rows * 16;
				if (keep) {
					keep(encoder, slot.sums, first, count);
					await pacer.submit(encoder.finish(), count);
					first += count;
					continue;
				}
				encoder.copyBufferToBuffer(slot.sums, 0, slot.result, 0, size);
				await pacer.submit(encoder.finish(), count);
				const from = first;
				const before = last;
				last = reads[at] = slot.result
					.mapAsync(MAP_READ, 0, size)
					.then(async () => {
						const sound = (await before) && !closed && !stopped();
						if (sound) read(from, count, new Float32Array(slot.result.getMappedRange(0, size)));
						if (!closed) slot.result.unmap();
						return sound;
					})
					// The device is gone, and what it had with it.
					.catch(() => false);
				first += count;
			}
			if (keep) await pacer.done();
			return (await last) && !stopped() && !closed;
		},
		close,
	};
}
