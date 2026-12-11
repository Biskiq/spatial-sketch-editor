import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SOLID_WOOD_RECIPE,
	bakeSolidWoodMipChain,
	deriveSolidWoodVariation,
	downsampleSlopeMomentLevel,
	evaluateSolidWoodPoint,
	evaluateSolidWoodTangent,
	filteredRingPulse,
	resolveMaterialFrame,
	ringPulsePoint,
	solidWoodBakeKey,
	type SolidWoodRecipe,
} from '../../src/materials';
import type { Vec3 } from '../../src/scene/contracts';

describe('C1 · solid-wood mathematical evaluator and independent numerical references', () => {
	const recipe = DEFAULT_SOLID_WOOD_RECIPE;
	const frame = resolveMaterialFrame(recipe.stockFrame, undefined);
	const variation = deriveSolidWoodVariation(recipe);

	it('evaluates coherent 3D stock across end, radial, and tangential cuts', () => {
		// End cut (normal along fibre +Y), radial cut (+Z), tangential cut (+X)
		const pEnd: Vec3 = [0.05, 0.25, -0.05];
		const end = evaluateSolidWoodPoint({
			recipe,
			frame,
			variation,
			position: pEnd,
			normal: [0, 1, 0],
			dPdx: [0.001, 0, 0],
			dPdy: [0, 0, 0.001],
		});
		const radial = evaluateSolidWoodPoint({
			recipe,
			frame,
			variation,
			position: pEnd,
			normal: [0, 0, 1],
			dPdx: [0.001, 0, 0],
			dPdy: [0, 0.001, 0],
		});
		const tangential = evaluateSolidWoodPoint({
			recipe,
			frame,
			variation,
			position: pEnd,
			normal: [1, 0, 0],
			dPdx: [0, 0.001, 0],
			dPdy: [0, 0, 0.001],
		});

		// Same 3D point must yield identical stock coordinates, phase, and ring value across all 3 cuts!
		expect(end.stockCoord).toEqual(radial.stockCoord);
		expect(end.stockCoord).toEqual(tangential.stockCoord);
		expect(end.phase).toBeCloseTo(radial.phase, 7);
		expect(end.phase).toBeCloseTo(tangential.phase, 7);
		expect(end.ringValue).toBeCloseTo(radial.ringValue, 4);
		expect(end.ringValue).toBeCloseTo(tangential.ringValue, 4);

		// End cut has vanishing fibre projection -> isotropic limit; radial/tangential have valid fibre tangents.
		expect(end.isotropicLimit).toBe(true);
		expect(end.tangentValid).toBe(false);
		expect(radial.tangentValid).toBe(true);
		expect(radial.tangent).toEqual([0, 1, 0]);
		expect(tangential.tangentValid).toBe(true);
		expect(tangential.tangent).toEqual([0, 1, 0]);
	});

	it('matches independent 1024-sample quadrature for filtered periodic ring pulse and converges to period mean above Nyquist', () => {
		const f = 0.32;
		for (const width of [0.05, 0.25, 0.7, 1.0]) {
			for (const phase of [0.1, 0.35, 0.78]) {
				let sum = 0;
				const N = 1024;
				for (let i = 0; i < N; i += 1) {
					const u = (i + 0.5) / N - 0.5;
					sum += ringPulsePoint(phase + u * width, f);
				}
				const numerical = sum / N;
				const analytic = filteredRingPulse(phase, f, width);
				expect(Math.abs(analytic - numerical)).toBeLessThan(2e-3);
			}
		}

		// Above 2x Nyquist, filteredRingPulse equals exact period mean `f` with zero ripple.
		for (const phase of [0.0, 0.17, 0.43, 0.89]) {
			expect(filteredRingPulse(phase, f, 2.5)).toBeCloseTo(f, 8);
		}
	});

	it('attenuates octaves and increases effective roughness under minification (16x16 supersampled reference)', () => {
		const spacing = recipe.ringSpacingMeters;
		const patchWidth = spacing * 3.2; // >3 rings per pixel -> sub-pixel rings unresolved
		const center: Vec3 = [0.08, 0.15, -0.04];

		const filtered = evaluateSolidWoodPoint({
			recipe,
			frame,
			variation,
			position: center,
			normal: [1, 0, 0],
			dPdx: [0, patchWidth, 0],
			dPdy: [0, 0, patchWidth],
		});

		// 16x16 supersampled reference over the same footprint
		const N = 16;
		let rSum = 0;
		let gSum = 0;
		let bSum = 0;
		let varSum = 0;
		const samples: number[] = [];
		for (let iy = 0; iy < N; iy += 1) {
			const v = (iy + 0.5) / N - 0.5;
			for (let ix = 0; ix < N; ix += 1) {
				const u = (ix + 0.5) / N - 0.5;
				const s = evaluateSolidWoodPoint({
					recipe,
					frame,
					variation,
					position: [center[0], center[1] + u * patchWidth, center[2] + v * patchWidth],
					normal: [1, 0, 0],
					dPdx: [0, patchWidth / N, 0],
					dPdy: [0, 0, patchWidth / N],
				});
				rSum += s.colorLinear[0];
				gSum += s.colorLinear[1];
				bSum += s.colorLinear[2];
				samples.push(s.slopeMean[1]);
			}
		}
		const n2 = N * N;
		const meanColor: Vec3 = [rSum / n2, gSum / n2, bSum / n2];
		const meanSlope = samples.reduce((a, b) => a + b, 0) / n2;
		for (const s of samples) varSum += (s - meanSlope) ** 2;
		const slopeVar = varSum / n2;

		expect(Math.abs(filtered.colorLinear[0] - meanColor[0])).toBeLessThan(0.03);
		expect(Math.abs(filtered.colorLinear[1] - meanColor[1])).toBeLessThan(0.03);
		expect(Math.abs(filtered.colorLinear[2] - meanColor[2])).toBeLessThan(0.03);
		// Effective roughness must exceed base roughness when micro-slopes are unresolved.
		expect(slopeVar).toBeGreaterThan(0);
		expect(filtered.roughness).toBeGreaterThan(filtered.baseRoughness);
	});

	it('handles polar singularities in circumferential mode and bevel normal perturbation cleanly', () => {
		// Pole normal aligned with fibre axis [0, 1, 0] -> circumferential tangent vanishes smoothly
		const pole = evaluateSolidWoodTangent(
			'circumferential',
			0.8,
			[0, 1, 0],
			[0, 0, 0.2],
			[0, 1, 0],
			1,
			[1, 0, 0],
			[0, 0, -1],
		);
		expect(pole.isotropicLimit).toBe(true);
		expect(pole.anisotropyWeight).toBe(0);
		expect(Number.isFinite(pole.tangent[0])).toBe(true);

		// Side point at x=0.1, z=0 -> radial=[0.1, 0, 0], circ = fibre x radial = [0,1,0] x [1,0,0] = [0,0,-1]
		const side = evaluateSolidWoodTangent(
			'circumferential',
			0.8,
			[0, 1, 0],
			[0.1, 0, 0.2],
			[1, 0, 0],
			1,
			[1, 0, 0],
			[0, 0, -1],
		);
		expect(side.valid).toBe(true);
		expect(side.tangent[2]).toBeCloseTo(-1, 6);

		// Bounded bevel highlight blends toward edge bisector within bevelRadiusMeters
		const bevelRecipe: SolidWoodRecipe = {
			...recipe,
			distortion: { ...recipe.distortion, bevelRadiusMeters: 0.01, grainNormalStrength: 0 },
		};
		const atEdge = evaluateSolidWoodPoint({
			recipe: bevelRecipe,
			frame,
			variation,
			position: [0.05, 0.1, 0.05],
			normal: [0, 1, 0],
			dPdx: [0.001, 0, 0],
			dPdy: [0, 0, 0.001],
			bevel: { edgeDistanceMeters: 0.001, adjacentNormal: [1, 0, 0] },
		});
		const farFromEdge = evaluateSolidWoodPoint({
			recipe: bevelRecipe,
			frame,
			variation,
			position: [0.05, 0.1, 0.05],
			normal: [0, 1, 0],
			dPdx: [0.001, 0, 0],
			dPdy: [0, 0, 0.001],
			bevel: { edgeDistanceMeters: 0.05, adjacentNormal: [1, 0, 0] },
		});
		expect(atEdge.normal[0]).toBeGreaterThan(0.2);
		expect(farFromEdge.normal).toEqual([0, 1, 0]);
	});

	it('isolates per-member variation while preserving phase for sharedStockId', () => {
		const perMemberRecipe: SolidWoodRecipe = {
			...recipe,
			variation: { ...recipe.variation, perMember: true },
		};
		const vA = deriveSolidWoodVariation(perMemberRecipe, 'member-A');
		const vB = deriveSolidWoodVariation(perMemberRecipe, 'member-B');
		const vShared1 = deriveSolidWoodVariation(perMemberRecipe, 'shared-beam-1');
		const vShared2 = deriveSolidWoodVariation(perMemberRecipe, 'shared-beam-1');

		expect(vA.effectiveSeed).not.toBe(vB.effectiveSeed);
		expect(vA.phaseOffset).not.toBe(vB.phaseOffset);
		expect(vShared1).toEqual(vShared2);
	});

	it('produces deterministic mip chains with key invalidation and parallel-axis downsampling', () => {
		const k1 = solidWoodBakeKey({
			sourceHash: 'sha256-a',
			assignedFrameKey: 'default',
			scale: [1, 1, 1],
			effectiveSeed: 42,
		});
		const k2 = solidWoodBakeKey({
			sourceHash: 'sha256-a',
			assignedFrameKey: 'rigid:0.1,0,0',
			scale: [1, 1, 1],
			effectiveSeed: 42,
		});
		expect(k1).not.toBe(k2);

		const baked = bakeSolidWoodMipChain({
			sourceHash: 'sha256-a',
			assignedFrameKey: 'default',
			recipe,
			frame,
			baseSize: 16,
			origin: [0, 0, 0],
			uAxisMeters: [0.2, 0, 0],
			vAxisMeters: [0, 0.2, 0],
			normal: [0, 0, 1],
		});
		expect(baked.levels).toHaveLength(5); // 16, 8, 4, 2, 1
		const down = downsampleSlopeMomentLevel(baked.levels[0]!);
		expect(down.width).toBe(8);
		// Parallel-axis theorem guarantees nonnegative covariance
		for (let i = 0; i < 64; i += 1) {
			expect(down.slopeMoments[i * 5 + 2]!).toBeGreaterThanOrEqual(0);
			expect(down.slopeMoments[i * 5 + 3]!).toBeGreaterThanOrEqual(0);
		}
	});
});
