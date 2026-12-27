/** WS8 · runs the average over neighbours (`transport/bounce-filter.ts`) on the GPU. */
import type { OpticalCapacity } from '../optics/capacity';
import { BOUNCE_KERNEL, type BounceFilter } from '../transport/bounce-filter';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuEncoder,
	type GpuPipeline,
} from './device';
import { letGo } from './let-go';
import { FILTER_WGSL } from './wgsl/filter';

const PROGRAMS = ['begin', 'place', 'spread', 'level', 'settle'] as const;
type Program = (typeof PROGRAMS)[number];
const OWNER = 'gpu-view-filter';
const GROUP = 64;
/** Submissions that may wait on the GPU. */
const AHEAD = 2;

/** Layers of a tile that are on the GPU: a first one for each pixel, the next of each, and sums. */
export type LayersHere = {
	readonly width: number;
	readonly height: number;
	readonly lights: number;
	readonly first: GpuBuffer;
	readonly chain: GpuBuffer;
	readonly sums: GpuBuffer;
	readonly count: number;
};
export type GpuFilter = {
	/** What `correctionSteps` gives, or `null` when the CPU has to work it out. */
	average(filter: BounceFilter): Promise<Float32Array | null>;
	/** The same of sums that are here: `take` says what becomes of it. False without the room. */
	averageHere(
		layers: LayersHere,
		take: (encoder: GpuEncoder, averaged: GpuBuffer) => void,
	): Promise<boolean>;
};

export async function createGpuFilter(
	device: GpuDevice,
	capacity: OpticalCapacity | undefined,
): Promise<GpuFilter> {
	const module = device.createShaderModule({ code: FILTER_WGSL });
	const layout = device.createBindGroupLayout({
		entries: [
			{ binding: 0, visibility: COMPUTE, buffer: { type: 'uniform' } },
			...[1, 2, 3, 5].map((binding) => ({
				binding,
				visibility: COMPUTE,
				buffer: { type: 'read-only-storage' },
			})),
			...[4, 6].map((binding) => ({
				binding,
				visibility: COMPUTE,
				buffer: { type: 'storage' },
			})),
		],
	});
	const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
	const made = await Promise.all(
		PROGRAMS.map((entryPoint) =>
			device.createComputePipelineAsync({
				layout: pipelineLayout,
				compute: { module, entryPoint },
			}),
		),
	);
	const programs = Object.fromEntries(PROGRAMS.map((name, i) => [name, made[i]!])) as Record<
		Program,
		GpuPipeline
	>;

	const averageHere: GpuFilter['averageHere'] = async (layers, take) => {
		const { width, height, lights, first, chain, sums, count } = layers;
		const channels = 3 * lights;
		const pixels = width * height;
		if (count === 0) return true;
		const values = 4 * Math.max(count * (3 + channels), pixels * channels);
		const sizes = [32 * count, values, values];
		const { limits } = device;
		if (Math.max(...sizes) > limits.maxStorageBufferBindingSize) return false;
		if (Math.max(count, pixels) > GROUP * limits.maxComputeWorkgroupsPerDimension) return false;
		const gpu = sizes.reduce((sum, size) => sum + size, 0);
		const lease = capacity?.reserve(OWNER, { gpu, cpu: 0 }, 'job-scratch') ?? null;
		if (capacity && !lease) return false;
		const { storage, to, from, uniform } = USAGE;
		const parts: GpuBuffer[] = [];
		const groups: unknown[] = [];
		try {
			const room = await hasRoom(device, () => {
				for (const size of sizes)
					parts.push(device.createBuffer({ size, usage: storage | to | from }));
			});
			if (!room) return false;
			const [shape, one, two] = parts as [GpuBuffer, GpuBuffer, GpuBuffer];
			const run = (
				encoder: GpuEncoder,
				name: Program,
				items: number,
				gap: number,
				flipped: boolean,
			) => {
				const size = device.createBuffer({ size: 32, usage: uniform | to });
				parts.push(size);
				device.queue.writeBuffer(size, 0, Uint32Array.of(width, height, count, channels, gap));
				const [before, after] = flipped ? [two, one] : [one, two];
				const pass = encoder.beginComputePass();
				pass.setPipeline(programs[name]);
				const group = device.createBindGroup({
					layout,
					entries: [size, chain, first, sums, shape, before, after].map((part, binding) => ({
						binding,
						resource: { buffer: part },
					})),
				});
				groups.push(group);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(items / GROUP));
				pass.end();
			};
			const waiting: Promise<void>[] = [];
			const submit = async (encoder: GpuEncoder) => {
				device.queue.submit([encoder.finish()]);
				waiting.push(device.queue.onSubmittedWorkDone());
				while (waiting.length >= AHEAD) await waiting.shift();
			};
			const { levels } = BOUNCE_KERNEL;
			const start = device.createCommandEncoder();
			run(start, 'begin', count, 0, true);
			run(start, 'place', count, 0, false);
			run(start, 'spread', count, 0, false);
			await submit(start);
			for (let k = 0; k < levels; k++) {
				const encoder = device.createCommandEncoder();
				run(encoder, 'level', count, 1 << k, k % 2 === 1);
				await submit(encoder);
			}
			const flipped = levels % 2 === 1;
			const last = device.createCommandEncoder();
			run(last, 'settle', pixels, 0, flipped);
			take(last, flipped ? one : two);
			device.queue.submit([last.finish()]);
			await Promise.all(waiting);
			return true;
		} catch {
			return false;
		} finally {
			void letGo(device, { objects: groups, buffers: parts, leases: [lease] });
		}
	};

	return {
		averageHere,
		async average(filter) {
			const { width, height, lights } = filter;
			const { first, next, owner, sums, count } = filter.chains();
			const pixels = width * height;
			const result = 12 * lights * pixels;
			if (count === 0) return new Float32Array(result / 4);
			const stride = BOUNCE_KERNEL.light + 3 * lights;
			const sizes = [16 * count, 4 * pixels, 4 * count * stride];
			if (Math.max(...sizes) > device.limits.maxStorageBufferBindingSize) return null;
			const gpu = sizes.reduce((sum, size) => sum + size, result);
			const cpu = result + 16 * count;
			const lease = capacity?.reserve(OWNER, { gpu, cpu }, 'job-scratch') ?? null;
			if (capacity && !lease) return null;
			const parts: GpuBuffer[] = [];
			try {
				const { storage, to, from, read } = USAGE;
				const room = await hasRoom(device, () => {
					for (const size of sizes)
						parts.push(device.createBuffer({ size, usage: storage | to | from }));
					const label = 'gpu-filter:denoise-readback';
					parts.push(device.createBuffer({ size: result, usage: read | to, label }));
				});
				if (!room) return null;
				const [chainAt, firstAt, sumsAt, answer] = parts as [
					GpuBuffer,
					GpuBuffer,
					GpuBuffer,
					GpuBuffer,
				];
				const chain = new Int32Array(count * 4);
				for (let pixel = 0; pixel < pixels; pixel++)
					for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) {
						chain[4 * layer] = next[layer]!;
						chain[4 * layer + 1] = owner[layer]!;
						chain[4 * layer + 2] = pixel;
					}
				device.queue.writeBuffer(chainAt, 0, chain);
				device.queue.writeBuffer(firstAt, 0, first);
				device.queue.writeBuffer(sumsAt, 0, sums, 0, count * stride);
				const here = { width, height, lights, first: firstAt, chain: chainAt, sums: sumsAt, count };
				const sound = await averageHere(here, (encoder, averaged) =>
					encoder.copyBufferToBuffer(averaged, 0, answer, 0, result),
				);
				if (!sound) return null;
				await answer.mapAsync(MAP_READ, 0, result);
				return new Float32Array(answer.getMappedRange(0, result).slice(0));
			} catch {
				return null;
			} finally {
				void letGo(device, { buffers: parts, leases: [lease] });
			}
		},
	};
}
