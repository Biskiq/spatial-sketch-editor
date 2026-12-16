/**
 * G4 · explicit spectral normalization edge (unweighted conditional -> extensive).
 *
 * Applies the declared integration/sampling factor exactly once, stamps the
 * originating `conditionalIntegrand` and stratum/node provenance onto each
 * normalized lane so downstream admission can algebraically verify the
 * weighting law, and refuses inputs not tagged `unweighted-conditional`.
 */
import {
	encodeCanonicalTuple,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPlainObject,
	isPositiveFinite,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import type { SpectralLaneSample, SpectralNormalizationLaw } from './incident-quantity';
import { G4_SPECTRAL_MAX_NM, G4_SPECTRAL_MIN_NM } from './units';

export type UnweightedConditionalSample = {
	readonly kind: 'unweighted-conditional';
	readonly wavelengthNm: number;
	readonly nodeKey?: string;
	readonly lane: number;
	readonly splitAncestry: readonly number[];
	readonly conditionalIntegrand: number;
};

export type NormalizedSpectralResult = {
	readonly lanes: readonly SpectralLaneSample[];
	readonly normalizationLaw: SpectralNormalizationLaw;
};

function validateUnweightedSample(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): value is UnweightedConditionalSample {
	if (!isPlainObject(value)) {
		issues.push(
			issue(path, 'invalid-unweighted-sample', 'Unweighted conditional sample is required.'),
		);
		return false;
	}
	const start = issues.length;
	if (value.kind !== 'unweighted-conditional')
		issues.push(
			issue(
				`${path}.kind`,
				'already-normalized-input',
				'Normalization edge accepts only unweighted-conditional samples; never weight twice.',
			),
		);
	if (
		!isFiniteNumber(value.wavelengthNm) ||
		value.wavelengthNm < G4_SPECTRAL_MIN_NM ||
		value.wavelengthNm > G4_SPECTRAL_MAX_NM
	)
		issues.push(
			issue(`${path}.wavelengthNm`, 'invalid-wavelength', 'Wavelength must lie in 380–780 nm.'),
		);
	if (value.nodeKey !== undefined && !isNonEmptyString(value.nodeKey))
		issues.push(issue(`${path}.nodeKey`, 'invalid-node-key', 'Node key must be nonempty.'));
	if (!isNonNegativeInteger(value.lane))
		issues.push(issue(`${path}.lane`, 'invalid-lane', 'Lane must be a nonnegative safe integer.'));
	if (!Array.isArray(value.splitAncestry) || !value.splitAncestry.every(isNonNegativeInteger))
		issues.push(
			issue(
				`${path}.splitAncestry`,
				'invalid-split-ancestry',
				'Split ancestry must be nonnegative integers.',
			),
		);
	if (!isNonNegativeFinite(value.conditionalIntegrand))
		issues.push(
			issue(
				`${path}.conditionalIntegrand`,
				'invalid-integrand',
				'Conditional integrand must be finite and nonnegative.',
			),
		);
	return issues.length === start;
}

/** Full-domain sampling normalization: `extensiveWeight = conditionalIntegrand / jointPdf`. */
export function normalizeFullDomainSample(
	sample: UnweightedConditionalSample,
	jointPdf: number,
): ValidationResult<NormalizedSpectralResult> {
	const issues: ValidationIssue[] = [];
	validateUnweightedSample(sample, '$.sample', issues);
	if (!isPositiveFinite(jointPdf))
		issues.push(issue('$.jointPdf', 'invalid-joint-pdf', 'Joint PDF must be positive and finite.'));
	if (issues.length) return { ok: false, issues };
	const extensiveWeight = sample.conditionalIntegrand / jointPdf;
	if (!isNonNegativeFinite(extensiveWeight))
		return {
			ok: false,
			issues: [issue('$', 'non-finite-weight', 'Normalized weight must be finite.')],
		};
	return {
		ok: true,
		value: freezeContract({
			normalizationLaw: { kind: 'full-domain-sampling', jointPdf },
			lanes: [
				{
					wavelengthNm: sample.wavelengthNm,
					...(sample.nodeKey !== undefined ? { nodeKey: sample.nodeKey } : {}),
					lane: sample.lane,
					splitAncestry: [...sample.splitAncestry],
					conditionalIntegrand: sample.conditionalIntegrand,
					extensiveWeight,
				},
			],
		}),
	};
}

/** Selected-stratum normalization: `extensiveWeight = conditionalIntegrand / (p_s * conditionalPdf)`. */
export function normalizeSelectedStratumSample(
	sample: UnweightedConditionalSample,
	stratumId: string,
	stratumSelectionProbability: number,
	conditionalPdf: number,
): ValidationResult<NormalizedSpectralResult> {
	const issues: ValidationIssue[] = [];
	validateUnweightedSample(sample, '$.sample', issues);
	if (!isNonEmptyString(stratumId))
		issues.push(issue('$.stratumId', 'invalid-stratum-id', 'Stratum id is required.'));
	if (!isPositiveFinite(stratumSelectionProbability) || stratumSelectionProbability > 1)
		issues.push(
			issue(
				'$.stratumSelectionProbability',
				'invalid-selection-probability',
				'Selection probability must be in (0, 1].',
			),
		);
	if (!isPositiveFinite(conditionalPdf))
		issues.push(
			issue(
				'$.conditionalPdf',
				'invalid-conditional-pdf',
				'Conditional PDF must be positive and finite.',
			),
		);
	if (issues.length) return { ok: false, issues };
	const extensiveWeight =
		sample.conditionalIntegrand / (stratumSelectionProbability * conditionalPdf);
	if (!isNonNegativeFinite(extensiveWeight))
		return {
			ok: false,
			issues: [issue('$', 'non-finite-weight', 'Normalized weight must be finite.')],
		};
	return {
		ok: true,
		value: freezeContract({
			normalizationLaw: {
				kind: 'selected-stratum',
				stratumId,
				stratumSelectionProbability,
				conditionalPdf,
			},
			lanes: [
				{
					wavelengthNm: sample.wavelengthNm,
					stratumId,
					...(sample.nodeKey !== undefined ? { nodeKey: sample.nodeKey } : {}),
					lane: sample.lane,
					splitAncestry: [...sample.splitAncestry],
					conditionalIntegrand: sample.conditionalIntegrand,
					extensiveWeight,
				},
			],
		}),
	};
}

/** Complete stratified bundle: each sample in stratum `s` carries factor `1 / (m_s * p_s)`. */
export function normalizeStratifiedBundle(
	strataInput: readonly {
		readonly stratumId: string;
		readonly selectionProbability: number;
		readonly samples: readonly UnweightedConditionalSample[];
	}[],
): ValidationResult<NormalizedSpectralResult> {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(strataInput) || strataInput.length === 0)
		return {
			ok: false,
			issues: [issue('$.strata', 'missing-strata', 'At least one stratum is required.')],
		};
	const seenIds = new Set<string>();
	const seenLanes = new Set<string>();
	const lawStrata: { stratumId: string; sampleCount: number; selectionProbability: number }[] = [];
	const lanes: SpectralLaneSample[] = [];
	strataInput.forEach((stratum, sIdx) => {
		const base = `$.strata[${sIdx}]`;
		if (!isNonEmptyString(stratum.stratumId))
			issues.push(issue(`${base}.stratumId`, 'invalid-stratum-id', 'Stratum id is required.'));
		else if (seenIds.has(stratum.stratumId))
			issues.push(
				issue(`${base}.stratumId`, 'duplicate-stratum-id', 'Stratum ids must be unique.'),
			);
		else seenIds.add(stratum.stratumId);
		if (!isPositiveFinite(stratum.selectionProbability) || stratum.selectionProbability > 1)
			issues.push(
				issue(
					`${base}.selectionProbability`,
					'invalid-selection-probability',
					'Selection probability must be in (0, 1].',
				),
			);
		if (!Array.isArray(stratum.samples) || stratum.samples.length === 0) {
			issues.push(
				issue(`${base}.samples`, 'empty-stratum', 'Each stratum needs at least one sample.'),
			);
			return;
		}
		const m = stratum.samples.length;
		lawStrata.push({
			stratumId: stratum.stratumId,
			sampleCount: m,
			selectionProbability: stratum.selectionProbability,
		});
		stratum.samples.forEach((sample: UnweightedConditionalSample, idx: number) => {
			if (!validateUnweightedSample(sample, `${base}.samples[${idx}]`, issues)) return;
			const laneKey = encodeCanonicalTuple([sample.lane, sample.splitAncestry]);
			if (seenLanes.has(laneKey)) {
				issues.push(
					issue(
						`${base}.samples[${idx}]`,
						'duplicate-spectral-lane',
						`Duplicate (lane=${sample.lane}, splitAncestry) contribution in stratified bundle.`,
					),
				);
				return;
			}
			seenLanes.add(laneKey);
			const extensiveWeight = sample.conditionalIntegrand / (m * stratum.selectionProbability);
			if (!isNonNegativeFinite(extensiveWeight)) {
				issues.push(
					issue(
						`${base}.samples[${idx}]`,
						'non-finite-weight',
						'Normalized weight must be finite.',
					),
				);
				return;
			}
			lanes.push({
				wavelengthNm: sample.wavelengthNm,
				stratumId: stratum.stratumId,
				...(sample.nodeKey !== undefined ? { nodeKey: sample.nodeKey } : {}),
				lane: sample.lane,
				splitAncestry: [...sample.splitAncestry],
				conditionalIntegrand: sample.conditionalIntegrand,
				extensiveWeight,
			});
		});
	});
	if (issues.length) return { ok: false, issues };
	return {
		ok: true,
		value: freezeContract({
			normalizationLaw: { kind: 'complete-stratified-bundle', strata: lawStrata },
			lanes,
		}),
	};
}

/** Discrete shared quadrature: applies `nodeWeight / selectionProbability` once. */
export function normalizeDiscreteQuadratureNode(
	sample: UnweightedConditionalSample,
	quadratureId: string,
	nodeWeight: number,
	selectionProbability: number,
): ValidationResult<NormalizedSpectralResult> {
	const issues: ValidationIssue[] = [];
	validateUnweightedSample(sample, '$.sample', issues);
	if (!isNonEmptyString(sample.nodeKey))
		issues.push(
			issue('$.sample.nodeKey', 'missing-node-key', 'Discrete quadrature requires a nodeKey.'),
		);
	if (!isNonEmptyString(quadratureId))
		issues.push(issue('$.quadratureId', 'invalid-quadrature-id', 'Quadrature id is required.'));
	if (!isPositiveFinite(nodeWeight))
		issues.push(
			issue('$.nodeWeight', 'invalid-node-weight', 'Node weight must be positive and finite.'),
		);
	if (!isPositiveFinite(selectionProbability) || selectionProbability > 1)
		issues.push(
			issue(
				'$.selectionProbability',
				'invalid-selection-probability',
				'Selection probability must be in (0, 1].',
			),
		);
	if (issues.length) return { ok: false, issues };
	const extensiveWeight = (sample.conditionalIntegrand * nodeWeight) / selectionProbability;
	if (!isNonNegativeFinite(extensiveWeight))
		return {
			ok: false,
			issues: [issue('$', 'non-finite-weight', 'Normalized weight must be finite.')],
		};
	return {
		ok: true,
		value: freezeContract({
			normalizationLaw: {
				kind: 'discrete-shared-quadrature',
				quadratureId,
				nodeWeight,
				selectionProbability,
			},
			lanes: [
				{
					wavelengthNm: sample.wavelengthNm,
					nodeKey: sample.nodeKey,
					lane: sample.lane,
					splitAncestry: [...sample.splitAncestry],
					conditionalIntegrand: sample.conditionalIntegrand,
					extensiveWeight,
				},
			],
		}),
	};
}
