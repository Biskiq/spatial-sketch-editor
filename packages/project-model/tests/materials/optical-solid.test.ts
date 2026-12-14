/**
 * T2 G3 — `optical-solid/v1` grammar and its rough dielectric interface.
 *
 * Every oracle here is independent of the module under test: closed-form
 * Fresnel/Snell values, an explicit sphere quadrature for normalization, and
 * the generalized reciprocity of a radiance BTDF.
 */
import { describe, expect, it } from 'vitest';
import {
	absorptionCoefficients,
	beerTransmittance,
	dielectricPdf,
	evaluateDielectric,
	fresnelDielectricSided,
	refract,
	refractiveIndex,
	sampleDielectric,
	type DielectricInterface,
} from '../../src/materials/dielectric';
import { readRecipe } from '../../src/materials';
import { RESOURCE_UNIT_FORMAT_VERSION, validateResourcePayload } from '../../src/units';

type V = readonly [number, number, number];
const dir = (theta: number, phi: number): V => [
	Math.sin(theta) * Math.cos(phi),
	Math.sin(theta) * Math.sin(phi),
	Math.cos(theta),
];

/** A deterministic low-discrepancy (R2-style) triple. */
function* triples(count: number) {
	const g = 1.2207440846057596;
	const a = [1 / g, 1 / (g * g), 1 / (g * g * g)];
	for (let i = 0; i < count; i += 1)
		yield [(0.5 + a[0]! * i) % 1, (0.5 + a[1]! * i) % 1, (0.5 + a[2]! * i) % 1] as const;
}

/** Midpoint sphere quadrature in (cos θ, φ) with exact solid-angle weights. */
function sphereIntegral(fn: (w: V) => number, rows = 1200, cols = 600): number {
	let sum = 0;
	const dz = 2 / rows;
	const dphi = (2 * Math.PI) / cols;
	for (let i = 0; i < rows; i += 1) {
		const z = -1 + (i + 0.5) * dz;
		const s = Math.sqrt(Math.max(0, 1 - z * z));
		for (let j = 0; j < cols; j += 1) {
			const phi = (j + 0.5) * dphi;
			sum += fn([s * Math.cos(phi), s * Math.sin(phi), z]);
		}
	}
	return sum * dz * dphi;
}

const valid = {
	profile: 'optical-solid/v1',
	transmittance: [0.9, 0.8, 0.7],
	distance: 0.1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
};

describe('optical-solid/v1 grammar', () => {
	it('reads a complete constant and a bounded Cauchy recipe', () => {
		const constant = readRecipe(valid);
		expect(constant.success).toBe(true);
		const cauchy = readRecipe({
			...valid,
			refraction: { kind: 'cauchy', a: 1.5, b: 0.0042, unit: 'micrometre' },
		});
		expect(cauchy.success).toBe(true);
		if (cauchy.success && cauchy.recipe.profile === 'optical-solid/v1')
			expect(cauchy.recipe.refraction).toEqual({
				kind: 'cauchy',
				a: 1.5,
				b: 0.0042,
				unit: 'micrometre',
			});
	});

	it('refuses an index, unit, distance or transmittance outside the grammar', () => {
		const refusals = [
			{ ...valid, refraction: { kind: 'constant', ior: 2.6 } },
			{ ...valid, refraction: { kind: 'constant', ior: 0.9 } },
			{ ...valid, refraction: { kind: 'cauchy', a: 1.5, b: 0.004, unit: 'nanometre' } },
			// n(380 nm) = 2.45 + 0.01/0.1444 > 2.5
			{ ...valid, refraction: { kind: 'cauchy', a: 2.45, b: 0.01, unit: 'micrometre' } },
			{ ...valid, refraction: { kind: 'cauchy', a: 1.5, b: 0.2, unit: 'micrometre' } },
			{ ...valid, distance: 0 },
			{ ...valid, distance: -1 },
			{ ...valid, transmittance: [0.5, 0.5] },
			{ ...valid, transmittance: [0.5, 0.5, 1.2] },
			{ ...valid, roughness: 1.5 },
			{ ...valid, color: '#ffffff' },
		];
		for (const recipe of refusals) expect(readRecipe(recipe).success, JSON.stringify(recipe)).toBe(false);
	});

	it('refuses the previous Resources payload version', () => {
		expect(RESOURCE_UNIT_FORMAT_VERSION).toBe(12);
		const old = validateResourcePayload({ formatVersion: 11, resources: [] });
		expect(old.success).toBe(false);
		if (!old.success) expect(old.issues[0]?.code).toBe('unsupported_format_version');
	});

	it('derives σa = −ln(T)/d with a zero band opaque', () => {
		const sigma = absorptionCoefficients({ transmittance: [0.5, 1, 0], distance: 0.2 });
		expect(sigma[0]).toBeCloseTo(Math.log(2) / 0.2, 12);
		expect(sigma[1]).toBe(0);
		expect(sigma[2]).toBe(Number.POSITIVE_INFINITY);
		// Absorption is exactly exponential in the measured path length.
		expect(beerTransmittance(sigma[0], 0.2)).toBeCloseTo(0.5, 12);
		expect(beerTransmittance(sigma[0], 0.6)).toBeCloseTo(0.125, 12);
		expect(beerTransmittance(sigma[2], 1e-6)).toBe(0);
		expect(beerTransmittance(sigma[2], 0)).toBe(1);
	});

	it('orders a normal-dispersion Cauchy index blue above red', () => {
		const law = { kind: 'cauchy', a: 1.5046, b: 0.0042, unit: 'micrometre' } as const;
		expect(refractiveIndex(law, 0.45)).toBeGreaterThan(refractiveIndex(law, 0.55));
		expect(refractiveIndex(law, 0.55)).toBeGreaterThan(refractiveIndex(law, 0.65));
		expect(refractiveIndex(law, 0.5893)).toBeCloseTo(1.5046 + 0.0042 / 0.5893 ** 2, 12);
	});
});

describe('dielectric interface: closed-form references', () => {
	it('normal-incidence reflectance is ((n−1)/(n+1))² from either side', () => {
		for (const n of [1.33, 1.5, 2.4]) {
			const expected = ((n - 1) / (n + 1)) ** 2;
			expect(fresnelDielectricSided(1, n)).toBeCloseTo(expected, 12);
			expect(fresnelDielectricSided(-1, n)).toBeCloseTo(expected, 12);
		}
	});

	it('Snell holds and the critical angle is asin(1/n)', () => {
		const eta = 1.5;
		for (const theta of [0.1, 0.4, 0.8, 1.2, 1.5]) {
			const wo = dir(theta, 0.3);
			const out = refract(wo, [0, 0, 1], eta)!;
			const sinT = Math.hypot(out.wi[0], out.wi[1]);
			expect(Math.sin(theta)).toBeCloseTo(eta * sinT, 12);
			expect(out.wi[2]).toBeLessThan(0);
			// Reversibility: refracting back returns the incident direction.
			const back = refract(out.wi, [0, 0, 1], eta)!;
			for (let k = 0; k < 3; k += 1) expect(back.wi[k]).toBeCloseTo(wo[k]!, 12);
		}
		const critical = Math.asin(1 / eta);
		const inside = (theta: number): V => {
			const w = dir(theta, 0.7);
			return [w[0], w[1], -w[2]];
		};
		expect(refract(inside(critical - 1e-6), [0, 0, 1], eta)).not.toBeNull();
		expect(refract(inside(critical + 1e-6), [0, 0, 1], eta)).toBeNull();
		expect(fresnelDielectricSided(-Math.cos(critical + 1e-6), eta)).toBe(1);
	});

	it('a smooth interface splits R and T exactly, with T scaled by 1/η² in radiance mode', () => {
		const surface: DielectricInterface = { eta: 1.5, roughness: 0 };
		const wo = dir(0.6, 1.1);
		const R = fresnelDielectricSided(wo[2], 1.5);
		const reflected = sampleDielectric(surface, wo, R * 0.5, 0.3, 0.3)!;
		expect(reflected.event).toBe('reflection');
		expect(reflected.delta).toBe(true);
		expect(reflected.pdf).toBeCloseTo(R, 12);
		expect((reflected.f * Math.abs(reflected.wi[2])) / reflected.pdf).toBeCloseTo(1, 12);
		const transmitted = sampleDielectric(surface, wo, R + (1 - R) * 0.5, 0.3, 0.3)!;
		expect(transmitted.event).toBe('transmission');
		expect(transmitted.pdf).toBeCloseTo(1 - R, 12);
		expect((transmitted.f * Math.abs(transmitted.wi[2])) / transmitted.pdf).toBeCloseTo(
			1 / 1.5 ** 2,
			12,
		);
		const importance = sampleDielectric(surface, wo, R + (1 - R) * 0.5, 0.3, 0.3, 'importance')!;
		expect((importance.f * Math.abs(importance.wi[2])) / importance.pdf).toBeCloseTo(1, 12);
		// Delta pairs never evaluate as explicit directions.
		expect(evaluateDielectric(surface, wo, reflected.wi)).toBe(0);
		expect(dielectricPdf(surface, wo, reflected.wi)).toBe(0);
	});

	it('total internal reflection gives the surviving reflection all probability', () => {
		const surface: DielectricInterface = { eta: 1.5, roughness: 0 };
		const w = dir(1.0, 0.2);
		const inside: V = [w[0], w[1], -w[2]];
		for (const uc of [0, 0.5, 0.999]) {
			const sample = sampleDielectric(surface, inside, uc, 0.5, 0.5)!;
			expect(sample.event).toBe('reflection');
			expect(sample.pdf).toBe(1);
		}
	});

	it('a matched index is a straight-through delta', () => {
		const sample = sampleDielectric({ eta: 1, roughness: 0.5 }, dir(0.7, 0.4), 0.1, 0.2, 0.3)!;
		expect(sample.delta).toBe(true);
		expect(sample.event).toBe('transmission');
		const wo = dir(0.7, 0.4);
		for (let k = 0; k < 3; k += 1) expect(sample.wi[k]).toBeCloseTo(-wo[k]!, 15);
	});
});

describe('rough dielectric: paired sample/eval/pdf', () => {
	const cases: { name: string; surface: DielectricInterface; wo: V }[] = [
		{ name: 'air→glass r0.4', surface: { eta: 1.5, roughness: 0.4 }, wo: dir(0.5, 0.2) },
		{ name: 'air→glass grazing r0.6', surface: { eta: 1.5, roughness: 0.6 }, wo: dir(1.3, 2.0) },
		{
			name: 'glass→air r0.5',
			surface: { eta: 1.5, roughness: 0.5 },
			wo: (() => {
				const w = dir(0.4, 1.0);
				return [w[0], w[1], -w[2]] as V;
			})(),
		},
		{
			name: 'glass→air beyond critical r0.5',
			surface: { eta: 1.5, roughness: 0.5 },
			wo: (() => {
				const w = dir(1.0, 1.0);
				return [w[0], w[1], -w[2]] as V;
			})(),
		},
	];

	for (const { name, surface, wo } of cases) {
		it(`${name}: sampled f and pdf match evaluate and pdf`, () => {
			let checked = 0;
			for (const [uc, u1, u2] of triples(4000)) {
				const sample = sampleDielectric(surface, wo, uc, u1, u2);
				if (sample === null) continue;
				const pdf = dielectricPdf(surface, wo, sample.wi);
				const f = evaluateDielectric(surface, wo, sample.wi);
				expect(pdf / sample.pdf).toBeCloseTo(1, 6);
				expect(f / sample.f).toBeCloseTo(1, 6);
				checked += 1;
			}
			expect(checked).toBeGreaterThan(3000);
		});

		it(`${name}: the pdf integrates to the accepted sample mass`, () => {
			// Quadrature of the closed-form pdf over the sphere must equal the
			// fraction of samples that were not discarded (below-surface
			// reflection or microfacet refraction to the same side).
			const integral = sphereIntegral((wi) => dielectricPdf(surface, wo, wi));
			let accepted = 0;
			const total = 40000;
			for (const [uc, u1, u2] of triples(total))
				if (sampleDielectric(surface, wo, uc, u1, u2) !== null) accepted += 1;
			expect(integral).toBeLessThanOrEqual(1.002);
			expect(Math.abs(integral - accepted / total)).toBeLessThan(0.01);
		});

		it(`${name}: importance-mode albedo is at most one and matches quadrature`, () => {
			const quadrature = sphereIntegral(
				(wi) => evaluateDielectric(surface, wo, wi, 'importance') * Math.abs(wi[2]),
			);
			let estimate = 0;
			const total = 40000;
			for (const [uc, u1, u2] of triples(total)) {
				const sample = sampleDielectric(surface, wo, uc, u1, u2, 'importance');
				if (sample !== null) estimate += (sample.f * Math.abs(sample.wi[2])) / sample.pdf;
			}
			estimate /= total;
			expect(quadrature).toBeLessThanOrEqual(1.002);
			expect(Math.abs(estimate - quadrature)).toBeLessThan(0.01);
		});
	}

	it('the radiance BTDF obeys generalized reciprocity f(o,i)/n_o² = f(i,o)/n_i²', () => {
		const surface: DielectricInterface = { eta: 1.5, roughness: 0.5 };
		const nTop = 1;
		const nBottom = 1.5;
		for (const [a, b] of [
			[0.3, 0.4],
			[0.8, 0.5],
			[1.1, 0.6],
		] as const) {
			const wo = dir(a, 0.1);
			const below = dir(b, 0.1 + Math.PI + 0.3);
			const wi: V = [below[0], below[1], -below[2]];
			const forward = evaluateDielectric(surface, wo, wi);
			const reverse = evaluateDielectric(surface, wi, wo);
			expect(forward).toBeGreaterThan(0);
			expect(forward / nTop ** 2 / (reverse / nBottom ** 2)).toBeCloseTo(1, 10);
		}
	});
});
