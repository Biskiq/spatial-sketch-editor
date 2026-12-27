/**
 * G4 CP3B · GPU-resident 64-bit signed integer field operations on the Canvas device.
 *
 * Keeps per-source leaf accumulators (`accumLeaf`), separable U-moment/band accumulators
 * (`accumU`), and per-root 64-bit spatial dependency notes (`notesOut`) resident on the
 * Canvas GPU across prefix -> final milestones, incremental geometric/material repairs
 * (`sum - old + new`), and retained exact-key Undo without routine bulk CPU readbacks.
 *
 * All GPU-side accumulation uses exact two-word signed 64-bit integer arithmetic
 * (`lo: u32`, `hi: i32` in two's complement) matching `g4/resident-pages.ts` bit-for-bit.
 */
import {
	evaluateAdaptivePageSplits,
	limbsToSigned,
	packTelescopingSparseDeltas,
	type AdaptivePageDecision,
	type ResidentPageDirectory,
} from '../g4/resident-pages';
export {
	evaluateAdaptivePageSplits,
	packTelescopingSparseDeltas,
	type AdaptivePageDecision,
	type ResidentPageDirectory,
};
import type { OpticalCapacity } from '../optics/capacity';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	releaseGpuObject,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuPipeline,
} from '../gpu-view/device';

/**
 * WGSL compute suite for GPU-resident 64-bit field maintenance:
 * 1. `addSparseLeafI64`: atomically folds signed 64-bit `(lo, hi)` sparse leaf deltas
 *    (from planar-word telescoping partitions or undecided CPU roots) into `accumLeaf`.
 * 2. `addSparseUI64`: atomically folds signed 64-bit `(lo, hi)` sparse U-moment/band
 *    deltas into `accumU`.
 * 3. `filterDirtyNotes`: compacts root indices whose 64-bit spatial dependency note
 *    intersects a conservative `old ∪ new ∪ swept` change mask `(maskLo, maskHi)`.
 * 4. `reduceLeafStats`: converts `accumLeaf` into GPU-resident `meanLeaf` (f32) and
 *    compact `[replicates × domainCount × 3]` `domainRepTotals` (i64 fixed-point) so
 *    domain moments & covariance require only a ~2 KB readback instead of bulk leaf maps.
 */
export const RESIDENT_FIELD_OPS_WGSL = /* wgsl */ `
struct SparseUniforms {
	count: u32,
	leafCount: u32,
	stride: u32,
	extra: u32,
}

@group(0) @binding(0) var<uniform> su: SparseUniforms;
/** Packed sparse entries: 4 u32 per entry: [slotIndex, lo, hi, unused]. */
@group(0) @binding(1) var<storage, read> sparseEntries: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> targetI64: array<atomic<u32>>;

fn atomicAddI64Target(base: u32, dLo: u32, dHi: u32) {
	if (dLo == 0u && dHi == 0u) { return; }
	let oldLo = atomicAdd(&targetI64[base], dLo);
	let carry = select(0u, 1u, (oldLo + dLo) < oldLo);
	let hiDelta = dHi + carry;
	if (hiDelta != 0u) {
		atomicAdd(&targetI64[base + 1u], hiDelta);
	}
}

@compute @workgroup_size(64) fn addSparseI64(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= su.count) { return; }
	let entry = sparseEntries[g.x];
	let slot = entry.x;
	if (slot >= su.stride) { return; }
	atomicAddI64Target(slot * 2u, entry.y, entry.z);
}

struct FilterUniforms {
	rootCount: u32,
	maskLo: u32,
	maskHi: u32,
	maxDirty: u32,
	noteOffset: u32,
	_p0: u32,
	_p1: u32,
	_p2: u32,
}

@group(0) @binding(0) var<uniform> fu: FilterUniforms;
@group(0) @binding(1) var<storage, read> notesIn: array<vec2u>;
/** Word 0 is total dirty count; words 1..maxDirty hold dirty root local indices. */
@group(0) @binding(2) var<storage, read_write> dirtyOut: array<atomic<u32>>;

@compute @workgroup_size(64) fn filterDirtyNotes(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= fu.rootCount) { return; }
	let n = notesIn[fu.noteOffset + g.x];
	let alwaysDirty = (n.x == 0xffffffffu) && (n.y == 0xffffffffu);
	if (!alwaysDirty && (n.x & fu.maskLo) == 0u && (n.y & fu.maskHi) == 0u) { return; }
	let pos = atomicAdd(&dirtyOut[0u], 1u);
	if (pos < fu.maxDirty) {
		atomicStore(&dirtyOut[1u + pos], g.x);
	}
}

struct ScatterNoteUniforms {
	count: u32,
	dstOffset: u32,
	srcOffset: u32,
	_p0: u32,
}

@group(0) @binding(0) var<uniform> snu: ScatterNoteUniforms;
@group(0) @binding(1) var<storage, read> srcNotes: array<vec2u>;
@group(0) @binding(2) var<storage, read> dirtyIdxIn: array<u32>;
@group(0) @binding(3) var<storage, read_write> dstNotes: array<vec2u>;

@compute @workgroup_size(64) fn scatterNotes(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= snu.count) { return; }
	let dst = snu.dstOffset + dirtyIdxIn[g.x];
	dstNotes[dst] = srcNotes[snu.srcOffset + g.x];
}

struct ReduceUniforms {
	leafCount: u32,
	replicates: u32,
	domainCount: u32,
	_pad: u32,
	invQuantum: f32,
	invRootsPerRep: f32,
	invReps: f32,
	domainQuantum: f32,
}

@group(0) @binding(0) var<uniform> ru: ReduceUniforms;
@group(0) @binding(1) var<storage, read> accumLeafIn: array<u32>;
@group(0) @binding(2) var<storage, read> leafDomainIn: array<u32>;
/** Output GPU-resident mean extensive flux per leaf: [leafCount * 3] f32. */
@group(0) @binding(3) var<storage, read_write> meanLeafOut: array<f32>;
/** Output compact signed i64 domain totals: [replicates * domainCount * 3 * 2] atomic<u32>. */
@group(0) @binding(4) var<storage, read_write> domainTotalsOut: array<atomic<u32>>;

fn i64ToF32(lo: u32, hi: u32) -> f32 {
	let hiSigned = bitcast<i32>(hi);
	return f32(lo) + f32(hiSigned) * 4294967296.0;
}

fn addDomainI64(base: u32, value: f32, q: f32) {
	let scaled = value * q;
	if (!(abs(scaled) > 0.5) || !(abs(scaled) < 9e15)) { return; }
	let neg = scaled < 0.0;
	let mag = floor(abs(scaled) + 0.5);
	let hiMag = u32(floor(mag / 4294967296.0));
	let loMag = u32(mag - f32(hiMag) * 4294967296.0);
	var dLo = loMag;
	var dHi = hiMag;
	if (neg) {
		dLo = (~loMag) + 1u;
		dHi = (~hiMag) + select(0u, 1u, dLo == 0u);
	}
	let oldLo = atomicAdd(&domainTotalsOut[base], dLo);
	let carry = select(0u, 1u, (oldLo + dLo) < oldLo);
	let hiDelta = dHi + carry;
	if (hiDelta != 0u) {
		atomicAdd(&domainTotalsOut[base + 1u], hiDelta);
	}
}

@compute @workgroup_size(64) fn reduceLeafStats(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= ru.leafCount) { return; }
	let li = g.x;
	let dom = leafDomainIn[li];
	var meanRgb = vec3f(0.0);
	let repStride = ru.leafCount * 6u;
	let scale = ru.invQuantum * ru.invRootsPerRep;
	for (var r = 0u; r < ru.replicates; r++) {
		let base = r * repStride + li * 6u;
		let vr = i64ToF32(accumLeafIn[base], accumLeafIn[base + 1u]) * scale;
		let vg = i64ToF32(accumLeafIn[base + 2u], accumLeafIn[base + 3u]) * scale;
		let vb = i64ToF32(accumLeafIn[base + 4u], accumLeafIn[base + 5u]) * scale;
		meanRgb += vec3f(vr, vg, vb) * ru.invReps;
		if (dom < ru.domainCount && (vr != 0.0 || vg != 0.0 || vb != 0.0)) {
			let dBase = (r * ru.domainCount + dom) * 6u;
			addDomainI64(dBase, vr, ru.domainQuantum);
			addDomainI64(dBase + 2u, vg, ru.domainQuantum);
			addDomainI64(dBase + 4u, vb, ru.domainQuantum);
		}
	}
	meanLeafOut[li * 3u] = meanRgb.x;
	meanLeafOut[li * 3u + 1u] = meanRgb.y;
	meanLeafOut[li * 3u + 2u] = meanRgb.z;
}

struct CompactUUniforms {
	leafCount: u32,
	maxLit: u32,
	invUQBits: u32,
	_p1: u32,
}

@group(0) @binding(0) var<uniform> cu: CompactUUniforms;
@group(0) @binding(1) var<storage, read> accumUIn: array<u32>;
/** Word 0 is lit leaf count; words 1..maxLit hold lit leaf indices. */
@group(0) @binding(2) var<storage, read_write> litCountAndIndices: array<atomic<u32>>;
/** Compacted uWords: 44 u32 per lit leaf (8 u32 exact i64 moments + 36 f32 spectral bands). */
@group(0) @binding(3) var<storage, read_write> compactUOut: array<u32>;

@compute @workgroup_size(64) fn compactLitU(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= cu.leafCount) { return; }
	let base = g.x * 80u;
	if (accumUIn[base + 6u] == 0u && accumUIn[base + 7u] == 0u) { return; }
	let pos = atomicAdd(&litCountAndIndices[0u], 1u);
	if (pos >= cu.maxLit) { return; }
	atomicStore(&litCountAndIndices[1u + pos], g.x);
	let dst = pos * 44u;
	for (var k = 0u; k < 8u; k++) {
		compactUOut[dst + k] = accumUIn[base + k];
	}
	let invUQ = bitcast<f32>(cu.invUQBits);
	for (var b = 0u; b < 36u; b++) {
		let off = base + (4u + b) * 2u;
		let val = i64ToF32(accumUIn[off], accumUIn[off + 1u]) * invUQ;
		compactUOut[dst + 8u + b] = bitcast<u32>(val);
	}
}

struct CompactLeafUniforms {
	leafCount: u32,
	replicates: u32,
	maxLit: u32,
	_p0: u32,
}

@group(0) @binding(0) var<uniform> cl: CompactLeafUniforms;
@group(0) @binding(1) var<storage, read> leafIn: array<u32>;
/** Word 0 is lit (rep, leaf) count; words 1..maxLit hold packed (rep << 24) | leafIdx. */
@group(0) @binding(2) var<storage, read_write> litLeafHeader: array<atomic<u32>>;
/** Compacted 6 u32 per lit (rep, leaf) entry (3 channels × 2 u32 i64 limbs). */
@group(0) @binding(3) var<storage, read_write> compactLeafOut: array<u32>;

@compute @workgroup_size(64) fn compactLitLeaves(@builtin(global_invocation_id) g: vec3u) {
	let total = cl.replicates * cl.leafCount;
	if (g.x >= total) { return; }
	let base = g.x * 6u;
	let anyNz =
		leafIn[base] | leafIn[base + 1u] |
		leafIn[base + 2u] | leafIn[base + 3u] |
		leafIn[base + 4u] | leafIn[base + 5u];
	if (anyNz == 0u) { return; }
	let pos = atomicAdd(&litLeafHeader[0u], 1u);
	if (pos >= cl.maxLit) { return; }
	let rep = g.x / cl.leafCount;
	let li = g.x - rep * cl.leafCount;
	atomicStore(&litLeafHeader[1u + pos], (rep << 24u) | (li & 0xffffffu));
	let dst = pos * 6u;
	for (var k = 0u; k < 6u; k++) {
		compactLeafOut[dst + k] = leafIn[base + k];
	}
}
`;

export type SparseI64Delta = {
	readonly slotIndex: number;
	readonly qInt: number;
};

export type ResidentFieldGpuOps = {
	readonly device: GpuDevice;
	/** Fold packed `[slot, lo, hi, 0]` i64 deltas into a GPU-resident i64 buffer. */
	addSparseI64(target: GpuBuffer, targetSlots: number, packedDeltas: Uint32Array): Promise<boolean>;
	/** Return local root indices (starting at `noteOffset`) whose 64-bit spatial notes intersect `(maskLo, maskHi)`. */
	filterDirtyNotes(
		notesBuf: GpuBuffer,
		rootCount: number,
		maskLo: number,
		maskHi: number,
		maxDirty?: number,
		noteOffset?: number,
	): Promise<{ readonly totalDirty: number; readonly indices: Uint32Array } | null>;
	/** Scatter updated dirty notes from `srcNotesBuf` into `dstNotesBuf[dstOffset + dirtyIndices[i]]`. */
	scatterNotes(input: {
		readonly srcNotesBuf: GpuBuffer;
		readonly dstNotesBuf: GpuBuffer;
		readonly dirtyIndices: Uint32Array;
		readonly dstOffset: number;
		readonly srcOffset?: number;
	}): Promise<boolean>;
	/**
	 * Reduce GPU-resident `accumLeaf` into GPU-resident `meanLeafOut` (stays on GPU!)
	 * and return compact `[replicates × domainCount × 3]` domain totals (tiny ~2 KB readback).
	 */
	reduceLeafStats(input: {
		readonly accumLeaf: GpuBuffer;
		readonly leafDomain: GpuBuffer;
		readonly meanLeafOut: GpuBuffer;
		readonly leafCount: number;
		readonly replicates: number;
		readonly domainCount: number;
		readonly invQuantum: number;
		readonly rootsPerReplicate: number;
		readonly domainQuantum: number;
	}): Promise<Float64Array | null>;
	/** Compact ONLY lit U leaves on GPU (8 u32 i64 moments + 36 f32 bands = 44 u32/leaf). */
	compactLitU(
		accumU: GpuBuffer,
		leafCount: number,
		invUQ?: number,
	): Promise<{
		readonly litIndices: Uint32Array;
		readonly uWords: Uint32Array;
		readonly mappedBytes: number;
	} | null>;
	/** Compact ONLY nonzero (rep, leaf) entries from `accumLeaf` on GPU and read back only lit entries. */
	compactLitLeaves(
		accumLeaf: GpuBuffer,
		replicates: number,
		leafCount: number,
	): Promise<{
		readonly keys: Uint32Array;
		readonly leafWords: Uint32Array;
		readonly mappedBytes: number;
	} | null>;
};

export async function createResidentFieldGpuOps(
	device: GpuDevice,
	capacity?: OpticalCapacity,
): Promise<ResidentFieldGpuOps> {
	const module = device.createShaderModule({ code: RESIDENT_FIELD_OPS_WGSL });
	const [
		addSparsePipeline,
		filterPipeline,
		scatterPipeline,
		reducePipeline,
		compactUPipeline,
		compactLeafPipeline,
	] = await Promise.all([
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'addSparseI64' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'filterDirtyNotes' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'scatterNotes' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'reduceLeafStats' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'compactLitU' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'compactLitLeaves' },
		}),
	]);
	const addLayout = addSparsePipeline.getBindGroupLayout(0);
	const filterLayout = filterPipeline.getBindGroupLayout(0);
	const scatterLayout = scatterPipeline.getBindGroupLayout(0);
	const reduceLayout = reducePipeline.getBindGroupLayout(0);
	const compactULayout = compactUPipeline.getBindGroupLayout(0);
	const compactLeafLayout = compactLeafPipeline.getBindGroupLayout(0);

	return {
		device,
		async addSparseI64(target, targetSlots, packedDeltas) {
			const count = Math.floor(packedDeltas.length / 4);
			if (count === 0) return true;
			const dBytes = Math.max(16, packedDeltas.byteLength);
			const lease =
				capacity?.reserve('gpu-resident-field-ops', { gpu: 16 + dBytes, cpu: 0 }, 'job-scratch') ??
				null;
			if (capacity && !lease) return false;
			const buffers: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const ok = await hasRoom(device, () => {
					buffers.push(device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to }));
					buffers.push(
						device.createBuffer({
							size: dBytes,
							usage: USAGE.storage | USAGE.to,
						}),
					);
				});
				if (!ok) return false;
				const [uBuf, dBuf] = buffers;
				device.queue.writeBuffer(uBuf!, 0, Uint32Array.of(count, 0, targetSlots, 0));
				device.queue.writeBuffer(dBuf!, 0, packedDeltas);
				group = device.createBindGroup({
					layout: addLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf! } },
						{ binding: 1, resource: { buffer: dBuf! } },
						{ binding: 2, resource: { buffer: target } },
					],
				});
				const enc = device.createCommandEncoder();
				const pass = enc.beginComputePass();
				pass.setPipeline(addSparsePipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(count / 64));
				pass.end();
				device.queue.submit([enc.finish()]);
				await device.queue.onSubmittedWorkDone();
				return true;
			} finally {
				releaseGpuObject(device, group);
				for (const b of buffers) b.destroy();
				lease?.release();
			}
		},

		async filterDirtyNotes(
			notesBuf,
			rootCount,
			maskLo,
			maskHi,
			maxDirty = rootCount,
			noteOffset = 0,
		) {
			if (rootCount === 0) return { totalDirty: 0, indices: new Uint32Array(0) };
			const cap = Math.max(1, maxDirty);
			const outBytes = (1 + cap) * 4;
			const lease =
				capacity?.reserve(
					'gpu-resident-field-ops',
					{ gpu: 32 + 2 * outBytes, cpu: outBytes },
					'job-scratch',
				) ?? null;
			if (capacity && !lease) return null;
			const buffers: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const ok = await hasRoom(device, () => {
					buffers.push(device.createBuffer({ size: 32, usage: USAGE.uniform | USAGE.to }));
					buffers.push(
						device.createBuffer({ size: outBytes, usage: USAGE.storage | USAGE.from | USAGE.to }),
					);
					buffers.push(
						device.createBuffer({
							size: outBytes,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:dirty-filter',
						}),
					);
				});
				if (!ok) return null;
				const [uBuf, dirtyBuf, readBuf] = buffers;
				device.queue.writeBuffer(
					uBuf!,
					0,
					Uint32Array.of(rootCount, maskLo >>> 0, maskHi >>> 0, cap, noteOffset >>> 0, 0, 0, 0),
				);
				group = device.createBindGroup({
					layout: filterLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf! } },
						{ binding: 1, resource: { buffer: notesBuf } },
						{ binding: 2, resource: { buffer: dirtyBuf! } },
					],
				});
				const enc = device.createCommandEncoder();
				enc.clearBuffer(dirtyBuf!, 0, 4);
				const pass = enc.beginComputePass();
				pass.setPipeline(filterPipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(rootCount / 64));
				pass.end();
				enc.copyBufferToBuffer(dirtyBuf!, 0, readBuf!, 0, outBytes);
				device.queue.submit([enc.finish()]);
				await readBuf!.mapAsync(MAP_READ, 0, outBytes);
				const words = new Uint32Array(readBuf!.getMappedRange(0, outBytes)).slice();
				readBuf!.unmap();
				const totalDirty = words[0]!;
				const kept = Math.min(totalDirty, cap);
				return { totalDirty, indices: words.slice(1, 1 + kept) };
			} finally {
				releaseGpuObject(device, group);
				for (const b of buffers) b.destroy();
				lease?.release();
			}
		},

		async scatterNotes({ srcNotesBuf, dstNotesBuf, dirtyIndices, dstOffset, srcOffset = 0 }) {
			const count = dirtyIndices.length;
			if (count === 0) return true;
			const idxBytes = Math.max(16, dirtyIndices.byteLength);
			const lease =
				capacity?.reserve(
					'gpu-resident-field-ops',
					{ gpu: 16 + idxBytes, cpu: 0 },
					'job-scratch',
				) ?? null;
			if (capacity && !lease) return false;
			const buffers: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const ok = await hasRoom(device, () => {
					buffers.push(device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to }));
					buffers.push(
						device.createBuffer({
							size: Math.max(16, dirtyIndices.byteLength),
							usage: USAGE.storage | USAGE.to,
						}),
					);
				});
				if (!ok) return false;
				const [uBuf, idxBuf] = buffers;
				device.queue.writeBuffer(
					uBuf!,
					0,
					Uint32Array.of(count, dstOffset >>> 0, srcOffset >>> 0, 0),
				);
				device.queue.writeBuffer(idxBuf!, 0, dirtyIndices);
				group = device.createBindGroup({
					layout: scatterLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf! } },
						{ binding: 1, resource: { buffer: srcNotesBuf } },
						{ binding: 2, resource: { buffer: idxBuf! } },
						{ binding: 3, resource: { buffer: dstNotesBuf } },
					],
				});
				const enc = device.createCommandEncoder();
				const pass = enc.beginComputePass();
				pass.setPipeline(scatterPipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(count / 64));
				pass.end();
				device.queue.submit([enc.finish()]);
				return true;
			} finally {
				releaseGpuObject(device, group);
				for (const b of buffers) b.destroy();
				lease?.release();
			}
		},

		async reduceLeafStats({
			accumLeaf,
			leafDomain,
			meanLeafOut,
			leafCount,
			replicates,
			domainCount,
			invQuantum,
			rootsPerReplicate,
			domainQuantum,
		}) {
			const totalSlots = Math.max(1, replicates * domainCount * 3);
			const domBytes = totalSlots * 8;
			const lease =
				capacity?.reserve(
					'gpu-resident-field-ops',
					{ gpu: 32 + 2 * domBytes, cpu: domBytes },
					'job-scratch',
				) ?? null;
			if (capacity && !lease) return null;
			const buffers: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const ok = await hasRoom(device, () => {
					buffers.push(device.createBuffer({ size: 32, usage: USAGE.uniform | USAGE.to }));
					buffers.push(
						device.createBuffer({ size: domBytes, usage: USAGE.storage | USAGE.from | USAGE.to }),
					);
					buffers.push(
						device.createBuffer({
							size: domBytes,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-resident-field:domain-totals',
						}),
					);
				});
				if (!ok) return null;
				const [uBuf, domBuf, readBuf] = buffers;
				const uWords = new Uint32Array(8);
				uWords.set([leafCount, replicates, domainCount, 0], 0);
				new Float32Array(uWords.buffer).set(
					[
						invQuantum,
						1 / Math.max(1, rootsPerReplicate),
						1 / Math.max(1, replicates),
						domainQuantum,
					],
					4,
				);
				device.queue.writeBuffer(uBuf!, 0, uWords);
				group = device.createBindGroup({
					layout: reduceLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf! } },
						{ binding: 1, resource: { buffer: accumLeaf } },
						{ binding: 2, resource: { buffer: leafDomain } },
						{ binding: 3, resource: { buffer: meanLeafOut } },
						{ binding: 4, resource: { buffer: domBuf! } },
					],
				});
				const enc = device.createCommandEncoder();
				enc.clearBuffer(domBuf!, 0, domBytes);
				const pass = enc.beginComputePass();
				pass.setPipeline(reducePipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(leafCount / 64));
				pass.end();
				enc.copyBufferToBuffer(domBuf!, 0, readBuf!, 0, domBytes);
				device.queue.submit([enc.finish()]);
				await readBuf!.mapAsync(MAP_READ, 0, domBytes);
				const words = new Uint32Array(readBuf!.getMappedRange(0, domBytes)).slice();
				readBuf!.unmap();
				const totals = new Float64Array(replicates * domainCount * 3);
				const invDomQ = 1 / domainQuantum;
				for (let i = 0; i < totals.length; i++) {
					totals[i] = limbsToSigned(words[2 * i]!, words[2 * i + 1]!) * invDomQ;
				}
				return totals;
			} finally {
				releaseGpuObject(device, group);
				for (const b of buffers) b.destroy();
				lease?.release();
			}
		},

		async compactLitU(accumU, leafCount, invUQ = 1) {
			if (leafCount === 0) {
				return { litIndices: new Uint32Array(0), uWords: new Uint32Array(0), mappedBytes: 0 };
			}
			const headerBytes = (1 + leafCount) * 4;
			const dataBytes = Math.max(16, leafCount * 44 * 4);
			const baseGpu = 32 + headerBytes + dataBytes;
			const lease =
				capacity?.reserve('gpu-resident-field-ops', { gpu: baseGpu, cpu: 0 }, 'job-scratch') ??
				null;
			if (capacity && !lease) return null;
			let readLease: ReturnType<OpticalCapacity['reserve']> = null;
			const buffers: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const rw = USAGE.storage | USAGE.from | USAGE.to;
				let uBuf!: GpuBuffer;
				let headerBuf!: GpuBuffer;
				let dataBuf!: GpuBuffer;
				let countRead!: GpuBuffer;
				let idxRead!: GpuBuffer;
				let dataRead!: GpuBuffer;
				const ok = await hasRoom(device, () => {
					uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
					headerBuf = device.createBuffer({ size: headerBytes, usage: rw });
					dataBuf = device.createBuffer({ size: dataBytes, usage: rw });
					countRead = device.createBuffer({
						size: 16,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-resident-field:compact-u-count',
					});
					buffers.push(uBuf, headerBuf, dataBuf, countRead);
				});
				if (!ok) return null;
				const invUQWords = new Uint32Array(Float32Array.of(invUQ).buffer)[0]!;
				device.queue.writeBuffer(uBuf, 0, Uint32Array.of(leafCount, leafCount, invUQWords, 0));
				group = device.createBindGroup({
					layout: compactULayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf } },
						{ binding: 1, resource: { buffer: accumU } },
						{ binding: 2, resource: { buffer: headerBuf } },
						{ binding: 3, resource: { buffer: dataBuf } },
					],
				});
				const enc = device.createCommandEncoder();
				enc.clearBuffer(headerBuf, 0, 4);
				const pass = enc.beginComputePass();
				pass.setPipeline(compactUPipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(leafCount / 64));
				pass.end();
				enc.copyBufferToBuffer(headerBuf, 0, countRead, 0, 4);
				device.queue.submit([enc.finish()]);
				await countRead.mapAsync(MAP_READ, 0, 4);
				const litCount = Math.min(leafCount, new Uint32Array(countRead.getMappedRange(0, 4))[0]!);
				countRead.unmap();
				if (litCount === 0) {
					return { litIndices: new Uint32Array(0), uWords: new Uint32Array(0), mappedBytes: 4 };
				}
				const idxBytes = litCount * 4;
				const uBytes = litCount * 44 * 4;
				readLease =
					capacity?.reserve(
						'gpu-resident-field-ops',
						{ gpu: idxBytes + uBytes, cpu: idxBytes + uBytes },
						'job-scratch',
					) ?? null;
				if (capacity && !readLease) return null;
				const ok2 = await hasRoom(device, () => {
					idxRead = device.createBuffer({
						size: idxBytes,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-resident-field:compact-u-idx',
					});
					dataRead = device.createBuffer({
						size: uBytes,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-resident-field:compact-u',
					});
					buffers.push(idxRead, dataRead);
				});
				if (!ok2) return null;
				const enc2 = device.createCommandEncoder();
				enc2.copyBufferToBuffer(headerBuf, 4, idxRead, 0, idxBytes);
				enc2.copyBufferToBuffer(dataBuf, 0, dataRead, 0, uBytes);
				device.queue.submit([enc2.finish()]);
				await Promise.all([
					idxRead.mapAsync(MAP_READ, 0, idxBytes),
					dataRead.mapAsync(MAP_READ, 0, uBytes),
				]);
				const litIndices = new Uint32Array(idxRead.getMappedRange(0, idxBytes)).slice();
				const uWords = new Uint32Array(dataRead.getMappedRange(0, uBytes)).slice();
				idxRead.unmap();
				dataRead.unmap();
				return { litIndices, uWords, mappedBytes: 4 + idxBytes + uBytes };
			} finally {
				releaseGpuObject(device, group);
				for (const b of buffers) b.destroy();
				readLease?.release();
				lease?.release();
			}
		},

		async compactLitLeaves(accumLeaf, replicates, leafCount) {
			const total = replicates * leafCount;
			if (total === 0) {
				return { keys: new Uint32Array(0), leafWords: new Uint32Array(0), mappedBytes: 0 };
			}
			const headerBytes = (1 + total) * 4;
			const dataBytes = Math.max(16, total * 6 * 4);
			const baseGpu = 32 + headerBytes + dataBytes;
			const lease =
				capacity?.reserve('gpu-resident-field-ops', { gpu: baseGpu, cpu: 0 }, 'job-scratch') ??
				null;
			if (capacity && !lease) return null;
			let readLease: ReturnType<OpticalCapacity['reserve']> = null;
			const buffers: GpuBuffer[] = [];
			let group: unknown = null;
			try {
				const rw = USAGE.storage | USAGE.from | USAGE.to;
				let uBuf!: GpuBuffer;
				let headerBuf!: GpuBuffer;
				let dataBuf!: GpuBuffer;
				let countRead!: GpuBuffer;
				let keyRead!: GpuBuffer;
				let dataRead!: GpuBuffer;
				const ok = await hasRoom(device, () => {
					uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
					headerBuf = device.createBuffer({ size: headerBytes, usage: rw });
					dataBuf = device.createBuffer({ size: dataBytes, usage: rw });
					countRead = device.createBuffer({
						size: 16,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-resident-field:compact-leaves-count',
					});
					buffers.push(uBuf, headerBuf, dataBuf, countRead);
				});
				if (!ok) return null;
				device.queue.writeBuffer(uBuf, 0, Uint32Array.of(leafCount, replicates, total, 0));
				group = device.createBindGroup({
					layout: compactLeafLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf } },
						{ binding: 1, resource: { buffer: accumLeaf } },
						{ binding: 2, resource: { buffer: headerBuf } },
						{ binding: 3, resource: { buffer: dataBuf } },
					],
				});
				const enc = device.createCommandEncoder();
				enc.clearBuffer(headerBuf, 0, 4);
				const pass = enc.beginComputePass();
				pass.setPipeline(compactLeafPipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(total / 64));
				pass.end();
				enc.copyBufferToBuffer(headerBuf, 0, countRead, 0, 4);
				device.queue.submit([enc.finish()]);
				await countRead.mapAsync(MAP_READ, 0, 4);
				const litCount = Math.min(total, new Uint32Array(countRead.getMappedRange(0, 4))[0]!);
				countRead.unmap();
				if (litCount === 0) {
					return { keys: new Uint32Array(0), leafWords: new Uint32Array(0), mappedBytes: 4 };
				}
				const keyBytes = litCount * 4;
				const leafBytes = litCount * 6 * 4;
				readLease =
					capacity?.reserve(
						'gpu-resident-field-ops',
						{ gpu: keyBytes + leafBytes, cpu: keyBytes + leafBytes },
						'job-scratch',
					) ?? null;
				if (capacity && !readLease) return null;
				const ok2 = await hasRoom(device, () => {
					keyRead = device.createBuffer({
						size: keyBytes,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-resident-field:compact-leaves-keys',
					});
					dataRead = device.createBuffer({
						size: leafBytes,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-resident-field:compact-leaves',
					});
					buffers.push(keyRead, dataRead);
				});
				if (!ok2) return null;
				const enc2 = device.createCommandEncoder();
				enc2.copyBufferToBuffer(headerBuf, 4, keyRead, 0, keyBytes);
				enc2.copyBufferToBuffer(dataBuf, 0, dataRead, 0, leafBytes);
				device.queue.submit([enc2.finish()]);
				await Promise.all([
					keyRead.mapAsync(MAP_READ, 0, keyBytes),
					dataRead.mapAsync(MAP_READ, 0, leafBytes),
				]);
				const keys = new Uint32Array(keyRead.getMappedRange(0, keyBytes)).slice();
				const leafWords = new Uint32Array(dataRead.getMappedRange(0, leafBytes)).slice();
				keyRead.unmap();
				dataRead.unmap();
				return { keys, leafWords, mappedBytes: 4 + keyBytes + leafBytes };
			} finally {
				releaseGpuObject(device, group);
				for (const b of buffers) b.destroy();
				readLease?.release();
				lease?.release();
			}
		},
	};
}
