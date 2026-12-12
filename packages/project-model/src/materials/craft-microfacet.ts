/**
 * C2 · Microfacet primitives for `craft-surface/v1`, in a local shading frame
 * where `z` is the shading normal, `x` the fabrication tangent and `y` the
 * bitangent. Directions point away from the surface.
 *
 * - Anisotropic GGX (Trowbridge–Reitz) normal distribution and its
 *   height-correlated Smith masking-shadowing (Heitz 2014).
 * - Visible-normal sampling by spherical caps (Dupuy & Benyoub 2023), which is
 *   exact for the GGX VNDF; reflections that leave below the horizon are
 *   rejected by the caller with zero contribution, so the sampled pdf
 *   integrates to the visible single-scattering mass rather than to one.
 * - Exact unpolarised dielectric Fresnel, exact conductor Fresnel from a
 *   complex index (the reference) and the Schlick forms the raster uses.
 *
 * Roughness follows the r187 / KHR_materials_anisotropy convention the raster
 * playback shares: `α = r²` with `r ≥ 0.045`, and an anisotropy strength `a`
 * widens the tangent width to `mix(α, 1, a²)` while the bitangent keeps `α`.
 */

export type Dir = readonly [number, number, number];

/** The r187 lower bound on perceptual roughness. */
export const CRAFT_ROUGHNESS_FLOOR = 0.045;

export type GgxAlpha = { readonly x: number; readonly y: number };

/**
 * The anisotropic width pair for perceptual roughness `r` and unsigned
 * anisotropy strength `a ∈ [0, 1)`. The tangent axis (`x`) widens.
 */
export function ggxAlpha(roughness: number, anisotropy: number): GgxAlpha {
	const r = Math.max(CRAFT_ROUGHNESS_FLOOR, Math.min(1, roughness));
	const alpha = r * r;
	const a2 = anisotropy * anisotropy;
	return { x: Math.max(alpha, alpha + (1 - alpha) * a2), y: alpha };
}

/** Anisotropic GGX normal distribution D(h). */
export function ggxD(h: Dir, alpha: GgxAlpha): number {
	if (h[2] <= 0) return 0;
	const x = h[0] / alpha.x;
	const y = h[1] / alpha.y;
	const d = x * x + y * y + h[2] * h[2];
	return 1 / (Math.PI * alpha.x * alpha.y * d * d);
}

/** Smith Λ for the anisotropic GGX distribution. */
export function ggxLambda(w: Dir, alpha: GgxAlpha): number {
	const z2 = w[2] * w[2];
	if (z2 <= 0) return Number.POSITIVE_INFINITY;
	const t = (alpha.x * alpha.x * w[0] * w[0] + alpha.y * alpha.y * w[1] * w[1]) / z2;
	return 0.5 * (Math.sqrt(1 + t) - 1);
}

/** Smith G1 masking of one direction. */
export function ggxG1(w: Dir, alpha: GgxAlpha): number {
	if (w[2] <= 0) return 0;
	return 1 / (1 + ggxLambda(w, alpha));
}

/** Height-correlated Smith masking-shadowing G2 (Heitz 2014, eq. 99). */
export function ggxG2(wi: Dir, wo: Dir, alpha: GgxAlpha): number {
	if (wi[2] <= 0 || wo[2] <= 0) return 0;
	return 1 / (1 + ggxLambda(wi, alpha) + ggxLambda(wo, alpha));
}

export function dot(a: Dir, b: Dir): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function normalize(v: Dir): Dir {
	const len = Math.hypot(v[0], v[1], v[2]);
	return len > 0 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

export function halfVector(wi: Dir, wo: Dir): Dir | null {
	const h: Dir = [wi[0] + wo[0], wi[1] + wo[1], wi[2] + wo[2]];
	const len = Math.hypot(h[0], h[1], h[2]);
	return len > 1e-12 ? [h[0] / len, h[1] / len, h[2] / len] : null;
}

export function reflect(wo: Dir, h: Dir): Dir {
	const k = 2 * dot(wo, h);
	return [k * h[0] - wo[0], k * h[1] - wo[1], k * h[2] - wo[2]];
}

/**
 * Sample a visible normal for `wo` (Dupuy & Benyoub 2023, spherical caps).
 * Requires `wo[2] > 0`; `u1`, `u2` in `[0, 1)`.
 */
export function sampleGgxVndf(wo: Dir, alpha: GgxAlpha, u1: number, u2: number): Dir {
	const vh = normalize([alpha.x * wo[0], alpha.y * wo[1], wo[2]]);
	const phi = 2 * Math.PI * u1;
	const z = (1 - u2) * (1 + vh[2]) - vh[2];
	const sinTheta = Math.sqrt(Math.max(0, 1 - z * z));
	const c: Dir = [sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), z];
	const hh: Dir = [c[0] + vh[0], c[1] + vh[1], c[2] + vh[2]];
	return normalize([alpha.x * hh[0], alpha.y * hh[1], Math.max(0, hh[2])]);
}

/**
 * The solid-angle pdf of `wi = reflect(wo, h)` under visible-normal sampling:
 * `D_wo(h) / (4 |wo·h|) = G1(wo) D(h) / (4 wo_z)`. Defined for any `wi`; the
 * caller decides whether a below-horizon `wi` contributes.
 */
export function ggxVndfReflectionPdf(wi: Dir, wo: Dir, alpha: GgxAlpha): number {
	if (wo[2] <= 0) return 0;
	const h = halfVector(wi, wo);
	if (h === null || dot(wo, h) <= 0) return 0;
	return (ggxG1(wo, alpha) * ggxD(h, alpha)) / (4 * wo[2]);
}

/** Exact unpolarised Fresnel reflectance of a dielectric interface (outside index 1). */
export function fresnelDielectric(cosThetaI: number, eta: number): number {
	const c = Math.min(1, Math.abs(cosThetaI));
	const sin2T = (1 - c * c) / (eta * eta);
	if (sin2T >= 1) return 1;
	const cosT = Math.sqrt(1 - sin2T);
	const rs = (c - eta * cosT) / (c + eta * cosT);
	const rp = (eta * c - cosT) / (eta * c + cosT);
	return 0.5 * (rs * rs + rp * rp);
}

/** Exact unpolarised conductor Fresnel for complex index `n + ik` (outside index 1). */
export function fresnelConductor(cosThetaI: number, n: number, k: number): number {
	const c = Math.min(1, Math.abs(cosThetaI));
	const c2 = c * c;
	const s2 = 1 - c2;
	const n2 = n * n;
	const k2 = k * k;
	const t0 = n2 - k2 - s2;
	const a2b2 = Math.sqrt(t0 * t0 + 4 * n2 * k2);
	const a = Math.sqrt(Math.max(0, 0.5 * (a2b2 + t0)));
	const t1 = a2b2 + c2;
	const t2 = 2 * a * c;
	const rs = (t1 - t2) / (t1 + t2);
	const t3 = c2 * a2b2 + s2 * s2;
	const t4 = t2 * s2;
	const rp = (rs * (t3 - t4)) / (t3 + t4);
	return 0.5 * (rs + rp);
}

/** Schlick's approximation with an explicit grazing value. */
export function fresnelSchlick(cosTheta: number, f0: number, f90 = 1): number {
	const m = 1 - Math.min(1, Math.max(0, cosTheta));
	const m2 = m * m;
	return f0 + (f90 - f0) * m2 * m2 * m;
}

/** Normal-incidence reflectance of a dielectric of index `eta`. */
export function dielectricF0(eta: number): number {
	const r = (eta - 1) / (eta + 1);
	return r * r;
}

/** Charlie sheen distribution (Estevez & Kulla 2017) for sheen width `α = r²`. */
export function charlieD(cosThetaH: number, sheenRoughness: number): number {
	const alpha = Math.max(1e-4, sheenRoughness * sheenRoughness);
	const invAlpha = 1 / alpha;
	const sin2h = Math.max(1 - cosThetaH * cosThetaH, 0.0078125);
	return ((2 + invAlpha) * Math.pow(sin2h, invAlpha * 0.5)) / (2 * Math.PI);
}

/**
 * The exact Smith Λ of the Charlie distribution, from the projected-area
 * identity `μ(1 + Λ(μ)) = ∫ D(m) ⟨ω·m⟩₊ dm` of a normalised D (Heitz 2014).
 *
 * Estevez & Kulla's fitted Λ (2017, table 1) was used before: below `α ≈ 0.09`
 * (`r ≈ 0.3`) it underestimates masking (Λ 164 against an exact 401 at
 * `r = 0.1`, `μ = 0.01`) and the sheen albedo reached 2.1. The azimuthal
 * integral is closed-form, so each roughness costs one 1D quadrature per node
 * of a `q(μ) = μ(1 + Λ)` table, which is smooth and finite at grazing.
 */
const CHARLIE_MU_NODES = 128;
const CHARLIE_THETA_STEPS = 2048;
const charlieTables = new Map<number, Float64Array>();

function charlieProjectedArea(mu: number, sheenRoughness: number): number {
	const sinO = Math.sqrt(Math.max(0, 1 - mu * mu));
	const dt = Math.PI / 2 / CHARLIE_THETA_STEPS;
	let q = 0;
	for (let k = 0; k < CHARLIE_THETA_STEPS; k += 1) {
		const t = (k + 0.5) * dt;
		const st = Math.sin(t);
		const ct = Math.cos(t);
		const a = mu * ct;
		const b = sinO * st;
		// ∫₀^{2π} max(0, a + b cos φ) dφ.
		const azimuth =
			a >= b
				? 2 * Math.PI * a
				: 2 * (a * Math.acos(-a / b) + Math.sqrt(Math.max(0, b * b - a * a)));
		q += charlieD(ct, sheenRoughness) * azimuth * st * dt;
	}
	return q;
}

function charlieTable(sheenRoughness: number): Float64Array {
	let table = charlieTables.get(sheenRoughness);
	if (table === undefined) {
		table = new Float64Array(CHARLIE_MU_NODES + 1);
		for (let i = 0; i <= CHARLIE_MU_NODES; i += 1) {
			table[i] = charlieProjectedArea(i / CHARLIE_MU_NODES, sheenRoughness);
		}
		if (charlieTables.size >= 128) charlieTables.delete(charlieTables.keys().next().value!);
		charlieTables.set(sheenRoughness, table);
	}
	return table;
}

export function charlieLambda(cosTheta: number, sheenRoughness: number): number {
	const mu = Math.min(1, Math.abs(cosTheta));
	if (mu <= 0) return Number.POSITIVE_INFINITY;
	const table = charlieTable(sheenRoughness);
	const f = mu * CHARLIE_MU_NODES;
	const i = Math.min(CHARLIE_MU_NODES - 1, Math.floor(f));
	const t = f - i;
	const q = (1 - t) * table[i]! + t * table[i + 1]!;
	return Math.max(0, q / mu - 1);
}

/** Drop the lazily built Charlie Λ tables. */
export function clearCharlieLambdaTables(): void {
	charlieTables.clear();
}

/**
 * The physical sheen lobe `D·G2 / (4 μi μo)` with height-correlated Charlie
 * masking-shadowing from the exact Λ. Reciprocal and energy-bounded (unlike
 * Neubelt's visibility, whose albedo exceeds one toward grazing).
 */
export function charlieSheen(
	cosI: number,
	cosO: number,
	cosH: number,
	sheenRoughness: number,
): number {
	if (cosI <= 0 || cosO <= 0) return 0;
	const g2 = 1 / (1 + charlieLambda(cosI, sheenRoughness) + charlieLambda(cosO, sheenRoughness));
	return (charlieD(cosH, sheenRoughness) * g2) / (4 * cosI * cosO);
}

/** Neubelt & Pettineo's sheen visibility, the term r187 pairs with Charlie (raster mirror only). */
export function neubeltV(cosI: number, cosO: number): number {
	if (cosI <= 0 || cosO <= 0) return 0;
	return Math.min(1e4, 1 / (4 * (cosI + cosO - cosI * cosO)));
}

/** Map a square sample to the cosine-weighted hemisphere. */
export function sampleCosine(u1: number, u2: number): Dir {
	const r = Math.sqrt(u1);
	const phi = 2 * Math.PI * u2;
	return [r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(Math.max(0, 1 - u1))];
}
