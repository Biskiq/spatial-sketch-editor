/**
 * E1 declared validity: transport, resolution and recipe envelope are
 * independent, and every state that is not physically qualified says so.
 */
import { describe, expect, it } from 'vitest';
import {
	atmosphereValidity,
	atmosphereValidityLabel,
	QUALIFIED_RECIPE_SPAN,
	recipeEnvelope,
} from '$lib/render/atmosphere';
import { NATURAL_EARTH_RECIPE } from '$lib/render/atmosphere/spectral/medium';

describe('E1 atmosphere validity', () => {
	it('qualifies only the directional transport inside the recipe span', () => {
		const full = atmosphereValidity('directional', 'full', NATURAL_EARTH_RECIPE, false);
		expect(full.physicallyQualified).toBe(true);
		expect(atmosphereValidity('directional', 'coarse', NATURAL_EARTH_RECIPE, false).physicallyQualified).toBe(true);
		expect(atmosphereValidity('preview', 'full', NATURAL_EARTH_RECIPE, false).physicallyQualified).toBe(false);
	});

	it('separates artistic and out-of-span recipes from qualified ones', () => {
		expect(recipeEnvelope(NATURAL_EARTH_RECIPE, true)).toBe('artistic');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, scatteringScale: 2 }, false)).toBe('artistic');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, absorptionScale: 0 }, false)).toBe('artistic');
		const [, aodMax] = QUALIFIED_RECIPE_SPAN.aerosolOpticalDepth;
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: aodMax }, false)).toBe('qualified');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: aodMax + 0.5 }, false)).toBe(
			'unqualified',
		);
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, siteElevationMeters: 4_000 }, false)).toBe('unqualified');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, aerosolAsymmetry: 0.95 }, false)).toBe('unqualified');
	});

	it('qualifies every reference recipe (MATCHED-INPUTS) and nothing outside their hull', () => {
		const references = [
			{},
			{ aerosolOpticalDepth: 0.4, angstromExponent: 1.3, aerosolAlbedo: 0.93, aerosolAsymmetry: 0.7, aerosolScaleHeightMeters: 1500 },
			{ aerosolOpticalDepth: 2, angstromExponent: 0.5, aerosolAlbedo: 0.95, aerosolAsymmetry: 0.6, aerosolScaleHeightMeters: 2000 },
			{ siteElevationMeters: 3000 },
			{ ozoneColumnDobson: 0 },
		];
		for (const patch of references)
			expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, ...patch }, false)).toBe('qualified');
		for (const patch of [{ molecularScaleHeightMeters: 6000 }, { ozoneColumnDobson: 600 }, { aerosolAlbedo: 1 }])
			expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, ...patch }, false)).toBe('unqualified');
	});

	it('labels every unqualified state explicitly', () => {
		const label = (...args: Parameters<typeof atmosphereValidity>) =>
			atmosphereValidityLabel(atmosphereValidity(...args));
		expect(label('directional', 'full', NATURAL_EARTH_RECIPE, false)).toBe('Atmosphere physical');
		expect(label('directional', 'coarse', NATURAL_EARTH_RECIPE, false)).toBe('Atmosphere physical, coarse');
		expect(label('preview', 'full', NATURAL_EARTH_RECIPE, false)).toBe(
			'Atmosphere preview, not physically qualified',
		);
		expect(label('directional', 'full', NATURAL_EARTH_RECIPE, true)).toBe(
			'Atmosphere artistic, not physically qualified',
		);
		expect(label('directional', 'full', { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 3 }, false)).toBe(
			'Atmosphere outside the qualified range, not physically qualified',
		);
	});
});
