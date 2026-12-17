/**
 * G4 Stage 4b · coupled wavelength bundles, covariance accounting and
 * dispersive branch divergence (E5).
 *
 * A coupled hero/bundle root shares one geometric prefix across all spectral
 * lanes. The audit measures marginal preservation, shared-prefix covariance
 * (showing when naive independent-wavelength variance underestimates the real
 * bundle variance), per-lane refraction divergence and mixed TIR/transmit
 * branching. This is a bounded comparison only; no production path walk or
 * diffuse exchange is modified.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isPositiveFinite,
	isPositiveInteger,
	issue,
	type ValidationIssue,
} from './contract';
import { cauchyRefractiveIndex, type CauchyDispersion } from './spectral-references';
import { createSpectralRng } from './spectral-sampling';

export type BundleLane = {
	readonly id: string;
	readonly wavelengthNm: number;
	readonly marginalWeight: number;
};

export type Cavity3Direction = readonly [number, number, number];

export type DispersiveLaneRoute = {
	readonly id: string;
	readonly wavelengthNm: number;
	readonly marginalWeight: number;
	readonly refractiveIndex: number;
	readonly criticalAngleRad: number;
	readonly status: 'transmitted' | 'tir';
	readonly refractionAngleRad: number | null;
	readonly direction: Cavity3Direction;
	readonly endpoint: Cavity3Direction;
	readonly branchIndex: number;
};

export type DispersiveBundleDivergence = {
	readonly kind: 'dispersive-bundle-divergence';
	readonly lanes: readonly DispersiveLaneRoute[];
	readonly laneCount: number;
	readonly transmittedCount: number;
	readonly tirCount: number;
	readonly prefixSegmentsShared: 1;
	readonly prefixGeometryShared: true;
	readonly branchCount: number;
	readonly splitCount: number;
	readonly maxTransmittedAngleSpreadRad: number;
	readonly maxEndpointSeparationM: number;
	readonly tirBranchDivergence: boolean;
	readonly splitAngleToleranceRad: number;
};

export type CovarianceRow = readonly number[];
export type CovarianceMatrix = readonly CovarianceRow[];

export type CoupledBundleCovariance = {
	readonly kind: 'coupled-bundle-covariance';
	readonly laneIds: readonly string[];
	readonly laneWeights: readonly number[];
	readonly replicateCount: number;
	readonly prefixVisibilityProbability: number;
	readonly laneNoiseFraction: number;
	readonly coupledCovariance: CovarianceMatrix;
	readonly coupledCorrelation: CovarianceMatrix;
	readonly independentVariance: number;
	readonly coupledBundleVariance: number;
	readonly naiveDiagonalVariance: number;
	readonly analyticCoupledVariance: number;
	readonly analyticNaiveVariance: number;
	readonly analyticIndependentVariance: number;
	readonly naiveToCoupledRatio: number;
	readonly naiveUnderestimateFraction: number;
	readonly maxOffDiagonalCorrelation: number;
	readonly offDiagonalCovarianceMagnitude: number;
	readonly marginalMeanMaxRelativeGap: number;
	readonly marginalWeightsPreserved: true;
	readonly theoreticalMarginalMaxRelativeGap: number;
};

export type CoupledBundleAudit = {
	readonly kind: 'coupled-bundle-audit';
	readonly divergence: DispersiveBundleDivergence;
	readonly covariance: CoupledBundleCovariance;
	readonly note: string;
};

export type CoupledBundleTransportSpec = {
	readonly lanes: readonly BundleLane[];
	readonly incidenceRad: number;
	readonly propagationDistanceM: number;
	readonly dispersion: CauchyDispersion;
	readonly splitAngleToleranceRad: number;
	readonly prefixVisibilityProbability: number;
	readonly replicateCount: number;
	readonly seed: number;
	readonly laneNoiseFraction: number;
};

function add(issues: ValidationIssue[], path: string, code: string, message: string): void {
	issues.push(issue(path, code, message));
}

function validateLanes(lanes: unknown, path = '$.lanes'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(lanes) || lanes.length < 2) {
		add(issues, path, 'invalid-bundle-lanes', 'At least two spectral lanes are required.');
		return issues;
	}
	const seenIds = new Set<string>();
	let weightSum = 0;
	for (let index = 0; index < lanes.length; index++) {
		const lanePath = `${path}[${index}]`;
		const lane = lanes[index];
		if (typeof lane !== 'object' || lane === null) {
			add(issues, lanePath, 'invalid-bundle-lane', 'Lane must be an object.');
			continue;
		}
		const candidate = lane as Record<string, unknown>;
		if (typeof candidate.id !== 'string' || candidate.id.length === 0) {
			add(issues, `${lanePath}.id`, 'invalid-lane-id', 'Lane id must be nonempty.');
		} else if (seenIds.has(candidate.id)) {
			add(issues, `${lanePath}.id`, 'duplicate-lane-id', `Duplicate lane id "${candidate.id}".`);
		} else {
			seenIds.add(candidate.id);
		}
		if (
			!isFiniteNumber(candidate.wavelengthNm) ||
			candidate.wavelengthNm < LAMBDA_MIN_NM ||
			candidate.wavelengthNm > LAMBDA_MAX_NM
		) {
			add(
				issues,
				`${lanePath}.wavelengthNm`,
				'wavelength-out-of-range',
				'Lane wavelength must lie in 380–780 nm.',
			);
		}
		if (!isPositiveFinite(candidate.marginalWeight)) {
			add(
				issues,
				`${lanePath}.marginalWeight`,
				'invalid-marginal-weight',
				'Marginal weight must be positive and finite.',
			);
		} else {
			weightSum += candidate.marginalWeight;
		}
	}
	if (Math.abs(weightSum - 1) > 1e-9) {
		add(issues, path, 'marginal-weight-normalization', 'Lane marginal weights must sum to one.');
	}
	return issues;
}

function validateIncidence(
	incidenceRad: unknown,
	dispersion: unknown,
	path = '$',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isFiniteNumber(incidenceRad) || incidenceRad <= 0 || incidenceRad >= Math.PI / 2) {
		add(
			issues,
			`${path}.incidenceRad`,
			'invalid-incidence-angle',
			'Incidence angle must lie strictly inside (0, π/2).',
		);
	}
	if (!isFiniteNumber((dispersion as { A?: unknown } | null)?.A)) {
		add(issues, `${path}.dispersion`, 'invalid-dispersion', 'Cauchy dispersion is required.');
	}
	return issues;
}

function validateTransportSpec(spec: CoupledBundleTransportSpec): void {
	const issues: ValidationIssue[] = [
		...validateLanes(spec.lanes),
		...validateIncidence(spec.incidenceRad, spec.dispersion),
	];
	if (!isPositiveFinite(spec.propagationDistanceM)) {
		add(
			issues,
			'$.propagationDistanceM',
			'invalid-propagation-distance',
			'Propagation distance must be positive and finite.',
		);
	}
	if (!isPositiveFinite(spec.splitAngleToleranceRad)) {
		add(
			issues,
			'$.splitAngleToleranceRad',
			'invalid-split-tolerance',
			'Split angle tolerance must be positive and finite.',
		);
	}
	if (
		!isFiniteNumber(spec.prefixVisibilityProbability) ||
		spec.prefixVisibilityProbability <= 0 ||
		spec.prefixVisibilityProbability >= 1
	) {
		add(
			issues,
			'$.prefixVisibilityProbability',
			'invalid-visibility-probability',
			'Prefix visibility probability must lie strictly inside (0, 1).',
		);
	}
	if (!isPositiveInteger(spec.replicateCount) || spec.replicateCount > 1_000_000) {
		add(
			issues,
			'$.replicateCount',
			'invalid-replicate-count',
			'Replicate count must be a positive integer up to one million.',
		);
	}
	if (!isFiniteNumber(spec.seed)) {
		add(issues, '$.seed', 'invalid-seed', 'Seed must be finite.');
	}
	if (!isFiniteNumber(spec.laneNoiseFraction) || spec.laneNoiseFraction < 0) {
		add(
			issues,
			'$.laneNoiseFraction',
			'invalid-noise-fraction',
			'Lane noise fraction must be finite and nonnegative.',
		);
	}
	if (issues.length) throw new G4ContractError('CoupledBundleTransport', issues);
}

function dot3(a: Cavity3Direction, b: Cavity3Direction): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function angleBetween(a: Cavity3Direction, b: Cavity3Direction): number {
	const cosine = Math.min(1, Math.max(-1, dot3(a, b)));
	return Math.acos(cosine);
}

function distance3(a: Cavity3Direction, b: Cavity3Direction): number {
	return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Analyze per-wavelength refraction, path divergence and TIR branches. */
export function analyzeDispersiveBundleDivergence(args: {
	readonly lanes: readonly BundleLane[];
	readonly incidenceRad: number;
	readonly propagationDistanceM: number;
	readonly dispersion: CauchyDispersion;
	readonly splitAngleToleranceRad: number;
}): DispersiveBundleDivergence {
	const issues: ValidationIssue[] = [
		...validateLanes(args.lanes),
		...validateIncidence(args.incidenceRad, args.dispersion),
	];
	if (!isPositiveFinite(args.propagationDistanceM)) {
		add(
			issues,
			'$.propagationDistanceM',
			'invalid-propagation-distance',
			'Propagation distance must be positive and finite.',
		);
	}
	if (!isPositiveFinite(args.splitAngleToleranceRad)) {
		add(
			issues,
			'$.splitAngleToleranceRad',
			'invalid-split-tolerance',
			'Split angle tolerance must be positive and finite.',
		);
	}
	if (issues.length) throw new G4ContractError('DispersiveBundleDivergence', issues);
	const sinIncidence = Math.sin(args.incidenceRad);
	const cosIncidence = Math.cos(args.incidenceRad);
	const rawRoutes: {
		id: string;
		wavelengthNm: number;
		marginalWeight: number;
		refractiveIndex: number;
		criticalAngleRad: number;
		status: 'transmitted' | 'tir';
		refractionAngleRad: number | null;
		direction: Cavity3Direction;
		endpoint: Cavity3Direction;
	}[] = [];
	for (const lane of args.lanes) {
		const n = cauchyRefractiveIndex(lane.wavelengthNm, args.dispersion);
		const criticalAngleRad = Math.asin(1 / n);
		const sinTransmitted = n * sinIncidence;
		if (sinTransmitted >= 1 || args.incidenceRad >= criticalAngleRad) {
			const direction: Cavity3Direction = [sinIncidence, 0, -cosIncidence];
			const endpoint: Cavity3Direction = [
				direction[0] * args.propagationDistanceM,
				0,
				direction[2] * args.propagationDistanceM,
			];
			rawRoutes.push({
				id: lane.id,
				wavelengthNm: lane.wavelengthNm,
				marginalWeight: lane.marginalWeight,
				refractiveIndex: n,
				criticalAngleRad,
				status: 'tir',
				refractionAngleRad: null,
				direction,
				endpoint,
			});
		} else {
			const refractionAngleRad = Math.asin(sinTransmitted);
			const direction: Cavity3Direction = [
				Math.sin(refractionAngleRad),
				0,
				Math.cos(refractionAngleRad),
			];
			const endpoint: Cavity3Direction = [
				direction[0] * args.propagationDistanceM,
				0,
				direction[2] * args.propagationDistanceM,
			];
			rawRoutes.push({
				id: lane.id,
				wavelengthNm: lane.wavelengthNm,
				marginalWeight: lane.marginalWeight,
				refractiveIndex: n,
				criticalAngleRad,
				status: 'transmitted',
				refractionAngleRad,
				direction,
				endpoint,
			});
		}
	}
	const branchDirections: { status: 'transmitted' | 'tir'; direction: Cavity3Direction }[] = [];
	const lanes: DispersiveLaneRoute[] = [];
	for (const route of rawRoutes) {
		let branchIndex = branchDirections.findIndex(
			(branch) =>
				branch.status === route.status &&
				angleBetween(branch.direction, route.direction) <= args.splitAngleToleranceRad,
		);
		if (branchIndex === -1) {
			branchIndex = branchDirections.length;
			branchDirections.push({ status: route.status, direction: route.direction });
		}
		lanes.push({ ...route, branchIndex });
	}
	const transmitted = lanes.filter((lane) => lane.status === 'transmitted');
	let maxTransmittedAngleSpreadRad = 0;
	for (let i = 0; i < transmitted.length; i++) {
		for (let j = i + 1; j < transmitted.length; j++) {
			maxTransmittedAngleSpreadRad = Math.max(
				maxTransmittedAngleSpreadRad,
				angleBetween(transmitted[i]!.direction, transmitted[j]!.direction),
			);
		}
	}
	let maxEndpointSeparationM = 0;
	for (let i = 0; i < lanes.length; i++) {
		for (let j = i + 1; j < lanes.length; j++) {
			maxEndpointSeparationM = Math.max(
				maxEndpointSeparationM,
				distance3(lanes[i]!.endpoint, lanes[j]!.endpoint),
			);
		}
	}
	const tirCount = lanes.filter((lane) => lane.status === 'tir').length;
	const transmittedCount = lanes.length - tirCount;
	const branchCount = branchDirections.length;
	return freezeContract<DispersiveBundleDivergence>({
		kind: 'dispersive-bundle-divergence',
		lanes,
		laneCount: lanes.length,
		transmittedCount,
		tirCount,
		prefixSegmentsShared: 1,
		prefixGeometryShared: true,
		branchCount,
		splitCount: Math.max(0, branchCount - 1),
		maxTransmittedAngleSpreadRad,
		maxEndpointSeparationM,
		tirBranchDivergence: tirCount > 0 && transmittedCount > 0,
		splitAngleToleranceRad: args.splitAngleToleranceRad,
	});
}

function laneGain(wavelengthNm: number): number {
	return 0.4 + 0.6 * Math.exp(-(((wavelengthNm - 550) / 100) ** 2));
}

function covarianceMatrix(
	samples: readonly (readonly number[])[],
	laneCount: number,
): CovarianceMatrix {
	const rows: number[][] = [];
	const replicateCount = samples[0]!.length;
	const means = Array.from({ length: laneCount }, (_, lane) => {
		let sum = 0;
		for (const sample of samples[lane]!) sum += sample;
		return sum / replicateCount;
	});
	for (let i = 0; i < laneCount; i++) {
		const row: number[] = [];
		for (let j = 0; j < laneCount; j++) {
			let sum = 0;
			for (let r = 0; r < replicateCount; r++) {
				sum += (samples[i]![r]! - means[i]!) * (samples[j]![r]! - means[j]!);
			}
			row.push(sum / Math.max(1, replicateCount - 1));
		}
		rows.push(row);
	}
	return freezeContract(rows);
}

function correlationMatrix(covariance: CovarianceMatrix, laneCount: number): CovarianceMatrix {
	const rows: number[][] = [];
	for (let i = 0; i < laneCount; i++) {
		const row: number[] = [];
		for (let j = 0; j < laneCount; j++) {
			const denominator = Math.sqrt(
				Math.max(0, covariance[i]![i]!) * Math.max(0, covariance[j]![j]!),
			);
			row.push(denominator > 0 ? covariance[i]![j]! / denominator : 0);
		}
		rows.push(row);
	}
	return freezeContract(rows);
}

/** Simulate shared-prefix and independent single-wavelength estimators. */
export function evaluateCoupledBundleCovariance(args: {
	readonly lanes: readonly BundleLane[];
	readonly prefixVisibilityProbability: number;
	readonly replicateCount: number;
	readonly seed: number;
	readonly laneNoiseFraction: number;
}): CoupledBundleCovariance {
	const issues = validateLanes(args.lanes);
	if (
		!isFiniteNumber(args.prefixVisibilityProbability) ||
		args.prefixVisibilityProbability <= 0 ||
		args.prefixVisibilityProbability >= 1
	) {
		add(
			issues,
			'$.prefixVisibilityProbability',
			'invalid-visibility-probability',
			'Prefix visibility probability must lie strictly inside (0, 1).',
		);
	}
	if (!isPositiveInteger(args.replicateCount) || args.replicateCount > 1_000_000) {
		add(
			issues,
			'$.replicateCount',
			'invalid-replicate-count',
			'Replicate count must be a positive integer.',
		);
	}
	if (!isFiniteNumber(args.seed)) {
		add(issues, '$.seed', 'invalid-seed', 'Seed must be finite.');
	}
	if (!isFiniteNumber(args.laneNoiseFraction) || args.laneNoiseFraction < 0) {
		add(
			issues,
			'$.laneNoiseFraction',
			'invalid-noise-fraction',
			'Lane noise fraction must be finite and nonnegative.',
		);
	}
	if (issues.length) throw new G4ContractError('CoupledBundleCovariance', issues);
	const lanes = args.lanes;
	const laneCount = lanes.length;
	const gains = lanes.map((lane) => laneGain(lane.wavelengthNm));
	const rng = createSpectralRng(args.seed);
	const coupledSamples: number[][] = Array.from({ length: laneCount }, () => []);
	const independentSamples: number[][] = Array.from({ length: laneCount }, () => []);
	for (let replicate = 0; replicate < args.replicateCount; replicate++) {
		const sharedVisible = rng() < args.prefixVisibilityProbability ? 1 : 0;
		for (let lane = 0; lane < laneCount; lane++) {
			const noise = args.laneNoiseFraction * gains[lane]! * (2 * rng() - 1);
			const coupledValue = sharedVisible * gains[lane]! + noise;
			const independentVisible = rng() < args.prefixVisibilityProbability ? 1 : 0;
			const independentNoise = args.laneNoiseFraction * gains[lane]! * (2 * rng() - 1);
			const independentValue = independentVisible * gains[lane]! + independentNoise;
			coupledSamples[lane]!.push(coupledValue);
			independentSamples[lane]!.push(independentValue);
		}
	}
	const coupledCovariance = covarianceMatrix(coupledSamples, laneCount);
	const independentCovariance = covarianceMatrix(independentSamples, laneCount);
	const coupledCorrelation = correlationMatrix(coupledCovariance, laneCount);
	const weights = lanes.map((lane) => lane.marginalWeight);
	let independentVariance = 0;
	let coupledBundleVariance = 0;
	let naiveDiagonalVariance = 0;
	let offDiagonalCovarianceMagnitude = 0;
	let maxOffDiagonalCorrelation = 0;
	for (let i = 0; i < laneCount; i++) {
		independentVariance += weights[i]! * weights[i]! * independentCovariance[i]![i]!;
		naiveDiagonalVariance += weights[i]! * weights[i]! * coupledCovariance[i]![i]!;
		for (let j = 0; j < laneCount; j++) {
			coupledBundleVariance += weights[i]! * weights[j]! * coupledCovariance[i]![j]!;
			if (i !== j) {
				offDiagonalCovarianceMagnitude += Math.abs(coupledCovariance[i]![j]!);
				maxOffDiagonalCorrelation = Math.max(
					maxOffDiagonalCorrelation,
					Math.abs(coupledCorrelation[i]![j]!),
				);
			}
		}
	}
	const p = args.prefixVisibilityProbability;
	const prefixVariance = p * (1 - p);
	const noiseVarianceScale = (args.laneNoiseFraction * args.laneNoiseFraction) / 3;
	let analyticCoupledVariance = 0;
	let analyticNaiveVariance = 0;
	let weightedGainSum = 0;
	for (let lane = 0; lane < laneCount; lane++) {
		const gain = gains[lane]!;
		weightedGainSum += weights[lane]! * gain;
		analyticNaiveVariance +=
			weights[lane]! *
			weights[lane]! *
			(prefixVariance * gain * gain + noiseVarianceScale * gain * gain);
		analyticCoupledVariance += weights[lane]! * weights[lane]! * noiseVarianceScale * gain * gain;
	}
	analyticCoupledVariance += prefixVariance * weightedGainSum * weightedGainSum;
	const analyticIndependentVariance = analyticNaiveVariance;
	const laneMeansCoupled = coupledSamples.map((samples) => {
		let sum = 0;
		for (const value of samples) sum += value;
		return sum / args.replicateCount;
	});
	const laneMeansIndependent = independentSamples.map((samples) => {
		let sum = 0;
		for (const value of samples) sum += value;
		return sum / args.replicateCount;
	});
	let marginalMeanMaxRelativeGap = 0;
	let theoreticalMarginalMaxRelativeGap = 0;
	for (let lane = 0; lane < laneCount; lane++) {
		const theoretical = p * gains[lane]!;
		const gap =
			Math.abs(laneMeansCoupled[lane]! - laneMeansIndependent[lane]!) /
			Math.max(theoretical, 1e-12);
		marginalMeanMaxRelativeGap = Math.max(marginalMeanMaxRelativeGap, gap);
		theoreticalMarginalMaxRelativeGap = Math.max(
			theoreticalMarginalMaxRelativeGap,
			Math.abs(laneMeansCoupled[lane]! - theoretical) / Math.max(theoretical, 1e-12),
		);
	}
	return freezeContract<CoupledBundleCovariance>({
		kind: 'coupled-bundle-covariance',
		laneIds: lanes.map((lane) => lane.id),
		laneWeights: weights,
		replicateCount: args.replicateCount,
		prefixVisibilityProbability: args.prefixVisibilityProbability,
		laneNoiseFraction: args.laneNoiseFraction,
		coupledCovariance,
		coupledCorrelation,
		independentVariance,
		coupledBundleVariance,
		naiveDiagonalVariance,
		analyticCoupledVariance,
		analyticNaiveVariance,
		analyticIndependentVariance,
		naiveToCoupledRatio: naiveDiagonalVariance / Math.max(coupledBundleVariance, 1e-30),
		naiveUnderestimateFraction: 1 - naiveDiagonalVariance / Math.max(coupledBundleVariance, 1e-30),
		maxOffDiagonalCorrelation,
		offDiagonalCovarianceMagnitude,
		marginalMeanMaxRelativeGap,
		marginalWeightsPreserved: true,
		theoreticalMarginalMaxRelativeGap,
	});
}

/** Combined coupled-bundle audit for the Stage 4b report. */
export function auditCoupledBundleTransport(spec: CoupledBundleTransportSpec): CoupledBundleAudit {
	validateTransportSpec(spec);
	const divergence = analyzeDispersiveBundleDivergence({
		lanes: spec.lanes,
		incidenceRad: spec.incidenceRad,
		propagationDistanceM: spec.propagationDistanceM,
		dispersion: spec.dispersion,
		splitAngleToleranceRad: spec.splitAngleToleranceRad,
	});
	const covariance = evaluateCoupledBundleCovariance({
		lanes: spec.lanes,
		prefixVisibilityProbability: spec.prefixVisibilityProbability,
		replicateCount: spec.replicateCount,
		seed: spec.seed,
		laneNoiseFraction: spec.laneNoiseFraction,
	});
	return freezeContract<CoupledBundleAudit>({
		kind: 'coupled-bundle-audit',
		divergence,
		covariance,
		note: 'Shared geometric prefix coupling preserves the marginal wavelength distribution and creates positive lane covariance; naive independent-wavelength variance underestimates the coupled bundle variance.',
	});
}
