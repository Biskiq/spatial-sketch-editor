/**
 * The E1 directional multiple-scattering solver: nonlocal spherical transport
 * of every scattering order with directional redistribution and an iterated
 * Lambertian ground, per unit top-of-atmosphere body irradiance.
 *
 * Order accounting (each atmospheric event and each ground reflection counts once):
 *
 *   q₁ = V T_s (σ_R ρ_R p_R(ν) + σ_a ρ_a p_HG(ν)),   b₁ = ρ/π · V T_s max(u, 0)
 *   I_n = C q_n + B b_n
 *   q_{n+1} = σ_R ρ_R (P_R ∗ I_n) + σ_a ρ_a (P_HG ∗ I_n),   b_{n+1} = ρ/π · H I_n
 *
 * `C` integrates a source to the next boundary with transmittance, `B`
 * transmits a ground radiance, `H` is the cosine-weighted upward hemisphere at
 * the ground and `P ∗` the phase convolution, applied on real spherical
 * harmonics of the local meridian frame (`χ_l = 1, 0.1` for Rayleigh at
 * l = 0, 2; `g^l` for Henyey–Greenstein). The delivered products are the
 * density-free scattered fields `A_R = P_R ∗ Σ_{n≥1} I_n` and
 * `A_A = P_HG ∗ Σ_{n≥1} I_n`, so the multiple-scattering source at any point
 * is `σ_R ρ_R A_R + σ_a ρ_a A_A` in the local look direction, and the ground
 * diffuse irradiance `D = Σ_{n≥1} H I_n`.
 *
 * Streaming uses short characteristics (`ms-chords.ts`): a node's radiance is
 * its chord's source integral plus the chord transmittance times the radiance
 * interpolated at the chord's exit. Upward views sweep from the top row down,
 * downward views from the ground row up. The first order's source is analytic
 * at every chord sub-step (body transmittance from the column table); later
 * orders take the scattered fields linear along the chord between its ends.
 *
 * Bands are independent: a caller may solve any subset (one worker per block).
 */

import { sampleColumnTable, type ColumnTable, type Columns } from './columns';
import type { SpectralMedium } from './medium';
import {
	buildChords,
	chordWeights,
	MS_SOLVER_DEFAULTS,
	type ChordWeights,
	type Chords,
	type MsBandDiagnostics,
	type MsBandSolution,
	type MsSolverOptions,
} from './ms-chords';
import { azimuthIndex, buildMsGrid, cosineIndex, meridianCosine, type MsGrid } from './ms-grid';
import { buildMsPaths, MS_PATH_DEFAULTS, firstOrderLong, msPathWeights } from './ms-first';
import { henyeyGreensteinPhase, rayleighPhase } from './transport';

/** Exit interpolation of every node: base corner, body-cosine and azimuth fractions. */
type Corners = { base: Int32Array; tu: Float32Array; tq: Float32Array };

export function nodeIndex(grid: MsGrid, i: number, j: number, k: number, q: number): number {
	return ((i * grid.options.cosineCount + j) * grid.viewCount + k) * grid.azimuthCount + q;
}

function lookDirection(grid: MsGrid, i: number, j: number, k: number, q: number): number {
	const mu = grid.views[i * grid.viewCount + k]!;
	const u = grid.cosines[j]!;
	return (
		mu * u + Math.sqrt(Math.max(0, 1 - mu * mu) * Math.max(0, 1 - u * u)) * grid.azimuthCosines[q]!
	);
}

function buildCorners(grid: MsGrid, chords: Chords): Corners {
	const n = grid.nodeCount;
	const base = new Int32Array(n).fill(-1);
	const tu = new Float32Array(n);
	const tq = new Float32Array(n);
	const o = grid.options;
	for (let i = 0; i < o.radiusCount; i += 1)
		for (let j = 0; j < o.cosineCount; j += 1)
			for (let k = 0; k < grid.viewCount; k += 1) {
				const c = i * grid.viewCount + k;
				const e = chords.exit[c]!;
				if (e < 0) continue;
				const r = grid.radii[i]!;
				const re = grid.radii[e]!;
				const L = chords.length[c]!;
				const mue = chords.exitMu[c]!;
				for (let q = 0; q < grid.azimuthCount; q += 1) {
					const nu = lookDirection(grid, i, j, k, q);
					const ue = Math.min(1, Math.max(-1, (r * grid.cosines[j]! + L * nu) / re));
					const fj = cosineIndex(grid, ue);
					const j0 = Math.min(o.cosineCount - 2, Math.floor(fj));
					const fq = azimuthIndex(grid, meridianCosine(nu, mue, ue));
					const q0 = Math.min(o.azimuthIntervals - 1, Math.floor(fq));
					const node = nodeIndex(grid, i, j, k, q);
					base[node] = nodeIndex(grid, e, j0, chords.exitK0[c]!, q0);
					tu[node] = fj - j0;
					tq[node] = fq - q0;
				}
			}
	return { base, tu, tq };
}

/** Trilinear exit value of `field` (offset to the band) at `node`. */
function gather(
	grid: MsGrid,
	field: Float32Array,
	offset: number,
	corners: Corners,
	tk: number,
	node: number,
): number {
	const b = offset + corners.base[node]!;
	const tu = corners.tu[node]!;
	const tq = corners.tq[node]!;
	const dk = grid.azimuthCount;
	const du = grid.viewCount * dk;
	const a0 = field[b]! * (1 - tq) + field[b + 1]! * tq;
	const a1 = field[b + dk]! * (1 - tq) + field[b + dk + 1]! * tq;
	const a2 = field[b + du]! * (1 - tq) + field[b + du + 1]! * tq;
	const a3 = field[b + du + dk]! * (1 - tq) + field[b + du + dk + 1]! * tq;
	const lo = (1 - tk) * a0 + tk * a1;
	const hi = (1 - tk) * a2 + tk * a3;
	// Geometric along the body cosine, where twilight fields decay exponentially;
	// linear where a corner is unlit.
	if (lo > 0 && hi > 0 && tu > 0 && tu < 1) return lo * Math.pow(hi / lo, tu);
	return (1 - tu) * lo + tu * hi;
}

type Block = {
	readonly bands: readonly number[];
	readonly weights: readonly ChordWeights[];
	/** Current order's radiance, scattered fields of the previous order: [band][node]. */
	readonly radiance: Float32Array;
	readonly rayleighField: Float32Array;
	readonly aerosolField: Float32Array;
	/** Ground radiance of the current order per band and cosine. */
	readonly ground: Float64Array;
};

/** One order's sweep. `first` evaluates the analytic single-scattering source. */
function sweep(
	medium: SpectralMedium,
	columns: ColumnTable,
	grid: MsGrid,
	chords: Chords,
	corners: Corners,
	block: Block,
	first: boolean,
): void {
	const o = grid.options;
	const N = grid.nodeCount;
	const nb = block.bands.length;
	const cols: Columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const bodyT = new Float64Array(nb);
	const g = grid.groupStart;
	const visit = (i: number, k: number) => {
		const c = i * grid.viewCount + k;
		const tk = chords.exitTk[c]!;
		const groundNode = i === 0 && k >= g[2];
		for (let j = 0; j < o.cosineCount; j += 1)
			for (let q = 0; q < grid.azimuthCount; q += 1) {
				const node = nodeIndex(grid, i, j, k, q);
				if (groundNode) {
					for (let b = 0; b < nb; b += 1)
						block.radiance[b * N + node] = block.ground[b * o.cosineCount + j]!;
					continue;
				}
				const hasExit = corners.base[node]! >= 0;
				if (first) {
					const nu = lookDirection(grid, i, j, k, q);
					const pr = rayleighPhase(nu);
					const pa = henyeyGreensteinPhase(nu, medium.aerosolAsymmetry);
					const r = grid.radii[i]!;
					const u = grid.cosines[j]!;
					for (let b = 0; b < nb; b += 1) block.radiance[b * N + node] = 0;
					for (let s = chords.subStart[c]!; s < chords.subStart[c + 1]!; s += 1) {
						const rt = chords.subR[s]!;
						const ut = (r * u + chords.subT[s]! * nu) / rt;
						if (!sampleColumnTable(columns, rt, ut, cols)) continue;
						for (let b = 0; b < nb; b += 1) {
							const band = block.bands[b]!;
							const tau =
								medium.rayleigh[band]! * cols.rayleigh +
								(medium.aerosolScattering[band]! + medium.aerosolAbsorption[band]!) * cols.aerosol +
								medium.ozone[band]! * cols.ozone;
							bodyT[b] = Math.exp(-tau);
							const w = block.weights[b]!;
							block.radiance[b * N + node] += bodyT[b]! * (pr * w.subR[s]! + pa * w.subA[s]!);
						}
					}
					if (hasExit)
						for (let b = 0; b < nb; b += 1)
							block.radiance[b * N + node] +=
								block.weights[b]!.transmittance[c]! *
								gather(grid, block.radiance, b * N, corners, tk, node);
					continue;
				}
				for (let b = 0; b < nb; b += 1) {
					const w = block.weights[b]!;
					const off = b * N;
					let value =
						w.w0R[c]! * block.rayleighField[off + node]! +
						w.w0A[c]! * block.aerosolField[off + node]!;
					if (hasExit) {
						value +=
							w.w1R[c]! * gather(grid, block.rayleighField, off, corners, tk, node) +
							w.w1A[c]! * gather(grid, block.aerosolField, off, corners, tk, node) +
							w.transmittance[c]! * gather(grid, block.radiance, off, corners, tk, node);
					}
					block.radiance[off + node] = value;
				}
			}
	};
	for (let i = o.radiusCount - 1; i >= 0; i -= 1) for (let k = g[0]; k < g[1]; k += 1) visit(i, k);
	for (let i = 0; i < o.radiusCount; i += 1) for (let k = g[1]; k < g[3]; k += 1) visit(i, k);
}

/** Harmonic moments of the current radiance per band and cell: [band][cell][term]. */
function project(grid: MsGrid, block: Block, moments: Float64Array): void {
	const o = grid.options;
	const N = grid.nodeCount;
	const T = grid.termCount;
	const M = o.degree + 1;
	const cells = o.radiusCount * o.cosineCount;
	const fourier = new Float64Array(grid.viewCount * M);
	for (let b = 0; b < block.bands.length; b += 1)
		for (let cell = 0; cell < cells; cell += 1) {
			const i = Math.floor(cell / o.cosineCount);
			const nodeBase = b * N + cell * grid.viewCount * grid.azimuthCount;
			fourier.fill(0);
			for (let k = 0; k < grid.viewCount; k += 1)
				for (let q = 0; q < grid.azimuthCount; q += 1) {
					const v = block.radiance[nodeBase + k * grid.azimuthCount + q]! * grid.azimuthWeights[q]!;
					if (v === 0) continue;
					for (let m = 0; m < M; m += 1) fourier[k * M + m] += v * grid.fourier[q * M + m]!;
				}
			const out = (b * cells + cell) * T;
			for (let t = 0; t < T; t += 1) moments[out + t] = 0;
			for (let k = 0; k < grid.viewCount; k += 1) {
				const wk = grid.viewWeights[i * grid.viewCount + k]!;
				if (wk === 0) continue;
				const leg = (i * grid.viewCount + k) * T;
				for (let t = 0; t < T; t += 1)
					moments[out + t] += wk * grid.legendre[leg + t]! * fourier[k * M + grid.termM[t]!]!;
			}
		}
}

/** Scattered fields on the nodes from moments: Rayleigh (l = 0, 2) and Henyey–Greenstein (`g^l`). */
function synthesize(
	grid: MsGrid,
	bands: number,
	moments: Float64Array,
	g: number,
	rayleighField: Float32Array,
	aerosolField: Float32Array,
): void {
	const o = grid.options;
	const N = grid.nodeCount;
	const T = grid.termCount;
	const M = o.degree + 1;
	const cells = o.radiusCount * o.cosineCount;
	const gl = Array.from({ length: o.degree + 1 }, (_, l) => g ** l);
	const sumA = new Float64Array(M);
	const sumR = new Float64Array(3);
	for (let b = 0; b < bands; b += 1)
		for (let cell = 0; cell < cells; cell += 1) {
			const i = Math.floor(cell / o.cosineCount);
			const mom = (b * cells + cell) * T;
			const nodeBase = b * N + cell * grid.viewCount * grid.azimuthCount;
			for (let k = 0; k < grid.viewCount; k += 1) {
				const leg = (i * grid.viewCount + k) * T;
				sumA.fill(0);
				sumR.fill(0);
				for (let t = 0; t < T; t += 1) {
					const l = grid.termL[t]!;
					const v = moments[mom + t]! * grid.legendre[leg + t]!;
					sumA[grid.termM[t]!] += gl[l]! * v;
					if (l === 0) sumR[0] += v;
					else if (l === 2) sumR[grid.termM[t]!] += 0.1 * v;
				}
				for (let q = 0; q < grid.azimuthCount; q += 1) {
					const f = q * M;
					let a = 0;
					for (let m = 0; m < M; m += 1) a += sumA[m]! * grid.fourier[f + m]!;
					const node = nodeBase + k * grid.azimuthCount + q;
					aerosolField[node] = a;
					rayleighField[node] =
						sumR[0]! + sumR[1]! * grid.fourier[f + 1]! + sumR[2]! * grid.fourier[f + 2]!;
				}
			}
		}
}

/**
 * Relative tolerance on successive order ratios before the geometric tail is
 * added. In thick forward-scattering media the ratio overshoots and decays to
 * its asymptote; a looser test (1 %) fired at the transient peak and overstated
 * the tail (AOD 3, ω 1, g 0.95: 1.20 × the conservative energy bound).
 */
export const MS_RATIO_STABILITY = 0.002;

/** Three successive ratio differences all within `MS_RATIO_STABILITY`. */
function ratioStable(history: readonly number[], ratio: number): boolean {
	const n = history.length;
	if (n < 6) return false;
	let previous = ratio;
	for (let k = 2; k <= 4; k += 1) {
		const r = history[n - k]! / history[n - k - 1]!;
		if (!(Math.abs(previous - r) < MS_RATIO_STABILITY * ratio)) return false;
		previous = r;
	}
	return true;
}

/** Cosine-weighted upward hemisphere of the current radiance at the ground row: [band][cosine]. */
function groundIrradiance(grid: MsGrid, block: Block, out: Float64Array): void {
	const o = grid.options;
	const N = grid.nodeCount;
	for (let b = 0; b < block.bands.length; b += 1)
		for (let j = 0; j < o.cosineCount; j += 1) {
			let e = 0;
			for (let k = grid.groupStart[0]; k < grid.groupStart[1]; k += 1) {
				const mu = grid.views[k]!;
				const wk = grid.viewWeights[k]! * mu;
				for (let q = 0; q < grid.azimuthCount; q += 1)
					e += wk * grid.azimuthWeights[q]! * block.radiance[b * N + nodeIndex(grid, 0, j, k, q)]!;
			}
			out[b * o.cosineCount + j] = e;
		}
}

function directGround(
	medium: SpectralMedium,
	columns: ColumnTable,
	grid: MsGrid,
	bands: readonly number[],
	out: Float64Array,
): void {
	const cols: Columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const o = grid.options;
	for (let j = 0; j < o.cosineCount; j += 1) {
		const u = grid.cosines[j]!;
		const lit = u > 0 && sampleColumnTable(columns, grid.groundRadius, u, cols);
		for (let b = 0; b < bands.length; b += 1) {
			const band = bands[b]!;
			const tau =
				medium.rayleigh[band]! * cols.rayleigh +
				(medium.aerosolScattering[band]! + medium.aerosolAbsorption[band]!) * cols.aerosol +
				medium.ozone[band]! * cols.ozone;
			out[b * o.cosineCount + j] = lit
				? (medium.groundAlbedo[band]! / Math.PI) * Math.exp(-tau) * u
				: 0;
		}
	}
}

export function solveMsBands(
	medium: SpectralMedium,
	columns: ColumnTable,
	options: MsSolverOptions = {},
	prepared?: { grid: MsGrid; chords: Chords },
): MsBandSolution & { readonly grid: MsGrid } {
	const o = { ...MS_SOLVER_DEFAULTS, ...MS_PATH_DEFAULTS, ...options };
	const grid = prepared?.grid ?? buildMsGrid(medium, options);
	const chords = prepared?.chords ?? buildChords(medium, grid, o);
	const corners = buildCorners(grid, chords);
	const bands = options.bands ?? Array.from(medium.rayleigh, (_, b) => b);
	const nb = bands.length;
	const N = grid.nodeCount;
	const go = grid.options;
	const cells = go.radiusCount * go.cosineCount;
	const T = grid.termCount;
	const block: Block = {
		bands,
		weights: bands.map((band) => chordWeights(medium, grid, chords, band)),
		radiance: new Float32Array(nb * N),
		rayleighField: new Float32Array(nb * N),
		aerosolField: new Float32Array(nb * N),
		ground: new Float64Array(nb * go.cosineCount),
	};
	const moments = new Float64Array(nb * cells * T);
	const total = new Float64Array(nb * cells * T);
	const irradiance = new Float64Array(nb * go.cosineCount);
	const groundTotal = new Float64Array(nb * go.cosineCount);
	const norms: number[][] = bands.map(() => []);
	const done = new Array<boolean>(nb).fill(false);
	const diagnostics: MsBandDiagnostics[] = bands.map((band) => ({
		band,
		orders: 0,
		stop: 'limit',
		ratio: 0,
		tail: 0,
		remainder: 0,
		negativity: 0,
	}));
	directGround(medium, columns, grid, bands, block.ground);
	for (let order = 1; order <= o.maxOrders && done.some((d) => !d); order += 1) {
		if (order === 1 && o.firstOrder === 'long') {
			const paths = buildMsPaths(medium, grid, o);
			const weights = bands.map((band) => msPathWeights(medium, paths, band));
			firstOrderLong(
				medium,
				columns,
				grid,
				paths,
				weights,
				bands,
				block.radiance,
				o.observeFirstOrder,
			);
			const g = grid.groupStart;
			for (let j = 0; j < go.cosineCount; j += 1)
				for (let k = g[2]; k < g[3]; k += 1)
					for (let q = 0; q < grid.azimuthCount; q += 1)
						for (let b = 0; b < nb; b += 1)
							block.radiance[b * N + nodeIndex(grid, 0, j, k, q)] =
								block.ground[b * go.cosineCount + j]!;
		} else sweep(medium, columns, grid, chords, corners, block, order === 1);
		o.observeRadiance?.(order, block.radiance);
		project(grid, block, moments);
		groundIrradiance(grid, block, irradiance);
		for (let b = 0; b < nb; b += 1) {
			if (done[b]) continue;
			let norm = 0;
			let sum = 0;
			for (let cell = 0; cell < cells; cell += 1) {
				const at = (b * cells + cell) * T;
				norm += moments[at]!;
				for (let t = 0; t < T; t += 1) total[at + t] += moments[at + t]!;
				sum += total[at]!;
			}
			for (let j = 0; j < go.cosineCount; j += 1)
				groundTotal[b * go.cosineCount + j] += irradiance[b * go.cosineCount + j]!;
			const history = norms[b]!;
			history.push(norm);
			o.observe?.(order, bands[b]!, norm);
			const n = history.length;
			const ratio = n >= 2 && history[n - 2]! > 0 ? Math.min(0.999, norm / history[n - 2]!) : 0;
			const remainder = sum > 0 ? (norm * ratio) / (1 - ratio) / sum : 0;
			const stable = ratioStable(history, ratio);
			const converged = norm === 0 || (n >= 3 && remainder < o.tolerance);
			const accelerated = o.accelerate && stable;
			if (converged || accelerated || order === o.maxOrders) {
				let tail = 0;
				if ((accelerated || order === o.maxOrders) && o.accelerate && ratio > 0 && !converged) {
					const factor = ratio / (1 - ratio);
					for (let cell = 0; cell < cells; cell += 1) {
						const at = (b * cells + cell) * T;
						for (let t = 0; t < T; t += 1) total[at + t] += moments[at + t]! * factor;
					}
					for (let j = 0; j < go.cosineCount; j += 1)
						groundTotal[b * go.cosineCount + j] += irradiance[b * go.cosineCount + j]! * factor;
					tail = sum > 0 ? (norm * factor) / sum : 0;
				}
				done[b] = true;
				diagnostics[b] = {
					band: bands[b]!,
					orders: order,
					stop: converged ? 'converged' : accelerated ? 'accelerated' : 'limit',
					ratio,
					tail,
					remainder,
					negativity: 0,
				};
			}
		}
		// Next order's sources from this order's radiance (all bands; finished ones are unused).
		synthesize(grid, nb, moments, medium.aerosolAsymmetry, block.rayleighField, block.aerosolField);
		for (let b = 0; b < nb; b += 1) {
			const albedo = medium.groundAlbedo[bands[b]!]! / Math.PI;
			for (let j = 0; j < go.cosineCount; j += 1)
				block.ground[b * go.cosineCount + j] = albedo * irradiance[b * go.cosineCount + j]!;
		}
	}
	// Delivered fields from the accumulated moments.
	synthesize(grid, nb, total, medium.aerosolAsymmetry, block.rayleighField, block.aerosolField);
	const rayleigh = new Float32Array(nb * cells * 4);
	const Y00 = 1 / Math.sqrt(4 * Math.PI);
	for (let b = 0; b < nb; b += 1)
		for (let cell = 0; cell < cells; cell += 1) {
			const at = (b * cells + cell) * T;
			// Terms 0 (l0m0) and 3, 4, 5 (l2m0, l2m1, l2m2) in l-major order.
			const out = (b * cells + cell) * 4;
			rayleigh[out] = total[at]! * Y00;
			rayleigh[out + 1] = 0.1 * total[at + 3]!;
			rayleigh[out + 2] = 0.1 * total[at + 4]!;
			rayleigh[out + 3] = 0.1 * total[at + 5]!;
		}
	for (let b = 0; b < nb; b += 1) {
		let max = 0;
		let min = 0;
		for (let node = 0; node < N; node += 1) {
			const v = block.aerosolField[b * N + node]!;
			if (v > max) max = v;
			if (v < min) min = v;
		}
		diagnostics[b] = { ...diagnostics[b]!, negativity: max > 0 ? min / max : 0 };
	}
	return {
		grid,
		bands,
		rayleigh,
		aerosol: block.aerosolField,
		groundIrradiance: groundTotal,
		diagnostics,
	};
}

export type { Corners as MsCorners };
