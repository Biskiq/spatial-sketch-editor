/**
 * G1 shared finite-disc and emitter sampler: the contract E3 and G4 consume.
 * Every density here is checked against an independent integral, never against
 * the sampler's own pdf function.
 */
import { describe, expect, it } from 'vitest';
import {
	coneDirection,
	coneSolidAngle,
	emitterArea,
	emitterIssue,
	emitterNormal,
	emitterPdf,
	intersectEmitter,
	powerHeuristic,
	rectFromFrame,
	sampleEmitter,
	selectEmitter,
	selectionProbability,
	tangentFrame,
	type ConeEmitter,
	type DiscEmitter,
	type RectEmitter,
	type Vec3,
} from '$lib/render/emitters/sampling';

/** Deterministic 2D Halton points (bases 2, 3). */
function halton(i: number, base: number): number {
	let f = 1;
	let r = 0;
	for (let k = i + 1; k > 0; k = Math.floor(k / base)) {
		f /= base;
		r += f * (k % base);
	}
	return r;
}
const points = (n: number) => Array.from({ length: n }, (_, i) => [halton(i, 2), halton(i, 3)]);

const rect: RectEmitter = { kind: 'rect', center: [0, 2, 0], u: [0.5, 0, 0], v: [0, 0, 0.25] };
// u × v = (0.5,0,0) × (0,0,0.25) = (0, −0.125, 0): emits downward.
const disc: DiscEmitter = { kind: 'disc', center: [0.3, 1.5, -0.2], normal: [0, -1, 0], radius: 0.2 };

describe('finite emitters', () => {
	it('states the emitting face once: u × v, and a reversed winding flips it', () => {
		expect(emitterNormal(rect)).toEqual([0, -1, 0]);
		const reversed: RectEmitter = { ...rect, u: rect.v, v: rect.u };
		expect(emitterNormal(reversed)).toEqual([0, 1, 0]);
		// The original lights a receiver below it; the reversed winding does not.
		expect(sampleEmitter(rect, [0, 0, 0], 0.3, 0.7)).not.toBeNull();
		expect(sampleEmitter(reversed, [0, 0, 0], 0.3, 0.7)).toBeNull();
		expect(sampleEmitter(reversed, [0, 4, 0], 0.3, 0.7)).not.toBeNull();
	});

	it('builds a light-frame rectangle that emits toward local −Z', () => {
		const r = rectFromFrame([0, 0, 0], [1, 0, 0], [0, 1, 0], 2, 1);
		expect(emitterNormal(r)).toEqual([0, 0, -1]);
		expect(emitterArea(r)).toBeCloseTo(2, 14);
	});

	it.each([
		['rect', rect],
		['disc', disc],
	] as const)('the %s area density integrates the subtended solid angle', (_, emitter) => {
		// E[1/pω] over area samples equals the subtended solid angle Ω; compare with
		// an independent direction-space quadrature using intersectEmitter only.
		const receiver: Vec3 = [0.1, 0, 0.05];
		let fromSamples = 0;
		const samples = points(20_000);
		for (const [u1, u2] of samples) {
			const s = sampleEmitter(emitter, receiver, u1!, u2!)!;
			fromSamples += 1 / s.pdfSolidAngle;
		}
		fromSamples /= samples.length;
		let fromDirections = 0;
		const n = 600;
		for (let i = 0; i < n; i++) {
			const cosT = (i + 0.5) / n; // upper hemisphere, uniform in cos θ
			const sinT = Math.sqrt(1 - cosT * cosT);
			for (let j = 0; j < 2 * n; j++) {
				const phi = ((j + 0.5) / (2 * n)) * 2 * Math.PI;
				const d: Vec3 = [sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)];
				if (intersectEmitter(emitter, receiver, d)) fromDirections += (1 / n) * (Math.PI / n);
			}
		}
		expect(Math.abs(fromSamples - fromDirections) / fromDirections).toBeLessThan(5e-3);
	});

	it.each([
		['rect', rect],
		['disc', disc],
	] as const)('the %s reverse light-hit density equals the forward one', (_, emitter) => {
		const receiver: Vec3 = [-0.2, 0.1, 0.3];
		for (const [u1, u2] of points(64)) {
			const s = sampleEmitter(emitter, receiver, u1!, u2!)!;
			const reverse = emitterPdf(emitter, receiver, s.direction);
			expect(Math.abs(reverse - s.pdfSolidAngle) / s.pdfSolidAngle).toBeLessThan(1e-9);
		}
		// A direction that misses, and the back face, have zero density.
		expect(emitterPdf(emitter, receiver, [0, -1, 0])).toBe(0);
		expect(emitterPdf(emitter, [0, 5, 0], [0, -1, 0])).toBe(0);
	});

	it('reaches the analytic point limit as the rectangle shrinks', () => {
		// Irradiance on a normal-facing card from a Lambert square of radiance L:
		// E = mean(L A cos_r cos_l / r²) → I/d² with I = L A on axis.
		const receiver: Vec3 = [0, 0, 0];
		const d = 2;
		for (const half of [0.2, 0.02, 0.002]) {
			const r: RectEmitter = { kind: 'rect', center: [0, d, 0], u: [half, 0, 0], v: [0, 0, half] };
			const area = emitterArea(r);
			let e = 0;
			const n = 4096;
			for (const [u1, u2] of points(n)) {
				const s = sampleEmitter(r, receiver, u1!, u2!)!;
				e += (s.direction[1] * s.cosLight) / (s.distance * s.distance) / s.pdfArea;
			}
			e /= n;
			const point = area / (d * d);
			const relative = Math.abs(e - point) / point;
			// Off-axis falloff error is O((half/d)²).
			expect(relative).toBeLessThan(3 * (half / d) ** 2 + 1e-12);
		}
		const zero = sampleEmitter({ kind: 'point', position: [0, d, 0] }, receiver, 0.5, 0.5)!;
		expect(zero.delta).toBe(true);
		expect(zero.distance).toBe(d);
	});

	it('refuses degenerate and non-orthogonal shapes', () => {
		expect(emitterIssue(rect)).toBeNull();
		expect(emitterIssue({ ...rect, v: [0.1, 0, 0.25] })).toBe('non-orthogonal-rectangle');
		expect(emitterIssue({ ...rect, u: [0, 0, 0] })).toBe('degenerate-rectangle');
		expect(emitterIssue({ ...disc, radius: 0 })).toBe('degenerate-disc');
		expect(emitterIssue({ ...disc, normal: [0, -2, 0] })).toBe('non-unit-normal');
	});
});

describe('distant discs (Sun and Moon)', () => {
	const sun: ConeEmitter = {
		kind: 'cone',
		direction: [0, Math.SQRT1_2, Math.SQRT1_2],
		angularRadius: (0.2666 * Math.PI) / 180,
	};

	it('keeps the solar cap solid angle to full precision', () => {
		const alpha = sun.angularRadius;
		const naive = 2 * Math.PI * (1 - Math.cos(alpha));
		expect(coneSolidAngle(alpha)).toBeCloseTo(naive, 14);
		// Small-angle series π α² (1 − α²/12 + α⁴/360), truncation O(α⁶) ≈ 1e-17 here.
		const a2 = alpha * alpha;
		const series = Math.PI * a2 * (1 - a2 / 12 + (a2 * a2) / 360);
		expect(coneSolidAngle(alpha) / series).toBeCloseTo(1, 14);
	});

	it('samples directions uniformly inside the cap', () => {
		const n = 8192;
		let insideHalf = 0;
		const halfCos = Math.cos(sun.angularRadius / Math.SQRT2);
		for (const [u1, u2] of points(n)) {
			const d = coneDirection(sun, u1!, u2!);
			expect(Math.hypot(...d)).toBeCloseTo(1, 12);
			expect(intersectEmitter(sun, [0, 0, 0], d)).not.toBeNull();
			const cos = d[0] * sun.direction[0] + d[1] * sun.direction[1] + d[2] * sun.direction[2];
			if (cos >= halfCos) insideHalf++;
		}
		// A cap of radius α/√2 holds (1−cos(α/√2))/(1−cos α) ≈ ½ of the solid angle.
		const expected = coneSolidAngle(sun.angularRadius / Math.SQRT2) / coneSolidAngle(sun.angularRadius);
		expect(Math.abs(insideHalf / n - expected)).toBeLessThan(5e-3);
	});

	it('pairs the forward density with the reverse density and has a delta limit', () => {
		const s = sampleEmitter(sun, [1, 2, 3], 0.4, 0.9)!;
		expect(s.distance).toBe(Infinity);
		expect(emitterPdf(sun, [1, 2, 3], s.direction)).toBe(s.pdfSolidAngle);
		const delta = sampleEmitter({ ...sun, angularRadius: 0 }, [0, 0, 0], 0.4, 0.9)!;
		expect(delta.delta).toBe(true);
		expect(delta.direction).toEqual(sun.direction);
		expect(emitterPdf({ ...sun, angularRadius: 0 }, [0, 0, 0], sun.direction)).toBe(0);
	});

	it('measures a partial disc behind a straight horizon by its clear fraction', () => {
		// E3's use: the fraction of the disc above a blocking plane through the
		// receiver, here the plane y' = 0 in the disc's own frame through its centre.
		const up: ConeEmitter = { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.01 };
		let clear = 0;
		const n = 16_384;
		for (const [u1, u2] of points(n)) if (coneDirection(up, u1!, u2!)[1] > 0) clear++;
		expect(Math.abs(clear / n - 0.5)).toBeLessThan(2e-3);
	});
});

describe('source selection and MIS', () => {
	it('selects proportionally to weight and recovers the probability at a hit', () => {
		const weights = [1, 0, 3];
		const counts = [0, 0, 0];
		const n = 4000;
		for (let i = 0; i < n; i++) {
			const pick = selectEmitter(weights, (i + 0.5) / n)!;
			expect(pick.probability).toBe(selectionProbability(weights, pick.index));
			counts[pick.index]!++;
		}
		expect(counts).toEqual([1000, 0, 3000]);
		expect(selectEmitter([0, 0], 0.5)).toBeNull();
	});

	it('weights two strategies to a partition of unity and gives delta full weight', () => {
		const a = 2.5;
		const b = 0.7;
		expect(powerHeuristic(a, b) + powerHeuristic(b, a)).toBeCloseTo(1, 15);
		expect(powerHeuristic(Infinity, 3)).toBe(1);
		expect(powerHeuristic(0, 3)).toBe(0);
	});
});

describe('tangentFrame', () => {
	it('does not turn with the rounding of an upright normal', () => {
		// Both ways of rounding a wall's normal must scatter the same draws the same way.
		const [t, b] = tangentFrame([1, 0, 0]);
		for (const z of [2e-16, -2e-16, 3e-8, -3e-8]) {
			const turned = tangentFrame([1, 0, z]);
			for (let c = 0; c < 3; c++) {
				expect(turned[0][c]).toBeCloseTo(t[c]!, 6);
				expect(turned[1][c]).toBeCloseTo(b[c]!, 6);
			}
		}
	});

	it('is orthonormal and right-handed on either side of where it turns', () => {
		for (const z of [-1, -0.7, -1e-5, -1e-6, 0, 1e-5, 0.7, 1]) {
			const n: Vec3 = [0.6 * Math.sqrt(1 - z * z), 0.8 * Math.sqrt(1 - z * z), z];
			const [t, b] = tangentFrame(n);
			const cross = [t[1] * b[2] - t[2] * b[1], t[2] * b[0] - t[0] * b[2], t[0] * b[1] - t[1] * b[0]];
			for (let c = 0; c < 3; c++) expect(cross[c]).toBeCloseTo(n[c]!, 12);
			expect(Math.hypot(...t)).toBeCloseTo(1, 12);
			expect(t[0] * b[0] + t[1] * b[1] + t[2] * b[2]).toBeCloseTo(0, 12);
		}
	});
});
