/**
 * G4 Stage 4b · deterministic defensive wavelength importance sampling and
 * unequal strata accounting (E4).
 *
 * The proposal is a uniform-floor mixture `q(λ) = ε / W + (1 − ε) g(λ) / ∫g`
 * so the PDF stays strictly positive on every point of 380–780 nm. Strata
 * partition the full domain with unequal widths and unequal positive sample
 * counts. A complete bundle sums stratum means with their own denominators:
 * `X = Σ_s (1/m_s) Σ_l f(λ_sl) / p_s(λ_sl)`.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPlainObject,
	isPositiveInteger,
	issue,
	type ValidationIssue,
} from './contract';

const WIDTH_NM = LAMBDA_MAX_NM - LAMBDA_MIN_NM;
const DOMAIN_TOLERANCE = 1e-9;

export type ImportanceKnot = {
	readonly wavelengthNm: number;
	readonly weight: number;
};

export type SpectralImportanceProposal = {
	readonly kind: 'uniform-floor-mixture';
	readonly mixFloor: number;
	readonly knots: readonly ImportanceKnot[];
};

export type SpectralStratum = {
	readonly id: string;
	readonly minNm: number;
	readonly maxNm: number;
	readonly sampleCount: number;
};

export type StratifiedWavelengthDraw = {
	readonly stratumId: string;
	readonly stratumIndex: number;
	readonly sampleIndex: number;
	readonly wavelengthNm: number;
	readonly unconditionalPdf: number;
	readonly conditionalPdf: number;
	readonly selectionProbability: number;
	readonly weight: number;
};

export type SampledWavelengthBundle = {
	readonly kind: 'complete-stratified-wavelength-bundle';
	readonly draws: readonly StratifiedWavelengthDraw[];
	readonly totalSampleCount: number;
};

export type WavelengthPlanSummary = {
	readonly pdfMin: number;
	readonly pdfMax: number;
	readonly uniformFloorPdf: number;
	readonly normalizationResidual: number;
	readonly selectionProbabilitySum: number;
	readonly strata: readonly {
		readonly id: string;
		readonly widthNm: number;
		readonly sampleCount: number;
		readonly selectionProbability: number;
		readonly conditionalPdfMin: number;
		readonly conditionalPdfMax: number;
	}[];
};

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

function approxEqual(a: number, b: number): boolean {
	return Math.abs(a - b) <= DOMAIN_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));
}

/** Deterministic 32-bit generator used only for qualification draw streams. */
export function createSpectralRng(seed: number): () => number {
	if (!Number.isFinite(seed)) throw new Error('Seed must be finite.');
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	};
}

/** Generate `count` deterministic uniforms in [0, 1). */
export function drawSpectralUniforms(count: number, seed: number): readonly number[] {
	if (!isPositiveInteger(count) && count !== 0) {
		throw new G4ContractError('SpectralUniforms', [
			issue('$.count', 'invalid-uniform-count', 'Uniform count must be a nonnegative integer.'),
		]);
	}
	const rng = createSpectralRng(seed);
	const uniforms: number[] = [];
	for (let index = 0; index < count; index++) uniforms.push(rng());
	return freezeContract(uniforms);
}

function validateKnots(knots: unknown, path: string, issues: ValidationIssue[]): void {
	if (!Array.isArray(knots) || knots.length < 2) {
		add(issues, path, 'invalid-importance-knots', 'At least two importance knots are required.');
		return;
	}
	let totalPositive = 0;
	for (let index = 0; index < knots.length; index++) {
		const knotPath = `${path}[${index}]`;
		const knot = knots[index];
		if (!isPlainObject(knot)) {
			add(issues, knotPath, 'invalid-importance-knot', 'Knot must be a plain object.');
			continue;
		}
		if (
			!isFiniteNumber(knot.wavelengthNm) ||
			knot.wavelengthNm < LAMBDA_MIN_NM ||
			knot.wavelengthNm > LAMBDA_MAX_NM
		) {
			add(
				issues,
				`${knotPath}.wavelengthNm`,
				'wavelength-out-of-range',
				'Knot wavelength must lie in 380–780 nm.',
			);
		}
		if (!isNonNegativeFinite(knot.weight)) {
			add(
				issues,
				`${knotPath}.weight`,
				'invalid-importance-weight',
				'Importance weight must be finite and nonnegative.',
			);
		} else if (knot.weight > 0) {
			totalPositive++;
		}
		if (index > 0 && Array.isArray(knots)) {
			const previous = knots[index - 1];
			if (
				isPlainObject(previous) &&
				isFiniteNumber(previous.wavelengthNm) &&
				isFiniteNumber(knot.wavelengthNm) &&
				knot.wavelengthNm <= previous.wavelengthNm
			) {
				add(
					issues,
					`${knotPath}.wavelengthNm`,
					'non-increasing-knots',
					'Knot wavelengths must be strictly increasing.',
				);
			}
		}
	}
	const first = knots[0];
	const last = knots[knots.length - 1];
	if (
		isPlainObject(first) &&
		isPlainObject(last) &&
		isFiniteNumber(first.wavelengthNm) &&
		isFiniteNumber(last.wavelengthNm) &&
		(!approxEqual(first.wavelengthNm, LAMBDA_MIN_NM) ||
			!approxEqual(last.wavelengthNm, LAMBDA_MAX_NM))
	) {
		add(
			issues,
			path,
			'knots-do-not-cover-domain',
			'Importance knots must span the full 380–780 nm domain.',
		);
	}
	if (totalPositive === 0) {
		add(issues, path, 'importance-all-zero', 'Importance weights must include a positive value.');
	}
}

export function validateImportanceProposal(
	proposal: unknown,
	path = '$.proposal',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(proposal)) {
		add(issues, path, 'invalid-wavelength-proposal', 'Wavelength proposal must be an object.');
		return issues;
	}
	if (proposal.kind !== 'uniform-floor-mixture') {
		add(
			issues,
			`${path}.kind`,
			'unknown-wavelength-proposal',
			'Proposal kind must be uniform-floor-mixture.',
		);
	}
	if (!isFiniteNumber(proposal.mixFloor) || proposal.mixFloor <= 0 || proposal.mixFloor > 1) {
		add(
			issues,
			`${path}.mixFloor`,
			'invalid-mix-floor',
			'Uniform floor must be finite and in (0, 1] so the PDF stays strictly positive.',
		);
	}
	validateKnots(proposal.knots, `${path}.knots`, issues);
	return issues;
}

function validateOneStratum(stratum: unknown, path: string, issues: ValidationIssue[]): boolean {
	if (!isPlainObject(stratum)) {
		add(issues, path, 'invalid-stratum', 'Stratum must be a plain object.');
		return false;
	}
	if (typeof stratum.id !== 'string' || stratum.id.length === 0) {
		add(issues, `${path}.id`, 'invalid-stratum-id', 'Stratum id must be nonempty.');
	}
	const minNm = stratum.minNm;
	const maxNm = stratum.maxNm;
	const minOk = isFiniteNumber(minNm) && minNm >= LAMBDA_MIN_NM && minNm < LAMBDA_MAX_NM;
	const maxOk = isFiniteNumber(maxNm) && maxNm <= LAMBDA_MAX_NM && maxNm > LAMBDA_MIN_NM;
	if (!minOk || !maxOk || (isFiniteNumber(minNm) && isFiniteNumber(maxNm) && minNm >= maxNm)) {
		add(
			issues,
			path,
			'wavelength-out-of-range',
			'Stratum bounds must be an ordered interval inside 380–780 nm.',
		);
	}
	if (!isPositiveInteger(stratum.sampleCount)) {
		add(
			issues,
			`${path}.sampleCount`,
			'invalid-sample-count',
			'Stratum sample count must be a positive integer.',
		);
	}
	return issues.length === 0;
}

export function validateSpectralStrata(strata: unknown, path = '$.strata'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(strata) || strata.length === 0) {
		add(issues, path, 'invalid-strata', 'At least one wavelength stratum is required.');
		return issues;
	}
	const seenIds = new Set<string>();
	for (let index = 0; index < strata.length; index++) {
		const stratumPath = `${path}[${index}]`;
		const stratum = strata[index];
		if (!isPlainObject(stratum)) {
			add(issues, stratumPath, 'invalid-stratum', 'Stratum must be a plain object.');
			continue;
		}
		if (typeof stratum.id !== 'string' || stratum.id.length === 0) {
			add(issues, `${stratumPath}.id`, 'invalid-stratum-id', 'Stratum id must be nonempty.');
		} else if (seenIds.has(stratum.id)) {
			add(
				issues,
				`${stratumPath}.id`,
				'duplicate-stratum-id',
				`Duplicate stratum id "${stratum.id}".`,
			);
		} else {
			seenIds.add(stratum.id);
		}
		validateOneStratum(stratum, stratumPath, issues);
		if (
			index === 0 &&
			isFiniteNumber(stratum.minNm) &&
			!approxEqual(stratum.minNm, LAMBDA_MIN_NM)
		) {
			add(
				issues,
				`${stratumPath}.minNm`,
				'strata-domain-mismatch',
				'First stratum must begin at 380 nm.',
			);
		}
		if (
			index === strata.length - 1 &&
			isFiniteNumber(stratum.maxNm) &&
			!approxEqual(stratum.maxNm, LAMBDA_MAX_NM)
		) {
			add(
				issues,
				`${stratumPath}.maxNm`,
				'strata-domain-mismatch',
				'Last stratum must end at 780 nm.',
			);
		}
		if (index > 0) {
			const previous = strata[index - 1];
			if (
				isPlainObject(previous) &&
				isFiniteNumber(previous.maxNm) &&
				isFiniteNumber(stratum.minNm)
			) {
				if (stratum.minNm > previous.maxNm + DOMAIN_TOLERANCE) {
					add(
						issues,
						`${stratumPath}.minNm`,
						'strata-gap',
						'Strata leave a gap in the wavelength domain.',
					);
				} else if (stratum.minNm < previous.maxNm - DOMAIN_TOLERANCE) {
					add(
						issues,
						`${stratumPath}.minNm`,
						'strata-overlap',
						'Strata overlap in the wavelength domain.',
					);
				}
			}
		}
	}
	return issues;
}

export function validateSpectralWavelengthPlan(
	proposal: unknown,
	strata: unknown,
	path = '$',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [
		...validateImportanceProposal(proposal, `${path}.proposal`),
		...validateSpectralStrata(strata, `${path}.strata`),
	];
	if (issues.length) return issues;
	const typedProposal = proposal as SpectralImportanceProposal;
	const typedStrata = strata as readonly SpectralStratum[];
	const totalSamples = typedStrata.reduce((sum, stratum) => sum + stratum.sampleCount, 0);
	if (totalSamples > 1_000_000) {
		add(
			issues,
			`${path}.strata`,
			'strata-too-many-samples',
			'Total sample count exceeds one million.',
		);
	}
	const total = importanceNormalizer(typedProposal.knots);
	const floorPdf = typedProposal.mixFloor / WIDTH_NM;
	for (let wavelength = LAMBDA_MIN_NM; wavelength <= LAMBDA_MAX_NM; wavelength += 5) {
		const value = unconditionalPdf(typedProposal, total, wavelength);
		if (!isFiniteNumber(value) || value <= 0) {
			add(
				issues,
				`${path}.proposal`,
				'pdf-not-positive',
				`Wavelength PDF must be strictly positive at ${wavelength} nm.`,
			);
			break;
		}
	}
	if (floorPdf <= 0) {
		add(issues, `${path}.proposal.mixFloor`, 'pdf-not-positive', 'Uniform floor must be positive.');
	}
	let probabilitySum = 0;
	for (let index = 0; index < typedStrata.length; index++) {
		const stratum = typedStrata[index]!;
		const probability = stratumSelectionProbability(typedProposal, total, stratum);
		probabilitySum += probability;
		if (!isFiniteNumber(probability) || probability <= 0) {
			add(
				issues,
				`${path}.strata[${index}]`,
				'stratum-zero-probability',
				'Every stratum needs strictly positive selection probability.',
			);
		}
	}
	if (Math.abs(probabilitySum - 1) > 1e-9) {
		add(
			issues,
			`${path}.strata`,
			'stratum-probability-normalization',
			'Stratum selection probabilities must sum to one.',
		);
	}
	return issues;
}

export function createSpectralWavelengthPlan(
	proposal: SpectralImportanceProposal,
	strata: readonly SpectralStratum[],
): {
	readonly proposal: SpectralImportanceProposal;
	readonly strata: readonly SpectralStratum[];
} {
	const issues = validateSpectralWavelengthPlan(proposal, strata);
	if (issues.length) throw new G4ContractError('SpectralWavelengthPlan', issues);
	return freezeContract({
		proposal: {
			kind: proposal.kind,
			mixFloor: proposal.mixFloor,
			knots: proposal.knots.map((knot) => ({
				wavelengthNm: knot.wavelengthNm,
				weight: knot.weight,
			})),
		},
		strata: strata.map((stratum) => ({
			id: stratum.id,
			minNm: stratum.minNm,
			maxNm: stratum.maxNm,
			sampleCount: stratum.sampleCount,
		})),
	});
}

function knotValue(knots: readonly ImportanceKnot[], wavelengthNm: number): number {
	const first = knots[0]!;
	if (wavelengthNm <= first.wavelengthNm) return first.weight;
	const last = knots[knots.length - 1]!;
	if (wavelengthNm >= last.wavelengthNm) return last.weight;
	for (let index = 1; index < knots.length; index++) {
		const right = knots[index]!;
		if (wavelengthNm <= right.wavelengthNm) {
			const left = knots[index - 1]!;
			const span = right.wavelengthNm - left.wavelengthNm;
			if (span <= 0) return right.weight;
			const t = (wavelengthNm - left.wavelengthNm) / span;
			return left.weight * (1 - t) + right.weight * t;
		}
	}
	return last.weight;
}

function integrateLinearPart(
	knots: readonly ImportanceKnot[],
	fromNm: number,
	toNm: number,
): number {
	if (toNm <= fromNm) return 0;
	const points: number[] = [fromNm];
	for (const knot of knots) {
		if (knot.wavelengthNm > fromNm && knot.wavelengthNm < toNm) points.push(knot.wavelengthNm);
	}
	points.push(toNm);
	let integral = 0;
	for (let index = 1; index < points.length; index++) {
		const left = points[index - 1]!;
		const right = points[index]!;
		const leftValue = knotValue(knots, left);
		const rightValue = knotValue(knots, right);
		integral += 0.5 * (leftValue + rightValue) * (right - left);
	}
	return integral;
}

function importanceNormalizer(knots: readonly ImportanceKnot[]): number {
	return integrateLinearPart(knots, LAMBDA_MIN_NM, LAMBDA_MAX_NM);
}

function unconditionalPdf(
	proposal: SpectralImportanceProposal,
	normalizer: number,
	wavelengthNm: number,
): number {
	const uniform = proposal.mixFloor / WIDTH_NM;
	const importance =
		((1 - proposal.mixFloor) * knotValue(proposal.knots, wavelengthNm)) / normalizer;
	return uniform + importance;
}

function cumulativeIntegral(
	proposal: SpectralImportanceProposal,
	normalizer: number,
	wavelengthNm: number,
): number {
	const uniformPart = (proposal.mixFloor * (wavelengthNm - LAMBDA_MIN_NM)) / WIDTH_NM;
	const importancePart =
		((1 - proposal.mixFloor) * integrateLinearPart(proposal.knots, LAMBDA_MIN_NM, wavelengthNm)) /
		normalizer;
	return uniformPart + importancePart;
}

function stratumSelectionProbability(
	proposal: SpectralImportanceProposal,
	normalizer: number,
	stratum: SpectralStratum,
): number {
	return (
		cumulativeIntegral(proposal, normalizer, stratum.maxNm) -
		cumulativeIntegral(proposal, normalizer, stratum.minNm)
	);
}

/** Unconditional wavelength proposal density q(λ), integrating to one. */
export function wavelengthPdf(proposal: SpectralImportanceProposal, wavelengthNm: number): number {
	const issues = validateImportanceProposal(proposal);
	if (
		!isFiniteNumber(wavelengthNm) ||
		wavelengthNm < LAMBDA_MIN_NM ||
		wavelengthNm > LAMBDA_MAX_NM
	) {
		add(issues, '$.wavelengthNm', 'wavelength-out-of-range', 'Wavelength must lie in 380–780 nm.');
	}
	if (issues.length) throw new G4ContractError('WavelengthPdf', issues);
	return unconditionalPdf(proposal, importanceNormalizer(proposal.knots), wavelengthNm);
}

/** Selection probability Q_s for one stratum if a single stratum is drawn. */
export function wavelengthStratumSelectionProbability(
	proposal: SpectralImportanceProposal,
	stratum: SpectralStratum,
): number {
	const issues = validateImportanceProposal(proposal);
	validateOneStratum(stratum, '$.stratum', issues);
	if (issues.length) throw new G4ContractError('WavelengthStratum', issues);
	return stratumSelectionProbability(proposal, importanceNormalizer(proposal.knots), stratum);
}

/** Conditional density p_s(λ) = q(λ) / Q_s, integrating to one on stratum s. */
export function wavelengthStratumConditionalPdf(
	proposal: SpectralImportanceProposal,
	stratum: SpectralStratum,
	wavelengthNm: number,
): number {
	const issues = validateImportanceProposal(proposal);
	validateOneStratum(stratum, '$.stratum', issues);
	if (
		issues.length === 0 &&
		(!isFiniteNumber(wavelengthNm) || wavelengthNm < stratum.minNm || wavelengthNm > stratum.maxNm)
	) {
		add(
			issues,
			'$.wavelengthNm',
			'wavelength-outside-stratum',
			'Wavelength must lie inside the stratum.',
		);
	}
	if (issues.length) throw new G4ContractError('WavelengthStratum', issues);
	const normalizer = importanceNormalizer(proposal.knots);
	const probability = stratumSelectionProbability(proposal, normalizer, stratum);
	const q = unconditionalPdf(proposal, normalizer, wavelengthNm);
	const p = q / probability;
	if (!isFiniteNumber(p) || p <= 0) {
		throw new G4ContractError('WavelengthStratum', [
			issue('$.proposal', 'pdf-not-positive', 'Conditional stratum PDF must stay positive.'),
		]);
	}
	return p;
}

/** Weight 1/(m_s p_s(λ)) for one sample of a complete stratified bundle. */
export function completeBundleWavelengthWeight(
	proposal: SpectralImportanceProposal,
	stratum: SpectralStratum,
	wavelengthNm: number,
): number {
	const p = wavelengthStratumConditionalPdf(proposal, stratum, wavelengthNm);
	return 1 / (stratum.sampleCount * p);
}

/** Weight 1/(Q_s p_s(λ)) for one sample from a selected stratum. */
export function selectedStratumWavelengthWeight(
	proposal: SpectralImportanceProposal,
	stratum: SpectralStratum,
	wavelengthNm: number,
): number {
	const probability = wavelengthStratumSelectionProbability(proposal, stratum);
	const p = wavelengthStratumConditionalPdf(proposal, stratum, wavelengthNm);
	return 1 / (probability * p);
}

function inverseConditionalCdf(
	proposal: SpectralImportanceProposal,
	normalizer: number,
	stratum: SpectralStratum,
	u: number,
): number {
	const base = cumulativeIntegral(proposal, normalizer, stratum.minNm);
	const total = stratumSelectionProbability(proposal, normalizer, stratum);
	const target = base + u * total;
	let low = stratum.minNm;
	let high = stratum.maxNm;
	for (let iteration = 0; iteration < 80; iteration++) {
		const mid = 0.5 * (low + high);
		if (cumulativeIntegral(proposal, normalizer, mid) < target) low = mid;
		else high = mid;
	}
	return 0.5 * (low + high);
}

/** Draw one wavelength inside `stratum` from conditional proposal `u ∈ [0, 1)`. */
export function sampleWavelengthInStratum(
	proposal: SpectralImportanceProposal,
	stratum: SpectralStratum,
	u: number,
): number {
	const issues = validateImportanceProposal(proposal);
	validateOneStratum(stratum, '$.stratum', issues);
	if (issues.length === 0 && (!isFiniteNumber(u) || u < 0 || u >= 1)) {
		add(issues, '$.u', 'invalid-uniform', 'Uniform draw must lie in [0, 1).');
	}
	if (issues.length) throw new G4ContractError('WavelengthSample', issues);
	const normalizer = importanceNormalizer(proposal.knots);
	return inverseConditionalCdf(proposal, normalizer, stratum, u);
}

/**
 * Draw a complete stratified wavelength bundle from a uniform stream. Unequal
 * strata widths and sample counts are accounted by the exact per-sample weight.
 */
export function drawStratifiedWavelengthBundle(
	proposal: SpectralImportanceProposal,
	strata: readonly SpectralStratum[],
	uniforms: readonly number[],
): SampledWavelengthBundle {
	const issues = validateSpectralWavelengthPlan(proposal, strata);
	const totalSamples = Array.isArray(strata)
		? strata.reduce(
				(sum, stratum) =>
					sum +
					(isPlainObject(stratum) && isPositiveInteger(stratum.sampleCount)
						? stratum.sampleCount
						: 0),
				0,
			)
		: 0;
	if (!Array.isArray(uniforms)) {
		add(issues, '$.uniforms', 'invalid-uniforms', 'Uniform draws must be an array.');
	} else {
		if (uniforms.length !== totalSamples) {
			add(
				issues,
				'$.uniforms',
				'uniform-count-mismatch',
				`Expected ${totalSamples} uniform draws, got ${uniforms.length}.`,
			);
		}
		for (let index = 0; index < uniforms.length; index++) {
			const uniform = uniforms[index];
			if (!isFiniteNumber(uniform) || uniform < 0 || uniform >= 1) {
				add(issues, `$.uniforms[${index}]`, 'invalid-uniform', 'Uniform draw must lie in [0, 1).');
			}
		}
	}
	if (issues.length) throw new G4ContractError('WavelengthBundle', issues);
	const normalizer = importanceNormalizer(proposal.knots);
	const draws: StratifiedWavelengthDraw[] = [];
	let cursor = 0;
	for (let stratumIndex = 0; stratumIndex < strata.length; stratumIndex++) {
		const stratum = strata[stratumIndex]!;
		const probability = stratumSelectionProbability(proposal, normalizer, stratum);
		for (let sampleIndex = 0; sampleIndex < stratum.sampleCount; sampleIndex++) {
			const wavelengthNm = inverseConditionalCdf(proposal, normalizer, stratum, uniforms[cursor]!);
			cursor++;
			const q = unconditionalPdf(proposal, normalizer, wavelengthNm);
			const conditionalPdf = q / probability;
			draws.push({
				stratumId: stratum.id,
				stratumIndex,
				sampleIndex,
				wavelengthNm,
				unconditionalPdf: q,
				conditionalPdf,
				selectionProbability: probability,
				weight: 1 / (stratum.sampleCount * conditionalPdf),
			});
		}
	}
	return freezeContract<SampledWavelengthBundle>({
		kind: 'complete-stratified-wavelength-bundle',
		draws,
		totalSampleCount: draws.length,
	});
}

/** Evaluate the complete-bundle estimator `Σ weight · evaluator(λ)`. */
export function evaluateStratifiedBundleEstimate(
	bundle: SampledWavelengthBundle,
	evaluator: (wavelengthNm: number) => number,
): number {
	let sum = 0;
	for (const draw of bundle.draws) {
		const value = evaluator(draw.wavelengthNm);
		if (!isFiniteNumber(value)) {
			throw new G4ContractError('WavelengthBundle', [
				issue('$.evaluator', 'invalid-evaluator-value', 'Evaluator must return a finite value.'),
			]);
		}
		sum += draw.weight * value;
	}
	return sum;
}

/** PDF/normalization diagnostics for report and fail-closed plan checks. */
export function wavelengthPlanSummary(
	proposal: SpectralImportanceProposal,
	strata: readonly SpectralStratum[],
): WavelengthPlanSummary {
	const issues = validateSpectralWavelengthPlan(proposal, strata);
	if (issues.length) throw new G4ContractError('SpectralWavelengthPlan', issues);
	const normalizer = importanceNormalizer(proposal.knots);
	let pdfMin = Number.POSITIVE_INFINITY;
	let pdfMax = 0;
	for (let wavelength = LAMBDA_MIN_NM; wavelength <= LAMBDA_MAX_NM; wavelength += 0.25) {
		const q = unconditionalPdf(proposal, normalizer, wavelength);
		pdfMin = Math.min(pdfMin, q);
		pdfMax = Math.max(pdfMax, q);
	}
	let selectedSum = 0;
	const summaries: {
		id: string;
		widthNm: number;
		sampleCount: number;
		selectionProbability: number;
		conditionalPdfMin: number;
		conditionalPdfMax: number;
	}[] = [];
	for (const stratum of strata) {
		const probability = stratumSelectionProbability(proposal, normalizer, stratum);
		selectedSum += probability;
		let pMin = Number.POSITIVE_INFINITY;
		let pMax = 0;
		for (let wavelength = stratum.minNm; wavelength <= stratum.maxNm; wavelength += 0.25) {
			const q = unconditionalPdf(proposal, normalizer, wavelength);
			const p = q / probability;
			pMin = Math.min(pMin, p);
			pMax = Math.max(pMax, p);
		}
		summaries.push({
			id: stratum.id,
			widthNm: stratum.maxNm - stratum.minNm,
			sampleCount: stratum.sampleCount,
			selectionProbability: probability,
			conditionalPdfMin: pMin,
			conditionalPdfMax: pMax,
		});
	}
	const normalizationResidual = cumulativeIntegral(proposal, normalizer, LAMBDA_MAX_NM) - 1;
	return freezeContract<WavelengthPlanSummary>({
		pdfMin,
		pdfMax,
		uniformFloorPdf: proposal.mixFloor / WIDTH_NM,
		normalizationResidual,
		selectionProbabilitySum: selectedSum,
		strata: summaries,
	});
}
