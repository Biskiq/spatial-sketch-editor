/**
 * G3 · The rough dielectric interface of `optical-solid/v1`.
 *
 * One scattering function for an interface between two dielectric media, in
 * a local frame where `z` is the oriented surface normal. Directions point
 * away from the surface. `eta` is the relative index `n_(−z) / n_(+z)`: the
 * medium the normal points away from over the medium it points into. A
 * direction with positive `z` is therefore on the `+z` side whatever the ray
 * history, which makes reversed (light→eye) paths use the same function.
 *
 * The microfacet form follows the visible-normal rough dielectric of PBRT v4
 * (§9.7): GGX with the r187 width `α = r²`, generalized half vector
 * `h ∝ wo + η' wi` (η' the index ratio on the side `wi` travels into, relative
 * to the side `wo` is on), the refraction Jacobian `|wi·h| / (wi·h + wo·h/η')²`
 * and the paired probability that chooses reflection with probability
 * `F(wo·h)` and transmission with `1 − F`. At total internal reflection `F = 1`,
 * so the surviving reflection takes the whole probability. The spec's notation
 * `η = n_previous/n_next` with `H ∝ ηV + L` is the same half vector scaled by
 * `1/η'`; both orient into the incident hemisphere.
 *
 * `mode` separates the radiance/importance conversion from the sampling
 * density: in `radiance` mode a transmitted value is divided by `η'²`, the
 * non-symmetric scaling of radiance across a refractive boundary; in
 * `importance` mode it is not. The pdf never includes that factor.
 *
 * Smooth interfaces (roughness at or below the r187 floor) and matched indices
 * are delta events: `sample` returns them with a discrete probability and
 * `evaluate`/`pdf` return zero for every explicitly chosen direction pair.
 */
import {
	CRAFT_ROUGHNESS_FLOOR,
	type Dir,
	type GgxAlpha,
	ggxAlpha,
	ggxD,
	ggxLambda,
} from './craft-microfacet';
import type { OpticalSolidRecipe, OpticalSolidRefraction } from './types';

export type TransportMode = 'radiance' | 'importance';

/** A roughness at or below r187's floor is the smooth (delta) interface. */
export const DIELECTRIC_SMOOTH_ROUGHNESS = CRAFT_ROUGHNESS_FLOOR;

/** An index ratio this close to one is a matched (index-free) boundary. */
export const MATCHED_INDEX_EPSILON = 1e-6;

/** The Cauchy reference wavelength for RGB (non-spectral) transport, micrometres (≈ Na D line). */
export const REFERENCE_WAVELENGTH_UM = 0.5893;

export type DielectricInterface = {
	/** `n_(−z) / n_(+z)`. */
	readonly eta: number;
	/** Perceptual roughness; at or below `DIELECTRIC_SMOOTH_ROUGHNESS` the interface is smooth. */
	readonly roughness: number;
};

export type DielectricSample = {
	readonly wi: Dir;
	/** The BSDF value of the sampled pair (for a delta event, the delta's weight over |cos wi|). */
	readonly f: number;
	/** Solid-angle density, or the discrete probability of a delta event. */
	readonly pdf: number;
	readonly delta: boolean;
	readonly event: 'reflection' | 'transmission';
	/** The η' of this event: 1 for reflection, the index ratio across the boundary for transmission. */
	readonly etap: number;
};

const sqr = (value: number) => value * value;
const dotv = (a: Dir, b: Dir) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function norm(v: Dir): Dir | null {
	const length = Math.hypot(v[0], v[1], v[2]);
	return length > 0 ? [v[0] / length, v[1] / length, v[2] / length] : null;
}

/** The refractive index of one solid at a wavelength (micrometres). */
export function refractiveIndex(refraction: OpticalSolidRefraction, wavelengthUm: number): number {
	if (refraction.kind === 'constant') return refraction.ior;
	return refraction.a + refraction.b / (wavelengthUm * wavelengthUm);
}

/** Whether a refraction law varies with wavelength. */
export function isDispersive(refraction: OpticalSolidRefraction): boolean {
	return refraction.kind === 'cauchy' && refraction.b > 0;
}

/**
 * The Beer absorption coefficients σa = −ln(T_ref) / d_ref per channel, in
 * m⁻¹. A zero transmittance is an opaque band: its coefficient is +∞, so any
 * positive path length transmits exactly zero in that band.
 */
export function absorptionCoefficients(
	recipe: Pick<OpticalSolidRecipe, 'transmittance' | 'distance'>,
): readonly [number, number, number] {
	return recipe.transmittance.map((t) =>
		t <= 0 ? Number.POSITIVE_INFINITY : t >= 1 ? 0 : -Math.log(t) / recipe.distance,
	) as unknown as readonly [number, number, number];
}

/** Beer–Lambert transmittance over a metric path length; exactly 1 at zero length. */
export function beerTransmittance(sigma: number, length: number): number {
	if (!(length > 0)) return 1;
	if (sigma === Number.POSITIVE_INFINITY) return 0;
	return Math.exp(-sigma * length);
}

/**
 * Exact unpolarised Fresnel reflectance for a sided cosine. `eta` is the index
 * of the `−z` side over the `+z` side; a negative cosine means the incident
 * direction is on the `−z` side, where the ratio inverts.
 */
export function fresnelDielectricSided(cosThetaI: number, eta: number): number {
	let cos = Math.max(-1, Math.min(1, cosThetaI));
	let e = eta;
	if (cos < 0) {
		e = 1 / e;
		cos = -cos;
	}
	const sin2T = (1 - cos * cos) / (e * e);
	if (sin2T >= 1) return 1;
	const cosT = Math.sqrt(Math.max(0, 1 - sin2T));
	const rParallel = (e * cos - cosT) / (e * cos + cosT);
	const rPerpendicular = (cos - e * cosT) / (cos + e * cosT);
	return 0.5 * (rParallel * rParallel + rPerpendicular * rPerpendicular);
}

/**
 * Snell refraction of `wo` (pointing away) about `n` with sided ratio `eta`
 * (`n_(−n side)/n_(+n side)`). Returns the transmitted direction (pointing
 * away, on the opposite side) and the ratio actually crossed, or null at total
 * internal reflection.
 */
export function refract(wo: Dir, n: Dir, eta: number): { wi: Dir; etap: number } | null {
	let cosI = dotv(n, wo);
	let e = eta;
	let normal = n;
	if (cosI < 0) {
		e = 1 / e;
		cosI = -cosI;
		normal = [-n[0], -n[1], -n[2]];
	}
	const sin2I = Math.max(0, 1 - cosI * cosI);
	const sin2T = sin2I / (e * e);
	if (sin2T >= 1) return null;
	const cosT = Math.sqrt(1 - sin2T);
	const k = cosI / e - cosT;
	return {
		wi: [-wo[0] / e + k * normal[0], -wo[1] / e + k * normal[1], -wo[2] / e + k * normal[2]],
		etap: e,
	};
}

/** Whether an interface is the delta (smooth) case. */
export function isSmoothDielectric(surface: DielectricInterface): boolean {
	return surface.roughness <= DIELECTRIC_SMOOTH_ROUGHNESS;
}

/** Whether an interface has no index step: transmission is straight through. */
export function isMatchedIndex(surface: DielectricInterface): boolean {
	return Math.abs(surface.eta - 1) <= MATCHED_INDEX_EPSILON;
}

function alphaOf(surface: DielectricInterface): GgxAlpha {
	return ggxAlpha(surface.roughness, 0);
}

/** Two-sided height-correlated Smith G2 (directions on either side). */
export function smithG2(wo: Dir, wi: Dir, alpha: GgxAlpha): number {
	if (wo[2] === 0 || wi[2] === 0) return 0;
	return 1 / (1 + ggxLambda(wo, alpha) + ggxLambda(wi, alpha));
}

export function smithG1(w: Dir, alpha: GgxAlpha): number {
	if (w[2] === 0) return 0;
	return 1 / (1 + ggxLambda(w, alpha));
}

/** The visible-normal density D_w(m) = G1(w) max(0, w·m) D(m) / |w_z|, for either side of w. */
export function visibleNormalDensity(w: Dir, m: Dir, alpha: GgxAlpha): number {
	const cos = Math.abs(w[2]);
	if (cos === 0) return 0;
	return (smithG1(w, alpha) * Math.abs(dotv(w, m)) * ggxD(m, alpha)) / cos;
}

/**
 * Sample a visible normal for a direction on either side (Dupuy & Benyoub
 * spherical caps). The normal is always in the `+z` hemisphere.
 */
export function sampleVisibleNormal(w: Dir, alpha: GgxAlpha, u1: number, u2: number): Dir {
	const flip = w[2] < 0;
	const wh = norm([alpha.x * w[0], alpha.y * w[1], w[2]]) ?? [0, 0, 1];
	const v: Dir = flip ? [-wh[0], -wh[1], -wh[2]] : wh;
	const phi = 2 * Math.PI * u1;
	const z = (1 - u2) * (1 + v[2]) - v[2];
	const sinTheta = Math.sqrt(Math.max(0, 1 - z * z));
	const h: Dir = [sinTheta * Math.cos(phi) + v[0], sinTheta * Math.sin(phi) + v[1], z + v[2]];
	return norm([alpha.x * h[0], alpha.y * h[1], Math.max(1e-9, h[2])]) ?? [0, 0, 1];
}

type Generalized = { reflect: boolean; etap: number; m: Dir } | null;

/** The generalized half vector of a direction pair, oriented into `+z`, or null when undefined. */
function generalizedHalf(wo: Dir, wi: Dir, eta: number): Generalized {
	const cosO = wo[2];
	const cosI = wi[2];
	if (cosO === 0 || cosI === 0) return null;
	const reflect = cosO * cosI > 0;
	const etap = reflect ? 1 : cosO > 0 ? eta : 1 / eta;
	const raw: Dir = [wi[0] * etap + wo[0], wi[1] * etap + wo[1], wi[2] * etap + wo[2]];
	let m = norm(raw);
	if (m === null) return null;
	if (m[2] < 0) m = [-m[0], -m[1], -m[2]];
	// Discard back-facing microfacets.
	if (dotv(m, wi) * cosI < 0 || dotv(m, wo) * cosO < 0) return null;
	return { reflect, etap, m };
}

/** f(wo, wi) for an explicitly chosen pair. Zero for every delta interface. */
export function evaluateDielectric(
	surface: DielectricInterface,
	wo: Dir,
	wi: Dir,
	mode: TransportMode = 'radiance',
): number {
	if (isSmoothDielectric(surface) || isMatchedIndex(surface)) return 0;
	const half = generalizedHalf(wo, wi, surface.eta);
	if (half === null) return 0;
	const alpha = alphaOf(surface);
	const { m, etap, reflect } = half;
	const F = fresnelDielectricSided(dotv(wo, m), surface.eta);
	const D = ggxD(m, alpha);
	const G = smithG2(wo, wi, alpha);
	if (reflect) return (D * G * F) / Math.abs(4 * wi[2] * wo[2]);
	const denom = sqr(dotv(wi, m) + dotv(wo, m) / etap) * wi[2] * wo[2];
	if (denom === 0) return 0;
	let ft = D * (1 - F) * G * Math.abs((dotv(wi, m) * dotv(wo, m)) / denom);
	if (mode === 'radiance') ft /= sqr(etap);
	return ft;
}

/** The solid-angle density `sample` would return for this pair. Zero for every delta interface. */
export function dielectricPdf(surface: DielectricInterface, wo: Dir, wi: Dir): number {
	if (isSmoothDielectric(surface) || isMatchedIndex(surface)) return 0;
	const half = generalizedHalf(wo, wi, surface.eta);
	if (half === null) return 0;
	const alpha = alphaOf(surface);
	const { m, etap, reflect } = half;
	const R = fresnelDielectricSided(dotv(wo, m), surface.eta);
	const T = 1 - R;
	const density = visibleNormalDensity(wo, m, alpha);
	if (reflect) return (density / (4 * Math.abs(dotv(wo, m)))) * R;
	const denom = sqr(dotv(wi, m) + dotv(wo, m) / etap);
	if (denom === 0) return 0;
	return density * (Math.abs(dotv(wi, m)) / denom) * T;
}

/**
 * Sample one scattering event. `uc` chooses the event; `u1`, `u2` the normal.
 * Returns null for a sampled direction that has no contribution (a reflected
 * direction through the surface, or a microfacet TIR refraction branch).
 */
export function sampleDielectric(
	surface: DielectricInterface,
	wo: Dir,
	uc: number,
	u1: number,
	u2: number,
	mode: TransportMode = 'radiance',
): DielectricSample | null {
	if (wo[2] === 0) return null;
	if (isMatchedIndex(surface)) {
		// No index step: the half vector is undefined and the event is a
		// straight-through delta with unit weight.
		const wi: Dir = [-wo[0], -wo[1], -wo[2]];
		return {
			wi,
			f: 1 / Math.abs(wi[2]),
			pdf: 1,
			delta: true,
			event: 'transmission',
			etap: 1,
		};
	}
	if (isSmoothDielectric(surface)) {
		const R = fresnelDielectricSided(wo[2], surface.eta);
		const T = 1 - R;
		if (uc < R || T <= 0) {
			const wi: Dir = [-wo[0], -wo[1], wo[2]];
			return { wi, f: R / Math.abs(wi[2]), pdf: R, delta: true, event: 'reflection', etap: 1 };
		}
		const refracted = refract(wo, [0, 0, 1], surface.eta);
		if (refracted === null) return null;
		let ft = T / Math.abs(refracted.wi[2]);
		if (mode === 'radiance') ft /= sqr(refracted.etap);
		return {
			wi: refracted.wi,
			f: ft,
			pdf: T,
			delta: true,
			event: 'transmission',
			etap: refracted.etap,
		};
	}
	const alpha = alphaOf(surface);
	const m = sampleVisibleNormal(wo, alpha, u1, u2);
	const R = fresnelDielectricSided(dotv(wo, m), surface.eta);
	const T = 1 - R;
	const density = visibleNormalDensity(wo, m, alpha);
	if (uc < R || T <= 0) {
		const k = 2 * dotv(wo, m);
		const wi: Dir = [k * m[0] - wo[0], k * m[1] - wo[1], k * m[2] - wo[2]];
		if (wi[2] * wo[2] <= 0) return null;
		const pdf = (density / (4 * Math.abs(dotv(wo, m)))) * R;
		const f = (ggxD(m, alpha) * smithG2(wo, wi, alpha) * R) / Math.abs(4 * wi[2] * wo[2]);
		return { wi, f, pdf, delta: false, event: 'reflection', etap: 1 };
	}
	const refracted = refract(wo, m, surface.eta);
	if (refracted === null) return null;
	const { wi, etap } = refracted;
	if (wi[2] * wo[2] >= 0 || wi[2] === 0) return null;
	const denom = sqr(dotv(wi, m) + dotv(wo, m) / etap);
	const pdf = density * (Math.abs(dotv(wi, m)) / denom) * T;
	let f =
		T *
		ggxD(m, alpha) *
		smithG2(wo, wi, alpha) *
		Math.abs((dotv(wi, m) * dotv(wo, m)) / (wi[2] * wo[2] * denom));
	if (mode === 'radiance') f /= sqr(etap);
	return { wi, f, pdf, delta: false, event: 'transmission', etap };
}

/**
 * The flat colour readers (swatches, labels, the opaque repair) show for a
 * solid: its reference-distance transmittance, encoded as sRGB. It is a
 * display summary only and never enters transport.
 */
export function opticalSolidSwatchColor(recipe: Pick<OpticalSolidRecipe, 'transmittance'>): string {
	const encode = (linear: number) => {
		const c = Math.max(0, Math.min(1, linear));
		const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
		return Math.round(s * 255)
			.toString(16)
			.padStart(2, '0');
	};
	return `#${recipe.transmittance.map(encode).join('')}`;
}
