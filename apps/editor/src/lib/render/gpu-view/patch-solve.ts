/**
 * WS8 · the light that patches send each other, summed where its paths were traced: what
 * `solvePatches` does, with a sum for each patch brought here in place of every path.
 *
 * A path that the GPU cannot settle needs the CPU, and then `solvePatches` does all of it.
 */
import { FOLDED, groupsOf, PLACE } from './folding';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import {
	luminance,
	MORE_READINGS,
	PATCH_STREAMS,
	PATHS,
	READINGS,
	readingsWanted,
	solvedCausticOf,
	type SolvedCaustic,
} from '../g4/caustic-closure';
import type { GuideTargets } from '../transport/broad-guide';
import {
	hasRoom,
	MAP_READ,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from './device';
import { letGo } from './let-go';
import { pathsOf } from './patch-paths';
import { PATCH_LINKS } from './wgsl/caustic';
import { PATCH_PATH, PATCH_ROWS } from './wgsl/patches';

const OWNER = 'gpu-patch-light';
/** Bounces summed before somebody looks whether it has settled, and how often they may. */
const BOUNCES = 32;
const LOOKS = 4;
const SETTLED = 1e-5;

const WGSL = /* wgsl */ `
struct Uniforms { count: u32, first: u32, links: u32, _p: u32 }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> traced: array<vec4f>;
/** Light and what became of a reading, then what turns it into exitance. */
@group(0) @binding(2) var<storage, read_write> readings: array<vec4f>;
/** Row of each cell of the view in what daylight shows, and that light. */
@group(0) @binding(3) var<storage, read> rowOf: array<u32>;
@group(0) @binding(4) var<storage, read> shown: array<f32>;

@compute @workgroup_size(64) fn keepReading(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	var light = traced[${PATCH_ROWS}u * g.x];
	let more = traced[${PATCH_ROWS}u * g.x + 1u];
	if (more.y >= 0.) {
		let row = rowOf[u32(more.y)];
		if (row != 0xffffffffu) {
			light += vec4f(shown[3u * row], shown[3u * row + 1u], shown[3u * row + 2u], 0.);
		}
	}
	readings[2u * (u.first + g.x)] = light;
	readings[2u * (u.first + g.x) + 1u] = more;
}

/** Of each patch its first path and how many it has. */
@group(0) @binding(5) var<storage, read> spans: array<vec2u>;
/** Sum and squares, then how many landed, the factor, whether one is undecided and that it was summed. */
@group(0) @binding(6) var<storage, read_write> folded: array<vec4f>;

@compute @workgroup_size(64) fn fold(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	let span = spans[g.x];
	var sum = vec4f(0.);
	var info = vec4f(0.);
	for (var i = 0u; i < span.y; i++) {
		let at = select(2u, ${PATCH_ROWS}u, u.links == 1u) * (span.x + i);
		let light = traced[at];
		if (light.w == 0.) { info.z = 1.; }
		if (light.w == ${PATCH_PATH.covered}.) { continue; }
		if (light.w != ${PATCH_PATH.good}.) { info.z = 1.; }
		let factor = traced[at + 1u].x;
		if (factor > 0.) { info.y = factor; }
		let size = dot(light.xyz, vec3f(0.2126, 0.7152, 0.0722));
		sum += vec4f(light.xyz, size * size);
		info.x += 1.;
	}
	info.w = 1.;
	folded[2u * g.x] = sum;
	folded[2u * g.x + 1u] = info;
}

/** What each patch sends out by itself, and what a link of it counts for. */
@group(0) @binding(7) var<storage, read> own: array<vec4f>;
@group(0) @binding(8) var<storage, read> x: array<vec4f>;
@group(0) @binding(9) var<storage, read_write> next: array<vec4f>;

@compute @workgroup_size(64) fn bounce(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	let span = spans[g.x];
	var sum = vec3f(0.);
	for (var i = 0u; i < span.y; i++) {
		let at = ${PATCH_ROWS}u * (span.x + i);
		if (traced[at].w == ${PATCH_PATH.covered}.) { continue; }
		for (var l = 0u; l < min(${PATCH_LINKS}u, u32(traced[at + 1u].z)); l++) {
			let link = traced[at + 2u + l];
			sum += link.xyz * x[u32(link.w)].xyz;
		}
	}
	next[g.x] = vec4f(own[g.x].xyz + own[g.x].w * sum, 1.);
}
`;
const KERNELS = ['keepReading', 'fold', 'bounce'] as const;
type Kernel = (typeof KERNELS)[number];

/** Traces paths of the list, and has `take` say what to do with the rows of each part on the GPU. */
export type PatchTrace = (
	mode: 1 | 2,
	seed: number,
	list: Uint32Array,
	take: (encoder: Encoder, rows: GpuBuffer, first: number, count: number) => void,
) => Promise<boolean>;
type Encoder = ReturnType<GpuDevice['createCommandEncoder']>;

export type PatchLightInput = {
	readonly targets: GuideTargets;
	readonly scene: OpticalScene;
	readonly trace: PatchTrace;
	/** What daylight has the cells show, and the row there of each cell of the view. */
	readonly shown: { readonly values: GpuBuffer; readonly rowOf: Uint32Array } | null;
	/** Has the paths aim at patches of these powers. */
	readonly aim: (powers: Float64Array) => Promise<boolean>;
	readonly stopped: () => boolean;
};

export type PatchLightSolver = {
	/** `'undecided'` when the CPU has to finish some paths or there is no room; `null` when stopped. */
	solve(input: PatchLightInput): Promise<SolvedCaustic | 'undecided' | null>;
};

export async function createPatchLightSolver(
	device: GpuDevice,
	capacity: OpticalCapacity | undefined,
): Promise<PatchLightSolver> {
	const module = device.createShaderModule({ code: WGSL });
	const made = await Promise.all(
		KERNELS.map((entryPoint) =>
			device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
		),
	);
	const pipelines = Object.fromEntries(KERNELS.map((name, i) => [name, made[i]!])) as Record<
		Kernel,
		GpuPipeline
	>;

	return {
		async solve({ targets, scene, trace, shown, aim, stopped }) {
			const { count, areas } = targets;
			const buffers: GpuBuffer[] = [];
			const objects: unknown[] = [];
			const leases: CapacityLease[] = [];
			const most = device.limits.maxStorageBufferBindingSize;
			/** `null` without the room. */
			const make = async (
				size: number,
				usage = USAGE.storage | USAGE.from | USAGE.to,
			): Promise<GpuBuffer | null> => {
				const whole = Math.max(16, 4 * Math.ceil(size / 4));
				if (whole > most) return null;
				// What is read back is copied out of the buffer that it comes in.
				const cpu = usage & USAGE.read ? whole : 0;
				const lease = capacity?.reserve(OWNER, { gpu: whole, cpu }, 'job-scratch');
				if (capacity && !lease) return null;
				if (lease) leases.push(lease);
				let buffer: GpuBuffer | null = null;
				const ok = await hasRoom(device, () => {
					buffer = device.createBuffer({
						size: whole,
						usage,
						label: usage & USAGE.read ? `${OWNER}:read` : OWNER,
					});
					buffers.push(buffer);
				});
				return ok ? buffer : null;
			};
			const holding = async (data: Uint32Array | Float32Array) => {
				const buffer = await make(data.byteLength);
				if (buffer) device.queue.writeBuffer(buffer, 0, data);
				return buffer;
			};
			const run = (
				encoder: Encoder,
				kernel: Kernel,
				words: readonly [count: number, first: number, links: number],
				bound: Readonly<Record<number, GpuBuffer>>,
			) => {
				const uniform = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
				buffers.push(uniform);
				device.queue.writeBuffer(uniform, 0, Uint32Array.of(...words, 0));
				const group = device.createBindGroup({
					layout: pipelines[kernel].getBindGroupLayout(0),
					entries: Object.entries({ 0: uniform, ...bound }).map(([binding, buffer]) => ({
						binding: Number(binding),
						resource: { buffer },
					})),
				});
				objects.push(group);
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipelines[kernel]);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(...groupsOf(words[0], device));
				pass.end();
			};
			const bring = async (parts: readonly GpuBuffer[], size: number) => {
				const back = await make(size * parts.length, USAGE.read | USAGE.to);
				if (!back) return null;
				const encoder = device.createCommandEncoder();
				for (const [i, part] of parts.entries())
					encoder.copyBufferToBuffer(part, 0, back, i * size, size);
				device.queue.submit([encoder.finish()]);
				await back.mapAsync(MAP_READ, 0, size * parts.length);
				const out = new Float32Array(back.getMappedRange(0, size * parts.length).slice(0));
				back.unmap();
				return out;
			};
			/** Sums the paths of each patch of the list. */
			const folding = async (
				traced: GpuBuffer,
				patches: readonly (readonly [number, number])[],
				links: boolean,
			) => {
				const spans = new Uint32Array(2 * patches.length);
				for (let i = 0, at = 0; i < patches.length; i++) {
					spans.set([at, patches[i]![1]], 2 * i);
					at += patches[i]![1];
				}
				const [span, folded] = [await holding(spans), await make(32 * patches.length)];
				if (!span || !folded) return null;
				const encoder = device.createCommandEncoder();
				const bound = { 1: traced, 5: span, 6: folded };
				run(encoder, 'fold', [patches.length, 0, links ? 1 : 0], bound);
				device.queue.submit([encoder.finish()]);
				const sums = await bring([folded], 32 * patches.length);
				return sums && { sums, span };
			};

			try {
				const rowOf = await holding(shown?.rowOf ?? Uint32Array.of(0xffffffff));
				const values = shown?.values ?? (await holding(new Float32Array(4)));
				if (!rowOf || !values) return 'undecided';
				const own = new Float64Array(3 * count);
				const exposed = new Float64Array(count);
				const factors = new Float64Array(count);
				const read = async (seed: number, patches: readonly (readonly [number, number])[]) => {
					const list = pathsOf(patches);
					const readings = await make(32 * list.length);
					if (!readings) return 'undecided';
					const sound = await trace(1, seed, list, (encoder, rows, first, n) =>
						run(encoder, 'keepReading', [n, first, 0], {
							1: rows,
							2: readings,
							3: rowOf,
							4: values,
						}),
					);
					if (!sound) return null;
					return (await folding(readings, patches, false))?.sums ?? 'undecided';
				};
				const patches = Array.from({ length: count }, (_, i): [number, number] => [i, READINGS]);
				const first = await read(PATCH_STREAMS.read, patches);
				if (first === null || first === 'undecided') return first;
				const more: [number, number][] = [];
				const wants = new Map<number, number>();
				/** Notes what a patch sends out; false when a path of it is undecided. */
				const take = (patch: number, sums: Float32Array, at: number, of: number): boolean => {
					const seen = sums[at + 4]!;
					factors[patch] = sums[at + 5]! || factors[patch]!;
					exposed[patch] = seen / of;
					for (let c = 0; c < 3; c++)
						own[3 * patch + c] = (sums[at + c]! * factors[patch]!) / Math.max(1, seen);
					// A device that has failed leaves zeros.
					return sums[at + 6] === 0 && sums[at + 7] === 1;
				};
				for (let i = 0; i < count; i++) {
					const at = 8 * i;
					if (!take(i, first, at, READINGS)) return 'undecided';
					const wanted = readingsWanted(luminance(first, at), first[at + 3]!, first[at + 4]!);
					if (!wanted) continue;
					more.push([i, Math.min(MORE_READINGS, wanted)]);
					wants.set(i, wanted);
				}
				if (more.length) {
					const again = await read(PATCH_STREAMS.more, more);
					if (again === null || again === 'undecided') return again;
					for (const [k, [patch]] of more.entries())
						if (!take(patch, again, 8 * k, wants.get(patch)!)) return 'undecided';
				}
				const powerOf = (light: ArrayLike<number>, stride: number) =>
					Float64Array.from(
						{ length: count },
						(_, i) => exposed[i]! * areas[i]! * Math.max(0, luminance(light, stride * i)),
					);
				if (!(await aim(powerOf(own, 3)))) return null;

				const linked = Array.from({ length: count }, (_, i): [number, number] => [
					i,
					exposed[i] ? PATHS : 0,
				]);
				const list = pathsOf(linked);
				const rowBytes = 16 * PATCH_ROWS;
				const paths = await make(rowBytes * list.length);
				if (!paths) return 'undecided';
				const sound = await trace(2, PATCH_STREAMS.path, list, (encoder, rows, at, n) =>
					encoder.copyBufferToBuffer(rows, 0, paths, rowBytes * at, rowBytes * n),
				);
				if (!sound) return null;
				const folded = await folding(paths, linked, true);
				if (!folded) return 'undecided';
				const sent = new Float32Array(4 * count);
				for (let i = 0; i < count; i++) {
					const at = 8 * i;
					if (folded.sums[at + 6] !== 0 || folded.sums[at + 7] !== 1) return 'undecided';
					const scale = factors[i]! / Math.max(1, folded.sums[at + 4]!);
					for (let c = 0; c < 3; c++)
						sent[4 * i + c] = own[3 * i + c]! + scale * folded.sums[at + c]!;
					sent[4 * i + 3] = scale / Math.PI;
				}
				const start = await holding(sent);
				const ends = [await holding(sent), await holding(sent)];
				if (!start || !ends[0] || !ends[1]) return 'undecided';
				for (let look = 0; look < LOOKS; look++) {
					const encoder = device.createCommandEncoder();
					for (let k = 0; k < BOUNCES; k++)
						run(encoder, 'bounce', [count, 0, 1], {
							1: paths,
							5: folded.span,
							7: start,
							8: ends[k % 2]!,
							9: ends[(k + 1) % 2]!,
						});
					device.queue.submit([encoder.finish()]);
					const both = await bring([ends[0], ends[1]], 16 * count);
					if (!both) return 'undecided';
					if (stopped()) return null;
					// Neither end was written by a device that has failed.
					if (both[3] !== 1 || both[4 * count + 3] !== 1) return 'undecided';
					let change = 0;
					let size = 0;
					const x = new Float64Array(3 * count);
					for (let i = 0; i < count; i++)
						for (let c = 0; c < 3; c++) {
							const value = (x[3 * i + c] = both[4 * i + c]!);
							change += areas[i]! * Math.abs(value - both[4 * (count + i) + c]!);
							size += areas[i]! * Math.abs(value);
						}
					if (!Number.isFinite(size)) return 'undecided';
					if (change <= SETTLED * size) return solvedCausticOf(targets, x, powerOf(x, 3), scene);
				}
				return 'undecided';
			} finally {
				void letGo(device, { buffers, objects, leases });
			}
		},
	};
}
