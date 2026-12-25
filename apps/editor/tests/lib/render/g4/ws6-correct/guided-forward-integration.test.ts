/**
 * WS6-correct Slice 3 integration · guided forward emission and recipe binding.
 *
 * Exercises the production `sampleForwardEmissionWithGuide` seam over admitted
 * point, distant, sky and delta-sun sources and proves the guide identity enters
 * the derived proposal/sampling keys without changing the physical key.
 */
import { describe, expect, it } from 'vitest';
import type { OpticalScene } from '$lib/render/optics/scene';
import { createSceneApertureFromBounds } from '$lib/render/g4/forward-aperture';
import {
	evaluateForwardDirectionPdf,
	pointDirectionalFactor,
	sampleForwardEmission,
	sampleForwardEmissionWithGuide,
} from '$lib/render/g4/forward-emission';
import {
	admitForwardSources,
	type AdmittedForwardSource,
	type ForwardSourceCandidate,
} from '$lib/render/g4/forward-source-admission';
import { deriveForwardProducerRecipe } from '$lib/render/g4/forward-surface-address';
import {
	conditionalProposalRatio,
	createGeometryLaunchGuide,
	frozenPilotProvenance,
	guidedScoreScale,
	isRegisteredLaunchGuide,
	validateLaunchGuideAgainstEstimation,
	type LaunchBoxGeometry,
	type LaunchGuide,
} from '$lib/render/g4/launch-guide';

function rng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return (s + 0.5) / 4294967296;
	};
}

const APERTURE = createSceneApertureFromBounds({ min: [-2, -2, -2], max: [2, 2, 2] });

function admittedOne(candidate: ForwardSourceCandidate): AdmittedForwardSource {
	const report = admitForwardSources([candidate]);
	expect(report.withheldSources).toHaveLength(0);
	expect(report.admitted).toHaveLength(1);
	return report.admitted[0]!;
}

function guideFrom(
	boxes: readonly LaunchBoxGeometry[],
	provenance?: ReturnType<typeof frozenPilotProvenance>,
): LaunchGuide {
	const result = createGeometryLaunchGuide({
		supportKey: 'ws6-support/v1',
		boxes,
		...(provenance ? { provenance } : {}),
	});
	if (!result.ok) throw new Error(result.issues[0]?.message ?? 'guide failed');
	return result.value;
}

const DISTANT_BOX: LaunchBoxGeometry = {
	targetId: 'caster-a',
	occurrencePath: 'scene/caster-a',
	min: [0.2, 0.2, 0.2],
	max: [0.8, 0.8, 0.8],
};

const POINT_BOX: LaunchBoxGeometry = {
	targetId: 'caster-p',
	occurrencePath: 'scene/caster-p',
	min: [1, 0, -0.5],
	max: [2, 1, 0.5],
};

function uniformsFrom(random: () => number) {
	return {
		pos1: random(),
		pos2: random(),
		dir1: random(),
		dir2: random(),
		choice: random(),
		fallback: random(),
	};
}

describe('WS6-correct guided forward emission integration', () => {
	it('rescales a guided local point launch while preserving the physical numerator law', () => {
		const source = admittedOne({
			kind: 'point',
			sourceId: 'point-guided',
			light: { kind: 'point', key: 'point-guided', position: [0, 1, 0], intensity: [100, 100, 100] },
			intensityPower: 100,
		});
		expect(source.kind).toBe('point');
		const guide = guideFrom([POINT_BOX]);
		expect(isRegisteredLaunchGuide(guide)).toBe(true);
		const random = rng(0x51ce0001);
		let baseHits = 0;
		let targetHits = 0;
		let maxRatio = 0;
		let totalWeight = 0;
		for (let i = 0; i < 1500; i++) {
			const uniforms = uniformsFrom(random);
			const result = sampleForwardEmissionWithGuide(source, APERTURE, uniforms, guide);
			const trace = result.launchTrace!;
			expect(result.launchTrace).toBeDefined();
			expect(result.origin).toEqual([0, 1, 0]);
			expect(Math.hypot(...result.direction)).toBeCloseTo(1, 12);
			expect(result.scorePower).not.toBeNull();
			expect(trace.mixturePdf).toBeGreaterThan(0);
			expect(trace.basePdf).toBeGreaterThan(0);
			const ratio = conditionalProposalRatio(trace);
			expect(ratio).toBeGreaterThanOrEqual(0);
			expect(ratio).toBeLessThanOrEqual(4 + 1e-9);
			maxRatio = Math.max(maxRatio, ratio);
			expect(result.pdfPosition).toBe(1);
			expect(result.pdfDirection).toBe(trace.mixturePdf);
			// The base conditional PDF at the returned direction is exactly evaluable.
			expect(trace.basePdf).toBeCloseTo(evaluateForwardDirectionPdf(source, result.direction), 12);
			if (trace.target < 0) {
				baseHits += 1;
				const plain = sampleForwardEmission(
					source,
					APERTURE,
					uniforms.pos1,
					uniforms.pos2,
					uniforms.dir1,
					uniforms.dir2,
					uniforms.choice,
				);
				expect(result.direction).toEqual(plain.direction);
				const scale = guidedScoreScale(trace);
				expect(scale).toBeLessThanOrEqual(4 + 1e-9);
				expect(result.scoreRgb[0]).toBeCloseTo(plain.scoreRgb[0] * scale, 9);
				expect(result.scoreRgb[1]).toBeCloseTo(plain.scoreRgb[1] * scale, 9);
				expect(result.scoreRgb[2]).toBeCloseTo(plain.scoreRgb[2] * scale, 9);
				expect(result.scorePower).toBeCloseTo(plain.scorePower! * scale, 9);
			} else {
				targetHits += 1;
				expect(trace.face).toBeGreaterThanOrEqual(0);
				expect(trace.bin).toBeGreaterThanOrEqual(0);
				// Mixture includes a 1/4 base component, so q >= p/4 everywhere.
				expect(trace.mixturePdf).toBeGreaterThanOrEqual(trace.basePdf / 4 - 1e-12);
				totalWeight += 1 / trace.mixturePdf;
			}
		}
		expect(baseHits).toBeGreaterThan(200);
		expect(targetHits).toBeGreaterThan(700);
		expect(maxRatio).toBeLessThanOrEqual(4 + 1e-9);
		expect(totalWeight).toBeGreaterThan(0);
	});

	it('guides distant, sky and delta-sun launches on the certified aperture plane', () => {
		const distant = admittedOne({
			kind: 'distant',
			sourceId: 'distant-guided',
			cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.02 },
			irradiance: [10, 10, 10],
		});
		const delta = admittedOne({
			kind: 'distant',
			sourceId: 'delta-guided',
			cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
			irradiance: [10, 10, 10],
		});
		const sky = admittedOne({
			kind: 'sky',
			sourceId: 'sky-guided',
			field: { kind: 'uniform', radiance: [1, 1, 1] },
		});
		const guide = guideFrom([DISTANT_BOX]);
		const random = rng(0x51ce0002);
		for (const source of [distant, delta, sky]) {
			let targeted = 0;
			for (let i = 0; i < 400; i++) {
				const uniforms = uniformsFrom(random);
				const result = sampleForwardEmissionWithGuide(source, APERTURE, uniforms, guide);
				const trace = result.launchTrace!;
				const travel = result.direction;
				// Travel direction is the negative of the sampled source omega.
				const omega = [-travel[0], -travel[1], -travel[2]];
				const dx = result.origin[0] - APERTURE.center[0];
				const dy = result.origin[1] - APERTURE.center[1];
				const dz = result.origin[2] - APERTURE.center[2];
				const along = dx * omega[0]! + dy * omega[1]! + dz * omega[2]!;
				expect(along).toBeCloseTo(APERTURE.launchDistance, 8);
				expect(trace.basePdf).toBeCloseTo(1 / APERTURE.area, 10);
				expect(trace.mixturePdf).toBeGreaterThan(0);
				expect(conditionalProposalRatio(trace)).toBeLessThanOrEqual(4 + 1e-9);
				if (trace.target >= 0) targeted += 1;
			}
			expect(targeted).toBeGreaterThan(40);
		}
	});


	it('recomputes the point directional profile or cone factor at the guided direction', () => {
		const cone = { axis: [1, 0, 0] as [number, number, number], cosInner: 0.9, cosOuter: 0.5 };
		const source = admittedOne({
			kind: 'point',
			sourceId: 'point-cone-guided',
			light: {
				kind: 'point',
				key: 'point-cone-guided',
				position: [0, 1, 0],
				intensity: [100, 100, 100],
				cone,
			},
			intensityPower: 100,
		});
		expect(source.kind).toBe('point');
		if (source.kind !== 'point') return;
		const guide = guideFrom([POINT_BOX]);
		const random = rng(0x51ce0003);
		let targeted = 0;
		let wouldDiffer = 0;
		for (let i = 0; i < 700; i++) {
			const uniforms = uniformsFrom(random);
			const result = sampleForwardEmissionWithGuide(source, APERTURE, uniforms, guide);
			const trace = result.launchTrace!;
			const dirFactor = pointDirectionalFactor(source.light, result.direction);
			expect(dirFactor).toBeGreaterThan(0);
			const expected = 100 * dirFactor / result.pdfDirection;
			expect(result.scoreRgb[0]).toBeCloseTo(expected, 8);
			expect(result.scoreRgb[1]).toBeCloseTo(expected, 8);
			expect(result.scoreRgb[2]).toBeCloseTo(expected, 8);
			expect(result.scorePower).toBeCloseTo(expected, 8);
			if (trace.target >= 0) {
				targeted += 1;
				const plain = sampleForwardEmission(
					source,
					APERTURE,
					uniforms.pos1,
					uniforms.pos2,
					uniforms.dir1,
					uniforms.dir2,
					uniforms.choice,
				);
				const oldFormula = plain.scoreRgb[0] * guidedScoreScale(trace);
				const baseFactor = pointDirectionalFactor(source.light, plain.direction);
				if (Math.abs(baseFactor - dirFactor) > 1e-6 && Math.abs(oldFormula - expected) > 1e-3)
					wouldDiffer += 1;
			}
		}
		expect(targeted).toBeGreaterThan(100);
		expect(wouldDiffer).toBeGreaterThan(0);
	});

	it.each([
		{ kind: 'rect', center: [0, 2, 0], u: [0.5, 0, 0], v: [0, 0, 0.5] },
		{ kind: 'disc', center: [0, 2, 0], normal: [0, -1, 0], radius: 0.4 },
	] as const)('guides $kind area launches without biasing emitted power', (emitter) => {
		const source = admittedOne({
			kind: emitter.kind,
			sourceId: 'area-guided',
			emitter,
			radiance: [10, 10, 10],
		} as unknown as ForwardSourceCandidate);
		const box: LaunchBoxGeometry = {
			targetId: 'caster-area',
			occurrencePath: 'scene/caster-area',
			min: [-0.4, -0.5, -0.4],
			max: [0.4, 0.3, 0.4],
		};
		const guide = guideFrom([box]);
		const crosses = (o: readonly number[], w: readonly number[]) => {
			let near = 0;
			let far = Infinity;
			for (let axis = 0; axis < 3; axis++) {
				const a = (box.min[axis]! - o[axis]!) / w[axis]!;
				const b = (box.max[axis]! - o[axis]!) / w[axis]!;
				near = Math.max(near, Math.min(a, b));
				far = Math.min(far, Math.max(a, b));
			}
			return near <= far;
		};
		const moments = (guided: boolean, seed: number) => {
			const random = rng(seed);
			const n = 40_000;
			// Whole emitted power and the power aimed at the caster box.
			const sum = [0, 0];
			const squares = [0, 0];
			for (let i = 0; i < n; i++) {
				const u = uniformsFrom(random);
				const launch = guided
					? sampleForwardEmissionWithGuide(source, APERTURE, u, guide)
					: sampleForwardEmission(source, APERTURE, u.pos1, u.pos2, u.dir1, u.dir2, u.choice);
				expect(launch.direction[1]).toBeLessThanOrEqual(0);
				const score = launch.scoreRgb[0];
				const values = [score, crosses(launch.origin, launch.direction) ? score : 0];
				values.forEach((value, k) => {
					sum[k]! += value;
					squares[k]! += value * value;
				});
			}
			return sum.map((total, k) => {
				const mean = total / n;
				return { mean, variance: (squares[k]! / n - mean * mean) / n };
			});
		};
		const guided = moments(true, 0x51ce0a01);
		const plain = moments(false, 0x51ce0a02);
		for (const k of [0, 1])
			expect(Math.abs(guided[k]!.mean - plain[k]!.mean)).toBeLessThanOrEqual(
				4 * Math.sqrt(guided[k]!.variance + plain[k]!.variance) + 1e-9 * plain[k]!.mean,
			);
		// The caster-bound power is what the guide exists to sharpen.
		expect(guided[1]!.variance).toBeLessThan(plain[1]!.variance);
	});

	it('derives guide-bound proposal and sampling keys without changing the physical key', () => {
		const source = admittedOne({
			kind: 'distant',
			sourceId: 'recipe-guided',
			cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.02 },
			irradiance: [10, 10, 10],
		});
		const scene = { occurrences: new Map(), epoch: () => null } as unknown as OpticalScene;
		const baseInput = {
			source,
			aperture: APERTURE,
			spectral: { mode: 'rgb-control' as const },
			scene,
			shading: new Map(),
		};
		const plain = deriveForwardProducerRecipe(baseInput);
		const guide = guideFrom([DISTANT_BOX]);
		const geometry = deriveForwardProducerRecipe({ ...baseInput, launchGuide: guide });
		const otherGuide = guideFrom([
			{ ...DISTANT_BOX, max: [0.9, 0.9, 0.9] },
		]);
		const other = deriveForwardProducerRecipe({ ...baseInput, launchGuide: otherGuide });
		expect(geometry.physicalRecipeKey).toBe(plain.physicalRecipeKey);
		expect(geometry.proposalKey).not.toBe(plain.proposalKey);
		expect(geometry.samplingRecipeKey).not.toBe(plain.samplingRecipeKey);
		expect(geometry.pdfFamily).toBe(plain.pdfFamily);
		expect(other.proposalKey).not.toBe(geometry.proposalKey);
		expect(other.samplingRecipeKey).not.toBe(geometry.samplingRecipeKey);

		const mesh = { ...source, kind: 'emissive-mesh' } as unknown as AdmittedForwardSource;
		expect(() =>
			deriveForwardProducerRecipe({ ...baseInput, source: mesh, launchGuide: guide }),
		).toThrow(/unsupported-launch-guide-source/);
	});

	it('rejects forged guides, unsupported sources and shared-provenance guides', () => {
		const point = admittedOne({
			kind: 'point',
			sourceId: 'point-forged',
			light: { kind: 'point', key: 'point-forged', position: [0, 1, 0], intensity: [100, 100, 100] },
		});
		const mesh = { ...point, kind: 'emissive-mesh' } as unknown as AdmittedForwardSource;
		const guide = guideFrom([POINT_BOX]);
		const forged = { ...guide } as unknown as LaunchGuide;
		expect(isRegisteredLaunchGuide(forged)).toBe(false);
		expect(() =>
			sampleForwardEmissionWithGuide(point, APERTURE, uniformsFrom(rng(1)), forged),
		).toThrow(/unregistered-launch-guide/);
		expect(() =>
			sampleForwardEmissionWithGuide(mesh, APERTURE, uniformsFrom(rng(2)), guide),
		).toThrow(/unsupported-launch-guide-source/);

		const frozen = guideFrom(
			[POINT_BOX],
			frozenPilotProvenance({
				pilotKind: 'discovery',
				pilotMeasurementEpoch: 'pilot-measure-1',
				pilotDesignEpoch: 'pilot-design-1',
				pilotRandomizationIds: ['pilot-rand-discovery-1'],
				discoveryWaveIntervals: [{ wave: 0, firstOrdinal: 0, count: 1024 }],
			}),
		);
		expect(isRegisteredLaunchGuide(frozen)).toBe(true);
		expect(
			validateLaunchGuideAgainstEstimation(frozen, {
				measurementEpoch: 'pilot-measure-1',
				designEpoch: 'est-design-1',
				randomizationIds: ['est-rand-0'],
			}).some((issue) => issue.code === 'shared-measurement-epoch'),
		).toBe(true);
		expect(
			validateLaunchGuideAgainstEstimation(frozen, {
				measurementEpoch: 'est-measure-1',
				designEpoch: 'est-design-1',
				randomizationIds: ['pilot-rand-discovery-1'],
			}).some((issue) => issue.code === 'shared-pilot-randomization'),
		).toBe(true);
		expect(
			validateLaunchGuideAgainstEstimation(frozen, {
				measurementEpoch: 'est-measure-1',
				designEpoch: 'est-design-1',
				randomizationIds: ['est-rand-0'],
			}),
		).toEqual([]);
	});

	it('estimates the same flux from guided and unguided area emitters', () => {
		// Two overlapping boxes, so every target term of the mixture matters.
		const boxes: LaunchBoxGeometry[] = [
			{ targetId: 'a', occurrencePath: 'scene/a', min: [-1, -0.4, -1], max: [0.3, -0.2, 1] },
			{ targetId: 'b', occurrencePath: 'scene/b', min: [-0.3, -0.4, -1], max: [1, -0.2, 1] },
		];
		const guide = guideFrom(boxes);
		const crosses = (origin: readonly number[], direction: readonly number[], box: (typeof boxes)[0]) => {
			let near = 0;
			let far = Infinity;
			for (let axis = 0; axis < 3; axis++) {
				const a = (box.min[axis]! - origin[axis]!) / direction[axis]!;
				const b = (box.max[axis]! - origin[axis]!) / direction[axis]!;
				near = Math.max(near, Math.min(a, b));
				far = Math.min(far, Math.max(a, b));
			}
			return near <= far;
		};
		for (const emitter of [
			{ kind: 'rect', center: [0, 1, 0], u: [0.5, 0, 0], v: [0, 0, 0.5] },
			{ kind: 'disc', center: [0, 1, 0], normal: [0, -1, 0], radius: 0.5 },
		] as const) {
			const source = admittedOne({
				kind: emitter.kind,
				sourceId: `${emitter.kind}-guided`,
				emitter,
				radiance: [1, 1, 1],
			} as unknown as ForwardSourceCandidate);
			const random = rng(0x51ce0009);
			const sums = { plain: [0, 0], guided: [0, 0], dropped: [0, 0] };
			const add = (sum: number[], value: number) => {
				sum[0]! += value;
				sum[1]! += value * value;
			};
			const n = 60_000;
			for (let i = 0; i < n; i++) {
				const u = uniformsFrom(random);
				const plain = sampleForwardEmission(source, APERTURE, u.pos1, u.pos2, u.dir1, u.dir2, u.choice);
				const hits = (sample: { origin: readonly number[]; direction: readonly number[] }) =>
					boxes.some((box) => crosses(sample.origin, sample.direction, box));
				add(sums.plain, hits(plain) ? plain.scoreRgb[0] : 0);
				const guided = sampleForwardEmissionWithGuide(source, APERTURE, u, guide);
				const trace = guided.launchTrace!;
				const score = hits(guided) ? guided.scoreRgb[0] : 0;
				add(sums.guided, score);
				// Mutation: forget the base term of the denominator.
				const targetOnly = trace.mixturePdf - trace.basePdf / 4;
				add(sums.dropped, score > 0 && targetOnly > 0 ? (score * trace.mixturePdf) / targetOnly : 0);
			}
			const mean = (sum: number[]) => sum[0]! / n;
			const error = (sum: number[]) => Math.sqrt((sum[1]! / n - mean(sum) ** 2) / n);
			const gap = (sum: number[]) =>
				Math.abs(mean(sum) - mean(sums.plain)) / Math.hypot(error(sum), error(sums.plain));
			expect(gap(sums.guided)).toBeLessThan(4);
			expect(gap(sums.dropped)).toBeGreaterThan(4);
			expect(error(sums.guided)).toBeLessThan(error(sums.plain));
		}
	});
});
