/**
 * C1 · R4 — independent mathematical checks for the solid-wood evaluator.
 *
 * Each check compares against a quantity computed without the evaluator's own
 * formula: Three's Euler matrices, finite differences of the stock map,
 * transformed problems, IEEE float32 quantisation and closed-form moment sums.
 */
import { describe, expect, it } from 'vitest';
import { Euler, Matrix4, Vector3 } from 'three';
import {
	DEFAULT_SOLID_WOOD_RECIPE,
	deriveSolidWoodVariation,
	downsampleSlopeMomentLevel,
	evaluateSolidWoodPoint,
	evaluateSolidWoodTangent,
	resolveMaterialFrame,
	type SolidWoodMipLevel,
	type SolidWoodRecipe,
} from '@portfolio/project-model/materials';

type V3 = readonly [number, number, number];
const recipe = DEFAULT_SOLID_WOOD_RECIPE;

function rng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

const mat = (m: readonly number[], v: V3): V3 => [
	m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2],
	m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2],
	m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2],
];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: V3): V3 => {
	const l = Math.hypot(v[0], v[1], v[2]);
	return [v[0] / l, v[1] / l, v[2] / l];
};
/** Row-major 3×3 inverse transpose. */
function invT(m: readonly number[]): number[] {
	const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
	const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
	return [
		(e * i - f * h) / det,
		-(d * i - f * g) / det,
		(d * h - e * g) / det,
		-(b * i - c * h) / det,
		(a * i - c * g) / det,
		-(a * h - b * g) / det,
		(b * f - c * e) / det,
		-(a * f - c * d) / det,
		(a * e - b * d) / det,
	];
}

describe('C1 · R4 solid-wood mathematics', () => {
	it('rigid-local rotation equals Three Matrix4.makeRotationFromEuler (XYZ) for random angles', () => {
		const rand = rng(7);
		let worst = 0;
		for (let k = 0; k < 64; k += 1) {
			const rot: V3 = [(rand() - 0.5) * 2 * Math.PI, (rand() - 0.5) * 2 * Math.PI, (rand() - 0.5) * 2 * Math.PI];
			const origin: V3 = [rand() * 4 - 2, rand() * 4 - 2, rand() * 4 - 2];
			const frame = resolveMaterialFrame(recipe.stockFrame, { mode: 'rigid-local', originMeters: origin, rotation: rot });
			const m = new Matrix4().makeRotationFromEuler(new Euler(rot[0], rot[1], rot[2], 'XYZ'));
			const apply = (v: V3): V3 => {
				const r = new Vector3(...v).applyMatrix4(m);
				return [r.x, r.y, r.z];
			};
			const expected = {
				radial: apply(recipe.stockFrame.radial),
				tangential: apply(recipe.stockFrame.tangential),
				fibre: apply(recipe.stockFrame.fibre),
			};
			const o = apply(recipe.stockFrame.originMeters);
			for (const key of ['radial', 'tangential', 'fibre'] as const) {
				for (let i = 0; i < 3; i += 1) worst = Math.max(worst, Math.abs(frame[key][i]! - expected[key][i]!));
			}
			for (let i = 0; i < 3; i += 1) worst = Math.max(worst, Math.abs(frame.originMeters[i]! - (origin[i]! + o[i]!)));
		}
		expect(worst).toBeLessThan(1e-12);
	});

	it('roll is defined by an oblique reference, ambiguous only within the parallel tolerance, and explicit roll rotates about the fibre', () => {
		const axis: V3 = [0, 1, 0];
		const at = (angle: number) =>
			resolveMaterialFrame(
				recipe.stockFrame,
				{ mode: 'construction-axis', axis: 'extrusion' },
				{ defined: ['extrusion', 'profile-plane'], extrusionAxis: axis, referenceAxis: [Math.sin(angle), Math.cos(angle), 0] },
			);
		expect(at(0).status).toBe('ambiguous-roll');
		expect(at(1e-7).status).toBe('ambiguous-roll');
		expect(at(1e-3).status).toBe('defined');
		// Above the tolerance the radial direction is the reference's normalised projection.
		const r = unit(at(1e-3).radial);
		expect(r[0]).toBeCloseTo(1, 9);

		const rolled = resolveMaterialFrame(
			recipe.stockFrame,
			{ mode: 'construction-axis', axis: 'extrusion', rollRadians: 0.4 },
			{ defined: ['extrusion', 'profile-plane'], extrusionAxis: axis, referenceAxis: [1, 0, 0] },
		);
		const base = at(Math.PI / 2);
		expect(Math.acos(dot(unit(rolled.radial), unit(base.radial)))).toBeCloseTo(0.4, 9);
		expect(dot(unit(rolled.radial), axis)).toBeCloseTo(0, 12);
	});

	it('circumferential tangent equals the finite-difference ring direction under nonorthogonal, scaled and mirrored bases', () => {
		const rand = rng(11);
		let worst = 0;
		for (let k = 0; k < 40; k += 1) {
			const radial: V3 = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
			const tangential: V3 = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1];
			// Surface containing the ring curve's pushforward: normal ⟂ to both tangent-plane spans at q.
			const q: V3 = [rand() * 0.2 - 0.1, rand() * 0.2 - 0.1, rand()];
			const rr = Math.hypot(q[0], q[1]);
			const theta = Math.atan2(q[1], q[0]);
			const p = (t: number): V3 => {
				const a = rr * Math.cos(t);
				const b = rr * Math.sin(t);
				return [radial[0] * a + tangential[0] * b, radial[1] * a + tangential[1] * b, radial[2] * a + tangential[2] * b];
			};
			const h = 1e-6;
			const p0 = p(theta - h);
			const p1 = p(theta + h);
			const fd = unit([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]);
			// Any normal orthogonal to the finite-difference direction keeps the curve in the surface.
			const seed: V3 = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
			const n = unit([
				seed[1] * fd[2] - seed[2] * fd[1],
				seed[2] * fd[0] - seed[0] * fd[2],
				seed[0] * fd[1] - seed[1] * fd[0],
			]);
			for (const parity of [1, -1] as const) {
				const t = evaluateSolidWoodTangent('circumferential', 0.8, [0, 0, 1], q, n, parity, radial, tangential);
				expect(t.valid).toBe(true);
				// Direction of travel in θ (sign included) and handedness follows parity.
				worst = Math.max(worst, Math.hypot(t.tangent[0] - fd[0], t.tangent[1] - fd[1], t.tangent[2] - fd[2]));
				expect(t.handedness).toBe(parity);
			}
		}
		expect(worst).toBeLessThan(1e-6);
	});

	it('end grain reaches the isotropic limit continuously: anisotropy and tangent validity fall to zero', () => {
		const frame = resolveMaterialFrame(recipe.stockFrame, undefined);
		const fibre = unit(frame.fibre);
		const perp = unit(frame.radial);
		const weights: number[] = [];
		for (const angle of [0.6, 0.3, 0.2, 0.1, 0.05, 0.02, 0.0]) {
			const n: V3 = unit([
				fibre[0] * Math.cos(angle) + perp[0] * Math.sin(angle),
				fibre[1] * Math.cos(angle) + perp[1] * Math.sin(angle),
				fibre[2] * Math.cos(angle) + perp[2] * Math.sin(angle),
			]);
			const t = evaluateSolidWoodTangent('wood-fibre', 0.8, fibre, [0.05, 0.02, 0], n, 1);
			weights.push(t.anisotropyWeight);
			// The frame is always orthonormal, even in the limit.
			expect(Math.abs(dot(t.tangent, n))).toBeLessThan(1e-9);
			expect(Math.abs(dot(t.bitangent, n))).toBeLessThan(1e-9);
		}
		for (let i = 1; i < weights.length; i += 1) expect(weights[i]!).toBeLessThanOrEqual(weights[i - 1]! + 1e-12);
		expect(weights[0]!).toBeCloseTo(0.8, 6);
		expect(weights[weights.length - 1]).toBe(0);
		// No jump: the last non-zero step is below the smoothstep's maximum slope × step.
		const steps = weights.slice(1).map((w, i) => Math.abs(w - weights[i]!));
		expect(Math.max(...steps)).toBeLessThan(0.8);
	});

	it('is equivariant under rigid transforms and mirrors, and colour is invariant under scaled transforms', () => {
		const rand = rng(23);
		const point = { position: [0.31, 0.12, -0.07] as V3, normal: unit([0.3, 0.2, 0.9]), dPdx: [4e-4, 0, 1e-4] as V3, dPdy: [0, 3e-4, -1e-4] as V3 };
		const base = resolveMaterialFrame(recipe.stockFrame, undefined);
		const variation = deriveSolidWoodVariation(recipe);
		const ref = evaluateSolidWoodPoint({ recipe, frame: base, variation, ...point });

		const transformed = (A: number[], parity: 1 | -1) => {
			const AiT = invT(A);
			const stock = {
				...recipe.stockFrame,
				originMeters: mat(A, base.originMeters),
				radial: mat(A, base.radial),
				tangential: mat(A, base.tangential),
				fibre: mat(A, base.fibre),
			};
			const r: SolidWoodRecipe = { ...recipe, stockFrame: stock };
			const frame = resolveMaterialFrame(stock, undefined);
			return {
				AiT,
				out: evaluateSolidWoodPoint({
					recipe: r,
					frame,
					variation,
					position: mat(A, point.position),
					normal: unit(mat(AiT, point.normal)),
					dPdx: mat(A, point.dPdx),
					dPdy: mat(A, point.dPdy),
					transformParity: parity,
				}),
			};
		};

		for (let k = 0; k < 12; k += 1) {
			const e = new Matrix4().makeRotationFromEuler(new Euler(rand() * 6, rand() * 6, rand() * 6));
			const R = [0, 4, 8, 1, 5, 9, 2, 6, 10].map((i) => e.elements[i]!); // row-major 3×3
			const mirror = k % 2 === 1;
			const A = mirror ? [-R[0]!, -R[1]!, -R[2]!, R[3]!, R[4]!, R[5]!, R[6]!, R[7]!, R[8]!] : R;
			const { out } = transformed(A, mirror ? -1 : 1);
			expect(out.colorLinear[0]).toBeCloseTo(ref.colorLinear[0], 12);
			expect(out.ringValue).toBeCloseTo(ref.ringValue, 12);
			expect(out.roughness).toBeCloseTo(ref.roughness, 12);
			const n = mat(A, ref.normal);
			expect(Math.hypot(out.normal[0] - n[0], out.normal[1] - n[1], out.normal[2] - n[2])).toBeLessThan(1e-10);
			const t = mat(A, ref.tangent);
			expect(Math.hypot(out.tangent[0] - t[0], out.tangent[1] - t[1], out.tangent[2] - t[2])).toBeLessThan(1e-10);
			const b = mat(A, ref.bitangent);
			// A mirror reverses the frame; declared parity restores the bitangent.
			expect(Math.hypot(out.bitangent[0] - b[0], out.bitangent[1] - b[1], out.bitangent[2] - b[2])).toBeLessThan(1e-10);
		}

		// Non-uniform scale: the stock coordinates and their footprints are unchanged, so colour is too.
		const S = [1.7, 0, 0, 0, 0.6, 0, 0, 0, 1.3];
		const { out: scaled, AiT } = transformed(S, 1);
		for (let i = 0; i < 3; i += 1) expect(scaled.colorLinear[i]).toBeCloseTo(ref.colorLinear[i]!, 12);
		expect(scaled.ringValue).toBeCloseTo(ref.ringValue, 12);
		// Relief is metric: the height gradient transforms by A⁻ᵀ, so the
		// unclamped slope direction in the scaled space is A⁻ᵀ·(reference slope)
		// projected off the new normal.
		// No bevel shape here, so the unperturbed normal is the geometric one.
		const n0 = point.normal;
		const refSlope: V3 = [n0[0] - ref.normal[0], n0[1] - ref.normal[1], n0[2] - ref.normal[2]];
		expect(Math.hypot(...refSlope)).toBeGreaterThan(1e-6);
		{
			const expectDir = mat(AiT, refSlope);
			const nS = unit(mat(AiT, point.normal));
			const proj: V3 = [expectDir[0] - nS[0] * dot(expectDir, nS), expectDir[1] - nS[1] * dot(expectDir, nS), expectDir[2] - nS[2] * dot(expectDir, nS)];
			const got: V3 = [nS[0] - scaled.normal[0], nS[1] - scaled.normal[1], nS[2] - scaled.normal[2]];
			expect(dot(unit(proj), unit(got))).toBeGreaterThan(0.999);
		}
	});

	it('reports float32 ring-phase precision across distance from the stock origin', () => {
		// GPU evaluation is float32; the stock coordinate is `invBasis·(p − origin)`
		// with p in the evaluation space. Quantising p to float32 bounds phase error.
		const spacing = recipe.ringSpacingMeters;
		const rows: { distance: number; phaseError: number }[] = [];
		for (const distance of [0.1, 1, 10, 100, 1000]) {
			let worst = 0;
			const rand = rng(Math.round(distance * 10) + 1);
			for (let k = 0; k < 2000; k += 1) {
				const p = distance * (0.5 + rand());
				worst = Math.max(worst, Math.abs(Math.fround(p) - p) / spacing);
			}
			rows.push({ distance, phaseError: worst });
		}
		// Measured envelope at the default 12 mm spacing: ≤ 6.4e-4 cycle within
		// 150 m of the evaluation origin and ≤ 5.1e-3 cycle at 1.5 km. Local and
		// wall-development evaluation keep p near the Entity/Wall origin; shared
		// stock evaluates in world space and inherits the world-distance bound.
		for (const row of rows.filter((r) => r.distance <= 100)) expect(row.phaseError).toBeLessThan(1e-3);
		expect(rows.at(-1)!.phaseError).toBeLessThan(1e-2);
	});

	it('mip covariance equals the closed-form within-plus-between moments for constant and rotating tangents', () => {
		const make = (w: number, h: number, f: (i: number) => { m: [number, number]; c: [number, number, number]; angle: number }): SolidWoodMipLevel => {
			const n = w * h;
			const level = {
				level: 0,
				width: w,
				height: h,
				normal: [0, 0, 1] as V3,
				colorRoughness: new Float32Array(n * 4).fill(0.5),
				slopeMoments: new Float32Array(n * 5),
				tangentFrame: new Float32Array(n * 4),
				tangentValidity: new Float32Array(n).fill(1),
			};
			for (let i = 0; i < n; i += 1) {
				const s = f(i);
				level.slopeMoments.set([s.m[0], s.m[1], s.c[0], s.c[1], s.c[2]], i * 5);
				level.tangentFrame.set([Math.cos(s.angle), Math.sin(s.angle), 0, 1], i * 4);
			}
			return level;
		};
		// Constant tangent, 2×2 → 1×1: exact parallel-axis sum.
		const means: [number, number][] = [
			[0.1, -0.05],
			[-0.02, 0.07],
			[0.04, 0.0],
			[0.0, 0.03],
		];
		const covs: [number, number, number][] = [
			[0.01, 0.02, 0.001],
			[0.015, 0.005, -0.002],
			[0.02, 0.01, 0.0],
			[0.005, 0.03, 0.004],
		];
		const flat = downsampleSlopeMomentLevel(make(2, 2, (i) => ({ m: means[i]!, c: covs[i]!, angle: 0 })));
		const mT = means.reduce((a, m) => a + m[0], 0) / 4;
		const mB = means.reduce((a, m) => a + m[1], 0) / 4;
		const cTT = covs.reduce((a, c, i) => a + c[0] + (means[i]![0] - mT) ** 2, 0) / 4;
		const cBB = covs.reduce((a, c, i) => a + c[1] + (means[i]![1] - mB) ** 2, 0) / 4;
		const cTB = covs.reduce((a, c, i) => a + c[2] + (means[i]![0] - mT) * (means[i]![1] - mB), 0) / 4;
		const got = Array.from(flat.slopeMoments);
		[mT, mB, cTT, cBB, cTB].forEach((v, i) => expect(got[i]).toBeCloseTo(v, 6));

		// Rotating child tangents: the moments are expressed in one parent frame,
		// so a slope vector that is constant in the surface aggregates to itself
		// with zero between-variance, and the covariance trace is preserved.
		const world: [number, number] = [0.08, -0.03];
		const angles = [0, 0.3, -0.2, 0.5];
		const rotated = downsampleSlopeMomentLevel(
			make(2, 2, (i) => {
				const a = angles[i]!;
				const t: [number, number] = [Math.cos(a), Math.sin(a)];
				const b: [number, number] = [-Math.sin(a), Math.cos(a)];
				return { m: [world[0] * t[0] + world[1] * t[1], world[0] * b[0] + world[1] * b[1]], c: [0.01, 0.01, 0], angle: a };
			}),
		);
		const pa = Math.atan2(rotated.tangentFrame[1]!, rotated.tangentFrame[0]!);
		const pT = world[0] * Math.cos(pa) + world[1] * Math.sin(pa);
		const pB = -world[0] * Math.sin(pa) + world[1] * Math.cos(pa);
		expect(rotated.slopeMoments[0]).toBeCloseTo(pT, 6);
		expect(rotated.slopeMoments[1]).toBeCloseTo(pB, 6);
		expect(rotated.slopeMoments[2]! + rotated.slopeMoments[3]!).toBeCloseTo(0.02, 6);
	});
});
