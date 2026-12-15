/**
 * G4 · units, spectral modes and gain scaling.
 *
 * A relative World keeps its declared source unit. A calibrated spectral run
 * records the conversion between the primary spectrum scale and physical
 * power. Watts are never inferred from working RGB, a lumen label or a sum of
 * coefficients; a photometric source declares its observer and efficacy or
 * remains relative.
 *
 * The wavelength interval is G3's pinned model
 * (`transport/spectrum.ts`), not a second spectral authority.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import {
	G4_SPECTRAL_VERSION,
	G4_UNITS_VERSION,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPositiveFinite,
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
			/** Multiplier from the primary spectral shape to physical W/nm. */
			readonly spectrumScale: number;
			/** Explicit conversion between the primary power score and watts. */
			readonly powerConversion: number;
			readonly spectral: SpectralModel;
	  }
	| {
			readonly kind: 'photometric';
			readonly powerUnit: 'lm';
			readonly observer: 'cie-1931-2deg';
			/** Luminous efficacy used for the explicit conversion, lm/W. */
			readonly efficacyLmPerW: number;
			readonly spectrumScale: number;
			readonly powerConversion: number;
			readonly spectral: SpectralModel;
	  }
	| {
			readonly kind: 'relative';
			readonly powerUnit: 'relative';
			/** Declared scale exponent; the World stays relative throughout. */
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

function checkSpectralModel(model: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof model !== 'object' || model === null) {
		issues.push(issue(path, 'missing-spectral-model', 'A spectral model is required.'));
		return;
	}
	const m = model as Record<string, unknown>;
	if (m.modelVersion !== G4_SPECTRAL_VERSION)
		issues.push(
			issue(
				`${path}.modelVersion`,
				'unsupported-spectral-model-version',
				'Unsupported spectral model version.',
			),
		);
	if (m.kind === 'rgb') {
		if (m.space !== 'linear-rec709')
			issues.push(
				issue(`${path}.space`, 'unsupported-rgb-space', 'RGB transport is linear Rec.709.'),
			);
		return;
	}
	if (m.kind === 'monochromatic') {
		if (
			!isFiniteNumber(m.wavelengthNm) ||
			m.wavelengthNm < LAMBDA_MIN_NM ||
			m.wavelengthNm > LAMBDA_MAX_NM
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
	if (m.kind === 'coupled-spectral') {
		if (m.observer !== 'cie-1931-2deg')
			issues.push(
				issue(
					`${path}.observer`,
					'unsupported-observer',
					'Coupled spectral transport uses the pinned CIE 1931 2° observer.',
				),
			);
		if (m.basisVersion !== 1)
			issues.push(
				issue(
					`${path}.basisVersion`,
					'unsupported-basis-version',
					'Unsupported spectral basis version.',
				),
			);
		if (m.minNm !== LAMBDA_MIN_NM || m.maxNm !== LAMBDA_MAX_NM)
			issues.push(
				issue(
					`${path}.minNm`,
					'spectral-range-mismatch',
					'Coupled spectral transport uses 380–780 nm.',
				),
			);
		if (m.quadrature !== 'coupled-lanes' && m.quadrature !== 'shared-nodes')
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
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-source-units', 'Source units are required.'));
		return issues;
	}
	const units = value as Record<string, unknown>;
	checkSpectralModel(units.spectral, `${path}.spectral`, issues);
	if (units.kind === 'relative') {
		if (units.powerUnit !== 'relative')
			issues.push(
				issue(
					`${path}.powerUnit`,
					'relative-unit-mismatch',
					'A relative source declares relative power.',
				),
			);
		if (!isFiniteNumber(units.exponent))
			issues.push(
				issue(`${path}.exponent`, 'invalid-exponent', 'Relative exponent must be finite.'),
			);
		return issues;
	}
	if (units.kind === 'radiometric') {
		if (units.powerUnit !== 'W')
			issues.push(
				issue(
					`${path}.powerUnit`,
					'radiometric-unit-mismatch',
					'A radiometric source declares watts.',
				),
			);
		if (!isPositiveFinite(units.spectrumScale))
			issues.push(
				issue(
					`${path}.spectrumScale`,
					'invalid-spectrum-scale',
					'Spectrum scale must be positive and finite.',
				),
			);
		if (!isPositiveFinite(units.powerConversion))
			issues.push(
				issue(
					`${path}.powerConversion`,
					'invalid-power-conversion',
					'Power conversion must be positive and finite.',
				),
			);
		return issues;
	}
	if (units.kind === 'photometric') {
		if (units.powerUnit !== 'lm')
			issues.push(
				issue(
					`${path}.powerUnit`,
					'photometric-unit-mismatch',
					'A photometric source declares lumens.',
				),
			);
		if (units.observer !== 'cie-1931-2deg')
			issues.push(
				issue(
					`${path}.observer`,
					'missing-photometric-observer',
					'A photometric source needs an explicit observer.',
				),
			);
		if (!isPositiveFinite(units.efficacyLmPerW))
			issues.push(
				issue(
					`${path}.efficacyLmPerW`,
					'invalid-efficacy',
					'Efficacy must be positive and finite.',
				),
			);
		if (!isPositiveFinite(units.spectrumScale))
			issues.push(
				issue(
					`${path}.spectrumScale`,
					'invalid-spectrum-scale',
					'Spectrum scale must be positive and finite.',
				),
			);
		if (!isPositiveFinite(units.powerConversion))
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

export function sameSpectralModel(a: SpectralModel, b: SpectralModel): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

export function validateFieldUnits(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-field-units', 'Field units are required.'));
		return issues;
	}
	const units = value as Record<string, unknown>;
	if (units.unitsVersion !== G4_UNITS_VERSION)
		issues.push(
			issue(
				`${path}.unitsVersion`,
				'unsupported-units-version',
				'Unsupported units contract version.',
			),
		);
	if (!['power', 'incident-density', 'radiance', 'exitance'].includes(String(units.measure)))
		issues.push(issue(`${path}.measure`, 'unknown-field-measure', 'Unknown field measure.'));
	for (const problem of validateSourceUnits(units.source, `${path}.source`)) issues.push(problem);
	if (!isNonEmptyString(units.unit)) {
		issues.push(issue(`${path}.unit`, 'missing-unit-symbol', 'Field unit symbol is required.'));
	} else {
		const expected = expectedUnitSymbol(
			units.measure as FieldMeasure,
			(units.source as Record<string, unknown> | undefined)?.powerUnit,
		);
		if (expected !== null && units.unit !== expected)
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
		const base = powerUnit;
		if (measure === 'power') return base;
		if (measure === 'incident-density' || measure === 'exitance') return `${base}/m2`;
		if (measure === 'radiance') return `${base}/(m2*sr)`;
	}
	return null;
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

/** Whether two source scales can share one linear field without conversion. */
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

/**
 * Resolve a source gain edit against its frozen base gain. A hidden positive
 * channel re-enables without tracing; a never-positive channel has no retained
 * kernel and must emit a fresh stratum (`0 * ratio` is not a usable channel).
 */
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

/**
 * Recombine a frozen base flux with an edited gain. Apply the factor to the
 * frozen base contribution, never to a previously composed current-gain
 * result (which would duplicate the gain edit).
 */
export function applyGain(
	baseValue: number,
	gain: number,
	baseGain: number,
): ValidationResult<number> {
	const issues: ValidationIssue[] = [];
	if (!isNonNegativeFinite(baseValue))
		issues.push(
			issue('$.baseValue', 'invalid-base-value', 'Base value must be finite and nonnegative.'),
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
