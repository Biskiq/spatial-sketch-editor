/**
 * D4 · qualified boundary response and global closure.
 *
 * A repeated assembly shares one local interior discretization. Inside the cage
 * the prototype measures:
 *   - F_II, the local mutual exchange matrix;
 *   - exit probabilities f_pb into 6 × 4 face cells × 4 outward-direction
 *     quadrants (24 cells × 4 projected-solid-angle bins = 96 boundary bins);
 *   - through-path transfer T between boundary bins (explicit straight paths
 *     crossing the cage without touching interior geometry).
 * The boundary basis maps are Q_in[p,b] = π f_pb and
 * Q_out[b,p] = A_p f_pb / (A_b Ω_b), with Ω_b = π/4.
 *
 * Exterior patches couple to the cage bins by their first cage-entry rays; bins
 * couple directly to other cages by outward rays blocked by exterior geometry.
 * The full exterior + boundary system is solved per channel, preserving distinct
 * incident fields, coloured neighbour returns, through paths and global closure.
 * A held-out residual on the original D1 operator is mandatory; failure returns
 * to the conventional solve. FP16 coefficients are used only after a measured
 * FP32 parity check.
 */
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { Vec3 } from '../atmosphere/types';
import { basis, cosineDirection, streamForKey } from './random';
import {
	classify,
	coveredAt,
	REJECTED,
	samplePatch,
	type PatchSet,
	type RayRow,
} from './exchange';
import { rayBeer, type Fog } from '../weather/bounds';
import type { Operator } from './operator';
import type { Solution } from './solve';
import { luFactor, luSolve, relativeResidual, type Lu } from './assembly-elimination';
import {
	BOUNDARY_BIN_COUNT,
	cageWorldBoundsFor,
	congruentLocal,
	BOUNDARY_BINS_PER_FACE,
	boundaryBinAt,
	boundaryBins,
	localToWorldDirection,
	localToWorldPoint,
	rayBox,
	sampleBoundaryBin,
	worldToLocalDirection,
	worldToLocalPoint,
	type AssemblyBox,
	type AssemblyGroup,
	type AssemblyPlan,
	type BoundaryBin,
} from './assemblies';
import type { DiffuseOptions } from './types';
import { cutBoundaryColumns } from './assembly-cut';

export const BOUNDARY_BINS = BOUNDARY_BIN_COUNT;

export type LocalBoundaryResponse = {
	key: string;
	groupKey: string;
	prototypePath: string;
	height: number;
	margin: number;
	localBox: AssemblyBox;
	bins: BoundaryBin[];
	localPatches: number;
	/** Effective patch areas (geometric area × accepted / rays). */
	areas: Float64Array;
	/** Local ray hit probability from patch p to local patch q. */
	FII: Float64Array;
	/** Boundary outgoing radiance per unit local patch exitance, B × n. */
	Qout: Float64Array;
	/** Local patch irradiance per unit boundary incoming radiance, n × B. */
	Qin: Float64Array;
	/** Explicit through-path transfer L_out(b_out) ← L_in(b_in), B × B. */
	T: Float64Array;
	/** Reciprocal projected-flux conservation mismatch across bins. */
	conservationMismatch: number;
	conservationMean: number;
	conservationRms: number;
	rays: { local: number; boundary: number };
	bytes: number;
};

export type BoundaryFactor = {
	key: string;
	responseKey: string;
	materialKey: string;
	localPatches: number;
	rhoLocal: Float64Array;
	/** S = (I − diag(ρ)F_II)^-1 diag(ρ), per channel, n × n. */
	S: Float64Array[];
	/** W = Q_out S, per channel, B × n. */
	W: Float64Array[];
	/** R = T + W Q_in, per channel, B × B. */
	R: Float64Array[];
	bytes: number;
};

export type BoundaryCacheStats = {
	responses: number;
	responseHits: number;
	responseMisses: number;
	responseEvictions: number;
	factors: number;
	factorHits: number;
	factorMisses: number;
	factorEvictions: number;
	bytes: number;
	factorBytes: number;
};

export class BoundaryCache {
	#responses = new Map<string, LocalBoundaryResponse>();
	#factors = new Map<string, BoundaryFactor>();
	#responseHits = 0;
	#responseMisses = 0;
	#responseEvictions = 0;
	#factorHits = 0;
	#factorMisses = 0;
	#factorEvictions = 0;
	#clock = 0;
	#use = new Map<string, number>();
	readonly responseLimit: number;
	readonly factorLimit: number;

	constructor(responseLimit = 8, factorLimit = 32) {
		this.responseLimit = responseLimit;
		this.factorLimit = factorLimit;
	}

	bytes() {
		let bytes = 0;
		for (const r of this.#responses.values()) bytes += r.bytes;
		let factorBytes = 0;
		for (const f of this.#factors.values()) factorBytes += f.bytes;
		return { bytes: bytes + factorBytes, factorBytes };
	}

	stats(): BoundaryCacheStats {
		const { bytes, factorBytes } = this.bytes();
		return {
			responses: this.#responses.size,
			responseHits: this.#responseHits,
			responseMisses: this.#responseMisses,
			responseEvictions: this.#responseEvictions,
			factors: this.#factors.size,
			factorHits: this.#factorHits,
			factorMisses: this.#factorMisses,
			factorEvictions: this.#factorEvictions,
			bytes,
			factorBytes,
		};
	}

	getResponse(key: string): LocalBoundaryResponse | null {
		const hit = this.#responses.get(key);
		if (!hit) {
			this.#responseMisses += 1;
			return null;
		}
		this.#responseHits += 1;
		this.#use.set(key, ++this.#clock);
		return hit;
	}

	setResponse(response: LocalBoundaryResponse) {
		this.#responses.set(response.key, response);
		this.#use.set(response.key, ++this.#clock);
		while (this.#responses.size > this.responseLimit) {
			let oldestKey = '';
			let oldest = Infinity;
			for (const key of this.#responses.keys()) {
				const use = this.#use.get(key) ?? 0;
				if (use < oldest) {
					oldest = use;
					oldestKey = key;
				}
			}
			if (!oldestKey) break;
			this.#responses.delete(oldestKey);
			this.#use.delete(oldestKey);
			this.#responseEvictions += 1;
		}
	}

	getFactor(key: string): BoundaryFactor | null {
		const hit = this.#factors.get(key);
		if (!hit) {
			this.#factorMisses += 1;
			return null;
		}
		this.#factorHits += 1;
		this.#use.set(key, ++this.#clock);
		return hit;
	}

	setFactor(factor: BoundaryFactor) {
		this.#factors.set(factor.key, factor);
		this.#use.set(factor.key, ++this.#clock);
		while (this.#factors.size > this.factorLimit) {
			let oldestKey = '';
			let oldest = Infinity;
			for (const key of this.#factors.keys()) {
				const use = this.#use.get(key) ?? 0;
				if (use < oldest) {
					oldest = use;
					oldestKey = key;
				}
			}
			if (!oldestKey) break;
			this.#factors.delete(oldestKey);
			this.#use.delete(oldestKey);
			this.#factorEvictions += 1;
		}
	}

	clear() {
		this.#responses.clear();
		this.#factors.clear();
		this.#use.clear();
	}
}

function bits(values: ArrayLike<number>): string {
	const view = new DataView(new ArrayBuffer(8));
	let out = '';
	for (let i = 0; i < values.length; i++) {
		view.setFloat64(0, values[i]!);
		out +=
			view.getUint32(0).toString(16).padStart(8, '0') +
			view.getUint32(4).toString(16).padStart(8, '0');
	}
	return out;
}

/** Blocked dense row-major matrix multiply A(m×k) · B(k×n). */
export function blockedMatmul(
	A: Float64Array,
	B: Float64Array,
	m: number,
	k: number,
	n: number,
	block = 16,
): Float64Array {
	const C = new Float64Array(m * n);
	for (let ii = 0; ii < m; ii += block) {
		const iEnd = Math.min(m, ii + block);
		for (let kk = 0; kk < k; kk += block) {
			const kEnd = Math.min(k, kk + block);
			for (let jj = 0; jj < n; jj += block) {
				const jEnd = Math.min(n, jj + block);
				for (let i = ii; i < iEnd; i++) {
					const rowA = i * k;
					const rowC = i * n;
					for (let p = kk; p < kEnd; p++) {
						const av = A[rowA + p]!;
						if (av === 0) continue;
						const rowB = p * n;
						for (let j = jj; j < jEnd; j++) C[rowC + j]! += av * B[rowB + j]!;
					}
				}
			}
		}
	}
	return C;
}

/** IEEE binary16 coefficient rounding (saturating), used only behind parity. */
export function quantizeHalf(value: number): number {
	if (!Number.isFinite(value) || value === 0) return value;
	const sign = value < 0 ? -1 : 1;
	const ax = Math.abs(value);
	if (ax > 65504) return sign * 65504;
	if (ax < 2 ** -14) return sign * Math.round(ax / 2 ** -24) * 2 ** -24;
	const exp = Math.floor(Math.log2(ax));
	const step = 2 ** (exp - 10);
	const rounded = Math.round(ax / step) * step;
	return sign * (rounded >= 2 ** (exp + 1) ? 2 ** (exp + 1) : rounded);
}

export function quantizeHalfArray(values: Float64Array): Float64Array {
	const out = new Float64Array(values.length);
	for (let i = 0; i < values.length; i++) out[i] = quantizeHalf(values[i]!);
	return out;
}

function localCage(occurrence: BuiltOccurrence, margin: number): AssemblyBox {
	const min = occurrence.mesh.bounds.min;
	const max = occurrence.mesh.bounds.max;
	return {
		min: [min.x - margin, min.y - margin, min.z - margin],
		max: [max.x + margin, max.y + margin, max.z + margin],
	};
}

function safeNeg(d: Vec3): Vec3 {
	return [-d[0], -d[1], -d[2]];
}

function rayExit(
	localBox: AssemblyBox,
	origin: Vec3,
	direction: Vec3,
): { face: number; distance: number; point: Vec3 } | null {
	const slab = rayBox(localBox, origin, direction);
	if (!slab || !(slab.exit > 0) || !Number.isFinite(slab.exit)) return null;
	const point: Vec3 = [
		origin[0] + direction[0] * slab.exit,
		origin[1] + direction[1] * slab.exit,
		origin[2] + direction[2] * slab.exit,
	];
	return { face: slab.exitFace, distance: slab.exit, point };
}

export function buildLocalBoundaryResponse(args: {
	scene: OpticalScene;
	set: PatchSet;
	group: AssemblyGroup;
	occurrence: BuiltOccurrence;
	margin: number;
	options: DiffuseOptions;
	key: string;
}): { ok: true; response: LocalBoundaryResponse } | { ok: false; reason: string; bytes: number } {
	const { scene, set, group, occurrence, margin, options: o, key } = args;
	const prototypePath = occurrence.record.path;
	const map = group.map.get(prototypePath);
	if (!map) return { ok: false, reason: 'prototype-map-missing', bytes: 0 };
	const nL = map.length;
	if (nL < 1) return { ok: false, reason: 'no-local-patches', bytes: 0 };
	if (nL > 160) return { ok: false, reason: 'local-patch-budget', bytes: 0 };
	const patches = Array.from(map, (g) => set.patches[g]!);
	const localOf = new Map<number, number>();
	for (let p = 0; p < nL; p++) localOf.set(map[p]!, p);
	const localBox = localCage(occurrence, margin);
	const bins = boundaryBins(localBox);
	const B = bins.length;
	const areas = new Float64Array(nL);
	const hitCounts = new Float64Array(nL * nL);
	const exitCounts = new Float64Array(nL * B);
	const lossCounts = new Float64Array(nL);
	const acceptedCounts = new Float64Array(nL);
	const rays = Math.max(1, Math.floor(o.assemblyRays));
	let localRayQueries = 0;

	for (let p = 0; p < nL; p++) {
		const patch = patches[p]!;
		const canonical =
			patch.samplingKey ?? `${patch.range}|${patch.side}|${patch.key.slice(patch.path.length + 1)}`;
		const stream = streamForKey(o.seed, key, `d4-local|${canonical}`);
		let accepted = 0;
		for (let k = 0; k < rays; k++) {
			const sp = samplePatch(patch, stream(k, 0), stream(k, 1), stream(k, 2));
			if (patch.covered && !coveredAt(occurrence, patch, sp.face, sp.position)) continue;
			accepted += 1;
			const origin: Vec3 = [
				sp.position[0] + sp.normal[0] * o.offset,
				sp.position[1] + sp.normal[1] * o.offset,
				sp.position[2] + sp.normal[2] * o.offset,
			];
			const dir = cosineDirection(sp.normal, basis(sp.normal), stream(k, 3), stream(k, 4));
			const lo = worldToLocalPoint(occurrence, origin);
			const ld = worldToLocalDirection(occurrence, dir);
			const exit = rayExit(localBox, lo, ld);
			if (!exit) return { ok: false, reason: 'ray-origin-outside-cage', bytes: 0 };
			const far = Math.max(1e-7, exit.distance - 1e-5);
			const result = queryOpticalScene(scene, {
				kind: 'incident',
				ray: { origin, direction: dir, mip: 0, blockBackfaces: true, far },
			});
			localRayQueries += 1;
			if (result.status === 'uncertain')
				return { ok: false, reason: `uncertain-local-ray:${result.reason}`, bytes: 0 };
			const hit =
				(result.status === 'incident' || result.status === 'segment') &&
				result.termination === 'surface'
					? result.hit
					: null;
			if (hit) {
				if (hit.instancePath !== prototypePath)
					return { ok: false, reason: `cage-intersected:${hit.instancePath}`, bytes: 0 };
				const cls = classify(set, result);
				const q = cls.target >= 0 ? localOf.get(cls.target) : undefined;
				if (q !== undefined) hitCounts[p * nL + q]! += 1;
				else lossCounts[p]! += 1;
			} else {
				const bin = boundaryBinAt(localBox, exit.face, exit.point, ld);
				exitCounts[p * B + bin]! += 1;
			}
		}
		if (accepted === 0) return { ok: false, reason: 'covered-patch-no-samples', bytes: 0 };
		acceptedCounts[p] = accepted;
		areas[p] = patch.area * (accepted / rays);
	}

	const FII = new Float64Array(nL * nL);
	const Qout = new Float64Array(B * nL);
	const Qin = new Float64Array(nL * B);
	for (let p = 0; p < nL; p++) {
		const accepted = acceptedCounts[p]!;
		for (let q = 0; q < nL; q++) FII[p * nL + q] = hitCounts[p * nL + q]! / accepted;
		for (let b = 0; b < B; b++) {
			const f = exitCounts[p * B + b]! / accepted;
			if (!f) continue;
			Qin[p * B + b] = Math.PI * f;
			Qout[b * nL + p] = (areas[p]! * f) / (bins[b]!.area * bins[b]!.omega);
		}
	}

	// Explicit through paths: sample each boundary bin inward, trace to exit.
	const T = new Float64Array(B * B);
	let boundaryRayQueries = 0;
	let maxMismatch = 0;
	let sumMismatch = 0;
	let sumSqMismatch = 0;
	for (let bIn = 0; bIn < B; bIn++) {
		const stream = streamForKey(o.seed, key, `d4-bin|${bIn}`);
		const outCounts = new Float64Array(B);
		let through = 0;
		for (let k = 0; k < rays; k++) {
			const sample = sampleBoundaryBin(localBox, bIn, (dimension) => stream(k, dimension));
			const origin = localToWorldPoint(occurrence, sample.point);
			const dir = localToWorldDirection(occurrence, sample.inward);
			const exit = rayExit(localBox, sample.point, sample.inward);
			if (!exit) return { ok: false, reason: 'boundary-origin-invalid', bytes: 0 };
			const far = Math.max(1e-7, exit.distance - 1e-5);
			const result = queryOpticalScene(scene, {
				kind: 'incident',
				ray: { origin, direction: dir, mip: 0, blockBackfaces: true, far },
			});
			boundaryRayQueries += 1;
			if (result.status === 'uncertain')
				return { ok: false, reason: `uncertain-boundary-ray:${result.reason}`, bytes: 0 };
			const hit =
				(result.status === 'incident' || result.status === 'segment') &&
				result.termination === 'surface'
					? result.hit
					: null;
			if (hit) {
				if (hit.instancePath !== prototypePath)
					return { ok: false, reason: `cage-intersected:${hit.instancePath}`, bytes: 0 };
				continue;
			}
			through += 1;
			const bOut = boundaryBinAt(localBox, exit.face, exit.point, sample.inward);
			outCounts[bOut]! += 1;
		}
		const pThrough = through / rays;
		for (let bOut = 0; bOut < B; bOut++) {
			const p = outCounts[bOut]! / rays;
			if (!p) continue;
			T[bOut * B + bIn] =
				((bins[bIn]!.area * bins[bIn]!.omega) / (bins[bOut]!.area * bins[bOut]!.omega)) * p;
		}
		// Reciprocal projected-flux check: incoming flux fraction that hits local
		// patches from f_pb + measured through fraction must equal one.
		let hitFraction = 0;
		for (let p = 0; p < nL; p++) {
			const f = exitCounts[p * B + bIn]! / acceptedCounts[p]!;
			hitFraction += (Math.PI * areas[p]! * f) / (bins[bIn]!.area * bins[bIn]!.omega);
		}
		const reciprocal = Math.abs(hitFraction + pThrough - 1);
		maxMismatch = Math.max(maxMismatch, reciprocal);
		sumMismatch += reciprocal;
		sumSqMismatch += reciprocal * reciprocal;
	}

	const bytes =
		areas.byteLength +
		FII.byteLength +
		Qout.byteLength +
		Qin.byteLength +
		T.byteLength +
		bins.length * 96 +
		key.length * 2 +
		4096;
	return {
		ok: true,
		response: {
			key,
			groupKey: group.key,
			prototypePath,
			height: set.h,
			margin,
			localBox,
			bins,
			localPatches: nL,
			areas,
			FII,
			Qout,
			Qin,
			T,
			conservationMismatch: maxMismatch,
			conservationMean: sumMismatch / B,
			conservationRms: Math.sqrt(sumSqMismatch / B),
			rays: { local: localRayQueries, boundary: boundaryRayQueries },
			bytes,
		},
	};
}

export function buildBoundaryFactor(
	response: LocalBoundaryResponse,
	rhoLocal: Float64Array,
): { ok: true; factor: BoundaryFactor } | { ok: false; reason: string } {
	const nL = response.localPatches;
	const B = response.bins.length;
	const S: Float64Array[] = [];
	const W: Float64Array[] = [];
	const R: Float64Array[] = [];
	for (let c = 0; c < 3; c++) {
		const AII = new Float64Array(nL * nL);
		const identity = new Float64Array(nL * nL);
		for (let i = 0; i < nL; i++) {
			for (let j = 0; j < nL; j++) {
				const val = -(rhoLocal[i * 3 + c]! * response.FII[i * nL + j]!);
				AII[i * nL + j] = (i === j ? 1 : 0) + val;
			}
			identity[i * nL + i] = 1;
		}
		const lu = luFactor(AII, nL);
		if (!lu) return { ok: false, reason: 'singular-local-block' };
		const inverse = new Float64Array(nL * nL);
		const col = new Float64Array(nL);
		const solved = new Float64Array(nL);
		for (let j = 0; j < nL; j++) {
			for (let i = 0; i < nL; i++) col[i] = identity[i * nL + j]!;
			luSolve(lu, nL, col, solved);
			for (let i = 0; i < nL; i++) inverse[i * nL + j] = solved[i]! * rhoLocal[j * 3 + c]!;
		}
		const Wc = blockedMatmul(response.Qout, inverse, B, nL, nL);
		const WQ = blockedMatmul(Wc, response.Qin, B, nL, B);
		const Rc = new Float64Array(B * B);
		for (let i = 0; i < Rc.length; i++) Rc[i] = response.T[i]! + WQ[i]!;
		S.push(inverse);
		W.push(Wc);
		R.push(Rc);
	}
	const materialKey = bits(rhoLocal);
	const bytes =
		S.reduce((s, a) => s + a.byteLength, 0) +
		W.reduce((s, a) => s + a.byteLength, 0) +
		R.reduce((s, a) => s + a.byteLength, 0) +
		rhoLocal.byteLength +
		512;
	return {
		ok: true,
		factor: {
			key: `${response.key}|${materialKey}`,
			responseKey: response.key,
			materialKey,
			localPatches: nL,
			rhoLocal: Float64Array.from(rhoLocal),
			S,
			W,
			R,
			bytes,
		},
	};
}

type BoundaryInstance = {
	path: string;
	group: AssemblyGroup;
	groupIndex: number;
	prototypePath: string;
	occurrence: BuiltOccurrence;
	map: Int32Array;
	localOf: Map<number, number>;
	localBox: AssemblyBox;
	responseIndex: number;
	rhoLocal: Float64Array;
	factor: BoundaryFactor;
	h0Local: Float64Array; // nL * 3
	g: Float64Array[]; // per channel B
};

export type BoundaryWork = {
	arm: 'boundary' | 'off';
	groups: number;
	promoted: number;
	localPatches: number;
	localPatchesUnique: number;
	boundaryBins: number;
	responseHits: number;
	responseMisses: number;
	factorHits: number;
	factorMisses: number;
	localRays: number;
	boundaryRays: number;
	cageOutRays: number;
	cageToCageLinks: number;
	conservationMismatch: number;
	conservationMean: number;
	conservationRms: number;
	cutBudget: number;
	cutAccepted: boolean;
	cutReason: string;
	cutBound: number;
	exteriorPatches: number;
	iterations: number;
	linearResidual: number;
	heldOutResidual: number;
	fp16: 'off' | 'accepted' | 'rejected';
	fp16Parity: number;
	accepted: boolean;
	selfOnly: boolean;
	fallbackReason: string | null;
	excludedByCongruence: string[];
	bytes: number;
	milliseconds: number;
};

export const emptyBoundaryWork = (): BoundaryWork => ({
	arm: 'off',
	groups: 0,
	promoted: 0,
	localPatches: 0,
	localPatchesUnique: 0,
	boundaryBins: BOUNDARY_BINS,
	responseHits: 0,
	responseMisses: 0,
	factorHits: 0,
	factorMisses: 0,
	localRays: 0,
	boundaryRays: 0,
	cageOutRays: 0,
	cageToCageLinks: 0,
	conservationMismatch: 0,
	conservationMean: 0,
	conservationRms: 0,
	cutBudget: 0,
	cutAccepted: false,
	cutReason: 'off',
	cutBound: 0,
	exteriorPatches: 0,
	iterations: 0,
	linearResidual: 0,
	heldOutResidual: 0,
	fp16: 'off',
	fp16Parity: 0,
	accepted: false,
	selfOnly: false,
	fallbackReason: null,
	excludedByCongruence: [],
	bytes: 0,
	milliseconds: 0,
});

type BicgResult = { x: Float64Array; iterations: number; residual: number; converged: boolean };

function bicgstab(
	apply: (x: Float64Array, out: Float64Array) => void,
	rhs: Float64Array,
	tolerance: number,
	maxIter: number,
): BicgResult {
	const n = rhs.length;
	const x = new Float64Array(n);
	let rhsNorm = 0;
	for (let i = 0; i < n; i++) rhsNorm += rhs[i]! * rhs[i]!;
	rhsNorm = Math.sqrt(rhsNorm);
	if (!(rhsNorm > 0)) return { x, iterations: 0, residual: 0, converged: true };
	const r = Float64Array.from(rhs);
	const rhat = Float64Array.from(rhs);
	const p = new Float64Array(n);
	const v = new Float64Array(n);
	const s = new Float64Array(n);
	const t = new Float64Array(n);
	const Ax = new Float64Array(n);
	let rho = 1;
	let alpha = 1;
	let omega = 1;
	let iterations = 0;
	let residual = 1;
	const dot = (a: Float64Array, b: Float64Array) => {
		let sum = 0;
		for (let i = 0; i < n; i++) sum += a[i]! * b[i]!;
		return sum;
	};
	const norm = (a: Float64Array) => Math.sqrt(Math.max(0, dot(a, a)));
	const target = tolerance * rhsNorm;
	for (; iterations < maxIter; iterations++) {
		const rhoNew = dot(rhat, r);
		if (!(Math.abs(rhoNew) > 1e-300)) break;
		if (iterations === 0) p.set(r);
		else {
			const beta = (rhoNew / rho) * (alpha / omega);
			for (let i = 0; i < n; i++) p[i] = r[i]! + beta * (p[i]! - omega * v[i]!);
		}
		apply(p, v);
		const denom = dot(rhat, v);
		if (!(Math.abs(denom) > 1e-300)) break;
		alpha = rhoNew / denom;
		for (let i = 0; i < n; i++) s[i] = r[i]! - alpha * v[i]!;
		if (norm(s) <= target) {
			for (let i = 0; i < n; i++) x[i]! += alpha * p[i]!;
			iterations += 1;
			residual = norm(s) / rhsNorm;
			return { x, iterations, residual, converged: true };
		}
		apply(s, t);
		const tt = dot(t, t);
		if (!(tt > 0)) break;
		omega = dot(t, s) / tt;
		if (!Number.isFinite(omega) || !(Math.abs(omega) > 1e-300)) break;
		for (let i = 0; i < n; i++) {
			x[i]! += alpha * p[i]! + omega * s[i]!;
			r[i] = s[i]! - omega * t[i]!;
		}
		residual = norm(r) / rhsNorm;
		if (residual <= tolerance) {
			iterations += 1;
			return { x, iterations, residual, converged: true };
		}
		rho = rhoNew;
	}
	apply(x, Ax);
	for (let i = 0; i < n; i++) Ax[i] = Ax[i]! - rhs[i]!;
	residual = norm(Ax) / rhsNorm;
	return { x, iterations, residual, converged: residual <= tolerance };
}

type BoundarySolveOk = {
	ok: true;
	solution: Solution;
	stats: BoundaryWork;
	bytes: number;
};
type BoundarySolveFail = {
	ok: false;
	reason: string;
	stats: BoundaryWork;
	bytes: number;
};

export type BoundarySolveResult = BoundarySolveOk | BoundarySolveFail;

export function solveBoundaryAssemblies(args: {
	scene: OpticalScene;
	set: PatchSet;
	plan: AssemblyPlan;
	rows: readonly RayRow[];
	operator: Operator;
	rho: Float64Array;
	h0: Float64Array;
	options: DiffuseOptions;
	cache: BoundaryCache;
	fog?: Fog;
	fp16Attempt?: boolean;
}): BoundarySolveResult {
	const start = performance.now();
	const { scene, set, plan, rows, operator: original, rho, h0, options: o, cache } = args;
	const work = emptyBoundaryWork();
	work.arm = 'boundary';
	work.groups = plan.groups.length;
	const margin = o.assemblyCageMargin;
	if (args.fog?.length)
		return { ok: false, reason: 'fog-unsupported', stats: work, bytes: 0 };

	const groupList = plan.groups.filter((group) => group.eligible.length > 0);
	if (groupList.length === 0)
		return { ok: false, reason: 'no-promoted-occurrences', stats: work, bytes: 0 };

	const instances: BoundaryInstance[] = [];
	const responses: LocalBoundaryResponse[] = [];
	const responseIndexByGroup = new Map<string, number>();
	const excluded: string[] = [];
	let totalBytes = 0;

	for (let gi = 0; gi < groupList.length; gi++) {
		const group = groupList[gi]!;
		const protoPath = group.eligible[0]!;
		const protoOccurrence = scene.occurrences.get(protoPath);
		const protoMap = group.map.get(protoPath);
		if (!protoOccurrence || !protoMap) continue;
		const protoPatches = Array.from(protoMap, (g) => set.patches[g]!);
		const responseKey = `${group.key}|h=${set.h}|margin=${margin}|rays=${o.assemblyRays}|seed=${o.seed}|offset=${o.offset}`;
		let response = cache.getResponse(responseKey);
		if (!response) {
			const built = buildLocalBoundaryResponse({
				scene,
				set,
				group,
				occurrence: protoOccurrence,
				margin,
				options: o,
				key: responseKey,
			});
			if (!built.ok) {
				work.fallbackReason = built.reason;
				work.bytes = totalBytes;
				work.milliseconds = performance.now() - start;
				return { ok: false, reason: built.reason, stats: work, bytes: totalBytes };
			}
			response = built.response;
			cache.setResponse(response);
			work.responseMisses += 1;
		} else {
			work.responseHits += 1;
		}
		responses.push(response);
		responseIndexByGroup.set(group.key, responses.length - 1);
		work.localPatchesUnique += response.localPatches;
		work.localRays += response.rays.local;
		work.boundaryRays += response.rays.boundary;
		work.conservationMismatch = Math.max(work.conservationMismatch, response.conservationMismatch);
		work.conservationMean = Math.max(work.conservationMean, response.conservationMean);
		work.conservationRms = Math.max(work.conservationRms, response.conservationRms);
		totalBytes += response.bytes;

		for (const path of group.eligible) {
			const occurrence = scene.occurrences.get(path);
			const map = group.map.get(path);
			if (!occurrence || !map || map.length !== response.localPatches) {
				excluded.push(path);
				continue;
			}
			let congruent = true;
			for (let p = 0; p < map.length; p++) {
				const patch = set.patches[map[p]!]!;
				if (!congruentLocal(protoOccurrence, protoPatches[p]!, occurrence, patch)) {
					congruent = false;
					break;
				}
			}
			if (!congruent) {
				excluded.push(path);
				continue;
			}
			const rhoLocal = new Float64Array(map.length * 3);
			const h0Local = new Float64Array(map.length * 3);
			for (let p = 0; p < map.length; p++) {
				const g = map[p]!;
				for (let c = 0; c < 3; c++) {
					rhoLocal[p * 3 + c] = rho[g * 3 + c]!;
					h0Local[p * 3 + c] = h0[g * 3 + c]!;
				}
			}
			const factorKey = `${response.key}|${bits(rhoLocal)}`;
			let factor = cache.getFactor(factorKey);
			if (factor) {
				work.factorHits += 1;
			} else {
				work.factorMisses += 1;
				const builtFactor = buildBoundaryFactor(response, rhoLocal);
				if (!builtFactor.ok) {
					work.fallbackReason = builtFactor.reason;
					work.bytes = totalBytes;
					work.milliseconds = performance.now() - start;
					return { ok: false, reason: builtFactor.reason, stats: work, bytes: totalBytes };
				}
				factor = builtFactor.factor;
				cache.setFactor(factor);
			}
			totalBytes += factor.bytes;
			const B = BOUNDARY_BINS;
			const nL = response.localPatches;
			const g = [0, 1, 2].map((c) => {
				const out = new Float64Array(B);
				const W = factor.W[c]!;
				for (let b = 0; b < B; b++) {
					let sum = 0;
					for (let p = 0; p < nL; p++) sum += W[b * nL + p]! * h0Local[p * 3 + c]!;
					out[b] = sum;
				}
				return out;
			});
			const localOf = new Map<number, number>();
			for (let p = 0; p < map.length; p++) localOf.set(map[p]!, p);
			const instance: BoundaryInstance = {
				path,
				group,
				groupIndex: gi,
				prototypePath: protoPath,
				occurrence,
				map,
				localOf,
				localBox: response.localBox,
				responseIndex: responses.length - 1,
				rhoLocal,
				factor,
				h0Local,
				g,
			};
			instances.push(instance);
		}
	}
	work.excludedByCongruence = excluded;
	if (instances.length === 0) {
		work.fallbackReason = 'no-congruent-occurrences';
		work.bytes = totalBytes;
		work.milliseconds = performance.now() - start;
		return { ok: false, reason: work.fallbackReason, stats: work, bytes: totalBytes };
	}
	work.promoted = instances.length;
	work.localPatches = instances.reduce((s, inst) => s + inst.map.length, 0);
	if (o.assemblyCutBudget > 0) {
		const seenCut = new Set<string>();
		let accepted = true;
		let reason = 'accepted';
		let bound = 0;
		for (const inst of instances) {
			if (seenCut.has(inst.factor.key)) continue;
			seenCut.add(inst.factor.key);
			const cut = cutBoundaryColumns({
				response: responses[inst.responseIndex]!,
				factor: inst.factor,
				budget: o.assemblyCutBudget,
				tolerance: o.assemblyResidualTolerance,
			});
			bound = Math.max(bound, ...cut.rowBound, ...cut.columnBound);
			if (!cut.accepted) {
				accepted = false;
				reason = cut.reason;
			}
		}
		work.cutBudget = o.assemblyCutBudget;
		work.cutAccepted = accepted;
		work.cutReason = reason;
		work.cutBound = bound;
		// The solve stays on flat columns; an accepted cut is the exact flat
		// basis, and a rejected cut never replaces it.
	}
	if (o.assemblySelfOnly) {
		// Negative control: reuse each local block with its own direct field but
		// omit incoming boundary radiance and exterior closure. This is the
		// "self-only bake" the D4 programme must reject.
		work.selfOnly = true;
		const x = new Float64Array(3 * set.patches.length);
		// One-bounce local response on every patch: promoted occurrences use
		// their local block, all other patches keep their own rho·H0. No patch
		// receives neighbour return or higher-order global closure.
		for (const inst of instances) {
			const nL = inst.map.length;
			for (let c = 0; c < 3; c++) {
				const S = inst.factor.S[c]!;
				for (let p = 0; p < nL; p++) {
					let sum = 0;
					for (let j = 0; j < nL; j++) sum += S[p * nL + j]! * inst.h0Local[j * 3 + c]!;
					x[inst.map[p]! * 3 + c] = sum;
				}
			}
		}
		const localSet = new Set<number>();
		for (const inst of instances) for (const g of inst.map) localSet.add(g);
		for (let g = 0; g < set.patches.length; g++) {
			if (localSet.has(g)) continue;
			for (let c = 0; c < 3; c++) x[g * 3 + c] = rho[g * 3 + c]! * h0[g * 3 + c]!;
		}
		const held = relativeResidual(original, rho, h0, x);
		work.heldOutResidual = held.ratio;
		work.iterations = 0;
		work.linearResidual = 0;
		work.bytes = cache.bytes().bytes;
		work.milliseconds = performance.now() - start;
		return {
			ok: true,
			solution: {
				x,
				residual: 0,
				bound: 0,
				q: 0,
				sweeps: 0,
				multigrid: null,
				status: 'converged',
				withheld: new Uint8Array(set.patches.length),
				milliseconds: performance.now() - start,
			},
			stats: work,
			bytes: work.bytes,
		};
	}

	const n = set.patches.length;
	const interiorGlobal = new Set<number>();
	for (const inst of instances) for (const g of inst.map) interiorGlobal.add(g);
	const extGlobals: number[] = [];
	const extOfGlobal = new Int32Array(n).fill(-1);
	for (let i = 0; i < n; i++)
		if (!interiorGlobal.has(i)) {
			extOfGlobal[i] = extGlobals.length;
			extGlobals.push(i);
		}
	const nE = extGlobals.length;
	work.exteriorPatches = nE;

	type LocalRayBox = {
		box: AssemblyBox;
		world: AssemblyBox;
		inv: ArrayLike<number>;
	};
	const localBoxes: LocalRayBox[] = instances.map((inst) => ({
		box: responses[inst.responseIndex]!.localBox,
		world: cageWorldBoundsFor(inst.occurrence, responses[inst.responseIndex]!.localBox),
		inv: inst.occurrence.inverse.elements,
	}));
	const K = instances.length;
	// Exterior patch rays: first cage entry or direct exterior exchange. Raw
	// reciprocal probabilities are used so exterior↔bin couples with the same
	// projected-flux kernel as the local boundary response.
	const fEE: { e: number; f: number }[][] = Array.from({ length: nE }, () => []);
	// per instance: extIndex -> bin -> probability
	const fByInstance: Map<number, Map<number, number>>[] = instances.map(() => new Map());
	for (let e = 0; e < nE; e++) {
		const g = extGlobals[e]!;
		const row = rows[g];
		if (!row || row.cast === 0 || row.accepted === 0) continue;
		const fRow = new Map<number, number>();
		for (let k = 0; k < row.cast; k++) {
			const target = row.target[k]!;
			if (target === REJECTED) continue;
			const weight = (row.weight[k]! * rayBeer(args.fog, row, k)) / row.accepted;
			if (!(weight !== 0)) continue;
			const ox = row.origin[k * 3]!;
			const oy = row.origin[k * 3 + 1]!;
			const oz = row.origin[k * 3 + 2]!;
			const dx = row.direction[k * 3]!;
			const dy = row.direction[k * 3 + 1]!;
			const dz = row.direction[k * 3 + 2]!;
			const origin: Vec3 = [ox, oy, oz];
			const dir: Vec3 = [dx, dy, dz];
			let nearestT = Infinity;
			let nearestK = -1;
			let nearestBin = -1;
			for (let k2 = 0; k2 < K; k2++) {
				const o2 = localBoxes[k2]!;
				const wmin = o2.world.min;
				const wmax = o2.world.max;
				let tNear = -Infinity;
				let tFar = Infinity;
				if (Math.abs(dx) < 1e-15) {
					if (ox < wmin[0]! || ox > wmax[0]!) continue;
				} else {
					const t1 = (wmin[0]! - ox) / dx;
					const t2 = (wmax[0]! - ox) / dx;
					tNear = Math.max(tNear, Math.min(t1, t2));
					tFar = Math.min(tFar, Math.max(t1, t2));
				}
				if (Math.abs(dy) < 1e-15) {
					if (oy < wmin[1]! || oy > wmax[1]!) continue;
				} else {
					const t1 = (wmin[1]! - oy) / dy;
					const t2 = (wmax[1]! - oy) / dy;
					tNear = Math.max(tNear, Math.min(t1, t2));
					tFar = Math.min(tFar, Math.max(t1, t2));
				}
				if (Math.abs(dz) < 1e-15) {
					if (oz < wmin[2]! || oz > wmax[2]!) continue;
				} else {
					const t1 = (wmin[2]! - oz) / dz;
					const t2 = (wmax[2]! - oz) / dz;
					tNear = Math.max(tNear, Math.min(t1, t2));
					tFar = Math.min(tFar, Math.max(t1, t2));
				}
				if (tNear > tFar || tFar <= 1e-7) continue;
				const e = o2.inv;
				const lo0 = e[0]! * ox + e[4]! * oy + e[8]! * oz + e[12]!;
				const lo1 = e[1]! * ox + e[5]! * oy + e[9]! * oz + e[13]!;
				const lo2 = e[2]! * ox + e[6]! * oy + e[10]! * oz + e[14]!;
				let ld0 = e[0]! * dx + e[4]! * dy + e[8]! * dz;
				let ld1 = e[1]! * dx + e[5]! * dy + e[9]! * dz;
				let ld2 = e[2]! * dx + e[6]! * dy + e[10]! * dz;
				const ll = Math.hypot(ld0, ld1, ld2);
				if (ll > 0) {
					ld0 /= ll;
					ld1 /= ll;
					ld2 /= ll;
				}
				const lo: Vec3 = [lo0, lo1, lo2];
				const ld: Vec3 = [ld0, ld1, ld2];
				const slab = rayBox(o2.box, lo, ld);
				if (!slab || !(slab.enter > 1e-7) || !(slab.enter < nearestT)) continue;
				const point: Vec3 = [
					lo0 + ld0 * slab.enter,
					lo1 + ld1 * slab.enter,
					lo2 + ld2 * slab.enter,
				];
				// Incoming physical direction is dir (into cage); reversed outward
				// direction indexes the boundary bin.
				const bin = boundaryBinAt(o2.box, slab.enterFace, point, safeNeg(ld));
				nearestT = slab.enter;
				nearestK = k2;
				nearestBin = bin;
			}
			const hitDistance = row.distance[k]!;
			const surfaceBefore =
				target >= 0
					? Number.isFinite(hitDistance) && hitDistance <= nearestT - 1e-6
					: Number.isFinite(hitDistance) && hitDistance > 0 && hitDistance <= nearestT - 1e-6;
			if (nearestK >= 0 && !surfaceBefore) {
				const map = fByInstance[nearestK]!;
				let byBin = map.get(e);
				if (!byBin) {
					byBin = new Map();
					map.set(e, byBin);
				}
				byBin.set(nearestBin, (byBin.get(nearestBin) ?? 0) + weight);
				continue;
			}
			if (target >= 0) {
				const e2 = extOfGlobal[target]!;
				if (e2 >= 0) fRow.set(e2, (fRow.get(e2) ?? 0) + weight);
				else {
					work.fallbackReason = 'interior-hit-before-cage';
					work.bytes = cache.bytes().bytes;
					work.milliseconds = performance.now() - start;
					return { ok: false, reason: work.fallbackReason, stats: work, bytes: work.bytes };
				}
			}
		}
		fEE[e] = [...fRow.entries()].sort((a, b) => a[0] - b[0]).map(([e2, f]) => ({ e: e2, f }));
	}
	// Sparse exterior↔bin reciprocity matrices derived from the same f.
	const B = BOUNDARY_BINS;
	const beList: { e: number; bin: number; coeff: number }[][] = instances.map(() => []);
	const gList: { k: number; e: number; bin: number; coeff: number }[] = [];
	const binAreaOmega = responses.map((response) => {
		const out = new Float64Array(B);
		for (let b = 0; b < B; b++) out[b] = response.bins[b]!.area * response.bins[b]!.omega;
		return out;
	});
	const extArea = Float64Array.from({ length: nE }, (_, e) => original.area[extGlobals[e]!]!);
	for (let k = 0; k < instances.length; k++) {
		const bo = binAreaOmega[instances[k]!.responseIndex]!;
		for (const [e, byBin] of fByInstance[k]!) {
			for (const [bin, f] of byBin) {
				beList[k]!.push({ e, bin, coeff: (extArea[e]! * f) / bo[bin]! });
				gList.push({ k, e, bin, coeff: Math.PI * f });
			}
		}
	}
	const gByE: { k: number; bin: number; coeff: number }[][] = Array.from(
		{ length: nE },
		() => [],
	);
	for (const entry of gList) gByE[entry.e]!.push({ k: entry.k, bin: entry.bin, coeff: entry.coeff });

	// Cage-to-cage direct paths: outward boundary rays blocked by exterior
	// geometry or reaching another cage's boundary bin first.
	const cMap = new Map<
		number,
		{ toK: number; toBin: number; fromK: number; fromBin: number; coeff: number }
	>();
	const outRays = Math.max(4, Math.min(16, o.assemblyRays));
	let cageOutRays = 0;
	for (let fromK = 0; fromK < K; fromK++) {
		const inst = instances[fromK]!;
		const response = responses[inst.responseIndex]!;
		const localBox = response.localBox;
		const boFrom = binAreaOmega[inst.responseIndex]!;
		for (let bin = 0; bin < B; bin++) {
			const stream = streamForKey(o.seed, response.key, `d4-out|${bin}`);
			for (let r = 0; r < outRays; r++) {
				const sample = sampleBoundaryBin(localBox, bin, (dimension) => stream(r, dimension));
				const origin = localToWorldPoint(inst.occurrence, sample.point);
				const dir = localToWorldDirection(inst.occurrence, sample.outward);
				const ox = origin[0]!,
					oy = origin[1]!,
					oz = origin[2]!;
				const dx = dir[0]!,
					dy = dir[1]!,
					dz = dir[2]!;
				let nearestT = Infinity;
				let nearestK = -1;
				let nearestBin = -1;
				for (let k2 = 0; k2 < K; k2++) {
					if (k2 === fromK) continue;
					const o2 = localBoxes[k2]!;
					const wmin = o2.world.min;
					const wmax = o2.world.max;
					// Cheap world-AABB slab rejection before the local inverse transform.
					let tNear = -Infinity;
					let tFar = Infinity;
					if (Math.abs(dx) < 1e-15) {
						if (ox < wmin[0]! || ox > wmax[0]!) continue;
					} else {
						const t1 = (wmin[0]! - ox) / dx;
						const t2 = (wmax[0]! - ox) / dx;
						tNear = Math.max(tNear, Math.min(t1, t2));
						tFar = Math.min(tFar, Math.max(t1, t2));
					}
					if (Math.abs(dy) < 1e-15) {
						if (oy < wmin[1]! || oy > wmax[1]!) continue;
					} else {
						const t1 = (wmin[1]! - oy) / dy;
						const t2 = (wmax[1]! - oy) / dy;
						tNear = Math.max(tNear, Math.min(t1, t2));
						tFar = Math.min(tFar, Math.max(t1, t2));
					}
					if (Math.abs(dz) < 1e-15) {
						if (oz < wmin[2]! || oz > wmax[2]!) continue;
					} else {
						const t1 = (wmin[2]! - oz) / dz;
						const t2 = (wmax[2]! - oz) / dz;
						tNear = Math.max(tNear, Math.min(t1, t2));
						tFar = Math.min(tFar, Math.max(t1, t2));
					}
					if (tNear > tFar || tFar <= 1e-7) continue;
					const e = o2.inv;
					const lo0 = e[0]! * ox + e[4]! * oy + e[8]! * oz + e[12]!;
					const lo1 = e[1]! * ox + e[5]! * oy + e[9]! * oz + e[13]!;
					const lo2 = e[2]! * ox + e[6]! * oy + e[10]! * oz + e[14]!;
					let ld0 = e[0]! * dx + e[4]! * dy + e[8]! * dz;
					let ld1 = e[1]! * dx + e[5]! * dy + e[9]! * dz;
					let ld2 = e[2]! * dx + e[6]! * dy + e[10]! * dz;
					const ll = Math.hypot(ld0, ld1, ld2);
					if (ll > 0) {
						ld0 /= ll;
						ld1 /= ll;
						ld2 /= ll;
					}
					const lo: Vec3 = [lo0, lo1, lo2];
					const ld: Vec3 = [ld0, ld1, ld2];
					const slab = rayBox(o2.box, lo, ld);
					if (!slab || !(slab.enter > 1e-7) || !(slab.enter < nearestT)) continue;
					const point: Vec3 = [
						lo0 + ld0 * slab.enter,
						lo1 + ld1 * slab.enter,
						lo2 + ld2 * slab.enter,
					];
					const binAtB = boundaryBinAt(o2.box, slab.enterFace, point, safeNeg(ld));
					nearestT = slab.enter;
					nearestK = k2;
					nearestBin = binAtB;
				}
				// A ray with no cage in front contributes no cage-to-cage link;
				// no scene query is needed for it.
				if (nearestK < 0) continue;
				const far = Math.max(1e-7, nearestT - 1e-5);
				const result = queryOpticalScene(scene, {
					kind: 'incident',
					ray: {
						origin,
						direction: dir,
						mip: 0,
						blockBackfaces: true,
						far,
					},
				});
				cageOutRays += 1;
				if (result.status === 'uncertain') {
					work.fallbackReason = `uncertain-cage-ray:${result.reason}`;
					work.cageOutRays = cageOutRays;
					work.bytes = cache.bytes().bytes;
					work.milliseconds = performance.now() - start;
					return { ok: false, reason: work.fallbackReason, stats: work, bytes: work.bytes };
				}
				const hitSurface =
					(result.status === 'incident' || result.status === 'segment') &&
					result.termination === 'surface' &&
					result.hit
						? result.hit
						: null;
				if (!hitSurface) {
					const boTo = binAreaOmega[instances[nearestK]!.responseIndex]!;
					const key = (nearestK * B + nearestBin) * K * B + fromK * B + bin;
					const p = 1 / outRays;
					const coeff = (boFrom[bin]! * p) / boTo[nearestBin]!;
					const existing = cMap.get(key);
					if (existing) existing.coeff += coeff;
					else cMap.set(key, { toK: nearestK, toBin: nearestBin, fromK, fromBin: bin, coeff });
				}
			}
		}
	}
	work.cageOutRays = cageOutRays;
	const cList = [...cMap.values()].sort(
		(a, b) =>
			a.toK - b.toK || a.toBin - b.toBin || a.fromK - b.fromK || a.fromBin - b.fromBin,
	);
	work.cageToCageLinks = cList.length;
	const h0Ext = new Float64Array(nE * 3);
	const rhoExt = new Float64Array(nE * 3);
	for (let e = 0; e < nE; e++) {
		const g = extGlobals[e]!;
		for (let c = 0; c < 3; c++) {
			h0Ext[e * 3 + c] = h0[g * 3 + c]!;
			rhoExt[e * 3 + c] = rho[g * 3 + c]!;
		}
	}

	type FactorData = { S: Float64Array[]; W: Float64Array[]; R: Float64Array[] };

	const runBoundarySolve = (
		data: FactorData[],
	): { ok: true; x: Float64Array; linearResidual: number; iterations: number } | { ok: false; reason: string } => {
		const x = new Float64Array(3 * n);
		const size = nE + instances.length * B;
		let maxIterations = 0;
		let maxResidual = 0;
		for (let c = 0; c < 3; c++) {
			const gK: Float64Array[] = instances.map((inst, k) => {
				const W = data[k]!.W[c]!;
				const nL = inst.map.length;
				const out = new Float64Array(B);
				for (let b = 0; b < B; b++) {
					let sum = 0;
					for (let p = 0; p < nL; p++)
						sum += W[b * nL + p]! * inst.h0Local[p * 3 + c]!;
					out[b] = sum;
				}
				return out;
			});
			const rhs = new Float64Array(size);
			for (let e = 0; e < nE; e++) {
				const rhoE = rhoExt[e * 3 + c]!;
				let sum = h0Ext[e * 3 + c]!;
				for (const entry of gByE[e]!) sum += entry.coeff * gK[entry.k]![entry.bin]!;
				rhs[e] = rhoE * sum;
			}
			for (const entry of cList) {
				const target = nE + entry.toK * B + entry.toBin;
				rhs[target] = (rhs[target] ?? 0) + entry.coeff * gK[entry.fromK]![entry.fromBin]!;
			}
			const apply = (vec: Float64Array, out: Float64Array) => {
				const xB = vec.subarray(0, nE);
				const xLin = vec.subarray(nE);
				const lout = new Float64Array(instances.length * B);
				for (let k = 0; k < instances.length; k++) {
					const Rk = data[k]!.R[c]!;
					const base = k * B;
					for (let i = 0; i < B; i++) {
						let sum = 0;
						const row = i * B;
						for (let j = 0; j < B; j++) sum += Rk[row + j]! * xLin[base + j]!;
						lout[base + i] = sum;
					}
				}
				for (let e = 0; e < nE; e++) {
					const rhoE = rhoExt[e * 3 + c]!;
					let sum = 0;
					for (const entry of fEE[e]!) sum += entry.f * xB[entry.e]!;
					for (const entry of gByE[e]!)
						sum += entry.coeff * lout[entry.k * B + entry.bin]!;
					out[e] = xB[e]! - rhoE * sum;
				}
				for (let i = 0; i < instances.length * B; i++) out[nE + i] = xLin[i]!;
				for (let k = 0; k < instances.length; k++) {
					const base = k * B;
					for (const entry of beList[k]!)
						out[nE + base + entry.bin] = out[nE + base + entry.bin]! - entry.coeff * xB[entry.e]!;
				}
				for (const entry of cList)
					out[nE + entry.toK * B + entry.toBin] =
						out[nE + entry.toK * B + entry.toBin]! -
						entry.coeff * lout[entry.fromK * B + entry.fromBin]!;
			};
			const tolerance = Math.min(1e-9, o.tolerance * 1e-3);
			const maxIter = Math.min(2000, Math.max(200, 2 * size));
			const solved = bicgstab(apply, rhs, tolerance, maxIter);
			maxIterations = Math.max(maxIterations, solved.iterations);
			maxResidual = Math.max(maxResidual, solved.residual);
			if (!solved.converged && !(solved.residual <= tolerance * 10)) {
				return { ok: false, reason: 'boundary-not-converged' };
			}
			const xB = solved.x.subarray(0, nE);
			const xLin = solved.x.subarray(nE);
			for (let e = 0; e < nE; e++) x[extGlobals[e]! * 3 + c] = xB[e]!;
			for (let k = 0; k < instances.length; k++) {
				const inst = instances[k]!;
				const nL = inst.map.length;
				const response = responses[inst.responseIndex]!;
				const Hlocal = new Float64Array(nL);
				for (let p = 0; p < nL; p++) {
					let sum = inst.h0Local[p * 3 + c]!;
					for (let b = 0; b < B; b++)
						sum += response.Qin[p * B + b]! * xLin[k * B + b]!;
					Hlocal[p] = sum;
				}
				const S = data[k]!.S[c]!;
				for (let p = 0; p < nL; p++) {
					let sum = 0;
					for (let j = 0; j < nL; j++) sum += S[p * nL + j]! * Hlocal[j]!;
					const g = inst.map[p]!;
					x[g * 3 + c] = sum;
				}
			}
		}
		if (!x.every(Number.isFinite)) return { ok: false, reason: 'non-finite-solution' };
		return { ok: true, x, linearResidual: maxResidual, iterations: maxIterations };
	};

	const fp32Data: FactorData[] = instances.map((inst) => ({
		S: inst.factor.S,
		W: inst.factor.W,
		R: inst.factor.R,
	}));
	const fp32 = runBoundarySolve(fp32Data);
	if (!fp32.ok) {
		work.fallbackReason = fp32.reason;
		work.bytes = cache.bytes().bytes;
		work.milliseconds = performance.now() - start;
		return { ok: false, reason: fp32.reason, stats: work, bytes: work.bytes };
	}
	work.iterations = fp32.iterations;
	work.linearResidual = fp32.linearResidual;
	const held32 = relativeResidual(original, rho, h0, fp32.x);
	work.heldOutResidual = held32.ratio;
	if (!(held32.ratio <= o.assemblyResidualTolerance)) {
		work.fallbackReason = 'held-out-residual';
		work.bytes = cache.bytes().bytes;
		work.milliseconds = performance.now() - start;
		return {
			ok: false,
			reason: work.fallbackReason,
			stats: work,
			bytes: work.bytes,
		};
	}

	let chosen = fp32.x;
	let chosenResidual = fp32.linearResidual;
	if (o.assemblyFp16 === 'auto' && args.fp16Attempt !== false) {
		const compressedByFactor = new Map<string, FactorData>();
		const compressedResponses = new Map<number, { qout: Float64Array; qin: Float64Array; t: Float64Array }>();
		const fp16Data: FactorData[] = instances.map((inst) => {
			const cached = compressedByFactor.get(inst.factor.key);
			if (cached) return cached;
			const response = responses[inst.responseIndex]!;
			let q = compressedResponses.get(inst.responseIndex);
			if (!q) {
				q = {
					qout: quantizeHalfArray(response.Qout),
					qin: quantizeHalfArray(response.Qin),
					t: quantizeHalfArray(response.T),
				};
				compressedResponses.set(inst.responseIndex, q);
			}
			const nL = response.localPatches;
			const S: Float64Array[] = [];
			const W: Float64Array[] = [];
			const R: Float64Array[] = [];
			for (let c = 0; c < 3; c++) {
				const Sh = quantizeHalfArray(inst.factor.S[c]!);
				const Wh = blockedMatmul(q.qout, Sh, B, nL, nL);
				const WQ = blockedMatmul(Wh, q.qin, B, nL, B);
				const Rh = new Float64Array(B * B);
				for (let i = 0; i < Rh.length; i++) Rh[i] = q.t[i]! + WQ[i]!;
				S.push(Sh);
				W.push(Wh);
				R.push(Rh);
			}
			const data: FactorData = { S, W, R };
			compressedByFactor.set(inst.factor.key, data);
			return data;
		});
		const fp16 = runBoundarySolve(fp16Data);
		if (fp16.ok) {
			const a = fp32.x;
			const b = fp16.x;
			let diff2 = 0;
			let base2 = 0;
			let maxDiff = 0;
			let maxBase = 0;
			for (let i = 0; i < set.patches.length; i++) {
				const area = set.patches[i]!.area;
				for (let c = 0; c < 3; c++) {
					const va = a[i * 3 + c]!;
					const vb = b[i * 3 + c]!;
					const d = Math.abs(va - vb);
					diff2 += area * d * d;
					base2 += area * va * va;
					maxDiff = Math.max(maxDiff, d);
					maxBase = Math.max(maxBase, Math.abs(va));
				}
			}
			const parity = Math.max(
				base2 > 0 ? Math.sqrt(diff2 / base2) : Math.sqrt(diff2),
				maxBase > 0 ? maxDiff / maxBase : maxDiff,
			);
			work.fp16Parity = parity;
			if (parity <= o.assemblyFp16Tolerance) {
				const held16 = relativeResidual(original, rho, h0, fp16.x);
				if (held16.ratio <= o.assemblyResidualTolerance) {
					work.fp16 = 'accepted';
					chosen = fp16.x;
					chosenResidual = fp16.linearResidual;
					work.heldOutResidual = held16.ratio;
				} else {
					work.fp16 = 'rejected';
				}
			} else {
				work.fp16 = 'rejected';
			}
		} else {
			work.fp16 = 'rejected';
		}
	}

	// Metrics for the returned solution. The held-out residual on the untouched
	// D1 operator is reported in work.heldOutResidual; the solve status records
	// the boundary linear residual certificate.
	const solution: Solution = {
		x: chosen,
		residual: chosenResidual,
		bound: chosenResidual,
		q: 0,
		sweeps: work.iterations,
		multigrid: null,
		status: 'converged',
		withheld: new Uint8Array(n),
		milliseconds: performance.now() - start,
	};
	work.accepted = true;
	work.bytes = cache.bytes().bytes;
	work.milliseconds = performance.now() - start;
	return { ok: true, solution, stats: work, bytes: work.bytes };
}
