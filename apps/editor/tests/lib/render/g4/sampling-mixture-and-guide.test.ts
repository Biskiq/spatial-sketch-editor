import { describe, expect, it } from 'vitest';
import {
	MIN_DEFENSIVE_BASE_SHARE,
	createAnnulusTargetComponent,
	createBoundsFaceTargets,
	createCosineHemisphereComponent,
	createDefensiveDirectionMixture,
	createDiscTargetComponent,
	createPlanarAreaTargetComponent,
	createRectTargetComponent,
	createUniformSphereComponent,
	evaluateDefensiveSupportDiagnostics,
	makeProbeDirections,
	planarTargetSupport,
	validateDiscreteDirectionMass,
} from '$lib/render/g4/sampling-proposal';
import { fitDirectionalGuide, isDirectionalGuideCurrent } from '$lib/render/g4/sampling-guide';
import type { Vec3 } from '$lib/render/atmosphere/types';

const ORIGIN: Vec3 = [0, 0, 0];

function integrateSphere(
	pdf: (direction: Vec3) => number,
	samples: number,
): number {
	// Deterministic Fibonacci sphere integration of a density over 4π.
	let sum = 0;
	const goldenAngle = Math.PI * (3 - Math.sqrt(5));
	for (let index = 0; index < samples; index += 1) {
		const z = 1 - (2 * (index + 0.5)) / samples;
		const r = Math.sqrt(Math.max(0, 1 - z * z));
		const phi = goldenAngle * index;
		sum += pdf([r * Math.cos(phi), r * Math.sin(phi), z]);
	}
	return (sum / samples) * 4 * Math.PI;
}

describe('G4 Stage 5a · Defensive directional mixtures and projected-area targets', () => {
	it('matches base-area Jacobian densities and rejects zero-support or singular targets', () => {
		const disc = createDiscTargetComponent('disc', ORIGIN, {
			center: [0, 0, 2],
			normal: [0, 0, -1],
			radius: 0.25,
		});
		const sample = disc.sample(0.3, 0.7, 0.4);
		expect(disc.pdf(sample.direction)).toBeCloseTo(sample.pdf, 12);
		expect(sample.pdf).toBeGreaterThan(0);
		const alpha = Math.atan(0.25 / 2);
		const cosAlpha = Math.cos(alpha);
		let integral = 0;
		const steps = 512;
		for (let index = 0; index < steps; index += 1) {
			const cosTheta = cosAlpha + ((index + 0.5) / steps) * (1 - cosAlpha);
			const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
			const direction: Vec3 = [sinTheta, 0, cosTheta];
			integral += disc.pdf(direction) * 2 * Math.PI * ((1 - cosAlpha) / steps);
		}
		expect(integral).toBeCloseTo(1, 4);

		const rect = createRectTargetComponent('rect', ORIGIN, {
			kind: 'rect',
			center: [0, 0, 1],
			u: [0.5, 0, 0],
			v: [0, -0.5, 0],
		});
		const rectSample = rect.sample(0.2, 0.8, 0.5);
		expect(rect.pdf(rectSample.direction)).toBeCloseTo(rectSample.pdf, 12);
		expect(integrateSphere((direction) => rect.pdf(direction), 20000)).toBeCloseTo(1, 1);

		const annulus = createAnnulusTargetComponent('ring', ORIGIN, {
			center: [0, 0, 2],
			normal: [0, 0, -1],
			innerRadius: 0.1,
			outerRadius: 0.5,
		});
		const annulusSample = annulus.sample(0.4, 0.6, 0.3);
		expect(annulus.pdf(annulusSample.direction)).toBeCloseTo(annulusSample.pdf, 12);
		expect(integrateSphere((direction) => annulus.pdf(direction), 40000)).toBeCloseTo(1, 1);

		expect(() =>
			createPlanarAreaTargetComponent({
				id: 'zero',
				origin: ORIGIN,
				shape: {
					kind: 'disc',
					center: [0, 0, 1],
					normal: [0, 0, -1],
					radius: 0,
				},
			}),
		).toThrow('zero-area');
		expect(() =>
			createPlanarAreaTargetComponent({
				id: 'back',
				origin: ORIGIN,
				shape: {
					kind: 'disc',
					center: [0, 0, 1],
					normal: [0, 0, 1],
					radius: 0.5,
				},
			}),
		).toThrow('zero-support-backface');
		expect(
			planarTargetSupport(
				{
					kind: 'annulus',
					center: [0, 0, 1],
					normal: [0, 0, -1],
					innerRadius: 0.2,
					outerRadius: 0.1,
				},
				ORIGIN,
			).kind,
		).toBe('zero-area');
		expect(
			planarTargetSupport(
				{
					kind: 'disc',
					center: [0, 0, 0],
					normal: [0, 0, -1],
					radius: 0.5,
				},
				ORIGIN,
			).kind,
		).toBe('singular');
		expect(() =>
			createPlanarAreaTargetComponent({
				id: 'in-plane',
				origin: ORIGIN,
				shape: {
					kind: 'disc',
					center: [0, 0, 0],
					normal: [0, 0, -1],
					radius: 0.5,
				},
			}),
		).toThrow('singular');
		expect(validateDiscreteDirectionMass({ id: 'd', direction: [0, 0, 1], probability: 0.5 }).ok).toBe(
			true,
		);
		expect(
			validateDiscreteDirectionMass({ id: 'd', direction: [0, 0, 0], probability: 1.2 }).ok,
		).toBe(false);
	});

	it('builds geometry-projected bounds faces visible from the launch origin', () => {
		const front = createBoundsFaceTargets([0, 0, -3], {
			min: [-1, -1, -1],
			max: [1, 1, 1],
		});
		expect(front).toHaveLength(1);
		expect(front[0]!.id).toContain('nz');
		const corner = createBoundsFaceTargets([3, 3, 3], {
			min: [-1, -1, -1],
			max: [1, 1, 1],
		});
		expect(corner).toHaveLength(3);
		const inside = createBoundsFaceTargets([0, 0, 0], {
			min: [-1, -1, -1],
			max: [1, 1, 1],
		});
		expect(inside).toHaveLength(0);
		for (const target of front) {
			const sample = target.sample(0.2, 0.3, 0.4);
			expect(target.pdf(sample.direction)).toBeCloseTo(sample.pdf, 12);
		}
	});

	it('keeps defensive support and overlapping component sums exact with bound diagnostics', () => {
		const base = createUniformSphereComponent();
		const targetA = createDiscTargetComponent('disc-a', ORIGIN, {
			center: [0, 0, 2],
			normal: [0, 0, -1],
			radius: 0.4,
		});
		const targetB = createDiscTargetComponent('disc-b', ORIGIN, {
			center: [0, 0, 2],
			normal: [0, 0, -1],
			radius: 0.2,
		});
		const mixture = createDefensiveDirectionMixture({
			id: 'mix',
			base,
			baseShare: MIN_DEFENSIVE_BASE_SHARE,
			targets: [
				{ component: targetA, weight: 1 },
				{ component: targetB, weight: 1 },
			],
		});
		const probes = makeProbeDirections({ count: 256, seed: 42 });
		const diagnostics = evaluateDefensiveSupportDiagnostics(mixture, probes);
		expect(diagnostics.supportGuaranteed).toBe(true);
		expect(diagnostics.boundBaseOverMixture).toBe(4);
		expect(diagnostics.maxBaseOverMixture).toBeLessThanOrEqual(4 + 1e-9);
		expect(diagnostics.minMixtureDensity).toBeGreaterThan(0);
		expect(mixture.targets.map((entry) => entry.alpha)).toEqual([0.5, 0.5]);

		// Overlap adds both component densities, weighted by selection probability.
		const insideBoth: Vec3 = normalize([0.05, 0.02, 1]);
		const expected =
			0.25 * base.pdf(insideBoth) + 0.75 * (0.5 * targetA.pdf(insideBoth) + 0.5 * targetB.pdf(insideBoth));
		expect(mixture.pdf(insideBoth)).toBeCloseTo(expected, 12);
		const sample = mixture.sample(0.5, 0.3, 0.6, 0.2);
		expect(sample.pdf).toBeCloseTo(mixture.pdf(sample.direction), 12);
		expect(sample.componentId).toBe('disc-a');
		// Selection probabilities follow baseShare and target weights.
		let baseCount = 0;
		let aCount = 0;
		const total = 4000;
		for (let index = 0; index < total; index += 1) {
			const chosen = mixture.sample(
				(index + 0.5) / total,
				((index * 37) % total) / total,
				((index * 91) % total) / total,
				0.5,
			);
			if (chosen.componentId === 'uniform-sphere') baseCount += 1;
			if (chosen.componentId === 'disc-a') aCount += 1;
		}
		expect(Math.abs(baseCount / total - 0.25)).toBeLessThan(0.03);
		expect(Math.abs(aCount / total - 0.375)).toBeLessThan(0.03);

		expect(() =>
			createDefensiveDirectionMixture({
				id: 'bad-floor',
				base,
				baseShare: 0.1,
				targets: [],
			}),
		).toThrow('baseShare');
		expect(() =>
			createDefensiveDirectionMixture({
				id: 'bad-target',
				base,
				baseShare: 0.25,
				targets: [{ component: base, weight: 1 }],
			}),
		).toThrow('Duplicate');
		// A learned table with zero density in a bin still receives defensive support.
		const guide = fitDirectionalGuide({
			id: 'unseen',
			axis: [0, 0, 1],
			rows: 2,
			cols: 2,
			floorShare: 0,
			trainingSamples: [{ direction: [0, 0, 1], weight: 1 }],
			trainingProvenance: 'probe',
		});
		const learnedMixture = createDefensiveDirectionMixture({
			id: 'learned-mix',
			base,
			baseShare: 0.25,
			targets: [{ component: guide, weight: 1 }],
		});
		const darkDirection: Vec3 = normalize([0.8, 0.3, 0.3]);
		expect(guide.pdf(darkDirection)).toBe(0);
		expect(learnedMixture.pdf(darkDirection)).toBeGreaterThanOrEqual(0.25 * base.pdf(darkDirection));
		expect(evaluateDefensiveSupportDiagnostics(learnedMixture, [darkDirection]).supportGuaranteed).toBe(
			true,
		);
	});

	it('normalizes a frozen pilot guide, provides a floor and enforces provenance invalidation', () => {
		const training = [];
		for (let index = 0; index < 200; index += 1) {
			const phi = index * 0.37;
			training.push({
				direction: normalize([0.3 * Math.cos(phi), 0.3 * Math.sin(phi), 1]) as Vec3,
				weight: 1 + (index % 5),
			});
		}
		const guide = fitDirectionalGuide({
			id: 'launch',
			axis: [0, 0, 1],
			rows: 8,
			cols: 16,
			floorShare: 0.1,
			smoothingPasses: 1,
			trainingSamples: training,
			trainingProvenance: 'target-gen-1',
			pilotRootCount: 512,
		});
		expect(guide.key).toContain('target-gen-1');
		expect(guide.stats.cellsWithPilotSupport).toBeGreaterThan(0);
		expect(guide.stats.minDensity).toBeGreaterThan(0);
		expect(guide.stats.minDensityOverUniform).toBeGreaterThan(0.05);
		expect(isDirectionalGuideCurrent(guide, 'target-gen-1')).toBe(true);
		expect(isDirectionalGuideCurrent(guide, 'target-gen-2')).toBe(false);
		let integral = 0;
		const rows = 160;
		const cols = 160;
		for (let j = 0; j < rows; j += 1) {
			const cos = (j + 0.5) / rows;
			const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
			for (let i = 0; i < cols; i += 1) {
				const phi = ((i + 0.5) / cols) * 2 * Math.PI;
				integral += guide.pdf([sin * Math.cos(phi), sin * Math.sin(phi), cos]) * (2 * Math.PI / (rows * cols));
			}
		}
		expect(integral).toBeCloseTo(1, 2);
		const sample = guide.sample(0.6, 0.4, 0.8);
		expect(sample.pdf).toBeCloseTo(guide.pdf(sample.direction), 12);
		// Upper cell boundaries stay inside the selected cell and reject u >= 1.
		expect(() => guide.sample(0.4, 1, 0.5)).toThrow('[0, 1)');
		expect(() => guide.sample(0.4, 0.5, 1)).toThrow('[0, 1)');
		const cellArea = (2 * Math.PI / guide.cols) * ((guide.cosMax - guide.cosMin) / guide.rows);
		let cumulative = 0;
		for (let cell = 0; cell < guide.cellDensity.length; cell += 1) {
			const probability = guide.cellDensity[cell]! * cellArea;
			const middle = cumulative + 0.5 * probability;
			cumulative += probability;
			const boundarySample = guide.sample(middle, 1 - 1e-12, 1 - 1e-12);
			expect(boundarySample.pdf).toBeCloseTo(guide.pdf(boundarySample.direction), 12);
		}
		const other = fitDirectionalGuide({
			id: 'launch',
			axis: [0, 0, 1],
			rows: 8,
			cols: 16,
			floorShare: 0.1,
			smoothingPasses: 1,
			trainingSamples: training,
			trainingProvenance: 'target-gen-2',
		});
		expect(other.key).not.toBe(guide.key);
		expect(() =>
			fitDirectionalGuide({
				id: '',
				axis: [0, 1, 0],
				rows: 4,
				cols: 4,
				floorShare: 0.1,
				trainingSamples: [],
				trainingProvenance: 'x',
			}),
		).toThrow('id');
		expect(createCosineHemisphereComponent([0, 0, 1]).pdf([0, 0, 1])).toBeCloseTo(1 / Math.PI, 12);
	});
});

function normalize(direction: Vec3): Vec3 {
	const length = Math.hypot(direction[0], direction[1], direction[2]);
	return [direction[0] / length, direction[1] / length, direction[2] / length];
}
