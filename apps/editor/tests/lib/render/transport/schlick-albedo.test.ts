/** The reflected-energy tables and the reciprocal diffuse coupling of partial metals. */
import { describe, expect, it } from 'vitest';
import {
	ggxAlpha,
	ggxD,
	ggxG2,
	ggxSchlickAlbedo,
} from '@portfolio/project-model/materials';
import { computeOpaqueDirectionalAlbedo } from '$lib/render/g4/forward-walk-handlers';
import type { SurfaceShading } from '$lib/render/optics/types';
import { evaluateSurface, evaluateSurfaceSplit, lobes } from '$lib/render/transport/surface';

type Dir = readonly [number, number, number];

const direction = (cos: number, phi: number): Dir => {
	const sin = Math.sqrt(1 - cos * cos);
	return [sin * Math.cos(phi), sin * Math.sin(phi), cos];
};

/** Integrate the Schlick lobe over exit directions, with no sampling law or table. */
function reference(roughness: number, mu: number) {
	const alpha = ggxAlpha(roughness, 0);
	const wo = direction(mu, 0);
	const n = 700;
	let white = 0;
	let rise = 0;
	for (let i = 0; i < n; i++) {
		// Half vectors, dense where a narrow lobe has its mass.
		const u = (i + 0.5) / n;
		const tan = alpha.x * Math.tan((Math.PI / 2) * u);
		const cosH = 1 / Math.hypot(1, tan);
		const dTheta =
			((alpha.x * Math.PI) / 2 / Math.cos((Math.PI / 2) * u) ** 2 / (1 + tan * tan)) / n;
		for (let j = 0; j < n; j++) {
			const h = direction(cosH, ((j + 0.5) / n) * 2 * Math.PI);
			const vh = wo[0] * h[0] + wo[1] * h[1] + wo[2] * h[2];
			const wi: Dir = [2 * vh * h[0] - wo[0], 2 * vh * h[1] - wo[1], 2 * vh * h[2] - wo[2]];
			if (vh <= 0 || wi[2] <= 0) continue;
			const f = (ggxD(h, alpha) * ggxG2(wi, wo, alpha)) / (4 * mu * wi[2]);
			const w = f * wi[2] * 4 * vh * Math.sqrt(1 - cosH * cosH) * dTheta * ((2 * Math.PI) / n);
			white += w;
			rise += w * (1 - vh) ** 5;
		}
	}
	return { scale: white - rise, bias: rise };
}

/** The height-correlated Smith return into each exit cosine, azimuth integrated by hand. */
function smithReturn(a: number, mu: number) {
	const n = 4096;
	let sum = 0;
	for (let i = 0; i < n; i++) {
		const v = (i + 0.5) / n;
		const k = (1 - a * a) * (mu + v) ** 2;
		const p = 2 * (1 + mu * v) - k;
		const h = Math.sqrt(p * p - 4 * (1 - mu * mu) * (1 - v * v));
		const root = (x: number) => Math.sqrt(a * a + (1 - a * a) * x * x);
		sum += (a * a * v * (1 + (2 * k) / h + (k * k * p) / h ** 3)) / (mu * root(v) + v * root(mu));
	}
	return sum / n;
}

const metal = (over: Partial<SurfaceShading>): SurfaceShading => ({
	rho: [0.6, 0.45, 0.3],
	f0: [0.06, 0.05, 0.045],
	roughness: 0.5,
	metalness: 0.02,
	emission: [0, 0, 0],
	labels: [],
	...over,
});

describe('the reflected share of a Schlick lobe', () => {
	it.each([0.2, 0.5, 0.92, 1])('matches the integral at roughness %f', (roughness) => {
		for (const mu of [0.1, 0.35, 0.8, 1]) {
			const table = ggxSchlickAlbedo(roughness, 0, direction(mu, 0.4));
			const exact = reference(roughness, mu);
			expect(Math.abs(table.scale - exact.scale)).toBeLessThan(4e-3);
			expect(Math.abs(table.bias - exact.bias)).toBeLessThan(2e-3);
			const white = smithReturn(roughness * roughness, mu);
			expect(Math.abs(exact.scale + exact.bias - white)).toBeLessThan(1e-3);
		}
	});

	it('gives every colour from the same two numbers', () => {
		const wo = direction(0.4, 0);
		const { scale, bias } = ggxSchlickAlbedo(0.5, 0, wo);
		const surface = metal({ metalness: 1, rho: [0, 0, 0], f0: [0.9, 0.5, 0.2] });
		expect(computeOpaqueDirectionalAlbedo(surface, wo, [0, 1, 0]).specularAlbedo).toBeCloseTo(
			0.5 * scale + bias,
			14,
		);
	});
});

describe('a partial metal', () => {
	it('reflects the same between two directions either way round', () => {
		for (const metalness of [0, 0.02, 0.4, 0.9]) {
			const surface = metal({ metalness, rho: [0.6 * (1 - metalness), 0.1 * (1 - metalness), 0] });
			for (const [a, b] of [
				[direction(0.1, 0), direction(0.9, 2)],
				[direction(0.3, 1), direction(0.6, 4)],
			] as const) {
				const there = evaluateSurface(lobes(surface, a), a, b).f;
				const back = evaluateSurface(lobes(surface, b), b, a).f;
				for (let c = 0; c < 3; c++) expect(there[c]).toBeCloseTo(back[c]!, 14);
			}
		}
	});

	it('keeps the directional reflectance it is accounted with', () => {
		const surface = metal({ metalness: 0.3, rho: [0.5, 0.5, 0.5] });
		for (const mu of [0.15, 0.5, 0.95]) {
			const wo = direction(mu, 0);
			const lobe = lobes(surface, wo);
			const n = 256;
			let sum = 0;
			for (let i = 0; i < n; i++)
				for (let j = 0; j < 8; j++) {
					const cos = (i + 0.5) / n;
					const { diffuse } = evaluateSurfaceSplit(lobe, wo, direction(cos, j));
					sum += (diffuse[0] * cos * 2 * Math.PI) / (8 * n);
				}
			const booked = computeOpaqueDirectionalAlbedo(surface, wo, [1, 0, 0]).diffuseAlbedo;
			expect(sum / booked).toBeCloseTo(1, 3);
		}
	});

	it('meets the pure dielectric as its metalness goes to zero', () => {
		const [wo, wi] = [direction(0.2, 0), direction(0.3, 2)];
		const at = (metalness: number) => {
			const surface = metal({ metalness, f0: [0.04, 0.04, 0.04] });
			return evaluateSurfaceSplit(lobes(surface, wo), wo, wi).diffuse[0];
		};
		expect(at(1e-9) / at(0)).toBeCloseTo(1, 7);
	});
});
