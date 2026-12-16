/**
 * G4 · units, spectral models, qualified unit conversion and gain recombination.
 *
 * A relative World retains its declared unit throughout. A calibrated run
 * declares explicit conversion to watts or lumens. Watts are never inferred
 * by summing RGB channels. Incompatible physical units are rejected unless an
 * explicitly qualified conversion binds observer, efficacy and spectrum. The
 * wavelength interval is pinned to G3's `transport/spectrum.ts`.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import {
	BASIS_CHANNEL_KINDS,
	basisHasPowerChannel,
	basisLayoutKey,
	createBasisLayout,
	readBasisLayout,
	validateBasisLayout,
	validateBasisUnitsCompatibility,
	type BasisChannel,
	type BasisChannelKind,
	type BasisLayout,
} from './basis-layout';
import {
	G4_SPECTRAL_VERSION,
	G4_UNITS_VERSION,
	encodeCanonicalTuple,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPlainObject,
	isPositiveFinite,
	resultOf,
	type G4SpectralVersion,
	type G4UnitsVersion,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export {
	BASIS_CHANNEL_KINDS,
	basisHasPowerChannel,
	basisLayoutKey,
	createBasisLayout,
	readBasisLayout,
	validateBasisLayout,
	validateBasisUnitsCompatibility,
	type BasisChannel,
	type BasisChannelKind,
	type BasisLayout,
};

export const G4_SPECTRAL_MIN_NM = LAMBDA_MIN_NM;
export const G4_SPECTRAL_MAX_NM = LAMBDA_MAX_NM;

export type SpectralModel =
	| {
			readonly kind: 'rgb';
			readonly space: 'linear-rec709';
			readonly modelVersion: G4SpectralVersion;
	  }
	| {
			readonly kind: 'monochromatic';
			readonly wavelengthNm: number;
			readonly modelVersion: G4SpectralVersion;
	  }
	| {
			readonly kind: 'coupled-spectral';
			readonly observer: 'cie-1931-2deg';
			readonly basisVersion: 1;
			readonly minNm: 380;
			readonly maxNm: 780;
			readonly quadrature: 'coupled-lanes' | 'shared-nodes';
			readonly modelVersion: G4SpectralVersion;
	  };

/** Physical or relative scale of a source channel. Powers are never inferred. */
export type SourceUnits =
	| {
			readonly kind: 'radiometric';
			readonly powerUnit: 'W';
			readonly spectrumScale: number;
			readonly powerConversion: number;
			readonly spectral: SpectralModel;
	  }
	| {
			readonly kind: 'photometric';
			readonly powerUnit: 'lm';
			readonly observer: 'cie-1931-2deg';
			readonly efficacyLmPerW: number;
			readonly spectrumScale: number;
			readonly powerConversion: number;
			readonly spectral: SpectralModel;
	  }
	| {
			readonly kind: 'relative';
			readonly powerUnit: 'relative';
			readonly exponent: number;
			readonly spectral: SpectralModel;
	  };

export type PowerUnitSymbol = 'W' | 'lm' | 'relative';
export type FieldMeasure = 'power' | 'incident-density' | 'radiance' | 'exitance';
export type FieldUnitSymbol =
	| 'W'
	| 'W/m2'
	| 'W/(m2*sr)'
	| 'lm'
	| 'lm/m2'
	| 'lm/(m2*sr)'
	| 'relative'
	| 'relative/m2'
	| 'relative/(m2*sr)';

export type FieldUnits = {
	readonly unitsVersion: G4UnitsVersion;
	readonly measure: FieldMeasure;
	readonly unit: FieldUnitSymbol;
	readonly source: SourceUnits;
};

/** Explicitly qualified calibrated conversion between W and lm for one spectrum. */
export type QualifiedUnitConversion = {
	readonly kind: 'radiometric-photometric';
	readonly fromUnit: 'W' | 'lm';
	readonly toUnit: 'W' | 'lm';
	readonly observer: 'cie-1931-2deg';
	readonly efficacyLmPerW: number;
	readonly spectrumKey: string;
};

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

function checkSpectralModel(model: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(model)) {
		add(issues, path, 'missing-spectral-model', 'A spectral model is required.');
		return;
	}
	if (model.modelVersion !== G4_SPECTRAL_VERSION)
		add(
			issues,
			`${path}.modelVersion`,
			'unsupported-spectral-model-version',
			'Unsupported spectral model version.',
		);
	if (model.kind === 'rgb') {
		if (model.space !== 'linear-rec709')
			add(issues, `${path}.space`, 'unsupported-rgb-space', 'RGB transport is linear Rec.709.');
		return;
	}
	if (model.kind === 'monochromatic') {
		if (
			!isFiniteNumber(model.wavelengthNm) ||
			model.wavelengthNm < LAMBDA_MIN_NM ||
			model.wavelengthNm > LAMBDA_MAX_NM
		)
			add(
				issues,
				`${path}.wavelengthNm`,
				'wavelength-out-of-range',
				'Wavelength lies outside 380–780 nm.',
			);
		return;
	}
	if (model.kind === 'coupled-spectral') {
		if (model.observer !== 'cie-1931-2deg')
			add(issues, `${path}.observer`, 'unsupported-observer', 'Coupled spectral uses CIE 1931 2°.');
		if (model.basisVersion !== 1)
			add(
				issues,
				`${path}.basisVersion`,
				'unsupported-basis-version',
				'Unsupported spectral basis version.',
			);
		if (model.minNm !== LAMBDA_MIN_NM || model.maxNm !== LAMBDA_MAX_NM)
			add(
				issues,
				`${path}.minNm`,
				'spectral-range-mismatch',
				'Coupled spectral transport uses 380–780 nm.',
			);
		if (model.quadrature !== 'coupled-lanes' && model.quadrature !== 'shared-nodes')
			add(
				issues,
				`${path}.quadrature`,
				'unsupported-quadrature',
				'Quadrature must be coupled-lanes or shared-nodes.',
			);
		return;
	}
	add(issues, `${path}.kind`, 'unknown-spectral-model', 'Unknown spectral model kind.');
}

export function validateSpectralModel(model: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	checkSpectralModel(model, path, issues);
	return issues;
}

export function validateSourceUnits(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		add(issues, path, 'missing-source-units', 'Source units are required.');
		return issues;
	}
	checkSpectralModel(value.spectral, `${path}.spectral`, issues);
	if (value.kind === 'relative') {
		if (value.powerUnit !== 'relative')
			add(
				issues,
				`${path}.powerUnit`,
				'relative-unit-mismatch',
				'A relative source declares relative power.',
			);
		if (!isFiniteNumber(value.exponent))
			add(issues, `${path}.exponent`, 'invalid-exponent', 'Relative exponent must be finite.');
		return issues;
	}
	if (value.kind === 'radiometric') {
		if (value.powerUnit !== 'W')
			add(
				issues,
				`${path}.powerUnit`,
				'radiometric-unit-mismatch',
				'A radiometric source declares watts.',
			);
		if (!isPositiveFinite(value.spectrumScale))
			add(
				issues,
				`${path}.spectrumScale`,
				'invalid-spectrum-scale',
				'Spectrum scale must be positive and finite.',
			);
		if (!isPositiveFinite(value.powerConversion))
			add(
				issues,
				`${path}.powerConversion`,
				'invalid-power-conversion',
				'Power conversion must be positive and finite.',
			);
		return issues;
	}
	if (value.kind === 'photometric') {
		if (value.powerUnit !== 'lm')
			add(
				issues,
				`${path}.powerUnit`,
				'photometric-unit-mismatch',
				'A photometric source declares lumens.',
			);
		if (value.observer !== 'cie-1931-2deg')
			add(
				issues,
				`${path}.observer`,
				'missing-photometric-observer',
				'A photometric source needs an explicit observer.',
			);
		if (!isPositiveFinite(value.efficacyLmPerW))
			add(
				issues,
				`${path}.efficacyLmPerW`,
				'invalid-efficacy',
				'Efficacy must be positive and finite.',
			);
		if (!isPositiveFinite(value.spectrumScale))
			add(
				issues,
				`${path}.spectrumScale`,
				'invalid-spectrum-scale',
				'Spectrum scale must be positive and finite.',
			);
		if (!isPositiveFinite(value.powerConversion))
			add(
				issues,
				`${path}.powerConversion`,
				'invalid-power-conversion',
				'Power conversion must be positive and finite.',
			);
		return issues;
	}
	add(issues, `${path}.kind`, 'unknown-source-unit-kind', 'Unknown source unit kind.');
	return issues;
}

export function expectedUnitSymbol(
	measure: FieldMeasure,
	powerUnit: unknown,
): FieldUnitSymbol | null {
	if (powerUnit === 'relative') {
		if (measure === 'power') return 'relative';
		if (measure === 'incident-density' || measure === 'exitance') return 'relative/m2';
		if (measure === 'radiance') return 'relative/(m2*sr)';
		return null;
	}
	if (powerUnit === 'W' || powerUnit === 'lm') {
		if (measure === 'power') return powerUnit;
		if (measure === 'incident-density' || measure === 'exitance') return `${powerUnit}/m2`;
		if (measure === 'radiance') return `${powerUnit}/(m2*sr)`;
	}
	return null;
}

export function validateFieldUnits(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		add(issues, path, 'missing-field-units', 'Field units are required.');
		return issues;
	}
	if (value.unitsVersion !== G4_UNITS_VERSION)
		add(
			issues,
			`${path}.unitsVersion`,
			'unsupported-units-version',
			'Unsupported units contract version.',
		);
	if (!['power', 'incident-density', 'radiance', 'exitance'].includes(String(value.measure)))
		add(issues, `${path}.measure`, 'unknown-field-measure', 'Unknown field measure.');
	issues.push(...validateSourceUnits(value.source, `${path}.source`));
	if (!isNonEmptyString(value.unit)) {
		add(issues, `${path}.unit`, 'missing-unit-symbol', 'Field unit symbol is required.');
	} else {
		const expected = expectedUnitSymbol(
			value.measure as FieldMeasure,
			isPlainObject(value.source) ? value.source.powerUnit : undefined,
		);
		if (expected !== null && value.unit !== expected)
			add(
				issues,
				`${path}.unit`,
				'unit-symbol-mismatch',
				`Expected ${expected} for this measure and source scale.`,
			);
	}
	return issues;
}

export function readSpectralModel(value: unknown, path = '$'): ValidationResult<SpectralModel> {
	return resultOf<SpectralModel>(validateSpectralModel(value, path), value);
}

export function readSourceUnits(value: unknown, path = '$'): ValidationResult<SourceUnits> {
	return resultOf<SourceUnits>(validateSourceUnits(value, path), value);
}

export function readFieldUnits(value: unknown, path = '$'): ValidationResult<FieldUnits> {
	return resultOf<FieldUnits>(validateFieldUnits(value, path), value);
}

export function spectralModelKey(model: SpectralModel): string {
	return encodeCanonicalTuple(['g4-spectral', model]);
}

export function sameSpectralModel(a: SpectralModel, b: SpectralModel): boolean {
	return spectralModelKey(a) === spectralModelKey(b);
}

export function sourceUnitsKey(units: SourceUnits): string {
	return encodeCanonicalTuple(['g4-source-units', units]);
}

/** Whether two source scales share one linear basis without explicit conversion. */
export function samePowerBasis(a: SourceUnits, b: SourceUnits): boolean {
	if (a.kind !== b.kind) return false;
	if (!sameSpectralModel(a.spectral, b.spectral)) return false;
	if (a.kind === 'relative' && b.kind === 'relative') return a.exponent === b.exponent;
	if (a.kind === 'photometric' && b.kind === 'photometric')
		return (
			a.observer === b.observer &&
			a.efficacyLmPerW === b.efficacyLmPerW &&
			a.spectrumScale === b.spectrumScale &&
			a.powerConversion === b.powerConversion
		);
	if (a.kind === 'radiometric' && b.kind === 'radiometric')
		return a.spectrumScale === b.spectrumScale && a.powerConversion === b.powerConversion;
	return false;
}

export function validateQualifiedUnitConversion(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		add(
			issues,
			path,
			'invalid-unit-conversion',
			'Qualified unit conversion must be a plain object.',
		);
		return issues;
	}
	if (value.kind !== 'radiometric-photometric')
		add(
			issues,
			`${path}.kind`,
			'unknown-unit-conversion',
			'Only radiometric-photometric conversion is qualified.',
		);
	if (value.fromUnit !== 'W' && value.fromUnit !== 'lm')
		add(issues, `${path}.fromUnit`, 'invalid-conversion-unit', 'fromUnit must be W or lm.');
	if (value.toUnit !== 'W' && value.toUnit !== 'lm')
		add(issues, `${path}.toUnit`, 'invalid-conversion-unit', 'toUnit must be W or lm.');
	if (value.fromUnit === value.toUnit)
		add(issues, path, 'degenerate-unit-conversion', 'fromUnit and toUnit must differ.');
	if (value.observer !== 'cie-1931-2deg')
		add(
			issues,
			`${path}.observer`,
			'unsupported-conversion-observer',
			'Observer must be cie-1931-2deg.',
		);
	if (!isPositiveFinite(value.efficacyLmPerW))
		add(
			issues,
			`${path}.efficacyLmPerW`,
			'invalid-efficacy',
			'efficacyLmPerW must be positive and finite.',
		);
	if (!isNonEmptyString(value.spectrumKey))
		add(
			issues,
			`${path}.spectrumKey`,
			'missing-conversion-spectrum',
			'Conversion must bind spectrumKey.',
		);
	return issues;
}

/**
 * Resolve exact unit conversion factor from an incident power unit to a target
 * power unit. Rejects any mismatch unless a matching QualifiedUnitConversion
 * binds observer, efficacy and spectrumKey; never converts relative <-> calibrated.
 */
export function resolveUnitConversionFactor(
	fromUnit: PowerUnitSymbol,
	toUnit: PowerUnitSymbol,
	options: {
		readonly conversion?: QualifiedUnitConversion;
		readonly expectedSpectrumKey?: string;
		readonly photometricUnits?: Extract<SourceUnits, { readonly kind: 'photometric' }>;
	} = {},
	path = '$',
): ValidationResult<number> {
	if (fromUnit === toUnit) return { ok: true, value: 1 };
	if (fromUnit === 'relative' || toUnit === 'relative')
		return {
			ok: false,
			issues: [
				issue(
					path,
					'incompatible-physical-units',
					`Cannot convert between ${fromUnit} and ${toUnit}; relative scales never mix with calibrated units.`,
				),
			],
		};
	if (!options.conversion)
		return {
			ok: false,
			issues: [
				issue(
					path,
					'incompatible-physical-units',
					`Incompatible physical units (${fromUnit} -> ${toUnit}) without an explicitly qualified conversion.`,
				),
			],
		};
	const convIssues = validateQualifiedUnitConversion(options.conversion, `${path}.unitConversion`);
	if (convIssues.length) return { ok: false, issues: convIssues };
	const conv = options.conversion;
	if (conv.fromUnit !== fromUnit || conv.toUnit !== toUnit)
		return {
			ok: false,
			issues: [
				issue(
					path,
					'unit-conversion-direction-mismatch',
					`Qualified conversion maps ${conv.fromUnit} -> ${conv.toUnit}, not ${fromUnit} -> ${toUnit}.`,
				),
			],
		};
	if (options.expectedSpectrumKey && conv.spectrumKey !== options.expectedSpectrumKey)
		return {
			ok: false,
			issues: [
				issue(
					path,
					'unit-conversion-spectrum-mismatch',
					`Qualified conversion spectrum "${conv.spectrumKey}" disagrees with source spectrum "${options.expectedSpectrumKey}".`,
				),
			],
		};
	if (
		options.photometricUnits &&
		(options.photometricUnits.observer !== conv.observer ||
			options.photometricUnits.efficacyLmPerW !== conv.efficacyLmPerW)
	)
		return {
			ok: false,
			issues: [
				issue(
					path,
					'unit-conversion-efficacy-mismatch',
					'Qualified conversion efficacy/observer disagrees with photometric source units.',
				),
			],
		};
	const factor =
		fromUnit === 'W' && toUnit === 'lm' ? conv.efficacyLmPerW : 1 / conv.efficacyLmPerW;
	if (!isPositiveFinite(factor))
		return {
			ok: false,
			issues: [
				issue(
					path,
					'non-finite-unit-conversion',
					'Unit conversion factor must stay positive and finite.',
				),
			],
		};
	return { ok: true, value: factor };
}

export type GainResolution =
	| { readonly state: 'active'; readonly factor: number }
	| { readonly state: 'hidden'; readonly factor: 0 };

export function resolveGain(gain: number, baseGain: number): ValidationResult<GainResolution> {
	const issues: ValidationIssue[] = [];
	if (!isFiniteNumber(gain) || gain < 0)
		add(issues, '$.gain', 'invalid-gain', 'Gain must be finite and nonnegative.');
	if (!isPositiveFinite(baseGain))
		add(issues, '$.baseGain', 'invalid-base-gain', 'Base gain must be positive and finite.');
	if (issues.length) return { ok: false, issues };
	if (gain === 0) return { ok: true, value: { state: 'hidden', factor: 0 } };
	const factor = gain / baseGain;
	if (!isPositiveFinite(factor))
		return {
			ok: false,
			issues: [issue('$', 'non-finite-gain-result', 'Gain ratio must stay positive and finite.')],
		};
	return { ok: true, value: { state: 'active', factor } };
}

export function applyGain(
	baseValue: number,
	gain: number,
	baseGain: number,
	options: { readonly allowSigned?: boolean } = {},
): ValidationResult<number> {
	const issues: ValidationIssue[] = [];
	const validBase = options.allowSigned
		? isFiniteNumber(baseValue)
		: isNonNegativeFinite(baseValue);
	if (!validBase)
		add(
			issues,
			'$.baseValue',
			'invalid-base-value',
			options.allowSigned
				? 'Base value must be finite.'
				: 'Base value must be finite and nonnegative.',
		);
	const resolved = resolveGain(gain, baseGain);
	if (!resolved.ok) return { ok: false, issues: [...issues, ...resolved.issues] };
	if (issues.length) return { ok: false, issues };
	const value = baseValue * resolved.value.factor;
	if (!isFiniteNumber(value))
		return {
			ok: false,
			issues: [issue('$', 'non-finite-gain-result', 'Gain recombination must stay finite.')],
		};
	return { ok: true, value };
}
