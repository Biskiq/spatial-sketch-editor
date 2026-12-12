/**
 * Short-characteristic chords of the E1 directional solver (see `ms-orders.ts`).
 *
 * Each (radius row, view node) owns one straight chord: upward views run to
 * the next row up; downward sky views to the next row down, or back to their
 * own row past the tangent point; ground views to the next row down (the
 * ground row's ground views end on the surface). The chord geometry is shared
 * by every body cosine and azimuth; per band it carries the transmittance, the
 * density-weighted source integrals for a field varying linearly between the
 * chord's ends, and per sub-step integrals for the analytic first order.
 */

import { densitiesAt, type Densities, type SpectralMedium } from './medium';
import { viewIndex, type MsGrid, type MsGridOptions } from './ms-grid';

export type MsSolverOptions = MsGridOptions & {
	/** Bands to solve (default all). */
	readonly bands?: readonly number[];
	readonly maxOrders?: number;
	/** Stop when the estimated remainder falls below this fraction of the accumulated field. */
	readonly tolerance?: number;
	/** Add the geometric tail of the dominant mode once the order ratio is stable. */
	readonly accelerate?: boolean;
	/** Largest optical depth of one chord sub-step. */
	readonly subStepDepth?: number;
	/** Longest chord sub-step, metres. */
	readonly subStepLength?: number;
	/** First order by long characteristics (exact, default) or short characteristics. */
	readonly firstOrder?: 'long' | 'short';
	readonly pathStepDepth?: number;
	readonly pathStepLength?: number;
	/** Diagnostics: receives each order's monopole norm per band. */
	readonly observe?: (order: number, band: number, norm: number) => void;
	/** Progress: called as the long-characteristic first order begins each radius (most of a block's time). */
	readonly observeFirstOrder?: (radius: number, radiusCount: number) => void;
	/** Diagnostics: receives each order's node radiance for the solved bands ([band][node]). */
	readonly observeRadiance?: (order: number, radiance: Float32Array) => void;
};

export const MS_SOLVER_DEFAULTS: {
	readonly maxOrders: number;
	readonly tolerance: number;
	readonly accelerate: boolean;
	readonly subStepDepth: number;
	readonly subStepLength: number;
	readonly firstOrder: 'long' | 'short';
} = {
	maxOrders: 80,
	tolerance: 2e-4,
	accelerate: true,
	subStepDepth: 0.05,
	subStepLength: 10_000,
	firstOrder: 'long',
};

/** Solver output for a set of bands; arrays are band-major ([band][…]). */
export type MsBandSolution = {
	readonly bands: readonly number[];
	/** Rayleigh-scattered field: [band][radius][cosine][4] coefficients of Y00, Y20, Y21, Y22. */
	readonly rayleigh: Float32Array;
	/** Aerosol-scattered field sampled on the nodes: [band][node]. */
	readonly aerosol: Float32Array;
	/** Diffuse ground irradiance per unit TOA irradiance: [band][cosine]. */
	readonly groundIrradiance: Float64Array;
	readonly diagnostics: readonly MsBandDiagnostics[];
};

export type MsBandDiagnostics = {
	readonly band: number;
	readonly orders: number;
	/**
	 * `converged`: remainder below tolerance; `accelerated`: the order ratio was
	 * stable (three successive ratio differences within `MS_RATIO_STABILITY`) and the geometric tail was added; `limit`: the
	 * order cap was reached (unqualified).
	 */
	readonly stop: 'converged' | 'accelerated' | 'limit';
	readonly ratio: number;
	/** Tail added by acceleration, as a fraction of the accumulated monopole. */
	readonly tail: number;
	/** Estimated remaining fraction after stopping. */
	readonly remainder: number;
	/** Most negative aerosol-field sample relative to the field's largest sample. */
	readonly negativity: number;
};

/** Chord geometry of one (radius row, view node), shared by all cosines and azimuths. */
export type Chords = {
	readonly exit: Int32Array; // exit row, −1 when the chord leaves the atmosphere with nothing beyond
	readonly length: Float64Array;
	readonly exitMu: Float64Array;
	readonly exitK0: Int32Array; // absolute view node of the lower interpolation corner
	readonly exitTk: Float64Array;
	readonly subStart: Int32Array; // sub-steps [subStart[c], subStart[c+1])
	readonly subT: Float64Array;
	readonly subR: Float64Array;
};

/** Per-band chord weights. */
export type ChordWeights = {
	readonly transmittance: Float64Array;
	readonly w0R: Float64Array;
	readonly w1R: Float64Array;
	readonly w0A: Float64Array;
	readonly w1A: Float64Array;
	/** Per sub-step `∫ T σ_X ρ_X dt` (first order). */
	readonly subR: Float64Array;
	readonly subA: Float64Array;
};

export function groupBounds(grid: MsGrid, k: number): [number, number] {
	const g = grid.groupStart;
	if (k < g[1]) return [g[0], g[1] - 1];
	if (k < g[2]) return [g[1], g[2] - 1];
	return [g[2], g[3] - 1];
}

export function chordExit(
	grid: MsGrid,
	i: number,
	k: number,
): { exit: number; length: number; mu: number; group: 0 | 1 | 2 } {
	const r = grid.radii[i]!;
	const mu = grid.views[i * grid.viewCount + k]!;
	const g = grid.groupStart;
	const last = grid.options.radiusCount - 1;
	const toRow = (e: number, down: boolean) => {
		const re = grid.radii[e]!;
		const rmu = r * mu;
		const disc = Math.max(0, rmu * rmu - (r * r - re * re));
		const length = down ? Math.max(0, -rmu - Math.sqrt(disc)) : -rmu + Math.sqrt(disc);
		return { length, mu: (rmu + length) / re };
	};
	if (k < g[1]) {
		if (i === last) return { exit: -1, length: 0, mu, group: 0 };
		const c = toRow(i + 1, false);
		return { exit: i + 1, length: c.length, mu: c.mu, group: 0 };
	}
	if (k < g[2]) {
		if (i === 0) return { exit: -1, length: 0, mu, group: 1 };
		const tangent = r * Math.sqrt(Math.max(0, 1 - mu * mu));
		if (tangent < grid.radii[i - 1]!) {
			const c = toRow(i - 1, true);
			// The ground row has no downward sky views: a grazing chord reaching it
			// continues horizontally, i.e. as that row's upward view at μ = 0.
			if (i - 1 === 0) return { exit: 0, length: c.length, mu: 0, group: 0 };
			return { exit: i - 1, length: c.length, mu: Math.min(0, c.mu), group: 1 };
		}
		// Past the tangent point the chord returns to its own row looking up.
		return { exit: i === last ? -1 : i, length: -2 * r * mu, mu: -mu, group: 0 };
	}
	if (i === 0) return { exit: -1, length: 0, mu, group: 2 };
	const c = toRow(i - 1, true);
	return { exit: i - 1, length: c.length, mu: c.mu, group: 2 };
}

const densities: Densities = { rayleigh: 0, aerosol: 0, ozone: 0 };

export function buildChords(
	medium: SpectralMedium,
	grid: MsGrid,
	o: Pick<typeof MS_SOLVER_DEFAULTS, 'subStepDepth' | 'subStepLength'>,
): Chords {
	const count = grid.options.radiusCount * grid.viewCount;
	const exit = new Int32Array(count);
	const length = new Float64Array(count);
	const exitMu = new Float64Array(count);
	const exitK0 = new Int32Array(count);
	const exitTk = new Float64Array(count);
	const subStart = new Int32Array(count + 1);
	const subT: number[] = [];
	const subR: number[] = [];
	let peak = 0;
	for (let b = 0; b < medium.rayleigh.length; b += 1)
		peak = Math.max(
			peak,
			medium.rayleigh[b]! +
				medium.aerosolScattering[b]! +
				medium.aerosolAbsorption[b]! +
				medium.ozone[b]!,
		);
	for (let i = 0; i < grid.options.radiusCount; i += 1) {
		const r = grid.radii[i]!;
		for (let k = 0; k < grid.viewCount; k += 1) {
			const c = i * grid.viewCount + k;
			const chord = chordExit(grid, i, k);
			exit[c] = chord.exit;
			length[c] = chord.length;
			exitMu[c] = chord.mu;
			if (chord.exit >= 0) {
				const index = viewIndex(grid, chord.exit, chord.mu, chord.group);
				const [lo, hi] = groupBounds(grid, grid.groupStart[chord.group]);
				const k0 = Math.min(hi - 1, Math.max(lo, Math.floor(index)));
				exitK0[c] = k0;
				exitTk[c] = Math.min(1, Math.max(0, index - k0));
			}
			subStart[c] = subT.length;
			if (chord.length > 0) {
				const mu = grid.views[c]!;
				// Sub-steps bounded by optical depth (densest end) and length.
				const rEnd = Math.sqrt(r * r + 2 * r * mu * chord.length + chord.length * chord.length);
				const rMin =
					mu < 0 ? Math.max(grid.groundRadius, r * Math.sqrt(Math.max(0, 1 - mu * mu))) : r;
				densitiesAt(medium, Math.min(rMin, rEnd), densities);
				const sigma = peak * Math.max(densities.rayleigh, densities.aerosol, densities.ozone);
				const n = Math.max(
					4,
					Math.ceil((sigma * chord.length) / o.subStepDepth),
					Math.ceil(chord.length / o.subStepLength),
				);
				for (let s = 0; s < n; s += 1) {
					const t = ((s + 0.5) / n) * chord.length;
					subT.push(t);
					subR.push(Math.sqrt(r * r + 2 * r * mu * t + t * t));
				}
			}
		}
	}
	subStart[count] = subT.length;
	return {
		exit,
		length,
		exitMu,
		exitK0,
		exitTk,
		subStart,
		subT: Float64Array.from(subT),
		subR: Float64Array.from(subR),
	};
}

export function chordWeights(
	medium: SpectralMedium,
	grid: MsGrid,
	chords: Chords,
	band: number,
): ChordWeights {
	const count = grid.options.radiusCount * grid.viewCount;
	const transmittance = new Float64Array(count);
	const w0R = new Float64Array(count);
	const w1R = new Float64Array(count);
	const w0A = new Float64Array(count);
	const w1A = new Float64Array(count);
	const subR = new Float64Array(chords.subT.length);
	const subA = new Float64Array(chords.subT.length);
	const sR = medium.rayleigh[band]!;
	const sA = medium.aerosolScattering[band]!;
	const kA = sA + medium.aerosolAbsorption[band]!;
	const kO = medium.ozone[band]!;
	for (let c = 0; c < count; c += 1) {
		let T = 1;
		const L = chords.length[c]!;
		const start = chords.subStart[c]!;
		const end = chords.subStart[c + 1]!;
		const width = end > start ? L / (end - start) : 0;
		for (let s = start; s < end; s += 1) {
			densitiesAt(medium, chords.subR[s]!, densities);
			const sigma = sR * densities.rayleigh + kA * densities.aerosol + kO * densities.ozone;
			const optical = sigma * width;
			const stepT = Math.exp(-optical);
			const integral = T * (optical > 1e-7 ? (1 - stepT) / sigma : width);
			const fr = sR * densities.rayleigh * integral;
			const fa = sA * densities.aerosol * integral;
			subR[s] = fr;
			subA[s] = fa;
			const x = chords.subT[s]! / L;
			w0R[c] = w0R[c]! + fr * (1 - x);
			w1R[c] = w1R[c]! + fr * x;
			w0A[c] = w0A[c]! + fa * (1 - x);
			w1A[c] = w1A[c]! + fa * x;
			T *= stepT;
		}
		transmittance[c] = T;
	}
	return { transmittance, w0R, w1R, w0A, w1A, subR, subA };
}
