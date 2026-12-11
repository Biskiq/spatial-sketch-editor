import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SOLID_WOOD_RECIPE,
	applySolidWoodOverrides,
	bakeSolidWoodMipChain,
	deriveSolidWoodVariation,
	downsampleSlopeMomentLevel,
	evaluateSolidWoodPoint,
	evaluateSolidWoodTangent,
	filteredRingPulse,
	resolveMaterialFrame,
	resolveSolidWoodSeedKey,
	ringPulsePoint,
	SOLID_WOOD_EVALUATOR_VERSION,
	SOLID_WOOD_FOOTPRINT_POLICY,
	SOLID_WOOD_MIP_POLICY,
	type ResolvedMaterialFrame,
	type SolidWoodBevelShape,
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
		const baked = bakeSolidWoodMipChain({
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

	it('matches Three.js intrinsic XYZ Euler order (Rx*Ry*Rz) and detects parallel-reference roll ambiguity', () => {
		const frameRot = resolveMaterialFrame(recipe.stockFrame, {
			mode: 'rigid-local',
			originMeters: [0, 0, 0],
			rotation: [Math.PI / 2, Math.PI / 2, 0],
		});
		// Rz(0) -> [1,0,0]; Ry(pi/2) -> [0,0,-1]; Rx(pi/2) -> [0,1,0]
		expect(frameRot.radial[0]).toBeCloseTo(0, 6);
		expect(frameRot.radial[1]).toBeCloseTo(1, 6);
		expect(frameRot.radial[2]).toBeCloseTo(0, 6);
		// Fibre [0,1,0]: Ry(0) keeps [0,1,0]; Rx(pi/2) -> [0,0,1]
		expect(frameRot.fibre[0]).toBeCloseTo(0, 6);
		expect(frameRot.fibre[1]).toBeCloseTo(0, 6);
		expect(frameRot.fibre[2]).toBeCloseTo(1, 6);

		const parallel = resolveMaterialFrame(
			recipe.stockFrame,
			{ mode: 'construction-axis', axis: 'extrusion' },
			{ defined: ['extrusion', 'profile-plane'], extrusionAxis: [0, 1, 0], referenceAxis: [0, 1, 0] },
		);
		expect(parallel.status).toBe('ambiguous-roll');
		expect(parallel.rollDefined).toBe(false);
		expect(parallel.reason).toContain('parallel');

		const resolvedRoll = resolveMaterialFrame(
			recipe.stockFrame,
			{ mode: 'construction-axis', axis: 'extrusion', rollRadians: 0.4 },
			{ defined: ['extrusion', 'profile-plane'], extrusionAxis: [0, 1, 0], referenceAxis: [0, 1, 0] },
		);
		expect(resolvedRoll.status).toBe('defined');
		expect(resolvedRoll.rollDefined).toBe(true);
	});

	it('maintains ring-tangent orthogonality under nonorthogonal and left-handed frames & finite precision at parameter extremes', () => {
		const radial: Vec3 = [1, 0, 0];
		const tangential: Vec3 = [0.6, 0, 1.2];
		const stockCoord: Vec3 = [0.09, -0.04, 0.25];
		const pos: Vec3 = [
			radial[0] * stockCoord[0] + tangential[0] * stockCoord[1],
			stockCoord[2],
			radial[2] * stockCoord[0] + tangential[2] * stockCoord[1],
		];
		// Normal perpendicular to nonorthogonal plane (vertical slab cut at y) -> radial/tangential curve lies in XZ
		const tan = evaluateSolidWoodTangent(
			'circumferential',
			0.8,
			[0, 1, 0],
			stockCoord,
			[0, 1, 0],
			1,
			radial,
			tangential,
		);
		expect(tan.valid).toBe(true);
		// Analytical level-set r^2 = q_a^2 + q_b^2 gradient in XZ plane is orthogonal to pushforward tangent
		const dpDtheta: Vec3 = [
			-stockCoord[1] * radial[0] + stockCoord[0] * tangential[0],
			0,
			-stockCoord[1] * radial[2] + stockCoord[0] * tangential[2],
		];
		const dpLen = Math.hypot(dpDtheta[0], dpDtheta[1], dpDtheta[2]);
		expect(tan.tangent[0]).toBeCloseTo(dpDtheta[0] / dpLen, 6);
		expect(tan.tangent[2]).toBeCloseTo(dpDtheta[2] / dpLen, 6);

		// Left-handed mirrored frame parity = -1 flips bitangent sign explicitly
		const mir = evaluateSolidWoodTangent(
			'circumferential',
			0.8,
			[0, 1, 0],
			stockCoord,
			[0, 1, 0],
			-1,
			radial,
			[0, 0, 1],
		);
		expect(mir.handedness).toBe(-1);
		void pos;

		// Extreme parameter range: large origin offset + minimum ring spacing + bounded precision
		const extremeRecipe: SolidWoodRecipe = {
			...recipe,
			ringSpacingMeters: 0.0005,
			stockFrame: {
				originMeters: [-1000, 1000, -1000],
				radial: [0.01, 0, 0],
				tangential: [0, 0, -0.01],
				fibre: [0, 0.01, 0],
			},
		};
		const extremeFrame = resolveMaterialFrame(extremeRecipe.stockFrame, undefined);
		const extreme = evaluateSolidWoodPoint({
			recipe: extremeRecipe,
			frame: extremeFrame,
			variation: deriveSolidWoodVariation(extremeRecipe),
			position: [0.12, 0.34, -0.56],
			normal: [0, 1, 0],
			dPdx: [0.0001, 0, 0],
			dPdy: [0, 0, 0.0001],
		});
		expect(Number.isFinite(extreme.ringValue)).toBe(true);
		expect(Number.isFinite(extreme.roughness)).toBe(true);
		expect(extreme.colorLinear.every((c) => Number.isFinite(c) && c >= 0 && c <= 1)).toBe(true);
	});

	it('distinguishes every bake-key field, reconciles sharedStockId seeds, and aggregates odd/rectangular/rotating mips', () => {
		const perMemberRecipe: SolidWoodRecipe = {
			...recipe,
			variation: { ...recipe.variation, perMember: true },
		};
		const sharedFrame: ResolvedMaterialFrame = resolveMaterialFrame(perMemberRecipe.stockFrame, {
			mode: 'rigid-local',
			originMeters: [0, 0, 0],
			rotation: [0, 0, 0],
			sharedStockId: 'shared-oak',
		});
		expect(resolveSolidWoodSeedKey(sharedFrame, 'member-A')).toBe('shared-oak');

		const basePatch = {
			recipe: perMemberRecipe,
			frame: sharedFrame,
			baseSize: 5,
			baseWidth: 5,
			baseHeight: 3,
			origin: [0, 0, 0] as const,
			uAxisMeters: [0.3, 0, 0] as const,
			vAxisMeters: [0, 0.2, 0] as const,
			normal: [0, 0, 1] as const,
			transformParity: 1 as const,
		};
		const bakeA = bakeSolidWoodMipChain({ ...basePatch, memberKey: 'cut-1' });
		const bakeB = bakeSolidWoodMipChain({ ...basePatch, memberKey: 'cut-2' });
		// Same sharedStockId + same patch -> same effectiveSeed & color!
		expect(bakeA.key).toBe(bakeB.key);
		expect(bakeA.levels[0]!.colorRoughness).toEqual(bakeB.levels[0]!.colorRoughness);

		// Changing origin, uAxisMeters, vAxisMeters, normal, resolution, parity, or overrides changes key!
		const distinctOrigin = bakeSolidWoodMipChain({ ...basePatch, origin: [0.1, 0, 0] });
		const distinctAxes = bakeSolidWoodMipChain({ ...basePatch, uAxisMeters: [0.3, 0, 0.1] });
		const distinctNormal = bakeSolidWoodMipChain({ ...basePatch, normal: [1, 0, 0] });
		const distinctRes = bakeSolidWoodMipChain({ ...basePatch, baseWidth: 4, baseHeight: 3 });
		const distinctParity = bakeSolidWoodMipChain({ ...basePatch, transformParity: -1 });
		const distinctOverride = bakeSolidWoodMipChain({
			...basePatch,
			recipe: applySolidWoodOverrides(perMemberRecipe, { colorHex: '#3366aa', roughness: 0.2 }),
		});
		// Inputs a caller cannot encode: the baker derives them from the recipe and frame.
		const distinctPalette = bakeSolidWoodMipChain({
			...basePatch,
			recipe: { ...perMemberRecipe, latewoodColor: [0.1, 0.05, 0.02] },
		});
		const distinctRings = bakeSolidWoodMipChain({
			...basePatch,
			recipe: { ...perMemberRecipe, ringSpacingMeters: perMemberRecipe.ringSpacingMeters * 1.5 },
		});
		const distinctFrame = bakeSolidWoodMipChain({
			...basePatch,
			frame: resolveMaterialFrame(perMemberRecipe.stockFrame, {
				mode: 'rigid-local',
				originMeters: [0, 0, 0],
				rotation: [0, 0.2, 0],
				sharedStockId: 'shared-oak',
			}),
		});
		const distinctStock = bakeSolidWoodMipChain({
			...basePatch,
			frame: resolveMaterialFrame(perMemberRecipe.stockFrame, {
				mode: 'rigid-local',
				originMeters: [0, 0, 0],
				rotation: [0, 0, 0],
				sharedStockId: 'shared-ash',
			}),
		});
		const keys = new Set([
			bakeA.key,
			distinctPalette.key,
			distinctRings.key,
			distinctFrame.key,
			distinctStock.key,
			distinctOrigin.key,
			distinctAxes.key,
			distinctNormal.key,
			distinctRes.key,
			distinctParity.key,
			distinctOverride.key,
		]);
		expect(keys.size).toBe(11);
		// The key is a pure function of the bytes' inputs: an equal re-bake agrees.
		expect(bakeSolidWoodMipChain({ ...basePatch }).key).toBe(bakeA.key);
		expect(bakeA.key.startsWith(`${SOLID_WOOD_EVALUATOR_VERSION}|${SOLID_WOOD_FOOTPRINT_POLICY}|${SOLID_WOOD_MIP_POLICY}|`)).toBe(true);

		// Odd & rectangular mip levels downsample cleanly down to 1x1
		expect(bakeA.levels.map((l) => `${l.width}x${l.height}`)).toEqual(['5x3', '2x1', '1x1']);
		const oddDown = downsampleSlopeMomentLevel(bakeA.levels[0]!);
		expect(oddDown.width).toBe(2);
		expect(oddDown.height).toBe(1);
		for (let i = 0; i < 2; i += 1) {
			const cTT = oddDown.slopeMoments[i * 5 + 2]!;
			const cBB = oddDown.slopeMoments[i * 5 + 3]!;
			const cTB = oddDown.slopeMoments[i * 5 + 4]!;
			expect(cTT).toBeGreaterThanOrEqual(0);
			expect(cBB).toBeGreaterThanOrEqual(0);
			expect(cTB * cTB).toBeLessThanOrEqual(cTT * cBB + 1e-10);
		}

		// Rotating tangent frames across 2x2 children (T0=[1,0,0] and T1=[0,1,0]) align slopes & preserve covariance trace!
		const rotatingChild = {
			level: 0,
			width: 2,
			height: 2,
			normal: [0, 0, 1] as const,
			colorRoughness: new Float32Array([
				0.2, 0.1, 0.05, 0.4, 0.2, 0.1, 0.05, 0.4,
				0.2, 0.1, 0.05, 0.4, 0.2, 0.1, 0.05, 0.4,
			]),
			slopeMoments: new Float32Array([
				0.2, 0, 0.04, 0.01, 0,
				0, -0.2, 0.01, 0.04, 0,
				0.2, 0, 0.04, 0.01, 0,
				0, -0.2, 0.01, 0.04, 0,
			]),
			tangentFrame: new Float32Array([
				1, 0, 0, 1,
				0, 1, 0, 1,
				1, 0, 0, 1,
				0, 1, 0, 1,
			]),
			tangentValidity: new Float32Array([1, 1, 1, 1]),
		};
		const rotatedParent = downsampleSlopeMomentLevel(rotatingChild);
		const traceParent = rotatedParent.slopeMoments[2]! + rotatedParent.slopeMoments[3]!;
		expect(traceParent).toBeCloseTo(0.05, 5);
		expect(Math.hypot(rotatedParent.slopeMoments[0]!, rotatedParent.slopeMoments[1]!)).toBeGreaterThan(0.15);
	});

	it('realizes metric bevel normal perturbation on box & cylinder bevelShapes without moving flat interior', () => {
		const bevelRecipe: SolidWoodRecipe = {
			...recipe,
			distortion: { ...recipe.distortion, bevelRadiusMeters: 0.012, grainNormalStrength: 0 },
		};
		const boxShape: SolidWoodBevelShape = { kind: 'box', halfExtents: [0.1, 0.05, 0.1] };
		const nearEdge = evaluateSolidWoodPoint({
			recipe: bevelRecipe,
			frame,
			variation,
			position: [0.097, 0.05, 0],
			normal: [0, 1, 0],
			dPdx: [0.001, 0, 0],
			dPdy: [0, 0, 0.001],
			bevelShape: boxShape,
		});
		const interior = evaluateSolidWoodPoint({
			recipe: bevelRecipe,
			frame,
			variation,
			position: [0, 0.05, 0],
			normal: [0, 1, 0],
			dPdx: [0.001, 0, 0],
			dPdy: [0, 0, 0.001],
			bevelShape: boxShape,
		});
		expect(nearEdge.normal[0]).toBeGreaterThan(0.35);
		expect(interior.normal).toEqual([0, 1, 0]);
	});
});
