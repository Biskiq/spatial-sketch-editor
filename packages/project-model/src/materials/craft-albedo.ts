/**
 * C2 · Directional-albedo tables for the energy couplings of `craft-surface/v1`.
 *
 * Each table holds the single-scattering albedo `E(ωo) = ∫ f_ss(ωi, ωo) cosθi dωi`
 * of one specular lobe on a grid over `μ = cosθo` and the azimuth in one
 * quadrant (anisotropic GGX is symmetric under `x → -x` and `y → -y`), and its
 * cosine-weighted hemispherical mean `E_avg = (1/π) ∫ E cosθ dω`.
 *
 * They are integrated numerically from the same GGX functions the evaluator
 * uses (visible-normal importance sampling on a Hammersley set), never fitted,
 * and computed lazily: only the parameter cells a material touches are built.
 * Continuous roughness/anisotropy fields (timber) interpolate between the
 * neighbouring cells, so a coupling factor is continuous in its parameters.
 *
 * The couplings that read these tables are reciprocal by construction:
 * `(1 − E(ωi))(1 − E(ωo)) / (1 − E_avg)` integrates against `cosθi/π` to
 * exactly `1 − E(ωo)` for the interpolated table, so energy conservation of a
 * layered lobe reduces to the accuracy of `E` itself.
 */
import {
	charlieSheen,
	fresnelDielectric,
	ggxAlpha,
	ggxG1,
	ggxG2,
	reflect,
	sampleGgxVndf,
	type Dir,
} from './craft-microfacet';

const MU_CELLS = 32;
const PHI_CELLS = 6;
const SAMPLES = 384;
/** Roughness/anisotropy lattice for interpolated tables. */
const R_STEPS = 32;
const A_STEPS = 16;
const AVG_MU = 96;
const MU_MIN = 1e-4;

export type AlbedoTable = {
	readonly values: Float64Array;
	readonly average: number;
};

function radicalInverse(i: number): number {
	let bits = i >>> 0;
	bits = ((bits << 16) | (bits >>> 16)) >>> 0;
	bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0;
	bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0;
	bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0;
	bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0;
	return bits / 4294967296;
}

/** `μ = s²` on a uniform `s` grid: albedo varies fastest toward grazing. */
function muAt(i: number): number {
	const s = i / (MU_CELLS - 1);
	return Math.max(MU_MIN, s * s);
}

function phiAt(j: number): number {
	return ((Math.PI / 2) * j) / (PHI_CELLS - 1);
}

function directionOf(mu: number, phi: number): Dir {
	const s = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [s * Math.cos(phi), s * Math.sin(phi), mu];
}

/** Bilinear lookup of a table at an outgoing direction (quadrant-folded). */
export function albedoAt(table: AlbedoTable, wo: Dir): number {
	const mu = Math.min(1, Math.max(0, wo[2]));
	const phi = Math.atan2(Math.abs(wo[1]), Math.abs(wo[0]));
	const fi = Math.sqrt(mu) * (MU_CELLS - 1);
	const fj = (phi / (Math.PI / 2)) * (PHI_CELLS - 1);
	const i0 = Math.min(MU_CELLS - 2, Math.floor(fi));
	const j0 = Math.min(PHI_CELLS - 2, Math.floor(fj));
	const ti = fi - i0;
	const tj = fj - j0;
	const v = table.values;
	const at = (i: number, j: number) => v[i * PHI_CELLS + j]!;
	return (
		(1 - ti) * ((1 - tj) * at(i0, j0) + tj * at(i0, j0 + 1)) +
		ti * ((1 - tj) * at(i0 + 1, j0) + tj * at(i0 + 1, j0 + 1))
	);
}

function finish(values: Float64Array): AlbedoTable {
	const partial: AlbedoTable = { values, average: 0 };
	// E_avg = (1/π)∫E cosθ dω = (2/π)·2∫_0^{π/2}∫_0^1 E μ dμ dφ / … by midpoint
	// quadrature of the interpolated table, so the coupling closes exactly.
	let sum = 0;
	const phiSteps = 24;
	for (let a = 0; a < AVG_MU; a += 1) {
		const mu = (a + 0.5) / AVG_MU;
		let row = 0;
		for (let b = 0; b < phiSteps; b += 1) {
			const phi = ((b + 0.5) / phiSteps) * (Math.PI / 2);
			row += albedoAt(partial, directionOf(mu, phi));
		}
		sum += (row / phiSteps) * mu;
	}
	return { values, average: (2 * sum) / AVG_MU };
}

/** Albedo of a GGX reflection lobe with a per-half-vector Fresnel weight. */
function integrateGgx(
	alpha: { x: number; y: number },
	fresnel: (cosVH: number) => number,
): AlbedoTable {
	const values = new Float64Array(MU_CELLS * PHI_CELLS);
	for (let i = 0; i < MU_CELLS; i += 1) {
		for (let j = 0; j < PHI_CELLS; j += 1) {
			const wo = directionOf(muAt(i), phiAt(j));
			const g1 = ggxG1(wo, alpha);
			let sum = 0;
			for (let s = 0; s < SAMPLES; s += 1) {
				const h = sampleGgxVndf(wo, alpha, (s + 0.5) / SAMPLES, radicalInverse(s));
				const wi = reflect(wo, h);
				if (wi[2] <= 0) continue;
				const cosVH = wo[0] * h[0] + wo[1] * h[1] + wo[2] * h[2];
				// f·cos/pdf for VNDF sampling = F · G2 / G1(wo).
				sum += (fresnel(cosVH) * ggxG2(wi, wo, alpha)) / g1;
			}
			values[i * PHI_CELLS + j] = sum / SAMPLES;
		}
	}
	return finish(values);
}

const cache = new Map<string, AlbedoTable>();

function cached(key: string, build: () => AlbedoTable): AlbedoTable {
	let table = cache.get(key);
	if (table === undefined) {
		table = build();
		cache.set(key, table);
	}
	return table;
}

/** `eta === null` integrates the Fresnel-free (white) lobe used by Kulla–Conty. */
function latticeTable(ri: number, aj: number, eta: number | null): AlbedoTable {
	return cached(`ggx|${ri}|${aj}|${eta ?? 'white'}`, () => {
		const alpha = ggxAlpha(ri / R_STEPS, aj / A_STEPS);
		return integrateGgx(alpha, eta === null ? () => 1 : (cosVH) => fresnelDielectric(cosVH, eta));
	});
}

/**
 * The albedo of one GGX lobe at `wo` and its hemispherical mean, interpolated
 * over the roughness/anisotropy lattice. `wo` is in the lobe's own frame (its
 * widened axis is `x`).
 */
export function ggxLobeAlbedo(
	roughness: number,
	anisotropy: number,
	eta: number | null,
	wo: Dir,
): { readonly e: number; readonly average: number } {
	const fr = Math.min(1, Math.max(0, roughness)) * R_STEPS;
	const fa = Math.min(1, Math.max(0, anisotropy)) * A_STEPS;
	const r0 = Math.min(R_STEPS - 1, Math.floor(fr));
	const a0 = Math.min(A_STEPS - 1, Math.floor(fa));
	const tr = fr - r0;
	const ta = fa - a0;
	let e = 0;
	let average = 0;
	for (const [ri, wr] of [
		[r0, 1 - tr],
		[r0 + 1, tr],
	] as const) {
		for (const [aj, wa] of [
			[a0, 1 - ta],
			[a0 + 1, ta],
		] as const) {
			const w = wr * wa;
			if (w === 0) continue;
			const table = latticeTable(ri, aj, eta);
			e += w * albedoAt(table, wo);
			average += w * table.average;
		}
	}
	return { e, average };
}

/** Albedo of the physical Charlie sheen lobe (white), isotropic in azimuth. */
export function sheenAlbedo(sheenRoughness: number, wo: Dir): number {
	const r = Math.min(1, Math.max(0, sheenRoughness));
	const table = cached(`sheen|${r}`, () => {
		const values = new Float64Array(MU_CELLS * PHI_CELLS);
		const n = 128;
		for (let i = 0; i < MU_CELLS; i += 1) {
			const wo2 = directionOf(muAt(i), 0);
			// Midpoint quadrature uniform in θi (dense toward the horizon, where
			// the Charlie lobe concentrates) and in φi.
			let sum = 0;
			for (let a = 0; a < n; a += 1) {
				const theta = ((a + 0.5) / n) * (Math.PI / 2);
				const sinT = Math.sin(theta);
				const cosT = Math.cos(theta);
				for (let b = 0; b < n; b += 1) {
					const phi = ((b + 0.5) / n) * 2 * Math.PI;
					const hx = sinT * Math.cos(phi) + wo2[0];
					const hy = sinT * Math.sin(phi) + wo2[1];
					const hz = cosT + wo2[2];
					const cosH = hz / Math.hypot(hx, hy, hz);
					sum += charlieSheen(cosT, wo2[2], cosH, r) * cosT * sinT;
				}
			}
			const e = (sum * (Math.PI / 2) * 2 * Math.PI) / (n * n);
			for (let j = 0; j < PHI_CELLS; j += 1) values[i * PHI_CELLS + j] = e;
		}
		return finish(values);
	});
	return albedoAt(table, wo);
}

/** Drop every lazily built table (tests measure cold build cost with this). */
export function clearCraftAlbedoTables(): void {
	cache.clear();
}

export function craftAlbedoTableCount(): number {
	return cache.size;
}
