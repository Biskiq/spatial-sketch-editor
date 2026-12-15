/**
 * G4 · Authority 3a: Single incident quantity and sink payload validation.
 */
import type { Rgb, Vec3 } from '../atmosphere/types';
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPlainObject,
	isPositiveFinite,
	isPositiveInteger,
	isRgb,
	type ValidationIssue,
} from './contract';
import {
	normalizeDiscreteQuadratureNode,
	normalizeFullDomainSample,
	normalizeSelectedStratumSample,
	normalizeStratifiedBundle,
	type NormalizedSpectralResult,
	type UnweightedConditionalSample,
} from './incident-normalization';
import { G4_SPECTRAL_MAX_NM, G4_SPECTRAL_MIN_NM, type SpectralModel } from './units';

export {
	normalizeDiscreteQuadratureNode,
	normalizeFullDomainSample,
	normalizeSelectedStratumSample,
	normalizeStratifiedBundle,
	type NormalizedSpectralResult,
	type UnweightedConditionalSample,
};

export type PowerChannelBasis = 'calibrated-W' | 'calibrated-lm' | 'relative';

export type RgbControlPayload = {
	readonly kind: 'rgb-control';
	readonly workingBasis: 'linear-rec709';
	readonly linearRgb: Rgb;
	readonly power?: {
		readonly value: number;
		readonly basis: PowerChannelBasis;
	};
};

export type SpectralNormalizationLaw =
	| {
			readonly kind: 'full-domain-sampling';
			readonly jointPdf: number;
	  }
	| {
			readonly kind: 'complete-stratified-bundle';
			readonly strata: readonly {
				readonly stratumId: string;
				readonly sampleCount: number;
				readonly selectionProbability: number;
			}[];
	  }
	| {
			readonly kind: 'selected-stratum';
			readonly stratumId: string;
			readonly stratumSelectionProbability: number;
			readonly conditionalPdf: number;
	  }
	| {
			readonly kind: 'discrete-shared-quadrature';
			readonly quadratureId: string;
			readonly nodeWeight: number;
			readonly selectionProbability: number;
	  };

export type SpectralLaneSample = {
	readonly wavelengthNm: number;
	readonly nodeKey?: string;
	readonly lane: number;
	readonly splitAncestry: readonly number[];
	readonly extensiveWeight: number;
};

export type SpectralContributionPayload = {
	readonly kind: 'spectral-contribution';
	readonly spectralBasisId: string;
	readonly measureTag: 'radiometric-extensive' | 'relative-extensive';
	readonly normalizationLaw: SpectralNormalizationLaw;
	readonly lanes: readonly SpectralLaneSample[];
};

export type NoDepositOutcome =
	| 'miss'
	| 'escape'
	| 'absorbed'
	| 'intercepted'
	| 'truncated'
	| 'unresolved';

export type NoDepositPayload = {
	readonly kind: 'no-deposit';
	readonly outcome: NoDepositOutcome;
	readonly diagnostic?: string;
	readonly omittedMassBound?: number;
};

export type SinkPayload = RgbControlPayload | SpectralContributionPayload | NoDepositPayload;

const NO_DEPOSIT_OUTCOMES: readonly NoDepositOutcome[] = [
	'miss',
	'escape',
	'absorbed',
	'intercepted',
	'truncated',
	'unresolved',
];

export function validateNormalizationLaw(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!isPlainObject(value)) {
		issues.push(
			issue(path, 'missing-normalization-law', 'A spectral normalization law is required.'),
		);
		return;
	}
	if (value.kind === 'full-domain-sampling') {
		if (!isPositiveFinite(value.jointPdf))
			issues.push(
				issue(`${path}.jointPdf`, 'invalid-joint-pdf', 'jointPdf must be positive and finite.'),
			);
		return;
	}
	if (value.kind === 'selected-stratum') {
		if (!isNonEmptyString(value.stratumId))
			issues.push(issue(`${path}.stratumId`, 'invalid-stratum-id', 'stratumId is required.'));
		if (
			!isPositiveFinite(value.stratumSelectionProbability) ||
			value.stratumSelectionProbability > 1
		)
			issues.push(
				issue(
					`${path}.stratumSelectionProbability`,
					'invalid-selection-probability',
					'stratumSelectionProbability must be in (0, 1].',
				),
			);
		if (!isPositiveFinite(value.conditionalPdf))
			issues.push(
				issue(
					`${path}.conditionalPdf`,
					'invalid-conditional-pdf',
					'conditionalPdf must be positive and finite.',
				),
			);
		return;
	}
	if (value.kind === 'discrete-shared-quadrature') {
		if (!isNonEmptyString(value.quadratureId))
			issues.push(
				issue(`${path}.quadratureId`, 'invalid-quadrature-id', 'quadratureId is required.'),
			);
		if (!isPositiveFinite(value.nodeWeight))
			issues.push(
				issue(
					`${path}.nodeWeight`,
					'invalid-node-weight',
					'nodeWeight must be positive and finite.',
				),
			);
		if (!isPositiveFinite(value.selectionProbability) || value.selectionProbability > 1)
			issues.push(
				issue(
					`${path}.selectionProbability`,
					'invalid-selection-probability',
					'selectionProbability must be in (0, 1].',
				),
			);
		return;
	}
	if (value.kind === 'complete-stratified-bundle') {
		if (!Array.isArray(value.strata) || value.strata.length === 0) {
			issues.push(issue(`${path}.strata`, 'missing-strata', 'Stratified bundle requires strata.'));
			return;
		}
		const seen = new Set<string>();
		value.strata.forEach((raw, idx) => {
			const base = `${path}.strata[${idx}]`;
			if (!isPlainObject(raw)) {
				issues.push(issue(base, 'invalid-stratum', 'Stratum must be a plain object.'));
				return;
			}
			if (!isNonEmptyString(raw.stratumId))
				issues.push(issue(`${base}.stratumId`, 'invalid-stratum-id', 'stratumId is required.'));
			else if (seen.has(raw.stratumId))
				issues.push(
					issue(`${base}.stratumId`, 'duplicate-stratum-id', 'Stratum ids must be unique.'),
				);
			else seen.add(raw.stratumId);
			if (!isPositiveInteger(raw.sampleCount))
				issues.push(
					issue(
						`${base}.sampleCount`,
						'invalid-sample-count',
						'sampleCount must be a positive integer.',
					),
				);
			if (!isPositiveFinite(raw.selectionProbability) || raw.selectionProbability > 1)
				issues.push(
					issue(
						`${base}.selectionProbability`,
						'invalid-selection-probability',
						'selectionProbability must be in (0, 1].',
					),
				);
		});
		return;
	}
	issues.push(
		issue(`${path}.kind`, 'unknown-normalization-law', 'Unknown spectral normalization law.'),
	);
}

export function validateSinkPayload(value: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-sink-payload', 'Sink payload is required.'));
		return;
	}
	if (value.kind === 'rgb-control') {
		if (value.workingBasis !== 'linear-rec709')
			issues.push(
				issue(
					`${path}.workingBasis`,
					'unsupported-working-basis',
					'RGB control uses linear-rec709.',
				),
			);
		if (!isRgb(value.linearRgb) || value.linearRgb.some((entry) => entry < 0))
			issues.push(
				issue(
					`${path}.linearRgb`,
					'invalid-linear-rgb',
					'linearRgb must be a finite nonnegative triple.',
				),
			);
		if (value.power !== undefined) {
			if (!isPlainObject(value.power)) {
				issues.push(
					issue(`${path}.power`, 'invalid-power-channel', 'Power channel must be a plain object.'),
				);
			} else {
				if (!isNonNegativeFinite(value.power.value))
					issues.push(
						issue(
							`${path}.power.value`,
							'invalid-power-value',
							'Power value must be finite and nonnegative.',
						),
					);
				if (
					value.power.basis !== 'calibrated-W' &&
					value.power.basis !== 'calibrated-lm' &&
					value.power.basis !== 'relative'
				)
					issues.push(
						issue(`${path}.power.basis`, 'invalid-power-basis', 'Unknown power channel basis.'),
					);
			}
		}
		return;
	}
	if (value.kind === 'spectral-contribution') {
		if (!isNonEmptyString(value.spectralBasisId))
			issues.push(
				issue(`${path}.spectralBasisId`, 'invalid-spectral-basis', 'spectralBasisId is required.'),
			);
		if (value.measureTag !== 'radiometric-extensive' && value.measureTag !== 'relative-extensive')
			issues.push(
				issue(
					`${path}.measureTag`,
					'invalid-measure-tag',
					'measureTag must be radiometric-extensive or relative-extensive.',
				),
			);
		if ('dualApplied' in value || 'areaNormalized' in value || 'spectralPdfApplied' in value)
			issues.push(
				issue(
					path,
					'forbidden-legacy-normalization-flags',
					'Loose boolean normalization flags are forbidden; declare normalizationLaw instead.',
				),
			);
		validateNormalizationLaw(value.normalizationLaw, `${path}.normalizationLaw`, issues);
		if (!Array.isArray(value.lanes) || value.lanes.length === 0) {
			issues.push(
				issue(
					`${path}.lanes`,
					'missing-spectral-lanes',
					'Spectral contribution needs at least one lane sample.',
				),
			);
		} else {
			const needsNodeKey =
				isPlainObject(value.normalizationLaw) &&
				value.normalizationLaw.kind === 'discrete-shared-quadrature';
			value.lanes.forEach((rawLane, idx) => {
				const base = `${path}.lanes[${idx}]`;
				if (!isPlainObject(rawLane)) {
					issues.push(issue(base, 'invalid-spectral-lane', 'Lane sample must be a plain object.'));
					return;
				}
				if (
					!isFiniteNumber(rawLane.wavelengthNm) ||
					rawLane.wavelengthNm < G4_SPECTRAL_MIN_NM ||
					rawLane.wavelengthNm > G4_SPECTRAL_MAX_NM
				)
					issues.push(
						issue(
							`${base}.wavelengthNm`,
							'invalid-wavelength',
							'Lane wavelength must lie in 380–780 nm.',
						),
					);
				if (needsNodeKey && !isNonEmptyString(rawLane.nodeKey))
					issues.push(
						issue(
							`${base}.nodeKey`,
							'missing-node-key',
							'Discrete quadrature lane requires nodeKey.',
						),
					);
				else if (rawLane.nodeKey !== undefined && !isNonEmptyString(rawLane.nodeKey))
					issues.push(
						issue(`${base}.nodeKey`, 'invalid-node-key', 'nodeKey must be nonempty when given.'),
					);
				if (!isNonNegativeInteger(rawLane.lane))
					issues.push(
						issue(`${base}.lane`, 'invalid-lane', 'Lane index must be a nonnegative safe integer.'),
					);
				if (
					!Array.isArray(rawLane.splitAncestry) ||
					!rawLane.splitAncestry.every(isNonNegativeInteger)
				)
					issues.push(
						issue(
							`${base}.splitAncestry`,
							'invalid-split-ancestry',
							'Split ancestry must be nonnegative integers.',
						),
					);
				if (!isNonNegativeFinite(rawLane.extensiveWeight))
					issues.push(
						issue(
							`${base}.extensiveWeight`,
							'invalid-extensive-weight',
							'extensiveWeight must be finite and nonnegative.',
						),
					);
			});
		}
		return;
	}
	if (value.kind === 'no-deposit') {
		if (!NO_DEPOSIT_OUTCOMES.includes(value.outcome as NoDepositOutcome))
			issues.push(
				issue(`${path}.outcome`, 'unknown-no-deposit-outcome', 'Unknown no-deposit outcome.'),
			);
		if (value.diagnostic !== undefined && !isNonEmptyString(value.diagnostic))
			issues.push(
				issue(
					`${path}.diagnostic`,
					'invalid-diagnostic',
					'diagnostic must be nonempty when provided.',
				),
			);
		if (value.outcome === 'truncated' || value.outcome === 'unresolved') {
			if (!isNonNegativeFinite(value.omittedMassBound))
				issues.push(
					issue(
						`${path}.omittedMassBound`,
						'missing-omitted-mass-bound',
						'Truncated or unresolved outcome requires omittedMassBound.',
					),
				);
		} else if (
			value.omittedMassBound !== undefined &&
			!isNonNegativeFinite(value.omittedMassBound)
		) {
			issues.push(
				issue(
					`${path}.omittedMassBound`,
					'invalid-omitted-mass-bound',
					'omittedMassBound must be finite and nonnegative.',
				),
			);
		}
		return;
	}
	issues.push(
		issue(
			`${path}.kind`,
			'unknown-sink-payload-kind',
			'Sink payload must be rgb-control, spectral-contribution or no-deposit.',
		),
	);
}

export function payloadMatchesSpectralModel(
	payload: RgbControlPayload | SpectralContributionPayload,
	spectral: SpectralModel,
): boolean {
	if (spectral.kind === 'rgb') return payload.kind === 'rgb-control';
	if (spectral.kind === 'monochromatic')
		return (
			payload.kind === 'spectral-contribution' &&
			payload.lanes.length === 1 &&
			payload.lanes[0]!.wavelengthNm === spectral.wavelengthNm
		);
	return (
		payload.kind === 'spectral-contribution' &&
		payload.lanes.every(
			(lane) => lane.wavelengthNm >= spectral.minNm && lane.wavelengthNm <= spectral.maxNm,
		)
	);
}

export type IncidentObservationBase = {
	readonly eventId: string;
	readonly historyId: string;
	readonly payload: SinkPayload;
	readonly domainKey?: string;
	readonly incomingDirection?: Vec3;
};
