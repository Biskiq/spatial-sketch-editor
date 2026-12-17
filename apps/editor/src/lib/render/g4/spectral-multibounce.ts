/**
 * G4 Stage 4b · bounded spectral multi-bounce diffuse experiment (E8).
 *
 * A small radiosity cavity couples nodes at shared spectral nodes. The
 * experiment compares per-node spectral coupling and projection against
 * channelwise RGB-collapsed multi-bounce, and reports saturation/colour-
 * bleeding drift, per-node feedback gain, operator spectral radius and
 * conditioning. It is a bounded experiment only: production D1 exchange is not
 * read or modified.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, projection } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPositiveFinite,
	isPositiveInteger,
	issue,
	type ValidationIssue,
} from './contract';
import { BASIS_SPAN_NM, type SpectralRgb } from './spectral-moments';

const WIDTH_NM = LAMBDA_MAX_NM - LAMBDA_MIN_NM;

export type MultibounceWavelength = {
	readonly wavelengthNm: number;
	readonly weightNm: number;
};

export type MultibounceNode = {
	readonly id: string;
	/** Reflectance sampled at each declared wavelength, nonnegative. */
	readonly reflectance: readonly number[];
	/** Emission sampled at each declared wavelength, nonnegative. */
	readonly emission: readonly number[];
};

export type BoundedMultibounceExperiment = {
	readonly wavelengths: readonly MultibounceWavelength[];
	readonly nodes: readonly MultibounceNode[];
	/** Irradiance coupling F[i][k] at node i from node k, nonnegative. */
	readonly formFactors: readonly (readonly number[])[];
	readonly maxBounces: number;
	readonly tolerance: number;
};

export type MultibounceNodeComparison = {
	readonly id: string;
	readonly spectralRgb: SpectralRgb;
	readonly collapsedRgb: SpectralRgb;
	readonly signedDifference: SpectralRgb;
	readonly maxAbsDifference: number;
	readonly relativeError: number;
	readonly spectralSaturation: number;
	readonly collapsedSaturation: number;
	readonly saturationDrift: number;
};

export type MultibounceWavelengthStability = {
	readonly wavelengthNm: number;
	readonly spectralRadius: number;
	readonly conditionNumber: number;
	readonly operatorNormInfinity: number;
	readonly iterations: number;
	readonly residual: number;
};

export type BoundedMultibounceReport = {
	readonly kind: 'bounded-spectral-multibounce';
	readonly nodeCount: number;
	readonly wavelengthCount: number;
	readonly maxBounces: number;
	readonly tolerance: number;
	readonly iterationsMax: number;
	readonly residualMax: number;
	readonly spectralRadiusMax: number;
	readonly conditionNumberMax: number;
	readonly collapsedSpectralRadiusMax: number;
	readonly collapsedConditionNumberMax: number;
	readonly perNodeFeedbackGainMax: readonly number[];
	readonly perWavelengthStability: readonly MultibounceWavelengthStability[];
	readonly nodes: readonly MultibounceNodeComparison[];
	readonly maxRelativeError: number;
	readonly maxAbsDifference: number;
	readonly saturationDriftMax: number;
	readonly colourBleedingDriftMax: number;
	/** Per-node ∫ Φ(λ) dλ spectral radiosity, in nm-weighted units. */
	readonly spectralPower: readonly number[];
	/** Per-node collapsed RGB radiosity converted to the same nm-weighted units via BASIS_SPAN_NM. */
	readonly collapsedPower: readonly number[];
	readonly bounded: true;
	readonly productionD1Modified: false;
	readonly note: string;
};

function add(issues: ValidationIssue[], path: string, code: string, message: string): void {
	issues.push(issue(path, code, message));
}

function validateExperiment(experiment: BoundedMultibounceExperiment): void {
	const issues: ValidationIssue[] = [];
	if (
		!Array.isArray(experiment.wavelengths) ||
		experiment.wavelengths.length === 0 ||
		experiment.wavelengths.length > 64
	) {
		add(
			issues,
			'$.wavelengths',
			'invalid-multibounce-wavelengths',
			'Wavelengths must contain 1–64 shared spectral nodes.',
		);
	}
	let weightSum = 0;
	if (Array.isArray(experiment.wavelengths)) {
		for (let index = 0; index < experiment.wavelengths.length; index++) {
			const node = experiment.wavelengths[index];
			const path = `$.wavelengths[${index}]`;
			if (
				!node ||
				!isFiniteNumber(node.wavelengthNm) ||
				node.wavelengthNm < LAMBDA_MIN_NM ||
				node.wavelengthNm > LAMBDA_MAX_NM
			) {
				add(
					issues,
					`${path}.wavelengthNm`,
					'wavelength-out-of-range',
					'Wavelength must lie in 380–780 nm.',
				);
			}
			if (!node || !isPositiveFinite(node.weightNm)) {
				add(
					issues,
					`${path}.weightNm`,
					'invalid-quadrature-weight',
					'Quadrature weight must be positive and finite.',
				);
			} else {
				weightSum += node.weightNm;
			}
			if (index > 0) {
				const previous = experiment.wavelengths[index - 1];
				if (
					node &&
					previous &&
					isFiniteNumber(node.wavelengthNm) &&
					isFiniteNumber(previous.wavelengthNm) &&
					node.wavelengthNm <= previous.wavelengthNm
				) {
					add(
						issues,
						`${path}.wavelengthNm`,
						'non-increasing-wavelengths',
						'Wavelength nodes must be strictly increasing.',
					);
				}
			}
		}
	}
	if (Math.abs(weightSum - WIDTH_NM) > 1e-6) {
		add(
			issues,
			'$.wavelengths',
			'quadrature-weight-normalization',
			'Quadrature weights must sum to 400 nm.',
		);
	}
	if (
		!Array.isArray(experiment.nodes) ||
		experiment.nodes.length === 0 ||
		experiment.nodes.length > 8
	) {
		add(issues, '$.nodes', 'invalid-multibounce-nodes', 'Experiment supports 1–8 diffuse nodes.');
	} else {
		const wavelengthCount = Array.isArray(experiment.wavelengths)
			? experiment.wavelengths.length
			: 0;
		const seenIds = new Set<string>();
		for (let index = 0; index < experiment.nodes.length; index++) {
			const node = experiment.nodes[index];
			const path = `$.nodes[${index}]`;
			if (!node || typeof node.id !== 'string' || node.id.length === 0) {
				add(issues, `${path}.id`, 'invalid-node-id', 'Node id must be nonempty.');
			} else if (seenIds.has(node.id)) {
				add(issues, `${path}.id`, 'duplicate-node-id', `Duplicate node id "${node.id}".`);
			} else {
				seenIds.add(node.id);
			}
			const reflectance: unknown = node?.reflectance;
			if (!Array.isArray(reflectance) || reflectance.length !== wavelengthCount) {
				add(
					issues,
					`${path}.reflectance`,
					'reflectance-length-mismatch',
					'Reflectance must have one value per wavelength.',
				);
			} else if (!reflectance.every((value: unknown) => isNonNegativeFinite(value))) {
				add(
					issues,
					`${path}.reflectance`,
					'invalid-reflectance',
					'Reflectance values must be finite and nonnegative.',
				);
			}
			const emission: unknown = node?.emission;
			if (!Array.isArray(emission) || emission.length !== wavelengthCount) {
				add(
					issues,
					`${path}.emission`,
					'emission-length-mismatch',
					'Emission must have one value per wavelength.',
				);
			} else if (!emission.every((value: unknown) => isNonNegativeFinite(value))) {
				add(
					issues,
					`${path}.emission`,
					'invalid-emission',
					'Emission values must be finite and nonnegative.',
				);
			}
		}
	}
	const nodeCount = Array.isArray(experiment.nodes) ? experiment.nodes.length : 0;
	if (
		!Array.isArray(experiment.formFactors) ||
		experiment.formFactors.length !== nodeCount ||
		experiment.formFactors.some(
			(row, index) =>
				!Array.isArray(row) ||
				row.length !== nodeCount ||
				!row.every((value) => isNonNegativeFinite(value)) ||
				index < 0,
		)
	) {
		add(
			issues,
			'$.formFactors',
			'invalid-form-factors',
			'Form factors must be a nonnegative nodeCount×nodeCount matrix.',
		);
	}
	if (!isPositiveInteger(experiment.maxBounces) || experiment.maxBounces > 64) {
		add(
			issues,
			'$.maxBounces',
			'invalid-bounce-bound',
			'Bounce bound must be a positive integer up to 64.',
		);
	}
	if (!isPositiveFinite(experiment.tolerance)) {
		add(issues, '$.tolerance', 'invalid-tolerance', 'Convergence tolerance must be positive.');
	}
	if (issues.length) throw new G4ContractError('BoundedMultibounceExperiment', issues);
}

function identityMinus(matrix: readonly (readonly number[])[]): number[][] {
	const n = matrix.length;
	const result: number[][] = [];
	for (let i = 0; i < n; i++) {
		const row = new Array<number>(n).fill(0);
		for (let j = 0; j < n; j++) row[j] = (i === j ? 1 : 0) - matrix[i]![j]!;
		result.push(row);
	}
	return result;
}

function invertMatrix(matrix: readonly (readonly number[])[]): number[][] {
	const n = matrix.length;
	const augmented = matrix.map((row, index) => [
		...row,
		...Array.from({ length: n }, (_, column) => (column === index ? 1 : 0)),
	]);
	for (let column = 0; column < n; column++) {
		let pivot = column;
		for (let row = column + 1; row < n; row++) {
			if (Math.abs(augmented[row]![column]!) > Math.abs(augmented[pivot]![column]!)) {
				pivot = row;
			}
		}
		const diagonal = augmented[pivot]![column]!;
		if (!isFiniteNumber(diagonal) || Math.abs(diagonal) <= 1e-14) {
			throw new G4ContractError('BoundedMultibounceExperiment', [
				issue(
					'$.formFactors',
					'singular-feedback-operator',
					'The radiosity feedback operator is singular.',
				),
			]);
		}
		const swap = augmented[column]!;
		augmented[column] = augmented[pivot]!;
		augmented[pivot] = swap;
		const pivotRow = augmented[column]!;
		for (let j = 0; j < 2 * n; j++) pivotRow[j] = pivotRow[j]! / diagonal;
		for (let row = 0; row < n; row++) {
			if (row === column) continue;
			const factor = augmented[row]![column]!;
			if (factor === 0) continue;
			const current = augmented[row]!;
			for (let j = 0; j < 2 * n; j++) current[j] = current[j]! - factor * pivotRow[j]!;
		}
	}
	return augmented.map((row) => row.slice(n));
}

function infinityNorm(matrix: readonly (readonly number[])[]): number {
	let max = 0;
	for (const row of matrix) {
		let sum = 0;
		for (const value of row) sum += Math.abs(value);
		max = Math.max(max, sum);
	}
	return max;
}

/**
 * Power-iteration spectral-radius estimate. Requires a nonnegative matrix
 * (Perron–Frobenius); callers must guard negative entries before calling.
 */
function spectralRadius(matrix: readonly (readonly number[])[]): number {
	const n = matrix.length;
	let vector = new Array<number>(n).fill(1 / n);
	let estimate = 0;
	for (let iteration = 0; iteration < 500; iteration++) {
		const next = new Array<number>(n).fill(0);
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let j = 0; j < n; j++) sum += matrix[i]![j]! * vector[j]!;
			next[i] = sum;
		}
		const norm = Math.max(...next.map((value) => Math.abs(value)));
		if (norm <= 1e-15) return 0;
		vector = next.map((value) => value / norm);
		if (Math.abs(norm - estimate) <= 1e-13 * Math.max(1, norm)) {
			estimate = norm;
			break;
		}
		estimate = norm;
	}
	return estimate;
}

function solveFixedPoint(args: {
	readonly reflectance: readonly number[];
	readonly emission: readonly number[];
	readonly formFactors: readonly (readonly number[])[];
	readonly maxBounces: number;
	readonly tolerance: number;
}): { readonly values: number[]; readonly iterations: number; readonly residual: number } {
	const n = args.reflectance.length;
	let current = args.emission.slice();
	let iterations = 0;
	let residual = Number.POSITIVE_INFINITY;
	for (let bounce = 0; bounce < args.maxBounces; bounce++) {
		iterations = bounce + 1;
		const next = new Array<number>(n).fill(0);
		residual = 0;
		for (let i = 0; i < n; i++) {
			let irradiance = 0;
			for (let k = 0; k < n; k++) irradiance += args.formFactors[i]![k]! * current[k]!;
			next[i] = args.emission[i]! + args.reflectance[i]! * irradiance;
			residual = Math.max(residual, Math.abs(next[i]! - current[i]!));
		}
		current = next;
		if (residual <= args.tolerance) break;
	}
	if (residual > args.tolerance) {
		throw new G4ContractError('BoundedMultibounceExperiment', [
			issue(
				'$.maxBounces',
				'feedback-not-converged',
				`Feedback did not converge within ${args.maxBounces} bounces (residual ${residual}).`,
			),
		]);
	}
	return { values: current, iterations, residual };
}

function saturation(rgb: SpectralRgb): number {
	const max = Math.max(rgb[0], rgb[1], rgb[2]);
	const min = Math.min(rgb[0], rgb[1], rgb[2]);
	const total = Math.abs(rgb[0]) + Math.abs(rgb[1]) + Math.abs(rgb[2]);
	return total > 0 ? (max - min) / total : 0;
}

function maxAbsDiff(a: SpectralRgb, b: SpectralRgb): number {
	return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

function maxAbs(value: SpectralRgb): number {
	return Math.max(Math.abs(value[0]), Math.abs(value[1]), Math.abs(value[2]));
}

/** Run the bounded spectral multi-bounce diffuse cavity comparison. */
export function runBoundedSpectralMultibounce(
	experiment: BoundedMultibounceExperiment,
): BoundedMultibounceReport {
	validateExperiment(experiment);
	const nodeCount = experiment.nodes.length;
	const wavelengthCount = experiment.wavelengths.length;
	const perWavelengthStability: MultibounceWavelengthStability[] = [];
	const spectralSolutions: number[][] = Array.from({ length: nodeCount }, () =>
		new Array<number>(wavelengthCount).fill(0),
	);
	let iterationsMax = 0;
	let residualMax = 0;
	let spectralRadiusMax = 0;
	let conditionNumberMax = 0;
	const perNodeFeedbackGainMax = new Array<number>(nodeCount).fill(0);
	for (let wavelengthIndex = 0; wavelengthIndex < wavelengthCount; wavelengthIndex++) {
		const wavelength = experiment.wavelengths[wavelengthIndex]!;
		const operator: number[][] = [];
		for (let i = 0; i < nodeCount; i++) {
			const row: number[] = [];
			for (let k = 0; k < nodeCount; k++) {
				row.push(
					experiment.nodes[i]!.reflectance[wavelengthIndex]! * experiment.formFactors[i]![k]!,
				);
			}
			operator.push(row);
		}
		const rho = spectralRadius(operator);
		if (!isFiniteNumber(rho) || rho >= 1) {
			throw new G4ContractError('BoundedMultibounceExperiment', [
				issue(
					`$.wavelengths[${wavelengthIndex}]`,
					'non-contractive-feedback',
					`Spectral feedback operator must be contractive (ρ=${rho}).`,
				),
			]);
		}
		const iMinus = identityMinus(operator);
		const inverse = invertMatrix(iMinus);
		const conditionNumber = infinityNorm(iMinus) * infinityNorm(inverse);
		const reflectance = experiment.nodes.map((node) => node.reflectance[wavelengthIndex]!);
		const emission = experiment.nodes.map((node) => node.emission[wavelengthIndex]!);
		const solution = solveFixedPoint({
			reflectance,
			emission,
			formFactors: experiment.formFactors,
			maxBounces: experiment.maxBounces,
			tolerance: experiment.tolerance,
		});
		for (let node = 0; node < nodeCount; node++) {
			spectralSolutions[node]![wavelengthIndex] = solution.values[node]!;
			for (let k = 0; k < nodeCount; k++) {
				const gain = Math.abs(operator[node]![k]!);
				perNodeFeedbackGainMax[node] = Math.max(perNodeFeedbackGainMax[node]!, gain);
			}
		}
		iterationsMax = Math.max(iterationsMax, solution.iterations);
		residualMax = Math.max(residualMax, solution.residual);
		spectralRadiusMax = Math.max(spectralRadiusMax, rho);
		conditionNumberMax = Math.max(conditionNumberMax, conditionNumber);
		perWavelengthStability.push({
			wavelengthNm: wavelength.wavelengthNm,
			spectralRadius: rho,
			conditionNumber,
			operatorNormInfinity: infinityNorm(operator),
			iterations: solution.iterations,
			residual: solution.residual,
		});
	}
	const spectralRgb: SpectralRgb[] = [];
	const spectralPower: number[] = [];
	for (let node = 0; node < nodeCount; node++) {
		const rgb = [0, 0, 0];
		let power = 0;
		for (let wavelengthIndex = 0; wavelengthIndex < wavelengthCount; wavelengthIndex++) {
			const wavelength = experiment.wavelengths[wavelengthIndex]!;
			const value = spectralSolutions[node]![wavelengthIndex]!;
			const w = projection(wavelength.wavelengthNm);
			power += wavelength.weightNm * value;
			for (let c = 0; c < 3; c++) rgb[c]! += wavelength.weightNm * value * w[c]!;
		}
		spectralRgb.push([rgb[0]!, rgb[1]!, rgb[2]!]);
		spectralPower.push(power);
	}
	const reflectanceRgb: SpectralRgb[] = [];
	const emissionRgb: SpectralRgb[] = [];
	for (const node of experiment.nodes) {
		const r = [0, 0, 0];
		const e = [0, 0, 0];
		for (let wavelengthIndex = 0; wavelengthIndex < wavelengthCount; wavelengthIndex++) {
			const wavelength = experiment.wavelengths[wavelengthIndex]!;
			const w = projection(wavelength.wavelengthNm);
			const reflectance = node.reflectance[wavelengthIndex]!;
			const emission = node.emission[wavelengthIndex]!;
			for (let c = 0; c < 3; c++) {
				r[c]! += wavelength.weightNm * reflectance * w[c]!;
				e[c]! += wavelength.weightNm * emission * w[c]!;
			}
		}
		reflectanceRgb.push([r[0]!, r[1]!, r[2]!]);
		emissionRgb.push([e[0]!, e[1]!, e[2]!]);
	}
	const collapsedSolutions: number[][] = Array.from({ length: nodeCount }, () =>
		new Array<number>(3).fill(0),
	);
	let collapsedSpectralRadiusMax = 0;
	let collapsedConditionNumberMax = 0;
	for (let channel = 0; channel < 3; channel++) {
		const operator: number[][] = [];
		for (let i = 0; i < nodeCount; i++) {
			const row: number[] = [];
			for (let k = 0; k < nodeCount; k++) {
				row.push(reflectanceRgb[i]![channel]! * experiment.formFactors[i]![k]!);
			}
			operator.push(row);
		}
		if (operator.some((row) => row.some((value) => value < 0))) {
			throw new G4ContractError('BoundedMultibounceExperiment', [
				issue(
					'$.nodes',
					'negative-collapsed-reflectance',
					'RGB-collapsed reflectance channels must be nonnegative for the Perron-Frobenius spectral radius estimate.',
				),
			]);
		}
		const rho = spectralRadius(operator);
		if (!isFiniteNumber(rho) || rho >= 1) {
			throw new G4ContractError('BoundedMultibounceExperiment', [
				issue(
					'$.nodes',
					'non-contractive-collapsed-feedback',
					`Collapsed RGB feedback operator must be contractive (ρ=${rho}).`,
				),
			]);
		}
		const iMinus = identityMinus(operator);
		collapsedConditionNumberMax = Math.max(
			collapsedConditionNumberMax,
			infinityNorm(iMinus) * infinityNorm(invertMatrix(iMinus)),
		);
		collapsedSpectralRadiusMax = Math.max(collapsedSpectralRadiusMax, rho);
		const reflectance = experiment.nodes.map(
			(_, nodeIndex) => reflectanceRgb[nodeIndex]![channel]!,
		);
		const emission = experiment.nodes.map((_, nodeIndex) => emissionRgb[nodeIndex]![channel]!);
		const solution = solveFixedPoint({
			reflectance,
			emission,
			formFactors: experiment.formFactors,
			maxBounces: experiment.maxBounces,
			tolerance: experiment.tolerance,
		});
		for (let node = 0; node < nodeCount; node++) {
			collapsedSolutions[node]![channel] = solution.values[node]!;
		}
	}
	const collapsedRgb: SpectralRgb[] = [];
	const collapsedPower: number[] = [];
	const comparisons: MultibounceNodeComparison[] = [];
	let maxRelativeError = 0;
	let maxAbsDifference = 0;
	let saturationDriftMax = 0;
	let colourBleedingDriftMax = 0;
	for (let node = 0; node < nodeCount; node++) {
		const rgb: SpectralRgb = [
			collapsedSolutions[node]![0]!,
			collapsedSolutions[node]![1]!,
			collapsedSolutions[node]![2]!,
		];
		collapsedRgb.push(rgb);
		collapsedPower.push(
			rgb[0] * BASIS_SPAN_NM[0] + rgb[1] * BASIS_SPAN_NM[1] + rgb[2] * BASIS_SPAN_NM[2],
		);
		const spectral = spectralRgb[node]!;
		const difference: SpectralRgb = [
			spectral[0] - rgb[0],
			spectral[1] - rgb[1],
			spectral[2] - rgb[2],
		];
		const differenceMax = maxAbsDiff(spectral, rgb);
		const relativeError = differenceMax / Math.max(maxAbs(spectral), 1e-12);
		const spectralSaturation = saturation(spectral);
		const collapsedSaturation = saturation(rgb);
		const saturationDrift = collapsedSaturation - spectralSaturation;
		comparisons.push({
			id: experiment.nodes[node]!.id,
			spectralRgb: spectral,
			collapsedRgb: rgb,
			signedDifference: difference,
			maxAbsDifference: differenceMax,
			relativeError,
			spectralSaturation,
			collapsedSaturation,
			saturationDrift,
		});
		maxRelativeError = Math.max(maxRelativeError, relativeError);
		maxAbsDifference = Math.max(maxAbsDifference, differenceMax);
		saturationDriftMax = Math.max(saturationDriftMax, Math.abs(saturationDrift));
		colourBleedingDriftMax = Math.max(colourBleedingDriftMax, relativeError);
	}
	return freezeContract<BoundedMultibounceReport>({
		kind: 'bounded-spectral-multibounce',
		nodeCount,
		wavelengthCount,
		maxBounces: experiment.maxBounces,
		tolerance: experiment.tolerance,
		iterationsMax,
		residualMax,
		spectralRadiusMax,
		conditionNumberMax,
		collapsedSpectralRadiusMax,
		collapsedConditionNumberMax,
		perNodeFeedbackGainMax,
		perWavelengthStability,
		nodes: comparisons,
		maxRelativeError,
		maxAbsDifference,
		saturationDriftMax,
		colourBleedingDriftMax,
		spectralPower,
		collapsedPower,
		bounded: true,
		productionD1Modified: false,
		note: 'Bounded per-node spectral feedback experiment only; production D1 RGB exchange is unchanged.',
	});
}
