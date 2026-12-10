/**
 * LF4's bounded multiple-scattering twilight fill.
 *
 * Single scattering drops by orders of magnitude once the lower atmosphere is
 * in Earth's shadow. Measured zenith twilight (Patat & Ugolnikov 2006, ESO
 * Paranal, UBVRI, V band) does not: multiple scattering keeps the deep
 * twilight within reach of a low-dimensional table. This module supplies the
 * additive term only when the Sun is below the geometric horizon; direct
 * photometry, transmittance and the single-scattered integral are unchanged.
 *
 * The table is deliberately small and physical:
 *
 * - six one-dimensional knots in Sun depression, between −6° and −18°;
 * - one view-altitude shape, 1 at zenith and 1.5 at the horizon;
 * - one pressure-column factor from the profile's own Rayleigh scale height;
 * - one aerosol factor from the profile's own Mie coefficient.
 *
 * Calibration is the V-band polynomial in Patat & Ugolnikov (2006), Table 1
 * (`a0=11.84, a1=1.518, a2=-0.057 mag arcsec^-2`, ζ = 95…105°), converted to
 * luminance with the Vega surface-brightness zero (`1.08e5 cd/m²` at
 * 0 mag arcsec^-2) and corrected for Paranal's 2,635 m pressure column. The
 * absolute zero is not used to renormalize the single-scattered field at
 * −3°/−6°; those remain matched within a factor of two, and the table fills
 * only the deep-twilight deficit that is otherwise a factor of ten or more.
 *
 * Known limits: the fill is achromatic-shaped RGB, isotropic in azimuth, and
 * calibrated at Paranal's low-aerosol conditions; it is not a converged
 * radiative-transfer solution. It adds no night-sky emission after the Sun
 * reaches −18°.
 */
import { dot, normalize } from './math';
import type { AtmosphereProfile, Rgb, Vec3 } from './types';

/** Table knots in Sun depression below the geometric horizon, degrees. */
const DEPRESSION_KNOTS = [6, 7.5, 9, 10.5, 12, 13.5, 15, 18] as const;

/**
 * Zenith fill at sea level, cd/m². At each knot this is the residual between
 * the Paranal V-band reference and that fixture's single-scattered field,
 * divided by `exp(-2635 / 8000)` so a site's own Rayleigh column restores the
 * Paranal value and scales away from it.
 */
const ZENITH_LUMINANCE = [0, 0.0459, 0.02197, 0.00617, 0.00203, 0.000844, 0.000445, 0] as const;

/** Unit-luminance twilight tint: about 0.87/1.02/1.17 linear RGB. */
const TINT: Rgb = [0.868, 1.021, 1.175];

/** The profile's ground at mean sea level, for its own pressure column. */
const MEAN_EARTH_RADIUS_METERS = 6_360_000;
/** The clear-table Mie coefficient the profile starts from. */
const CLEAR_MIE_PER_METER = 3.996e-6;
/** The calibration's Mie multiplier: LF4's authored haze 0.15. */
const CALIBRATION_MIE_MULTIPLIER = 1.45;
/** One clear-atmosphere extraterrestrial solar normal illuminance. */
const SOLAR_NORMAL_ILLUMINANCE_AT_1_AU_LUX = 127_500;

export type MultipleScatteringOptions = {
	/** Geometric Sun altitude, degrees. Positive daylight adds nothing. */
	readonly solarAltitudeDegrees: number;
	/** Effective above-atmosphere solar normal illuminance, Rec.709 lux. */
	readonly solarNormalIlluminance: number;
};

function interpolate(depression: number): number {
	if (depression <= DEPRESSION_KNOTS[0]) return 0;
	const last = DEPRESSION_KNOTS.length - 1;
	if (depression >= DEPRESSION_KNOTS[last]) return 0;
	for (let index = 0; index < last; index += 1) {
		const a = DEPRESSION_KNOTS[index]!;
		const b = DEPRESSION_KNOTS[index + 1]!;
		if (depression > b) continue;
		const t = (depression - a) / (b - a);
		return ZENITH_LUMINANCE[index]! + (ZENITH_LUMINANCE[index + 1]! - ZENITH_LUMINANCE[index]!) * t;
	}
	return 0;
}

/**
 * Additive multiple-scattered radiance for one view direction, cd/m².
 *
 * The returned value is zero in daylight, above the geometric horizon and
 * beyond the table's deep-twilight range. It scales with the profile's
 * Rayleigh pressure column and Mie coefficient, and with the effective solar
 * flux so an Artistic Sun gain moves this fill with the rest of the sky.
 */
export function multipleScatteringRadiance(
	profile: AtmosphereProfile,
	up: Vec3,
	viewDirection: Vec3,
	options: MultipleScatteringOptions,
): Rgb {
	if (
		!Number.isFinite(options.solarAltitudeDegrees) ||
		options.solarAltitudeDegrees >= -DEPRESSION_KNOTS[0] ||
		options.solarAltitudeDegrees <= -DEPRESSION_KNOTS[DEPRESSION_KNOTS.length - 1] ||
		!Number.isFinite(options.solarNormalIlluminance) ||
		options.solarNormalIlluminance <= 0
	) {
		return [0, 0, 0];
	}
	const view = normalize(viewDirection);
	const zenithCosine = Math.max(0, dot(normalize(up), view));
	if (zenithCosine <= 0) return [0, 0, 0];
	const base = interpolate(-options.solarAltitudeDegrees);
	if (base <= 0) return [0, 0, 0];

	const elevationMeters = Math.max(0, profile.groundRadiusMeters - MEAN_EARTH_RADIUS_METERS);
	const pressureScale = Math.exp(-elevationMeters / profile.rayleighScaleHeightMeters);
	const mieScale = Math.sqrt(
		Math.max(0, profile.mieScatteringPerMeter[0]) /
			CLEAR_MIE_PER_METER /
			CALIBRATION_MIE_MULTIPLIER,
	);
	const fluxScale = options.solarNormalIlluminance / SOLAR_NORMAL_ILLUMINANCE_AT_1_AU_LUX;
	// Zenith is the calibrated value; the horizon sees a longer multiple-
	// scattered path. This is a shape, not a second absolute calibration.
	const viewShape = 1 + 0.5 * (1 - zenithCosine);
	const luminance =
		base * pressureScale * Math.max(0.2, mieScale) * Math.max(0, fluxScale) * viewShape;
	if (!(luminance > 0) || !Number.isFinite(luminance)) return [0, 0, 0];
	return [luminance * TINT[0], luminance * TINT[1], luminance * TINT[2]];
}

/** Table identity for a radiance-map recipe. */
export function multipleScatteringKey(options: MultipleScatteringOptions | undefined): string {
	if (options === undefined) return 'ms:none';
	return `ms:v1:${options.solarAltitudeDegrees.toPrecision(9)}:${options.solarNormalIlluminance.toPrecision(9)}`;
}
