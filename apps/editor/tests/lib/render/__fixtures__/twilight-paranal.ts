/**
 * Independent twilight radiance reference.
 *
 * Patat & Ugolnikov, “UBVRI twilight sky brightness at ESO-Paranal”,
 * A&A 454 (2006) 717, Table 1. The table fits 2,000+ FORS1 archival images
 * from 1999–2005 at ESO Paranal (24.627° S, 70.404° W, 2,635 m) over
 * Sun zenith distance ζ = 95°–105°:
 *
 *   V = 11.84 + 1.518 (ζ − 95) − 0.057 (ζ − 95)²  [mag/arcsec²]
 *
 * The zero point used here is the Vega surface brightness
 * `1.08e5 cd/m²` at 0 mag/arcsec², so `L = 1.08e5 · 10^(−0.4V)`. The paper
 * reports a night-to-night RMS of 0.18 mag in V; the polynomial is a mean
 * law, not a single-night measurement.
 */
export const PATAT_PARANAL = {
	site: {
		latitude: -24.627,
		longitude: -70.404,
		elevation: 2635,
		northBearing: 0,
	},
	table: {
		a0: 11.84,
		a1: 1.518,
		a2: -0.057,
		validDepressionMin: 5,
		validDepressionMax: 15,
	},
	/** cd/m² for a 0 mag/arcsec² V-band surface. */
	vegaSurfaceBrightness: 1.08e5,
} as const;

/** The paper's fitted mean V-band zenith surface brightness, mag/arcsec². */
export function patatZenithV(depressionDegrees: number): number {
	const x = depressionDegrees - 5;
	return (
		PATAT_PARANAL.table.a0 +
		PATAT_PARANAL.table.a1 * x +
		PATAT_PARANAL.table.a2 * x * x
	);
}

/** The paper's fitted mean V-band zenith luminance, cd/m². */
export function patatZenithLuminance(depressionDegrees: number): number {
	return PATAT_PARANAL.vegaSurfaceBrightness * 10 ** (-0.4 * patatZenithV(depressionDegrees));
}

/**
 * Dated topocentric instants used to place the Sun at the named depressions.
 * These are not part of the published table; they are a fixed 2025-09-21
 * Paranal fixture whose geometric-altitude residual is asserted in the test.
 */
export const PATAT_FIXTURE_INSTANTS = [
	{ depression: 3, utcSeconds: Date.UTC(2025, 8, 21, 22, 47, 3) / 1000 },
	{ depression: 6, utcSeconds: Date.UTC(2025, 8, 21, 10, 9, 12) / 1000 },
	{ depression: 7.5, utcSeconds: Date.UTC(2025, 8, 21, 23, 6, 53) / 1000 },
	{ depression: 9, utcSeconds: Date.UTC(2025, 8, 21, 9, 55, 59) / 1000 },
	{ depression: 10.5, utcSeconds: Date.UTC(2025, 8, 21, 23, 20, 7) / 1000 },
	{ depression: 12, utcSeconds: Date.UTC(2025, 8, 21, 9, 42, 45) / 1000 },
	{ depression: 13.5, utcSeconds: Date.UTC(2025, 8, 21, 9, 36, 8) / 1000 },
	{ depression: 15, utcSeconds: Date.UTC(2025, 8, 21, 23, 40, 1) / 1000 },
] as const;
