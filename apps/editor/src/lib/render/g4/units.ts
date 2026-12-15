/**
 * G4 · units, spectral models, gain recombination and linear channel basis.
 *
 * A relative World retains its declared unit throughout. A calibrated run
 * declares explicit conversion to watts or lumens. Watts are never inferred
 * by summing RGB channels. The wavelength interval is pinned to G3's
 * `transport/spectrum.ts` so there is one spectral domain authority.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import {
	G4_SPECTRAL_VERSION,
	G4_UNITS_VERSION,
	assertValid,
	encodeCanonicalTuple,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPlainObject,
	isPositiveFinite,
	isPositiveInteger,
	resultOf,
	type G4SpectralVersion,
	type G4UnitsVersion,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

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

export const BASIS_CHANNEL_KINDS = [
	'linear-rgb',
	'power',
	'signed-dual',
	'spectral-coefficient',
] as const;

export type BasisChannelKind = (typeof BASIS_CHANNEL_KINDS)[number];

export type BasisChannel = {
	readonly id: string;
	readonly kind: BasisChannelKind;
	readonly signed: boolean;
	readonly unit: string;
	/** Optional wavelength or linear-functional label for spectral/dual coordinates. */
	readonly label?: string;
};

/**
 * Versioned linear observation basis.
 *
 * RGB plus independent power is 4 scalar channels (`3 linear-rgb + 1 power`);
 * signed dual channels allow negative coordinates via known linear maps; a
 * missing power channel cannot answer a power query.
 */
export type BasisLayout = {
	readonly layoutVersion: 1;
	readonly dimension: number;
	readonly channels: readonly BasisChannel[];
};

function checkSpectralModel(model: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(model)) {
		issues.push(issue(path, 'missing-spectral-model', 'A spectral model is required.'));
		return;
	}
	if (model.modelVersion !== G4_SPECTRAL_VERSION)
		issues.push(
			issue(
				`${path}.modelVersion`,
				'unsupported-spectral-model-version',
				'Unsupported spectral model version.',
			),
		);
	if (model.kind === 'rgb') {
		if (model.space !== 'linear-rec709')
			issues.push(
				issue(`${path}.space`, 'unsupported-rgb-space', 'RGB transport is linear Rec.709.'),
			);
		return;
	}
	if (model.kind === 'monochromatic') {
		if (
			!isFiniteNumber(model.wavelengthNm) ||
			model.wavelengthNm < LAMBDA_MIN_NM ||
			model.wavelengthNm > LAMBDA_MAX_NM
		)
			issues.push(
				issue(
					`${path}.wavelengthNm`,
					'wavelength-out-of-range',
					'Wavelength lies outside the pinned 380–780 nm interval.',
				),
			);
		return;
	}
	if (model.kind === 'coupled-spectral') {
		if (model.observer !== 'cie-1931-2deg')
			issues.push(
				issue(
					`${path}.observer`,
					'unsupported-observer',
					'Coupled spectral transport uses the pinned CIE 1931 2° observer.',
				),
			);
		if (model.basisVersion !== 1)
			issues.push(
				issue(
					`${path}.basisVersion`,
					'unsupported-basis-version',
					'Unsupported spectral basis version.',
				),
			);
		if (model.minNm !== LAMBDA_MIN_NM || model.maxNm !== LAMBDA_MAX_NM)
			issues.push(
				issue(
					`${path}.minNm`,
					'spectral-range-mismatch',
					'Coupled spectral transport uses 380–780 nm.',
				),
			);
		if (model.quadrature !== 'coupled-lanes' && model.quadrature !== 'shared-nodes')
			issues.push(
				issue(
					`${path}.quadrature`,
					'unsupported-quadrature',
					'Quadrature must be coupled-lanes or shared-nodes.',
				),
			);
		return;
	}
	issues.push(issue(`${path}.kind`, 'unknown-spectral-model', 'Unknown spectral model kind.'));
}

export function validateSpectralModel(model: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	checkSpectralModel(model, path, issues);
	return issues;
}

export function validateSourceUnits(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-source-units', 'Source units are required.'));
		return issues;
	}
	checkSpectralModel(value.spectral, `${path}.spectral`, issues);
	if (value.kind === 'relative') {
		if (value.powerUnit !== 'relative')
			issues.push(
				issue(
					`${path}.powerUnit`,
					'relative-unit-mismatch',
					'A relative source declares relative power.',
				),
			);
		if (!isFiniteNumber(value.exponent))
			issues.push(
				issue(`${path}.exponent`, 'invalid-exponent', 'Relative exponent must be finite.'),
			);
		return issues;
	}
	if (value.kind === 'radiometric') {
		if (value.powerUnit !== 'W')
			issues.push(
				issue(
					`${path}.powerUnit`,
					'radiometric-unit-mismatch',
					'A radiometric source declares watts.',
				),
			);
		if (!isPositiveFinite(value.spectrumScale))
			issues.push(
				issue(
					`${path}.spectrumScale`,
					'invalid-spectrum-scale',
					'Spectrum scale must be positive and finite.',
				),
			);
		if (!isPositiveFinite(value.powerConversion))
			issues.push(
				issue(
					`${path}.powerConversion`,
					'invalid-power-conversion',
					'Power conversion must be positive and finite.',
				),
			);
		return issues;
	}
	if (value.kind === 'photometric') {
		if (value.powerUnit !== 'lm')
			issues.push(
				issue(
					`${path}.powerUnit`,
					'photometric-unit-mismatch',
					'A photometric source declares lumens.',
				),
			);
		if (value.observer !== 'cie-1931-2deg')
			issues.push(
				issue(
					`${path}.observer`,
					'missing-photometric-observer',
					'A photometric source needs an explicit observer.',
				),
			);
		if (!isPositiveFinite(value.efficacyLmPerW))
			issues.push(
				issue(
					`${path}.efficacyLmPerW`,
					'invalid-efficacy',
					'Efficacy must be positive and finite.',
				),
			);
		if (!isPositiveFinite(value.spectrumScale))
			issues.push(
				issue(
					`${path}.spectrumScale`,
					'invalid-spectrum-scale',
					'Spectrum scale must be positive and finite.',
				),
			);
		if (!isPositiveFinite(value.powerConversion))
			issues.push(
				issue(
					`${path}.powerConversion`,
					'invalid-power-conversion',
					'Power conversion must be positive and finite.',
				),
			);
		return issues;
	}
	issues.push(issue(`${path}.kind`, 'unknown-source-unit-kind', 'Unknown source unit kind.'));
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
		issues.push(issue(path, 'missing-field-units', 'Field units are required.'));
		return issues;
	}
	if (value.unitsVersion !== G4_UNITS_VERSION)
		issues.push(
			issue(
				`${path}.unitsVersion`,
				'unsupported-units-version',
				'Unsupported units contract version.',
			),
		);
	if (!['power', 'incident-density', 'radiance', 'exitance'].includes(String(value.measure)))
		issues.push(issue(`${path}.measure`, 'unknown-field-measure', 'Unknown field measure.'));
	for (const problem of validateSourceUnits(value.source, `${path}.source`)) issues.push(problem);
	if (!isNonEmptyString(value.unit)) {
		issues.push(issue(`${path}.unit`, 'missing-unit-symbol', 'Field unit symbol is required.'));
	} else {
		const expected = expectedUnitSymbol(
			value.measure as FieldMeasure,
			isPlainObject(value.source) ? value.source.powerUnit : undefined,
		);
		if (expected !== null && value.unit !== expected)
			issues.push(
				issue(
					`${path}.unit`,
					'unit-symbol-mismatch',
					`Expected ${expected} for this measure and source scale.`,
				),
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
			a.powerConversion === b.powerConversion
		);
	if (a.kind === 'radiometric' && b.kind === 'radiometric')
		return a.powerConversion === b.powerConversion;
	return false;
}

export type GainResolution =
	| { readonly state: 'active'; readonly factor: number }
	| { readonly state: 'hidden'; readonly factor: 0 };

export function resolveGain(gain: number, baseGain: number): ValidationResult<GainResolution> {
	const issues: ValidationIssue[] = [];
	if (!isFiniteNumber(gain) || gain < 0)
		issues.push(issue('$.gain', 'invalid-gain', 'Gain must be finite and nonnegative.'));
	if (!isPositiveFinite(baseGain))
		issues.push(issue('$.baseGain', 'invalid-base-gain', 'Base gain must be positive and finite.'));
	if (issues.length) return { ok: false, issues };
	return {
		ok: true,
		value:
			gain === 0 ? { state: 'hidden', factor: 0 } : { state: 'active', factor: gain / baseGain },
	};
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
		issues.push(
			issue(
				'$.baseValue',
				'invalid-base-value',
				options.allowSigned
					? 'Base value must be finite.'
					: 'Base value must be finite and nonnegative.',
			),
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

export function validateBasisLayout(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-basis-layout', 'A versioned basis layout is required.'));
		return issues;
	}
	if (value.layoutVersion !== 1)
		issues.push(
			issue(
				`${path}.layoutVersion`,
				'unsupported-layout-version',
				'Unsupported basis layout version.',
			),
		);
	if (!isPositiveInteger(value.dimension))
		issues.push(
			issue(
				`${path}.dimension`,
				'invalid-basis-dimension',
				'Basis dimension must be a positive safe integer.',
			),
		);
	const channels = value.channels;
	if (!Array.isArray(channels) || channels.length === 0) {
		issues.push(
			issue(`${path}.channels`, 'missing-basis-channels', 'Basis layout needs scalar channels.'),
		);
		return issues;
	}
	if (isPositiveInteger(value.dimension) && channels.length !== value.dimension)
		issues.push(
			issue(
				`${path}.dimension`,
				'basis-dimension-mismatch',
				'Basis dimension must equal the number of scalar channels.',
			),
		);
	const ids = new Set<string>();
	let rgbCount = 0;
	let powerCount = 0;
	channels.forEach((raw, index) => {
		const base = `${path}.channels[${index}]`;
		if (!isPlainObject(raw)) {
			issues.push(issue(base, 'invalid-basis-channel', 'A basis channel must be a plain object.'));
			return;
		}
		if (!isNonEmptyString(raw.id))
			issues.push(issue(`${base}.id`, 'invalid-basis-channel-id', 'Basis channel id is required.'));
		else if (ids.has(raw.id))
			issues.push(
				issue(`${base}.id`, 'duplicate-basis-channel', 'Basis channel ids must be unique.'),
			);
		else ids.add(raw.id);
		if (!BASIS_CHANNEL_KINDS.includes(raw.kind as BasisChannelKind)) {
			issues.push(issue(`${base}.kind`, 'unknown-channel-kind', 'Unknown basis channel kind.'));
		} else {
			if (raw.kind === 'linear-rgb') rgbCount += 1;
			if (raw.kind === 'power') powerCount += 1;
		}
		if (typeof raw.signed !== 'boolean') {
			issues.push(
				issue(
					`${base}.signed`,
					'invalid-channel-signedness',
					'Channel signedness must be boolean.',
				),
			);
		} else if (raw.kind === 'signed-dual' && raw.signed !== true) {
			issues.push(
				issue(`${base}.signed`, 'dual-channel-not-signed', 'Signed-dual channels must allow sign.'),
			);
		} else if (raw.kind !== 'signed-dual' && raw.signed === true) {
			issues.push(
				issue(
					`${base}.signed`,
					'nondual-channel-signed',
					'Only signed-dual channels may allow sign; linear RGB, power and spectral coordinates are nonnegative.',
				),
			);
		}
		if (!isNonEmptyString(raw.unit))
			issues.push(issue(`${base}.unit`, 'missing-channel-unit', 'Basis channel unit is required.'));
		if (raw.label !== undefined && !isNonEmptyString(raw.label))
			issues.push(
				issue(
					`${base}.label`,
					'invalid-channel-label',
					'Optional label must be a nonempty string.',
				),
			);
	});
	if (rgbCount > 0 && rgbCount !== 3)
		issues.push(
			issue(
				`${path}.channels`,
				'incomplete-rgb-triple',
				'Linear RGB channels must appear as a complete three-channel triple.',
			),
		);
	if (powerCount > 1)
		issues.push(
			issue(
				`${path}.channels`,
				'duplicate-power-channel',
				'At most one scalar power channel may be declared in a basis layout.',
			),
		);
	return issues;
}

export function readBasisLayout(value: unknown, path = '$'): ValidationResult<BasisLayout> {
	return resultOf<BasisLayout>(validateBasisLayout(value, path), value);
}

export function createBasisLayout(value: BasisLayout): BasisLayout {
	return freezeContract(assertValid('BasisLayout', readBasisLayout(value)));
}

export function basisLayoutKey(layout: BasisLayout): string {
	return encodeCanonicalTuple(['g4-basis-layout/v1', layout]);
}

export function basisHasPowerChannel(layout: BasisLayout): boolean {
	return layout.channels.some((channel) => channel.kind === 'power');
}
