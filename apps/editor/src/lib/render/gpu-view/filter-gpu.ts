/** WS8 · runs the average over neighbours (`transport/bounce-filter.ts`) on the GPU. */
import type { OpticalCapacity } from '../optics/capacity';
import { BOUNCE_KERNEL, type BounceFilter } from '../transport/bounce-filter';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	releaseGpuObject,
	USAGE,
	type GpuDevice,
	type GpuPipeline,
} from './device';
import { FILTER_WGSL } from './wgsl/filter';

const PROGRAMS = ['place', 'spread', 'level', 'settle'] as const;
type Program = (typeof PROGRAMS)[number];
const OWNER = 'gpu-view-filter';
const GROUP = 64;

export type GpuFilter = {
	/** What `correctionSteps` gives, or `null` when the CPU has to work it out. */
	average(filter: BounceFilter): Promise<Float32Array | null>;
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

	return {
		async average(filter) {
			const { width, height, lights } = filter;
			const { first, next, owner, sums, count } = filter.chains();
			const channels = 3 * lights;
			const pixels = width * height;
			if (count === 0) return new Float32Array(pixels * channels);
			const stride = BOUNCE_KERNEL.light + channels;
			const values = 4 * Math.max(count * (3 + channels), pixels * channels);
			const result = 4 * pixels * channels;
			const sizes = [
				16 * count,
				4 * pixels,
				4 * count * stride,
				32 * count,
				values,
				values,
				result,
			];
			const { limits } = device;
			if (Math.max(...sizes) > limits.maxStorageBufferBindingSize) return null;
			if (Math.max(count, pixels) > GROUP * limits.maxComputeWorkgroupsPerDimension) return null;
			const gpu = sizes.reduce((sum, size) => sum + size, 0);
			const lease = capacity?.reserve(OWNER, { gpu, cpu: 0 }, 'job-scratch') ?? null;
			if (capacity && !lease) return null;
			const { storage, to, from, read, uniform } = USAGE;
			const parts: ReturnType<typeof device.createBuffer>[] = [];
			const transientGroups: unknown[] = [];
			const buffer = (size: number, usage: number, label?: string) => {
				const part = device.createBuffer({ size, usage, ...(label ? { label } : {}) });
				parts.push(part);
				return part;
			};
			try {
				const room = await hasRoom(device, () => {
					for (const size of sizes.slice(0, 6)) buffer(size, storage | to | from);
					buffer(result, read | to, 'gpu-filter:denoise-readback');
				});
				if (!room) return null;
				const [chainAt, firstAt, sumsAt, shapeAt, oneAt, twoAt, answer] = parts;
				const chain = new Int32Array(count * 4);
				for (let pixel = 0; pixel < pixels; pixel++)
					for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) {
						chain[4 * layer] = next[layer]!;
						chain[4 * layer + 1] = owner[layer]!;
						chain[4 * layer + 2] = pixel;
					}
				// The weights and lights, which the levels average.
				const start = new Float32Array(count * (3 + channels));
				for (let layer = 0; layer < count; layer++)
					for (let c = 0; c < 3 + channels; c++)
						start[layer * (3 + channels) + c] = sums[layer * stride + 8 + c]!;
				device.queue.writeBuffer(chainAt!, 0, chain);
				device.queue.writeBuffer(firstAt!, 0, first);
				device.queue.writeBuffer(sumsAt!, 0, sums, 0, count * stride);
				device.queue.writeBuffer(oneAt!, 0, start);
				const run = (name: Program, items: number, gap: number, flipped: boolean) => {
					const size = buffer(32, uniform | to);
					device.queue.writeBuffer(size, 0, Uint32Array.of(width, height, count, channels, gap));
					const [before, after] = flipped ? [twoAt, oneAt] : [oneAt, twoAt];
					const encoder = device.createCommandEncoder();
					const pass = encoder.beginComputePass();
					pass.setPipeline(programs[name]);
					const group = device.createBindGroup({
						layout,
						entries: [size, chainAt, firstAt, sumsAt, shapeAt, before, after].map(
							(part, binding) => ({ binding, resource: { buffer: part } }),
						),
					});
					transientGroups.push(group);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(Math.ceil(items / GROUP));
					pass.end();
					return encoder;
				};
				const { levels } = BOUNCE_KERNEL;
				device.queue.submit([
					run('place', count, 0, false).finish(),
					run('spread', count, 0, false).finish(),
				]);
				for (let k = 0; k < levels; k++) {
					device.queue.submit([run('level', count, 1 << k, k % 2 === 1).finish()]);
					await device.queue.onSubmittedWorkDone();
				}
				const flipped = levels % 2 === 1;
				const last = run('settle', pixels, 0, flipped);
				last.copyBufferToBuffer(flipped ? oneAt! : twoAt!, 0, answer!, 0, result);
				device.queue.submit([last.finish()]);
				await answer!.mapAsync(MAP_READ, 0, result);
				return new Float32Array(answer!.getMappedRange(0, result).slice(0));
			} catch {
				return null;
			} finally {
				for (const group of transientGroups) releaseGpuObject(device, group);
				for (const part of parts) part.destroy();
				lease?.release();
			}
		},
	};
}
