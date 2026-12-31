/**
 * WS8 · sorts the pixels of a view where their probes were traced: nearly every pixel is owned at all
 * its points or at none, so only the probes of the others are brought here.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { hasRoom, MAP_READ, USAGE, type GpuBuffer, type GpuDevice } from './device';
import { letGo } from './let-go';
import { PROBE, PROBE_ROWS } from './wgsl/probes';

const OWNER = 'gpu-probe-classes';
/** Two bits a pixel: nothing of ours, all of it, all of it by its caustic light alone, or some of it. */
export const PIXEL = { none: 0, whole: 1, caustic: 2, mixed: 3 } as const;
/** What a surface is to a tile; `probes-reader.ts` has the same rules. */
export const KIND = { surface: 1, ordinary: 2, caustic: 4 } as const;
/** Words of a mixed pixel: which it is, then its probes. */
export const MIXED_WORDS = 4 + 4 * PROBE_ROWS;
/** One pixel in this many may be mixed. */
const MIXED_SHARE = 4;
const PIXELS_PER_WORD = 16;

const WGSL = /* wgsl */ `
struct Uniforms { count: u32, first: u32, from_: u32, room: u32 }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> probes: array<vec4f>;
@group(0) @binding(2) var<storage, read> kinds: array<u32>;
/** Mixed pixels, uncertain pixels, all pixels that were seen, then the classes. */
@group(0) @binding(3) var<storage, read_write> classes: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> mixed: array<vec4f>;

@compute @workgroup_size(64) fn classify(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= u.count) { return; }
	atomicAdd(&classes[2u], 1u);
	let at = ${PROBE_ROWS}u * g.x;
	var all = ${KIND.surface | KIND.ordinary | KIND.caustic}u;
	var any = 0u;
	for (var k = 0u; k < ${PROBE_ROWS}u; k++) {
		let probe = probes[at + k];
		if (probe.x != ${PROBE.nothing}. && probe.x != ${PROBE.surface}.) {
			atomicAdd(&classes[1u], 1u);
			return;
		}
		if (k < u.from_) { continue; }
		var kind = 0u;
		if (probe.x == ${PROBE.surface}.) {
			kind = kinds[u32(probe.y)] | select(0u, ${KIND.caustic}u, probe.z != 0.);
		}
		all &= kind;
		any |= kind;
	}
	if ((any & ${KIND.ordinary | KIND.caustic}u) == 0u) { return; }
	let ordinary = (any & ${KIND.ordinary}u) != 0u;
	var class_ = ${PIXEL.mixed}u;
	if ((all & ${KIND.ordinary}u) != 0u) { class_ = ${PIXEL.whole}u; }
	else if ((all & ${KIND.caustic}u) != 0u && !ordinary) { class_ = ${PIXEL.caustic}u; }
	let pixel = u.first + g.x;
	atomicOr(&classes[3u + pixel / ${PIXELS_PER_WORD}u], class_ << (2u * (pixel % ${PIXELS_PER_WORD}u)));
	if (class_ != ${PIXEL.mixed}u) { return; }
	let row = atomicAdd(&classes[0u], 1u);
	if (row >= u.room) { return; }
	let to = ${1 + PROBE_ROWS}u * row;
	mixed[to] = vec4f(f32(pixel), 0., 0., 0.);
	for (var k = 0u; k < ${PROBE_ROWS}u; k++) { mixed[to + 1u + k] = probes[at + k]; }
}
`;

type Encoder = ReturnType<GpuDevice['createCommandEncoder']>;
export type PixelClasses = {
	/** Whether the GPU could not say what some pixel looks at. */
	readonly uncertain: boolean;
	/** The class of a pixel, one of `PIXEL`. */
	of(pixel: number): number;
	/** `MIXED_WORDS` for each mixed pixel, in the order of the pixels. */
	readonly mixed: Float32Array;
};
export type ProbeSorter = {
	/** `null` when there is no room for it, or more pixels were mixed than it holds. */
	sort(input: {
		readonly total: number;
		/** What each surface is, one of `KIND` or more. */
		readonly kinds: Uint32Array;
		/** The first probe that counts. */
		readonly from: number;
		/** Traces all pixels and has `take` see the rows of each part; false when it was stopped. */
		readonly trace: (
			take: (encoder: Encoder, rows: GpuBuffer, first: number, count: number) => void,
		) => Promise<boolean>;
	}): Promise<PixelClasses | null>;
};

export async function createProbeSorter(
	device: GpuDevice,
	capacity: OpticalCapacity | undefined,
): Promise<ProbeSorter> {
	const pipeline = await device.createComputePipelineAsync({
		layout: 'auto',
		compute: { module: device.createShaderModule({ code: WGSL }), entryPoint: 'classify' },
	});
	return {
		async sort({ total, kinds, from, trace }) {
			const room = Math.ceil(total / MIXED_SHARE);
			const mixedBytes = 4 * MIXED_WORDS * room;
			const classBytes = 4 * (3 + Math.ceil(total / PIXELS_PER_WORD));
			const kindBytes = Math.max(16, kinds.byteLength);
			const bytes = 2 * (mixedBytes + classBytes) + kindBytes;
			const lease: CapacityLease | null =
				capacity?.reserve(OWNER, { gpu: bytes, cpu: mixedBytes + classBytes }, 'job-scratch') ??
				null;
			if (capacity && !lease) return null;
			const buffers: GpuBuffer[] = [];
			const objects: unknown[] = [];
			const make = (size: number, usage: number) => {
				const buffer = device.createBuffer({
					size,
					usage,
					label: usage & USAGE.read ? `${OWNER}:read` : OWNER,
				});
				buffers.push(buffer);
				return buffer;
			};
			const bring = async (part: GpuBuffer, back: GpuBuffer, size: number) => {
				const encoder = device.createCommandEncoder();
				encoder.copyBufferToBuffer(part, 0, back, 0, size);
				device.queue.submit([encoder.finish()]);
				await back.mapAsync(MAP_READ, 0, size);
				const out = back.getMappedRange(0, size).slice(0);
				back.unmap();
				return out;
			};
			try {
				let made: readonly GpuBuffer[] = [];
				const ok = await hasRoom(device, () => {
					const kept = USAGE.storage | USAGE.from;
					made = [
						make(kindBytes, USAGE.storage | USAGE.to),
						make(classBytes, kept),
						make(mixedBytes, kept),
						make(classBytes, USAGE.read | USAGE.to),
						make(mixedBytes, USAGE.read | USAGE.to),
					];
				});
				if (!ok) return null;
				const [kindOf, classes, mixed, classesHere, mixedHere] = made;
				device.queue.writeBuffer(kindOf!, 0, kinds);
				const sound = await trace((encoder, rows, first, count) => {
					const uniform = make(16, USAGE.uniform | USAGE.to);
					device.queue.writeBuffer(uniform, 0, Uint32Array.of(count, first, from, room));
					const group = device.createBindGroup({
						layout: pipeline.getBindGroupLayout(0),
						entries: [uniform, rows, kindOf!, classes!, mixed!].map((buffer, binding) => ({
							binding,
							resource: { buffer },
						})),
					});
					objects.push(group);
					const pass = encoder.beginComputePass();
					pass.setPipeline(pipeline);
					pass.setBindGroup(0, group);
					pass.dispatchWorkgroups(Math.ceil(count / 64));
					pass.end();
				});
				if (!sound) return null;
				const words = new Uint32Array(await bring(classes!, classesHere!, classBytes));
				const [found, uncertain, seen] = words as unknown as [number, number, number];
				if (found > room) return null;
				const rows = found
					? new Float32Array(await bring(mixed!, mixedHere!, 4 * MIXED_WORDS * found))
					: new Float32Array(0);
				const order = Array.from({ length: found }, (_, i) => i).sort(
					(a, b) => rows[a * MIXED_WORDS]! - rows[b * MIXED_WORDS]!,
				);
				const inOrder = new Float32Array(rows.length);
				for (const [i, row] of order.entries())
					inOrder.set(rows.subarray(row * MIXED_WORDS, (row + 1) * MIXED_WORDS), i * MIXED_WORDS);
				return {
					// A device that has failed leaves zeros, which say nothing about any pixel.
					uncertain: uncertain > 0 || seen !== total,
					of: (pixel) =>
						(words[3 + Math.floor(pixel / PIXELS_PER_WORD)]! >>> (2 * (pixel % PIXELS_PER_WORD))) &
						3,
					mixed: inOrder,
				};
			} catch {
				return null;
			} finally {
				void letGo(device, { objects, buffers, leases: [lease] });
			}
		},
	};
}
