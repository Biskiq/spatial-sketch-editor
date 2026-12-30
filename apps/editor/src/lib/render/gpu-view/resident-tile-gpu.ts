/**
 * G4 CP3B · GPU-resident view-tile accumulator and texture resolver on the Canvas device.
 *
 * Eliminates routine bulk `slot.result` view-tile readbacks (~100 MB), `TracePass`
 * `radiance`/`guides` postMessage transfers, and `display-denoiser` `writeTexture`
 * re-uploads by accumulating GPU view samples directly into a Canvas-resident buffer
 * (`tileAccum`) and resolving `(color, albedo, normal, display)` directly into
 * Canvas-resident `GPUTexture`s shared by handle with `display-denoiser.ts` and `overlay.ts`.
 *
 * Undecided pixels (rare CPU-only fallbacks) are reported via a tiny 16-byte status
 * header + sparse pixel list, traced on CPU, and patched directly into `tileAccum`.
 */
import { FOLDED, groupsOf, PLACE } from './folding';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { TileBlock } from '../transport/tile-block';
import {
	hasRoom,
	MAP_READ,
	releaseGpuObject,
	TEXTURE_USAGE,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuTexture,
	type ResidentPassTextures,
} from './device';
import { letGo } from './let-go';
import { BATCH } from './batches';
import { SOUND_WGSL, SUM_ROWS } from './wgsl/sums';
import { openBounceLayers, type GpuBounceLayers } from './bounce-layers';
import type { GpuFilter } from './filter-gpu';
import { openPassSets, type PassSets } from './pass-sets';
import type { PackedEntry } from './scene-pack';

const OWNER = 'gpu-resident-tile';
/** 5 vec4f per pixel: ordinary+valid, retainedQ+invalid, explicitU+dispersive, albedo, normal. */
const ACCUM_VEC4 = 5;

export const RESIDENT_TILE_WGSL = /* wgsl */ `
struct AccUniforms {
	count: u32,
	samples: u32,
	caustic: u32,
	maxUndecided: u32,
}

@group(0) @binding(0) var<uniform> au: AccUniforms;
@group(0) @binding(1) var<storage, read> batchPixels: array<u32>;
@group(0) @binding(2) var<storage, read> batch: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> tileAccum: array<vec4f>;
/** Header: [0]=undecidedCount, [1]=notWrittenCount, [2]=bandedCount, [3]=settledCount; [4..]=undecided pixels */
@group(0) @binding(4) var<storage, read_write> statusOut: array<atomic<u32>>;

${SOUND_WGSL}
@compute @workgroup_size(64) fn accumulateResidentTile(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= au.count) { return; }
	let pixel = batchPixels[g.x];
	let at = ${SUM_ROWS}u * g.x;
	let r0 = batch[at];
	let r1 = batch[at + 1u];
	let r2 = batch[at + 2u];
	let r3 = batch[at + 3u];
	let r4 = batch[at + 4u];
	let counted = u32(r0.w + 0.5) == au.samples;
	let decided = r1.w == 0.0;
	if (decided && !counted) {
		atomicAdd(&statusOut[1u], 1u);
	}
	if (!sound(at, au.samples)) {
		let pos = atomicAdd(&statusOut[0u], 1u);
		if (pos < au.maxUndecided) {
			atomicStore(&statusOut[4u + pos], pixel);
		}
		return;
	}
	let dst = pixel * ${ACCUM_VEC4}u;
	tileAccum[dst] += vec4f(r0.xyz, r0.w);
	if (au.caustic != 0u) {
		tileAccum[dst + 1u] += vec4f(r1.xyz, 0.0);
		tileAccum[dst + 2u] += vec4f(r2.xyz, select(0.0, 1.0, r4.w > 0.0));
		if (r4.w > 0.0) {
			atomicAdd(&statusOut[2u], 1u);
		}
	}
	tileAccum[dst + 3u] += vec4f(r3.xyz, 0.0);
	tileAccum[dst + 4u] += vec4f(r4.xyz, 0.0);
	atomicAdd(&statusOut[3u], 1u);
}

struct PatchUniforms {
	count: u32,
	_p0: u32,
	_p1: u32,
	_p2: u32,
}

@group(0) @binding(0) var<uniform> pu: PatchUniforms;
@group(0) @binding(1) var<storage, read> patchPixels: array<u32>;
@group(0) @binding(2) var<storage, read> patchData: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> patchTarget: array<vec4f>;

@compute @workgroup_size(64) fn patchResidentPixels(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pu.count) { return; }
	let pixel = patchPixels[g.x];
	let src = g.x * ${ACCUM_VEC4}u;
	let dst = pixel * ${ACCUM_VEC4}u;
	for (var k = 0u; k < ${ACCUM_VEC4}u; k++) {
		patchTarget[dst + k] += patchData[src + k];
	}
}

struct ResolveUniforms {
	width: u32,
	height: u32,
	caustic: u32,
	_p0: u32,
}

@group(0) @binding(0) var<uniform> ru: ResolveUniforms;
@group(0) @binding(1) var<storage, read> accumIn: array<vec4f>;
@group(0) @binding(2) var<storage, read> alphaIn: array<f32>;
@group(0) @binding(3) var colorOut: texture_storage_2d<rgba32float, write>;
@group(0) @binding(4) var albedoOut: texture_storage_2d<rgba32float, write>;
@group(0) @binding(5) var normalOut: texture_storage_2d<rgba32float, write>;
@group(0) @binding(6) var displayOut: texture_storage_2d<rgba16float, write>;
/** What the average over neighbours adds to the sums: see bounce-layers.ts. */
@group(0) @binding(7) var<storage, read> share: array<vec4f>;

@compute @workgroup_size(8, 8) fn resolveResidentTextures(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= ru.width || g.y >= ru.height) { return; }
	let pixel = g.y * ru.width + g.x;
	let alpha = alphaIn[pixel];
	let base = pixel * ${ACCUM_VEC4}u;
	let r0 = accumIn[base];
	let r1 = accumIn[base + 1u];
	let r2 = accumIn[base + 2u];
	let r3 = accumIn[base + 3u];
	let r4 = accumIn[base + 4u];
	let count = r0.w;
	let invalid = r1.w;
	if (!(alpha > 0.0) || !(count > 0.0) || invalid > 0.0) {
		let coord = vec2u(g.x, g.y);
		textureStore(colorOut, coord, vec4f(0.0, 0.0, 0.0, 0.0));
		textureStore(albedoOut, coord, vec4f(0.0, 0.0, 0.0, 1.0));
		textureStore(normalOut, coord, vec4f(0.0, 0.0, 0.0, 1.0));
		textureStore(displayOut, coord, vec4f(0.0, 0.0, 0.0, 0.0));
		return;
	}
	let invN = 1.0 / count;
	var rgb = (r0.xyz + share[pixel].xyz) * invN;
	if (ru.caustic != 0u) {
		rgb += (r1.xyz + r2.xyz) * invN;
	}
	// Means, as in guide-images.ts: the normal of a pixel that sees several surfaces is shorter.
	let alb = r3.xyz * invN;
	let nrm = r4.xyz * invN;
	let coord = vec2u(g.x, g.y);
	textureStore(colorOut, coord, vec4f(rgb, alpha));
	textureStore(albedoOut, coord, vec4f(alb, 1.0));
	textureStore(normalOut, coord, vec4f(nrm, 1.0));
	textureStore(displayOut, coord, vec4f(max(rgb, vec3f(0.0)) * alpha, alpha));
}

struct ContrastUniforms {
	width: u32,
	height: u32,
	caustic: u32,
	words: u32,
}

@group(0) @binding(0) var<uniform> cu: ContrastUniforms;
@group(0) @binding(1) var<storage, read> cAccumIn: array<vec4f>;
@group(0) @binding(2) var<storage, read> cAlphaIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> contrastPacked: array<u32>;
@group(0) @binding(4) var<storage, read> cShare: array<vec4f>;

fn pixelLevel(px: i32, py: i32) -> f32 {
	let idx = u32(py) * cu.width + u32(px);
	if (!(cAlphaIn[idx] > 0.0)) { return -1.0; }
	let base = idx * ${ACCUM_VEC4}u;
	let r0 = cAccumIn[base];
	let r1 = cAccumIn[base + 1u];
	if (!(r0.w > 0.0) || r1.w > 0.0) { return -1.0; }
	let invN = 1.0 / r0.w;
	var rgb = (r0.xyz + cShare[idx].xyz) * invN;
	if (cu.caustic != 0u) {
		let r2 = cAccumIn[base + 2u];
		rgb += (r1.xyz + r2.xyz) * invN;
	}
	let luma = max(0.0, 0.2126 * rgb.x + 0.7152 * rgb.y + 0.0722 * rgb.z);
	return sqrt(luma);
}

fn pixelContrastU8(idx: u32) -> u32 {
	let total = cu.width * cu.height;
	if (idx >= total) { return 0u; }
	let py = i32(idx / cu.width);
	let px = i32(idx % cu.width);
	let own = pixelLevel(px, py);
	if (own < 0.0) { return 0u; }
	var sum = 0.0;
	var cnt = 0.0;
	let y0 = max(0, py - 1);
	let y1 = min(i32(cu.height) - 1, py + 1);
	let x0 = max(0, px - 1);
	let x1 = min(i32(cu.width) - 1, px + 1);
	for (var y = y0; y <= y1; y++) {
		for (var x = x0; x <= x1; x++) {
			let other = pixelLevel(x, y);
			if (other >= 0.0) {
				sum += abs(other - own);
				cnt += 1.0;
			}
		}
	}
	let c = select(0.0, sum / cnt, cnt > 0.0);
	let encoded = clamp(floor(log2(1.0 + c * 64.0) * 32.0 + 0.5), 0.0, 255.0);
	return u32(encoded);
}

@compute @workgroup_size(64) fn computeContrastU8(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= cu.words) { return; }
	let p0 = g.x * 4u;
	let b0 = pixelContrastU8(p0);
	let b1 = pixelContrastU8(p0 + 1u);
	let b2 = pixelContrastU8(p0 + 2u);
	let b3 = pixelContrastU8(p0 + 3u);
	contrastPacked[g.x] = b0 | (b1 << 8u) | (b2 << 16u) | (b3 << 24u);
}
`;

/** `lost`: the display is gone, and what it held with it. */
export type ResolvedPass = 'shown' | 'busy' | 'lost';

export type ResidentTileAccumulator = {
	readonly width: number;
	readonly height: number;
	/** Accumulate one GPU batch (`slot.list` + `slot.sums`) directly on the Canvas GPU without bulk readback. */
	accumulateBatch(input: {
		readonly pixelsBuf: GpuBuffer;
		readonly sumsBuf: GpuBuffer;
		readonly count: number;
		readonly samples: number;
	}): Promise<{
		readonly undecided: Uint32Array;
		readonly written: boolean;
		readonly banded: boolean;
		readonly settledCount: number;
	} | null>;
	/** Patch rare CPU-traced undecided pixels directly into the GPU accumulator. */
	patchCpuBlock(block: TileBlock): Promise<boolean>;
	/**
	 * Upload per-pixel ownership alpha (0 = raster, 1 = owned, (0,1) = fractional boundary), and which
	 * pixels only caustic light brings in.
	 */
	setAlpha(alpha: Float32Array, only: ReadonlySet<number>): void;
	/**
	 * Resolve GPU accumulator directly into Canvas-resident textures and export under `passKey`. While
	 * the Canvas still reads every set of them an interim pass is `busy` and shown by a later one; the
	 * last one waits, until `stopped`.
	 */
	resolve(passKey: string, last: boolean, stopped: () => boolean): Promise<ResolvedPass>;
	/** Select the top `share` highest-contrast pixels on GPU (1 byte/pixel compact readback, once at refinement threshold). */
	selectUneven(pixels: readonly number[], share: number): Promise<number[]>;
	/** The tile is done: keeps only what is shown. */
	rest(): void;
	/** Release buffers, textures, exported handles, and capacity lease. */
	dispose(): void;
};

type CompiledResidentTile = {
	readonly device: GpuDevice;
	readonly accPipeline: ReturnType<GpuDevice['createComputePipelineAsync']> extends Promise<infer P>
		? P
		: never;
	readonly patchPipeline: ReturnType<GpuDevice['createComputePipelineAsync']> extends Promise<
		infer P
	>
		? P
		: never;
	readonly resolvePipeline: ReturnType<GpuDevice['createComputePipelineAsync']> extends Promise<
		infer P
	>
		? P
		: never;
	readonly contrastPipeline: ReturnType<GpuDevice['createComputePipelineAsync']> extends Promise<
		infer P
	>
		? P
		: never;
	readonly accLayout: unknown;
	readonly patchLayout: unknown;
	readonly resolveLayout: unknown;
	readonly contrastLayout: unknown;
};

const COMPILED = new WeakMap<GpuDevice, Promise<CompiledResidentTile | null>>();

function compileResidentTile(device: GpuDevice): Promise<CompiledResidentTile | null> {
	let pending = COMPILED.get(device);
	if (!pending) {
		pending = (async () => {
			try {
				const module = device.createShaderModule({ code: RESIDENT_TILE_WGSL });
				const [accPipeline, patchPipeline, resolvePipeline, contrastPipeline] = await Promise.all([
					device.createComputePipelineAsync({
						layout: 'auto',
						compute: { module, entryPoint: 'accumulateResidentTile' },
					}),
					device.createComputePipelineAsync({
						layout: 'auto',
						compute: { module, entryPoint: 'patchResidentPixels' },
					}),
					device.createComputePipelineAsync({
						layout: 'auto',
						compute: { module, entryPoint: 'resolveResidentTextures' },
					}),
					device.createComputePipelineAsync({
						layout: 'auto',
						compute: { module, entryPoint: 'computeContrastU8' },
					}),
				]);
				return {
					device,
					accPipeline,
					patchPipeline,
					resolvePipeline,
					contrastPipeline,
					accLayout: accPipeline.getBindGroupLayout(0),
					patchLayout: patchPipeline.getBindGroupLayout(0),
					resolveLayout: resolvePipeline.getBindGroupLayout(0),
					contrastLayout: contrastPipeline.getBindGroupLayout(0),
				};
			} catch {
				return null;
			}
		})();
		COMPILED.set(device, pending);
	}
	return pending;
}

/**
 * Open a GPU-resident view-tile accumulator on the Canvas device, or return `null`
 * if the device lacks relayed texture/export support or optical capacity.
 */
export async function openResidentTileDisplay(input: {
	readonly device: GpuDevice;
	readonly width: number;
	readonly height: number;
	readonly caustic: boolean;
	readonly capacity?: OpticalCapacity;
	readonly filter: GpuFilter;
	readonly entries: readonly PackedEntry[];
}): Promise<ResidentTileAccumulator | null> {
	const { device, width, height, caustic, capacity, filter, entries } = input;
	if (!device.createTexture || !device.exportResidentPass || !device.reclaimResidentPass)
		return null;
	const compiled = await compileResidentTile(device);
	if (!compiled) return null;

	const pixels = width * height;
	const accumBytes = Math.max(16, pixels * ACCUM_VEC4 * 16);
	const alphaBytes = Math.max(16, pixels * 4);
	const statusBytes = (4 + BATCH) * 4;
	// Two sets of pass textures (56 B/px each): one may be read while the next is written.
	const textureBytes = pixels * 56 * 2;
	const totalGpuBytes = accumBytes + alphaBytes + statusBytes * 2 + 32 + textureBytes;
	const lease: CapacityLease | null =
		capacity?.reserve(OWNER, { gpu: totalGpuBytes, cpu: statusBytes }, 'job-scratch') ?? null;
	if (capacity && !lease) return null;
	const layers: GpuBounceLayers | null = await openBounceLayers({
		device,
		filter,
		entries,
		width,
		height,
		caustic,
		capacity,
	});
	if (!layers) {
		lease?.release();
		return null;
	}

	const buffers: GpuBuffer[] = [];
	const textures: GpuTexture[] = [];
	const views: unknown[] = [];
	let disposed = false;
	let disposeRequested = false;
	let resting = false;
	let activeOps = 0;

	let accumBuf!: GpuBuffer;
	let alphaBuf!: GpuBuffer;
	let statusBuf!: GpuBuffer;
	let headerReadBuf!: GpuBuffer;
	let listReadBuf!: GpuBuffer;
	let accUniformBuf!: GpuBuffer;
	let resolveUniformBuf!: GpuBuffer;
	const passSets: { textures: ResidentPassTextures; resolveGroup: unknown }[] = [];
	let sets: PassSets | null = null;

	const finalizeCleanup = () => {
		if (disposed) return;
		disposed = true;
		layers.dispose();
		sets?.forget();
		for (const set of passSets.splice(0)) releaseGpuObject(device, set.resolveGroup);
		for (const v of views.splice(0)) releaseGpuObject(device, v);
		void letGo(device, {
			buffers: [...textures.splice(0), ...buffers.splice(0)],
			leases: [lease],
		});
	};

	const cleanup = () => {
		disposeRequested = true;
		if (activeOps === 0) finalizeCleanup();
	};

	const finishOp = () => {
		activeOps--;
		if (activeOps !== 0) return;
		if (disposeRequested) finalizeCleanup();
		else if (resting) layers.rest();
	};

	const rw = USAGE.storage | USAGE.from | USAGE.to;
	const texUsage = TEXTURE_USAGE.sampled | TEXTURE_USAGE.storage;
	const ok = await hasRoom(device, () => {
		const mkBuf = (size: number, usage: number, label?: string) => {
			const b = device.createBuffer({ size, usage, ...(label ? { label } : {}) });
			buffers.push(b);
			return b;
		};
		const mkTex = (format: string) => {
			const t = device.createTexture!({ size: [width, height], format, usage: texUsage });
			textures.push(t);
			return t;
		};
		accumBuf = mkBuf(accumBytes, rw);
		alphaBuf = mkBuf(alphaBytes, USAGE.storage | USAGE.to);
		statusBuf = mkBuf(statusBytes, rw);
		headerReadBuf = mkBuf(24, USAGE.read | USAGE.to, 'gpu-resident-tile:uneven-header');
		listReadBuf = mkBuf(BATCH * 4, USAGE.read | USAGE.to, 'gpu-resident-tile:uneven-list');
		accUniformBuf = mkBuf(16, USAGE.uniform | USAGE.to);
		resolveUniformBuf = mkBuf(16, USAGE.uniform | USAGE.to);
		for (let s = 0; s < 2; s++) {
			const setTextures: ResidentPassTextures = {
				color: mkTex('rgba32float'),
				albedo: mkTex('rgba32float'),
				normal: mkTex('rgba32float'),
				display: mkTex('rgba16float'),
			};
			const colorView = setTextures.color.createView();
			const albedoView = setTextures.albedo.createView();
			const normalView = setTextures.normal.createView();
			const displayView = setTextures.display.createView();
			views.push(colorView, albedoView, normalView, displayView);
			const group = device.createBindGroup({
				layout: compiled.resolveLayout,
				entries: [
					{ binding: 0, resource: { buffer: resolveUniformBuf } },
					{ binding: 1, resource: { buffer: accumBuf } },
					{ binding: 2, resource: { buffer: alphaBuf } },
					{ binding: 3, resource: colorView },
					{ binding: 4, resource: albedoView },
					{ binding: 5, resource: normalView },
					{ binding: 6, resource: displayView },
					{ binding: 7, resource: { buffer: layers.correction } },
				],
			});
			passSets.push({ textures: setTextures, resolveGroup: group });
		}
	}).catch(() => false);

	if (!ok) {
		cleanup();
		return null;
	}
	const written = (sets = openPassSets(
		device,
		passSets.map((set) => set.textures),
	));

	// Clear persistent accumulator once at tile start.
	{
		const enc = device.createCommandEncoder();
		enc.clearBuffer(accumBuf, 0, accumBytes);
		device.queue.submit([enc.finish()]);
	}

	return {
		width,
		height,
		async accumulateBatch({ pixelsBuf, sumsBuf, count, samples }) {
			if (disposed || disposeRequested || count === 0) {
				return { undecided: new Uint32Array(0), written: true, banded: false, settledCount: 0 };
			}
			activeOps++;
			let group: unknown = null;
			try {
				device.queue.writeBuffer(
					accUniformBuf,
					0,
					Uint32Array.of(count, samples, caustic ? 1 : 0, BATCH),
				);
				group = device.createBindGroup({
					layout: compiled.accLayout,
					entries: [
						{ binding: 0, resource: { buffer: accUniformBuf } },
						{ binding: 1, resource: { buffer: pixelsBuf } },
						{ binding: 2, resource: { buffer: sumsBuf } },
						{ binding: 3, resource: { buffer: accumBuf } },
						{ binding: 4, resource: { buffer: statusBuf } },
					],
				});
				const enc = device.createCommandEncoder();
				enc.clearBuffer(statusBuf, 0, 16);
				const pass = enc.beginComputePass();
				pass.setPipeline(compiled.accPipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(...groupsOf(count, device));
				pass.end();
				const batch = { pixels: pixelsBuf, sums: sumsBuf, count, samples };
				layers.add(enc, batch, headerReadBuf, 16);
				enc.copyBufferToBuffer(statusBuf, 0, headerReadBuf, 0, 16);
				device.queue.submit([enc.finish()]);
				releaseGpuObject(device, group);
				group = null;

				await headerReadBuf.mapAsync(MAP_READ, 0, 24);
				const hdr = new Uint32Array(headerReadBuf.getMappedRange(0, 24)).slice();
				headerReadBuf.unmap();
				await layers.counted(hdr.subarray(4));
				if (disposed || disposeRequested) return null;

				const undecidedCount = Math.min(BATCH, hdr[0]!);
				const notWrittenCount = hdr[1]!;
				const bandedCount = hdr[2]!;
				const settledCount = hdr[3]!;
				let undecided = new Uint32Array(0);
				if (undecidedCount > 0) {
					const bytes = undecidedCount * 4;
					const enc2 = device.createCommandEncoder();
					enc2.copyBufferToBuffer(statusBuf, 16, listReadBuf, 0, bytes);
					device.queue.submit([enc2.finish()]);
					await listReadBuf.mapAsync(MAP_READ, 0, bytes);
					undecided = new Uint32Array(listReadBuf.getMappedRange(0, bytes)).slice();
					listReadBuf.unmap();
					if (disposed || disposeRequested) return null;
				}
				return {
					undecided,
					written: notWrittenCount === 0,
					banded: bandedCount > 0,
					settledCount,
				};
			} catch {
				if (group) releaseGpuObject(device, group);
				return null;
			} finally {
				finishOp();
			}
		},

		async patchCpuBlock(block) {
			if (disposed || disposeRequested || block.pixels.length === 0) return true;
			activeOps++;
			const count = block.pixels.length;
			const pPixels = Uint32Array.from(block.pixels);
			const pData = new Float32Array(count * ACCUM_VEC4 * 4);
			for (let i = 0; i < count; i++) {
				const dst = i * ACCUM_VEC4 * 4;
				if (block.caustic) {
					pData[dst] = block.caustic.sum[i * 9]!;
					pData[dst + 1] = block.caustic.sum[i * 9 + 1]!;
					pData[dst + 2] = block.caustic.sum[i * 9 + 2]!;
					pData[dst + 4] = block.caustic.sum[i * 9 + 3]!;
					pData[dst + 5] = block.caustic.sum[i * 9 + 4]!;
					pData[dst + 6] = block.caustic.sum[i * 9 + 5]!;
					pData[dst + 8] = block.caustic.sum[i * 9 + 6]!;
					pData[dst + 9] = block.caustic.sum[i * 9 + 7]!;
					pData[dst + 10] = block.caustic.sum[i * 9 + 8]!;
				} else {
					pData[dst] = block.sum[i * 3]!;
					pData[dst + 1] = block.sum[i * 3 + 1]!;
					pData[dst + 2] = block.sum[i * 3 + 2]!;
				}
				pData[dst + 3] = block.valid[i]!;
				pData[dst + 7] = block.invalid[i]!;
				pData[dst + 12] = block.guides[i * 6]!;
				pData[dst + 13] = block.guides[i * 6 + 1]!;
				pData[dst + 14] = block.guides[i * 6 + 2]!;
				pData[dst + 16] = block.guides[i * 6 + 3]!;
				pData[dst + 17] = block.guides[i * 6 + 4]!;
				pData[dst + 18] = block.guides[i * 6 + 5]!;
			}
			const uSize = 16;
			const pixSize = Math.max(16, pPixels.byteLength);
			const datSize = Math.max(16, pData.byteLength);
			const scratchLease =
				capacity?.reserve(
					OWNER,
					{ gpu: uSize + pixSize + datSize, cpu: pixSize + datSize },
					'job-scratch',
				) ?? null;
			if (capacity && !scratchLease) return false;
			const tempBufs: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const uBuf = device.createBuffer({ size: uSize, usage: USAGE.uniform | USAGE.to });
				const pixBuf = device.createBuffer({
					size: pixSize,
					usage: USAGE.storage | USAGE.to,
				});
				const datBuf = device.createBuffer({
					size: datSize,
					usage: USAGE.storage | USAGE.to,
				});
				tempBufs.push(uBuf, pixBuf, datBuf);
				device.queue.writeBuffer(uBuf, 0, Uint32Array.of(count, 0, 0, 0));
				device.queue.writeBuffer(pixBuf, 0, pPixels);
				device.queue.writeBuffer(datBuf, 0, pData);
				group = device.createBindGroup({
					layout: compiled.patchLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf } },
						{ binding: 1, resource: { buffer: pixBuf } },
						{ binding: 2, resource: { buffer: datBuf } },
						{ binding: 3, resource: { buffer: accumBuf } },
					],
				});
				const enc = device.createCommandEncoder();
				const pass = enc.beginComputePass();
				pass.setPipeline(compiled.patchPipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(...groupsOf(count, device));
				pass.end();
				device.queue.submit([enc.finish()]);
				return await layers.addBlock(block);
			} catch {
				return false;
			} finally {
				void letGo(device, { objects: [group], buffers: tempBufs, leases: [scratchLease] });
				finishOp();
			}
		},

		setAlpha(alpha, only) {
			if (disposed || disposeRequested) return;
			layers.setOnly(only);
			device.queue.writeBuffer(alphaBuf, 0, alpha);
		},

		async resolve(passKey, last, stopped) {
			if (disposed || disposeRequested) return 'lost';
			activeOps++;
			try {
				if (!(await layers.average())) return 'lost';
				const taken = await written.take(last, () => stopped() || disposeRequested);
				if (disposed || disposeRequested) return 'lost';
				if (taken === null) return 'busy';
				device.queue.writeBuffer(
					resolveUniformBuf,
					0,
					Uint32Array.of(width, height, caustic ? 1 : 0, 0),
				);
				const enc = device.createCommandEncoder();
				const pass = enc.beginComputePass();
				pass.setPipeline(compiled.resolvePipeline);
				pass.setBindGroup(0, passSets[taken]!.resolveGroup);
				pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
				pass.end();
				device.queue.submit([enc.finish()]);
				written.name(taken, passKey);
				await device.queue.onSubmittedWorkDone();
				return disposed || disposeRequested ? 'lost' : 'shown';
			} catch {
				return 'lost';
			} finally {
				finishOp();
			}
		},

		async selectUneven(ownedPixels, share) {
			const wanted = Math.ceil(ownedPixels.length * share);
			if (disposed || disposeRequested || wanted >= ownedPixels.length) return [...ownedPixels];
			activeOps++;
			const words = Math.ceil(pixels / 4);
			const bytes = Math.max(16, words * 4);
			const contrastLease =
				capacity?.reserve(OWNER, { gpu: 16 + 2 * bytes, cpu: bytes }, 'job-scratch') ?? null;
			if (capacity && !contrastLease) {
				finishOp();
				return [...ownedPixels];
			}
			const tempBufs: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
				const outBuf = device.createBuffer({ size: bytes, usage: USAGE.storage | USAGE.from });
				const readBuf = device.createBuffer({
					size: bytes,
					usage: USAGE.read | USAGE.to,
					label: 'gpu-resident-tile:contrast-u8',
				});
				tempBufs.push(uBuf, outBuf, readBuf);
				device.queue.writeBuffer(uBuf, 0, Uint32Array.of(width, height, caustic ? 1 : 0, words));
				group = device.createBindGroup({
					layout: compiled.contrastLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf } },
						{ binding: 1, resource: { buffer: accumBuf } },
						{ binding: 2, resource: { buffer: alphaBuf } },
						{ binding: 3, resource: { buffer: outBuf } },
						{ binding: 4, resource: { buffer: layers.correction } },
					],
				});
				const enc = device.createCommandEncoder();
				const pass = enc.beginComputePass();
				pass.setPipeline(compiled.contrastPipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(...groupsOf(words, device));
				pass.end();
				enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, bytes);
				device.queue.submit([enc.finish()]);
				await readBuf.mapAsync(MAP_READ, 0, bytes);
				const packed = new Uint8Array(readBuf.getMappedRange(0, bytes).slice(0));
				readBuf.unmap();
				const hist = new Uint32Array(256);
				for (let i = 0; i < ownedPixels.length; i++) hist[packed[ownedPixels[i]!]!]! += 1;
				let acc = 0;
				let threshold = 255;
				for (let b = 255; b >= 0; b--) {
					acc += hist[b]!;
					if (acc >= wanted) {
						threshold = b;
						break;
					}
				}
				const above = acc - hist[threshold]!;
				let ties = wanted - above;
				const selected: number[] = [];
				for (let i = 0; i < ownedPixels.length; i++) {
					const pixel = ownedPixels[i]!;
					const v = packed[pixel]!;
					if (v > threshold || (v === threshold && ties-- > 0)) selected.push(pixel);
				}
				return selected;
			} catch {
				return [...ownedPixels];
			} finally {
				void letGo(device, { objects: [group], buffers: tempBufs, leases: [contrastLease] });
				finishOp();
			}
		},

		rest() {
			resting = true;
			if (activeOps === 0 && !disposed) layers.rest();
		},

		dispose: cleanup,
	};
}
