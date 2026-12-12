/**
 * C2 · The geometric/shading normal contract of `craft-transport.ts`: geometric
 * rejection with zero contribution and an un-renormalised pdf, unbiased
 * sampling and MIS against an independent quadrature, and the grazing rule.
 */
import { describe, expect, it } from 'vitest';
import type { CraftBsdf } from '../../src/materials/craft-bsdf';
import type { CraftEvalResult } from '../../src/materials/craft-eval';
import {
	SHADING_VIEW_EPSILON,
	craftPointPdf,
	craftPointResponse,
	craftShadingFrame,
	sampleCraftPoint,
} from '../../src/materials/craft-transport';
import type { Vec3 } from '../../src/materials/solid-wood';

function rng(seed: number): () => number {
	let s = seed >>> 0 || 1;
	return () => {
		s ^= s << 13;
		s >>>= 0;
		s ^= s >>> 17;
		s ^= s << 5;
		s >>>= 0;
		return s / 4294967296;
	};
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const TILT = 0.45;
/** A perturbed point: shading normal tilted 0.45 rad toward +x from the geometric +z. */
function point(bsdf: CraftBsdf): CraftEvalResult {
	return {
		geometricNormal: [0, 0, 1],
		normal: [Math.sin(TILT), 0, Math.cos(TILT)],
		tangent: [0, 1, 0],
		bitangent: [-Math.cos(TILT), 0, Math.sin(TILT)],
		anisotropy: 0,
		bsdf,
	};
}

const BSDFS: [string, CraftBsdf][] = [
	[
		'ceramic r0.5 a0.5',
		{ base: [{ kind: 'dielectric', weight: 1, diffuse: [0.6, 0.6, 0.6], eta: 1.5, lobe: { roughness: 0.5, anisotropy: 0.5, swap: false } }] },
	],
	['metal r0.6', { base: [{ kind: 'conductor', weight: 1, f0: [0.9, 0.9, 0.9], lobe: { roughness: 0.6, anisotropy: 0, swap: false } }] }],
];
const VIEWS: Vec3[] = [
	[0, 0, 1],
	[-Math.sin(1.1), 0, Math.cos(1.1)],
	// ωo·n_g = 0.21 but ωo·n_s < 0: the grazing rule applies.
	[-Math.sin(1.36), 0, Math.cos(1.36)],
];

/** Independent: ∫ response dω over the geometric hemisphere by midpoint quadrature in (cos θ, φ). */
function quadrature(p: CraftEvalResult, wo: Vec3, n = 500): number {
	let sum = 0;
	for (let a = 0; a < n; a += 1) {
		const ct = (a + 0.5) / n;
		const st = Math.sqrt(1 - ct * ct);
		for (let b = 0; b < n; b += 1) {
			const phi = ((b + 0.5) / n) * 2 * Math.PI;
			sum += craftPointResponse(p, [st * Math.cos(phi), st * Math.sin(phi), ct], wo)[1];
		}
	}
	return (sum * 2 * Math.PI) / (n * n);
}

describe('C2 · geometric and shading normals', { timeout: 60000 }, () => {
	it('rejects light below the geometric surface, and below the corrected shading normal, with zero', () => {
		const p = point(BSDFS[0]![1]);
		const wo: Vec3 = [0, 0, 1];
		// Above the shading normal, below the geometric surface.
		const under: Vec3 = [Math.cos(0.2), 0, -Math.sin(0.2)];
		expect(dot(under, p.normal)).toBeGreaterThan(0);
		expect(craftPointResponse(p, under, wo)).toEqual([0, 0, 0]);
		// Above the geometric surface, below the shading normal.
		const shadowed: Vec3 = [-Math.cos(0.2), 0, Math.sin(0.2)];
		expect(dot(shadowed, p.normal)).toBeLessThan(0);
		expect(craftPointResponse(p, shadowed, wo)).toEqual([0, 0, 0]);
		// A view below the geometric surface sees nothing.
		expect(sampleCraftPoint(p, under, 0.5, 0.5, 0.5)).toBeNull();
		expect(craftPointPdf(p, wo, under)).toBe(0);
	});

	it('bends the shading normal for a view below it but above the geometric surface', () => {
		const p = point(BSDFS[0]![1]);
		const wo = VIEWS[2]!;
		expect(dot(wo, p.normal)).toBeLessThan(0);
		const frame = craftShadingFrame(p, wo);
		expect(dot(wo, frame.n)).toBeGreaterThanOrEqual(SHADING_VIEW_EPSILON * (1 - 1e-9));
		expect(Math.abs(dot(frame.t, frame.n))).toBeLessThan(1e-12);
		// A view comfortably above the shading normal keeps it unchanged.
		expect(craftShadingFrame(p, [0, 0, 1]).n).toEqual(p.normal);
		const albedo = quadrature(p, wo, 200);
		expect(Number.isFinite(albedo) && albedo > 0.05).toBe(true);
	});

	for (const [name, bsdf] of BSDFS) {
		it(`${name}: sampling is unbiased, never renormalised, and MIS-consistent with the quadrature`, async () => {
			const p = point(bsdf);
			for (const wo of VIEWS) {
				// Yield between views so the vitest worker's RPC heartbeat runs.
				await new Promise((resolve) => setTimeout(resolve, 0));
				const reference = quadrature(p, wo);
				const next = rng(5);
				const n = 120000;
				let m = 0;
				let m2 = 0;
				let mis = 0;
				let mis2 = 0;
				let rejected = 0;
				const uniformPdf = 1 / (2 * Math.PI);
				for (let k = 0; k < n; k += 1) {
					// Strategy 1: the BSDF sampler.
					const s = sampleCraftPoint(p, wo, next(), next(), next())!;
					expect(s.pdf).toBeCloseTo(craftPointPdf(p, s.wi, wo), 9);
					if (dot(s.wi, p.geometricNormal) <= 0) {
						rejected += 1;
						expect(s.weight).toEqual([0, 0, 0]);
					}
					m += s.weight[1];
					m2 += s.weight[1] ** 2;
					// Strategy 2: uniform over the geometric hemisphere; balance heuristic.
					const ct = next();
					const st = Math.sqrt(1 - ct * ct);
					const phi = 2 * Math.PI * next();
					const wu: Vec3 = [st * Math.cos(phi), st * Math.sin(phi), ct];
					const fu = craftPointResponse(p, wu, wo)[1];
					const fs = s.pdf > 0 ? s.weight[1] * s.pdf : 0;
					const est =
						(s.pdf > 0 ? fs / (s.pdf + uniformPdf) : 0) +
						fu / (craftPointPdf(p, wu, wo) + uniformPdf);
					mis += est;
					mis2 += est * est;
				}
				const mean = m / n;
				const se = Math.sqrt((m2 / n - mean * mean) / n);
				const misMean = mis / n;
				const misSe = Math.sqrt((mis2 / n - misMean * misMean) / n);
				console.log(
					`C2-METRIC transport.${name} ${JSON.stringify({ wo, reference, mean, se, misMean, misSe, rejected: rejected / n })}`,
				);
				// 4σ plus the quadrature's own 0.3% resolution.
				expect(Math.abs(mean - reference)).toBeLessThan(4 * se + 0.003 * reference + 1e-4);
				expect(Math.abs(misMean - reference)).toBeLessThan(4 * misSe + 0.003 * reference + 1e-4);
			}
		});
	}
});
