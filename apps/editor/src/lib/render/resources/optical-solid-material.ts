/**
 * The qualified optical-solid material (T2 G3).
 *
 * One material per recipe, with two readers:
 *
 * - **V1** reads the plain-data medium tag (`userData.biskiqOpticalSolid`) and
 *   reports the boundary as a `dielectric` interface. G3's worker integrator
 *   is the only producer that crosses it, and its settled view tile replaces
 *   every pixel whose primary ray meets an admitted solid.
 * - **The raster** draws r187's physical transmission as the navigation
 *   preview: Fresnel reflection, the screen-space refracted backdrop, and
 *   Beer attenuation over a nominal thickness. That preview is a labelled
 *   approximation (`solid-navigation-approximate`): it has no exit geometry,
 *   no total internal reflection chain and no dispersion, and the raster
 *   shadow map treats the solid as an opaque caster (`solid-raster-direct`).
 *
 * The material is double-sided so a camera inside a solid still sees its
 * boundary; V1 decides front and back from the evaluated local geometry, never
 * from this flag.
 */
import { Color, DoubleSide } from 'three';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { mediumIndex, solidMedium, type SolidMedium } from '../optical/solid-medium';
import { applyExactSurface, type SurfaceProxy } from './exact-surface-material';
import type { OpticalSolidDescriptor } from './material-descriptor';

/** three's physical IOR range. A higher recipe index is previewed at the cap. */
const RASTER_IOR_MAX = 2.333;
/** The navigation preview's nominal chord, metres (no per-occurrence thickness). */
export const SOLID_PREVIEW_THICKNESS = 0.05;

export function createOpticalSolidMaterial(
	recipe: OpticalSolidDescriptor,
): MeshPhysicalNodeMaterial {
	const medium = solidMedium(recipe);
	const ior = Math.min(RASTER_IOR_MAX, mediumIndex(medium));
	const material = new MeshPhysicalNodeMaterial({
		color: 0xffffff,
		metalness: 0,
		roughness: recipe.roughness,
		ior,
		transmission: 1,
		thickness: SOLID_PREVIEW_THICKNESS,
		attenuationColor: new Color().setRGB(...medium.transmittance),
		attenuationDistance: recipe.distance,
	});
	material.name = 'biskiq.optical-solid';
	material.side = DoubleSide;
	material.userData.biskiqOpticalSolid = medium;
	return material;
}

/**
 * Safe opaque fallback for a solid occurrence whose evaluated geometry V1
 * refused (`solid-open`, `solid-overlapping-media`, …). Keeps the plain-data
 * medium tag so V1 admission stays stable while preventing the raster from
 * drawing a refused mesh as fake physical transmission.
 */
export function createRefusedSolidFallback(
	medium: SolidMedium,
	exact: SurfaceProxy | null = null,
): MeshStandardNodeMaterial {
	const material = new MeshStandardNodeMaterial({
		color: new Color().setRGB(...medium.transmittance),
		roughness: 0.85,
		metalness: 0,
	});
	material.name = 'biskiq.optical-solid.refused-fallback';
	material.side = DoubleSide;
	material.userData.biskiqOpticalSolid = medium;
	material.userData.biskiqSolidRefusedFallback = true;
	if (exact !== null) applyExactSurface(material, exact);
	return material;
}
