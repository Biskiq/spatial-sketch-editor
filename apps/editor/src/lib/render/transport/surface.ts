/**
 * G3 · the opaque surface response at a path vertex, in the local shading
 * frame (z = oriented shading normal, on the arrival side).
 *
 * - Ordinary metallic-roughness: D1's admitted Lambert share `ρ` coupled under
 *   r187's GGX specular lobe by the reciprocal Kelemen/Kulla–Conty energy
 *   factor `(1 − E(ωi))(1 − E(ωo)) / (1 − E_avg)` so directional albedo never
 *   exceeds 1 at any grazing angle while the hemispherical flux mean matches
 *   D1's `ρ`.
 * - Layered C2 surfaces (clearcoat, sheen, anisotropy): delegated directly to
 *   `craft-bsdf.ts` (`evaluateCraftBsdf`, `craftBsdfPdf`, `sampleCraftBsdf`).
 * - When D1's retained diffuse closure (`B/π`) already supplies the diffuse
 *   lobe (`diffuseClosed = true`), only the remaining specular/coat/sheen
 *   lobes are evaluated and sampled, preserving glossy highlights without
 *   duplicating diffuse energy.
 */
import {
	CRAFT_COAT_IOR,
	craftBsdfPdf,
	evaluateCraftBsdf,
	fresnelDielectric,
	ggxAlpha,
	ggxD,
	ggxG2,
	ggxLobeAlbedo,
	ggxVndfReflectionPdf,
	sampleCosine,
	sampleCraftBsdf,
	sampleGgxVndf,
	sheenAlbedo,
	type CraftBaseComponent,
	type CraftBsdf,
} from '@portfolio/project-model/materials';
import type { SurfaceShading } from '../optics/types';
import type { Rgb } from '../diffuse/types';

type Dir = readonly [number, number, number];

const luminance = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

/** Metals at or below this roughness are G3's sharp-view class (the raster keeps the rest). */
export const SPECULAR_OWNED_METALNESS = 0.5;
export const SPECULAR_OWNED_ROUGHNESS = 0.5;

export type SurfaceLobes = {
	shading: SurfaceShading;
	/** The specular lobe's selection probability at this `wo`. */
	specular: number;
	/** True when D1 closure already contributed the diffuse lobe at this vertex. */
	diffuseClosed: boolean;
	/** Effective dielectric index for energy-conserving diffuse coupling (null if f0 = 0). */
	couplingEta: number | null;
	/** Non-null when clearcoat, sheen or anisotropy delegates to C2's CraftBsdf. */
	craft: CraftBsdf | null;
};

function schlick(f0: readonly [number, number, number], cos: number): Rgb {
	const w = (1 - Math.min(1, Math.max(0, cos))) ** 5;
	return [f0[0] + (1 - f0[0]) * w, f0[1] + (1 - f0[1]) * w, f0[2] + (1 - f0[2]) * w];
}

/** Whether a surface has any non-diffuse lobe (specular, clearcoat or sheen). */
export function hasSpecularLobe(shading: SurfaceShading): boolean {
	return (
		shading.f0[0] > 0 ||
		shading.f0[1] > 0 ||
		shading.f0[2] > 0 ||
		(shading.clearcoat ?? 0) > 0 ||
		(shading.sheen !== undefined && shading.sheen.some((v) => v > 0))
	);
}

/**
 * Directional exit transmission ratio mapping D1's hemispherical-mean diffuse
 * radiance `B/π` to the outgoing direction `wo` under G3's energy-coupled
 * dielectric, clearcoat and sheen layers. Equals 1 for pure Lambertian
 * surfaces; scales smoothly to 0 at grazing Fresnel so `κ(wo)·(B/π) + L_spec`
 * conserves energy at every angle without redesigning D1.
 */
export function diffuseClosureScale(
	shading: SurfaceShading,
	wo: Dir,
): { scale: number; approximate: boolean } {
	let factor = 1;
	let approximate = false;
	const eta = shading.metalness < 1 ? effectiveEta(shading) : null;
	if (eta !== null) {
		const eo = ggxLobeAlbedo(shading.roughness, shading.anisotropy ?? 0, eta, wo);
		factor *= (1 - eo.e) / Math.max(1e-6, 1 - eo.average);
		approximate = true;
	}
	const coat = shading.clearcoat ?? 0;
	if (coat > 0) {
		const ec = ggxLobeAlbedo(shading.clearcoatRoughness ?? 0, 0, CRAFT_COAT_IOR, wo);
		factor *= (1 - coat * ec.e) / Math.max(1e-6, 1 - coat * ec.average);
		approximate = true;
	}
	if (shading.sheen && shading.sheen.some((v) => v > 0)) {
		const s = Math.max(shading.sheen[0], shading.sheen[1], shading.sheen[2]);
		factor *= Math.max(0, 1 - s * sheenAlbedo(shading.sheenRoughness ?? 1, wo));
		approximate = true;
	}
	return { scale: Math.max(0, factor), approximate };
}

function effectiveEta(shading: SurfaceShading): number | null {
	if (shading.ior !== undefined && shading.ior > 1) return shading.ior;
	const f0 = Math.max(shading.f0[0], shading.f0[1], shading.f0[2]);
	if (!(f0 > 0)) return null;
	const s = Math.sqrt(Math.min(0.999, f0));
	return (1 + s) / (1 - s);
}

function buildCraftBsdf(shading: SurfaceShading, diffuseClosed: boolean): CraftBsdf | null {
	const hasCoat = (shading.clearcoat ?? 0) > 0;
	const hasSheen = shading.sheen !== undefined && shading.sheen.some((v) => v > 0);
	const hasAniso = (shading.anisotropy ?? 0) > 1e-4;
	if (!hasCoat && !hasSheen && !hasAniso) return null;
	const lobe = {
		roughness: shading.roughness,
		anisotropy: shading.anisotropy ?? 0,
		swap: false,
	};
	const base: CraftBaseComponent[] = [];
	const m = shading.metalness;
	if (m > 0) base.push({ kind: 'conductor', weight: m, f0: shading.f0, lobe });
	if (m < 1) {
		const eta = effectiveEta(shading) ?? 1.5;
		const avg = ggxLobeAlbedo(shading.roughness, lobe.anisotropy, eta, [0, 0, 1]).average;
		const diffuse: Rgb = diffuseClosed
			? [0, 0, 0]
			: (shading.rho.map((r) => Math.min(1, r / Math.max(1e-6, (1 - m) * (1 - avg)))) as Rgb);
		base.push({ kind: 'dielectric', weight: 1 - m, diffuse, eta, lobe });
	}
	return {
		base,
		...(hasCoat
			? { coat: { weight: shading.clearcoat!, roughness: shading.clearcoatRoughness ?? 0 } }
			: {}),
		...(hasSheen
			? { sheen: { color: shading.sheen!, roughness: shading.sheenRoughness ?? 1 } }
			: {}),
	};
}

export function lobes(shading: SurfaceShading, wo: Dir, diffuseClosed = false): SurfaceLobes {
	const craft = buildCraftBsdf(shading, diffuseClosed);
	if (craft) return { shading, specular: 1, diffuseClosed, couplingEta: null, craft };
	const spec = luminance(schlick(shading.f0, wo[2]));
	const diff = diffuseClosed ? 0 : luminance(shading.rho);
	const total = spec + diff;
	// A lobe with no albedo gets no samples; two live lobes keep a 5 % floor each.
	const specular = diff <= 0 ? 1 : spec <= 0 ? 0 : Math.min(0.95, Math.max(0.05, spec / total));
	const couplingEta = shading.metalness === 0 && spec > 0 ? effectiveEta(shading) : null;
	return { shading, specular, diffuseClosed, couplingEta, craft: null };
}

export function evaluateSurface(lobe: SurfaceLobes, wo: Dir, wi: Dir): { f: Rgb; pdf: number } {
	if (wo[2] <= 0 || wi[2] <= 0) return { f: [0, 0, 0], pdf: 0 };
	if (lobe.craft) {
		const v = evaluateCraftBsdf(lobe.craft, wi, wo);
		return { f: [v[0], v[1], v[2]], pdf: craftBsdfPdf(lobe.craft, wi, wo) };
	}
	const { shading } = lobe;
	const alpha = ggxAlpha(shading.roughness, 0);
	const f: Rgb = [0, 0, 0];
	if (!lobe.diffuseClosed && (shading.rho[0] > 0 || shading.rho[1] > 0 || shading.rho[2] > 0)) {
		if (lobe.couplingEta !== null) {
			const ei = ggxLobeAlbedo(shading.roughness, 0, lobe.couplingEta, wi);
			const eo = ggxLobeAlbedo(shading.roughness, 0, lobe.couplingEta, wo);
			const denom = Math.max(1e-6, 1 - eo.average);
			const coupling = ((1 - ei.e) * (1 - eo.e)) / (Math.PI * denom);
			for (let c = 0; c < 3; c++) {
				const albedo = Math.min(1, shading.rho[c]! / denom);
				f[c] = albedo * coupling;
			}
		} else {
			f[0] = shading.rho[0] / Math.PI;
			f[1] = shading.rho[1] / Math.PI;
			f[2] = shading.rho[2] / Math.PI;
		}
	}
	const h0: Dir = [wo[0] + wi[0], wo[1] + wi[1], wo[2] + wi[2]];
	const hl = Math.hypot(h0[0], h0[1], h0[2]);
	if (hl > 0 && (shading.f0[0] > 0 || shading.f0[1] > 0 || shading.f0[2] > 0)) {
		const h: Dir = [h0[0] / hl, h0[1] / hl, h0[2] / hl];
		const cosVH = wo[0] * h[0] + wo[1] * h[1] + wo[2] * h[2];
		const s = (ggxD(h, alpha) * ggxG2(wi, wo, alpha)) / (4 * wo[2] * wi[2]);
		if (lobe.couplingEta !== null && shading.metalness === 0) {
			const fd = fresnelDielectric(cosVH, lobe.couplingEta);
			for (let c = 0; c < 3; c++) f[c] += fd * s;
		} else {
			const F = schlick(shading.f0, cosVH);
			for (let c = 0; c < 3; c++) f[c] += F[c]! * s;
		}
	}
	const pdf =
		lobe.specular * ggxVndfReflectionPdf(wi, wo, alpha) + (1 - lobe.specular) * (wi[2] / Math.PI);
	return { f, pdf };
}

export function sampleSurface(
	lobe: SurfaceLobes,
	wo: Dir,
	u0: number,
	u1: number,
	u2: number,
): { wi: Dir; f: Rgb; pdf: number; specular: boolean } | null {
	if (wo[2] <= 0) return null;
	if (lobe.craft) {
		const s = sampleCraftBsdf(lobe.craft, wo, u0, u1, u2);
		if (!s || s.wi[2] <= 0 || !(s.pdf > 0)) return null;
		const f = evaluateCraftBsdf(lobe.craft, s.wi, wo);
		return { wi: s.wi, f: [f[0], f[1], f[2]], pdf: s.pdf, specular: true };
	}
	let wi: Dir;
	const specular = u0 < lobe.specular;
	if (specular) {
		const alpha = ggxAlpha(lobe.shading.roughness, 0);
		const m = sampleGgxVndf(wo, alpha, u1, u2);
		const d = 2 * (wo[0] * m[0] + wo[1] * m[1] + wo[2] * m[2]);
		wi = [d * m[0] - wo[0], d * m[1] - wo[1], d * m[2] - wo[2]];
	} else wi = sampleCosine(u1, u2);
	if (wi[2] <= 0) return null;
	const { f, pdf } = evaluateSurface(lobe, wo, wi);
	return pdf > 0 ? { wi, f, pdf, specular } : null;
}

/** G3's sharp-view class: owned at rest, and never a diffuse closure point. */
export function specularOwned(shading: SurfaceShading): boolean {
	return (
		shading.metalness >= SPECULAR_OWNED_METALNESS && shading.roughness <= SPECULAR_OWNED_ROUGHNESS
	);
}
