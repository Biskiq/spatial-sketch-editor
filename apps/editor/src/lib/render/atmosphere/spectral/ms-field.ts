/**
 * The delivered E1 directional multiple-scattering table and its lookup.
 *
 * `A_R` (Rayleigh-scattered field) is stored as its four harmonic
 * coefficients per (radius, body cosine) cell; `A_A` (aerosol-scattered field)
 * as samples on the solver's view/azimuth nodes. The multiple-scattering source
 * at a point is `Σ_b E_b (σ_R ρ_R A_R + σ_a ρ_a A_A)` evaluated with that
 * point's radius, the body cosine `u_b`, the look cosine `μ` and the meridian
 * azimuth `φ_b`; the ground diffuse irradiance is the radial table `D(u)`.
 */

import type { SpectralMedium } from './medium';
import type { MsBandSolution } from './ms-chords';
import { synthesizeAerosol } from './ms-harmonics';
import {
	azimuthIndex,
	cosineIndex,
	radiusIndex,
	viewGroup,
	viewIndex,
	type MsGrid,
} from './ms-grid';
import type { RadialTable } from './transport';

export type MsTable = {
	readonly key: string;
	/** Medium scattering coefficients the source weights (per band, 1/m at unit density). */
	readonly rayleighScattering: Float64Array;
	readonly aerosolScattering: Float64Array;
	/** The Earth recipe (medium) this table was solved for. */
	readonly recipeKey: string;
	readonly grid: MsGrid;
	readonly samples: number;
	/** [cell][4][band]: coefficients of Y00, Y20, Y21, Y22. */
	readonly rayleigh: Float32Array;
	/** [node][band]. */
	readonly aerosol: Float32Array;
	readonly groundDiffuse: RadialTable;
	readonly diagnostics: MsBandSolution['diagnostics'];
	/** Per band, the most negative aerosol sample before clamping, relative to the largest. */
	readonly negativity: Float64Array;
};

/** Interleave band-block solutions into one band-inner table. */
export function assembleMsTable(
	medium: SpectralMedium,
	grid: MsGrid,
	blocks: readonly MsBandSolution[],
	key: string,
): MsTable {
	const n = medium.rayleigh.length;
	const o = grid.options;
	const cells = o.radiusCount * o.cosineCount;
	const N = grid.nodeCount;
	const rayleigh = new Float32Array(cells * 4 * n);
	const aerosol = new Float32Array(N * n);
	const ground = new Float64Array(2 * o.cosineCount * n);
	const diagnostics: MsBandSolution['diagnostics'][number][] = [];
	const negativity = new Float64Array(n);
	const T = grid.termCount;
	const Y00 = 1 / Math.sqrt(4 * Math.PI);
	for (const block of blocks)
		block.bands.forEach((band, b) => {
			for (let cell = 0; cell < cells; cell += 1) {
				// Terms 0 (l0m0) and 3, 4, 5 (l2m0, l2m1, l2m2) in l-major order.
				const at = (b * cells + cell) * T;
				const out = cell * 4 * n + band;
				rayleigh[out] = block.moments[at]! * Y00;
				for (let t = 1; t < 4; t += 1) rayleigh[out + t * n] = 0.1 * block.moments[at + 2 + t]!;
			}
			// Truncated-harmonic ringing (recorded as `negativity`) is clamped here only.
			let least = 0;
			let most = 0;
			synthesizeAerosol(grid, block.moments, b, medium.aerosolAsymmetry, (node, value) => {
				if (value < least) least = value;
				if (value > most) most = value;
				aerosol[node * n + band] = Math.max(0, value);
			});
			negativity[band] = most > 0 ? least / most : 0;
			for (let j = 0; j < o.cosineCount; j += 1) {
				const d = Math.max(0, block.groundIrradiance[b * o.cosineCount + j]!);
				ground[j * n + band] = d;
				ground[(o.cosineCount + j) * n + band] = d;
			}
			diagnostics.push(block.diagnostics[b]!);
		});
	diagnostics.sort((a, b) => a.band - b.band);
	return {
		key,
		recipeKey: medium.recipeKey,
		rayleighScattering: Float64Array.from(medium.rayleigh),
		aerosolScattering: Float64Array.from(medium.aerosolScattering),
		grid,
		samples: n,
		rayleigh,
		aerosol,
		groundDiffuse: {
			key: `${key}|ground`,
			radiusCount: 2,
			muCount: o.cosineCount,
			groundRadius: grid.groundRadius,
			topRadius: grid.topRadius,
			samples: n,
			data: ground,
		},
		diagnostics,
		negativity,
	};
}

/** Scratch for lookups; one per evaluation thread. */
export class MsLookup {
	/** Per body-cosine corner (2) × band; sized on first use. */
	corner = new Float64Array(0);
}

/** Geometric where both corners are lit (twilight decays exponentially in `u`), else linear. */
function blend(lo: number, hi: number, t: number): number {
	if (lo > 0 && hi > 0) return lo * Math.pow(hi / lo, t);
	return lo + (hi - lo) * t;
}

// Real harmonics K_lm P_l^m (√2 for m > 0, no Condon–Shortley phase), l = 2.
const Y20 = 0.5 * Math.sqrt(5 / (4 * Math.PI));
const Y21 = 3 * Math.SQRT2 * Math.sqrt(5 / (4 * Math.PI) / 6);
const Y22 = 3 * Math.SQRT2 * Math.sqrt(5 / (4 * Math.PI) / 24);

/**
 * Multiple-scattering source per unit body irradiance at radius `r`, body
 * cosine `u`, look cosine `mu` and meridian cosine `cosPhi`, for Rayleigh and
 * aerosol densities `densityR`, `densityA`: per band
 * `σ_R ρ_R A_R + σ_A ρ_A A_A`, written into `out`.
 *
 * Linear in radius, view and azimuth; the combined source is then blended
 * geometrically along the body cosine (twilight decays exponentially in `u`),
 * linearly where a corner is unlit: one power per band and sample.
 */
export function sampleMsSource(
	table: MsTable,
	r: number,
	u: number,
	mu: number,
	cosPhi: number,
	densityR: number,
	densityA: number,
	work: MsLookup,
	out: Float64Array,
): void {
	const grid = table.grid;
	const o = grid.options;
	const n = table.samples;
	const rayleigh = table.rayleigh;
	const aerosol = table.aerosol;
	const fi = radiusIndex(grid, r);
	const i0 = Math.min(o.radiusCount - 2, Math.floor(fi));
	const ti = fi - i0;
	const fj = cosineIndex(grid, u);
	const j0 = Math.min(o.cosineCount - 2, Math.floor(fj));
	const tj = fj - j0;
	const s2 = Math.max(0, 1 - mu * mu);
	const y20 = Y20 * (3 * mu * mu - 1);
	const y21 = Y21 * mu * Math.sqrt(s2) * cosPhi;
	const y22 = Y22 * s2 * (2 * cosPhi * cosPhi - 1);
	const fq = azimuthIndex(grid, cosPhi);
	const q0 = Math.min(o.azimuthIntervals - 1, Math.floor(fq));
	const tq = fq - q0;
	if (work.corner.length < 2 * n) work.corner = new Float64Array(2 * n);
	const c = work.corner;
	c.fill(0, 0, 2 * n);
	for (let di = 0; di < 2; di += 1) {
		const row = i0 + di;
		const wi = di === 0 ? 1 - ti : ti;
		if (wi === 0) continue;
		const wr = wi * densityR;
		const group = viewGroup(grid, row, mu);
		const start = grid.groupStart[group];
		const end = grid.groupStart[group + 1]! - 1;
		const fk = viewIndex(grid, row, mu, group);
		const k0 = Math.min(end - 1, Math.max(start, Math.floor(fk)));
		const tk = Math.min(1, Math.max(0, fk - k0));
		const w00 = wi * densityA * (1 - tk) * (1 - tq);
		const w01 = wi * densityA * (1 - tk) * tq;
		const w10 = wi * densityA * tk * (1 - tq);
		const w11 = wi * densityA * tk * tq;
		for (let dj = 0; dj < 2; dj += 1) {
			const cell = row * o.cosineCount + j0 + dj;
			const rc = cell * 4 * n;
			const n0 = ((cell * grid.viewCount + k0) * grid.azimuthCount + q0) * n;
			const n1 = n0 + grid.azimuthCount * n;
			const at = dj * n;
			for (let b = 0; b < n; b += 1) {
				const aR =
					rayleigh[rc + b]! +
					rayleigh[rc + n + b]! * y20 +
					rayleigh[rc + 2 * n + b]! * y21 +
					rayleigh[rc + 3 * n + b]! * y22;
				const aA =
					aerosol[n0 + b]! * w00 +
					aerosol[n0 + n + b]! * w01 +
					aerosol[n1 + b]! * w10 +
					aerosol[n1 + n + b]! * w11;
				c[at + b] += table.rayleighScattering[b]! * wr * aR + table.aerosolScattering[b]! * aA;
			}
		}
	}
	for (let b = 0; b < n; b += 1) out[b] = blend(c[b]!, c[n + b]!, tj);
}
