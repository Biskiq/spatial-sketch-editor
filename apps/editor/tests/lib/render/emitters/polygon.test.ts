/**
 * G1 exact unblocked diffuse rectangle: the horizon-clipped edge integral
 * against independent area quadrature (transfer-evidence.md).
 */
import { describe, expect, it } from 'vitest';
import { polygonFormFactor, rectCorners } from '$lib/render/emitters/polygon';
import { emitterNormal, type RectEmitter, type Vec3 } from '$lib/render/emitters/sampling';

/** Independent midpoint area quadrature of F = ∫ cos_r cos_l / (π r²) dA over the rectangle. */
function areaQuadrature(rect: RectEmitter, p: Vec3, n: Vec3, cells: number): number {
	const nl = emitterNormal(rect);
	const du = Math.hypot(...rect.u) * 2;
	const dv = Math.hypot(...rect.v) * 2;
	const dA = (du * dv) / (cells * cells);
	let sum = 0;
	for (let i = 0; i < cells; i++) {
		for (let j = 0; j < cells; j++) {
			const a = ((i + 0.5) / cells) * 2 - 1;
			const b = ((j + 0.5) / cells) * 2 - 1;
			const q = [0, 1, 2].map((k) => rect.center[k]! + a * rect.u[k]! + b * rect.v[k]! - p[k]!);
			const r2 = q[0]! ** 2 + q[1]! ** 2 + q[2]! ** 2;
			const r = Math.sqrt(r2);
			const cosR = (q[0]! * n[0] + q[1]! * n[1] + q[2]! * n[2]) / r;
			const cosL = -(q[0]! * nl[0] + q[1]! * nl[1] + q[2]! * nl[2]) / r;
			if (cosR > 0 && cosL > 0) sum += (cosR * cosL * dA) / (Math.PI * r2);
		}
	}
	return sum;
}

const square: RectEmitter = { kind: 'rect', center: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0] };
// u × v = (1,0,0) × (0,−1,0) = (0,0,−1): emits toward −z, as in the evidence specimen.

const ff = (rect: RectEmitter, p: Vec3, n: Vec3) =>
	polygonFormFactor(p, n, rectCorners(rect), emitterNormal(rect));

describe('horizon-clipped Lambert rectangle', () => {
	it('reproduces the transfer-evidence horizon-cut specimen', () => {
		// Receiver at the origin, n = +x, unit-radiance square x,y ∈ [−1,1] at z = 1.
		const e = Math.PI * ff(square, [0, 0, 0], [1, 0, 0]);
		expect(e).toBeCloseTo(0.350188288, 8);
		// The independent grid (1024² over the clipped half, as reported there) agrees.
		expect(Math.abs(Math.PI * areaQuadrature(square, [0, 0, 0], [1, 0, 0], 2048) - e)).toBeLessThan(
			2e-7,
		);
	});

	it('matches the closed-form on-axis square and the full-hemisphere limit', () => {
		// On axis below a square of half-side a at height h: F = (2/π)[ x/√(1+x²) atan(x/√(1+x²)) ]·2
		// with x = a/h (parallel, coaxial square; Howell C-11 form).
		const x = 1;
		const s = Math.sqrt(1 + x * x);
		const exact = (2 / Math.PI) * 2 * (x / s) * Math.atan(x / s);
		expect(ff(square, [0, 0, 0], [0, 0, 1])).toBeCloseTo(exact, 12);
		const huge: RectEmitter = { ...square, u: [1e6, 0, 0], v: [0, -1e6, 0] };
		expect(ff(huge, [0, 0, 0], [0, 0, 1])).toBeCloseTo(1, 10);
	});

	it.each([
		['full, facing', [0.3, -0.2, 0], [0, 0, 1]],
		['tilted', [0.3, -0.2, 0.2], [0.6, 0, 0.8]],
		['clipped by the horizon', [1.5, 0.4, 0.5], [-1, 0, 0]],
		['nearly vanishing behind the horizon', [0, 0, 0], [0, 0.9999, -0.01414]],
	] as const)('agrees with independent area quadrature: %s', (_, p, n) => {
		const analytic = ff(square, p as Vec3, n as Vec3);
		const quadrature = areaQuadrature(square, p as Vec3, n as Vec3, 768);
		expect(Math.abs(analytic - quadrature)).toBeLessThan(2e-5 * Math.max(1, analytic) + 1e-7);
	});

	it('rejects the back face and is independent of the receiver-side winding order', () => {
		expect(ff(square, [0, 0, 2], [0, 0, -1])).toBe(0);
		const corners = rectCorners(square);
		const forward = polygonFormFactor([0.2, 0.1, 0], [0, 0, 1], corners, [0, 0, -1]);
		const reversed = polygonFormFactor([0.2, 0.1, 0], [0, 0, 1], [...corners].reverse(), [0, 0, -1]);
		expect(reversed).toBeCloseTo(forward, 15);
	});

	it('takes the one-sided limit at contact explicitly', () => {
		// On the emitting plane, inside the outline, facing it: the source fills the hemisphere.
		expect(ff(square, [0.2, 0.1, 1], [0, 0, 1])).toBeCloseTo(1, 14);
		// Tilted 90°: half the cosine-weighted hemisphere.
		expect(ff(square, [0.2, 0.1, 1], [1, 0, 0])).toBeCloseTo(0.5, 14);
		// On an edge: half the interior limit; at a corner: a quarter; outside: nothing.
		expect(ff(square, [1, 0.1, 1], [0, 0, 1])).toBeCloseTo(0.5, 14);
		expect(ff(square, [1, 1, 1], [0, 0, 1])).toBeCloseTo(0.25, 14);
		expect(ff(square, [3, 0, 1], [0, 0, 1])).toBeCloseTo(0, 14);
		// And the analytic value approaches the limit continuously from the front.
		expect(ff(square, [0.2, 0.1, 1 - 1e-7], [0, 0, 1])).toBeCloseTo(1, 6);
	});

	it('conserves far-field flux: a receiver sphere around the source collects Φ = π L A', () => {
		// Total flux through a large enclosing hemisphere of receivers facing the source.
		const R = 200;
		const n = 400;
		let flux = 0;
		for (let i = 0; i < n; i++) {
			const cosT = (i + 0.5) / n;
			const sinT = Math.sqrt(1 - cosT * cosT);
			for (let j = 0; j < 2 * n; j++) {
				const phi = ((j + 0.5) / (2 * n)) * 2 * Math.PI;
				const dir: Vec3 = [sinT * Math.cos(phi), sinT * Math.sin(phi), -cosT];
				const p: Vec3 = [dir[0] * R, dir[1] * R, 1 + dir[2] * R];
				const normal: Vec3 = [-dir[0], -dir[1], -dir[2]];
				const dOmega = (1 / n) * (Math.PI / n);
				flux += Math.PI * ff(square, p, normal) * R * R * dOmega;
			}
		}
		expect(Math.abs(flux - Math.PI * 4) / (Math.PI * 4)).toBeLessThan(1e-3);
	});
});
