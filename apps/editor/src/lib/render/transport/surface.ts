/**
 * G3 · the opaque surface response at a path vertex, in the local shading
 * frame (z = oriented shading normal, on the arrival side).
 *
 * Two lobes, one sample: D1's own admitted Lambert share `ρ` (so the diffuse
 * lobe G3 shades and the closure it reads are the same lobe) plus r187's
 * metallic-roughness specular (GGX, height-correlated Smith, Schlick Fresnel
 * from `f0` to 1) with C2's visible-normal sampler. The lobe is picked by its
 * estimated albedo; `pdf` is the one-sample mixture density, so MIS against
 * next-event uses the density of the whole BSDF.
 */
import {
	ggxAlpha,
	ggxD,
	ggxG2,
	ggxVndfReflectionPdf,
	sampleCosine,
	sampleGgxVndf,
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
};

function schlick(f0: readonly [number, number, number], cos: number): Rgb {
	const w = (1 - Math.min(1, Math.max(0, cos))) ** 5;
	return [f0[0] + (1 - f0[0]) * w, f0[1] + (1 - f0[1]) * w, f0[2] + (1 - f0[2]) * w];
}

export function lobes(shading: SurfaceShading, wo: Dir): SurfaceLobes {
	const spec = luminance(schlick(shading.f0, wo[2]));
	const diff = luminance(shading.rho);
	const total = spec + diff;
	// A lobe with no albedo gets no samples; two live lobes keep a 5 % floor each.
	const specular = diff <= 0 ? 1 : spec <= 0 ? 0 : Math.min(0.95, Math.max(0.05, spec / total));
	return { shading, specular };
}

export function evaluateSurface(lobe: SurfaceLobes, wo: Dir, wi: Dir): { f: Rgb; pdf: number } {
	if (wo[2] <= 0 || wi[2] <= 0) return { f: [0, 0, 0], pdf: 0 };
	const { shading } = lobe;
	const alpha = ggxAlpha(shading.roughness, 0);
	const h0: Dir = [wo[0] + wi[0], wo[1] + wi[1], wo[2] + wi[2]];
	const hl = Math.hypot(h0[0], h0[1], h0[2]);
	const f: Rgb = [shading.rho[0] / Math.PI, shading.rho[1] / Math.PI, shading.rho[2] / Math.PI];
	if (hl > 0) {
		const h: Dir = [h0[0] / hl, h0[1] / hl, h0[2] / hl];
		const F = schlick(shading.f0, wo[0] * h[0] + wo[1] * h[1] + wo[2] * h[2]);
		const s = (ggxD(h, alpha) * ggxG2(wi, wo, alpha)) / (4 * wo[2] * wi[2]);
		for (let c = 0; c < 3; c++) f[c] += F[c]! * s;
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
