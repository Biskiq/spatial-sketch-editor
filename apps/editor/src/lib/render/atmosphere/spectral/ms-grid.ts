/**
 * Phase-space grid of the E1 directional multiple-scattering solver.
 *
 * For one unit body direction `s` the clear-sky radiance and every scattering
 * source depend on four coordinates (Sun-meridian symmetry): radius `r`, body
 * cosine `u = n·s`, view cosine `μ = n·w` and the azimuth `φ ∈ [0, π]` of the
 * look direction `w` from the body's vertical plane, where `n` is the local
 * radial. Along a straight ray `ν = w·s` is constant and
 *
 *   r_t² = r² + 2rμt + t²,  μ_t = (rμ + t)/r_t,  u_t = (ru + tν)/r_t,
 *   cos φ_t = (ν − μ_t u_t) / √((1 − μ_t²)(1 − u_t²)).
 *
 * Nodes: radii on quadratic height (ground and top exact), body cosines
 * `u = s|s|` with `s` uniform (crowding the terminator), view cosines on
 * Clenshaw–Curtis nodes split at each radius's geometric horizon `μ_h(r)` so
 * ground-meeting and sky rays never share an interpolation cell, and uniform
 * azimuths on [0, π]. Real spherical harmonics in the local meridian frame,
 * `Y_lm = K_lm P_l^m(μ) cos mφ` (sine terms vanish by symmetry), carry the
 * phase convolutions: for an incident field with moments `a_lm`, a phase
 * function with Legendre moments `χ_l` scatters `χ_l a_lm`.
 */

import { horizonMu } from './columns';
import type { SpectralMedium } from './medium';

export type MsGridOptions = {
	readonly radiusCount?: number;
	readonly cosineCount?: number;
	/** Clenshaw–Curtis intervals on upward views [0, 1]. */
	readonly upIntervals?: number;
	/** Clenshaw–Curtis intervals on downward sky views [μ_h, 0]. */
	readonly downIntervals?: number;
	/** Clenshaw–Curtis intervals on the ground side [−1, μ_h]. */
	readonly groundIntervals?: number;
	/** Uniform azimuth intervals on [0, π]. */
	readonly azimuthIntervals?: number;
	/** Harmonic degree of the scattered (phase-convolved) fields. */
	readonly degree?: number;
};

/** The qualified production grid (QA record: resolution ladder and reference comparison). */
export const MS_GRID_DEFAULTS = {
	radiusCount: 16,
	cosineCount: 40,
	upIntervals: 16,
	downIntervals: 8,
	groundIntervals: 8,
	azimuthIntervals: 16,
	degree: 12,
} as const;

export type MsGrid = {
	readonly options: Required<MsGridOptions>;
	readonly groundRadius: number;
	readonly topRadius: number;
	readonly radii: Float64Array;
	readonly horizons: Float64Array;
	readonly cosines: Float64Array;
	/**
	 * View-cosine nodes per radius, `viewCount` each, in three groups that never
	 * share an interpolation cell: up [0, 1] (descending from 1), sky-down
	 * [μ_h, 0] (descending from 0; degenerate on the ground row) and ground
	 * [−1, μ_h] (descending from μ_h).
	 */
	readonly views: Float64Array;
	readonly viewWeights: Float64Array;
	readonly viewCount: number;
	/** First node of each group: up, sky-down, ground, end. */
	readonly groupStart: readonly [number, number, number, number];
	readonly azimuths: Float64Array;
	readonly azimuthCosines: Float64Array;
	/** Full-circle trapezoid weights on [0, π] (symmetric field). */
	readonly azimuthWeights: Float64Array;
	readonly azimuthCount: number;
	/** Harmonic terms `(l, m)` with m ≤ l ≤ degree, in order l-major. */
	readonly termL: Int32Array;
	readonly termM: Int32Array;
	readonly termCount: number;
	/** `K_lm P_l^m(μ_k)` per radius and view node: [radius][view][term]. */
	readonly legendre: Float64Array;
	/** `cos(m φ_q)` per azimuth node: [azimuth][m]. */
	readonly fourier: Float64Array;
	readonly nodeCount: number;
};

/** Clenshaw–Curtis nodes (descending from b to a) and weights on [a, b] with `n` intervals. */
export function clenshawCurtis(a: number, b: number, n: number): { x: number[]; w: number[] } {
	const x: number[] = [];
	const w: number[] = [];
	const half = (b - a) / 2;
	for (let k = 0; k <= n; k += 1) {
		const theta = (Math.PI * k) / n;
		x.push((a + b) / 2 + half * Math.cos(theta));
		let sum = 0;
		for (let j = 1; j <= Math.floor(n / 2); j += 1) {
			const bj = 2 * j === n ? 1 : 2;
			sum += (bj / (4 * j * j - 1)) * Math.cos(2 * j * theta);
		}
		const ck = k === 0 || k === n ? 1 : 2;
		w.push((ck / n) * (1 - sum) * half);
	}
	return { x, w };
}

/** Fractional Clenshaw–Curtis index of `mu` on [a, b] with `n` intervals (0 at b). */
export function clenshawCurtisIndex(a: number, b: number, n: number, mu: number): number {
	const c = (2 * mu - a - b) / (b - a);
	return (n * Math.acos(Math.min(1, Math.max(-1, c)))) / Math.PI;
}

function factorialRatio(l: number, m: number): number {
	// (l − m)! / (l + m)!
	let ratio = 1;
	for (let k = l - m + 1; k <= l + m; k += 1) ratio /= k;
	return ratio;
}

/** Normalized associated Legendre values `K_lm P_l^m(x)` for every term, written into `out`. */
export function harmonicLegendre(degree: number, x: number, out: Float64Array, offset = 0): void {
	const s = Math.sqrt(Math.max(0, 1 - x * x));
	let index = offset;
	const p = new Float64Array((degree + 1) * (degree + 1));
	const at = (l: number, m: number) => l * (degree + 1) + m;
	let pmm = 1;
	for (let m = 0; m <= degree; m += 1) {
		if (m > 0) pmm *= (2 * m - 1) * s;
		p[at(m, m)] = pmm;
		if (m + 1 <= degree) p[at(m + 1, m)] = x * (2 * m + 1) * pmm;
		for (let l = m + 2; l <= degree; l += 1)
			p[at(l, m)] = ((2 * l - 1) * x * p[at(l - 1, m)]! - (l + m - 1) * p[at(l - 2, m)]!) / (l - m);
	}
	for (let l = 0; l <= degree; l += 1)
		for (let m = 0; m <= l; m += 1) {
			const k =
				Math.sqrt(((2 * l + 1) / (4 * Math.PI)) * factorialRatio(l, m)) * (m > 0 ? Math.SQRT2 : 1);
			out[index] = k * p[at(l, m)]!;
			index += 1;
		}
}

function degenerate(n: number): { x: number[]; w: number[] } {
	return { x: new Array<number>(n + 1).fill(0), w: new Array<number>(n + 1).fill(0) };
}

export function buildMsGrid(medium: SpectralMedium, options: MsGridOptions = {}): MsGrid {
	const o = { ...MS_GRID_DEFAULTS, ...options };
	const g = medium.groundRadius;
	const top = medium.topRadius;
	const radii = new Float64Array(o.radiusCount);
	const horizons = new Float64Array(o.radiusCount);
	for (let i = 0; i < o.radiusCount; i += 1) {
		const x = i / (o.radiusCount - 1);
		radii[i] = i === o.radiusCount - 1 ? top : g + x * x * (top - g);
		horizons[i] = horizonMu(medium, radii[i]!);
	}
	const cosines = new Float64Array(o.cosineCount);
	for (let j = 0; j < o.cosineCount; j += 1) {
		const s = -1 + (2 * j) / (o.cosineCount - 1);
		cosines[j] = s * Math.abs(s);
	}
	const groupStart = [
		0,
		o.upIntervals + 1,
		o.upIntervals + o.downIntervals + 2,
		o.upIntervals + o.downIntervals + o.groundIntervals + 3,
	] as const;
	const viewCount = groupStart[3];
	const views = new Float64Array(o.radiusCount * viewCount);
	const viewWeights = new Float64Array(o.radiusCount * viewCount);
	for (let i = 0; i < o.radiusCount; i += 1) {
		const h = horizons[i]!;
		const groups = [
			clenshawCurtis(0, 1, o.upIntervals),
			h < 0 ? clenshawCurtis(h, 0, o.downIntervals) : degenerate(o.downIntervals),
			clenshawCurtis(-1, h, o.groundIntervals),
		];
		for (let gi = 0; gi < 3; gi += 1)
			for (let k = 0; k < groups[gi]!.x.length; k += 1) {
				views[i * viewCount + groupStart[gi]! + k] = groups[gi]!.x[k]!;
				viewWeights[i * viewCount + groupStart[gi]! + k] = groups[gi]!.w[k]!;
			}
	}
	const azimuthCount = o.azimuthIntervals + 1;
	const azimuths = new Float64Array(azimuthCount);
	const azimuthCosines = new Float64Array(azimuthCount);
	const azimuthWeights = new Float64Array(azimuthCount);
	for (let q = 0; q < azimuthCount; q += 1) {
		azimuths[q] = (Math.PI * q) / o.azimuthIntervals;
		azimuthCosines[q] = Math.cos(azimuths[q]!);
		const trapezoid = q === 0 || q === o.azimuthIntervals ? 0.5 : 1;
		azimuthWeights[q] = (2 * Math.PI * trapezoid) / o.azimuthIntervals;
	}
	const termL: number[] = [];
	const termM: number[] = [];
	for (let l = 0; l <= o.degree; l += 1)
		for (let m = 0; m <= l; m += 1) {
			termL.push(l);
			termM.push(m);
		}
	const termCount = termL.length;
	const legendre = new Float64Array(o.radiusCount * viewCount * termCount);
	for (let i = 0; i < o.radiusCount * viewCount; i += 1)
		harmonicLegendre(o.degree, views[i]!, legendre, i * termCount);
	const fourier = new Float64Array(azimuthCount * (o.degree + 1));
	for (let q = 0; q < azimuthCount; q += 1)
		for (let m = 0; m <= o.degree; m += 1)
			fourier[q * (o.degree + 1) + m] = Math.cos(m * azimuths[q]!);
	return {
		options: o,
		groundRadius: g,
		topRadius: top,
		radii,
		horizons,
		cosines,
		views,
		viewWeights,
		viewCount,
		groupStart,
		azimuths,
		azimuthCosines,
		azimuthWeights,
		azimuthCount,
		termL: Int32Array.from(termL),
		termM: Int32Array.from(termM),
		termCount,
		legendre,
		fourier,
		nodeCount: o.radiusCount * o.cosineCount * viewCount * azimuthCount,
	};
}

/** Fractional radius index (quadratic height axis). */
export function radiusIndex(grid: MsGrid, r: number): number {
	const h = (r - grid.groundRadius) / (grid.topRadius - grid.groundRadius);
	return Math.sqrt(Math.min(1, Math.max(0, h))) * (grid.options.radiusCount - 1);
}

/** Fractional body-cosine index (`u = s|s|`). */
export function cosineIndex(grid: MsGrid, u: number): number {
	const c = Math.min(1, Math.max(-1, u));
	const s = Math.sign(c) * Math.sqrt(Math.abs(c));
	return ((s + 1) / 2) * (grid.options.cosineCount - 1);
}

/** View group of a direction at radius row `i`: 0 up, 1 sky-down, 2 ground. */
export function viewGroup(grid: MsGrid, i: number, mu: number): 0 | 1 | 2 {
	if (mu >= 0) return 0;
	return mu > grid.horizons[i]! ? 1 : 2;
}

/**
 * Fractional view-node index of `mu` at radius row `i` within `group`, clamped
 * to that group's interval (absolute node position in the row).
 */
export function viewIndex(grid: MsGrid, i: number, mu: number, group: 0 | 1 | 2): number {
	const h = grid.horizons[i]!;
	const o = grid.options;
	if (group === 0) return clenshawCurtisIndex(0, 1, o.upIntervals, Math.max(0, mu));
	if (group === 1) {
		if (!(h < 0)) return grid.groupStart[1];
		return (
			grid.groupStart[1] + clenshawCurtisIndex(h, 0, o.downIntervals, Math.min(0, Math.max(h, mu)))
		);
	}
	return grid.groupStart[2] + clenshawCurtisIndex(-1, h, o.groundIntervals, Math.min(h, mu));
}

export function azimuthIndex(grid: MsGrid, cosPhi: number): number {
	return (Math.acos(Math.min(1, Math.max(-1, cosPhi))) / Math.PI) * grid.options.azimuthIntervals;
}

/** cos φ of a look direction in the body's meridian frame (any value at the poles). */
export function meridianCosine(nu: number, mu: number, u: number): number {
	const d = (1 - mu * mu) * (1 - u * u);
	if (d < 1e-14) return 1;
	return Math.min(1, Math.max(-1, (nu - mu * u) / Math.sqrt(d)));
}
