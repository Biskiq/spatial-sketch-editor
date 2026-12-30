/**
 * WS8 · the light of the first broad bounce, kept on the GPU for each surface that a pixel sees, and
 * averaged there over neighbours: `transport/bounce-filter.ts` for a tile whose sums are never read.
 */
import { FOLDED, groupsOf, PLACE } from './folding';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { BOUNCE_KERNEL, type BounceLayers } from '../transport/bounce-filter';
import type { TileBlock } from '../transport/tile-block';
import { BATCH } from './batches';
import {
	hasRoom,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuEncoder,
	type GpuPipeline,
} from './device';
import type { GpuFilter } from './filter-gpu';
import { letGo } from './let-go';
import type { PackedEntry } from './scene-pack';
import { surfaceNames } from './sums-reader';
import { SOUND_WGSL, SUM_ROWS, SUMS } from './wgsl/sums';

const OWNER = 'gpu-bounce-layers';
/** Layers of a pixel, on average, that there is room for at first. */
const LAYERS = 1.4;
/** Layers that one batch may add. */
const MOST_ADDED = SUMS.surfaces * BATCH;

const WGSL = /* wgsl */ `
struct Uniforms { count: u32, samples: u32, first: u32, rows: u32, names: u32, grouped: u32, known: u32, capacity: u32 }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> pixels: array<u32>;
@group(0) @binding(2) var<storage, read> batch: array<vec4f>;
/** For each surface the number of its name, then a bit for each pixel that only caustic light brings in. */
@group(0) @binding(3) var<storage, read> names: array<u32>;
@group(0) @binding(4) var<storage, read_write> made: atomic<u32>;
@group(0) @binding(5) var<storage, read_write> firstOf: array<i32>;
/** Next layer of the pixel, surface, pixel. */
@group(0) @binding(6) var<storage, read_write> chain: array<vec4i>;
@group(0) @binding(7) var<storage, read_write> sums: array<f32>;
${SOUND_WGSL}

fn layerOf(pixel: u32, owner: i32) -> u32 {
	for (var o = firstOf[pixel]; o >= 0; o = chain[o].x) {
		if (chain[o].y == owner) { return u32(o); }
	}
	let own = atomicAdd(&made, 1u);
	if (own >= u.capacity) { return own; }
	chain[own] = vec4i(firstOf[pixel], owner, i32(pixel), 0);
	firstOf[pixel] = i32(own);
	return own;
}
fn add3(at: u32, value: vec3f) {
	for (var c = 0u; c < 3u; c++) { sums[at + c] += value[c]; }
}

@compute @workgroup_size(64) fn addLayers(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	let at = ${SUM_ROWS}u * g.x;
	if (u.known == 0u && !sound(at, u.samples)) { return; }
	let pixel = pixels[g.x];
	let stride = ${BOUNCE_KERNEL.light}u + 3u * (u.rows - 3u);
	for (var s = 0u; s < ${SUMS.surfaces}u; s++) {
		let row = at + u.first + s * u.rows;
		let held = u32(batch[row].w);
		if (held == 0u) { return; }
		var owner = held - 1u;
		if (u.known == 0u) {
			owner = names[owner];
			if (u.grouped == 1u && ((names[u.names + (pixel >> 5u)] >> (pixel & 31u)) & 1u) == 1u) { owner += u.names; }
		}
		let layer = layerOf(pixel, i32(owner));
		if (layer >= u.capacity) { return; }
		let to = layer * stride;
		add3(to, batch[row].xyz);
		add3(to + 3u, batch[row + 1u].xyz);
		sums[to + 6u] += batch[row + 1u].w;
		sums[to + 7u] += batch[row + 2u].w;
		add3(to + 8u, batch[row + 2u].xyz);
		for (var l = 3u; l < u.rows; l++) { add3(to + ${BOUNCE_KERNEL.light}u + 3u * (l - 3u), batch[row + l].xyz); }
	}
}

/** What the average adds to a pixel: here all of its lights together. */
@group(0) @binding(8) var<storage, read> averaged: array<f32>;
@group(0) @binding(9) var<storage, read_write> correction: array<vec4f>;
@compute @workgroup_size(64) fn correct(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	for (var c = 0u; c < u.rows; c++) { correction[g.x][c % 3u] += averaged[g.x * u.rows + c]; }
}
`;

type Programs = { readonly addLayers: GpuPipeline; readonly correct: GpuPipeline };
const COMPILED = new WeakMap<GpuDevice, Promise<Programs>>();
function programsOf(device: GpuDevice): Promise<Programs> {
	let made = COMPILED.get(device);
	if (!made) {
		const module = device.createShaderModule({ code: WGSL });
		const compile = (entryPoint: string) =>
			device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
		made = Promise.all([compile('addLayers'), compile('correct')]).then(([addLayers, correct]) => ({
			addLayers,
			correct,
		}));
		COMPILED.set(device, made);
	}
	return made;
}

export type GpuBounceLayers = {
	/** `Σ` that the average adds to the light of each pixel, as of the last `average`. */
	readonly correction: GpuBuffer;
	/** Pixels that only caustic light brings in share with one another alone. */
	setOnly(only: ReadonlySet<number>): void;
	/** Adds a batch, and writes how many layers there are to two words at `at`. */
	add(
		encoder: GpuEncoder,
		batch: { pixels: GpuBuffer; sums: GpuBuffer; count: number; samples: number },
		into: GpuBuffer,
		at: number,
	): void;
	/** Those two words. Makes room for the next batch. */
	counted(words: ArrayLike<number>): Promise<void>;
	/** Adds what the CPU traced. */
	addBlock(block: TileBlock): Promise<boolean>;
	average(): Promise<boolean>;
	/** Keeps only `correction`. */
	rest(): void;
	dispose(): void;
};

type Kind = {
	readonly lights: number;
	readonly head: number;
	readonly rows: number;
	readonly made: GpuBuffer;
	readonly first: GpuBuffer;
	chain: GpuBuffer;
	sums: GpuBuffer;
	lease: CapacityLease | null;
	capacity: number;
	count: number;
};

/** `null` when there is no room. */
export async function openBounceLayers(input: {
	readonly device: GpuDevice;
	readonly filter: GpuFilter;
	readonly entries: readonly PackedEntry[];
	readonly width: number;
	readonly height: number;
	readonly caustic: boolean;
	readonly capacity: OpticalCapacity | undefined;
}): Promise<GpuBounceLayers | null> {
	const { device, filter, entries, width, height, caustic, capacity } = input;
	const programs = await programsOf(device).catch(() => null);
	if (!programs) return null;
	const pixels = width * height;
	const storage = USAGE.storage | USAGE.from | USAGE.to;
	const { plain, caustic: causticNames } = surfaceNames(entries);
	const numbers = new Map<string, number>();
	const numberOf = Uint32Array.from(plain, (name, i) => {
		if (!numbers.has(name)) numbers.set(name, i);
		return numbers.get(name)!;
	});
	/** As the CPU calls them: `1#` for a pixel that only caustic light brings in. */
	for (const [name, i] of [...numbers]) numbers.set(`1#${name}`, i + plain.length);
	for (const [i, name] of causticNames.entries()) numbers.set(name, numberOf[i]!);
	let unknown = 2 * plain.length;

	const fixed: GpuBuffer[] = [];
	const bitWords = Math.ceil(pixels / 32);
	const kindsOf = caustic ? 2 : 1;
	const fixedBytes = 4 * (plain.length + bitWords) + 16 * pixels + kindsOf * (16 + 4 * pixels);
	const lease = capacity?.reserve(OWNER, { gpu: fixedBytes, cpu: 0 }, 'job-scratch') ?? null;
	if (capacity && !lease) return null;
	let failed = false;
	let gone = false;
	const kinds: Kind[] = [];

	const strideOf = (lights: number) => BOUNCE_KERNEL.light + 3 * lights;
	/** Room for so many layers, or `null`. */
	const roomFor = async (lights: number, layers: number) => {
		const sizes = [16 * layers, 4 * layers * strideOf(lights)];
		if (Math.max(...sizes) > device.limits.maxStorageBufferBindingSize) return null;
		const held =
			capacity?.reserve(OWNER, { gpu: sizes[0]! + sizes[1]!, cpu: 0 }, 'job-scratch') ?? null;
		if (capacity && !held) return null;
		const buffers: GpuBuffer[] = [];
		const ok = await hasRoom(device, () => {
			for (const size of sizes) buffers.push(device.createBuffer({ size, usage: storage }));
		}).catch(() => false);
		if (ok) return { chain: buffers[0]!, sums: buffers[1]!, lease: held, capacity: layers };
		void letGo(device, { buffers, leases: [held] });
		return null;
	};
	const restKinds = () => {
		for (const kind of kinds.splice(0))
			void letGo(device, {
				buffers: [kind.made, kind.first, kind.chain, kind.sums],
				leases: [kind.lease],
			});
	};
	const dispose = () => {
		if (gone) return;
		gone = true;
		restKinds();
		void letGo(device, { buffers: fixed, leases: [lease] });
	};

	const small: GpuBuffer[] = [];
	const ok = await hasRoom(device, () => {
		const make = (size: number) => device.createBuffer({ size, usage: storage });
		fixed.push(make(Math.max(16, 4 * (plain.length + bitWords))), make(16 * pixels));
		for (let k = 0; k < kindsOf; k++) small.push(make(16), make(4 * pixels));
	}).catch(() => false);
	const [names, correction] = fixed as [GpuBuffer, GpuBuffer];
	for (let k = 0; ok && k < kindsOf; k++) {
		const lights = k + 1;
		const room = await roomFor(lights, Math.ceil(LAYERS * pixels) + MOST_ADDED);
		if (!room) break;
		kinds.push({
			lights,
			head: k === 0 ? SUMS.head : SUMS.head + SUMS.surfaces * SUMS.ordinary,
			rows: k === 0 ? SUMS.ordinary : SUMS.caustic,
			made: small[2 * k]!,
			first: small[2 * k + 1]!,
			count: 0,
			...room,
		});
	}
	if (kinds.length < kindsOf) {
		fixed.push(...small.slice(2 * kinds.length));
		dispose();
		return null;
	}
	device.queue.writeBuffer(names, 0, numberOf);
	const none = new Int32Array(pixels).fill(-1);
	for (const { first } of kinds) device.queue.writeBuffer(first, 0, none);

	/** One dispatch, whose uniform and group end with the submission that it is part of. */
	const run = (
		encoder: GpuEncoder,
		program: keyof Programs,
		words: readonly number[],
		bound: Readonly<Record<number, GpuBuffer>>,
	) => {
		const uniform = device.createBuffer({ size: 32, usage: USAGE.uniform | USAGE.to });
		device.queue.writeBuffer(uniform, 0, Uint32Array.from(words));
		const group = device.createBindGroup({
			layout: programs[program].getBindGroupLayout(0),
			entries: Object.entries({ 0: uniform, ...bound }).map(([binding, buffer]) => ({
				binding: Number(binding),
				resource: { buffer },
			})),
		});
		const pass = encoder.beginComputePass();
		pass.setPipeline(programs[program]);
		pass.setBindGroup(0, group);
		pass.dispatchWorkgroups(...groupsOf(words[0]!, device));
		pass.end();
		return { buffers: [uniform], objects: [group] };
	};
	const addTo = (
		encoder: GpuEncoder,
		kind: Kind,
		batch: { pixels: GpuBuffer; sums: GpuBuffer; count: number; samples: number },
		known: boolean,
	) =>
		run(
			encoder,
			'addLayers',
			[
				batch.count,
				batch.samples,
				kind.head,
				kind.rows,
				plain.length,
				kind.lights === 1 ? 1 : 0,
				known ? 1 : 0,
				kind.capacity,
			],
			{
				1: batch.pixels,
				2: batch.sums,
				3: names,
				4: kind.made,
				5: kind.first,
				6: kind.chain,
				7: kind.sums,
			},
		);
	const spent: { buffers: GpuBuffer[]; objects: unknown[] } = { buffers: [], objects: [] };
	const spend = (used: { buffers: GpuBuffer[]; objects: unknown[] }) => {
		spent.buffers.push(...used.buffers);
		spent.objects.push(...used.objects);
	};
	const clean = () =>
		void letGo(device, { buffers: spent.buffers.splice(0), objects: spent.objects.splice(0) });

	const counted = async (words: ArrayLike<number>) => {
		clean();
		for (const [k, kind] of kinds.entries()) {
			kind.count = words[k]!;
			if (kind.count > kind.capacity) failed = true;
			if (failed || kind.count + MOST_ADDED <= kind.capacity) continue;
			const room = await roomFor(
				kind.lights,
				Math.max(kind.count + MOST_ADDED, Math.ceil(1.5 * kind.capacity)),
			);
			if (!room || gone || !kinds.includes(kind)) {
				failed = true;
				if (room) void letGo(device, { buffers: [room.chain, room.sums], leases: [room.lease] });
				return;
			}
			const encoder = device.createCommandEncoder();
			const { chain, sums, lease: held } = kind;
			encoder.copyBufferToBuffer(chain, 0, room.chain, 0, 16 * kind.count);
			const size = 4 * strideOf(kind.lights) * kind.count;
			encoder.copyBufferToBuffer(sums, 0, room.sums, 0, size);
			device.queue.submit([encoder.finish()]);
			Object.assign(kind, room);
			void letGo(device, { buffers: [chain, sums], leases: [held] });
		}
	};

	return {
		correction,
		setOnly(only) {
			const bits = new Uint32Array(bitWords);
			for (const pixel of only) bits[pixel >> 5]! |= 1 << (pixel & 31);
			if (!gone) device.queue.writeBuffer(names, 4 * plain.length, bits);
		},
		add(encoder, batch, into, at) {
			for (const [k, kind] of kinds.entries()) {
				spend(addTo(encoder, kind, batch, false));
				encoder.copyBufferToBuffer(kind.made, 0, into, at + 4 * k, 4);
			}
		},
		counted,
		async addBlock(block) {
			const parts: readonly (BounceLayers | null)[] = [block.bounce, block.caustic?.bounce ?? null];
			for (const [k, kind] of kinds.entries()) {
				const part = parts[k];
				if (!part || part.pixels.length === 0) continue;
				if (failed || gone) return false;
				// A batch of the kernels has four surfaces a pixel at most, so the fifth is in the next.
				const seen = new Map<number, number>();
				const batches: { places: number[]; rows: Map<number, number[]> }[] = [];
				part.pixels.forEach((place, layer) => {
					const nth = seen.get(place) ?? 0;
					seen.set(place, nth + 1);
					const batch = (batches[Math.floor(nth / SUMS.surfaces)] ??= {
						places: [],
						rows: new Map(),
					});
					const own = batch.rows.get(place);
					if (own) own.push(layer);
					else {
						batch.places.push(place);
						batch.rows.set(place, [layer]);
					}
				});
				const stride = strideOf(kind.lights);
				for (const { places: all, rows } of batches)
					for (let from = 0; from < all.length; from += BATCH) {
						const places = all.slice(from, from + BATCH);
						const data = new Float32Array(4 * SUM_ROWS * places.length);
						for (const [i, place] of places.entries())
							for (const [s, layer] of rows.get(place)!.entries()) {
								const row = 4 * (SUM_ROWS * i + kind.head + s * kind.rows);
								const at = layer * stride;
								const name = part.names[part.surfaces[layer]!]!;
								if (!numbers.has(name)) numbers.set(name, unknown++);
								data.set(part.sums.subarray(at, at + 3), row);
								data[row + 3] = numbers.get(name)! + 1;
								data.set(part.sums.subarray(at + 3, at + 7), row + 4);
								data.set(part.sums.subarray(at + 8, at + 11), row + 8);
								data[row + 11] = part.sums[at + 7]!;
								for (let l = 0; l < kind.lights; l++) {
									const light = at + BOUNCE_KERNEL.light + 3 * l;
									data.set(part.sums.subarray(light, light + 3), row + 12 + 4 * l);
								}
							}
						// Each surface may be a new layer: there is room for a batch of them at any time.
						const bound = kind.count + SUMS.surfaces * places.length;
						const bytes = data.byteLength + 4 * places.length;
						const held =
							capacity?.reserve(OWNER, { gpu: bytes, cpu: bytes }, 'job-scratch') ?? null;
						if (capacity && !held) return false;
						const made: GpuBuffer[] = [];
						const fits = await hasRoom(device, () => {
							for (const size of [Math.max(16, 4 * places.length), data.byteLength])
								made.push(device.createBuffer({ size, usage: storage }));
						}).catch(() => false);
						if (!fits || gone || !kinds.includes(kind)) {
							void letGo(device, { buffers: made, leases: [held] });
							return false;
						}
						const [list, sums] = made as [GpuBuffer, GpuBuffer];
						device.queue.writeBuffer(
							list,
							0,
							Uint32Array.from(places, (i) => block.pixels[i]!),
						);
						device.queue.writeBuffer(sums, 0, data);
						const encoder = device.createCommandEncoder();
						const batch = { pixels: list, sums, count: places.length, samples: 0 };
						const used = addTo(encoder, kind, batch, true);
						device.queue.submit([encoder.finish()]);
						void letGo(device, {
							buffers: [...made, ...used.buffers],
							objects: used.objects,
							leases: [held],
						});
						// How many were new is known with the next batch. Until then as many as may be: what the
						// average makes of a layer that no pixel has, nothing reads.
						await counted(kinds.map((other) => (other === kind ? bound : other.count)));
						if (failed) return false;
					}
			}
			return !failed;
		},
		async average() {
			if (failed || gone) return false;
			const start = device.createCommandEncoder();
			start.clearBuffer(correction, 0, 16 * pixels);
			device.queue.submit([start.finish()]);
			for (const { lights, first, chain, sums, count } of [...kinds]) {
				const here = { width, height, lights, first, chain, sums, count };
				const sound = await filter.averageHere(here, (encoder, averaged) =>
					spend(
						run(encoder, 'correct', [pixels, 0, 0, 3 * lights], { 8: averaged, 9: correction }),
					),
				);
				clean();
				if (!sound || gone) return false;
			}
			return true;
		},
		rest: restKinds,
		dispose,
	};
}
