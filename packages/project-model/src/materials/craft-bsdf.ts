/**
 * C2 · The physical `craft-surface/v1` BSDF on the CPU: evaluate, sample and
 * pdf from one lobe description, for qualification today and directional
 * transport (G3) later. Directions are in the local shading frame (`z` normal,
 * `x` fabrication tangent); `f` excludes the cosine.
 *
 * Structure (closed, no layer graph):
 *
 *   f = sheen·D_c·G_c/(4μiμo) + (1 − s·max(Eₛ(ωi), Eₛ(ωo))) · f_coated
 *   f_coated = c·f_coat + (1 − c·E_c(ωi))(1 − c·E_c(ωo)) · Σₖ wₖ f_baseₖ
 *
 * with base components:
 *
 * - dielectric: Fresnel-weighted anisotropic GGX + a Lambert body coupled by
 *   `(1 − E(ωi))(1 − E(ωo)) / (1 − E_avg)` (Kelemen/Kulla–Conty), which gives
 *   exactly `E(ωo) + ρ(1 − E(ωo))` albedo — energy-conserving and reciprocal;
 * - conductor: Schlick-F0 anisotropic GGX + Kulla–Conty multiple scattering
 *   with `F_ms = F̄² E_avg / (1 − F̄(1 − E_avg))`, `F̄ = F0 + (1 − F0)/21`;
 * - lambert: the shaded gap of a weave.
 *
 * Every factor is symmetric in `(ωi, ωo)`, so the BSDF is reciprocal; every
 * layer attenuation is bounded by its own directional albedo, so albedo never
 * exceeds the largest base albedo. Sampling picks one strategy in proportion
 * to its estimated albedo at `ωo` and returns the full mixture pdf.
 */
import { ggxLobeAlbedo, sheenAlbedo } from './craft-albedo';
import {
	charlieSheen,
	fresnelDielectric,
	fresnelSchlick,
	ggxAlpha,
	ggxD,
	ggxG2,
	ggxVndfReflectionPdf,
	halfVector,
	reflect,
	sampleCosine,
	sampleGgxVndf,
	type Dir,
} from './craft-microfacet';
import { CRAFT_COAT_IOR } from './craft-surface';

export type Rgb = readonly [number, number, number];

/** One anisotropic GGX lobe; `swap` widens `y` instead of `x` (a π/2 rotation). */
export type CraftSpecLobe = {
	readonly roughness: number;
	readonly anisotropy: number;
	readonly swap: boolean;
};

export type CraftBaseComponent =
	| {
			readonly kind: 'dielectric';
			readonly weight: number;
			readonly diffuse: Rgb;
			readonly eta: number;
			readonly lobe: CraftSpecLobe;
	  }
	| {
			readonly kind: 'conductor';
			readonly weight: number;
			readonly f0: Rgb;
			readonly lobe: CraftSpecLobe;
	  }
	| { readonly kind: 'lambert'; readonly weight: number; readonly diffuse: Rgb };

export type CraftBsdf = {
	readonly base: readonly CraftBaseComponent[];
	readonly film?: { coverage: number; covered: CraftBsdf };
	readonly coat?: { readonly eta?: number; readonly weight: number; readonly roughness: number };
	readonly sheen?: { readonly color: Rgb; readonly roughness: number };
};

export type CraftBsdfSample = {
	readonly wi: Dir;
	readonly pdf: number;
	/** `f · cosθi / pdf`, zero for a rejected (below-horizon) reflection. */
	readonly weight: Rgb;
};

const BLACK: Rgb = [0, 0, 0];

function lobeDir(w: Dir, lobe: CraftSpecLobe): Dir {
	return lobe.swap ? [w[1], w[0], w[2]] : w;
}

function lobeAlpha(lobe: CraftSpecLobe) {
	return ggxAlpha(lobe.roughness, lobe.anisotropy);
}

function lum(c: Rgb): number {
	return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** `F·D·G2 / (4 μi μo)` without Fresnel, and `wo·h` for the caller's Fresnel. */
function ggxSpecular(wi: Dir, wo: Dir, lobe: CraftSpecLobe): { value: number; cosVH: number } {
	const li = lobeDir(wi, lobe);
	const lo = lobeDir(wo, lobe);
	const h = halfVector(li, lo);
	if (h === null || li[2] <= 0 || lo[2] <= 0) return { value: 0, cosVH: 0 };
	const alpha = lobeAlpha(lobe);
	return {
		value: (ggxD(h, alpha) * ggxG2(li, lo, alpha)) / (4 * li[2] * lo[2]),
		cosVH: Math.max(0, lo[0] * h[0] + lo[1] * h[1] + lo[2] * h[2]),
	};
}

function lobeAlbedo(lobe: CraftSpecLobe, eta: number | null, w: Dir) {
	return ggxLobeAlbedo(lobe.roughness, lobe.anisotropy, eta, lobeDir(w, lobe));
}

function schlickAverage(f0: number): number {
	return f0 + (1 - f0) / 21;
}

function evalBaseSplit(
	component: CraftBaseComponent,
	wi: Dir,
	wo: Dir,
): { diffuse: Rgb; specular: Rgb } {
	if (wi[2] <= 0 || wo[2] <= 0) return { diffuse: BLACK, specular: BLACK };
	if (component.kind === 'lambert') {
		return {
			diffuse: component.diffuse.map((c) => (component.weight * c) / Math.PI) as unknown as Rgb,
			specular: BLACK,
		};
	}
	const spec = ggxSpecular(wi, wo, component.lobe);
	if (component.kind === 'dielectric') {
		const fs = component.weight * spec.value * fresnelDielectric(spec.cosVH, component.eta);
		const ei = lobeAlbedo(component.lobe, component.eta, wi);
		const eo = lobeAlbedo(component.lobe, component.eta, wo);
		const coupling = ((1 - ei.e) * (1 - eo.e)) / Math.max(1e-6, 1 - eo.average) / Math.PI;
		return {
			diffuse: component.diffuse.map((c) => component.weight * c * coupling) as unknown as Rgb,
			specular: [fs, fs, fs],
		};
	}
	const ei = lobeAlbedo(component.lobe, null, wi);
	const eo = lobeAlbedo(component.lobe, null, wo);
	const ms = ((1 - ei.e) * (1 - eo.e)) / (Math.PI * Math.max(1e-6, 1 - eo.average));
	return {
		diffuse: BLACK,
		specular: component.f0.map((f0) => {
			const favg = schlickAverage(f0);
			const fms = (favg * favg * eo.average) / (1 - favg * (1 - eo.average));
			return component.weight * (spec.value * fresnelSchlick(spec.cosVH, f0) + fms * ms);
		}) as unknown as Rgb,
	};
}

const COAT_LOBE = (roughness: number): CraftSpecLobe => ({ roughness, anisotropy: 0, swap: false });

/** Directional albedo of the coat interface at `w` (zero without a coat). */
function coatAlbedo(bsdf: CraftBsdf, w: Dir): number {
	if (bsdf.coat === undefined) return 0;
	return (
		bsdf.coat.weight *
		lobeAlbedo(COAT_LOBE(bsdf.coat.roughness), bsdf.coat.eta ?? CRAFT_COAT_IOR, w).e
	);
}

function sheenScale(bsdf: CraftBsdf): number {
	return bsdf.sheen === undefined ? 0 : Math.max(...bsdf.sheen.color);
}

/**
 * Evaluate `f(ωi, ωo)` split by physical scattering lobe: diffuse/sheen vs
 * specular (GGX dielectric specular, conductor and clearcoat). Their sum equals
 * `evaluateCraftBsdf(bsdf, wi, wo)` identically.
 */
export function evaluateCraftBsdfSplit(
	bsdf: CraftBsdf,
	wi: Dir,
	wo: Dir,
): { diffuse: Rgb; specular: Rgb } {
	if (wi[2] <= 0 || wo[2] <= 0) return { diffuse: BLACK, specular: BLACK };
	let diffuse: [number, number, number] = [0, 0, 0];
	let specular: [number, number, number] = [0, 0, 0];
	for (const component of bsdf.base) {
		const v = evalBaseSplit(component, wi, wo);
		diffuse = [diffuse[0] + v.diffuse[0], diffuse[1] + v.diffuse[1], diffuse[2] + v.diffuse[2]];
		specular = [
			specular[0] + v.specular[0],
			specular[1] + v.specular[1],
			specular[2] + v.specular[2],
		];
	}
	if (bsdf.coat !== undefined) {
		const lobe = COAT_LOBE(bsdf.coat.roughness);
		const spec = ggxSpecular(wi, wo, lobe);
		const coat =
			bsdf.coat.weight *
			spec.value *
			fresnelDielectric(spec.cosVH, bsdf.coat.eta ?? CRAFT_COAT_IOR);
		const through = (1 - coatAlbedo(bsdf, wi)) * (1 - coatAlbedo(bsdf, wo));
		diffuse = [through * diffuse[0], through * diffuse[1], through * diffuse[2]];
		specular = [
			coat + through * specular[0],
			coat + through * specular[1],
			coat + through * specular[2],
		];
	}
	if (bsdf.sheen !== undefined) {
		// Antiparallel grazing directions have no half vector; the lobe is zero there.
		const h = halfVector(wi, wo);
		const lobe = h === null ? 0 : charlieSheen(wi[2], wo[2], h[2], bsdf.sheen.roughness);
		const s = sheenScale(bsdf);
		const keep = Math.max(
			0,
			1 -
				s * Math.max(sheenAlbedo(bsdf.sheen.roughness, wi), sheenAlbedo(bsdf.sheen.roughness, wo)),
		);
		const color = bsdf.sheen.color;
		diffuse = [
			color[0] * lobe + keep * diffuse[0],
			color[1] * lobe + keep * diffuse[1],
			color[2] * lobe + keep * diffuse[2],
		];
		specular = [keep * specular[0], keep * specular[1], keep * specular[2]];
	}
	if (bsdf.film) {
		const { coverage, covered } = bsdf.film;
		const wet = evaluateCraftBsdfSplit(covered, wi, wo);
		return {
			diffuse: [
				diffuse[0] * (1 - coverage) + coverage * wet.diffuse[0],
				diffuse[1] * (1 - coverage) + coverage * wet.diffuse[1],
				diffuse[2] * (1 - coverage) + coverage * wet.diffuse[2],
			],
			specular: [
				specular[0] * (1 - coverage) + coverage * wet.specular[0],
				specular[1] * (1 - coverage) + coverage * wet.specular[1],
				specular[2] * (1 - coverage) + coverage * wet.specular[2],
			],
		};
	}
	return { diffuse, specular };
}

/** Evaluate `f(ωi, ωo)` (no cosine). Zero unless both directions are above the surface. */
export function evaluateCraftBsdf(bsdf: CraftBsdf, wi: Dir, wo: Dir): Rgb {
	const { diffuse, specular } = evaluateCraftBsdfSplit(bsdf, wi, wo);
	return [diffuse[0] + specular[0], diffuse[1] + specular[1], diffuse[2] + specular[2]];
}

type Strategy =
	| { readonly kind: 'cosine'; readonly p: number }
	| { readonly kind: 'ggx'; readonly p: number; readonly lobe: CraftSpecLobe };

/** The sampling mixture at `wo`: one strategy per lobe, weighted by its albedo. */
function strategies(bsdf: CraftBsdf, wo: Dir): Strategy[] {
	if (bsdf.film) {
		const { film, ...dry } = bsdf;
		return [
			...strategies(dry, wo).map((s) => ({ ...s, p: s.p * (1 - film.coverage) })),
			...strategies(film.covered, wo).map((s) => ({ ...s, p: s.p * film.coverage })),
		];
	}
	const raw: { kind: 'cosine' | 'ggx'; w: number; lobe?: CraftSpecLobe }[] = [];
	// Both parts are albedos in [0, 1]; the clamp keeps every mixture
	// probability nonnegative even where a table rounds past one.
	const sheenPart = Math.min(
		1,
		bsdf.sheen === undefined ? 0 : sheenScale(bsdf) * sheenAlbedo(bsdf.sheen.roughness, wo),
	);
	const coatPart = Math.min(1, coatAlbedo(bsdf, wo));
	const below = (1 - sheenPart) * (1 - coatPart);
	let cosine = sheenPart;
	if (bsdf.coat !== undefined) {
		raw.push({ kind: 'ggx', w: (1 - sheenPart) * coatPart, lobe: COAT_LOBE(bsdf.coat.roughness) });
	}
	for (const component of bsdf.base) {
		if (component.kind === 'lambert') {
			cosine += below * component.weight * lum(component.diffuse);
			continue;
		}
		const eta = component.kind === 'dielectric' ? component.eta : null;
		const e = lobeAlbedo(component.lobe, eta, wo).e;
		const tint = component.kind === 'conductor' ? lum(component.f0) : 1;
		raw.push({ kind: 'ggx', w: below * component.weight * tint * e, lobe: component.lobe });
		const rest = component.kind === 'dielectric' ? lum(component.diffuse) : lum(component.f0) * 0.5;
		cosine += below * component.weight * rest * (1 - e);
	}
	raw.push({ kind: 'cosine', w: Math.max(cosine, 1e-3) });
	const total = raw.reduce((sum, s) => sum + s.w, 0);
	return raw.map((s) =>
		s.kind === 'cosine'
			? { kind: 'cosine', p: s.w / total }
			: { kind: 'ggx', p: s.w / total, lobe: s.lobe! },
	);
}

function strategyPdf(strategy: Strategy, wi: Dir, wo: Dir): number {
	if (strategy.kind === 'cosine') return wi[2] > 0 ? wi[2] / Math.PI : 0;
	const lobe = strategy.lobe;
	return ggxVndfReflectionPdf(lobeDir(wi, lobe), lobeDir(wo, lobe), lobeAlpha(lobe));
}

/** The mixture pdf of `ωi` given `ωo` (solid angle). */
export function craftBsdfPdf(bsdf: CraftBsdf, wi: Dir, wo: Dir): number {
	if (wo[2] <= 0) return 0;
	let pdf = 0;
	for (const s of strategies(bsdf, wo)) pdf += s.p * strategyPdf(s, wi, wo);
	return pdf;
}

/**
 * Draw `ωi` for `ωo` from three uniforms. A visible normal that reflects below
 * the horizon returns its (well-defined) pdf with zero weight: the rejected
 * mass is the lobe's own masking loss, not a renormalisation.
 */
export function sampleCraftBsdf(
	bsdf: CraftBsdf,
	wo: Dir,
	u0: number,
	u1: number,
	u2: number,
): CraftBsdfSample | null {
	if (wo[2] <= 0) return null;
	const list = strategies(bsdf, wo);
	let pick = list[list.length - 1]!;
	let acc = 0;
	for (const s of list) {
		acc += s.p;
		if (u0 < acc) {
			pick = s;
			break;
		}
	}
	let wi: Dir;
	if (pick.kind === 'cosine') wi = sampleCosine(u1, u2);
	else {
		const lo = lobeDir(wo, pick.lobe);
		const h = sampleGgxVndf(lo, lobeAlpha(pick.lobe), u1, u2);
		wi = lobeDir(reflect(lo, h), pick.lobe);
	}
	let pdf = 0;
	for (const s of list) pdf += s.p * strategyPdf(s, wi, wo);
	if (wi[2] <= 0 || pdf <= 0) return { wi, pdf, weight: BLACK };
	const f = evaluateCraftBsdf(bsdf, wi, wo);
	return { wi, pdf, weight: [(f[0] * wi[2]) / pdf, (f[1] * wi[2]) / pdf, (f[2] * wi[2]) / pdf] };
}
