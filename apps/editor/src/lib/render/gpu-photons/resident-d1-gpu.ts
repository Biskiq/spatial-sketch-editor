/**
 * G4 CP3B · GPU-resident Q projection onto D1 patches and certified globally
 * coupled D1 return `(I - K) B = b` on the Canvas device.
 *
 * Implements the Brief A / g4-synthesis contract:
 * - Packs the frozen reciprocal operator `K = diag(ρ) F` as CSR `(u32 col, f32 weight)`.
 * - Computes the exact FP64 packed-input operator perturbation norm
 *     `ε_K = max_i Σ_j |K_fp64,ij − K_packed,ij| · (w_j / w_i)`
 *   so the a-posteriori global weighted residual certificate
 *     `bound = peakWeight · (max_i(|r_packed,i| / w_i) + ε_K · max_j(|B_j| / w_j)) / (1 − q_w)`
 *   strictly bounds the TRUE FP64 solution error `‖B_gpu − B_exact‖_∞`.
 * - Supports global edit correction `(I − K_new) δ = b_new − (I − K_new) B_seed`
 *   with the exact same weighted global certificate.
 * - Fails closed (returns `certified: false`) whenever `q_w >= 1`, non-finite values
 *   appear, or the certified bound exceeds tolerance so the caller falls back to CPU FP64
 *   or withholds cleanly.
 */
import { FOLDED, folded, groupsOf, PLACE } from '../gpu-view/folding';
import type { Operator } from '../diffuse/operator';
import { operatorValue } from '../diffuse/operator';
import {
	exchangeMultiply,
	residual as fp64Residual,
	weights as fp64Weights,
} from '../diffuse/solve';
import { hasRoom, MAP_READ, USAGE, type GpuBuffer, type GpuDevice } from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import type { OpticalCapacity } from '../optics/capacity';
import { createKeptRestrictions, type HeldRestriction } from './kept-restrictions';

/** Packed CSR representation of `K = diag(ρ) F` using `(u32 col, f32 weight)` rows. */
export type PackedGpuD1Operator = {
	readonly n: number;
	readonly nnz: number;
	readonly rowPtr: Uint32Array;
	readonly col: Uint32Array;
	/** Packed `f32` exchange entries `[nnz * 3]` (RGB K weights `rho_i * F_ij`). */
	readonly kWeight: Float32Array;
	/** Per-channel weight vector `w = Σ_{k<64} K^k 1` (`[3 * n]`). */
	readonly w: Float64Array;
	readonly wF32: Float32Array;
	readonly q: number;
	readonly peakWeight: number;
	/** Exact FP64 weighted operator perturbation norm `max_i Σ_j |K_fp64 - K_packed| * w_j / w_i`. */
	readonly packedPerturbationNorm: number;
	readonly withheld: Uint8Array;
};

/**
 * Pack an exact FP64 D1 operator `(op, rho)` into GPU CSR `(u32 col, f32 kWeight)`
 * and compute the exact weighted perturbation bound `ε_K` against FP64.
 */
export function packD1OperatorForGpu(
	op: Operator,
	rho: Float64Array,
	withheld: Uint8Array = new Uint8Array(op.n),
): PackedGpuD1Operator {
	const { n, rowPtr, col } = op;
	const nnz = rowPtr[n]!;
	const { w, q } = fp64Weights(op, rho, withheld);
	let peakWeight = 0;
	for (let i = 0; i < w.length; i++) {
		if (w[i]! > peakWeight) peakWeight = w[i]!;
	}
	const wF32 = Float32Array.from(w);
	const kWeight = new Float32Array(Math.max(1, nnz) * 3);
	let packedPerturbationNorm = 0;

	for (let i = 0; i < n; i++) {
		const isWithheld = withheld[i] !== 0;
		const e0 = rowPtr[i]!;
		const e1 = rowPtr[i + 1]!;
		let err0 = 0;
		let err1 = 0;
		let err2 = 0;
		for (let e = e0; e < e1; e++) {
			const j = col[e]!;
			const k0 = isWithheld ? 0 : rho[i * 3]! * operatorValue(op, e, 0);
			const k1 = isWithheld ? 0 : rho[i * 3 + 1]! * operatorValue(op, e, 1);
			const k2 = isWithheld ? 0 : rho[i * 3 + 2]! * operatorValue(op, e, 2);
			const f0 = Math.fround(k0);
			const f1 = Math.fround(k1);
			const f2 = Math.fround(k2);
			kWeight[e * 3] = f0;
			kWeight[e * 3 + 1] = f1;
			kWeight[e * 3 + 2] = f2;
			err0 += Math.abs(k0 - f0) * w[j * 3]!;
			err1 += Math.abs(k1 - f1) * w[j * 3 + 1]!;
			err2 += Math.abs(k2 - f2) * w[j * 3 + 2]!;
		}
		if (!isWithheld) {
			const p0 = err0 / Math.max(1e-30, w[i * 3]!);
			const p1 = err1 / Math.max(1e-30, w[i * 3 + 1]!);
			const p2 = err2 / Math.max(1e-30, w[i * 3 + 2]!);
			packedPerturbationNorm = Math.max(packedPerturbationNorm, p0, p1, p2);
		}
	}

	return {
		n,
		nnz,
		rowPtr: Uint32Array.from(rowPtr),
		col: Uint32Array.from(col),
		kWeight,
		w,
		wF32,
		q,
		peakWeight,
		packedPerturbationNorm,
		withheld: Uint8Array.from(withheld),
	};
}

/**
 * Evaluate exact CPU reference on the packed `(u32 col, f32 kWeight)` rows (identical
 * arithmetic inputs as the GPU) to certify worker-FP64 vs worker-packed vs GPU parity.
 */
export function solvePackedD1CpuReference(
	packed: PackedGpuD1Operator,
	b: Float64Array,
	x0: Float64Array | null,
	tolerance: number,
	maxIterations = 128,
): {
	readonly x: Float64Array;
	readonly residualInf: number;
	readonly weightedResidual: number;
	readonly certifiedBound: number;
	readonly iterations: number;
} {
	const { n, rowPtr, col, kWeight, w, q, peakWeight, packedPerturbationNorm, withheld } = packed;
	const x = x0 ? Float64Array.from(x0) : Float64Array.from(b);
	const next = new Float64Array(3 * n);
	let iterations = 0;
	let weightedResidual = Infinity;
	let residualInf = Infinity;
	let maxWeightedX = 0;

	const evalRes = () => {
		weightedResidual = 0;
		residualInf = 0;
		maxWeightedX = 0;
		for (let i = 0; i < n; i++) {
			if (withheld[i]) {
				x[i * 3] = x[i * 3 + 1] = x[i * 3 + 2] = 0;
				continue;
			}
			let s0 = 0,
				s1 = 0,
				s2 = 0;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
				const j = col[e]! * 3;
				s0 += kWeight[e * 3]! * x[j]!;
				s1 += kWeight[e * 3 + 1]! * x[j + 1]!;
				s2 += kWeight[e * 3 + 2]! * x[j + 2]!;
			}
			const r0 = b[i * 3]! + s0 - x[i * 3]!;
			const r1 = b[i * 3 + 1]! + s1 - x[i * 3 + 1]!;
			const r2 = b[i * 3 + 2]! + s2 - x[i * 3 + 2]!;
			residualInf = Math.max(residualInf, Math.abs(r0), Math.abs(r1), Math.abs(r2));
			weightedResidual = Math.max(
				weightedResidual,
				Math.abs(r0) / w[i * 3]!,
				Math.abs(r1) / w[i * 3 + 1]!,
				Math.abs(r2) / w[i * 3 + 2]!,
			);
			maxWeightedX = Math.max(
				maxWeightedX,
				Math.abs(x[i * 3]!) / w[i * 3]!,
				Math.abs(x[i * 3 + 1]!) / w[i * 3 + 1]!,
				Math.abs(x[i * 3 + 2]!) / w[i * 3 + 2]!,
			);
			next[i * 3] = b[i * 3]! + s0;
			next[i * 3 + 1] = b[i * 3 + 1]! + s1;
			next[i * 3 + 2] = b[i * 3 + 2]! + s2;
		}
	};

	let scale = 0;
	for (let k = 0; k < b.length; k++) scale = Math.max(scale, Math.abs(b[k]!));

	for (let it = 0; it < maxIterations; it++) {
		evalRes();
		const target = tolerance * Math.max(scale, maxWeightedX * peakWeight, 1e-30);
		const bound =
			q < 1
				? (peakWeight * (weightedResidual + packedPerturbationNorm * maxWeightedX)) / (1 - q)
				: Infinity;
		if (bound <= target) break;
		x.set(next);
		iterations++;
	}
	evalRes();
	const certifiedBound =
		q < 1
			? (peakWeight * (weightedResidual + packedPerturbationNorm * maxWeightedX)) / (1 - q)
			: Infinity;
	return { x, residualInf, weightedResidual, certifiedBound, iterations };
}

/** Compute exact FP64 true residual `b + K_fp64 * x - x` for cross-verification. */
export function exactFp64ResidualCheck(
	op: Operator,
	rho: Float64Array,
	b: Float64Array,
	x: Float64Array,
	w: Float64Array,
	q: number,
	peakWeight: number,
): { readonly residualInf: number; readonly exactBound: number } {
	const r = new Float64Array(b.length);
	const residualInf = fp64Residual(op, rho, b, x, r);
	let weighted = 0;
	for (let k = 0; k < r.length; k++) {
		weighted = Math.max(weighted, Math.abs(r[k]!) / Math.max(1e-30, w[k]!));
	}
	const exactBound = q < 1 ? (peakWeight * weighted) / (1 - q) : Infinity;
	return { residualInf, exactBound };
}

/**
 * WGSL compute suite for GPU-resident Q projection and coupled D1 solve + certification:
 * 1. `projectQToPatches`: `b_caustic[p] = Σ_{e in row(p)} areaShare[e] * rho[cell] * E_c[cell]`
 * 2. `d1JacobiStep`: `xNext[i] = b[i] + Σ_{e in row(i)} kWeight[e] * xCur[col[e]]`
 * 3. `d1CertifyResidual`: computes `r[i] = b[i] + (K x)[i] - x[i]` and per-workgroup
 *    reductions of `max(|r|/w)`, `max(|x|/w)`, `max(|r|)`, and `nonFinite`.
 */
export const RESIDENT_D1_WGSL = /* wgsl */ `
struct ProjectUniforms {
	patchCount: u32,
	_p0: u32,
	_p1: u32,
	_p2: u32,
}

@group(0) @binding(0) var<uniform> pu: ProjectUniforms;
@group(0) @binding(1) var<storage, read> pRowPtr: array<u32>;
@group(0) @binding(2) var<storage, read> pCellIdx: array<u32>;
@group(0) @binding(3) var<storage, read> pAreaShare: array<f32>;
@group(0) @binding(4) var<storage, read> cellRho: array<f32>;
@group(0) @binding(5) var<storage, read> cellIrradiance: array<f32>;
@group(0) @binding(6) var<storage, read_write> causticRhsOut: array<f32>;

@compute @workgroup_size(64) fn projectQToPatches(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= pu.patchCount) { return; }
	let p = g.x;
	var sumRhs = vec3f(0.0);
	var sumInc = vec3f(0.0);
	var sumRho = vec3f(0.0);
	let e0 = pRowPtr[p];
	let e1 = pRowPtr[p + 1u];
	for (var e = e0; e < e1; e++) {
		let c = pCellIdx[e];
		let share = pAreaShare[e];
		let r = vec3f(cellRho[c * 3u], cellRho[c * 3u + 1u], cellRho[c * 3u + 2u]);
		let irr = vec3f(cellIrradiance[c * 3u], cellIrradiance[c * 3u + 1u], cellIrradiance[c * 3u + 2u]);
		let lit = share * irr;
		sumInc += lit;
		sumRhs += lit * r;
		sumRho += share * r;
	}
	let naive = sumInc * sumRho;
	let o = p * 9u;
	causticRhsOut[o] = sumRhs.x;
	causticRhsOut[o + 1u] = sumRhs.y;
	causticRhsOut[o + 2u] = sumRhs.z;
	causticRhsOut[o + 3u] = sumInc.x;
	causticRhsOut[o + 4u] = sumInc.y;
	causticRhsOut[o + 5u] = sumInc.z;
	causticRhsOut[o + 6u] = naive.x;
	causticRhsOut[o + 7u] = naive.y;
	causticRhsOut[o + 8u] = naive.z;
}

struct D1Uniforms {
	patchCount: u32,
	mode: u32,
	_p0: u32,
	_p1: u32,
}

@group(0) @binding(0) var<uniform> du: D1Uniforms;
@group(0) @binding(1) var<storage, read> rowPtr: array<u32>;
@group(0) @binding(2) var<storage, read> colIdx: array<u32>;
@group(0) @binding(3) var<storage, read> kWeight: array<f32>;
@group(0) @binding(4) var<storage, read> rhsIn: array<f32>;
@group(0) @binding(5) var<storage, read> weightW: array<f32>;
@group(0) @binding(6) var<storage, read> xIn: array<f32>;
@group(0) @binding(7) var<storage, read_write> xOut: array<f32>;
/** Per-patch stats for certification reduction: [maxWeightedR, maxWeightedX, maxAbsR, bad] */
@group(0) @binding(8) var<storage, read_write> statsOut: array<vec4f>;

@compute @workgroup_size(64) fn d1JacobiStep(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= du.patchCount) { return; }
	let i = g.x;
	let e0 = rowPtr[i];
	let e1 = rowPtr[i + 1u];
	var s = vec3f(0.0);
	for (var e = e0; e < e1; e++) {
		let j = colIdx[e] * 3u;
		let k3 = e * 3u;
		s.x += kWeight[k3] * xIn[j];
		s.y += kWeight[k3 + 1u] * xIn[j + 1u];
		s.z += kWeight[k3 + 2u] * xIn[j + 2u];
	}
	let b = vec3f(rhsIn[i * 3u], rhsIn[i * 3u + 1u], rhsIn[i * 3u + 2u]);
	let nx = b + s;
	if (du.mode == 0u) {
		xOut[i * 3u] = nx.x;
		xOut[i * 3u + 1u] = nx.y;
		xOut[i * 3u + 2u] = nx.z;
	} else {
		let cur = vec3f(xIn[i * 3u], xIn[i * 3u + 1u], xIn[i * 3u + 2u]);
		let r = nx - cur;
		let w = max(vec3f(1e-30), vec3f(weightW[i * 3u], weightW[i * 3u + 1u], weightW[i * 3u + 2u]));
		let absR = abs(r);
		let wr = absR / w;
		let wx = abs(cur) / w;
		let maxWR = max(wr.x, max(wr.y, wr.z));
		let maxWX = max(wx.x, max(wx.y, wx.z));
		let maxR = max(absR.x, max(absR.y, absR.z));
		let okFinite = (cur.x == cur.x) && (cur.y == cur.y) && (cur.z == cur.z)
			&& (r.x == r.x) && (r.y == r.y) && (r.z == r.z);
		statsOut[i] = vec4f(maxWR, maxWX, maxR, select(1.0, 0.0, okFinite));
	}
}

@group(0) @binding(0) var<uniform> ru: D1Uniforms;
@group(0) @binding(1) var<storage, read> perPatchStats: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> reducedStats: array<vec4f>;

@compute @workgroup_size(1) fn reduceD1Stats() {
	var maxWR = 0.0f;
	var maxWX = 0.0f;
	var maxR = 0.0f;
	var bad = 0.0f;
	for (var i = 0u; i < ru.patchCount; i++) {
		let s = perPatchStats[i];
		if (s.x > maxWR) { maxWR = s.x; }
		if (s.y > maxWX) { maxWX = s.y; }
		if (s.z > maxR) { maxR = s.z; }
		if (s.w > 0.0) { bad = 1.0; }
	}
	reducedStats[0] = vec4f(maxWR, maxWX, maxR, bad);
}
`;

export type GpuD1Solution = {
	readonly certified: boolean;
	readonly status: 'converged' | 'unconverged' | 'unbounded' | 'invalid';
	readonly x: Float64Array;
	readonly residualInf: number;
	readonly weightedResidual: number;
	readonly perturbationContribution: number;
	readonly certifiedBound: number;
	readonly q: number;
	readonly iterations: number;
	readonly milliseconds: number;
};

export type GpuD1Solver = {
	readonly device: GpuDevice;
	/** Project GPU/CPU reconstructed Q irradiance onto D1 patches on the Canvas GPU. */
	projectQToPatches(input: {
		readonly patchCount: number;
		readonly rowPtr: Uint32Array;
		readonly cellIdx: Uint32Array;
		readonly areaShare: Float32Array;
		readonly cellRho: Float32Array;
		readonly cellIrradiance?: Float32Array;
		readonly gpuCellIrradiance?: GpuBuffer;
	}): Promise<Float64Array | null>;
	projectQToPatchesFull(input: {
		readonly patchCount: number;
		readonly rowPtr: Uint32Array;
		readonly cellIdx: Uint32Array;
		readonly areaShare: Float32Array;
		readonly cellRho: Float32Array;
		readonly cellIrradiance?: Float32Array;
		readonly gpuCellIrradiance?: GpuBuffer;
	}): Promise<{
		readonly rhs: Float64Array;
		readonly incident: Float64Array;
		readonly naiveProduct: Float64Array;
	} | null>;
	/**
	 * Solve `(I - K) B = b` (or global edit correction `(I - K) δ = b - (I - K) B_seed`)
	 * on the Canvas GPU and certify with the global weighted residual + packed perturbation bound.
	 */
	solve(input: {
		readonly packed: PackedGpuD1Operator;
		readonly b: Float64Array;
		readonly seed?: Float64Array | null;
		readonly tolerance: number;
		readonly maxIterations?: number;
	}): Promise<GpuD1Solution | null>;
	/** What was kept of how cells share themselves out among patches. */
	restrictions(): { made: number; reused: number; writtenBytes: number; kept: number };
	/** Destroy cached operator buffers and release their capacity lease. */
	release(): void;
};

export async function createGpuD1Solver(
	device: GpuDevice,
	capacity?: OpticalCapacity,
): Promise<GpuD1Solver> {
	const module = device.createShaderModule({ code: RESIDENT_D1_WGSL });
	const [projectPipeline, stepPipeline, reducePipeline] = await Promise.all([
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'projectQToPatches' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'd1JacobiStep' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'reduceD1Stats' },
		}),
	]);
	const projectLayout = projectPipeline.getBindGroupLayout(0);
	const stepLayout = stepPipeline.getBindGroupLayout(0);
	const reduceLayout = reducePipeline.getBindGroupLayout(0);

	// Cache at most one active static packed D1 operator CSR on the Canvas GPU, fully charged to I2.
	type CachedD1Op = {
		readonly key: PackedGpuD1Operator;
		readonly rowPtr: GpuBuffer;
		readonly col: GpuBuffer;
		readonly kWeight: GpuBuffer;
		readonly weightW: GpuBuffer;
		readonly lease: ReturnType<OpticalCapacity['reserve']>;
		readonly cacheId: string;
		inUse: number;
	};
	let cachedOp: CachedD1Op | null = null;
	let opSerial = 0;
	let lost = false;

	/** Its buffers go with the last solve that reads them. */
	function letOpGo(op: CachedD1Op): void {
		void letGo(device, {
			buffers: [op.rowPtr, op.col, op.kWeight, op.weightW],
			leases: [op.lease],
		});
	}
	function dropCachedOp(): void {
		const cur = cachedOp;
		if (!cur) return;
		cachedOp = null;
		capacity?.unregisterCache(cur.cacheId);
		if (cur.inUse === 0) letOpGo(cur);
	}
	function leaveOp(op: CachedD1Op): void {
		op.inUse--;
		if (op.inUse === 0 && cachedOp !== op) letOpGo(op);
	}

	const restrictions = createKeptRestrictions(device, capacity);
	/** Raised by each release: an operator asked for before one is not installed after it. */
	let released = 0;
	void device.lost.then(() => {
		lost = true;
		dropCachedOp();
		restrictions.clear(true);
	});

	async function ensureOperator(packed: PackedGpuD1Operator): Promise<CachedD1Op | null> {
		if (lost) return null;
		if (cachedOp && cachedOp.key === packed) {
			cachedOp.inUse++;
			capacity?.touchCache(cachedOp.cacheId);
			return cachedOp;
		}
		dropCachedOp();
		const totalGpuBytes =
			Math.max(16, packed.rowPtr.byteLength) +
			Math.max(16, packed.col.byteLength) +
			Math.max(16, packed.kWeight.byteLength) +
			Math.max(16, packed.wF32.byteLength);
		const lease =
			capacity?.reserve(
				'gpu-d1-operator',
				{ gpu: totalGpuBytes, cpu: 0 },
				'reproducible-cache',
				200,
			) ?? null;
		if (capacity && !lease) return null;
		const asOf = released;
		const made: GpuBuffer[] = [];
		let installed = false;
		const upload = (arr: Uint32Array | Float32Array) => {
			const b = device.createBuffer({
				size: Math.max(16, arr.byteLength),
				usage: USAGE.storage | USAGE.to,
			});
			made.push(b);
			device.queue.writeBuffer(b, 0, arr);
			return b;
		};
		try {
			let rowPtr!: GpuBuffer;
			let col!: GpuBuffer;
			let kWeight!: GpuBuffer;
			let weightW!: GpuBuffer;
			const ok = await hasRoom(device, () => {
				rowPtr = upload(packed.rowPtr);
				col = upload(packed.col);
				kWeight = upload(packed.kWeight);
				weightW = upload(packed.wF32);
			});
			if (!ok || lost || released !== asOf) return null;
			// Whoever asked for the same meanwhile was served first.
			const meanwhile = cachedOp as CachedD1Op | null;
			if (meanwhile && meanwhile.key === packed) {
				meanwhile.inUse++;
				capacity?.touchCache(meanwhile.cacheId);
				return meanwhile;
			}
			dropCachedOp();
			const cacheId = `gpu-d1-operator:${++opSerial}`;
			const entry: CachedD1Op = {
				key: packed,
				rowPtr,
				col,
				kWeight,
				weightW,
				lease,
				cacheId,
				inUse: 1,
			};
			capacity?.registerCache({
				id: cacheId,
				owner: 'gpu-d1-operator',
				bytes: { gpu: totalGpuBytes, cpu: 0 },
				recomputeCostMs: 200,
				yields: true,
				isPinned: () => entry.inUse > 0,
				evict: () => {
					if (cachedOp === entry) dropCachedOp();
				},
			});
			cachedOp = entry;
			installed = true;
			return entry;
		} catch {
			return null;
		} finally {
			if (!installed) void letGo(device, { buffers: made, leases: [lease] });
		}
	}

	const projectQToPatchesFull: GpuD1Solver['projectQToPatchesFull'] = async ({
		patchCount,
		rowPtr,
		cellIdx,
		areaShare,
		cellRho,
		cellIrradiance,
		gpuCellIrradiance,
	}) => {
		if (patchCount === 0) {
			return {
				rhs: new Float64Array(0),
				incident: new Float64Array(0),
				naiveProduct: new Float64Array(0),
			};
		}
		if (!gpuCellIrradiance && !cellIrradiance) return null;
		const outBytes = Math.max(16, patchCount * 9 * 4);
		const irrBytes = gpuCellIrradiance ? 0 : Math.max(16, cellIrradiance!.byteLength);
		const projGpuBytes = 16 + irrBytes + 2 * outBytes;
		const projCpuBytes = outBytes + patchCount * 9 * 8;
		const projLease =
			capacity?.reserve(
				'gpu-d1-project-q',
				{ gpu: projGpuBytes, cpu: projCpuBytes },
				'job-scratch',
			) ?? null;
		if (capacity && !projLease) return null;
		const bufs: GpuBuffer[] = [];
		let group: unknown = null;
		let restriction: HeldRestriction | null = null;
		try {
			restriction = await restrictions.hold({ rowPtr, cellIdx, areaShare, cellRho });
			if (!restriction) return null;
			const upload = (arr: Uint32Array | Float32Array) => {
				const b = device.createBuffer({
					size: Math.max(16, arr.byteLength),
					usage: USAGE.storage | USAGE.to,
				});
				bufs.push(b);
				device.queue.writeBuffer(b, 0, arr);
				return b;
			};
			let uBuf!: GpuBuffer;
			let irrBuf!: GpuBuffer;
			let outBuf!: GpuBuffer;
			let readBuf!: GpuBuffer;
			const ok = await hasRoom(device, () => {
				uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
				bufs.push(uBuf);
				irrBuf = gpuCellIrradiance ?? upload(cellIrradiance!);
				outBuf = device.createBuffer({
					size: outBytes,
					usage: USAGE.storage | USAGE.from | USAGE.to,
				});
				readBuf = device.createBuffer({
					size: outBytes,
					usage: USAGE.read | USAGE.to,
					label: 'gpu-d1:project-q-rhs',
				});
				bufs.push(outBuf, readBuf);
			});
			if (!ok) return null;
			device.queue.writeBuffer(uBuf, 0, Uint32Array.of(patchCount, 0, 0, 0));
			group = device.createBindGroup({
				layout: projectLayout,
				entries: [uBuf, ...restriction.buffers, irrBuf, outBuf].map((buffer, binding) => ({
					binding,
					resource: { buffer },
				})),
			});
			const enc = device.createCommandEncoder();
			const pass = enc.beginComputePass();
			pass.setPipeline(projectPipeline);
			pass.setBindGroup(0, group);
			pass.dispatchWorkgroups(...groupsOf(patchCount, device));
			pass.end();
			enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBytes);
			device.queue.submit([enc.finish()]);
			await readBuf.mapAsync(MAP_READ, 0, outBytes);
			const f32 = new Float32Array(readBuf.getMappedRange(0, outBytes), 0, patchCount * 9);
			const rhs = new Float64Array(patchCount * 3);
			const incident = new Float64Array(patchCount * 3);
			const naiveProduct = new Float64Array(patchCount * 3);
			for (let p = 0; p < patchCount; p++) {
				const s = p * 9;
				const d = p * 3;
				rhs[d] = f32[s]!;
				rhs[d + 1] = f32[s + 1]!;
				rhs[d + 2] = f32[s + 2]!;
				incident[d] = f32[s + 3]!;
				incident[d + 1] = f32[s + 4]!;
				incident[d + 2] = f32[s + 5]!;
				naiveProduct[d] = f32[s + 6]!;
				naiveProduct[d + 1] = f32[s + 7]!;
				naiveProduct[d + 2] = f32[s + 8]!;
			}
			readBuf.unmap();
			return { rhs, incident, naiveProduct };
		} finally {
			restriction?.release();
			void letGo(device, { objects: [group], buffers: bufs, leases: [projLease] });
		}
	};

	return {
		device,
		release() {
			released++;
			dropCachedOp();
			restrictions.clear();
		},
		restrictions: () => restrictions.status(),
		projectQToPatchesFull,
		async projectQToPatches(input) {
			const full = await projectQToPatchesFull(input);
			return full ? full.rhs : null;
		},

		async solve({ packed, b, seed, tolerance, maxIterations = 96 }) {
			const t0 = performance.now();
			const { n, q, peakWeight, packedPerturbationNorm, withheld } = packed;
			if (!(q < 1) || n === 0) return null;
			const opBufs = await ensureOperator(packed);
			if (!opBufs) return null;

			// If a seed `B_seed` is provided, solve the exact global edit correction:
			// `(I - K) δ = b - (I - K) B_seed` (starting from `B_seed` directly is equivalent
			// under fixed-point iteration `x_{k+1} = b + K x_k`, and we also support explicit seed).
			const vecBytes = Math.max(16, n * 3 * 4);
			const statsBytes = Math.max(16, n * 16);
			const scratchGpuBytes = 16 + vecBytes * 4 + statsBytes + 32;
			const scratchLease =
				capacity?.reserve(
					'gpu-d1-solve',
					{ gpu: scratchGpuBytes, cpu: 2 * vecBytes },
					'job-scratch',
				) ?? null;
			if (capacity && !scratchLease) {
				leaveOp(opBufs);
				return null;
			}
			const bufs: GpuBuffer[] = [];
			const groups: unknown[] = [];

			try {
				const rw = USAGE.storage | USAGE.from | USAGE.to;
				let uBuf!: GpuBuffer;
				let rhsBuf!: GpuBuffer;
				let pingBuf!: GpuBuffer;
				let pongBuf!: GpuBuffer;
				let statsBuf!: GpuBuffer;
				let reducedBuf!: GpuBuffer;
				let reducedReadBuf!: GpuBuffer;
				let xReadBuf!: GpuBuffer;
				const ok = await hasRoom(device, () => {
					uBuf = device.createBuffer({ size: 16, usage: USAGE.uniform | USAGE.to });
					rhsBuf = device.createBuffer({ size: vecBytes, usage: USAGE.storage | USAGE.to });
					pingBuf = device.createBuffer({ size: vecBytes, usage: rw });
					pongBuf = device.createBuffer({ size: vecBytes, usage: rw });
					statsBuf = device.createBuffer({ size: statsBytes, usage: rw });
					reducedBuf = device.createBuffer({ size: 16, usage: rw });
					reducedReadBuf = device.createBuffer({
						size: 16,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-d1:certify-residual',
					});
					xReadBuf = device.createBuffer({
						size: vecBytes,
						usage: USAGE.read | USAGE.to,
						label: 'gpu-d1:solution-x',
					});
					bufs.push(uBuf, rhsBuf, pingBuf, pongBuf, statsBuf, reducedBuf, reducedReadBuf, xReadBuf);
				});
				if (!ok) return null;

				const bF32 = new Float32Array(n * 3);
				const xInit = new Float32Array(n * 3);
				let scale = 0;
				for (let i = 0; i < n; i++) {
					if (withheld[i]) continue;
					for (let c = 0; c < 3; c++) {
						const bv = b[i * 3 + c]!;
						bF32[i * 3 + c] = bv;
						xInit[i * 3 + c] = seed ? seed[i * 3 + c]! : bv;
						const ab = Math.abs(bv);
						if (ab > scale) scale = ab;
					}
				}
				device.queue.writeBuffer(rhsBuf, 0, bF32);
				device.queue.writeBuffer(pingBuf, 0, xInit);

				const makeStepGroup = (src: GpuBuffer, dst: GpuBuffer) => {
					const g = device.createBindGroup({
						layout: stepLayout,
						entries: [
							{ binding: 0, resource: { buffer: uBuf } },
							{ binding: 1, resource: { buffer: opBufs.rowPtr } },
							{ binding: 2, resource: { buffer: opBufs.col } },
							{ binding: 3, resource: { buffer: opBufs.kWeight } },
							{ binding: 4, resource: { buffer: rhsBuf } },
							{ binding: 5, resource: { buffer: opBufs.weightW } },
							{ binding: 6, resource: { buffer: src } },
							{ binding: 7, resource: { buffer: dst } },
							{ binding: 8, resource: { buffer: statsBuf } },
						],
					});
					groups.push(g);
					return g;
				};
				const gPingToPong = makeStepGroup(pingBuf, pongBuf);
				const gPongToPing = makeStepGroup(pongBuf, pingBuf);
				const gReduce = device.createBindGroup({
					layout: reduceLayout,
					entries: [
						{ binding: 0, resource: { buffer: uBuf } },
						{ binding: 1, resource: { buffer: statsBuf } },
						{ binding: 2, resource: { buffer: reducedBuf } },
					],
				});
				groups.push(gReduce);

				const wg = Math.ceil(n / 64);
				let nowIsPing = true;
				let iterations = 0;
				const CHECK_STRIDE = 8;
				let maxWR = Infinity;
				let maxWX = 0;
				let maxR = Infinity;
				let bad = false;

				const checkResidual = async () => {
					device.queue.writeBuffer(uBuf, 0, Uint32Array.of(n, 1, 0, 0));
					const enc = device.createCommandEncoder();
					const p1 = enc.beginComputePass();
					p1.setPipeline(stepPipeline);
					p1.setBindGroup(0, nowIsPing ? gPingToPong : gPongToPing);
					p1.dispatchWorkgroups(...folded(wg, device));
					p1.end();
					const p2 = enc.beginComputePass();
					p2.setPipeline(reducePipeline);
					p2.setBindGroup(0, gReduce);
					p2.dispatchWorkgroups(1);
					p2.end();
					enc.copyBufferToBuffer(reducedBuf, 0, reducedReadBuf, 0, 16);
					device.queue.submit([enc.finish()]);
					await reducedReadBuf.mapAsync(MAP_READ, 0, 16);
					const s = new Float32Array(reducedReadBuf.getMappedRange(0, 16)).slice();
					reducedReadBuf.unmap();
					maxWR = s[0]!;
					maxWX = s[1]!;
					maxR = s[2]!;
					bad =
						s[3]! > 0 ||
						!Number.isFinite(maxWR) ||
						!Number.isFinite(maxWX) ||
						!Number.isFinite(maxR);
				};

				while (iterations < maxIterations) {
					await checkResidual();
					if (bad) break;
					const pert = packedPerturbationNorm * maxWX;
					const bound = (peakWeight * (maxWR + pert)) / (1 - q);
					const target = tolerance * Math.max(scale, maxWX * peakWeight, 1e-30);
					if (bound <= target) break;

					const steps = Math.min(CHECK_STRIDE, maxIterations - iterations);
					device.queue.writeBuffer(uBuf, 0, Uint32Array.of(n, 0, 0, 0));
					const enc = device.createCommandEncoder();
					const pass = enc.beginComputePass();
					pass.setPipeline(stepPipeline);
					for (let s = 0; s < steps; s++) {
						pass.setBindGroup(0, nowIsPing ? gPingToPong : gPongToPing);
						pass.dispatchWorkgroups(...folded(wg, device));
						nowIsPing = !nowIsPing;
					}
					pass.end();
					device.queue.submit([enc.finish()]);
					iterations += steps;
				}

				// Final residual certification after last sweep.
				if (!bad) await checkResidual();
				const perturbationContribution = packedPerturbationNorm * maxWX;
				const certifiedBound = bad
					? Infinity
					: (peakWeight * (maxWR + perturbationContribution)) / (1 - q);
				const target = tolerance * Math.max(scale, maxWX * peakWeight, 1e-30);

				const enc = device.createCommandEncoder();
				enc.copyBufferToBuffer(nowIsPing ? pingBuf : pongBuf, 0, xReadBuf, 0, vecBytes);
				device.queue.submit([enc.finish()]);
				await xReadBuf.mapAsync(MAP_READ, 0, vecBytes);
				const x = Float64Array.from(new Float32Array(xReadBuf.getMappedRange(0, vecBytes)));
				xReadBuf.unmap();

				const certified = !bad && Number.isFinite(certifiedBound) && certifiedBound <= target;
				return {
					certified,
					status: bad
						? 'invalid'
						: certified
							? 'converged'
							: Number.isFinite(certifiedBound)
								? 'unconverged'
								: 'unbounded',
					x,
					residualInf: maxR,
					weightedResidual: maxWR,
					perturbationContribution,
					certifiedBound,
					q,
					iterations,
					milliseconds: performance.now() - t0,
				};
			} finally {
				void letGo(device, { objects: groups, buffers: bufs, leases: [scratchLease] });
				leaveOp(opBufs);
			}
		},
	};
}

export { exchangeMultiply };
