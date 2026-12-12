/**
 * Pinned spectral data for the E1 atmosphere, version `e1-spectral-data/1`.
 *
 * Every table here is a fixed constant with its provenance, units, valid
 * range and licence recorded. Nothing is fetched or generated from an
 * external source at runtime.
 *
 * - **Colour matching.** CIE 1931 2° observer approximated by the multi-lobe
 *   Gaussian fit of Wyman, Sloan & Shirley, “Simple Analytic Approximations to
 *   the CIE XYZ Color Matching Functions”, JCGT 2(2), 2013. Formulas only; no
 *   tabulated CIE dataset ships. The photopic luminous efficiency is ȳ. Valid
 *   360–830 nm. The fit's own residual against the CIE table is the dominant
 *   colour-matching error and is reported with the E1 evidence.
 * - **Molecular scattering.** The λ⁻⁴ law already pinned by LF4's Hillaire /
 *   Bruneton Earth table: `1.24062e-6 · λ_µm⁻⁴` m⁻¹ at sea level, which
 *   reproduces the table's 680/550/440 nm values exactly.
 * - **Ozone absorption cross-section.** 10 nm bins, 360–830 nm, m²/molecule,
 *   as distributed in Eric Bruneton's “Precomputed Atmospheric Scattering”
 *   reference (BSD-3-Clause, © 2017 Eric Bruneton): bin means of the IUP Bremen
 *   cross-sections at 233 K (Gorshelev et al. 2014; Serdyuchenko et al. 2014,
 *   AMT 7). LF4's admitted ozone RGB coefficients are this table's
 *   680/550/440 nm values times the 300 DU peak density; E1 ships the same
 *   source's full list. Linear interpolation. Pinned provenance, licence
 *   notice and citations: `assets-source/licenses/data-ozone-cross-section.md`.
 * - **Solar spectrum.** A 5772 K Planck shape, the spectral form of LF4's
 *   admitted 5772 K Planckian solar chroma. It omits Fraunhofer structure and
 *   the measured UV/blue deficit; a measured top-of-atmosphere table would need
 *   data admission. The Moon uses the same shape (neutral lunar albedo, LF4).
 * - **XYZ → linear Rec.709/sRGB** (IEC 61966-2-1, D65), applied once.
 */

export const SPECTRAL_DATA_VERSION = 'e1-spectral-data/1';

export const SPECTRUM_MIN_NM = 360;
export const SPECTRUM_MAX_NM = 830;
/** Lumens per watt at the photopic peak. */
export const LUMINOUS_EFFICACY = 683;

/** Molecular scattering at sea level, m⁻¹ µm⁴ (LF4's Hillaire/Bruneton table). */
export const RAYLEIGH_SEA_LEVEL_COEFFICIENT = 1.24062e-6;
/** The admitted table's Rayleigh scale height; a different scale height keeps the column. */
export const REFERENCE_RAYLEIGH_SCALE_HEIGHT_METERS = 8_000;

/** Molecules per m² in one Dobson unit. */
export const DOBSON_UNIT_PER_SQUARE_METER = 2.6867e20;
export const OZONE_PEAK_ALTITUDE_METERS = 25_000;
export const OZONE_HALF_WIDTH_METERS = 15_000;

const OZONE_CROSS_SECTION_SQUARE_METERS = [
	1.18e-27, 2.182e-28, 2.818e-28, 6.636e-28, 1.527e-27, 2.763e-27, 5.52e-27, 8.451e-27, 1.582e-26,
	2.316e-26, 3.669e-26, 4.924e-26, 7.752e-26, 9.016e-26, 1.48e-25, 1.602e-25, 2.139e-25, 2.755e-25,
	3.091e-25, 3.5e-25, 4.266e-25, 4.672e-25, 4.398e-25, 4.701e-25, 5.019e-25, 4.305e-25, 3.74e-25,
	3.215e-25, 2.662e-25, 2.238e-25, 1.852e-25, 1.473e-25, 1.209e-25, 9.423e-26, 7.455e-26, 6.566e-26,
	5.105e-26, 4.15e-26, 4.228e-26, 3.237e-26, 2.451e-26, 2.801e-26, 2.534e-26, 1.624e-26, 1.465e-26,
	2.078e-26, 1.383e-26, 7.105e-27,
] as const;

function assertWavelength(lambda: number): void {
	if (!Number.isFinite(lambda) || lambda < SPECTRUM_MIN_NM || lambda > SPECTRUM_MAX_NM) {
		throw new RangeError(`wavelength must be within [${SPECTRUM_MIN_NM}, ${SPECTRUM_MAX_NM}] nm`);
	}
}

/** Ozone absorption cross-section, m²/molecule, linear between the 10 nm knots. */
export function ozoneCrossSection(lambda: number): number {
	assertWavelength(lambda);
	const position = (lambda - SPECTRUM_MIN_NM) / 10;
	const index = Math.min(OZONE_CROSS_SECTION_SQUARE_METERS.length - 2, Math.floor(position));
	const t = position - index;
	const a = OZONE_CROSS_SECTION_SQUARE_METERS[index]!;
	const b = OZONE_CROSS_SECTION_SQUARE_METERS[index + 1]!;
	return a + (b - a) * t;
}

/** Sea-level molecular scattering for the admitted λ⁻⁴ law, m⁻¹. */
export function rayleighSeaLevel(lambda: number): number {
	assertWavelength(lambda);
	const micrometres = lambda / 1000;
	return RAYLEIGH_SEA_LEVEL_COEFFICIENT / micrometres ** 4;
}

function lobe(lambda: number, mean: number, below: number, above: number): number {
	const t = (lambda - mean) / (lambda < mean ? below : above);
	return Math.exp(-0.5 * t * t);
}

/** CIE 1931 2° colour-matching functions (Wyman–Sloan–Shirley multi-lobe fit). */
export function colourMatching(lambda: number): readonly [number, number, number] {
	return [
		1.056 * lobe(lambda, 599.8, 37.9, 31.0) +
			0.362 * lobe(lambda, 442.0, 16.0, 26.7) -
			0.065 * lobe(lambda, 501.1, 20.4, 26.2),
		0.821 * lobe(lambda, 568.8, 46.9, 40.5) + 0.286 * lobe(lambda, 530.9, 16.3, 31.1),
		1.217 * lobe(lambda, 437.0, 11.8, 36.0) + 0.681 * lobe(lambda, 459.0, 26.0, 13.8),
	];
}

const PLANCK_C2_NM_K = 1.438776877e7;

/** Relative Planck spectral radiance at `temperatureK`; the scale is arbitrary. */
export function planckShape(lambda: number, temperatureK: number): number {
	const x = PLANCK_C2_NM_K / (lambda * temperatureK);
	const scaled = lambda / 500;
	return 1 / (scaled ** 5 * Math.expm1(x));
}

export const SOLAR_TEMPERATURE_K = 5_772;

/** XYZ → linear Rec.709 (sRGB primaries, D65), IEC 61966-2-1. */
export const XYZ_TO_LINEAR_RGB = [
	[3.2404542, -1.5371385, -0.4985314],
	[-0.969266, 1.8760108, 0.041556],
	[0.0556434, -0.2040259, 1.0572252],
] as const;
