/**
 * Pinned Earth atmosphere table.
 *
 * Values are Hillaire, “A Scalable and Production Ready Sky and Atmosphere
 * Rendering Technique” (EGSR 2020), Table 1 and the accompanying reference
 * `SetupEarthAtmosphere`: radii 6360/6460 km, Rayleigh scale height 8 km,
 * Mie scale height 1.2 km, Mie asymmetry 0.8, and the two-segment ozone tent
 * peaking at 25 km with a 15 km half-width. The reference implementation is
 * MIT-licensed; this module records the constants only and ships no upstream
 * code. Coefficients are converted once from inverse kilometres to inverse
 * metres.
 *
 * The ground albedo is the paper's diffuse Earth value (0.3). LF4 authors it
 * as a linear albedo; callers doing a sky-only read can pass zero.
 */

import { clamp } from './math';
import type { AtmosphereProfile, Rgb } from './types';

const EARTH_GROUND_RADIUS_METERS = 6_360_000;
const EARTH_TOP_RADIUS_METERS = 6_460_000;
const EARTH_RAYLEIGH_SCATTERING_PER_METER: Rgb = [5.802e-6, 13.558e-6, 33.1e-6];
const EARTH_MIE_SCATTERING_PER_METER: Rgb = [3.996e-6, 3.996e-6, 3.996e-6];
const EARTH_MIE_EXTINCTION_PER_METER: Rgb = [4.44e-6, 4.44e-6, 4.44e-6];
const EARTH_OZONE_ABSORPTION_PER_METER: Rgb = [0.65e-6, 1.881e-6, 0.085e-6];

export const EARTH_ATMOSPHERE: AtmosphereProfile = {
	groundRadiusMeters: EARTH_GROUND_RADIUS_METERS,
	topRadiusMeters: EARTH_TOP_RADIUS_METERS,
	rayleighScatteringPerMeter: EARTH_RAYLEIGH_SCATTERING_PER_METER,
	rayleighScaleHeightMeters: 8_000,
	mieScatteringPerMeter: EARTH_MIE_SCATTERING_PER_METER,
	mieExtinctionPerMeter: EARTH_MIE_EXTINCTION_PER_METER,
	mieScaleHeightMeters: 1_200,
	mieAsymmetry: 0.8,
	ozoneAbsorptionPerMeter: EARTH_OZONE_ABSORPTION_PER_METER,
	ozonePeakHeightMeters: 25_000,
	ozoneHalfWidthMeters: 15_000,
	groundAlbedo: [0.3, 0.3, 0.3],
};

export type EarthAtmosphereOptions = {
	/**
	 * Multiplies both Mie scattering and extinction. 1 is the pinned clear
	 * table; 2–4 is a modest hazy range. LF4's authoring range is bounded to
	 * `[0, 4]` here; the renderer may expose a narrower named range.
	 */
	readonly hazeMultiplier?: number;
	/** Linear Lambertian ground albedo, each channel in `[0, 1]`. */
	readonly groundAlbedo?: Rgb;
	/**
	 * Geographic site elevation, within LF4's −400…8,000 m range. The pinned
	 * ground and top radii move together, so the site's local ground is the
	 * atmosphere datum; pass an observer height of zero for a site on it.
	 */
	readonly siteElevationMeters?: number;
};

export function makeEarthAtmosphere(options: EarthAtmosphereOptions = {}): AtmosphereProfile {
	const haze = options.hazeMultiplier ?? 1;
	if (!Number.isFinite(haze) || haze < 0 || haze > 4) {
		throw new RangeError('hazeMultiplier must be within [0, 4]');
	}
	const albedo = options.groundAlbedo ?? EARTH_ATMOSPHERE.groundAlbedo;
	if (!albedo.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 1)) {
		throw new RangeError('groundAlbedo channels must be within [0, 1]');
	}
	const elevation = options.siteElevationMeters ?? 0;
	if (!Number.isFinite(elevation) || elevation < -400 || elevation > 8_000) {
		throw new RangeError('siteElevationMeters must be within [-400, 8000]');
	}
	return {
		...EARTH_ATMOSPHERE,
		groundRadiusMeters: EARTH_GROUND_RADIUS_METERS + elevation,
		topRadiusMeters: EARTH_TOP_RADIUS_METERS + elevation,
		mieScatteringPerMeter: EARTH_MIE_SCATTERING_PER_METER.map((value) => value * haze) as [
			number,
			number,
			number,
		],
		mieExtinctionPerMeter: EARTH_MIE_EXTINCTION_PER_METER.map((value) => value * haze) as [
			number,
			number,
			number,
		],
		groundAlbedo: [albedo[0], albedo[1], albedo[2]],
	};
}

/**
 * Stable identity of the participating atmosphere. It changes when any
 * coefficient, radius or density scale changes. Ground albedo is deliberately
 * outside it: transmittance and disc-free radiance do not depend on the ground,
 * so a table or radiance map stays valid across an albedo or bounce override.
 * It contains no display exposure, camera or body state.
 */
export function atmosphereProfileKey(profile: AtmosphereProfile): string {
	const values = [
		'lf4-atmosphere/v1',
		profile.groundRadiusMeters,
		profile.topRadiusMeters,
		...profile.rayleighScatteringPerMeter,
		profile.rayleighScaleHeightMeters,
		...profile.mieScatteringPerMeter,
		...profile.mieExtinctionPerMeter,
		profile.mieScaleHeightMeters,
		profile.mieAsymmetry,
		...profile.ozoneAbsorptionPerMeter,
		profile.ozonePeakHeightMeters,
		profile.ozoneHalfWidthMeters,
	];
	return values
		.map((value) => (typeof value === 'number' ? value.toPrecision(15) : value))
		.join('|');
}

/** Clamp an albedo override to the physical linear range. */
export function resolveGroundAlbedo(profile: AtmosphereProfile, override: Rgb | undefined): Rgb {
	const albedo = override ?? profile.groundAlbedo;
	if (!albedo.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 1)) {
		throw new RangeError('ground albedo channels must be within [0, 1]');
	}
	return [clamp(albedo[0], 0, 1), clamp(albedo[1], 0, 1), clamp(albedo[2], 0, 1)];
}
