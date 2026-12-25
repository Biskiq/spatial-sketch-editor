import type { EarthRecipe } from '$lib/render/atmosphere/spectral/medium';
import { defaultSkyRecipe } from '$lib/render/geographic-environment';

/** The default Sky, the exhibition's site, and the corners of what a recipe may be. */
export const RECIPES: Record<string, EarthRecipe> = Object.fromEntries(
	Object.entries({
		default: {},
		exhibition: { siteElevationMeters: 70 },
		hazy: { aerosolOpticalDepth: 0.4, angstromExponent: 1.3 },
		dense: { aerosolOpticalDepth: 2, groundAlbedo: [0.6, 0.5, 0.4] },
		'high-no-ozone': { siteElevationMeters: 3_000, ozoneColumnDobson: 0 },
		'forward-conservative': { aerosolOpticalDepth: 3, aerosolAlbedo: 1, aerosolAsymmetry: 0.95 },
	} satisfies Record<string, Partial<EarthRecipe>>).map(([name, change]) => [
		name,
		{ ...defaultSkyRecipe(), ...change },
	]),
);
