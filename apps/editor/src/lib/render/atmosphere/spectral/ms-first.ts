/**
 * Exact first order of the E1 directional solver by long characteristics.
 *
 * Short characteristics re-interpolate the radiance across body cosines at
 * every chord exit; across the twilight terminator, where the first order
 * jumps from lit to shadowed within a cell, that leaks light into shadow and
 * loses it beside lit regions (measured in the order-1 node audit). The first
 * order is therefore integrated along each node's whole ray to the top or the
 * ground. The path geometry and the medium transmittance along it depend only
 * on (radius row, view node); for every body cosine and azimuth only the body
 * transmittance changes, read from the column table at each sub-step.
 */

import {
	groundDistance,
	pathBreakpoints,
	sampleColumnTable,
	topDistance,
	type ColumnTable,
	type Columns,
} from './columns';
import { densitiesAt, type Densities, type SpectralMedium } from './medium';
import type { MsGrid } from './ms-grid';
import { henyeyGreensteinPhase, rayleighPhase } from './transport';

export type MsPaths = {
	/** Sub-steps of path (i, k): [start[c], start[c+1]). */
	readonly start: Int32Array;
	readonly t: Float64Array;
	readonly r: Float64Array;
	readonly width: Float64Array;
	readonly length: Float64Array;
	readonly ground: Uint8Array;
};

export type MsPathOptions = { readonly pathStepDepth: number; readonly pathStepLength: number };

/** Path steps per substep optical depth and length; 0.4 matched 0.05 within 0.1 % on the staged cases. */
export const MS_PATH_DEFAULTS: MsPathOptions = { pathStepDepth: 0.4, pathStepLength: 4_000 };

const densities: Densities = { rayleigh: 0, aerosol: 0, ozone: 0 };

function peakExtinction(medium: SpectralMedium): number {
	let peak = 0;
	for (let b = 0; b < medium.rayleigh.length; b += 1)
		peak = Math.max(
			peak,
			medium.rayleigh[b]! +
				medium.aerosolScattering[b]! +
				medium.aerosolAbsorption[b]! +
				medium.ozone[b]!,
		);
	return peak;
}

function densityPeak(medium: SpectralMedium, r: number): number {
	densitiesAt(medium, r, densities);
	return Math.max(densities.rayleigh, densities.aerosol, densities.ozone);
}

export function buildMsPaths(
	medium: SpectralMedium,
	grid: MsGrid,
	o: MsPathOptions = MS_PATH_DEFAULTS,
): MsPaths {
	const count = grid.options.radiusCount * grid.viewCount;
	const start = new Int32Array(count + 1);
	const length = new Float64Array(count);
	const ground = new Uint8Array(count);
	const ts: number[] = [];
	const rs: number[] = [];
	const ws: number[] = [];
	const peak = peakExtinction(medium);
	for (let i = 0; i < grid.options.radiusCount; i += 1) {
		const r = grid.radii[i]!;
		for (let k = 0; k < grid.viewCount; k += 1) {
			const c = i * grid.viewCount + k;
			start[c] = ts.length;
			const mu = grid.views[c]!;
			// Group decides the boundary (horizon nodes sit on both sides of μ_h).
			const hit = k >= grid.groupStart[2];
			const toGround = groundDistance(medium, r, mu);
			const L = hit
				? i === 0
					? 0
					: Number.isFinite(toGround)
						? toGround
						: -r * mu
				: topDistance(medium, r, mu);
			length[c] = L;
			ground[c] = hit ? 1 : 0;
			if (!(L > 0)) continue;
			const points = pathBreakpoints(medium, r, mu, L);
			for (let s = 0; s + 1 < points.length; s += 1) {
				const a = points[s]!;
				const span = points[s + 1]! - a;
				if (!(span > 0)) continue;
				const ra = Math.sqrt(r * r + 2 * r * mu * a + a * a);
				const rb = Math.sqrt(r * r + 2 * r * mu * (a + span) + (a + span) * (a + span));
				const tm = -r * mu;
				const rMin =
					tm > a && tm < a + span ? r * Math.sqrt(Math.max(0, 1 - mu * mu)) : Math.min(ra, rb);
				const sigma = peak * densityPeak(medium, Math.max(grid.groundRadius, rMin));
				const n = Math.max(
					1,
					Math.ceil(span / o.pathStepLength),
					Math.ceil((sigma * span) / o.pathStepDepth),
				);
				const width = span / n;
				for (let q = 0; q < n; q += 1) {
					const t = a + (q + 0.5) * width;
					ts.push(t);
					rs.push(Math.sqrt(r * r + 2 * r * mu * t + t * t));
					ws.push(width);
				}
			}
		}
	}
	start[count] = ts.length;
	return {
		start,
		t: Float64Array.from(ts),
		r: Float64Array.from(rs),
		width: Float64Array.from(ws),
		length,
		ground,
	};
}

/** Per band of a block: `∫ T σ_X ρ_X` over each sub-step from the node, and the path transmittance. */
export type MsPathWeights = {
	readonly rayleigh: Float32Array;
	readonly aerosol: Float32Array;
	readonly end: Float64Array;
	/** First sub-step past which the path transmittance is below `EXTINGUISHED` (rest contributes nothing). */
	readonly stop: Int32Array;
};

/** Path transmittance below which the remainder of a path is dropped. */
const EXTINGUISHED = 1e-9;

export function msPathWeights(medium: SpectralMedium, paths: MsPaths, band: number): MsPathWeights {
	const steps = paths.t.length;
	const count = paths.length.length;
	const rayleigh = new Float32Array(steps);
	const aerosol = new Float32Array(steps);
	const end = new Float64Array(count);
	const stop = new Int32Array(count);
	const sR = medium.rayleigh[band]!;
	const sA = medium.aerosolScattering[band]!;
	const kA = sA + medium.aerosolAbsorption[band]!;
	const kO = medium.ozone[band]!;
	for (let c = 0; c < count; c += 1) {
		let T = 1;
		stop[c] = paths.start[c + 1]!;
		for (let s = paths.start[c]!; s < paths.start[c + 1]!; s += 1) {
			if (T < EXTINGUISHED) {
				stop[c] = s;
				T = 0;
				break;
			}
			densitiesAt(medium, paths.r[s]!, densities);
			const sigma = sR * densities.rayleigh + kA * densities.aerosol + kO * densities.ozone;
			const optical = sigma * paths.width[s]!;
			const stepT = Math.exp(-optical);
			const integral = T * (optical > 1e-7 ? (1 - stepT) / sigma : paths.width[s]!);
			rayleigh[s] = sR * densities.rayleigh * integral;
			aerosol[s] = sA * densities.aerosol * integral;
			T *= stepT;
		}
		end[c] = T;
	}
	return { rayleigh, aerosol, end, stop };
}

/**
 * First-order radiance (single scattering plus transmitted directly lit
 * ground) at every node for the block's bands, written into `out` ([band][node]).
 */
export function firstOrderLong(
	medium: SpectralMedium,
	columns: ColumnTable,
	grid: MsGrid,
	paths: MsPaths,
	weights: readonly MsPathWeights[],
	bands: readonly number[],
	out: Float32Array,
	onRadius?: (radius: number, radiusCount: number) => void,
): void {
	const o = grid.options;
	const N = grid.nodeCount;
	const nb = bands.length;
	const cols: Columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const kR = bands.map((b) => medium.rayleigh[b]!);
	const kA = bands.map((b) => medium.aerosolScattering[b]! + medium.aerosolAbsorption[b]!);
	const kO = bands.map((b) => medium.ozone[b]!);
	const albedo = bands.map((b) => medium.groundAlbedo[b]! / Math.PI);
	const acc = new Float64Array(nb);
	for (let i = 0; i < o.radiusCount; i += 1) {
		onRadius?.(i, o.radiusCount);
		const r = grid.radii[i]!;
		for (let k = 0; k < grid.viewCount; k += 1) {
			const c = i * grid.viewCount + k;
			const mu = grid.views[c]!;
			const sm = Math.sqrt(Math.max(0, 1 - mu * mu));
			const s0 = paths.start[c]!;
			let s1 = s0;
			for (const w of weights) s1 = Math.max(s1, w.stop[c]!);
			const L = paths.length[c]!;
			for (let j = 0; j < o.cosineCount; j += 1) {
				const u = grid.cosines[j]!;
				const su = Math.sqrt(Math.max(0, 1 - u * u));
				for (let q = 0; q < grid.azimuthCount; q += 1) {
					const nu = mu * u + sm * su * grid.azimuthCosines[q]!;
					const pr = rayleighPhase(nu);
					const pa = henyeyGreensteinPhase(nu, medium.aerosolAsymmetry);
					acc.fill(0);
					for (let s = s0; s < s1; s += 1) {
						const rt = paths.r[s]!;
						const ut = (r * u + paths.t[s]! * nu) / rt;
						if (!sampleColumnTable(columns, rt, ut, cols)) continue;
						for (let b = 0; b < nb; b += 1) {
							const w = weights[b]!;
							const T = Math.exp(
								-(kR[b]! * cols.rayleigh + kA[b]! * cols.aerosol + kO[b]! * cols.ozone),
							);
							acc[b] += T * (pr * w.rayleigh[s]! + pa * w.aerosol[s]!);
						}
					}
					if (paths.ground[c]) {
						const ug = (r * u + L * nu) / grid.groundRadius;
						if (ug > 0 && sampleColumnTable(columns, grid.groundRadius, ug, cols))
							for (let b = 0; b < nb; b += 1) {
								const T = Math.exp(
									-(kR[b]! * cols.rayleigh + kA[b]! * cols.aerosol + kO[b]! * cols.ozone),
								);
								acc[b] += albedo[b]! * T * ug * weights[b]!.end[c]!;
							}
					}
					const node = ((i * o.cosineCount + j) * grid.viewCount + k) * grid.azimuthCount + q;
					for (let b = 0; b < nb; b += 1) out[b * N + node] = acc[b]!;
				}
			}
		}
	}
}
