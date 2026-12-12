/**
 * E1 declared validity: transport, resolution and recipe envelope are
 * independent; being physically based is never read as measured accuracy, and
 * accuracy distinguishes measured, interpolated and extrapolated cases by
 * recipe and by Sun elevation.
 */
import { describe, expect, it } from 'vitest';
import {
	atmosphereAccuracy,
	atmosphereValidity,
	atmosphereValidityLabel,
	QUALIFIED_RECIPE_SPAN,
	recipeEnvelope,
} from '$lib/render/atmosphere';
import { NATURAL_EARTH_RECIPE } from '$lib/render/atmosphere/spectral/medium';

const HAZY = {
	...NATURAL_EARTH_RECIPE,
	aerosolOpticalDepth: 0.4,
	angstromExponent: 1.3,
	aerosolAlbedo: 0.93,
	aerosolAsymmetry: 0.7,
	aerosolScaleHeightMeters: 1500,
};

describe('E1 atmosphere validity', () => {
	it('separates physically based transport from an accuracy claim', () => {
		const at = (transport: 'directional' | 'preview', elevation: number, recipe = NATURAL_EARTH_RECIPE) =>
			atmosphereValidity(transport, 'full', recipe, false, elevation);
		expect(at('directional', 45)).toMatchObject({ physicallyBased: true, accuracy: 'measured' });
		// Physically based between measured elevations is interpolated, not measured.
		expect(at('directional', 30)).toMatchObject({ physicallyBased: true, accuracy: 'interpolated' });
		// Physically based beyond the measured elevations claims no accuracy.
		expect(at('directional', 60)).toMatchObject({ physicallyBased: true, accuracy: 'extrapolated' });
		expect(at('directional', -20)).toMatchObject({ physicallyBased: true, accuracy: 'extrapolated' });
		// Outside the hull: still the physical model, with no accuracy claim.
		expect(at('directional', 20, { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 3 })).toMatchObject({
			physicallyBased: true,
			envelope: 'unqualified',
			accuracy: 'extrapolated',
		});
		// The preview and artistic recipes are not physically based at all.
		expect(at('preview', 45)).toMatchObject({ physicallyBased: false, accuracy: 'unclaimed' });
		expect(atmosphereValidity('directional', 'full', NATURAL_EARTH_RECIPE, true, 45)).toMatchObject({
			physicallyBased: false,
			accuracy: 'unclaimed',
		});
		// Resolution is its own axis.
		expect(atmosphereValidity('directional', 'coarse', NATURAL_EARTH_RECIPE, false, 45)).toMatchObject({
			resolution: 'coarse',
			accuracy: 'measured',
		});
	});

	it('reads the measured Sun elevations of each reference recipe', () => {
		const accuracy = (recipe: typeof NATURAL_EARTH_RECIPE, elevation: number) =>
			atmosphereAccuracy('directional', recipeEnvelope(recipe, false), recipe, elevation);
		// Natural was measured down to −12°; the other reference recipes to −6°.
		for (const e of [45, 10, 0, -3, -6, -9, -12]) expect(accuracy(NATURAL_EARTH_RECIPE, e)).toBe('measured');
		expect(accuracy(NATURAL_EARTH_RECIPE, -12.04)).toBe('measured');
		expect(accuracy(NATURAL_EARTH_RECIPE, -12.2)).toBe('extrapolated');
		expect(accuracy(NATURAL_EARTH_RECIPE, 45.2)).toBe('extrapolated');
		for (const e of [45, 0, -3, -6]) expect(accuracy(HAZY, e)).toBe('measured');
		expect(accuracy(HAZY, 10)).toBe('interpolated');
		expect(accuracy(HAZY, -9)).toBe('extrapolated');
		// An interpolated recipe is never measured, even at a reference elevation.
		const mixed = { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 1, aerosolAsymmetry: 0.7 };
		expect(accuracy(mixed, 0)).toBe('interpolated');
		expect(accuracy(mixed, -9)).toBe('extrapolated');
		const otherAlbedo = { ...NATURAL_EARTH_RECIPE, groundAlbedo: [0.6, 0.6, 0.6] as [number, number, number] };
		expect(accuracy(otherAlbedo, 45)).toBe('interpolated');
	});

	it('separates artistic and out-of-span recipes from qualified ones', () => {
		expect(recipeEnvelope(NATURAL_EARTH_RECIPE, true)).toBe('artistic');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, scatteringScale: 2 }, false)).toBe('artistic');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, absorptionScale: 0 }, false)).toBe('artistic');
		const [, aodMax] = QUALIFIED_RECIPE_SPAN.aerosolOpticalDepth;
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: aodMax }, false)).toBe('interpolated');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: aodMax + 0.5 }, false)).toBe(
			'unqualified',
		);
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, siteElevationMeters: 4_000 }, false)).toBe('unqualified');
		expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, aerosolAsymmetry: 0.95 }, false)).toBe('unqualified');
	});

	it('names the reference recipes (MATCHED-INPUTS), interpolates inside their hull, and nothing outside', () => {
		const references = [
			{},
			{ aerosolOpticalDepth: 0.4, angstromExponent: 1.3, aerosolAlbedo: 0.93, aerosolAsymmetry: 0.7, aerosolScaleHeightMeters: 1500 },
			{ aerosolOpticalDepth: 2, angstromExponent: 0.5, aerosolAlbedo: 0.95, aerosolAsymmetry: 0.6, aerosolScaleHeightMeters: 2000 },
			{ siteElevationMeters: 3000 },
			{ ozoneColumnDobson: 0 },
		];
		for (const patch of references)
			expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, ...patch }, false)).toBe('reference');
		// Inside the hull but not measured: a mixed combination, or another ground albedo.
		for (const patch of [
			{ aerosolOpticalDepth: 1, aerosolAsymmetry: 0.7 },
			{ siteElevationMeters: 3000, ozoneColumnDobson: 0 },
			{ groundAlbedo: [0.6, 0.6, 0.6] as const },
		])
			expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, ...patch }, false)).toBe('interpolated');
		for (const patch of [{ molecularScaleHeightMeters: 6000 }, { ozoneColumnDobson: 600 }, { aerosolAlbedo: 1 }])
			expect(recipeEnvelope({ ...NATURAL_EARTH_RECIPE, ...patch }, false)).toBe('unqualified');
	});

	it('states physical basis and accuracy in words', () => {
		const label = (...args: Parameters<typeof atmosphereValidity>) =>
			atmosphereValidityLabel(atmosphereValidity(...args));
		expect(label('directional', 'full', NATURAL_EARTH_RECIPE, false, 45)).toBe(
			'Atmosphere physical, measured against the reference',
		);
		expect(label('directional', 'coarse', NATURAL_EARTH_RECIPE, false, 30)).toBe(
			'Atmosphere physical, accuracy interpolated between reference cases, coarse',
		);
		expect(label('directional', 'full', { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 0.1 }, false, 0)).toBe(
			'Atmosphere physical, accuracy interpolated between reference cases',
		);
		expect(label('directional', 'full', NATURAL_EARTH_RECIPE, false, 60)).toBe(
			'Atmosphere physical, Sun outside the reference elevations, accuracy not established',
		);
		expect(label('directional', 'full', { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 3 }, false, 20)).toBe(
			'Atmosphere physical, outside the reference recipes, accuracy not established',
		);
		expect(label('preview', 'full', NATURAL_EARTH_RECIPE, false, 45)).toBe('Atmosphere preview, not physically based');
		expect(label('directional', 'full', NATURAL_EARTH_RECIPE, true, 45)).toBe(
			'Atmosphere artistic, not physically based',
		);
	});
});
