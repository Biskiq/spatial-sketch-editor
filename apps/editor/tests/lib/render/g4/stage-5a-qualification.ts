/**
 * G4 Stage 5a · deterministic, reproducible sampling qualification report.
 *
 * Compares IID, Owen-scrambled RQMC, defensive geometric/learned proposals,
 * variance-balanced allocation, bounded splitting and source stratification
 * on declared synthetic controls with independent randomizations. Reports
 * matched-quality evidence, total costs, systematic bounds and candidate
 * dispositions. Not production code and not a second qualification framework;
 * prints the report via `tests/e2e/g4-stage-5a/run.ts`.
 */
import type { Vec3 } from '$lib/render/atmosphere/types';
import { createRootRandomStream } from '$lib/render/g4/forward-rng';
import {
	allocateVarianceBalanced,
	allocationCost,
	allocationVariance,
} from '$lib/render/g4/sampling-allocation';
import { fitDirectionalGuide, isDirectionalGuideCurrent } from '$lib/render/g4/sampling-guide';
import {
	inferReplicateMeans,
	meanConfidenceInterval95,
	pairedBootstrapMeanInterval,
	transformCovarianceUpper,
	weightTailDiagnostics,
} from '$lib/render/g4/sampling-inference';
import {
	MIN_DEFENSIVE_BASE_SHARE,
	createAnnulusTargetComponent,
	createBoundsFaceTargets,
	createDefensiveDirectionMixture,
	createDiscTargetComponent,
	createRectTargetComponent,
	createUniformSphereComponent,
	evaluateDefensiveSupportDiagnostics,
	makeProbeDirections,
} from '$lib/render/g4/sampling-proposal';
import { createRqmcRootStream, createSobolOwenSampler } from '$lib/render/g4/sampling-rqmc';
import {
	executeBoundedSplit,
	selectSplitFanout,
	varianceOfEquicorrelatedAverage,
} from '$lib/render/g4/sampling-splitting';
import {
	createUniformGridStrata,
	estimateStratifiedBundle,
	sampleUniformGridPoint,
} from '$lib/render/g4/sampling-stratification';
import { makeSamplingPlan, makeSnapshot } from './g4-fixtures';

const PI = Math.PI;
const TWO_PI = 2 * PI;
const REPLICATES = 8;

export const STAGE_5A_GATES = {
	minRandomizations: REPLICATES,
	defensiveBaseShareMin: 0.25,
	defensiveSupportBoundMax: 4,
	mixtureFillRatioMax: 0.55,
	guideFloorMinDensityOverUniformMin: 0.05,
	rqmcSmoothVarianceRatioMax: 0.5,
	rqmcRoughVarianceRatioMax: 0.9,
	allocationVarianceRatioMax: 0.75,
	splittingVarianceRatioMax: 0.75,
	stratificationSmoothVarianceRatioMax: 0.4,
	stratificationRoughVarianceRatioMax: 0.9,
	correlationVarianceRatioMax: 0.85,
	tailVarianceRatioMin: 1.5,
} as const;

export type Stage5aInterval = {
	readonly lower: number;
	readonly upper: number;
	readonly halfWidth: number;
};

export type Stage5aConfidence = {
	readonly mean: number;
	readonly lower: number;
	readonly upper: number;
	readonly halfWidth: number;
	readonly sampleVariance: number;
	readonly tCritical: number;
};

export type Stage5aArmMetric = {
	readonly id: string;
	readonly exact: number;
	readonly systematicBound: number;
	readonly meanEstimate: number;
	readonly estimateInterval95: Stage5aConfidence;
	readonly bias: number;
	readonly mse: number;
	readonly mseInterval95: Stage5aConfidence;
	readonly rmse: number;
	readonly perReplicateMse: readonly number[];
	readonly rootsPerRandomization: number;
	readonly trialsPerRandomization: number;
};

export type Stage5aDisposition = {
	readonly obligation: string;
	readonly decision: 'selected' | 'retained-control' | 'retired' | 'conditional';
	readonly rationale: string;
};

function createRng(seed: number): () => number {
	let state = (seed >>> 0) || 0x9e3779b9;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function seedFor(...parts: readonly (string | number)[]): number {
	let hash = 0x811c9dc5;
	const text = parts.join('|');
	for (let index = 0; index < text.length; index += 1) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash >>> 0;
}

function nextNormal(rng: () => number): number {
	const u1 = Math.max(1e-12, rng());
	const u2 = rng();
	return Math.sqrt(-2 * Math.log(u1)) * Math.cos(TWO_PI * u2);
}

function confidenceFrom(values: readonly number[]): Stage5aConfidence {
	const interval = meanConfidenceInterval95(values);
	return {
		mean: interval.mean,
		lower: interval.lower,
		upper: interval.upper,
		halfWidth: interval.halfWidth,
		sampleVariance: interval.sampleVariance,
		tCritical: interval.tCritical,
	};
}

function armMetric(
	id: string,
	exact: number,
	systematicBound: number,
	perReplicateEstimates: readonly number[],
	perReplicateMse: readonly number[],
	rootsPerRandomization: number,
	trialsPerRandomization: number,
): Stage5aArmMetric {
	const estimate = confidenceFrom(perReplicateEstimates);
	const mse = confidenceFrom(perReplicateMse);
	return {
		id,
		exact,
		systematicBound,
		meanEstimate: estimate.mean,
		estimateInterval95: estimate,
		bias: estimate.mean - exact,
		mse: mse.mean,
		mseInterval95: mse,
		rmse: Math.sqrt(Math.max(0, mse.mean)),
		perReplicateMse,
		rootsPerRandomization,
		trialsPerRandomization,
	};
}

function pairedDifference(
	first: readonly number[],
	second: readonly number[],
	seed: number,
): {
	readonly meanDifference: number;
	readonly tInterval95: Stage5aInterval;
	readonly bootstrapInterval95: Stage5aInterval;
	readonly probabilityPositive: number;
	readonly perReplicateDifferences: readonly number[];
} {
	const differences = first.map((value, index) => value - second[index]!);
	const interval = meanConfidenceInterval95(differences);
	const bootstrap = pairedBootstrapMeanInterval(first, second, { resamples: 800, seed });
	return {
		meanDifference: interval.mean,
		tInterval95: {
			lower: interval.lower,
			upper: interval.upper,
			halfWidth: interval.halfWidth,
		},
		bootstrapInterval95: {
			lower: bootstrap.lower,
			upper: bootstrap.upper,
			halfWidth: 0.5 * (bootstrap.upper - bootstrap.lower),
		},
		probabilityPositive: bootstrap.probabilityPositive,
		perReplicateDifferences: differences,
	};
}

function normalize(direction: Vec3): Vec3 {
	const length = Math.hypot(direction[0], direction[1], direction[2]);
	return [direction[0] / length, direction[1] / length, direction[2] / length];
}

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function smoothIntegrand4(u: readonly number[]): number {
	let product = 1;
	for (let dimension = 0; dimension < 4; dimension += 1) {
		product *= 1 + 0.85 * Math.cos(TWO_PI * (4 - dimension) * u[dimension]!);
	}
	return product;
}

function roughIntegrand2(u: readonly number[]): number {
	return u[0]! < 0.3 && u[1]! < 0.8 ? 1 : 0;
}

function iidEstimate(
	seed: number,
	roots: number,
	dimensions: number,
	integrand: (u: readonly number[]) => number,
): number {
	const rng = createRng(seed);
	const point = new Array<number>(dimensions);
	let sum = 0;
	for (let index = 0; index < roots; index += 1) {
		for (let dimension = 0; dimension < dimensions; dimension += 1)
			point[dimension] = rng();
		sum += integrand(point);
	}
	return sum / roots;
}

function rqmcEstimate(
	seedKey: string,
	roots: number,
	dimensions: number,
	integrand: (u: readonly number[]) => number,
	dimensionOrder?: readonly number[],
): number {
	const sampler = createSobolOwenSampler({ seedKey });
	const point = new Array<number>(dimensions);
	let sum = 0;
	for (let index = 0; index < roots; index += 1) {
		for (let dimension = 0; dimension < dimensions; dimension += 1) {
			const sourceDimension = dimensionOrder ? dimensionOrder[dimension]! : dimension;
			point[dimension] = sampler.sample(index, sourceDimension);
		}
		sum += integrand(point);
	}
	return sum / roots;
}

function qualifyRqmc() {
	const smoothExact = 1;
	const roughExact = 0.3 * 0.8;
	const roots = 1024;
	const iidSmoothEstimates: number[] = [];
	const rqmcSmoothEstimates: number[] = [];
	const misalignedSmoothEstimates: number[] = [];
	const iidRoughEstimates: number[] = [];
	const rqmcRoughEstimates: number[] = [];
	const iidSmoothMse: number[] = [];
	const rqmcSmoothMse: number[] = [];
	const misalignedSmoothMse: number[] = [];
	const iidRoughMse: number[] = [];
	const rqmcRoughMse: number[] = [];
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		const iidSeed = seedFor('stage5a', 'rqmc', 'iid', rep);
		const scrambleKey = `stage5a-rqmc-rep-${rep}`;
		const iidSmooth = iidEstimate(iidSeed, roots, 4, smoothIntegrand4);
		const rqmcSmooth = rqmcEstimate(scrambleKey, roots, 4, smoothIntegrand4);
		// Misaligned control: map the integrand onto the next bounce-stride
		// dimension block instead of the launch block. Low-dimension
		// permutations remain well-stratified under Joe–Kuo 2D nets, so a
		// higher non-launch block is the meaningful misalignment control.
		const misaligned = rqmcEstimate(scrambleKey, roots, 4, smoothIntegrand4, [8, 9, 10, 11]);
		const iidRough = iidEstimate(iidSeed ^ 0x51ed270b, roots, 2, roughIntegrand2);
		const rqmcRough = rqmcEstimate(scrambleKey, roots, 2, roughIntegrand2);
		iidSmoothEstimates.push(iidSmooth);
		rqmcSmoothEstimates.push(rqmcSmooth);
		misalignedSmoothEstimates.push(misaligned);
		iidRoughEstimates.push(iidRough);
		rqmcRoughEstimates.push(rqmcRough);
		iidSmoothMse.push((iidSmooth - smoothExact) ** 2);
		rqmcSmoothMse.push((rqmcSmooth - smoothExact) ** 2);
		misalignedSmoothMse.push((misaligned - smoothExact) ** 2);
		iidRoughMse.push((iidRough - roughExact) ** 2);
		rqmcRoughMse.push((rqmcRough - roughExact) ** 2);
	}
	const prefixRoots = [64, 256, 1024] as const;
	const prefixMse: Record<string, number[][]> = {
		'iid-smooth': prefixRoots.map(() => []),
		'rqmc-smooth': prefixRoots.map(() => []),
		'iid-rough': prefixRoots.map(() => []),
		'rqmc-rough': prefixRoots.map(() => []),
	};
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		const iidSeed = seedFor('stage5a', 'rqmc', 'iid', rep);
		const rng = createRng(iidSeed);
		const smoother: number[] = [];
		for (let index = 0; index < 1024; index += 1) {
			const u = [rng(), rng(), rng(), rng()];
			smoother.push(smoothIntegrand4(u));
		}
		const roughRng = createRng(iidSeed ^ 0x51ed270b);
		const rougher: number[] = [];
		for (let index = 0; index < 1024; index += 1)
			rougher.push(roughIntegrand2([roughRng(), roughRng()]));
		const sampler = createSobolOwenSampler({ seedKey: `stage5a-rqmc-rep-${rep}` });
		const rqSmooth: number[] = [];
		const rqRough: number[] = [];
		for (let index = 0; index < 1024; index += 1) {
			rqSmooth.push(
				smoothIntegrand4([
					sampler.sample(index, 0),
					sampler.sample(index, 1),
					sampler.sample(index, 2),
					sampler.sample(index, 3),
				]),
			);
			rqRough.push(roughIntegrand2([sampler.sample(index, 0), sampler.sample(index, 1)]));
		}
		for (const [index, count] of prefixRoots.entries()) {
			const mean = (values: number[]) =>
				values.slice(0, count).reduce((sum, value) => sum + value, 0) / count;
			prefixMse['iid-smooth']![index]!.push((mean(smoother) - smoothExact) ** 2);
			prefixMse['rqmc-smooth']![index]!.push((mean(rqSmooth) - smoothExact) ** 2);
			prefixMse['iid-rough']![index]!.push((mean(rougher) - roughExact) ** 2);
			prefixMse['rqmc-rough']![index]!.push((mean(rqRough) - roughExact) ** 2);
		}
	}
	const meanPrefixMse = (key: string, index: number) =>
		prefixMse[key]![index]!.reduce((sum, value) => sum + value, 0) / REPLICATES;
	const prefixProgression = prefixRoots.map((count, index) => ({
		roots: count,
		iidSmoothMse: meanPrefixMse('iid-smooth', index),
		rqmcSmoothMse: meanPrefixMse('rqmc-smooth', index),
		iidRoughMse: meanPrefixMse('iid-rough', index),
		rqmcRoughMse: meanPrefixMse('rqmc-rough', index),
	}));

	// Planned stream invariants: fixed dimension skip map, chunk/reorder/restart
	// invariance, child/rejection stream separation and independent replicates.
	const snapshot = makeSnapshot();
	const plan = makeSamplingPlan(snapshot, {
		replicates: Array.from({ length: 4 }, (_, index) => ({
			replicateId: `rqmc-rep-${index}`,
			randomizationId: `scramble-${index}`,
		})),
		plannedIntervals: Array.from({ length: 4 }, (_, index) => ({
			replicateId: `rqmc-rep-${index}`,
			sequenceId: 'seq-0',
			firstOrdinal: 0,
			count: 64,
			samplingLaw: {
				kind: 'rqmc-prefix' as const,
				lawKey: 'rqmc-owen-v1',
				scrambleKind: 'owen',
			},
		})),
	});
	const forward = Array.from({ length: 16 }, (_, ordinal) =>
		createRqmcRootStream(plan, 'rqmc-rep-0', ordinal).launch('source-direction-u'),
	);
	const reordered = Array.from({ length: 16 }, (_, index) => 15 - index)
		.map((ordinal) => createRqmcRootStream(plan, 'rqmc-rep-0', ordinal).launch('source-direction-u'))
		.reverse();
	const restarted = Array.from({ length: 16 }, (_, ordinal) =>
		createRootRandomStream(plan, 'rqmc-rep-0', ordinal).launch('source-direction-u'),
	);
	const root = createRqmcRootStream(plan, 'rqmc-rep-0', 3);
	const baseBounce = root.bounce(1, 'direction-u');
	const splitBounce = root.bounce(1, 'direction-u', { splitAncestry: [0] });
	const laneBounce = root.bounce(1, 'direction-u', { lane: 1 });
	const rejection = root.launch('source-position-u', 0, 2);
	const skippedDimension = createSobolOwenSampler({ seedKey: 'skip-map-check' });
	const dimensionBefore = skippedDimension.sample(9, 13);
	skippedDimension.sample(9, 0);
	skippedDimension.sample(9, 4);
	const dimensionAfter = skippedDimension.sample(9, 13);
	const independentReplicateValue = createRqmcRootStream(plan, 'rqmc-rep-1', 0).launch(
		'source-direction-u',
	);
	const prefixSamplerShort = createSobolOwenSampler({ seedKey: 'prefix-check' });
	const prefixShort = Array.from({ length: 16 }, (_, index) =>
		prefixSamplerShort.sample(index, 1),
	);
	const prefixSamplerLong = createSobolOwenSampler({ seedKey: 'prefix-check' });
	const prefixNested = Array.from({ length: 64 }, (_, index) =>
		prefixSamplerLong.sample(index, 1),
	).every((value, index) => index >= 16 || value === prefixShort[index]);
	const plannedInvariants = {
		chunkReorderRestartExact: forward.every(
			(value, index) => value === reordered[index] && value === restarted[index],
		),
		dimensionSkipExact: dimensionBefore === dimensionAfter,
		childSplitSeparated: splitBounce !== baseBounce,
		laneSeparated: laneBounce !== baseBounce,
		rejectionSeparated: rejection !== root.launch('source-position-u'),
		replicateScrambleSeparated:
			independentReplicateValue !==
			createRqmcRootStream(plan, 'rqmc-rep-0', 0).launch('source-direction-u'),
		prefixValuesNested: prefixNested,
	};
	const iidSmooth = armMetric(
		'iid-smooth',
		smoothExact,
		0,
		iidSmoothEstimates,
		iidSmoothMse,
		roots,
		1,
	);
	const rqmcSmooth = armMetric(
		'rqmc-smooth',
		smoothExact,
		0,
		rqmcSmoothEstimates,
		rqmcSmoothMse,
		roots,
		1,
	);
	const misaligned = armMetric(
		'misaligned-rqmc-smooth',
		smoothExact,
		0,
		misalignedSmoothEstimates,
		misalignedSmoothMse,
		roots,
		1,
	);
	const iidRough = armMetric(
		'iid-rough',
		roughExact,
		0,
		iidRoughEstimates,
		iidRoughMse,
		roots,
		1,
	);
	const rqmcRough = armMetric(
		'rqmc-rough',
		roughExact,
		0,
		rqmcRoughEstimates,
		rqmcRoughMse,
		roots,
		1,
	);
	const smoothVarianceRatio = rqmcSmooth.mse / iidSmooth.mse;
	const roughVarianceRatio = rqmcRough.mse / iidRough.mse;
	const misalignedRatio = misaligned.mse / rqmcSmooth.mse;
	const prefixMonotone =
		prefixProgression.every((entry, index) =>
			index === 0
				? true
				: entry.rqmcSmoothMse <= prefixProgression[index - 1]!.rqmcSmoothMse * 1.05,
		);
	return {
		exact: { smooth: smoothExact, rough: roughExact },
		rootsPerRandomization: roots,
		replicates: REPLICATES,
		arms: { iidSmooth, rqmcSmooth, misalignedSmooth: misaligned, iidRough, rqmcRough },
		pairedSmoothImprovement: pairedDifference(rqmcSmoothMse, iidSmoothMse, 501),
		pairedRoughImprovement: pairedDifference(rqmcRoughMse, iidRoughMse, 502),
		smoothVarianceRatio,
		roughVarianceRatio,
		misalignedRatio,
		prefixProgression,
		prefixMonotone,
		plannedInvariants,
		gates: {
			smoothGainPassed: smoothVarianceRatio <= STAGE_5A_GATES.rqmcSmoothVarianceRatioMax,
			roughGainPassed: roughVarianceRatio <= STAGE_5A_GATES.rqmcRoughVarianceRatioMax,
			misalignedControlWorse: misalignedRatio > 1,
			invariantsPassed:
				plannedInvariants.chunkReorderRestartExact &&
				plannedInvariants.dimensionSkipExact &&
				plannedInvariants.childSplitSeparated &&
				plannedInvariants.laneSeparated &&
				plannedInvariants.rejectionSeparated &&
				plannedInvariants.replicateScrambleSeparated &&
				prefixMonotone,
		},
	};
}

function integrateTargetSupport(
	component: {
		readonly sample: (u1: number, u2: number, u3: number) => {
			readonly direction: Vec3;
			readonly pdf: number;
		};
	},
	plane?: {
		readonly area: number;
		readonly center: Vec3;
		readonly normal: Vec3;
	},
): { readonly solidAngle: number; readonly normalizationIntegral: number | null } {
	// Uniform (u1,u2) over a planar target maps uniformly over target area.
	// Averaging 1/p_omega recovers solid angle; averaging p_omega * jacobian
	// times area recovers the normalized angular integral when the plane is given.
	let solidAngleSum = 0;
	let normalizationSum = 0;
	let count = 0;
	const steps = 48;
	for (let i = 0; i < steps; i += 1) {
		for (let j = 0; j < steps; j += 1) {
			const sample = component.sample((i + 0.5) / steps, (j + 0.5) / steps, 0.5);
			if (sample.pdf > 0) {
				solidAngleSum += 1 / sample.pdf;
				if (plane) {
					const cosLight = -dot(plane.normal, sample.direction);
					const numerator = dot(plane.normal, [
						-plane.center[0],
						-plane.center[1],
						-plane.center[2],
					]);
					const distance = cosLight > 0 ? numerator / cosLight : 0;
					if (distance > 0)
						normalizationSum += (sample.pdf * cosLight * plane.area) / (distance * distance);
				}
			}
			count += 1;
		}
	}
	return {
		solidAngle: solidAngleSum / count,
		normalizationIntegral: plane ? normalizationSum / count : null,
	};
}

function qualifyDirectionalProposals() {
	const origin: Vec3 = [0, 0, 0];
	const base = createUniformSphereComponent();
	const tinyDisc = createDiscTargetComponent('tiny-disc', origin, {
		center: [0, 0, 2],
		normal: [0, 0, -1],
		radius: 0.08,
	});
	const rect = createRectTargetComponent('rect-aperture', origin, {
		kind: 'rect',
		center: [0, 0, 2],
		u: [0.3, 0, 0],
		v: [0, -0.2, 0],
	});
	const annulus = createAnnulusTargetComponent('annulus-aperture', origin, {
		center: [0, 0, 2],
		normal: [0, 0, -1],
		innerRadius: 0.08,
		outerRadius: 0.16,
	});
	const discExact = 2 * PI * (1 - 2 / Math.sqrt(4 + 0.08 * 0.08));
	const planeNormal: Vec3 = [0, 0, -1];
	const rectPlane = { area: 4 * 0.3 * 0.2, center: [0, 0, 2] as Vec3, normal: planeNormal };
	const discPlane = { area: PI * 0.08 * 0.08, center: [0, 0, 2] as Vec3, normal: planeNormal };
	const annulusPlane = {
		area: PI * (0.16 * 0.16 - 0.08 * 0.08),
		center: [0, 0, 2] as Vec3,
		normal: planeNormal,
	};
	const rectSolid = integrateTargetSupport(rect, rectPlane);
	const annulusExact =
		2 * PI *
		(2 / Math.sqrt(4 + 0.08 * 0.08) - 2 / Math.sqrt(4 + 0.16 * 0.16));
	// Normalization error measures the integrated angular density on the actual
	// target-area Jacobian, not only overlap with a hand-computed direction.
	const discIntegration = integrateTargetSupport(tinyDisc, discPlane);
	const rectIntegration = integrateTargetSupport(rect, rectPlane);
	const annulusIntegration = integrateTargetSupport(annulus, annulusPlane);
	const normalizationChecks = [
		{
			id: tinyDisc.id,
			solidAngle: discExact,
			measuredSolidAngle: discIntegration.solidAngle,
			normalizationIntegral: discIntegration.normalizationIntegral ?? 0,
			normalizationError: Math.abs(1 - (discIntegration.normalizationIntegral ?? 0)),
		},
		{
			id: rect.id,
			solidAngle: rectSolid.solidAngle,
			measuredSolidAngle: rectIntegration.solidAngle,
			normalizationIntegral: rectIntegration.normalizationIntegral ?? 0,
			normalizationError: Math.abs(1 - (rectIntegration.normalizationIntegral ?? 0)),
		},
		{
			id: annulus.id,
			solidAngle: annulusExact,
			measuredSolidAngle: annulusIntegration.solidAngle,
			normalizationIntegral: annulusIntegration.normalizationIntegral ?? 0,
			normalizationError: Math.abs(1 - (annulusIntegration.normalizationIntegral ?? 0)),
		},
	];
	const probeDirections = makeProbeDirections({ count: 512, seed: 77 });
	const mixtureDisc = createDefensiveDirectionMixture({
		id: 'defensive-disc',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: tinyDisc, weight: 1 }],
	});
	const supportDiagnostics = evaluateDefensiveSupportDiagnostics(mixtureDisc, probeDirections);
	const overlapMixture = createDefensiveDirectionMixture({
		id: 'overlap',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [
			{ component: tinyDisc, weight: 1 },
			{ component: createDiscTargetComponent('overlap-disc', origin, {
				center: [0, 0, 2],
				normal: [0, 0, -1],
				radius: 0.04,
			}), weight: 1 },
		],
	});
	const overlapDirection: Vec3 = normalize([0.01, 0.005, 1]);
	const overlapComponentSum =
		overlapMixture.targets[0]!.alpha * tinyDisc.pdf(overlapDirection) +
		overlapMixture.targets[1]!.alpha *
			createDiscTargetComponent('overlap-disc', origin, {
				center: [0, 0, 2],
				normal: [0, 0, -1],
				radius: 0.04,
			}).pdf(overlapDirection);
	const overlapExpected =
		(1 - overlapMixture.baseShare) * overlapComponentSum +
		overlapMixture.baseShare * base.pdf(overlapDirection);
	const overlapPdfExact = Math.abs(overlapMixture.pdf(overlapDirection) - overlapExpected);
	const sampleConsistency = [tinyDisc, rect, annulus].map((component) => {
		let maxRelative = 0;
		for (let index = 0; index < 64; index += 1) {
			const sample = component.sample(
				(iToUnit(index, 7)),
				iToUnit(index, 13),
				0.37,
			) as { readonly direction: Vec3; readonly pdf: number };
			const evaluated = component.pdf(sample.direction);
			maxRelative = Math.max(maxRelative, Math.abs(evaluated - sample.pdf) / sample.pdf);
		}
		return { id: component.id, maxRelativePdfError: maxRelative };
	});
	const boundsFront = createBoundsFaceTargets([0, 0, -3], {
		min: [-1, -1, -1],
		max: [1, 1, 1],
	});
	const boundsCorner = createBoundsFaceTargets([3, 3, 3], {
		min: [-1, -1, -1],
		max: [1, 1, 1],
	});
	const boundsInside = createBoundsFaceTargets([0, 0, 0], {
		min: [-1, -1, -1],
		max: [1, 1, 1],
	});
	const cornerExact = boundsCorner.reduce(
		(sum, component) => sum + integrateTargetSupport(component).solidAngle,
		0,
	);
	// Tiny-aperture flux comparison: base-only, target-only and defensive mixture.
	const tinyExact = discExact;
	const mixtureTiny = createDefensiveDirectionMixture({
		id: 'tiny-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: tinyDisc, weight: 1 }],
	});
	const tinyArms = ['base', 'target', 'mixture'] as const;
	const tinyRepEstimates: Record<string, number[]> = { base: [], target: [], mixture: [] };
	const tinyRepMse: Record<string, number[]> = { base: [], target: [], mixture: [] };
	const tinyRoots = 1024;
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of tinyArms) {
			const rng = createRng(seedFor('stage5a', 'tiny-aperture', arm, rep));
			let hits = 0;
			let sum = 0;
			for (let index = 0; index < tinyRoots; index += 1) {
				let direction: Vec3;
				let pdf: number;
				if (arm === 'base') {
					const sample = base.sample(rng(), rng(), 0.5);
					direction = sample.direction;
					pdf = sample.pdf;
				} else if (arm === 'target') {
					const sample = tinyDisc.sample(rng(), rng(), 0.5) as {
						readonly direction: Vec3;
						readonly pdf: number;
					};
					direction = sample.direction;
					pdf = sample.pdf;
				} else {
					const sample = mixtureTiny.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				}
				if (tinyDisc.pdf(direction) > 0) {
					hits += 1;
					sum += 1 / pdf;
				}
			}
			const estimate = sum / tinyRoots;
			tinyRepEstimates[arm]!.push(estimate);
			tinyRepMse[arm]!.push((estimate - tinyExact) ** 2);
			void hits;
		}
	}
	const tinyMetrics = Object.fromEntries(
		tinyArms.map((arm) => [
			arm,
			armMetric(
				`tiny-${arm}`,
				tinyExact,
				normalizationChecks[0]!.normalizationError * tinyExact,
				tinyRepEstimates[arm]!,
				tinyRepMse[arm]!,
				tinyRoots,
				1,
			),
		]),
	) as Record<(typeof tinyArms)[number], Stage5aArmMetric>;
	const tinyVarianceReduction =
		tinyMetrics.mixture.mse > 0 ? tinyMetrics.base.mse / tinyMetrics.mixture.mse : Infinity;
	const targetVsMixtureRatio = tinyMetrics.target.mse / tinyMetrics.mixture.mse;

	// Aperture-shape controls under equal root counts.
	const shapeCases = [
		{ id: 'disc', component: tinyDisc, exact: discExact, normalization: normalizationChecks[0]! },
		{ id: 'rect', component: rect, exact: rectSolid.solidAngle, normalization: normalizationChecks[1]! },
		{ id: 'annulus', component: annulus, exact: annulusExact, normalization: normalizationChecks[2]! },
	].map((entry) => {
		const shapeMixture = createDefensiveDirectionMixture({
			id: `shape-mix-${entry.id}`,
			base,
			baseShare: MIN_DEFENSIVE_BASE_SHARE,
			targets: [{ component: entry.component, weight: 1 }],
		});
		const roots = 512;
		const repMse: Record<string, number[]> = { base: [], mixture: [] };
		const repEst: Record<string, number[]> = { base: [], mixture: [] };
		for (let rep = 0; rep < REPLICATES; rep += 1) {
			for (const arm of ['base', 'mixture'] as const) {
				const rng = createRng(seedFor('stage5a', 'shape', entry.id, arm, rep));
				let sum = 0;
				for (let index = 0; index < roots; index += 1) {
					let direction: Vec3;
					let pdf: number;
					if (arm === 'base') {
						const sample = base.sample(rng(), rng(), 0.5);
						direction = sample.direction;
						pdf = sample.pdf;
					} else {
						const sample = shapeMixture.sample(rng(), rng(), rng(), rng());
						direction = sample.direction;
						pdf = sample.pdf;
					}
					if (entry.component.pdf(direction) > 0) sum += 1 / pdf;
				}
				const estimate = sum / roots;
				repEst[arm]!.push(estimate);
				repMse[arm]!.push((estimate - entry.exact) ** 2);
			}
		}
		const baseMetric = armMetric(
			`${entry.id}-base`,
			entry.exact,
			entry.normalization.normalizationError * entry.exact,
			repEst.base!,
			repMse.base!,
			roots,
			1,
		);
		const mixtureMetric = armMetric(
			`${entry.id}-mixture`,
			entry.exact,
			entry.normalization.normalizationError * entry.exact,
			repEst.mixture!,
			repMse.mixture!,
			roots,
			1,
		);
		return {
			id: entry.id,
			solidAngle: entry.exact,
			normalization: entry.normalization,
			base: baseMetric,
			mixture: mixtureMetric,
			varianceRatio: mixtureMetric.mse > 0 ? baseMetric.mse / mixtureMetric.mse : Infinity,
		};
	});

	// Projected bounds faces versus base and defensive joint sampling (A5).
	const cornerMixture = createDefensiveDirectionMixture({
		id: 'corner-bounds-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: boundsCorner.map((component) => ({ component, weight: 1 })),
	});
	const boundsRoots = 512;
	const boundsRepEst: Record<string, number[]> = { base: [], mixture: [] };
	const boundsRepMse: Record<string, number[]> = { base: [], mixture: [] };
	const hitAnyBoundsFace = (direction: Vec3) =>
		boundsCorner.some((component) => component.pdf(direction) > 0);
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of ['base', 'mixture'] as const) {
			const rng = createRng(seedFor('stage5a', 'bounds', arm, rep));
			let sum = 0;
			for (let index = 0; index < boundsRoots; index += 1) {
				let direction: Vec3;
				let pdf: number;
				if (arm === 'base') {
					const sample = base.sample(rng(), rng(), 0.5);
					direction = sample.direction;
					pdf = sample.pdf;
				} else {
					const sample = cornerMixture.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				}
				if (hitAnyBoundsFace(direction)) sum += 1 / pdf;
			}
			const estimate = sum / boundsRoots;
			boundsRepEst[arm]!.push(estimate);
			boundsRepMse[arm]!.push((estimate - cornerExact) ** 2);
		}
	}
	const boundsBase = armMetric(
		'bounds-base',
		cornerExact,
		0.01 * cornerExact,
		boundsRepEst.base!,
		boundsRepMse.base!,
		boundsRoots,
		1,
	);
	const boundsMixture = armMetric(
		'bounds-joint-mixture',
		cornerExact,
		0.01 * cornerExact,
		boundsRepEst.mixture!,
		boundsRepMse.mixture!,
		boundsRoots,
		1,
	);
	const boundsVarianceRatio = boundsMixture.mse > 0 ? boundsBase.mse / boundsMixture.mse : Infinity;

	// Two disjoint arches: base, one component only (biased), and joint mixture.
	const archLeft = createDiscTargetComponent('arch-left', origin, {
		center: [-0.6, 0, 2],
		normal: [0, 0, -1],
		radius: 0.12,
	});
	const archRight = createDiscTargetComponent('arch-right', origin, {
		center: [0.6, 0, 2],
		normal: [0, 0, -1],
		radius: 0.12,
	});
	const leftSolid = integrateTargetSupport(archLeft).solidAngle;
	const rightSolid = integrateTargetSupport(archRight).solidAngle;
	const twoArchesExact = leftSolid + rightSolid;
	const twoArchesMixture = createDefensiveDirectionMixture({
		id: 'two-arches',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [
			{ component: archLeft, weight: 0.5 },
			{ component: archRight, weight: 0.5 },
		],
	});
	const twoArchesRoots = 1024;
	const twoArchRepEst: Record<string, number[]> = { base: [], oneTarget: [], mixture: [] };
	const twoArchRepMse: Record<string, number[]> = { base: [], oneTarget: [], mixture: [] };
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of ['base', 'oneTarget', 'mixture'] as const) {
			const rng = createRng(seedFor('stage5a', 'two-arches', arm, rep));
			let sum = 0;
			for (let index = 0; index < twoArchesRoots; index += 1) {
				let direction: Vec3;
				let pdf: number;
				if (arm === 'base') {
					const sample = base.sample(rng(), rng(), 0.5);
					direction = sample.direction;
					pdf = sample.pdf;
				} else if (arm === 'oneTarget') {
					const sample = archLeft.sample(rng(), rng(), 0.5) as {
						readonly direction: Vec3;
						readonly pdf: number;
					};
					direction = sample.direction;
					pdf = sample.pdf;
				} else {
					const sample = twoArchesMixture.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				}
				if (archLeft.pdf(direction) > 0 || archRight.pdf(direction) > 0) sum += 1 / pdf;
			}
			const estimate = sum / twoArchesRoots;
			twoArchRepEst[arm]!.push(estimate);
			twoArchRepMse[arm]!.push((estimate - twoArchesExact) ** 2);
		}
	}
	const twoArchBase = armMetric(
		'two-arches-base',
		twoArchesExact,
		0,
		twoArchRepEst.base!,
		twoArchRepMse.base!,
		twoArchesRoots,
		1,
	);
	const twoArchOneTarget = armMetric(
		'two-arches-one-target',
		twoArchesExact,
		rightSolid,
		twoArchRepEst.oneTarget!,
		twoArchRepMse.oneTarget!,
		twoArchesRoots,
		1,
	);
	const twoArchMixture = armMetric(
		'two-arches-joint-mixture',
		twoArchesExact,
		0,
		twoArchRepEst.mixture!,
		twoArchRepMse.mixture!,
		twoArchesRoots,
		1,
	);

	// Screened portal: full portal target with a visibility mask at z = 1.
	const portal = createDiscTargetComponent('portal', origin, {
		center: [0, 0, 2],
		normal: [0, 0, -1],
		radius: 0.2,
	});
	const visibleThroughScreen = (direction: Vec3): boolean => {
		if (!(direction[2] > 0)) return false;
		const x = direction[0] / direction[2];
		const y = direction[1] / direction[2];
		// Screen plane z = 1 has a circular hole of radius 0.08 m.
		return x * x + y * y <= 0.08 * 0.08;
	};
	let portalSolid = 0;
	const portalGrid = 64;
	for (let i = 0; i < portalGrid; i += 1) {
		for (let j = 0; j < portalGrid; j += 1) {
			const sample = portal.sample((i + 0.5) / portalGrid, (j + 0.5) / portalGrid, 0.5) as {
				readonly direction: Vec3;
				readonly pdf: number;
			};
			if (portal.pdf(sample.direction) > 0 && visibleThroughScreen(sample.direction))
				portalSolid += 1 / sample.pdf;
		}
	}
	const portalExact = portalSolid / (portalGrid * portalGrid);
	const portalMixture = createDefensiveDirectionMixture({
		id: 'portal-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: portal, weight: 1 }],
	});
	// Independent visible-pilot directions for a learned rough/portal guide.
	const portalPilotDirections = [];
	for (let index = 0; index < 300; index += 1) {
		const phi = index * 2.399963229728653;
		const cos = 2 / Math.sqrt(4 + 0.2 * 0.2 * 0.5 * ((index % 17) / 17 + 0.2));
		const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
		const direction: Vec3 = [sin * Math.cos(phi), sin * Math.sin(phi), cos];
		if (portal.pdf(direction) > 0 && visibleThroughScreen(direction))
			portalPilotDirections.push({ direction, weight: 1 });
	}
	const portalGuide = fitDirectionalGuide({
		id: 'portal-guide',
		axis: [0, 0, 1],
		rows: 8,
		cols: 16,
		floorShare: 0.1,
		smoothingPasses: 1,
		trainingSamples: portalPilotDirections,
		trainingProvenance: 'portal-gen-1',
		pilotRootCount: portalPilotDirections.length,
	});
	const portalLearnedMixture = createDefensiveDirectionMixture({
		id: 'portal-learned-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: portalGuide, weight: 1 }],
	});
	const portalRoots = 1024;
	const portalRepEst: Record<string, number[]> = { base: [], geometry: [], learned: [] };
	const portalRepMse: Record<string, number[]> = { base: [], geometry: [], learned: [] };
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of ['base', 'geometry', 'learned'] as const) {
			const rng = createRng(seedFor('stage5a', 'portal', arm, rep));
			let sum = 0;
			for (let index = 0; index < portalRoots; index += 1) {
				let direction: Vec3;
				let pdf: number;
				if (arm === 'base') {
					const sample = base.sample(rng(), rng(), 0.5);
					direction = sample.direction;
					pdf = sample.pdf;
				} else if (arm === 'geometry') {
					const sample = portalMixture.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				} else {
					const sample = portalLearnedMixture.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				}
				if (visibleThroughScreen(direction) && portal.pdf(direction) > 0) sum += 1 / pdf;
			}
			const estimate = sum / portalRoots;
			portalRepEst[arm]!.push(estimate);
			portalRepMse[arm]!.push((estimate - portalExact) ** 2);
		}
	}
	const portalMetrics = Object.fromEntries(
		(['base', 'geometry', 'learned'] as const).map((arm) => [
			arm,
			armMetric(
				`portal-${arm}`,
				portalExact,
				0.005 * portalExact,
				portalRepEst[arm]!,
				portalRepMse[arm]!,
				portalRoots,
				1,
			),
		]),
	) as Record<'base' | 'geometry' | 'learned', Stage5aArmMetric>;

	// Zero-probability learned bin becomes bright after training elsewhere.
	const darkGuide = fitDirectionalGuide({
		id: 'dark-bin-guide',
		axis: [0, 0, 1],
		rows: 2,
		cols: 4,
		floorShare: 0,
		smoothingPasses: 0,
		trainingSamples: Array.from({ length: 64 }, (_, index) => {
			const phi = (index % 16) / 16 * Math.PI * 2;
			return {
				direction: [0.2 * Math.cos(phi), 0.2 * Math.sin(phi), 0.98] as Vec3,
				weight: 1,
			};
		}),
		trainingProvenance: 'dark-gen-1',
		pilotRootCount: 64,
	});
	const brightGuideMixture = createDefensiveDirectionMixture({
		id: 'bright-bin-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: darkGuide, weight: 1 }],
	});
	const brightCellSolidAngle = 0.5 * (TWO_PI / 4);
	const brightExact = brightCellSolidAngle;
	const darkRoots = 1024;
	const darkRepEst: Record<string, number[]> = { bareGuide: [], defensiveMixture: [] };
	const darkRepMse: Record<string, number[]> = { bareGuide: [], defensiveMixture: [] };
	const brightDetection: Record<string, number> = { bareGuide: 0, defensiveMixture: 0 };
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of ['bareGuide', 'defensiveMixture'] as const) {
			const rng = createRng(seedFor('stage5a', 'bright-bin', arm, rep));
			let sum = 0;
			let hits = 0;
			for (let index = 0; index < darkRoots; index += 1) {
				let direction: Vec3;
				let pdf: number;
				if (arm === 'bareGuide') {
					const sample = darkGuide.sample(rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				} else {
					const sample = brightGuideMixture.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				}
				if (direction[2] < 0) continue;
				const cos = Math.min(1 - 1e-15, direction[2]);
				const phi = Math.atan2(direction[1], direction[0]);
				const azimuthIndex = Math.min(
					3,
					Math.max(0, Math.floor(((phi < 0 ? phi + TWO_PI : phi) / TWO_PI) * 4)),
				);
				const rowIndex = Math.min(1, Math.max(0, Math.floor(cos * 2)));
				const brightRow = 0;
				const brightCol = 1;
				if (rowIndex === brightRow && azimuthIndex === brightCol) {
					hits += 1;
					sum += 1 / pdf;
				}
			}
			const estimate = sum / darkRoots;
			darkRepEst[arm]!.push(estimate);
			darkRepMse[arm]!.push((estimate - brightExact) ** 2);
			if (hits > 0) brightDetection[arm] = (brightDetection[arm] ?? 0) + 1;
		}
	}
	const brightBare = armMetric(
		'bright-bin-bare-guide',
		brightExact,
		brightExact,
		darkRepEst.bareGuide!,
		darkRepMse.bareGuide!,
		darkRoots,
		1,
	);
	const brightMixture = armMetric(
		'bright-bin-defensive-mixture',
		brightExact,
		0,
		darkRepEst.defensiveMixture!,
		darkRepMse.defensiveMixture!,
		darkRoots,
		1,
	);
	const brightZeroProbabilityMiss =
		brightDetection.bareGuide === 0 && brightDetection.defensiveMixture === REPLICATES;

	// Learned launch guide with independent pilot, including pilot-size sweep.
	const guidePilot = Array.from({ length: 256 }, (_, index) => {
		const phi = index * 2.399963229728653;
		const radius = 0.08 * Math.sqrt(((index * 37) % 256) / 256);
		const point: Vec3 = [radius * Math.cos(phi), radius * Math.sin(phi), 2];
		const direction: Vec3 = normalize(point);
		return { direction, weight: 1 + (index % 3) };
	});
	const launchGuide = fitDirectionalGuide({
		id: 'launch-tiny-disc',
		axis: [0, 0, 1],
		rows: 8,
		cols: 16,
		floorShare: 0.15,
		smoothingPasses: 1,
		trainingSamples: guidePilot,
		trainingProvenance: 'disc-gen-1',
		pilotRootCount: 256,
	});
	const launchMixture = createDefensiveDirectionMixture({
		id: 'launch-learned-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: launchGuide, weight: 1 }],
	});
	const guideRoots = 1024;
	const launchRepEst: Record<string, number[]> = { base: [], geometry: [], learned: [] };
	const launchRepMse: Record<string, number[]> = { base: [], geometry: [], learned: [] };
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of ['base', 'geometry', 'learned'] as const) {
			const rng = createRng(seedFor('stage5a', 'launch-guide', arm, rep));
			let sum = 0;
			for (let index = 0; index < guideRoots; index += 1) {
				let direction: Vec3;
				let pdf: number;
				if (arm === 'base') {
					const sample = base.sample(rng(), rng(), 0.5);
					direction = sample.direction;
					pdf = sample.pdf;
				} else if (arm === 'geometry') {
					const sample = mixtureDisc.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				} else {
					const sample = launchMixture.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				}
				if (tinyDisc.pdf(direction) > 0) sum += 1 / pdf;
			}
			const estimate = sum / guideRoots;
			launchRepEst[arm]!.push(estimate);
			launchRepMse[arm]!.push((estimate - tinyExact) ** 2);
		}
	}
	const launchMetrics = Object.fromEntries(
		(['base', 'geometry', 'learned'] as const).map((arm) => [
			arm,
			armMetric(
				`launch-${arm}`,
				tinyExact,
				0.01 * tinyExact,
				launchRepEst[arm]!,
				launchRepMse[arm]!,
				guideRoots,
				1,
			),
		]),
	) as Record<'base' | 'geometry' | 'learned', Stage5aArmMetric>;

	// Pilot-size and edit-invalidation sweep on a moved target.
	const movedDisc = createDiscTargetComponent('moved-disc', origin, {
		center: [0.55, 0, 2],
		normal: [0, 0, -1],
		radius: 0.1,
	});
	const movedExact = integrateTargetSupport(movedDisc).solidAngle;
	const movedPilot = Array.from({ length: 256 }, (_, index) => {
		const phi = index * 2.399963229728653;
		const radius = 0.1 * Math.sqrt(((index * 53) % 256) / 256);
		const direction: Vec3 = normalize([0.55 + radius * Math.cos(phi), radius * Math.sin(phi), 2]);
		return { direction, weight: 1 };
	});
	const guidances = [
		{ id: 'pilot-64', pilotRoots: 64, provenance: 'disc-gen-1' as const, target: tinyDisc, exact: tinyExact },
		{ id: 'pilot-256', pilotRoots: 256, provenance: 'disc-gen-1' as const, target: tinyDisc, exact: tinyExact },
		{ id: 'pilot-1024', pilotRoots: 1024, provenance: 'disc-gen-1' as const, target: tinyDisc, exact: tinyExact },
	].map((entry) => {
		const samples = Array.from({ length: entry.pilotRoots }, (_, index) => {
			const phi = index * 2.399963229728653;
			const radius = 0.08 * Math.sqrt(((index * 37) % Math.max(1, entry.pilotRoots)) / Math.max(1, entry.pilotRoots));
			return {
				direction: normalize([radius * Math.cos(phi), radius * Math.sin(phi), 2]) as Vec3,
				weight: 1 + (index % 3),
			};
		});
		const guide = fitDirectionalGuide({
			id: `sweep-${entry.id}`,
			axis: [0, 0, 1],
			rows: 8,
			cols: 16,
			floorShare: 0.15,
			smoothingPasses: 1,
			trainingSamples: samples,
			trainingProvenance: entry.provenance,
			pilotRootCount: entry.pilotRoots,
		});
		const mix = createDefensiveDirectionMixture({
			id: `sweep-mix-${entry.id}`,
			base,
			baseShare: MIN_DEFENSIVE_BASE_SHARE,
			targets: [{ component: guide, weight: 1 }],
		});
		let sumMse = 0;
		for (let rep = 0; rep < REPLICATES; rep += 1) {
			const rng = createRng(seedFor('stage5a', 'pilot-sweep', entry.id, rep));
			let sum = 0;
			for (let index = 0; index < 1024; index += 1) {
				const sample = mix.sample(rng(), rng(), rng(), rng());
				if (entry.target.pdf(sample.direction) > 0) sum += 1 / sample.pdf;
			}
			sumMse += ((sum / 1024 - entry.exact) ** 2) / REPLICATES;
		}
		return {
			id: entry.id,
			pilotRoots: entry.pilotRoots,
			storageBytes: guide.storageBytes,
			cellCount: guide.stats.cellCount,
			minDensityOverUniform: guide.stats.minDensityOverUniform,
			emptyCells: guide.stats.emptyCells,
			mse: sumMse,
			key: guide.key,
		};
	});
	// Stale guide trained on the original disc, evaluated on the moved disc.
	const staleMixture = launchMixture;
	const freshGuide = fitDirectionalGuide({
		id: 'fresh-moved-disc',
		axis: [0, 0, 1],
		rows: 8,
		cols: 16,
		floorShare: 0.15,
		smoothingPasses: 1,
		trainingSamples: movedPilot,
		trainingProvenance: 'disc-gen-2',
		pilotRootCount: 256,
	});
	const freshMixture = createDefensiveDirectionMixture({
		id: 'fresh-moved-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: freshGuide, weight: 1 }],
	});
	const movedRepEst: Record<string, number[]> = { stale: [], fresh: [] };
	const movedRepMse: Record<string, number[]> = { stale: [], fresh: [] };
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of ['stale', 'fresh'] as const) {
			const rng = createRng(seedFor('stage5a', 'moved-target', arm, rep));
			let sum = 0;
			for (let index = 0; index < 1024; index += 1) {
				const sample = (arm === 'stale' ? staleMixture : freshMixture).sample(
					rng(),
					rng(),
					rng(),
					rng(),
				);
				if (movedDisc.pdf(sample.direction) > 0) sum += 1 / sample.pdf;
			}
			const estimate = sum / 1024;
			movedRepEst[arm]!.push(estimate);
			movedRepMse[arm]!.push((estimate - movedExact) ** 2);
		}
	}
	const movedStale = armMetric(
		'moved-stale-guide',
		movedExact,
		0,
		movedRepEst.stale!,
		movedRepMse.stale!,
		1024,
		1,
	);
	const movedFresh = armMetric(
		'moved-fresh-guide',
		movedExact,
		0,
		movedRepEst.fresh!,
		movedRepMse.fresh!,
		1024,
		1,
	);
	const editInvalidation = {
		originalProvenance: 'disc-gen-1',
		editedProvenance: 'disc-gen-2',
		guideCurrentBeforeEdit: isDirectionalGuideCurrent(launchGuide, 'disc-gen-1'),
		guideCurrentAfterEdit: isDirectionalGuideCurrent(launchGuide, 'disc-gen-2'),
		staleMse: movedStale.mse,
		freshMse: movedFresh.mse,
		mseRatio: movedFresh.mse > 0 ? movedStale.mse / movedFresh.mse : Infinity,
	};

	// Rough-event guide with separate independent training pilot (D7).
	const lobeAxis: Vec3 = normalize([0.1, -0.2, 1]);
	const lobeHalfAngle = (8 * PI) / 180;
	const lobeCosMin = Math.cos(lobeHalfAngle);
	const lobeExact = TWO_PI * (1 - lobeCosMin);
	const lobeGuide = fitDirectionalGuide({
		id: 'rough-event-guide',
		axis: lobeAxis,
		rows: 16,
		cols: 32,
		floorShare: 0.1,
		smoothingPasses: 1,
		trainingSamples: Array.from({ length: 384 }, (_, index) => {
			const rng = createRng(seedFor('stage5a', 'rough-pilot', index));
			const cos = lobeCosMin + (1 - lobeCosMin) * rng();
			const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
			const phi = TWO_PI * rng();
			const local: Vec3 = [sin * Math.cos(phi), sin * Math.sin(phi), cos];
			const [tangent, bitangent] = tangentBasis(lobeAxis);
			return {
				direction: [
					local[0] * tangent[0] + local[1] * bitangent[0] + local[2] * lobeAxis[0],
					local[0] * tangent[1] + local[1] * bitangent[1] + local[2] * lobeAxis[1],
					local[0] * tangent[2] + local[1] * bitangent[2] + local[2] * lobeAxis[2],
				] as Vec3,
				weight: 1,
			};
		}),
		trainingProvenance: 'rough-event-gen-1',
		pilotRootCount: 384,
	});
	const lobeMixture = createDefensiveDirectionMixture({
		id: 'rough-event-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: lobeGuide, weight: 1 }],
	});
	const lobeRoots = 1024;
	const lobeRepEst: Record<string, number[]> = { base: [], guideMixture: [] };
	const lobeRepMse: Record<string, number[]> = { base: [], guideMixture: [] };
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		for (const arm of ['base', 'guideMixture'] as const) {
			const rng = createRng(seedFor('stage5a', 'rough-guide', arm, rep));
			let sum = 0;
			for (let index = 0; index < lobeRoots; index += 1) {
				let direction: Vec3;
				let pdf: number;
				if (arm === 'base') {
					const sample = base.sample(rng(), rng(), 0.5);
					direction = sample.direction;
					pdf = sample.pdf;
				} else {
					const sample = lobeMixture.sample(rng(), rng(), rng(), rng());
					direction = sample.direction;
					pdf = sample.pdf;
				}
				if (dot(direction, lobeAxis) >= lobeCosMin) sum += 1 / pdf;
			}
			const estimate = sum / lobeRoots;
			lobeRepEst[arm]!.push(estimate);
			lobeRepMse[arm]!.push((estimate - lobeExact) ** 2);
		}
	}
	const lobeBase = armMetric(
		'rough-base',
		lobeExact,
		0,
		lobeRepEst.base!,
		lobeRepMse.base!,
		lobeRoots,
		1,
	);
	const lobeGuided = armMetric(
		'rough-guide-mixture',
		lobeExact,
		0,
		lobeRepEst.guideMixture!,
		lobeRepMse.guideMixture!,
		lobeRoots,
		1,
	);
	const lobeVarianceRatio = lobeGuided.mse > 0 ? lobeBase.mse / lobeGuided.mse : Infinity;

	const supportBoundPassed =
		supportDiagnostics.supportGuaranteed &&
		supportDiagnostics.maxBaseOverMixture <= STAGE_5A_GATES.defensiveSupportBoundMax + 1e-9 &&
		supportDiagnostics.baseShare >= STAGE_5A_GATES.defensiveBaseShareMin;
	const normalizationPassed = normalizationChecks.every((entry) => entry.normalizationError <= 2e-3);
	return {
		normalization: normalizationChecks,
		sampleConsistency,
		overlapPdfExact,
		supportDiagnostics,
		supportBoundPassed,
		normalizationPassed,
		bounds: {
			frontFaceCount: boundsFront.length,
			cornerFaceCount: boundsCorner.length,
			insideFaceCount: boundsInside.length,
			exactSolidAngle: cornerExact,
			base: boundsBase,
			mixture: boundsMixture,
			varianceRatio: boundsVarianceRatio,
		},
		tinyAperture: {
			exactSolidAngle: tinyExact,
			base: tinyMetrics.base,
			target: tinyMetrics.target,
			mixture: tinyMetrics.mixture,
			varianceReduction: tinyVarianceReduction,
			targetVsMixtureMseRatio: targetVsMixtureRatio,
			gates: {
				baseFloorPassed: supportBoundPassed,
				mixtureGainPassed:
					tinyMetrics.mixture.mse < tinyMetrics.base.mse && tinyVarianceReduction >= 2,
				targetOnlyDiagnostic: tinyMetrics.target.mse <= tinyMetrics.mixture.mse * 1.5,
			},
		},
		shapeCases,
		twoArches: {
			exactSolidAngle: twoArchesExact,
			base: twoArchBase,
			oneTarget: twoArchOneTarget,
			mixture: twoArchMixture,
			systematicBiasBound: rightSolid,
			gates: {
				jointBeatsBase: twoArchMixture.mse < twoArchBase.mse,
				singleTargetBiased: Math.abs(twoArchOneTarget.bias) > 0.25 * twoArchesExact,
				jointUnbiased:
					Math.abs(twoArchMixture.bias) <=
					twoArchMixture.estimateInterval95.halfWidth + twoArchMixture.systematicBound,
			},
		},
		screenedPortal: {
			exactSolidAngle: portalExact,
			screenVisibleFraction: portalExact / integrateTargetSupport(portal).solidAngle,
			base: portalMetrics.base,
			geometryMixture: portalMetrics.geometry,
			learnedMixture: portalMetrics.learned,
			portalGuideStats: portalGuide.stats,
			gates: {
				geometryBeatsBase: portalMetrics.geometry.mse < portalMetrics.base.mse,
				learnedBeatsBase: portalMetrics.learned.mse < portalMetrics.base.mse,
			},
		},
		zeroProbabilityLearnedBin: {
			exactSolidAngle: brightExact,
			bareGuide: brightBare,
			defensiveMixture: brightMixture,
			detectionCounts: brightDetection,
			missedByBareGuide: brightZeroProbabilityMiss,
			gates: {
				bareGuideBiased: brightBare.meanEstimate === 0,
				defensiveDetects: brightDetection.defensiveMixture === REPLICATES,
			},
		},
		learnedLaunchGuide: {
			stats: launchGuide.stats,
			base: launchMetrics.base,
			geometry: launchMetrics.geometry,
			learned: launchMetrics.learned,
			pilotSizeSweep: guidances,
		},
		editInvalidation,
		roughEventGuide: {
			lobeExactSolidAngle: lobeExact,
			guideStats: lobeGuide.stats,
			pilotRoots: 384,
			measurementRoots: lobeRoots,
			base: lobeBase,
			guideMixture: lobeGuided,
			varianceReduction: lobeVarianceRatio,
			gates: {
				guideBeatsBase: lobeVarianceRatio >= 2,
				floorPassed:
					lobeGuide.stats.minDensityOverUniform >=
						STAGE_5A_GATES.guideFloorMinDensityOverUniformMin &&
					lobeGuide.stats.emptyCells === 0,
			},
		},
	};
}

function iToUnit(index: number, multiplier: number): number {
	return (((index + 0.5) * multiplier) % 1 + 1) % 1;
}

function tangentBasis(normal: Vec3): [Vec3, Vec3] {
	const helper: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
	const tangent = normalize([
		helper[1] * normal[2] - helper[2] * normal[1],
		helper[2] * normal[0] - helper[0] * normal[2],
		helper[0] * normal[1] - helper[1] * normal[0],
	]);
	const bitangent: Vec3 = [
		normal[1] * tangent[2] - normal[2] * tangent[1],
		normal[2] * tangent[0] - normal[0] * tangent[2],
		normal[0] * tangent[1] - normal[1] * tangent[0],
	];
	return [tangent, bitangent];
}

type QualificationStratum = {
	readonly id: string;
	readonly variance: number;
	readonly cost: number;
	readonly minAllocation: number;
	readonly pilotFlux: number;
};

function allocateByRemainingShares(
	strata: readonly QualificationStratum[],
	budget: number,
	shares: readonly number[],
): { readonly counts: number[]; readonly totalCost: number; readonly unusedBudget: number } {
	const counts = strata.map((stratum) => stratum.minAllocation);
	let remaining = budget - allocationCost(strata, counts);
	if (remaining < 0) throw new Error('Allocation budget is below reserved minima.');
	const shareSum = shares.reduce((sum, value) => sum + value, 0);
	if (!(shareSum > 0) || remaining <= 0)
		return {
			counts,
			totalCost: allocationCost(strata, counts),
			unusedBudget: Math.max(0, remaining),
		};
	const fractional: { readonly index: number; readonly fraction: number }[] = [];
	for (let index = 0; index < strata.length; index += 1) {
		const desiredCost = (remaining * shares[index]!) / shareSum;
		const desiredCount = desiredCost / strata[index]!.cost;
		const extra = Math.floor(desiredCount + 1e-12);
		counts[index] = counts[index]! + extra;
		fractional.push({ index, fraction: desiredCount - extra });
	}
	remaining = budget - allocationCost(strata, counts);
	while (remaining > 1e-12) {
		let best = -1;
		let bestFraction = -1;
		for (const entry of fractional) {
			if (strata[entry.index]!.cost > remaining + 1e-12) continue;
			if (entry.fraction > bestFraction) {
				bestFraction = entry.fraction;
				best = entry.index;
			}
		}
		if (best < 0) break;
		counts[best] = counts[best]! + 1;
		remaining -= strata[best]!.cost;
	}
	return {
		counts,
		totalCost: allocationCost(strata, counts),
		unusedBudget: Math.max(0, remaining),
	};
}

function qualifyAllocation() {
	const strata: readonly QualificationStratum[] = [
		{ id: 'broad-rough', variance: 4, cost: 1, minAllocation: 4, pilotFlux: 0.45 },
		{ id: 'sharp-focus', variance: 36, cost: 3, minAllocation: 2, pilotFlux: 0.12 },
		{ id: 'sparse-source', variance: 0.25, cost: 1, minAllocation: 2, pilotFlux: 0.35 },
		{ id: 'regional-risk', variance: 9, cost: 2, minAllocation: 3, pilotFlux: 0.08 },
	];
	const budget = 600;
	const hitProbability = 0.35;
	const scaleFor = (variance: number) => Math.sqrt(variance / (hitProbability * (1 - hitProbability)));
	const means = strata.map((stratum) => hitProbability * scaleFor(stratum.variance));
	const exact = means.reduce((sum, value) => sum + value, 0);
	const pilotRootsPerStratum = 256;
	const pilotVariances = strata.map((stratum) => {
		const rng = createRng(seedFor('stage5a', 'allocation-pilot', stratum.id));
		const scale = scaleFor(stratum.variance);
		const values: number[] = [];
		for (let index = 0; index < pilotRootsPerStratum; index += 1)
			values.push(rng() < hitProbability ? scale : 0);
		const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
		const variance =
			values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
		return Math.max(variance, 0.05);
	});
	const fixed = allocateByRemainingShares(
		strata,
		budget,
		strata.map(() => 1),
	);
	const flux = allocateByRemainingShares(
		strata,
		budget,
		strata.map((stratum) => stratum.pilotFlux / stratum.cost),
	);
	const varianceResult = allocateVarianceBalanced(
		strata.map((stratum, index) => ({
			id: stratum.id,
			variance: pilotVariances[index]!,
			cost: stratum.cost,
			minAllocation: stratum.minAllocation,
		})),
		{ totalCost: budget },
	);
	if (!varianceResult.ok) throw new Error('Variance-balanced allocation unexpectedly failed.');
	const varianceCounts = varianceResult.value.allocations.map((entry) => entry.samples);
	const policies = [
		{ id: 'fixed-equal-cost', counts: fixed.counts, totalCost: fixed.totalCost, unusedBudget: fixed.unusedBudget },
		{ id: 'flux-proportional', counts: flux.counts, totalCost: flux.totalCost, unusedBudget: flux.unusedBudget },
		{
			id: 'variance-balanced',
			counts: varianceCounts,
			totalCost: varianceResult.value.totalCost,
			unusedBudget: varianceResult.value.unusedBudget,
		},
	];
	const trials = 48;
	const measured = policies.map((policy) => {
		const perRepEstimate: number[] = [];
		const perRepMse: number[] = [];
		for (let rep = 0; rep < REPLICATES; rep += 1) {
			let totalSquaredError = 0;
			let totalError = 0;
			for (let trial = 0; trial < trials; trial += 1) {
				const rng = createRng(seedFor('stage5a', 'allocation', policy.id, rep, trial));
				let error = 0;
				for (let stratumIndex = 0; stratumIndex < strata.length; stratumIndex += 1) {
					const count = policy.counts[stratumIndex]!;
					const scale = scaleFor(strata[stratumIndex]!.variance);
					let hits = 0;
					for (let index = 0; index < count; index += 1)
						if (rng() < hitProbability) hits += 1;
					error += ((hits * scale) / count) - means[stratumIndex]!;
				}
				totalError += error;
				totalSquaredError += error * error;
			}
			perRepEstimate.push(exact + totalError / trials);
			perRepMse.push(totalSquaredError / trials);
		}
		return armMetric(
			policy.id,
			exact,
			0,
			perRepEstimate,
			perRepMse,
			policy.counts.reduce((sum, count) => sum + count, 0),
			trials,
		);
	});
	const predictedVariances = policies.map((policy) => allocationVariance(strata, policy.counts));
	const tight = allocateVarianceBalanced(
		strata.map((stratum, index) => ({
			id: stratum.id,
			variance: pilotVariances[index]!,
			cost: stratum.cost,
			minAllocation: stratum.minAllocation,
		})),
		{ totalCost: 25 },
	);
	const fixedMse = measured[0]!;
	const fluxMse = measured[1]!;
	const balancedMse = measured[2]!;
	return {
		budget,
		strata,
		pilot: {
			pilotRootsPerStratum,
			totalPilotRoots: pilotRootsPerStratum * strata.length,
			trueVariances: strata.map((stratum) => stratum.variance),
			pilotVariances,
		},
		policies,
		predictedVariances,
		arms: { fixed: fixedMse, flux: fluxMse, varianceBalanced: balancedMse },
		varianceRatios: {
			predictedBalancedVsFixed: predictedVariances[2]! / predictedVariances[0]!,
			predictedBalancedVsFlux: predictedVariances[2]! / predictedVariances[1]!,
			measuredBalancedVsFixed: balancedMse.mse / fixedMse.mse,
			measuredBalancedVsFlux: balancedMse.mse / fluxMse.mse,
		},
		pairedBalancedVsFixed: pairedDifference(balancedMse.perReplicateMse, fixedMse.perReplicateMse, 601),
		pairedBalancedVsFlux: pairedDifference(balancedMse.perReplicateMse, fluxMse.perReplicateMse, 602),
		minimaCheck: {
			minimumCost: allocationCost(strata, strata.map((stratum) => stratum.minAllocation)),
			tightBudgetResultOk: tight.ok,
			tightCounts: tight.ok ? tight.value.allocations.map((entry) => entry.samples) : [],
			tightMinimaSatisfied: tight.ok
				? tight.value.allocations.every(
						(entry, index) => entry.samples >= strata[index]!.minAllocation,
					)
				: false,
			allPoliciesRespectMinima: policies.every((policy) =>
				policy.counts.every((count, index) => count >= strata[index]!.minAllocation),
			),
		},
		gates: {
			balancedBeatsFixedPredicted:
				predictedVariances[2]! / predictedVariances[0]! <=
				STAGE_5A_GATES.allocationVarianceRatioMax,
			balancedBeatsFluxPredicted:
				predictedVariances[2]! / predictedVariances[1]! <=
				STAGE_5A_GATES.allocationVarianceRatioMax,
			balancedBeatsFixedMeasured:
				balancedMse.mse / fixedMse.mse <= STAGE_5A_GATES.allocationVarianceRatioMax,
			balancedBeatsFluxMeasured:
				balancedMse.mse / fluxMse.mse <= STAGE_5A_GATES.allocationVarianceRatioMax,
			minimumsPassed:
				policies.every((policy) =>
					policy.counts.every((count, index) => count >= strata[index]!.minAllocation),
				) && tight.ok && tight.value.allocations.every((entry, index) => entry.samples >= strata[index]!.minAllocation),
		},
	};
}

type SplitSimulationResult = {
	readonly id: string;
	readonly fanout: number;
	readonly costPerBundle: number;
	readonly bundles: number;
	readonly predictedMatchedCostVariance: number;
	readonly mse: number;
	readonly mseInterval95: Stage5aConfidence;
	readonly meanEstimate: number;
	readonly perReplicateMse: readonly number[];
};

function simulateSplittingArm(options: {
	readonly id: string;
	readonly fanout: number;
	readonly prefixVariance: number;
	readonly conditionalVariance: number;
	readonly baseCost: number;
	readonly childCost: number;
	readonly correlation: number;
	readonly budget: number;
	readonly trials: number;
}): SplitSimulationResult {
	const costPerBundle = options.baseCost + options.fanout * options.childCost;
	const bundles = Math.max(1, Math.floor(options.budget / costPerBundle));
	const perReplicateMse: number[] = [];
	let estimateSum = 0;
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		const rng = createRng(seedFor('stage5a', 'splitting', options.id, rep));
		let sumSquared = 0;
		for (let trial = 0; trial < options.trials; trial += 1) {
			let total = 0;
			for (let bundle = 0; bundle < bundles; bundle += 1) {
				const prefix = Math.sqrt(options.prefixVariance) * nextNormal(rng);
				let conditionalAverage = 0;
				if (options.fanout === 1) {
					conditionalAverage = Math.sqrt(options.conditionalVariance) * nextNormal(rng);
				} else {
					const common =
						Math.sqrt(options.correlation * options.conditionalVariance) * nextNormal(rng);
					const independent = Math.sqrt(
						Math.max(0, 1 - options.correlation) * options.conditionalVariance,
					);
					let childSum = 0;
					for (let child = 0; child < options.fanout; child += 1)
						childSum += common + independent * nextNormal(rng);
					conditionalAverage = childSum / options.fanout;
				}
				total += prefix + conditionalAverage;
			}
			const meanError = total / bundles;
			estimateSum += meanError;
			sumSquared += meanError * meanError;
		}
		perReplicateMse.push(sumSquared / options.trials);
	}
	const interval = confidenceFrom(perReplicateMse);
	const predictedMatchedCostVariance =
		(options.prefixVariance +
			varianceOfEquicorrelatedAverage(
				options.conditionalVariance,
				options.fanout,
				options.correlation,
			)) *
		(costPerBundle / options.budget);
	return {
		id: options.id,
		fanout: options.fanout,
		costPerBundle,
		bundles,
		predictedMatchedCostVariance,
		mse: interval.mean,
		mseInterval95: interval,
		meanEstimate: estimateSum / (REPLICATES * options.trials * bundles),
		perReplicateMse,
	};
}

function qualifySplitting() {
	const budget = 720;
	const trials = 64;
	const roughInput = {
		prefixVariance: 0.05,
		conditionalVariance: 4,
		baseCost: 1,
		childCost: 1,
		maxFanout: 8,
		minFanout: 1,
	};
	const roughDecision = selectSplitFanout(roughInput);
	const selectedK = roughDecision.selectedFanout;
	const roughUnsplit = simulateSplittingArm({
		id: 'rough-unsplit',
		fanout: 1,
		prefixVariance: roughInput.prefixVariance,
		conditionalVariance: roughInput.conditionalVariance,
		baseCost: roughInput.baseCost,
		childCost: roughInput.childCost,
		correlation: 0,
		budget,
		trials,
	});
	const roughSplit = simulateSplittingArm({
		id: 'rough-selected',
		fanout: selectedK,
		prefixVariance: roughInput.prefixVariance,
		conditionalVariance: roughInput.conditionalVariance,
		baseCost: roughInput.baseCost,
		childCost: roughInput.childCost,
		correlation: 0,
		budget,
		trials,
	});
	const smoothDecision = selectSplitFanout({
		prefixVariance: 0.2,
		conditionalVariance: 0,
		baseCost: 1,
		childCost: 1,
		maxFanout: 8,
	});
	const deltaDecision = selectSplitFanout({
		prefixVariance: 0.2,
		conditionalVariance: 4,
		baseCost: 1,
		childCost: 1,
		maxFanout: 8,
		correlation: 1,
	});
	// Measure child correlation from an independent shared-randomness pilot.
	const pilotChildCount = 8;
	const pilotBundles = 1024;
	const trueCorrelation = 0.85;
	const pilotRng = createRng(seedFor('stage5a', 'splitting-correlation-pilot'));
	let covarianceSum = 0;
	let varianceSum = 0;
	const commonScale = Math.sqrt(trueCorrelation);
	const independentScale = Math.sqrt(1 - trueCorrelation);
	for (let bundle = 0; bundle < pilotBundles; bundle += 1) {
		const common = commonScale * nextNormal(pilotRng);
		const first = common + independentScale * nextNormal(pilotRng);
		const second = common + independentScale * nextNormal(pilotRng);
		covarianceSum += first * second;
		varianceSum += 0.5 * (first * first + second * second);
	}
	const measuredCorrelation = covarianceSum / varianceSum;
	const correlatedDecision = selectSplitFanout({
		prefixVariance: roughInput.prefixVariance,
		conditionalVariance: roughInput.conditionalVariance,
		baseCost: roughInput.baseCost,
		childCost: roughInput.childCost,
		maxFanout: roughInput.maxFanout,
		correlation: measuredCorrelation,
	});
	const correlatedNaiveK = roughDecision.selectedFanout;
	const correlatedUnsplit = simulateSplittingArm({
		id: 'correlated-unsplit',
		fanout: 1,
		prefixVariance: roughInput.prefixVariance,
		conditionalVariance: roughInput.conditionalVariance,
		baseCost: roughInput.baseCost,
		childCost: roughInput.childCost,
		correlation: measuredCorrelation,
		budget,
		trials,
	});
	const correlatedNaiveSplit = simulateSplittingArm({
		id: 'correlated-naive-split',
		fanout: correlatedNaiveK,
		prefixVariance: roughInput.prefixVariance,
		conditionalVariance: roughInput.conditionalVariance,
		baseCost: roughInput.baseCost,
		childCost: roughInput.childCost,
		correlation: measuredCorrelation,
		budget,
		trials,
	});
	let unsplitCalls = 0;
	let childCalls = 0;
	const budgetCaps = { maxFanout: 4, maxActiveDescendants: 6, maxAncestryDepth: 3 };
	const capped = executeBoundedSplit({
		parentScore: 10,
		parentAncestry: [],
		requestedFanout: 6,
		activeDescendants: 1,
		budget: budgetCaps,
		sampleUnsplit: () => {
			unsplitCalls += 1;
			return { score: 2, value: 'unsplit' };
		},
		sampleChild: () => {
			childCalls += 1;
			return { score: 1, value: 'child' };
		},
	});
	const split = executeBoundedSplit({
		parentScore: 10,
		parentAncestry: [],
		requestedFanout: 3,
		activeDescendants: 0,
		budget: budgetCaps,
		sampleUnsplit: () => ({ score: 1, value: 'unsplit' }),
		sampleChild: (index, ancestry) => ({ score: 2 + index, value: ancestry.join('/') }),
	});
	const activeCap = executeBoundedSplit({
		parentScore: 10,
		parentAncestry: [],
		requestedFanout: 2,
		activeDescendants: 6,
		budget: budgetCaps,
		sampleUnsplit: () => ({ score: 1, value: 'unsplit' }),
		sampleChild: () => ({ score: 1, value: 'child' }),
	});
	const ancestryCap = executeBoundedSplit({
		parentScore: 10,
		parentAncestry: [0, 1, 2],
		requestedFanout: 2,
		activeDescendants: 0,
		budget: budgetCaps,
		sampleUnsplit: () => ({ score: 1, value: 'unsplit' }),
		sampleChild: () => ({ score: 1, value: 'child' }),
	});
	const executionChecks = {
		cappedStatus: capped.status,
		cappedReason: capped.status === 'unsplit' ? capped.reason : null,
		cappedUnsplitCalls: unsplitCalls,
		cappedChildCalls: childCalls,
		splitStatus: split.status,
		splitChildCount: split.status === 'split' ? split.children.length : 0,
		splitAncestries: split.status === 'split' ? split.children.map((child) => child.splitAncestry) : [],
		splitWeightsSum:
			split.status === 'split'
				? split.children.reduce((sum, child) => sum + child.weight, 0)
				: 0,
		activeCapStatus: activeCap.status,
		activeCapReason: activeCap.status === 'refused' ? activeCap.reason : null,
		ancestryCapReason: ancestryCap.status === 'unsplit' ? ancestryCap.reason : null,
		noDroppedChildren:
			capped.status === 'unsplit' &&
			unsplitCalls === 1 &&
			childCalls === 0 &&
			split.status === 'split' &&
			split.children.length === 3 &&
			activeCap.status === 'refused' &&
			ancestryCap.status !== 'split',
	};
	const measuredMseRatio = roughSplit.mse / roughUnsplit.mse;
	const predictedRatio =
		roughSplit.predictedMatchedCostVariance / roughUnsplit.predictedMatchedCostVariance;
	const correlatedRatio = correlatedNaiveSplit.mse / correlatedUnsplit.mse;
	return {
		budget,
		trialsPerRandomization: trials,
		rough: {
			decision: roughDecision,
			unsplit: roughUnsplit,
			split: roughSplit,
			predictedRatio,
			measuredMseRatio,
			pairedImprovement: pairedDifference(
				roughSplit.perReplicateMse,
				roughUnsplit.perReplicateMse,
				701,
			),
		},
		smoothDecision: {
			selectedFanout: smoothDecision.selectedFanout,
			splitSupported: smoothDecision.splitSupported,
			reason: smoothDecision.reason,
		},
		deltaDecision: {
			selectedFanout: deltaDecision.selectedFanout,
			splitSupported: deltaDecision.splitSupported,
			reason: deltaDecision.reason,
		},
		correlation: {
			trueCorrelation,
			pilotBundles,
			pilotChildCount,
			measuredCorrelation,
			naiveIndependentFanout: correlatedNaiveK,
			correlationAwareFanout: correlatedDecision.selectedFanout,
			correlationAwareReason: correlatedDecision.reason,
			correlatedUnsplit: correlatedUnsplit,
			correlatedNaiveSplit: correlatedNaiveSplit,
			matchedCostMseRatioOfNaiveSplit: correlatedRatio,
		},
		executionChecks,
		gates: {
			roughGainPassed: measuredMseRatio <= STAGE_5A_GATES.splittingVarianceRatioMax,
			predictionConsistent: Math.abs(measuredMseRatio - predictedRatio) <= 0.25 * predictedRatio,
			smoothUnsplit: smoothDecision.selectedFanout === 1 && !smoothDecision.splitSupported,
			deltaUnsplit: deltaDecision.selectedFanout === 1 && !deltaDecision.splitSupported,
			correlationGuardPassed:
				correlatedDecision.selectedFanout === 1 &&
				correlatedRatio > 1 &&
				executionChecks.noDroppedChildren,
		},
	};
}

function stratSmooth(u: number, v: number): number {
	return 1 + 0.6 * Math.cos(TWO_PI * u) * Math.cos(TWO_PI * v);
}

function stratRough(u: number, v: number): number {
	return u + v < 0.7 ? 1 : 0;
}

function stratNarrow(u: number, v: number): number {
	const du = u - 0.62;
	const dv = v - 0.37;
	return du * du + dv * dv <= 0.07 * 0.07 ? 1 : 0;
}

function simulateStratifiedControl(
	id: string,
	fn: (u: number, v: number) => number,
	exact: number,
	gain: number,
) {
	const roots = 64;
	const trials = 32;
	const arms = ['iid', 'grid-2x2', 'grid-4x4'] as const;
	const orientations = [
		{ id: 'iid' as const, rows: 0, cols: 0 },
		{ id: 'grid-2x2' as const, rows: 2, cols: 2 },
		{ id: 'grid-4x4' as const, rows: 4, cols: 4 },
	];
	const perArm: Record<string, Stage5aArmMetric> = {};
	for (const arm of arms) {
		const orientation = orientations.find((entry) => entry.id === arm)!;
		const strata =
			orientation.rows > 0 ? createUniformGridStrata(orientation.rows, orientation.cols) : null;
		const samplesPerStratum = strata ? roots / strata.length : roots;
		const perRepEst: number[] = [];
		const perRepMse: number[] = [];
		for (let rep = 0; rep < REPLICATES; rep += 1) {
			let squaredSum = 0;
			let errorSum = 0;
			for (let trial = 0; trial < trials; trial += 1) {
				const rng = createRng(seedFor('stage5a', 'stratification', id, arm, rep, trial));
				let estimate = 0;
				if (!strata) {
					let sum = 0;
					for (let index = 0; index < roots; index += 1)
						sum += gain * fn(rng(), rng());
					estimate = sum / roots;
				} else {
					const inputs = strata.map((stratum) => {
						const values: number[] = [];
						for (let sample = 0; sample < samplesPerStratum; sample += 1) {
							const point = sampleUniformGridPoint(stratum, rng(), rng());
							values.push(gain * fn(point.u, point.v));
						}
						return {
							id: stratum.id,
							selectionProbability: stratum.selectionProbability,
							conditionalDensity: stratum.conditionalDensity,
							values,
						};
					});
					estimate = estimateStratifiedBundle(inputs).estimate;
				}
				const error = estimate - exact * gain;
				errorSum += error;
				squaredSum += error * error;
			}
			perRepEst.push(exact * gain + errorSum / trials);
			perRepMse.push(squaredSum / trials);
		}
		perArm[arm] = armMetric(
			`${id}-${arm}`,
			exact * gain,
			0,
			perRepEst,
			perRepMse,
			roots,
			trials,
		);
	}
	return {
		id,
		exact,
		gain,
		arms: perArm as Record<(typeof arms)[number], Stage5aArmMetric>,
		varianceRatios: {
			grid2x2OverIid: perArm['grid-2x2']!.mse / perArm.iid!.mse,
			grid4x4OverIid: perArm['grid-4x4']!.mse / perArm.iid!.mse,
		},
		paired4x4VsIid: pairedDifference(perArm['grid-4x4']!.perReplicateMse, perArm.iid!.perReplicateMse, 801),
	};
}

function qualifyStratification() {
	const smoothExact = 1;
	const narrowExact = PI * 0.07 * 0.07;
	const smooth = simulateStratifiedControl('smooth', stratSmooth, smoothExact, 1);
	const smoothScaled = simulateStratifiedControl('smooth-gain-2.5', stratSmooth, smoothExact, 2.5);
	const roughExact = 0.245;
	const rough = simulateStratifiedControl('rough-wedge', stratRough, roughExact, 1);
	const narrow = simulateStratifiedControl('narrow-feature', stratNarrow, narrowExact, 1);
	const scalingGap = Math.abs(
		smoothScaled.varianceRatios.grid4x4OverIid / smooth.varianceRatios.grid4x4OverIid - 1,
	);
	return {
		rootsPerTrial: 64,
		trialsPerRandomization: 32,
		smooth,
		smoothScaled,
		rough,
		narrowFeature: narrow,
		gainScaling: {
			smooth4x4VarianceRatio: smooth.varianceRatios.grid4x4OverIid,
			smoothScaled4x4VarianceRatio: smoothScaled.varianceRatios.grid4x4OverIid,
			ratioGap: scalingGap,
			narrowFeatureVarianceRatio: narrow.varianceRatios.grid4x4OverIid,
			gainTransferAssumed: false,
		},
		gates: {
			smoothGainPassed:
				smooth.varianceRatios.grid4x4OverIid <=
				STAGE_5A_GATES.stratificationSmoothVarianceRatioMax,
			roughGainPassed:
				rough.varianceRatios.grid4x4OverIid <=
				STAGE_5A_GATES.stratificationRoughVarianceRatioMax,
			gainScalingConsistent: scalingGap <= 0.25,
			narrowFeatureDoesNotTransfer:
				narrow.varianceRatios.grid4x4OverIid >
				STAGE_5A_GATES.stratificationSmoothVarianceRatioMax,
		},
	};
}

function qualifyInference() {
	// H2: independent Owen scrambles, shared channel samples, covariance and
	// gain transform. Each row is one independent replicate randomization.
	const replicateMeans: number[][] = [];
	const independentReplicateMeans: number[][] = [];
	const roots = 256;
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		const sharedA = createSobolOwenSampler({ seedKey: `stage5a-inference-shared-${rep}` });
		let sumA = 0;
		let sumB = 0;
		for (let index = 0; index < roots; index += 1) {
			const u = sharedA.sample(index, 0);
			sumA += u;
			sumB += u * u;
		}
		replicateMeans.push([sumA / roots, sumB / roots]);
		const independentA = createSobolOwenSampler({ seedKey: `stage5a-inference-independent-a-${rep}` });
		const independentB = createSobolOwenSampler({ seedKey: `stage5a-inference-independent-b-${rep}` });
		let sumIA = 0;
		let sumIB = 0;
		for (let index = 0; index < roots; index += 1) {
			sumIA += independentA.sample(index, 0);
			const u = independentB.sample(index, 0);
			sumIB += u * u;
		}
		independentReplicateMeans.push([sumIA / roots, sumIB / roots]);
	}
	const inference = inferReplicateMeans(replicateMeans);
	if (!inference.ok) throw new Error('Replicate covariance unexpectedly failed.');
	const gain = [
		[2, 0],
		[0, 0.5],
	];
	const transformed = transformCovarianceUpper(inference.value.covarianceUpper, 2, gain);
	if (!transformed.ok) throw new Error('Covariance gain transform unexpectedly failed.');
	const directTransformedMeans = replicateMeans.map((row) => [2 * row[0]!, 0.5 * row[1]!]);
	const directTransformed = inferReplicateMeans(directTransformedMeans);
	if (!directTransformed.ok) throw new Error('Direct transformed covariance failed.');
	const transformGap = Math.max(
		...transformed.value.upperTriangle.map((value, index) =>
			Math.abs(value - directTransformed.value.covarianceUpper[index]!),
		),
	);
	const covarianceFull = inference.value.covarianceFull;
	const varA = covarianceFull[0]![0]!;
	const varB = covarianceFull[1]![1]!;
	const covAB = covarianceFull[0]![1]!;
	const correlation = varA > 0 && varB > 0 ? covAB / Math.sqrt(varA * varB) : 0;
	const linearWeights = [1, -1];
	const fullLinearVariance =
		linearWeights[0]! ** 2 * varA +
		linearWeights[1]! ** 2 * varB +
		2 * linearWeights[0]! * linearWeights[1]! * covAB;
	const diagonalLinearVariance = linearWeights[0]! ** 2 * varA + linearWeights[1]! ** 2 * varB;
	const sharedDifference = replicateMeans.map((row) => row[0]! - row[1]!);
	const independentDifference = independentReplicateMeans.map((row) => row[0]! - row[1]!);
	const sharedDifferenceVar = meanConfidenceInterval95(sharedDifference).sampleVariance;
	const independentDifferenceVar = meanConfidenceInterval95(independentDifference).sampleVariance;

	// H6: correlated bundles with equal root weights and an optimistic ESS
	// diagnostic; actual run variance is compared with the naive IID formula.
	const bundleCount = 8;
	const bundleSize = 8;
	const bundleRuns: number[][] = [];
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		const rng = createRng(seedFor('stage5a', 'correlated-bundles', rep));
		const run: number[] = [];
		for (let bundle = 0; bundle < bundleCount; bundle += 1) {
			const common = 2 * (2 * rng() - 1);
			for (let sample = 0; sample < bundleSize; sample += 1)
				run.push(common + (2 * rng() - 1));
		}
		bundleRuns.push(run);
	}
	const runMeans = bundleRuns.map((run) => run.reduce((sum, value) => sum + value, 0) / run.length);
	const betweenRunVariance = meanConfidenceInterval95(runMeans).sampleVariance;
	const withinRunNaiveVariances = bundleRuns.map((run) => {
		const mean = run.reduce((sum, value) => sum + value, 0) / run.length;
		const variance = run.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (run.length - 1);
		return variance / run.length;
	});
	const naiveMeanVariance =
		withinRunNaiveVariances.reduce((sum, value) => sum + value, 0) /
		withinRunNaiveVariances.length;
	const bundleVarianceRatio = betweenRunVariance / naiveMeanVariance;
	const tailDiagnostics = weightTailDiagnostics(bundleRuns[0]!.map(() => 1));
	const sharedPairBootstrap = pairedBootstrapMeanInterval(
		sharedDifference,
		independentDifference,
		{ resamples: 800, seed: 901 },
	);
	const singleReplicateGuard = inferReplicateMeans([[1, 2]]);
	const tailWeights = Array.from({ length: 64 }, (_, index) => (index < 48 ? 1 : 0));
	const tailWeightDiagnostics = weightTailDiagnostics(tailWeights);
	return {
		independentRandomizations: REPLICATES,
		rootsPerRandomization: roots,
		replicateMeans,
		inference: {
			replicateCount: inference.value.replicateCount,
			mean: inference.value.mean,
			covarianceFull,
			intervals95: inference.value.intervals95,
			correlation,
		},
		linearCombination: {
			weights: linearWeights,
			fullCovarianceVariance: fullLinearVariance,
			diagonalOnlyVariance: diagonalLinearVariance,
			fullVsDiagonalRatio: diagonalLinearVariance > 0 ? fullLinearVariance / diagonalLinearVariance : 0,
		},
		gainTransform: {
			gain,
			upperTriangle: transformed.value.upperTriangle,
			maxAbsDifferenceFromReplicateTransform: transformGap,
		},
		sharedScramble: {
			sharedDifferenceVariance: sharedDifferenceVar,
			independentDifferenceVariance: independentDifferenceVar,
			varianceRatioSharedVsIndependent:
				independentDifferenceVar > 0 ? sharedDifferenceVar / independentDifferenceVar : 0,
			pairedBootstrapDifferenceMean: sharedPairBootstrap.meanDifference,
			pairedBootstrap95: {
				lower: sharedPairBootstrap.lower,
				upper: sharedPairBootstrap.upper,
			},
		},
		correlatedBundles: {
			bundleCount,
			bundleSize,
			totalRoots: bundleCount * bundleSize,
			essDiagnostic: tailDiagnostics.effectiveSampleSizeDiagnostic,
			occupancy: tailDiagnostics.occupancy,
			naiveIidMeanVariance: naiveMeanVariance,
			measuredRunMeanVariance: betweenRunVariance,
			varianceRatioMeasuredVsNaive: bundleVarianceRatio,
			tailWeightsDiagnostic: tailWeightDiagnostics,
			note: 'ESS is a root-weight diagnostic, not an independent sample count.',
		},
		singleReplicateGuard: {
			ok: singleReplicateGuard.ok,
			reason: singleReplicateGuard.ok ? null : singleReplicateGuard.reason,
		},
		gates: {
			fullCovarianceOffDiagonalNonzero: Math.abs(covAB) > 1e-12,
			gainTransformMatches: transformGap <= 1e-10,
			fullVsDiagonalDiffers:
				Math.abs(fullLinearVariance - diagonalLinearVariance) >
				0.05 * Math.max(diagonalLinearVariance, 1e-12),
			sharedScrambleCorrelated: Math.abs(correlation) > 0.2,
			bundleVarianceInflated:
				bundleVarianceRatio >= STAGE_5A_GATES.tailVarianceRatioMin,
			singleReplicateWithheld: !singleReplicateGuard.ok,
		},
	};
}

function qualifyCost(
	rqmc: ReturnType<typeof qualifyRqmc>,
	proposals: ReturnType<typeof qualifyDirectionalProposals>,
	allocation: ReturnType<typeof qualifyAllocation>,
	splitting: ReturnType<typeof qualifySplitting>,
	stratification: ReturnType<typeof qualifyStratification>,
) {
	const requiredRoots = (mse: number, roots: number, exact: number, toleranceRel: number) => {
		const variancePerRoot = Math.max(mse * roots, 1e-30);
		const tolerance = Math.max(1e-12, toleranceRel * exact);
		return Math.ceil(variancePerRoot / (tolerance * tolerance));
	};
	const toleranceRel = 0.02;
	const tinyBaseRoots = requiredRoots(
		proposals.tinyAperture.base.mse,
		proposals.tinyAperture.base.rootsPerRandomization,
		proposals.tinyAperture.exactSolidAngle,
		toleranceRel,
	);
	const tinyMixtureRoots = requiredRoots(
		proposals.tinyAperture.mixture.mse,
		proposals.tinyAperture.mixture.rootsPerRandomization,
		proposals.tinyAperture.exactSolidAngle,
		toleranceRel,
	);
	const geometrySetupWork = 64;
	const geometryPerRootWork = 3;
	const basePerRootWork = 1;
	const geometryTotalWork =
		geometrySetupWork + tinyMixtureRoots * geometryPerRootWork;
	const baseTotalWork = tinyBaseRoots * basePerRootWork;
	const geometryMemoryBytes = proposals.supportDiagnostics.componentCount * 128 + 512;
	const rqmcSetupWork = 32;
	const rqmcMemoryBytes = 2048;
	const rqmcBaseRequiredRoots = requiredRoots(
		rqmc.arms.iidSmooth.mse,
		rqmc.arms.iidSmooth.rootsPerRandomization,
		rqmc.exact.smooth,
		toleranceRel,
	);
	const rqmcCandidateRequiredRoots = requiredRoots(
		rqmc.arms.rqmcSmooth.mse,
		rqmc.arms.rqmcSmooth.rootsPerRandomization,
		rqmc.exact.smooth,
		toleranceRel,
	);
	const rqmcMatchedQualityRootsRatio = rqmcCandidateRequiredRoots / rqmcBaseRequiredRoots;
	const rqmcTotalWorkRatio =
		(rqmcSetupWork + rqmcCandidateRequiredRoots * basePerRootWork) /
		(rqmcBaseRequiredRoots * basePerRootWork);
	const rqmcBreakEvenRoots =
		rqmcMatchedQualityRootsRatio < 1
			? Math.ceil(rqmcSetupWork / (1 - rqmcMatchedQualityRootsRatio))
			: null;
	const lobeBaseRoots = requiredRoots(
		proposals.roughEventGuide.base.mse,
		proposals.roughEventGuide.measurementRoots,
		proposals.roughEventGuide.lobeExactSolidAngle,
		toleranceRel,
	);
	const lobeGuideRoots = requiredRoots(
		proposals.roughEventGuide.guideMixture.mse,
		proposals.roughEventGuide.measurementRoots,
		proposals.roughEventGuide.lobeExactSolidAngle,
		toleranceRel,
	);
	const guidePilotRoots = proposals.roughEventGuide.pilotRoots;
	const guideCells = proposals.roughEventGuide.guideStats.cellCount;
	const guideFitWork = guideCells * (1 + 9) + guidePilotRoots;
	const guidePerRootWork = 3;
	const guideTotalWork =
		guidePilotRoots + guideFitWork + lobeGuideRoots * guidePerRootWork;
	const lobeBaseWork = lobeBaseRoots * basePerRootWork;
	const guideMemoryBytes = proposals.roughEventGuide.guideStats.storageBytes;
	const guideBreakEvenRoots =
		lobeBaseWork > lobeGuideRoots * guidePerRootWork
			? Math.ceil(
					(guidePilotRoots + guideFitWork) /
						(Math.max(1e-12, lobeBaseWork / lobeGuideRoots - guidePerRootWork)),
				)
			: null;
	const editEpochs = 8;
	const geometryPerEditWork = geometrySetupWork + tinyMixtureRoots * geometryPerRootWork;
	const guidePerEditWork = guidePilotRoots + guideFitWork + lobeGuideRoots * guidePerRootWork;
	const matchedQualityReferenceBudget = 100_000;
	const splittingMeasurementRatio = splitting.rough.measuredMseRatio;
	const splittingPilotRoots = splitting.correlation.pilotBundles * 2;
	const splittingBreakEvenCost =
		splittingMeasurementRatio < 1
			? Math.ceil(splittingPilotRoots / (1 - splittingMeasurementRatio))
			: null;
	const splittingTotalWorkRatio =
		(splittingPilotRoots + splittingMeasurementRatio * matchedQualityReferenceBudget) /
		matchedQualityReferenceBudget;
	const stratificationSetupWork = 16 * 8;
	const stratificationReferenceRoots = 1000;
	const stratificationVarianceRatio = stratification.smooth.varianceRatios.grid4x4OverIid;
	const stratificationTotalWorkRatio =
		(stratificationSetupWork + stratificationVarianceRatio * stratificationReferenceRoots) /
		stratificationReferenceRoots;
	const allocationPilotRoots = allocation.pilot.totalPilotRoots;
	const allocationVarianceRatioMeasured = allocation.varianceRatios.measuredBalancedVsFixed;
	const allocationBreakEvenCost =
		allocationVarianceRatioMeasured < 1
			? Math.ceil(allocationPilotRoots / (1 - allocationVarianceRatioMeasured))
			: null;
	const allocationTotalWorkRatio =
		(allocationPilotRoots + allocationVarianceRatioMeasured * matchedQualityReferenceBudget) /
		matchedQualityReferenceBudget;
	const costArms = [
		{
			id: 'iid-base',
			kind: 'control' as const,
			setupWork: 0,
			pilotRoots: 0,
			memoryBytes: 0,
			editRebuildPilot: false,
			matchedQualityWorkRatio: 1,
			matchedQualityRootsRatio: 1,
			selected: false,
		},
		{
			id: 'rqmc-owen',
			kind: 'sampling-law' as const,
			setupWork: rqmcSetupWork,
			pilotRoots: 0,
			memoryBytes: rqmcMemoryBytes,
			editRebuildPilot: false,
			matchedQualityWorkRatio: rqmcTotalWorkRatio,
			matchedQualityRootsRatio: rqmcMatchedQualityRootsRatio,
			requiredRootsBase: rqmcBaseRequiredRoots,
			requiredRootsCandidate: rqmcCandidateRequiredRoots,
			breakEvenRoots: rqmcBreakEvenRoots,
			selected: rqmc.gates.smoothGainPassed,
		},
		{
			id: 'geometry-defensive-mixture',
			kind: 'proposal' as const,
			setupWork: geometrySetupWork,
			pilotRoots: 0,
			memoryBytes: geometryMemoryBytes,
			editRebuildPilot: false,
			matchedQualityWorkRatio: geometryTotalWork / baseTotalWork,
			matchedQualityRootsRatio: tinyMixtureRoots / tinyBaseRoots,
			requiredRootsBase: tinyBaseRoots,
			requiredRootsCandidate: tinyMixtureRoots,
			selected: proposals.tinyAperture.gates.mixtureGainPassed,
		},
		{
			id: 'learned-defensive-guide',
			kind: 'guide' as const,
			setupWork: guideFitWork,
			pilotRoots: guidePilotRoots,
			memoryBytes: guideMemoryBytes,
			editRebuildPilot: true,
			matchedQualityWorkRatio: guideTotalWork / lobeBaseWork,
			matchedQualityRootsRatio: lobeGuideRoots / lobeBaseRoots,
			requiredRootsBase: lobeBaseRoots,
			requiredRootsCandidate: lobeGuideRoots,
			breakEvenRoots: guideBreakEvenRoots,
			selected: proposals.roughEventGuide.gates.guideBeatsBase,
		},
		{
			id: 'bounded-splitting',
			kind: 'splitting' as const,
			setupWork: 0,
			pilotRoots: splittingPilotRoots,
			memoryBytes: 1024,
			editRebuildPilot: false,
			matchedQualityWorkRatio: splittingTotalWorkRatio,
			matchedQualityRootsRatio: splittingMeasurementRatio,
			breakEvenCost: splittingBreakEvenCost,
			referenceBudget: matchedQualityReferenceBudget,
			selected: splitting.gates.roughGainPassed && splitting.gates.correlationGuardPassed,
		},
		{
			id: 'source-stratification-4x4',
			kind: 'stratification' as const,
			setupWork: stratificationSetupWork,
			pilotRoots: 0,
			memoryBytes: 16 * 64,
			editRebuildPilot: false,
			matchedQualityWorkRatio: stratificationTotalWorkRatio,
			matchedQualityRootsRatio: stratificationVarianceRatio,
			referenceRoots: stratificationReferenceRoots,
			selected: stratification.gates.smoothGainPassed,
		},
		{
			id: 'allocation-variance-balanced',
			kind: 'allocation' as const,
			setupWork: 0,
			pilotRoots: allocationPilotRoots,
			memoryBytes: 4 * 64,
			editRebuildPilot: false,
			matchedQualityWorkRatio: allocationTotalWorkRatio,
			matchedQualityRootsRatio: allocationVarianceRatioMeasured,
			breakEvenCost: allocationBreakEvenCost,
			referenceBudget: matchedQualityReferenceBudget,
			selected:
				allocation.gates.balancedBeatsFixedMeasured && allocation.gates.minimumsPassed,
		},
	];
	const allocationVarianceRatio = allocation.varianceRatios.measuredBalancedVsFixed;
	const editInvalidationCost = {
		editEpochs,
		geometryPerEditWork,
		learnedGuidePerEditWork: guidePerEditWork,
		learnedGuideStaleMse: proposals.editInvalidation.staleMse,
		learnedGuideFreshMse: proposals.editInvalidation.freshMse,
		learnedGuideMseRatioStaleVsFresh: proposals.editInvalidation.mseRatio,
		guideNeedsPilotAfterEdit: proposals.editInvalidation.guideCurrentAfterEdit === false,
		geometryNeedsPilotAfterEdit: false,
		totalGuideWorkAcrossEdits: guidePerEditWork * editEpochs,
	};

	// Paired timing diagnostic: 8 independent paired blocks of base versus
	// defensive mixture sampling, alternating order. This is a single-process
	// diagnostic; the deterministic work ledger above controls selection.
	const timingDiffs: number[] = [];
	const timingBase: number[] = [];
	const timingMixture: number[] = [];
	const timingSeeds = Array.from({ length: REPLICATES }, (_, rep) =>
		seedFor('stage5a', 'paired-timing', rep),
	);
	const base = createUniformSphereComponent();
	const timerTarget = createDiscTargetComponent('timing-disc', [0, 0, 0], {
		center: [0, 0, 2],
		normal: [0, 0, -1],
		radius: 0.08,
	});
	const timerMixture = createDefensiveDirectionMixture({
		id: 'timing-mixture',
		base,
		baseShare: MIN_DEFENSIVE_BASE_SHARE,
		targets: [{ component: timerTarget, weight: 1 }],
	});
	const runTimed = (seed: number, mixture: boolean): number => {
		const rng = createRng(seed);
		const start = performance.now();
		let accumulator = 0;
		for (let index = 0; index < 1024; index += 1) {
			if (mixture) {
				const sample = timerMixture.sample(rng(), rng(), rng(), rng());
				if (timerTarget.pdf(sample.direction) > 0) accumulator += 1 / sample.pdf;
			} else {
				const sample = base.sample(rng(), rng(), 0.5);
				if (timerTarget.pdf(sample.direction) > 0) accumulator += 1 / sample.pdf;
			}
		}
		void accumulator;
		return performance.now() - start;
	};
	for (let rep = 0; rep < REPLICATES; rep += 1) {
		const seed = timingSeeds[rep]!;
		let baseMs: number;
		let mixtureMs: number;
		if (rep % 2 === 0) {
			baseMs = runTimed(seed, false);
			mixtureMs = runTimed(seed, true);
		} else {
			mixtureMs = runTimed(seed, true);
			baseMs = runTimed(seed, false);
		}
		timingBase.push(baseMs);
		timingMixture.push(mixtureMs);
		timingDiffs.push(baseMs - mixtureMs);
	}
	const timingPaired = pairedBootstrapMeanInterval(timingBase, timingMixture, {
		resamples: 800,
		seed: 902,
	});
	const timingMeanInterval = meanConfidenceInterval95(timingDiffs);
	return {
		toleranceRel,
		perRootWorkModel: {
			base: basePerRootWork,
			geometryMixture: geometryPerRootWork,
			learnedGuideMixture: guidePerRootWork,
			description:
				'Normalized evaluation work: base root = 1, proposal report includes sample + component/mixture density evaluation; setup/pilot/fit work are separate integer units.',
		},
		costArms,
		matchedQualityReferenceBudget,
		allocation: {
			budget: allocation.budget,
			pilotRoots: allocation.pilot.totalPilotRoots,
			measuredVarianceRatioBalancedVsFixed: allocationVarianceRatio,
			totalWorkRatioAtReferenceBudget: allocationTotalWorkRatio,
			breakEvenCost: allocationBreakEvenCost,
			referenceBudget: matchedQualityReferenceBudget,
			selected: allocation.gates.balancedBeatsFixedMeasured && allocation.gates.minimumsPassed,
		},
		editInvalidationCost,
		pairedTiming: {
			count: REPLICATES,
			baseMs: timingBase,
			mixtureMs: timingMixture,
			pairedMeanDifferenceMs: timingMeanInterval.mean,
			studentT95: {
				lower: timingMeanInterval.lower,
				upper: timingMeanInterval.upper,
			},
			pairedBootstrap95: {
				lower: timingPaired.lower,
				upper: timingPaired.upper,
				probabilityPositive: timingPaired.probabilityPositive,
			},
			note: 'Single-process paired timing diagnostic; adoption uses matched-quality deterministic work ledger, not wall time.',
		},
		gates: {
			geometryMixtureSavesWork:
				geometryTotalWork <= 0.5 * baseTotalWork &&
				proposals.tinyAperture.gates.mixtureGainPassed,
			learnedGuideAmortizes:
				guideTotalWork <= 0.75 * lobeBaseWork &&
				proposals.roughEventGuide.gates.guideBeatsBase,
			allocationSavesMeasuredVariance:
				allocationVarianceRatio < 1 &&
				allocationTotalWorkRatio < 1 &&
				allocationBreakEvenCost !== null,
			splittingSavesMatchedCostWork:
				splitting.rough.measuredMseRatio <= STAGE_5A_GATES.splittingVarianceRatioMax &&
				splittingTotalWorkRatio < 1 &&
				splittingBreakEvenCost !== null,
			stratificationSavesMatchedCostWork:
				stratification.smooth.varianceRatios.grid4x4OverIid <=
					STAGE_5A_GATES.stratificationSmoothVarianceRatioMax &&
				stratificationTotalWorkRatio <= 0.75,
			rqmcSavesMatchedQualityRoots:
				rqmcMatchedQualityRootsRatio < 1 && rqmcTotalWorkRatio < 1,
		},
	};
}

export function runStage5aQualification() {
	const rqmc = qualifyRqmc();
	const proposals = qualifyDirectionalProposals();
	const allocation = qualifyAllocation();
	const splitting = qualifySplitting();
	const stratification = qualifyStratification();
	const inference = qualifyInference();
	const cost = qualifyCost(rqmc, proposals, allocation, splitting, stratification);
	const dispositions: Stage5aDisposition[] = [
		{
			obligation: 'A5',
			decision:
				proposals.supportBoundPassed &&
				proposals.normalizationPassed &&
				proposals.tinyAperture.gates.mixtureGainPassed &&
				proposals.bounds.varianceRatio >= 1
					? 'selected'
					: 'conditional',
			rationale: `Defensive geometry mixture with baseShare=${MIN_DEFENSIVE_BASE_SHARE} keeps base/mixture bound ≤${STAGE_5A_GATES.defensiveSupportBoundMax}; tiny-aperture variance reduction ${proposals.tinyAperture.varianceReduction.toFixed(1)}×, bounds-face mixture/base MSE ratio ${proposals.bounds.varianceRatio.toFixed(3)}. Base-only remains the support control; bare target-only is diagnostic, not an unrestricted proposal.`,
		},
		{
			obligation: 'A6',
			decision:
				proposals.twoArches.gates.jointBeatsBase &&
				proposals.twoArches.gates.singleTargetBiased &&
				proposals.screenedPortal.gates.geometryBeatsBase &&
				proposals.zeroProbabilityLearnedBin.gates.defensiveDetects
					? 'selected'
					: 'conditional',
			rationale: `Two-arches joint mixture reduces MSE versus base; a single target misses the second arch by ${proposals.twoArches.systematicBiasBound.toFixed(4)} sr (separate bias bound). Screened portal geometry mixture MSE ratio ${(proposals.screenedPortal.base.mse / Math.max(proposals.screenedPortal.geometryMixture.mse, 1e-30)).toFixed(1)}×. A zero-probability learned bin is missed by the bare table on all 8 randomizations and detected by the defensive mixture on ${proposals.zeroProbabilityLearnedBin.detectionCounts.defensiveMixture}/8. Frozen learned tables are conditional components only, with positive floors and provenance invalidation.`,
		},
		{
			obligation: 'D1',
			decision:
				rqmc.gates.smoothGainPassed && rqmc.gates.roughGainPassed && rqmc.gates.misalignedControlWorse
					? 'selected'
					: rqmc.gates.smoothGainPassed
						? 'conditional'
						: 'retired',
			rationale: `Owen-scrambled Sobol versus IID on 8 independent scrambles at ${rqmc.rootsPerRandomization} roots: smooth MSE ratio ${rqmc.smoothVarianceRatio.toExponential(3)}, rough-indicator MSE ratio ${rqmc.roughVarianceRatio.toExponential(3)}; deliberately misaligned higher-dimension control (dimensions 8–11) MSE ratio ${rqmc.misalignedRatio.toFixed(2)}. IID remains the independent control.`,
		},
		{
			obligation: 'D2/D3',
			decision: rqmc.gates.invariantsPassed ? 'selected' : 'conditional',
			rationale: `Typed fixed-dimension skip map, chunk/reorder/restart invariance, separate lane/split/rejection/child streams and independent replicate scrambles: ${JSON.stringify(rqmc.plannedInvariants)}. Nested prefix MSE progression is reported at 64/256/1024 roots.`,
		},
		{
			obligation: 'D4',
			decision:
				proposals.supportBoundPassed && proposals.normalizationPassed ? 'selected' : 'conditional',
			rationale: `Defensive support probes: guaranteed=${proposals.supportDiagnostics.supportGuaranteed}, max baseOverMixture=${proposals.supportDiagnostics.maxBaseOverMixture.toFixed(6)} (bound ${proposals.supportDiagnostics.boundBaseOverMixture}), min density ${proposals.supportDiagnostics.minMixtureDensity.toExponential(3)}. Learned tables retain the same base floor.`,
		},
		{
			obligation: 'D5',
			decision: proposals.overlapPdfExact <= 1e-12 ? 'selected' : 'conditional',
			rationale: `Overlapping target densities sum as mixture components; measured overlap PDF absolute error ${proposals.overlapPdfExact.toExponential(3)}. Sample/density consistency max relative error ${Math.max(...proposals.sampleConsistency.map((entry) => entry.maxRelativePdfError)).toExponential(3)}; disc/rect/annulus normalization errors ${proposals.normalization.map((entry) => entry.normalizationError.toExponential(2)).join('/')}.`,
		},
		{
			obligation: 'D6',
			decision:
				allocation.gates.balancedBeatsFixedMeasured &&
				allocation.gates.balancedBeatsFluxMeasured &&
				allocation.gates.minimumsPassed
					? 'selected'
					: 'conditional',
			rationale: `Variance-balanced allocation (pilot variance incl. gains/risk, root costs, minima) reduces measured MSE ${(1 / allocation.varianceRatios.measuredBalancedVsFixed).toFixed(2)}× versus fixed equal-cost and ${(1 / allocation.varianceRatios.measuredBalancedVsFlux).toFixed(2)}× versus flux-proportional at the same total cost ${allocation.budget}; fixed and flux-proportional remain retired defaults.`,
		},
		{
			obligation: 'D7',
			decision:
				proposals.roughEventGuide.gates.guideBeatsBase &&
				proposals.roughEventGuide.gates.floorPassed &&
				proposals.editInvalidation.guideCurrentAfterEdit === false &&
				proposals.editInvalidation.mseRatio >= 1
					? 'selected'
					: 'conditional',
			rationale: `Frozen pilot-trained guide with separate training pilot (${proposals.roughEventGuide.pilotRoots} roots) reduces rough-event MSE ${proposals.roughEventGuide.varianceReduction.toFixed(1)}× versus base at ${proposals.roughEventGuide.measurementRoots} measurement roots; table ${proposals.roughEventGuide.guideStats.storageBytes} estimated bytes, min density/uniform ${proposals.roughEventGuide.guideStats.minDensityOverUniform.toFixed(3)}. Provenance edit invalidates the table (fresh/stale MSE ratio ${proposals.editInvalidation.mseRatio.toFixed(2)}); stale tables stay supported only by the defensive base share. Bare tables are retired.`,
		},
		{
			obligation: 'D8',
			decision:
				splitting.gates.roughGainPassed &&
				splitting.gates.smoothUnsplit &&
				splitting.gates.deltaUnsplit &&
				splitting.gates.correlationGuardPassed
					? 'selected'
					: 'conditional',
			rationale: `Bounded K=${splitting.rough.decision.selectedFanout} splitting reduces measured matched-cost MSE ${(1 / splitting.rough.measuredMseRatio).toFixed(2)}× against one continuation (predicted ratio ${splitting.rough.predictedRatio.toFixed(3)}); smooth and delta controls stay unsplit. Shared-randomness pilot correlation ${splitting.correlation.measuredCorrelation.toFixed(3)} forces unsplit (naive independent formula would pick K=${splitting.correlation.naiveIndependentFanout} and increase matched-cost MSE ${splitting.correlation.matchedCostMseRatioOfNaiveSplit.toFixed(2)}×). Caps never drop children.`,
		},
		{
			obligation: 'D9',
			decision:
				stratification.gates.smoothGainPassed && stratification.gates.gainScalingConsistent
					? 'selected'
					: 'conditional',
			rationale: `4×4 source-grid complete bundle versus IID at 64 roots: smooth MSE ratio ${stratification.smooth.varianceRatios.grid4x4OverIid.toFixed(3)}, rough-wedge ratio ${stratification.rough.varianceRatios.grid4x4OverIid.toFixed(3)}. A narrow shifted feature gives ratio ${stratification.narrowFeature.varianceRatios.grid4x4OverIid.toFixed(3)} (gain is not assumed to transfer); gain ×2.5 scales variance consistently (ratio gap ${stratification.gainScaling.ratioGap.toFixed(3)}).`,
		},
		{
			obligation: 'D10',
			decision: 'conditional' as const,
			rationale: `Matched-quality deterministic work ledger includes setup, pilot, table memory, edit rebuilds and root work at a declared ${cost.matchedQualityReferenceBudget}-cost-unit reference block. Tiny-aperture geometry mixture (2% tolerance) requires ${cost.costArms.find((arm) => arm.id === 'geometry-defensive-mixture')?.requiredRootsBase} -> ${cost.costArms.find((arm) => arm.id === 'geometry-defensive-mixture')?.requiredRootsCandidate} roots; learned rough guide requires ${cost.costArms.find((arm) => arm.id === 'learned-defensive-guide')?.requiredRootsBase} -> ${cost.costArms.find((arm) => arm.id === 'learned-defensive-guide')?.requiredRootsCandidate} roots plus pilot/fit and re-pilot after each provenance edit. Geometry targets need no pilot; learned tables need ${proposals.editInvalidation.guideCurrentAfterEdit === false ? 'rebuild' : 'no rebuild'} on edit. Variance-balanced allocation break-even cost ${cost.allocation.breakEvenCost}; splitting break-even cost ${cost.costArms.find((arm) => arm.id === 'bounded-splitting')?.breakEvenCost}; total-work ratios at the reference block: RQMC ${cost.costArms.find((arm) => arm.id === 'rqmc-owen')?.matchedQualityWorkRatio.toFixed(3)}, geometry ${cost.costArms.find((arm) => arm.id === 'geometry-defensive-mixture')?.matchedQualityWorkRatio.toExponential(3)}, guide ${cost.costArms.find((arm) => arm.id === 'learned-defensive-guide')?.matchedQualityWorkRatio.toFixed(3)}, splitting ${cost.costArms.find((arm) => arm.id === 'bounded-splitting')?.matchedQualityWorkRatio.toFixed(3)}, stratification ${cost.costArms.find((arm) => arm.id === 'source-stratification-4x4')?.matchedQualityWorkRatio.toFixed(3)}, allocation ${cost.costArms.find((arm) => arm.id === 'allocation-variance-balanced')?.matchedQualityWorkRatio.toFixed(3)}. Final adoption and presentation costs remain Stage 6b; paired timing is diagnostic only.`,
		},
		{
			obligation: 'H2',
			decision:
				inference.gates.gainTransformMatches &&
				inference.gates.fullVsDiagonalDiffers &&
				inference.gates.singleReplicateWithheld
					? 'selected'
					: 'conditional',
			rationale: `Full replicate covariance over 8 independent scrambles has channel correlation ${inference.inference.correlation.toFixed(3)}; linear-combination variance full/diagonal ratio ${inference.linearCombination.fullVsDiagonalRatio.toFixed(3)}. Gain transform matches direct transformed replicate covariance to ${inference.gainTransform.maxAbsDifferenceFromReplicateTransform.toExponential(2)}. Single-replicate covariance is withheld (${inference.singleReplicateGuard.reason}).`,
		},
		{
			obligation: 'H6',
			decision:
				inference.gates.sharedScrambleCorrelated &&
				inference.gates.bundleVarianceInflated
					? 'selected'
					: 'conditional',
			rationale: `Correlated bundles: ${inference.correlatedBundles.bundleCount} bundles × ${inference.correlatedBundles.bundleSize} roots have equal-weight ESS diagnostic ${inference.correlatedBundles.essDiagnostic.toFixed(1)}, but measured run-mean variance is ${inference.correlatedBundles.varianceRatioMeasuredVsNaive.toFixed(2)}× the naive IID variance (clusters, not roots). Shared-scramble channel correlation ${inference.inference.correlation.toFixed(3)} changes difference variance ${inference.sharedScramble.varianceRatioSharedVsIndependent.toFixed(3)}× vs independent scrambles. Paired edits use paired differences/bootstrap, never independent groups; ESS stays diagnostic-only.`,
		},
	];
	const u5Decision = {
		proposals:
			proposals.supportBoundPassed && proposals.tinyAperture.gates.mixtureGainPassed
				? 'Select defensive geometry-guided proposals with baseShare=1/4; learned frozen tables only as defensive components for rough/unknown geometry; retire bare target/table-only proposals.'
				: 'Do not select proposals until gates pass.',
		splitting:
			splitting.gates.roughGainPassed &&
			splitting.gates.correlationGuardPassed &&
			splitting.gates.smoothUnsplit &&
			splitting.gates.deltaUnsplit
				? 'Select bounded rough-interface splitting with measured parent/child correlation; keep one continuation for smooth/delta controls and when correlation removes the variance saving.'
				: 'Do not select splitting until gates pass.',
		control: 'IID primary sampling and one continuation remain the qualified controls.',
	};
	const obligations: Record<string, boolean> = {
		A5: proposals.supportBoundPassed && proposals.tinyAperture.gates.mixtureGainPassed,
		A6:
			proposals.twoArches.gates.jointBeatsBase &&
			proposals.twoArches.gates.singleTargetBiased &&
			proposals.screenedPortal.gates.geometryBeatsBase &&
			proposals.zeroProbabilityLearnedBin.gates.defensiveDetects,
		D1:
			rqmc.gates.smoothGainPassed &&
			rqmc.gates.roughGainPassed &&
			rqmc.gates.misalignedControlWorse,
		D2: rqmc.plannedInvariants.chunkReorderRestartExact && rqmc.plannedInvariants.dimensionSkipExact,
		D3:
			rqmc.plannedInvariants.replicateScrambleSeparated &&
			rqmc.prefixMonotone,
		D4: proposals.supportBoundPassed,
		D5:
			proposals.overlapPdfExact <= 1e-12 &&
			proposals.normalizationPassed &&
			proposals.sampleConsistency.every((entry) => entry.maxRelativePdfError <= 1e-10),
		D6:
			allocation.gates.balancedBeatsFixedMeasured &&
			allocation.gates.balancedBeatsFluxMeasured &&
			allocation.gates.minimumsPassed,
		D7:
			proposals.roughEventGuide.gates.guideBeatsBase &&
			proposals.roughEventGuide.gates.floorPassed &&
			proposals.editInvalidation.guideCurrentAfterEdit === false,
		D8:
			splitting.gates.roughGainPassed &&
			splitting.gates.predictionConsistent &&
			splitting.gates.smoothUnsplit &&
			splitting.gates.deltaUnsplit &&
			splitting.gates.correlationGuardPassed,
		D9:
			stratification.gates.smoothGainPassed &&
			stratification.gates.roughGainPassed &&
			stratification.gates.gainScalingConsistent &&
			stratification.gates.narrowFeatureDoesNotTransfer,
		D10:
			cost.gates.geometryMixtureSavesWork &&
			cost.gates.learnedGuideAmortizes &&
			cost.gates.allocationSavesMeasuredVariance &&
			cost.gates.splittingSavesMatchedCostWork &&
			cost.gates.stratificationSavesMatchedCostWork &&
			cost.gates.rqmcSavesMatchedQualityRoots,
		H2:
			inference.gates.fullCovarianceOffDiagonalNonzero &&
			inference.gates.gainTransformMatches &&
			inference.gates.fullVsDiagonalDiffers &&
			inference.gates.singleReplicateWithheld,
		H6:
			inference.gates.sharedScrambleCorrelated &&
			inference.gates.bundleVarianceInflated,
	};
	const w5Witnesses = {
		id: 'W5 · Sampling',
		iidControl: {
			smoothMse: rqmc.arms.iidSmooth.mse,
			roughMse: rqmc.arms.iidRough.mse,
		},
		owenScrambledRqmc: {
			smoothMse: rqmc.arms.rqmcSmooth.mse,
			roughMse: rqmc.arms.rqmcRough.mse,
			misalignedMse: rqmc.arms.misalignedSmooth.mse,
			prefixProgression: rqmc.prefixProgression,
			plannedInvariants: rqmc.plannedInvariants,
		},
		defensiveMixtureSupport: proposals.supportDiagnostics,
		tinyAperture: {
			exactSolidAngle: proposals.tinyAperture.exactSolidAngle,
			baseMse: proposals.tinyAperture.base.mse,
			targetMse: proposals.tinyAperture.target.mse,
			mixtureMse: proposals.tinyAperture.mixture.mse,
			varianceReduction: proposals.tinyAperture.varianceReduction,
		},
		twoArchesBiasBound: proposals.twoArches.systematicBiasBound,
		screenedPortal: proposals.screenedPortal.screenVisibleFraction,
		zeroProbabilityLearnedBinDetection: proposals.zeroProbabilityLearnedBin.detectionCounts,
		disjointRoute: {
			movedStaleMse: proposals.editInvalidation.staleMse,
			movedFreshMse: proposals.editInvalidation.freshMse,
			mseRatio: proposals.editInvalidation.mseRatio,
		},
		allocationVarianceRatios: allocation.varianceRatios,
		splittingMatchedCostMseRatio: splitting.rough.measuredMseRatio,
		stratificationVarianceRatios: {
			smooth: stratification.smooth.varianceRatios,
			rough: stratification.rough.varianceRatios,
			narrowFeature: stratification.narrowFeature.varianceRatios,
		},
	};
	return {
		stage: '5a' as const,
		date: '2026-12-17' as const,
		replicates: REPLICATES,
		gates: STAGE_5A_GATES,
		rqmc,
		proposals,
		allocation,
		splitting,
		stratification,
		inference,
		cost,
		dispositions,
		obligations,
		u5Decision,
		w5Witnesses,
		biasAndSystematicBudget: {
			rqmc: { systematicBound: 0, note: 'Closed-form control means; no quadrature.' },
			projection: {
				systematicBound: 'Target normalization errors reported per shape; bounds-face reference uses 48x48 target quadrature with 1% declared reference bound; portal reference uses 64x64 target grid with 0.5% declared reference bound.',
			},
			allocation: { systematicBound: 0, note: 'Known synthetic target means.' },
			splitting: { systematicBound: 0, note: 'Declared normal child/prefix model.' },
			stratification: { systematicBound: 0, note: 'Closed-form control integrals.' },
			inference: { systematicBound: 0, note: 'Exact replicate covariance and gain identity.' },
			separation: 'Statistical uncertainty is reported separately as Student-t intervals over 8 independent randomizations and paired bootstrap intervals for derived metrics. Systematic bounds are declared per experiment; the same bias is not charged twice.',
		},
		limits: [
			'Synthetic deterministic controls only; not the independent acceptance package, L0 evaluated F2 scenes or production worker evidence.',
			'Work units and storage bytes are analytical models, not measured Web Worker heap high-water, GPU residency, transfer bytes or presentation latency.',
			'The paired wall-clock timing diagnostic is single-process only and is not used for selection; adoption uses the matched-quality work ledger.',
			'Rough guides are frozen spherical histogram tables of fixed resolution (16x32 / 8x16 / 2x4 cases); rebuilding or re-piloting is required after provenance edits, and stale tables remain unbiased only through the defensive base floor.',
			'Splitting evidence uses declared normal equicorrelated child models and an independent shared-randomness pilot correlation; real path correlations and geometry remain to be measured in Stage 5b/5c.',
			'Allocation evidence uses a declared four-stratum synthetic risk/gain model; production regional risk, gains and source flux remain downstream inputs.',
			'Geometry normalization quadrature and portal/bounds reference integration use declared finite grids; reported reference bounds are separated from sampling uncertainty.',
			'No worker, presentation, D1 operator, Stage 3a or Stage 4b integration was added; forward-transport producer guards remain unchanged.',
		],
		downstreamHandoff: {
			stage5b:
				'Consume the qualified sampling contracts inside adaptive exchange/D2-D4 comparisons: preserve independent replicate fields through transport, respect sampling laws and allocation minima/root costs, and re-measure covariance for real rough interfaces.',
			stage5c:
				'Re-verify U2 and combine sampling x reconstruction x propagation on matched controls; use replicate-level inference, paired timing bootstrap and total setup/pilot/rebuild cost.',
			stage6a:
				'Wire selected sampling/proposal policies through the existing worker, bindings and presenter; keep IID/no-splitting fallbacks, enforce provenance/edit invalidation, report simultaneous CPU/GPU residency and transfer costs.',
			stage4c:
				'Carry full replicate covariance and gain transforms into spectral/response projection comparisons; do not infer independence from ESS or shared scrambles.',
			preserved:
				'forward-transport.ts producer refusal for rqmc-prefix/mixture laws, Stage 2c worker contracts and Stage 3a/4b ownership are unchanged.',
		},
		reproduction: [
			'npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5a/run.ts',
			'npx vitest run --mode fast apps/editor/tests/lib/render/g4/sampling-rqmc.test.ts apps/editor/tests/lib/render/g4/sampling-mixture-and-guide.test.ts apps/editor/tests/lib/render/g4/sampling-allocation-and-splitting.test.ts apps/editor/tests/lib/render/g4/sampling-inference.test.ts apps/editor/tests/lib/render/g4/stage-5a-qualification.test.ts',
			'npm run check -w @portfolio/editor',
			'npm run check:docs',
			'npx biome check apps/editor/src/lib/render/g4 apps/editor/tests/lib/render/g4 apps/editor/tests/e2e/g4-stage-5a',
			'git diff --check',
		],
	};
}


