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
	evaluateCraftBsdfSplit,
	fresnelDielectric,
	ggxAlpha,
	ggxD,
	ggxG2,
	ggxLobeAlbedo,
	prepareGgxLobeAlbedoSteps,
	prepareSheenAlbedoSteps,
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

export type SurfaceSample = {
	readonly wi: Dir;
	readonly f: Rgb;
	/** Density of this direction and this lobe together. */
	readonly pdf: number;
	/** Density of the direction alone. */
	readonly proposal: number;
	readonly lobe: 'diffuse' | 'specular';
};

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

/**
 * Build, in small steps, every directional-albedo table this surface's lobes read. They are
 * otherwise built on the first hit, which holds one traced path for tens of milliseconds.
 */
export function* prepareSurfaceAlbedoSteps(shading: SurfaceShading): Generator<void, void, void> {
	const { roughness, metalness } = shading;
	const anisotropy = shading.anisotropy ?? 0;
	const eta = metalness < 1 ? effectiveEta(shading) : null;
	if (eta !== null) {
		yield* prepareGgxLobeAlbedoSteps(roughness, 0, eta);
		yield* prepareGgxLobeAlbedoSteps(roughness, anisotropy, eta);
	}
	const layered = buildCraftBsdf(shading, true) !== null;
	if (metalness > 0) {
		yield* prepareGgxLobeAlbedoSteps(roughness, layered ? anisotropy : 0, null);
		if (!layered) yield* prepareGgxLobeAlbedoSteps(roughness, 0, 'schlick-rise');
	}
	if (!layered) return;
	if ((shading.clearcoat ?? 0) > 0)
		yield* prepareGgxLobeAlbedoSteps(shading.clearcoatRoughness ?? 0, 0, CRAFT_COAT_IOR);
	if (shading.sheen?.some((v) => v > 0))
		yield* prepareSheenAlbedoSteps(shading.sheenRoughness ?? 1);
}

/**
 * The diffuse albedo under a plain coupled interface whose mean transmission is `denom`. A
 * dielectric's is capped at white. A partial metal's is not: `rho` and `f0` beyond unit albedo
 * there are an impossible material, which the passivity guard must still see and refuse.
 */
export function coupledDiffuseAlbedo(rho: number, metalness: number, denom: number): number {
	return metalness > 0 ? rho / denom : Math.min(1, rho / denom);
}

export function effectiveEta(shading: SurfaceShading): number | null {
	if (shading.ior !== undefined && shading.ior > 1) return shading.ior;
	const f0 = Math.max(shading.f0[0], shading.f0[1], shading.f0[2]);
	if (!(f0 > 0)) return null;
	const s = Math.sqrt(Math.min(0.999, f0));
	return (1 + s) / (1 - s);
}

/** Whether a surface has layers beyond a plain matte and mirror lobe. */
export const isLayered = (shading: SurfaceShading): boolean =>
	buildCraftBsdf(shading, true) !== null;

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
		const eta = effectiveEta(shading);
		if (eta === null) {
			const diffuse: Rgb = diffuseClosed
				? [0, 0, 0]
				: (shading.rho.map((r) => Math.min(1, r / Math.max(1e-6, 1 - m))) as Rgb);
			base.push({ kind: 'lambert', weight: 1 - m, diffuse });
		} else {
			const avg = ggxLobeAlbedo(shading.roughness, lobe.anisotropy, eta, [0, 0, 1]).average;
			const diffuse: Rgb = diffuseClosed
				? [0, 0, 0]
				: (shading.rho.map((r) => Math.min(1, r / Math.max(1e-6, (1 - m) * (1 - avg)))) as Rgb);
			base.push({ kind: 'dielectric', weight: 1 - m, diffuse, eta, lobe });
		}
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
	// Couple the diffuse lobe to the interface Fresnel for every partially
	// dielectric surface (metalness < 1), not only exactly zero metalness.
	// Otherwise a small metallic tint plus Schlick grazing reflection can make
	// diffuse + specular exceed unit albedo and trip the passivity guard.
	const couplingEta = shading.metalness < 1 && spec > 0 ? effectiveEta(shading) : null;
	return { shading, specular, diffuseClosed, couplingEta, craft: null };
}

/**
 * Evaluate the opaque BSDF split by physical scattering lobe: diffuse/sheen
 * (`diffuse`) vs GGX specular/conductor/clearcoat (`specular`), plus the
 * shared sampling mixture density `pdf`.
 */
export function evaluateSurfaceSplit(
	lobe: SurfaceLobes,
	wo: Dir,
	wi: Dir,
): { diffuse: Rgb; specular: Rgb; pdf: number } {
	if (wo[2] <= 0 || wi[2] <= 0) return { diffuse: [0, 0, 0], specular: [0, 0, 0], pdf: 0 };
	if (lobe.craft) {
		const { diffuse, specular } = evaluateCraftBsdfSplit(lobe.craft, wi, wo);
		return {
			diffuse: [diffuse[0], diffuse[1], diffuse[2]],
			specular: [specular[0], specular[1], specular[2]],
			pdf: craftBsdfPdf(lobe.craft, wi, wo),
		};
	}
	const { shading } = lobe;
	const alpha = ggxAlpha(shading.roughness, 0);
	const diffuse: Rgb = [0, 0, 0];
	const specular: Rgb = [0, 0, 0];
	if (!lobe.diffuseClosed && (shading.rho[0] > 0 || shading.rho[1] > 0 || shading.rho[2] > 0)) {
		if (lobe.couplingEta !== null) {
			const ei = ggxLobeAlbedo(shading.roughness, 0, lobe.couplingEta, wi);
			const eo = ggxLobeAlbedo(shading.roughness, 0, lobe.couplingEta, wo);
			const denom = Math.max(1e-6, 1 - eo.average);
			const coupling = ((1 - ei.e) * (1 - eo.e)) / (Math.PI * denom);
			for (let c = 0; c < 3; c++)
				diffuse[c] = coupledDiffuseAlbedo(shading.rho[c]!, shading.metalness, denom) * coupling;
		} else {
			diffuse[0] = shading.rho[0] / Math.PI;
			diffuse[1] = shading.rho[1] / Math.PI;
			diffuse[2] = shading.rho[2] / Math.PI;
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
			for (let c = 0; c < 3; c++) specular[c] = fd * s;
		} else {
			const F = schlick(shading.f0, cosVH);
			for (let c = 0; c < 3; c++) specular[c] = F[c]! * s;
		}
	}
	const pdf =
		lobe.specular * ggxVndfReflectionPdf(wi, wo, alpha) + (1 - lobe.specular) * (wi[2] / Math.PI);
	return { diffuse, specular, pdf };
}

export function evaluateSurface(lobe: SurfaceLobes, wo: Dir, wi: Dir): { f: Rgb; pdf: number } {
	const { diffuse, specular, pdf } = evaluateSurfaceSplit(lobe, wo, wi);
	return {
		f: [diffuse[0] + specular[0], diffuse[1] + specular[1], diffuse[2] + specular[2]],
		pdf,
	};
}

/**
 * Sample one continuation direction from the mixture proposal, then select one
 * physical lobe (`diffuse` vs `specular`) in proportion to its evaluated
 * luminance at `(wo, wi)`. The returned `f` and `pdf` belong exclusively to
 * that physical lobe so G3/G4 path classification never mixes diffuse and
 * specular energy.
 */
export function sampleSurface(
	lobe: SurfaceLobes,
	wo: Dir,
	u0: number,
	u1: number,
	u2: number,
	u3 = 0.5,
): SurfaceSample | null {
	if (wo[2] <= 0) return null;
	let wi: Dir;
	if (lobe.craft) {
		const s = sampleCraftBsdf(lobe.craft, wo, u0, u1, u2);
		if (!s || s.wi[2] <= 0 || !(s.pdf > 0)) return null;
		wi = s.wi;
	} else {
		if (u0 < lobe.specular) {
			const alpha = ggxAlpha(lobe.shading.roughness, 0);
			const m = sampleGgxVndf(wo, alpha, u1, u2);
			const d = 2 * (wo[0] * m[0] + wo[1] * m[1] + wo[2] * m[2]);
			wi = [d * m[0] - wo[0], d * m[1] - wo[1], d * m[2] - wo[2]];
		} else wi = sampleCosine(u1, u2);
		if (wi[2] <= 0) return null;
	}
	return scatterSurface(lobe, wo, wi, u3);
}

/** A reflection at least this dull takes light from everywhere, as a matte surface does. */
const DULL_ROUGHNESS = 0.5;

/** The part of the bounces that go in all directions, or a guess where the layers do not tell. */
export function broadShare(lobe: SurfaceLobes): number {
	if (lobe.shading.roughness >= DULL_ROUGHNESS) return 1;
	if (lobe.diffuseClosed || !lobe.shading.rho.some((v) => v > 0)) return 0;
	return lobe.craft ? 0.5 : 1 - lobe.specular;
}

/** The lobe that scatters toward a direction which is already chosen; `pdf` is that of the lobes. */
export function scatterSurface(
	lobe: SurfaceLobes,
	wo: Dir,
	wi: Dir,
	u3: number,
): SurfaceSample | null {
	const { diffuse, specular, pdf } = evaluateSurfaceSplit(lobe, wo, wi);
	if (!(pdf > 0)) return null;
	const lumD = luminance(diffuse);
	const lumS = luminance(specular);
	const lumTot = lumD + lumS;
	if (!(lumTot > 0)) return null;
	const pS = lumS / lumTot;
	const pD = 1 - pS;
	if (pD <= 0 || (pS > 0 && u3 < pS)) {
		return { wi, f: specular, pdf: pS * pdf, proposal: pdf, lobe: 'specular' };
	}
	return { wi, f: diffuse, pdf: pD * pdf, proposal: pdf, lobe: 'diffuse' };
}

/** G3's sharp-view class: owned at rest, and never a diffuse closure point. */
export function specularOwned(shading: SurfaceShading): boolean {
	return (
		shading.metalness >= SPECULAR_OWNED_METALNESS && shading.roughness <= SPECULAR_OWNED_ROUGHNESS
	);
}
