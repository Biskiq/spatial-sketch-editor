/**
 * C2 · Physical qualification of the CPU `craft-surface/v1` BSDF against
 * independent references: brute-force hemispherical quadrature (never the
 * sampler or the albedo tables), exact Fresnel, and direct geometric checks.
 *
 * Measured values are logged (`C2-METRIC`) so the qualification README quotes
 * the run rather than an estimate.
 */
import { describe, expect, it } from 'vitest';
import {
	craftBsdfPdf,
	evaluateCraftBsdf,
	sampleCraftBsdf,
	type CraftBsdf,
	type Rgb,
} from '../../src/materials/craft-bsdf';
import {
	charlieD,
	charlieLambda,
	charlieSheen,
	dielectricF0,
	fresnelConductor,
	fresnelDielectric,
	fresnelSchlick,
	ggxAlpha,
	ggxG1,
	ggxG2,
	halfVector,
	reflect,
	sampleGgxVndf,
	type Dir,
} from '../../src/materials/craft-microfacet';
import { ggxLobeAlbedo, sheenAlbedo } from '../../src/materials/craft-albedo';
import { CRAFT_ANISOTROPY_LIMIT, CRAFT_SHEEN_ROUGHNESS_MIN } from '../../src/materials/craft-surface';

const WHITE: Rgb = [1, 1, 1];

function metric(name: string, value: unknown): void {
	console.log(`C2-METRIC ${name} ${JSON.stringify(value)}`);
}

/** Deterministic xorshift for Monte Carlo checks. */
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

/**
 * Long synchronous quadrature starves the vitest worker's RPC on slow runners
 * ("Timeout calling onTaskUpdate"); the long loops yield between rows.
 */
function yieldToWorker(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function dirOf(theta: number, phi: number): Dir {
	return [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
}

/**
 * Independent albedo reference: midpoint quadrature of `f·cos` over the
 * hemisphere in `(cos²θ, φ)` (cosine-weighted area element), refined near the
 * mirror direction by a second, finer grid over a cone so sharp lobes resolve.
 */
function quadratureAlbedo(bsdf: CraftBsdf, wo: Dir, n = 256): Rgb {
	const mirror: Dir = [-wo[0], -wo[1], wo[2]];
	const cone = 0.35;
	const out = [0, 0, 0];
	// Coarse grid outside the cone.
	for (let a = 0; a < n; a += 1) {
		const u = (a + 0.5) / n;
		const sinT = Math.sqrt(u);
		const cosT = Math.sqrt(1 - u);
		for (let b = 0; b < n; b += 1) {
			const phi = ((b + 0.5) / n) * 2 * Math.PI;
			const wi: Dir = [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT];
			if (wi[0] * mirror[0] + wi[1] * mirror[1] + wi[2] * mirror[2] > Math.cos(cone)) continue;
			const f = evaluateCraftBsdf(bsdf, wi, wo);
			for (let c = 0; c < 3; c += 1) out[c]! += (f[c]! * Math.PI) / (n * n);
		}
	}
	// Fine grid inside the cone around the mirror direction, uniform in angle.
	const m = 2 * n;
	const z = mirror;
	const helper: Dir = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
	const xAxis = normalizeD(crossD(helper, z));
	const yAxis = crossD(z, xAxis);
	for (let a = 0; a < m; a += 1) {
		const ang = ((a + 0.5) / m) * cone;
		const cosA = Math.cos(ang);
		const sinA = Math.sin(ang);
		const dOmega = (cone / m) * sinA * ((2 * Math.PI) / m);
		for (let b = 0; b < m; b += 1) {
			const phi = ((b + 0.5) / m) * 2 * Math.PI;
			const wi: Dir = [
				sinA * Math.cos(phi) * xAxis[0] + sinA * Math.sin(phi) * yAxis[0] + cosA * z[0],
				sinA * Math.cos(phi) * xAxis[1] + sinA * Math.sin(phi) * yAxis[1] + cosA * z[1],
				sinA * Math.cos(phi) * xAxis[2] + sinA * Math.sin(phi) * yAxis[2] + cosA * z[2],
			];
			if (wi[2] <= 0) continue;
			const f = evaluateCraftBsdf(bsdf, wi, wo);
			for (let c = 0; c < 3; c += 1) out[c]! += f[c]! * wi[2] * dOmega;
		}
	}
	return [out[0]!, out[1]!, out[2]!];
}

function crossD(a: Dir, b: Dir): Dir {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalizeD(v: Dir): Dir {
	const l = Math.hypot(v[0], v[1], v[2]);
	return [v[0] / l, v[1] / l, v[2] / l];
}

function ceramic(roughness: number, anisotropy: number, diffuse: Rgb = WHITE, eta = 1.5): CraftBsdf {
	return {
		base: [{ kind: 'dielectric', weight: 1, diffuse, eta, lobe: { roughness, anisotropy, swap: false } }],
	};
}

function metal(roughness: number, anisotropy: number, f0: Rgb = WHITE): CraftBsdf {
	return { base: [{ kind: 'conductor', weight: 1, f0, lobe: { roughness, anisotropy, swap: false } }] };
}

function cloth(roughness: number, anisotropy: number): CraftBsdf {
	return {
		base: [
			{ kind: 'dielectric', weight: 0.5, diffuse: WHITE, eta: 1.5, lobe: { roughness, anisotropy, swap: false } },
			{ kind: 'dielectric', weight: 0.4, diffuse: WHITE, eta: 1.5, lobe: { roughness, anisotropy, swap: true } },
			{ kind: 'lambert', weight: 0.1, diffuse: WHITE },
		],
		sheen: { color: [1, 1, 1], roughness: 0.4 },
	};
}

const VIEW_ANGLES = [0, 0.6, 1.2, 1.45, 1.55];

describe('C2 · white furnace (independent quadrature)', { timeout: 60000 }, () => {
	const cases: [string, CraftBsdf, number][] = [
		// [name, bsdf, minimum albedo for a lossless configuration]
		['ceramic r0.2', ceramic(0.2, 0), 0.99],
		['ceramic r0.5 a0.6', ceramic(0.5, 0.6), 0.99],
		['ceramic r0.9', ceramic(0.9, 0), 0.99],
		['metal r0.3', metal(0.3, 0), 0.99],
		['metal r0.3 a0.75', metal(0.3, 0.75), 0.99],
		['metal r1.0', metal(1, 0), 0.99],
		// Layer attenuation is an energy-bounded approximation: no gain, measured loss.
		['coat over ceramic', { ...ceramic(0.4, 0), coat: { weight: 1, roughness: 0.1 } }, 0.85],
		['cloth + sheen', cloth(0.6, 0.6), 0.8],
	];
	for (const [name, bsdf, floor] of cases) {
		it(`${name}: albedo never exceeds incident + 1%`, async () => {
			const rows: number[] = [];
			for (const theta of VIEW_ANGLES) {
				await yieldToWorker();
				for (const phi of [0, 0.7]) {
					const a = quadratureAlbedo(bsdf, dirOf(theta, phi));
					rows.push(Math.max(...a));
					expect(Math.max(...a)).toBeLessThanOrEqual(1.01);
					expect(Math.min(...a)).toBeGreaterThanOrEqual(floor);
				}
			}
			metric(`furnace.${name}`, { min: Math.min(...rows), max: Math.max(...rows) });
		});
	}
});

describe('C2 · reciprocity', () => {
	const bsdfs: [string, CraftBsdf][] = [
		['ceramic', { ...ceramic(0.35, 0.5, [0.7, 0.6, 0.5], 1.6), coat: { weight: 0.8, roughness: 0.1 } }],
		['brass', metal(0.32, 0.75, [0.91, 0.78, 0.42])],
		['cloth', cloth(0.6, 0.6)],
	];
	for (const [name, bsdf] of bsdfs) {
		it(`${name}: f(ωi, ωo) = f(ωo, ωi)`, () => {
			const next = rng(17);
			let worst = 0;
			for (let k = 0; k < 400; k += 1) {
				const a = dirOf(Math.acos(1 - next() * 0.999), next() * 2 * Math.PI);
				const b = dirOf(Math.acos(1 - next() * 0.999), next() * 2 * Math.PI);
				const fab = evaluateCraftBsdf(bsdf, a, b);
				const fba = evaluateCraftBsdf(bsdf, b, a);
				for (let c = 0; c < 3; c += 1) {
					const rel = Math.abs(fab[c]! - fba[c]!) / Math.max(1e-9, Math.abs(fab[c]!));
					worst = Math.max(worst, rel);
				}
			}
			metric(`reciprocity.${name}`, worst);
			expect(worst).toBeLessThan(1e-9);
		});
	}
});

describe('C2 · sampling and pdf consistency', { timeout: 120000 }, () => {
	// [name, bsdf, per-bin pdf quadrature resolution]. A sharp coat lobe near
	// grazing needs a finer reference grid: at 48² the coated metal's θ1.25 bin
	// integral is under-resolved (χ² 813); the same samples give χ² 60.8 at 160²
	// and 60.4 at 200².
	const cases: [string, CraftBsdf, number][] = [
		['coated ceramic', { ...ceramic(0.3, 0.7, [0.6, 0.5, 0.4], 1.5), coat: { weight: 0.7, roughness: 0.25 } }, 48],
		[
			'brass swap',
			{
				base: [
					{ kind: 'conductor', weight: 1, f0: [0.91, 0.78, 0.42], lobe: { roughness: 0.32, anisotropy: 0.75, swap: true } },
				],
			},
			48,
		],
		['textile cloth + sheen', cloth(0.6, 0.6), 48],
		['coated metal', { ...metal(0.35, 0.5, [0.95, 0.64, 0.54]), coat: { weight: 0.8, roughness: 0.1 } }, 160],
	];

	for (const [name, bsdf, sub] of cases) {
		// The per-sample pdf comparison is a consistency check of the sampler's
		// bookkeeping, not evidence of correctness: the histogram and the
		// quadrature albedo below are the independent references.
		it(`${name}: the sampler estimates the quadrature albedo and reports its own mixture pdf`, async () => {
			for (const theta of [0.2, 1.0, 1.4]) {
				const wo = dirOf(theta, 0.4);
				const next = rng(5);
				const n = 60000;
				const mean = [0, 0, 0];
				let rejected = 0;
				for (let k = 0; k < n; k += 1) {
					const s = sampleCraftBsdf(bsdf, wo, next(), next(), next())!;
					if (s.wi[2] <= 0) {
						rejected += 1;
						continue;
					}
					expect(Math.abs(s.pdf - craftBsdfPdf(bsdf, s.wi, wo)) / s.pdf).toBeLessThan(1e-12);
					for (let c = 0; c < 3; c += 1) mean[c]! += s.weight[c]! / n;
				}
				const reference = quadratureAlbedo(bsdf, wo);
				const err = Math.max(...mean.map((m, c) => Math.abs(m - reference[c]!) / reference[c]!));
				metric(`sampling.${name}.theta${theta}`, { err, rejected: rejected / n, reference });
				expect(err).toBeLessThan(0.015);
				await yieldToWorker();
			}
		});

		for (const theta of [0.3, 1.25]) {
			it(`${name} θ${theta}: the sampled direction histogram matches the integrated pdf, and rejected mass is the below-horizon pdf`, async () => {
				const wo = dirOf(theta, 0.3);
				const thetaBins = 8;
				const phiBins = 8;
				const n = 200000;
				const counts = new Float64Array(thetaBins * phiBins);
				let rejected = 0;
				const next = rng(99);
				for (let k = 0; k < n; k += 1) {
					const s = sampleCraftBsdf(bsdf, wo, next(), next(), next())!;
					if (s.wi[2] <= 0) {
						rejected += 1;
						continue;
					}
					const ti = Math.min(thetaBins - 1, Math.floor((1 - s.wi[2]) * thetaBins));
					const phi = (Math.atan2(s.wi[1], s.wi[0]) + 2 * Math.PI) % (2 * Math.PI);
					const pj = Math.min(phiBins - 1, Math.floor((phi / (2 * Math.PI)) * phiBins));
					counts[ti * phiBins + pj]! += 1;
				}
				// Integrate the pdf over each bin (uniform in cosθ ⇒ dω = dcosθ dφ).
				let chi2 = 0;
				let upperMass = 0;
				for (let ti = 0; ti < thetaBins; ti += 1) {
					await yieldToWorker();
					for (let pj = 0; pj < phiBins; pj += 1) {
						let mass = 0;
						for (let a = 0; a < sub; a += 1) {
							const cosT = 1 - (ti + (a + 0.5) / sub) / thetaBins;
							const sinT = Math.sqrt(1 - cosT * cosT);
							for (let b = 0; b < sub; b += 1) {
								const phi = ((pj + (b + 0.5) / sub) / phiBins) * 2 * Math.PI;
								mass += craftBsdfPdf(bsdf, [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT], wo);
							}
						}
						mass *= (1 / thetaBins) * ((2 * Math.PI) / phiBins) / (sub * sub);
						upperMass += mass;
						const expected = mass * n;
						if (expected > 20) chi2 += (counts[ti * phiBins + pj]! - expected) ** 2 / expected;
					}
				}
				metric(`sampling.histogram.${name}.theta${theta}`, {
					chi2,
					bins: thetaBins * phiBins,
					upperMass,
					rejected: rejected / n,
				});
				// 64 bins: χ² well under the 99.9% point (~103) for a correct sampler.
				expect(chi2).toBeLessThan(103);
				expect(Math.abs(1 - upperMass - rejected / n)).toBeLessThan(0.01);
			});
		}
	}
});

describe('C2 · grazing, Fresnel and conductor references', { timeout: 60000 }, () => {
	it('stays finite and non-negative at grazing angles', () => {
		const bsdfs = [ceramic(0.05, 0.9), metal(0.045, 0.9, [0.9, 0.8, 0.4]), cloth(0.3, 0.9)];
		for (const bsdf of bsdfs) {
			for (const mu of [1e-2, 1e-4, 1e-7]) {
				const wo = dirOf(Math.acos(mu), 0.3);
				const wi = dirOf(Math.acos(mu), Math.PI + 0.3);
				const f = evaluateCraftBsdf(bsdf, wi, wo);
				for (const c of f) expect(Number.isFinite(c) && c >= 0).toBe(true);
				const next = rng(3);
				for (let k = 0; k < 200; k += 1) {
					const s = sampleCraftBsdf(bsdf, wo, next(), next(), next());
					if (s === null) continue;
					for (const c of s.weight) expect(Number.isFinite(c) && c >= 0).toBe(true);
					expect(Number.isFinite(s.pdf)).toBe(true);
				}
			}
		}
	});

	it('reproduces analytic F0 and the exact brass conductor within the measured Schlick bound', () => {
		for (const eta of [1.3, 1.5, 2.0]) {
			expect(fresnelDielectric(1, eta)).toBeCloseTo(dielectricF0(eta), 12);
			expect(fresnelDielectric(0, eta)).toBeCloseTo(1, 12);
		}
		// Brass (Cu–Zn) complex index at ~650/550/450 nm; F0 reproduces the specimen.
		const n = [0.444, 0.527, 1.094];
		const k = [3.695, 2.765, 1.829];
		const f0 = n.map((ni, c) => fresnelConductor(1, ni, k[c]!));
		expect(f0[0]).toBeCloseTo(0.887, 2);
		expect(f0[1]).toBeCloseTo(0.789, 2);
		expect(f0[2]).toBeCloseTo(0.434, 2);
		let worst = 0;
		let worstDielectric = 0;
		for (let a = 0; a <= 200; a += 1) {
			const mu = a / 200;
			for (let c = 0; c < 3; c += 1) {
				worst = Math.max(worst, Math.abs(fresnelSchlick(mu, f0[c]!) - fresnelConductor(mu, n[c]!, k[c]!)));
			}
			worstDielectric = Math.max(
				worstDielectric,
				Math.abs(fresnelSchlick(mu, dielectricF0(1.5)) - fresnelDielectric(mu, 1.5)),
			);
		}
		metric('fresnel.schlick-vs-exact', { conductor: worst, dielectric15: worstDielectric });
		expect(worst).toBeLessThan(0.08);
		expect(worstDielectric).toBeLessThan(0.04);
	});

	it('a conductor has no Lambert body and multiple scattering restores rough-metal energy', () => {
		const rough = metal(1, 0, WHITE);
		const wo = dirOf(0.3, 0);
		const single = ggxLobeAlbedo(1, 0, null, wo).e;
		const total = quadratureAlbedo(rough, wo);
		metric('conductor.rough', { singleScatter: single, compensated: total[0] });
		expect(single).toBeLessThan(0.9);
		expect(total[0]).toBeGreaterThan(0.99);
		// Black F0: only the Schlick grazing rim remains; nothing diffuse.
		const black = quadratureAlbedo(metal(0.5, 0, [0, 0, 0]), dirOf(0, 0));
		expect(black[0]).toBeLessThan(0.03);
	});
});

describe('C2 · anisotropy, coat and sheen response', { timeout: 60000 }, () => {
	function lobeWidth(bsdf: CraftBsdf, axis: 0 | 1): number {
		// Spread of f around the normal-incidence mirror along one tangent-plane axis.
		const wo: Dir = [0, 0, 1];
		const peak = evaluateCraftBsdf(bsdf, wo, wo)[1];
		for (let a = 1; a < 400; a += 1) {
			const t = (a / 400) * 1.2;
			const wi: Dir = axis === 0 ? [Math.sin(t), 0, Math.cos(t)] : [0, Math.sin(t), Math.cos(t)];
			if (evaluateCraftBsdf(bsdf, wi, wo)[1] < peak / 2) return t;
		}
		return 1.2;
	}

	it('widens the highlight along the tangent, and a negative sign rotates it by π/2', () => {
		const positive = metal(0.3, 0.75, WHITE);
		const negative: CraftBsdf = {
			base: [{ kind: 'conductor', weight: 1, f0: WHITE, lobe: { roughness: 0.3, anisotropy: 0.75, swap: true } }],
		};
		const iso = metal(0.3, 0, WHITE);
		const px = lobeWidth(positive, 0);
		const py = lobeWidth(positive, 1);
		const nx = lobeWidth(negative, 0);
		const ny = lobeWidth(negative, 1);
		metric('anisotropy.halfwidth', { px, py, nx, ny, iso: lobeWidth(iso, 0) });
		expect(px).toBeGreaterThan(2 * py);
		expect(ny).toBeCloseTo(px, 6);
		expect(nx).toBeCloseTo(py, 6);
		expect(py).toBeCloseTo(lobeWidth(iso, 1), 2);
	});

	it('a coat adds a sharp interface highlight and attenuates the base by its own albedo', () => {
		const base = ceramic(0.6, 0, [0.5, 0.5, 0.5]);
		const coated: CraftBsdf = { ...base, coat: { weight: 1, roughness: 0.05 } };
		const wo = dirOf(0.5, 0);
		const mirror: Dir = [-wo[0], -wo[1], wo[2]];
		const off = dirOf(0.2, 2.0);
		expect(evaluateCraftBsdf(coated, mirror, wo)[0]).toBeGreaterThan(
			20 * evaluateCraftBsdf(base, mirror, wo)[0],
		);
		expect(evaluateCraftBsdf(coated, off, wo)[0]).toBeLessThan(evaluateCraftBsdf(base, off, wo)[0]);
		const albedo = (b: CraftBsdf) => quadratureAlbedo(b, wo)[0];
		metric('coat.albedo', { base: albedo(base), coated: albedo(coated) });
	});

	it('sheen rises toward grazing and carries its tint', () => {
		const sheenOnly: CraftBsdf = {
			base: [{ kind: 'lambert', weight: 1, diffuse: [0, 0, 0] }],
			sheen: { color: [0.8, 0.4, 0.2], roughness: 0.5 },
		};
		const normal = quadratureAlbedo(sheenOnly, dirOf(0, 0));
		const grazing = quadratureAlbedo(sheenOnly, dirOf(1.4, 0));
		metric('sheen.albedo', { normal, grazing });
		expect(grazing[0]).toBeGreaterThan(normal[0]);
		expect(normal[1] / normal[0]).toBeCloseTo(0.5, 6);
		expect(grazing[2] / grazing[0]).toBeCloseTo(0.25, 6);
	});
});

/**
 * The admitted envelope's edges: the roughness floor at full anisotropy
 * (α_y = 0.002, α_x ≈ 0.9), grazing views on the narrow axis, IOR 1.3/2.0,
 * coated conductors and sheen at its minimum roughness. Quadrature cannot
 * resolve these lobes, so each check uses an estimator independent of the
 * albedo tables: VNDF integration of the single-scatter lobe, or the full
 * BSDF's Monte Carlo furnace with a standard-error bound.
 */
describe('C2 · envelope edges', { timeout: 120000 }, () => {
	const FLOOR = 0.045;
	const EDGE_VIEWS: [number, number][] = [
		// [μ = cosθo, φo]: φ near π/2 is the narrow (α_y) axis at a = 0.9.
		[1e-4, Math.PI / 2],
		[0.002, Math.PI / 2],
		[0.005, 1.54],
		[0.01, 1.52],
		[0.02, 1.45],
		[0.05, 1.3],
		[0.2, 0.7],
		[0.6, 0],
	];
	const viewOf = ([mu, phi]: [number, number]): Dir => dirOf(Math.acos(mu), phi);

	/** Single-scatter albedo of one GGX lobe by stratified VNDF integration (no table). */
	function vndfAlbedo(roughness: number, anisotropy: number, eta: number | null, wo: Dir, n = 16384): number {
		const alpha = ggxAlpha(roughness, anisotropy);
		const g1 = ggxG1(wo, alpha);
		const side = Math.round(Math.sqrt(n));
		let sum = 0;
		for (let a = 0; a < side; a += 1) {
			for (let b = 0; b < side; b += 1) {
				const h = sampleGgxVndf(wo, alpha, (a + 0.5) / side, (b + 0.5) / side);
				const wi = reflect(wo, h);
				if (wi[2] <= 0) continue;
				const cosVH = wo[0] * h[0] + wo[1] * h[1] + wo[2] * h[2];
				const fresnel = eta === null ? 1 : fresnelDielectric(cosVH, eta);
				sum += (fresnel * ggxG2(wi, wo, alpha)) / g1;
			}
		}
		return sum / (side * side);
	}

	/** Monte Carlo white furnace of the full BSDF: mean and standard error per channel max. */
	function furnace(bsdf: CraftBsdf, wo: Dir, n = 60000): { mean: number; se: number; negativePdf: number } {
		const next = rng(11);
		let m = 0;
		let m2 = 0;
		let negativePdf = 0;
		for (let k = 0; k < n; k += 1) {
			const s = sampleCraftBsdf(bsdf, wo, next(), next(), next());
			if (s === null) continue;
			if (!(s.pdf >= 0)) negativePdf += 1;
			const w = Math.max(...s.weight);
			m += w;
			m2 += w * w;
		}
		const mean = m / n;
		return { mean, se: Math.sqrt(Math.max(0, m2 / n - mean * mean) / n), negativePdf };
	}

	it('the GGX albedo tables track VNDF integration at the floor and full anisotropy', async () => {
		let worst = 0;
		// Lattice nodes and mid-bin values (0.031, 0.047: the review's floor witnesses).
		for (const roughness of [FLOOR, 0.047, 0.06, 0.1, 0.3]) {
			for (const anisotropy of [0, 0.031, 0.3, 0.75, CRAFT_ANISOTROPY_LIMIT]) {
				await yieldToWorker();
				for (const eta of [null, 1.3, 2.0]) {
					for (const view of EDGE_VIEWS) {
						const wo = viewOf(view);
						const error = ggxLobeAlbedo(roughness, anisotropy, eta, wo).e - vndfAlbedo(roughness, anisotropy, eta, wo);
						worst = Math.max(worst, Math.abs(error));
					}
				}
			}
		}
		metric('albedo-table.edge-error', worst);
		expect(worst).toBeLessThan(0.01);
	});

	it('the Kulla–Conty furnace stays within 1% between anisotropy and roughness nodes at the floor', async () => {
		// Deterministic white-conductor furnace: E_ss(ωo) by VNDF quadrature plus the
		// compensation lobe (1 − E(ωo))·∫(1 − E)μ dω/π / (1 − E_avg), its inflow by log-μ
		// quadrature of the tables. Near the floor 1 − E_avg ≈ 3e-5, so Monte Carlo cannot
		// resolve a 1% error at μ = 0.01; this can. Review witnesses (before the
		// log-aspect anisotropy lattice: 1.0126 and 1.0119) are retained.
		function inflow(roughness: number, anisotropy: number): number {
			const nodes = 160;
			const phis = 32;
			const lo = Math.log(1e-7);
			let sum = 0;
			for (let i = 0; i < nodes; i += 1) {
				const m0 = Math.exp(lo * (1 - i / nodes));
				const m1 = Math.exp(lo * (1 - (i + 1) / nodes));
				const mu = Math.sqrt(m0 * m1);
				let ring = 0;
				for (let j = 0; j < phis; j += 1) {
					ring += 1 - ggxLobeAlbedo(roughness, anisotropy, null, viewOf([mu, (2 * Math.PI * (j + 0.5)) / phis])).e;
				}
				sum += ((m1 * m1 - m0 * m0) * ring) / phis;
			}
			return sum;
		}
		const witnesses: [number, number, number, number][] = [
			[FLOOR, 0.031, 0.01, 0],
			[0.047, 0.031, 0.02, 0],
		];
		const sweep: [number, number, number, number][] = [];
		for (const roughness of [FLOOR, 0.046, 0.049, 0.058]) {
			for (const anisotropy of [0.01, 0.025, 0.04, 0.065, 0.13, 0.3, 0.7]) {
				for (const mu of [1e-3, 0.004, 0.01, 0.02, 0.15]) {
					for (const phi of [0, 0.8, 1.5]) sweep.push([roughness, anisotropy, mu, phi]);
				}
			}
		}
		const inflows = new Map<string, number>();
		let max = 0;
		let min = 2;
		const witnessRows: number[] = [];
		for (const [index, [roughness, anisotropy, mu, phi]] of [...witnesses, ...sweep].entries()) {
			const key = `${roughness}|${anisotropy}`;
			if (!inflows.has(key)) {
				await yieldToWorker();
				inflows.set(key, inflow(roughness, anisotropy));
			}
			const wo = viewOf([mu, phi]);
			const table = ggxLobeAlbedo(roughness, anisotropy, null, wo);
			const value =
				vndfAlbedo(roughness, anisotropy, null, wo, 4096) +
				((1 - table.e) * inflows.get(key)!) / (1 - table.average);
			if (index < witnesses.length) witnessRows.push(value);
			max = Math.max(max, value);
			min = Math.min(min, value);
		}
		metric('furnace-kc.floor-mid-bin', { witnesses: witnessRows, min, max });
		expect(max).toBeLessThanOrEqual(1.01);
		expect(min).toBeGreaterThanOrEqual(0.98);
	});

	const edgeCases: [string, CraftBsdf][] = [
		['metal floor a0.9', metal(FLOOR, CRAFT_ANISOTROPY_LIMIT)],
		['ceramic floor η1.3', ceramic(FLOOR, 0, WHITE, 1.3)],
		['ceramic floor a0.9 η2.0', ceramic(FLOOR, CRAFT_ANISOTROPY_LIMIT, WHITE, 2.0)],
		['coated metal floor a0.9', { ...metal(FLOOR, CRAFT_ANISOTROPY_LIMIT), coat: { weight: 1, roughness: FLOOR } }],
		['coated ceramic a0.9 η2.0', { ...ceramic(0.2, CRAFT_ANISOTROPY_LIMIT, WHITE, 2.0), coat: { weight: 1, roughness: 0.3 } }],
		[
			'cloth, minimum sheen roughness',
			{ ...cloth(0.2, 0.6), sheen: { color: WHITE, roughness: CRAFT_SHEEN_ROUGHNESS_MIN } },
		],
	];
	for (const [name, bsdf] of edgeCases) {
		it(`${name}: Monte Carlo furnace ≤ 1% + 4σ with a nonnegative mixture pdf`, async () => {
			const rows: number[] = [];
			for (const view of EDGE_VIEWS) {
				await yieldToWorker();
				const { mean, se, negativePdf } = furnace(bsdf, viewOf(view));
				rows.push(mean);
				expect(negativePdf).toBe(0);
				expect(mean).toBeLessThanOrEqual(1.01 + 4 * se);
			}
			metric(`furnace-mc.${name}`, { min: Math.min(...rows), max: Math.max(...rows) });
		});
	}

	it('the Charlie Λ is the exact projected-area Λ of its distribution', () => {
		// Independent: μ(1 + Λ) = ∫ D(m)⟨ω·m⟩₊ dm by 2D midpoint quadrature in (θm, φm).
		function exact(mu: number, r: number): number {
			const wo = dirOf(Math.acos(mu), 0);
			const n = 1200;
			let q = 0;
			for (let a = 0; a < n; a += 1) {
				const t = ((a + 0.5) / n) * (Math.PI / 2);
				const st = Math.sin(t);
				const ct = Math.cos(t);
				for (let b = 0; b < n; b += 1) {
					const p = ((b + 0.5) / n) * Math.PI;
					q += 2 * charlieD(ct, r) * Math.max(0, wo[0] * st * Math.cos(p) + wo[2] * ct) * st;
				}
			}
			return (q * (Math.PI / 2) * Math.PI) / (n * n) / mu - 1;
		}
		let worst = 0;
		for (const r of [CRAFT_SHEEN_ROUGHNESS_MIN, 0.2, 0.5, 1]) {
			for (const mu of [0.003, 0.05, 0.3, 0.8]) {
				const reference = exact(mu, r);
				worst = Math.max(worst, Math.abs(charlieLambda(mu, r) - reference) / (1 + reference));
			}
		}
		metric('charlie.lambda-rel-error', worst);
		expect(worst).toBeLessThan(2e-3);
	});

	it('sheen at its minimum roughness is energy-bounded at every view and its table tracks quadrature', () => {
		// Independent half-vector quadrature of D·G₂/(4μiμo)·μi over the hemisphere.
		function quadrature(mu: number, r: number): number {
			const wo = dirOf(Math.acos(mu), 0);
			const n = 900;
			let sum = 0;
			for (let a = 0; a < n; a += 1) {
				const t = ((a + 0.5) / n) * (Math.PI / 2);
				const st = Math.sin(t);
				const ct = Math.cos(t);
				for (let b = 0; b < n; b += 1) {
					const p = ((b + 0.5) / n) * 2 * Math.PI;
					const h = [st * Math.cos(p) + wo[0], st * Math.sin(p) + wo[1], ct + wo[2]];
					sum += charlieSheen(ct, mu, h[2]! / Math.hypot(h[0]!, h[1]!, h[2]!), r) * ct * st;
				}
			}
			return (sum * (Math.PI / 2) * 2 * Math.PI) / (n * n);
		}
		const rows: [number, number, number][] = [];
		for (const mu of [1e-3, 0.01, 0.05, 0.2, 0.6]) {
			const e = quadrature(mu, CRAFT_SHEEN_ROUGHNESS_MIN);
			const table = sheenAlbedo(CRAFT_SHEEN_ROUGHNESS_MIN, dirOf(Math.acos(mu), 0));
			rows.push([mu, e, table]);
			expect(e).toBeLessThanOrEqual(1.01);
			expect(Math.abs(table - e)).toBeLessThan(0.01);
		}
		metric('sheen.min-roughness', rows);
	});

	it('sheen of antiparallel grazing directions (no half vector) evaluates to zero, not a throw', () => {
		const bsdf: CraftBsdf = { ...cloth(0.3, 0), sheen: { color: WHITE, roughness: CRAFT_SHEEN_ROUGHNESS_MIN } };
		// Both directions are above the surface, so evaluation reaches the sheen lobe,
		// whose half vector is undefined (|ωi + ωo| = 2e-13).
		const z = 1e-13;
		const s = Math.sqrt(1 - z * z);
		const wi: Dir = [s, 0, z];
		const wo: Dir = [-s, 0, z];
		expect(halfVector(wi, wo)).toBeNull();
		const f = evaluateCraftBsdf(bsdf, wi, wo);
		for (const c of f) expect(Number.isFinite(c) && c >= 0).toBe(true);
		expect(f.some((c) => c > 0)).toBe(true);
		expect(craftBsdfPdf(bsdf, wi, wo)).toBeGreaterThanOrEqual(0);
	});
});
