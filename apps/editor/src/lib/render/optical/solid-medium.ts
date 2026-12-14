/**
 * G3 · the medium of one qualified optical solid, as plain data.
 *
 * The material store realizes an `optical-solid/v1` descriptor with this
 * record as its `userData.biskiqOpticalSolid` tag; V1 reads the tag back as a
 * `dielectric` interface and G3 transports through it. The module imports
 * only the descriptor's types so the store's closure stays the render layer's
 * own (the recipe grammar is project-model's; the index law matches its
 * `refractiveIndex`, asserted by the optical-solid tests).
 */
import type { OpticalSolidDescriptor } from '../resources/material-descriptor';

/** The interior of one qualified optical solid, as G3 transports through it. */
export type SolidMedium = {
	/** Stable identity of the medium values (recipe digest). */
	key: string;
	/** Linear transmittance over `distance` (G3 upsamples it for dispersive paths). */
	transmittance: [number, number, number];
	/** Reference distance, metres. */
	distance: number;
	refraction:
		| { kind: 'constant'; ior: number }
		| { kind: 'cauchy'; a: number; b: number; unit: 'micrometre' };
	roughness: number;
};

/** The sodium D line, µm: the index the raster preview shows. */
export const PREVIEW_WAVELENGTH_UM = 0.5893;

/** The medium V1 and G3 read: the recipe's own values, keyed by its content. */
export function solidMedium(recipe: OpticalSolidDescriptor): SolidMedium {
	const refraction: SolidMedium['refraction'] =
		recipe.refraction.kind === 'constant'
			? { kind: 'constant', ior: recipe.refraction.ior }
			: { kind: 'cauchy', a: recipe.refraction.a, b: recipe.refraction.b, unit: 'micrometre' };
	return {
		key: JSON.stringify([recipe.transmittance, recipe.distance, refraction, recipe.roughness]),
		transmittance: [...recipe.transmittance],
		distance: recipe.distance,
		refraction,
		roughness: recipe.roughness,
	};
}

/** The medium's index at one wavelength (Cauchy `a + b/λ²`, λ in µm). */
export function mediumIndex(medium: SolidMedium, wavelengthUm = PREVIEW_WAVELENGTH_UM): number {
	const r = medium.refraction;
	return r.kind === 'constant' ? r.ior : r.a + r.b / (wavelengthUm * wavelengthUm);
}
