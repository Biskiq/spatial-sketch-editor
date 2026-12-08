/**
 * LF4 topocentric body geometry and photometric calibration.
 *
 * The ephemeris boundary supplies topocentric geometric altitude, azimuth and
 * distance. This module does not compute an ephemeris and does not apply a
 * timezone: it turns one supplied state into the effective directions, disc
 * geometry and RGB illuminances that the atmosphere and renderer consume.
 *
 * Calibration is photometric-relative linear sRGB. Rec.709 luminance of an
 * RGB illuminance is its lux value; a radiance triple's luminance is cd/m².
 * The direct solar normal illuminance is 127,500 lx at 1 AU, and the
 * extrapolated full Moon is 0.25 lx at mean distance. The Moon phase law is
 * the Krisciunas–Schaefer visual-magnitude approximation named by LF4; it
 * excludes the opposition surge and eclipses.
 */

import { atmospherePath, transmittanceToTop } from './transmittance';
import { clamp, dot, expRgb, length, normalize, normalizeLuminance, scaleRgb } from './math';
import type {
	AtmosphereObserver,
	AtmosphereProfile,
	AtmosphereSource,
	CelestialBodyState,
	LocalFrame,
	ResolvedCelestialBody,
	Rgb,
	Vec3,
} from './types';

export const ASTRONOMICAL_UNIT_METERS = 149_597_870_700;
export const MEAN_MOON_DISTANCE_METERS = 384_400_000;
export const SUN_RADIUS_METERS = 695_700_000;
export const MOON_RADIUS_METERS = 1_737_400;

/** LF4's initial extraterrestrial normal illuminance at 1 AU. */
export const SOLAR_NORMAL_ILLUMINANCE_AT_1_AU_LUX = 127_500;
/** LF4's calibrated approximation: extrapolated full Moon at mean distance. */
export const FULL_MOON_NORMAL_ILLUMINANCE_LUX = 0.25;

const DEGREES = Math.PI / 180;
const RADIANS = 180 / Math.PI;

function clampDegrees(value: number, name: string): number {
	if (!Number.isFinite(value) || value < -90 || value > 90) {
		throw new RangeError(`${name} must be a finite angle within [-90, 90] degrees`);
	}
	return value;
}

/**
 * Approximate linear-sRGB chroma of a Planckian emitter at `temperatureK`.
 *
 * This uses the Kim et al. cubic approximation to the CIE 1931 Planckian
 * locus and the standard XYZ→linear-sRGB matrix. The approximation is used
 * within its 1667–25000 K validity range. It is a chromaticity approximation,
 * not a spectral integral and not a measured solar spectrum. The result is
 * normalised so Rec.709 luminance is exactly one.
 */
export function planckianLinearRgb(temperatureK: number): Rgb {
	if (!Number.isFinite(temperatureK) || temperatureK < 1_667 || temperatureK > 25_000) {
		throw new RangeError('temperatureK must be within [1667, 25000]');
	}
	const t = temperatureK;
	const t2 = t * t;
	const t3 = t2 * t;
	const x =
		t <= 4_000
			? -0.2661239e9 / t3 - 0.2343589e6 / t2 + 0.8776956e3 / t + 0.17991
			: -3.0258469e9 / t3 + 2.1070379e6 / t2 + 0.2226347e3 / t + 0.24039;
	const x2 = x * x;
	const x3 = x2 * x;
	const y =
		t <= 2_222
			? -1.1063814 * x3 - 1.3481102 * x2 + 2.18555832 * x - 0.20219683
			: t <= 4_000
				? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
				: 3.081758 * x3 - 5.8733867 * x2 + 3.75112997 * x - 0.37001483;
	if (!(y > 0)) throw new Error('Planckian approximation produced an invalid chromaticity');
	const bigX = x / y;
	const bigZ = (1 - x - y) / y;
	const linear: Rgb = [
		3.2404542 * bigX - 1.5371385 - 0.4985314 * bigZ,
		-0.969266 * bigX + 1.8760108 + 0.041556 * bigZ,
		0.0556434 * bigX - 0.2040259 + 1.0572252 * bigZ,
	];
	return normalizeLuminance([
		Math.max(0, linear[0]),
		Math.max(0, linear[1]),
		Math.max(0, linear[2]),
	]);
}

/**
 * Linear-sRGB approximation of the solar photosphere (5772 K), Y-normalised.
 * Channels may exceed one because the triple is luminance-normalised. The
 * Moon uses the same incident solar chroma; its own albedo is treated as
 * neutral in this first calibration.
 */
export const SOLAR_RGB: Rgb = planckianLinearRgb(5_772);

/** Site north bearing clockwise from World −Z, as a right-handed local frame. */
export function siteFrame(northBearingDegrees: number): LocalFrame {
	if (!Number.isFinite(northBearingDegrees)) throw new RangeError('bearing must be finite');
	const bearing = northBearingDegrees * DEGREES;
	const sin = Math.sin(bearing);
	const cos = Math.cos(bearing);
	return {
		up: [0, 1, 0],
		north: [sin, 0, -cos],
		east: [cos, 0, sin],
	};
}

/** Unit World direction for azimuth clockwise from site north and geometric altitude. */
export function horizontalDirection(
	azimuthDegrees: number,
	altitudeDegrees: number,
	frame: LocalFrame,
): Vec3 {
	if (!Number.isFinite(azimuthDegrees)) throw new RangeError('azimuth must be finite');
	const altitude = clampDegrees(altitudeDegrees, 'altitude');
	const az = azimuthDegrees * DEGREES;
	const el = altitude * DEGREES;
	const horizontal = Math.cos(el);
	return normalize([
		frame.north[0] * horizontal * Math.cos(az) +
			frame.east[0] * horizontal * Math.sin(az) +
			frame.up[0] * Math.sin(el),
		frame.north[1] * horizontal * Math.cos(az) +
			frame.east[1] * horizontal * Math.sin(az) +
			frame.up[1] * Math.sin(el),
		frame.north[2] * horizontal * Math.cos(az) +
			frame.east[2] * horizontal * Math.sin(az) +
			frame.up[2] * Math.sin(el),
	]);
}

/**
 * Standard true-altitude near-horizon refraction, in degrees.
 *
 * Sæmundsson's formula is used with the standard 101 kPa / 10 °C scaling.
 * It is bounded to geometric altitudes `[-1°, 90°]` and capped at 1°, well
 * inside the domain where the approximation is meaningful. Below −1° the
 * disc is not lifted; the scattering model always uses geometric altitude.
 */
export function refractionDegrees(
	geometricAltitudeDegrees: number,
	pressureKPa = 101,
	temperatureC = 10,
): number {
	if (!Number.isFinite(geometricAltitudeDegrees)) {
		throw new RangeError('altitude must be finite');
	}
	if (geometricAltitudeDegrees < -1 || geometricAltitudeDegrees >= 90) return 0;
	if (!Number.isFinite(pressureKPa) || pressureKPa <= 0) {
		throw new RangeError('pressureKPa must be positive');
	}
	if (!Number.isFinite(temperatureC) || temperatureC <= -273.15) {
		throw new RangeError('temperatureC must be above absolute zero');
	}
	const h = clamp(geometricAltitudeDegrees, -1, 89.999);
	const arcminutes = 1 / Math.tan((h + 7.31 / (h + 4.4)) * DEGREES);
	if (!Number.isFinite(arcminutes) || arcminutes <= 0) return 0;
	const standard = arcminutes / 60;
	const scaled = standard * (pressureKPa / 101) * (283 / (273 + temperatureC));
	return clamp(scaled, 0, 1);
}

/**
 * Fraction of a circular disc above the astronomical horizon.
 *
 * `centerAltitudeDegrees / angularRadiusDegrees` is the signed centre height
 * in disc radii. The cap area gives the exact continuous fraction for a
 * uniform circular disc: 0.5 at the horizon, 0 fully below and 1 fully above.
 */
export function visibleDiscFraction(
	centerAltitudeDegrees: number,
	angularRadiusDegrees: number,
): number {
	if (!Number.isFinite(centerAltitudeDegrees) || !Number.isFinite(angularRadiusDegrees)) {
		throw new RangeError('disc altitude and radius must be finite');
	}
	if (angularRadiusDegrees <= 0) return centerAltitudeDegrees >= 0 ? 1 : 0;
	const x = clamp(centerAltitudeDegrees / angularRadiusDegrees, -1, 1);
	return clamp((Math.acos(-x) + x * Math.sqrt(Math.max(0, 1 - x * x))) / Math.PI, 0, 1);
}

/** Empirical lunar phase flux relative to the extrapolated full phase. */
export function lunarPhaseFlux(phaseAngleDegrees: number): number {
	if (!Number.isFinite(phaseAngleDegrees)) throw new RangeError('phase angle must be finite');
	const alpha = Math.abs(phaseAngleDegrees);
	if (alpha > 180) throw new RangeError('phase angle must be within [-180, 180]');
	return 10 ** (-0.4 * (0.026 * alpha + 4e-9 * alpha ** 4));
}

/** Geometric illuminated fraction `(1 + cos α) / 2`. */
export function illuminatedFraction(phaseAngleDegrees: number): number {
	if (!Number.isFinite(phaseAngleDegrees)) throw new RangeError('phase angle must be finite');
	const alpha = Math.abs(phaseAngleDegrees);
	if (alpha > 180) throw new RangeError('phase angle must be within [-180, 180]');
	return (1 + Math.cos(alpha * DEGREES)) / 2;
}

export function bodyRadiusMeters(kind: 'sun' | 'moon'): number {
	return kind === 'sun' ? SUN_RADIUS_METERS : MOON_RADIUS_METERS;
}

export function angularRadiusDegrees(kind: 'sun' | 'moon', distanceMeters: number): number {
	if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
		throw new RangeError('distanceMeters must be positive');
	}
	const ratio = bodyRadiusMeters(kind) / distanceMeters;
	if (ratio >= 1) return 90;
	return Math.asin(ratio) * RADIANS;
}

/** Above-atmosphere RGB normal illuminance for one body state. */
export function aboveAtmosphereNormalIlluminance(
	kind: 'sun' | 'moon',
	distanceMeters: number,
	phaseAngleDegrees = 0,
): Rgb {
	if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
		throw new RangeError('distanceMeters must be positive');
	}
	let lux: number;
	if (kind === 'sun') {
		lux = SOLAR_NORMAL_ILLUMINANCE_AT_1_AU_LUX * (ASTRONOMICAL_UNIT_METERS / distanceMeters) ** 2;
	} else {
		lux =
			FULL_MOON_NORMAL_ILLUMINANCE_LUX *
			lunarPhaseFlux(phaseAngleDegrees) *
			(MEAN_MOON_DISTANCE_METERS / distanceMeters) ** 2;
	}
	return scaleRgb(SOLAR_RGB, lux);
}

export type ResolveCelestialBodyOptions = {
	/** Effective geometric Sun direction, used to orient a lunar terminator. */
	readonly sunGeometricDirection?: Vec3;
};

/**
 * Resolve one topocentric body state against the atmosphere and observer.
 *
 * `aboveAtmosphereNormalIlluminance` is before extinction.
 * `directNormalIlluminance` includes geometric transmittance and the
 * geometric visible-disc fraction, not refraction. The apparent disc
 * fraction is reported separately for drawing.
 */
export function resolveCelestialBody(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	state: CelestialBodyState,
	frame: LocalFrame,
	options: ResolveCelestialBodyOptions = {},
): ResolvedCelestialBody {
	const up = normalize(observer.up ?? [0, 1, 0]);
	if (dot(up, frame.up) < 1 - 1e-9) {
		throw new Error('observer up must match the local frame up');
	}
	const geometricAltitude = clampDegrees(state.geometricAltitudeDegrees, 'geometric altitude');
	if (!Number.isFinite(state.azimuthDegrees)) throw new RangeError('azimuth must be finite');
	if (!Number.isFinite(state.distanceMeters) || state.distanceMeters <= 0) {
		throw new RangeError('distanceMeters must be positive');
	}
	if (state.kind === 'moon' && state.phaseAngleDegrees === undefined) {
		throw new Error('the Moon requires its ephemeris phase angle');
	}
	const phaseInput = state.phaseAngleDegrees ?? 0;
	if (!Number.isFinite(phaseInput) || phaseInput < 0 || phaseInput > 180) {
		throw new RangeError('phase angle must be within [0, 180] degrees');
	}
	const phaseAngle = state.kind === 'moon' ? phaseInput : 0;

	const geometricDirection = horizontalDirection(state.azimuthDegrees, geometricAltitude, frame);
	const apparentAltitude = geometricAltitude + refractionDegrees(geometricAltitude);
	const apparentDirection = horizontalDirection(state.azimuthDegrees, apparentAltitude, frame);
	const radiusDegrees = angularRadiusDegrees(state.kind, state.distanceMeters);
	const radiusRadians = radiusDegrees * DEGREES;
	const geometricFraction = visibleDiscFraction(geometricAltitude, radiusDegrees);
	const apparentFraction = visibleDiscFraction(apparentAltitude, radiusDegrees);

	const above = aboveAtmosphereNormalIlluminance(state.kind, state.distanceMeters, phaseAngle);
	const mu = dot(geometricDirection, up);
	const path = atmospherePath(profile, observer.heightMeters, mu);
	const transmittance = path.groundHit ? ([0, 0, 0] as const) : expRgb(path.opticalDepth);
	const direct: Rgb = [
		above[0] * transmittance[0] * geometricFraction,
		above[1] * transmittance[1] * geometricFraction,
		above[2] * transmittance[2] * geometricFraction,
	];
	const solidAngle = Math.PI * Math.sin(radiusRadians) ** 2;
	const discRadiance: Rgb =
		solidAngle > 0
			? [above[0] / solidAngle, above[1] / solidAngle, above[2] / solidAngle]
			: [0, 0, 0];
	const observedDiscRadiance: Rgb = [
		discRadiance[0] * transmittance[0],
		discRadiance[1] * transmittance[1],
		discRadiance[2] * transmittance[2],
	];
	const illuminated = state.kind === 'moon' ? illuminatedFraction(phaseAngle) : 1;
	// A sub-pixel crescent must not turn into an arbitrarily bright lit-disc
	// radiance. Below this illuminated fraction the lit area is treated as
	// absent; the phase-integrated direct flux is still reported.
	const litScale = illuminated > 1e-3 ? 1 / illuminated : 0;
	const litDiscRadiance: Rgb = [
		observedDiscRadiance[0] * litScale,
		observedDiscRadiance[1] * litScale,
		observedDiscRadiance[2] * litScale,
	];

	let brightLimbDirection: Vec3 | null = null;
	if (state.kind === 'moon' && options.sunGeometricDirection) {
		const sun = normalize(options.sunGeometricDirection);
		const moon = geometricDirection;
		const projection: Vec3 = [
			sun[0] - moon[0] * dot(sun, moon),
			sun[1] - moon[1] * dot(sun, moon),
			sun[2] - moon[2] * dot(sun, moon),
		];
		if (length(projection) > 1e-9) brightLimbDirection = normalize(projection);
	}

	return {
		kind: state.kind,
		geometricDirection,
		apparentDirection,
		geometricAltitudeDegrees: geometricAltitude,
		apparentAltitudeDegrees: apparentAltitude,
		angularRadiusDegrees: radiusDegrees,
		angularRadiusRadians: radiusRadians,
		phaseAngleDegrees: phaseAngle,
		illuminatedFraction: illuminated,
		geometricVisibleDiscFraction: geometricFraction,
		apparentVisibleDiscFraction: apparentFraction,
		aboveAtmosphereNormalIlluminance: above,
		transmittance,
		directNormalIlluminance: direct,
		discSolidAngleSteradians: solidAngle,
		discRadiance,
		observedDiscRadiance,
		litDiscRadiance,
		brightLimbDirection,
		blockedByPlanet: path.groundHit,
	};
}

/** Convert a resolved body to the directional source consumed by the radiance integral. */
export function atmosphereSourceOf(body: ResolvedCelestialBody): AtmosphereSource {
	return {
		direction: body.geometricDirection,
		aboveAtmosphereNormalIlluminance: body.aboveAtmosphereNormalIlluminance,
		visibleDiscFraction: body.geometricVisibleDiscFraction,
	};
}

/**
 * Direct normal illuminance at the observer: above-atmosphere RGB times
 * geometric transmittance times the visible disc fraction. Zero when the
 * observer-to-body ray meets the planet.
 */
export function directNormalIlluminance(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	source: AtmosphereSource,
): Rgb {
	const up = normalize(observer.up ?? [0, 1, 0]);
	if (!source.aboveAtmosphereNormalIlluminance.every((c) => Number.isFinite(c) && c >= 0)) {
		throw new RangeError('source illuminance must be finite and non-negative');
	}
	const direction = normalize(source.direction);
	const path = atmospherePath(profile, observer.heightMeters, dot(direction, up));
	if (path.groundHit) return [0, 0, 0];
	const t = expRgb(path.opticalDepth);
	const fraction = clamp(source.visibleDiscFraction ?? 1, 0, 1);
	return [
		source.aboveAtmosphereNormalIlluminance[0] * t[0] * fraction,
		source.aboveAtmosphereNormalIlluminance[1] * t[1] * fraction,
		source.aboveAtmosphereNormalIlluminance[2] * t[2] * fraction,
	];
}

/** Transmittance toward a source from the observer, or zero when the planet blocks it. */
export function sourceTransmittance(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	source: AtmosphereSource,
): Rgb {
	const up = normalize(observer.up ?? [0, 1, 0]);
	return transmittanceToTop(profile, observer.heightMeters, dot(normalize(source.direction), up));
}
