/**
 * The Treatment's one imported-material tuner.
 *
 * A Treatment is a stylised look over an imported surface, so it owns exactly the
 * fields a stylised surface has: colour, roughness, metalness, emission and the
 * appearance maps the look replaces. Geometry and alpha survive untouched, so an
 * alpha-masked silhouette stays as authored.
 *
 * A material class with no colour (Shader, RawShader, Normal, Matcap) cannot take
 * a Treatment and is left as authored; the store counts the skip.
 */
import type { Material, Texture } from 'three';
import {
	CLAY_COLOR,
	CLAY_ROUGHNESS,
	FLAT_MIN_ROUGHNESS,
	type MaterialTreatment,
} from './material-descriptor';

/** Appearance maps a neutral Treatment suppresses. Geometry and alpha maps are not here. */
const APPEARANCE_MAPS = [
	'normalMap',
	'bumpMap',
	'roughnessMap',
	'metalnessMap',
	'aoMap',
	'emissiveMap',
	'lightMap',
	'specularMap',
	'specularColorMap',
	'specularIntensityMap',
	'clearcoatMap',
	'clearcoatNormalMap',
	'clearcoatRoughnessMap',
	'sheenColorMap',
	'sheenRoughnessMap',
	'transmissionMap',
	'thicknessMap',
	'iridescenceMap',
	'iridescenceThicknessMap',
	'anisotropyMap',
] as const;

/**
 * Tune one cloned imported material for a Treatment, in place. Only the fields a
 * stylised surface owns change: colour, roughness, metalness and, when it cannot
 * carry alpha, the base colour map. Transparency, opacity, alpha test, side,
 * depth flags, vertex colours, other maps and skinning survive untouched.
 */
export function tuneImported(material: Material, treatment: MaterialTreatment): boolean {
	if (!('color' in material)) return false;
	const target = material as Material & {
		color: { set(value: string): void };
		roughness?: number;
		metalness?: number;
		map?: Texture | null;
		alphaMap?: Texture | null;
		alphaTest?: number;
		transparent?: boolean;
		emissive?: { set(value: number): void };
		emissiveIntensity?: number;
	};
	if (treatment === 'clay') {
		target.color.set(CLAY_COLOR);
		if (typeof target.roughness === 'number') target.roughness = CLAY_ROUGHNESS;
	} else if (typeof target.roughness === 'number') {
		target.roughness = Math.max(target.roughness, FLAT_MIN_ROUGHNESS);
	}
	if (typeof target.metalness === 'number') target.metalness = 0;
	if (target.emissive !== undefined) target.emissive.set(0x000000);
	if (typeof target.emissiveIntensity === 'number') target.emissiveIntensity = 0;

	// A stylised surface is not a textured one. Only maps that carry geometry or
	// alpha survive: displacement moves the silhouette, alphaMap and a base colour
	// map that carries alphaTest/transparency keep the mask. Everything else is an
	// appearance channel this Treatment replaces.
	for (const key of APPEARANCE_MAPS) {
		if (key in target) (target as unknown as Record<string, unknown>)[key] = null;
	}
	if (
		target.map !== undefined &&
		target.map !== null &&
		(target.alphaTest ?? 0) === 0 &&
		target.transparent !== true
	) {
		target.map = null;
	}
	return true;
}
