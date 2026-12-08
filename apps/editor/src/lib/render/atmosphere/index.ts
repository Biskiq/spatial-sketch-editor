/**
 * LF4 clear-sky atmosphere evaluator.
 *
 * This module owns the numerical atmosphere, photometric body calibration and
 * diffuse sky integration. It has no renderer, Scene, UI or dependency edge.
 * Ephemeris position comes in as a topocentric state; the renderer consumes
 * the same effective directions and flux through one source of truth.
 *
 * Public units:
 * - radii, heights and distances: metres
 * - optical depth: dimensionless
 * - illuminance: lux (Rec.709 luminance of a linear-sRGB triple)
 * - radiance: cd/m² (Rec.709 luminance of a linear-sRGB triple)
 * - phase angles: degrees, 0° full Moon and 180° new Moon
 *
 * Known limits: RGB not spectral; single scattering plus the bounded twilight
 * multiple-scattering fill; no clouds, local fog, terrain or depth-aware aerial
 * perspective; the ground is a local Lambertian plane at the observer height
 * and its bounce is first-order. See `radiance.ts` for the exact integral and
 * `multiple-scattering.ts` for the fill's calibration.
 */

export * from './types';
export * from './profiles';
export * from './geometry';
export * from './transmittance';
export * from './photometry';
export * from './radiance';
export * from './multiple-scattering';
export * from './irradiance';
export { clamp, dot, normalize, rec709Luminance } from './math';
