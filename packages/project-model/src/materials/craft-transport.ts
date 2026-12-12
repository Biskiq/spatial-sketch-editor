/**
 * C2 · World-space transport at an evaluated `craft-surface/v1` point: the
 * contract between the shading normal (timber's perturbed grain/bevel normal)
 * and the geometric normal, for every reader that scatters light at a point
 * (the CPU qualification, swatch references and future directional transport).
 *
 * - **Visibility is geometric.** A direction with `ω·n_g ≤ 0` is below the
 *   surface: it contributes exactly zero. Sampling never renormalises: a draw
 *   below the geometric surface keeps its mixture pdf and returns zero weight,
 *   so the estimator is `∫_{ω·n_g>0} f ⟨ω·n_s⟩ dω` without bias and the pdf a
 *   reader uses for MIS is the sampler's own (`craftPointPdf`).
 * - **The view is never below the shading normal.** When `ωo·n_g > 0` but
 *   `ωo·n_s < ε`, the shading normal is bent toward `n_g` along their great
 *   circle until `ωo·n_s' ≥ ε` (or to `n_g`), and the tangent is re-projected.
 *   The point stays visible with a finite response instead of a black seam or
 *   a light leak. `ε = SHADING_VIEW_EPSILON`.
 * - **Light below the shading normal is zero.** `ωi·n_g > 0` with `ωi·n_s' ≤ 0`
 *   is a shadowed facet of the perturbation: no contribution, no leak.
 * - The cosine is the shading-frame `⟨ωi·n_s'⟩`, the same one the BSDF's
 *   albedo and sampling weights are measured against.
 */
import { craftBsdfPdf, evaluateCraftBsdf, sampleCraftBsdf, type Rgb } from './craft-bsdf';
import type { CraftEvalResult } from './craft-eval';
import type { Vec3 } from './solid-wood';

/** The smallest `ωo·n_s'` the grazing rule admits. */
export const SHADING_VIEW_EPSILON = 1e-3;

const BLACK: Rgb = [0, 0, 0];

type Frame = { readonly t: Vec3; readonly b: Vec3; readonly n: Vec3 };

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function unit(v: Vec3): Vec3 {
	const len = Math.hypot(v[0], v[1], v[2]);
	return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

/** The shading frame used for `wo`, after the grazing rule. */
export function craftShadingFrame(point: CraftEvalResult, wo: Vec3): Frame {
	const ng = point.geometricNormal;
	let n = point.normal;
	const a = dot(wo, n);
	if (a < SHADING_VIEW_EPSILON) {
		const g = dot(wo, ng);
		// n(t) = (1 − t)n_s + t n_g; at this t the unnormalised dot is ε, so ≥ ε normalised.
		const t = g <= SHADING_VIEW_EPSILON ? 1 : (SHADING_VIEW_EPSILON - a) / (g - a);
		n = unit([(1 - t) * n[0] + t * ng[0], (1 - t) * n[1] + t * ng[1], (1 - t) * n[2] + t * ng[2]]);
	}
	const b = unit(cross(n, point.tangent));
	return { t: unit(cross(b, n)), b, n };
}

function toLocal(frame: Frame, w: Vec3): Vec3 {
	return [dot(w, frame.t), dot(w, frame.b), dot(w, frame.n)];
}

function toWorld(frame: Frame, w: Vec3): Vec3 {
	return [
		w[0] * frame.t[0] + w[1] * frame.b[0] + w[2] * frame.n[0],
		w[0] * frame.t[1] + w[1] * frame.b[1] + w[2] * frame.n[1],
		w[0] * frame.t[2] + w[1] * frame.b[2] + w[2] * frame.n[2],
	];
}

/**
 * `f(ωi, ωo)·⟨ωi·n_s'⟩` for world directions (both pointing away from the
 * surface): the integrand of reflected radiance, zero outside the geometric
 * hemisphere of either direction.
 */
export function craftPointResponse(point: CraftEvalResult, wi: Vec3, wo: Vec3): Rgb {
	const ng = point.geometricNormal;
	if (dot(wi, ng) <= 0 || dot(wo, ng) <= 0) return BLACK;
	const frame = craftShadingFrame(point, wo);
	const li = toLocal(frame, wi);
	if (li[2] <= 0) return BLACK;
	const f = evaluateCraftBsdf(point.bsdf, li, toLocal(frame, wo));
	return [f[0] * li[2], f[1] * li[2], f[2] * li[2]];
}

/** The sampler's solid-angle pdf of world `ωi` given `ωo` (zero only for an invisible view). */
export function craftPointPdf(point: CraftEvalResult, wi: Vec3, wo: Vec3): number {
	if (dot(wo, point.geometricNormal) <= 0) return 0;
	const frame = craftShadingFrame(point, wo);
	return craftBsdfPdf(point.bsdf, toLocal(frame, wi), toLocal(frame, wo));
}

export type CraftPointSample = {
	readonly wi: Vec3;
	readonly pdf: number;
	/** `craftPointResponse / pdf`: zero below the geometric or shading surface, never renormalised. */
	readonly weight: Rgb;
};

/** Draw a world `ωi` for world `ωo` from three uniforms. */
export function sampleCraftPoint(
	point: CraftEvalResult,
	wo: Vec3,
	u0: number,
	u1: number,
	u2: number,
): CraftPointSample | null {
	if (dot(wo, point.geometricNormal) <= 0) return null;
	const frame = craftShadingFrame(point, wo);
	const s = sampleCraftBsdf(point.bsdf, toLocal(frame, wo), u0, u1, u2);
	if (s === null) return null;
	const wi = toWorld(frame, s.wi);
	const visible = dot(wi, point.geometricNormal) > 0;
	return { wi, pdf: s.pdf, weight: visible ? s.weight : BLACK };
}
