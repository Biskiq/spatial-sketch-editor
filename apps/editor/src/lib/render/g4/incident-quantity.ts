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
	type PlainObjectTest,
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
import {
	payloadMatchesSpectralModel,
	payloadPowerUnit,
	validateLawLaneCorrespondence,
	validatePayloadAgainstPlan,
} from './incident-spectral-binding';
import { G4_SPECTRAL_MAX_NM, G4_SPECTRAL_MIN_NM } from './units';
import { validateSpectralBundlePayload, type SpectralBundlePayload } from './wavelength-lanes';

export {
	normalizeDiscreteQuadratureNode,
	normalizeFullDomainSample,
	normalizeSelectedStratumSample,
	normalizeStratifiedBundle,
	payloadMatchesSpectralModel,
	payloadPowerUnit,
	validateLawLaneCorrespondence,
	validatePayloadAgainstPlan,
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
	| { readonly kind: 'full-domain-sampling'; readonly jointPdf: number }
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
	readonly stratumId?: string;
	readonly nodeKey?: string;
	readonly lane: number;
	readonly splitAncestry: readonly number[];
	readonly conditionalIntegrand: number;
	readonly extensiveWeight: number;
};

export type SpectralMeasureTag =
	| 'radiometric-extensive'
	| 'photometric-extensive'
	| 'relative-extensive';

export type SpectralContributionPayload = {
	readonly kind: 'spectral-contribution';
	readonly spectralBasisId: string;
	readonly measureTag: SpectralMeasureTag;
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

/** What one incident observation can carry. */
export type IncidentPayload =
	| RgbControlPayload
	| SpectralContributionPayload
	| SpectralBundlePayload;

export type SinkPayload = IncidentPayload | NoDepositPayload;

const NO_DEPOSIT_OUTCOMES: readonly NoDepositOutcome[] = [
	'miss',
	'escape',
	'absorbed',
	'intercepted',
	'truncated',
	'unresolved',
];

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

export function validateNormalizationLaw(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!isPlainObject(value)) {
		add(issues, path, 'missing-normalization-law', 'A spectral normalization law is required.');
		return;
	}
	if (value.kind === 'full-domain-sampling') {
		if (!isPositiveFinite(value.jointPdf))
			add(issues, `${path}.jointPdf`, 'invalid-joint-pdf', 'jointPdf must be positive and finite.');
		return;
	}
	if (value.kind === 'selected-stratum') {
		if (!isNonEmptyString(value.stratumId))
			add(issues, `${path}.stratumId`, 'invalid-stratum-id', 'stratumId is required.');
		if (
			!isPositiveFinite(value.stratumSelectionProbability) ||
			value.stratumSelectionProbability > 1
		)
			add(
				issues,
				`${path}.stratumSelectionProbability`,
				'invalid-selection-probability',
				'Probability must be in (0, 1].',
			);
		if (!isPositiveFinite(value.conditionalPdf))
			add(
				issues,
				`${path}.conditionalPdf`,
				'invalid-conditional-pdf',
				'conditionalPdf must be positive and finite.',
			);
		return;
	}
	if (value.kind === 'discrete-shared-quadrature') {
		if (!isNonEmptyString(value.quadratureId))
			add(issues, `${path}.quadratureId`, 'invalid-quadrature-id', 'quadratureId is required.');
		if (!isPositiveFinite(value.nodeWeight))
			add(
				issues,
				`${path}.nodeWeight`,
				'invalid-node-weight',
				'nodeWeight must be positive and finite.',
			);
		if (!isPositiveFinite(value.selectionProbability) || value.selectionProbability > 1)
			add(
				issues,
				`${path}.selectionProbability`,
				'invalid-selection-probability',
				'Probability must be in (0, 1].',
			);
		return;
	}
	if (value.kind === 'complete-stratified-bundle') {
		if (!Array.isArray(value.strata) || value.strata.length === 0) {
			add(issues, `${path}.strata`, 'missing-strata', 'Stratified bundle requires strata.');
			return;
		}
		const seen = new Set<string>();
		value.strata.forEach((raw, idx) => {
			const base = `${path}.strata[${idx}]`;
			if (!isPlainObject(raw)) {
				add(issues, base, 'invalid-stratum', 'Stratum must be a plain object.');
				return;
			}
			if (!isNonEmptyString(raw.stratumId))
				add(issues, `${base}.stratumId`, 'invalid-stratum-id', 'stratumId is required.');
			else if (seen.has(raw.stratumId))
				add(issues, `${base}.stratumId`, 'duplicate-stratum-id', 'Stratum ids must be unique.');
			else seen.add(raw.stratumId);
			if (!isPositiveInteger(raw.sampleCount))
				add(
					issues,
					`${base}.sampleCount`,
					'invalid-sample-count',
					'sampleCount must be positive integer.',
				);
			if (!isPositiveFinite(raw.selectionProbability) || raw.selectionProbability > 1)
				add(
					issues,
					`${base}.selectionProbability`,
					'invalid-selection-probability',
					'Probability must be in (0, 1].',
				);
		});
		return;
	}
	add(issues, `${path}.kind`, 'unknown-normalization-law', 'Unknown spectral normalization law.');
}

export function validateSinkPayload(
	value: unknown,
	path: string,
	issues: ValidationIssue[],
	isPlain: PlainObjectTest = isPlainObject,
): void {
	if (!isPlain(value)) {
		add(issues, path, 'missing-sink-payload', 'Sink payload is required.');
		return;
	}
	if (value.kind === 'rgb-control') {
		if (value.workingBasis !== 'linear-rec709')
			add(
				issues,
				`${path}.workingBasis`,
				'unsupported-working-basis',
				'RGB control uses linear-rec709.',
			);
		if (!isRgb(value.linearRgb) || value.linearRgb.some((entry) => entry < 0))
			add(
				issues,
				`${path}.linearRgb`,
				'invalid-linear-rgb',
				'linearRgb must be a finite nonnegative triple.',
			);
		if (value.power !== undefined) {
			if (!isPlainObject(value.power)) {
				add(
					issues,
					`${path}.power`,
					'invalid-power-channel',
					'Power channel must be a plain object.',
				);
			} else {
				if (!isNonNegativeFinite(value.power.value))
					add(
						issues,
						`${path}.power.value`,
						'invalid-power-value',
						'Power value must be finite and nonnegative.',
					);
				if (
					value.power.basis !== 'calibrated-W' &&
					value.power.basis !== 'calibrated-lm' &&
					value.power.basis !== 'relative'
				)
					add(issues, `${path}.power.basis`, 'invalid-power-basis', 'Unknown power channel basis.');
			}
		}
		return;
	}
	if (value.kind === 'spectral-bundle') {
		validateSpectralBundlePayload(value, path, issues);
		return;
	}
	if (value.kind === 'spectral-contribution') {
		const start = issues.length;
		if (!isNonEmptyString(value.spectralBasisId))
			add(
				issues,
				`${path}.spectralBasisId`,
				'invalid-spectral-basis',
				'spectralBasisId is required.',
			);
		if (
			value.measureTag !== 'radiometric-extensive' &&
			value.measureTag !== 'photometric-extensive' &&
			value.measureTag !== 'relative-extensive'
		)
			add(
				issues,
				`${path}.measureTag`,
				'invalid-measure-tag',
				'measureTag must be radiometric-extensive, photometric-extensive or relative-extensive.',
			);
		if ('dualApplied' in value || 'areaNormalized' in value || 'spectralPdfApplied' in value)
			add(
				issues,
				path,
				'forbidden-legacy-normalization-flags',
				'Loose boolean normalization flags are forbidden; declare normalizationLaw instead.',
			);
		validateNormalizationLaw(value.normalizationLaw, `${path}.normalizationLaw`, issues);
		if (!Array.isArray(value.lanes) || value.lanes.length === 0) {
			add(
				issues,
				`${path}.lanes`,
				'missing-spectral-lanes',
				'Spectral contribution needs at least one lane sample.',
			);
			return;
		}
		const needsNodeKey =
			isPlainObject(value.normalizationLaw) &&
			value.normalizationLaw.kind === 'discrete-shared-quadrature';
		value.lanes.forEach((rawLane, idx) => {
			const base = `${path}.lanes[${idx}]`;
			if (!isPlainObject(rawLane)) {
				add(issues, base, 'invalid-spectral-lane', 'Lane sample must be a plain object.');
				return;
			}
			if (
				!isFiniteNumber(rawLane.wavelengthNm) ||
				rawLane.wavelengthNm < G4_SPECTRAL_MIN_NM ||
				rawLane.wavelengthNm > G4_SPECTRAL_MAX_NM
			)
				add(
					issues,
					`${base}.wavelengthNm`,
					'invalid-wavelength',
					'Lane wavelength must lie in 380–780 nm.',
				);
			if (rawLane.stratumId !== undefined && !isNonEmptyString(rawLane.stratumId))
				add(
					issues,
					`${base}.stratumId`,
					'invalid-stratum-id',
					'stratumId must be nonempty when given.',
				);
			if (needsNodeKey && !isNonEmptyString(rawLane.nodeKey))
				add(
					issues,
					`${base}.nodeKey`,
					'missing-node-key',
					'Discrete quadrature lane requires nodeKey.',
				);
			else if (rawLane.nodeKey !== undefined && !isNonEmptyString(rawLane.nodeKey))
				add(issues, `${base}.nodeKey`, 'invalid-node-key', 'nodeKey must be nonempty when given.');
			if (!isNonNegativeInteger(rawLane.lane))
				add(
					issues,
					`${base}.lane`,
					'invalid-lane',
					'Lane index must be a nonnegative safe integer.',
				);
			if (
				!Array.isArray(rawLane.splitAncestry) ||
				!rawLane.splitAncestry.every(isNonNegativeInteger)
			)
				add(
					issues,
					`${base}.splitAncestry`,
					'invalid-split-ancestry',
					'Split ancestry must be nonnegative integers.',
				);
			if (!isNonNegativeFinite(rawLane.conditionalIntegrand))
				add(
					issues,
					`${base}.conditionalIntegrand`,
					'missing-conditional-integrand',
					'Every normalized lane must retain its nonnegative finite conditionalIntegrand.',
				);
			if (!isNonNegativeFinite(rawLane.extensiveWeight))
				add(
					issues,
					`${base}.extensiveWeight`,
					'invalid-extensive-weight',
					'extensiveWeight must be finite and nonnegative.',
				);
		});
		if (issues.length === start)
			validateLawLaneCorrespondence(
				value.normalizationLaw as SpectralNormalizationLaw,
				value.lanes as SpectralLaneSample[],
				path,
				issues,
			);
		return;
	}
	if (value.kind === 'no-deposit') {
		if (!NO_DEPOSIT_OUTCOMES.includes(value.outcome as NoDepositOutcome))
			add(issues, `${path}.outcome`, 'unknown-no-deposit-outcome', 'Unknown no-deposit outcome.');
		if (value.diagnostic !== undefined && !isNonEmptyString(value.diagnostic))
			add(
				issues,
				`${path}.diagnostic`,
				'invalid-diagnostic',
				'diagnostic must be nonempty when provided.',
			);
		if (value.outcome === 'truncated' || value.outcome === 'unresolved') {
			if (!isNonNegativeFinite(value.omittedMassBound))
				add(
					issues,
					`${path}.omittedMassBound`,
					'missing-omitted-mass-bound',
					'Truncated/unresolved requires omittedMassBound.',
				);
		} else if (
			value.omittedMassBound !== undefined &&
			!isNonNegativeFinite(value.omittedMassBound)
		) {
			add(
				issues,
				`${path}.omittedMassBound`,
				'invalid-omitted-mass-bound',
				'omittedMassBound must be finite and nonnegative.',
			);
		}
		return;
	}
	add(
		issues,
		`${path}.kind`,
		'unknown-sink-payload-kind',
		'Sink payload must be rgb-control, spectral-contribution or no-deposit.',
	);
}

export type IncidentObservationBase = {
	readonly eventId: string;
	readonly historyId: string;
	readonly payload: SinkPayload;
	readonly domainKey?: string;
	readonly incomingDirection?: Vec3;
};
