/**
 * The one material-family authority.
 *
 * T2 P7 admits three Finish families beside the frozen opaque grammar. Each
 * profile is a **named family contract**: it owns exactly its required and
 * allowed recipe keys, its canonical identity, whether it reads maps at all, and
 * which target representations can carry it. Every consumer dispatches here —
 * preview, acceptance, Library transfer, resource repair, material binding and
 * prepared closure — instead of inferring a family from a missing map or by
 * sniffing raw recipe keys.
 *
 * The opaque `pbr-metallic-roughness/v1` contract is untouched: its keys,
 * canonical bytes, hash and behaviour are the ones the frozen neutral digest and
 * every existing Library item were written with. A family only ever adds its own
 * keys to its own variant.
 *
 * There is deliberately no registry, plugin table or dynamic registration: this
 * module is a closed switch over the admitted discriminators, so a fourth family
 * cannot appear without an exhaustive code change here and at every consumer.
 */
import type { Hash, MapRole, PbrSurfaceRecipe, Recipe } from './types';

/** The frozen opaque family. Never re-spelled, never re-hashed. */
export const MATERIAL_PROFILE = 'pbr-metallic-roughness/v1' as const;

/** Opaque PBR grammar plus the required finite `alphaCutoff`. */
export const MATERIAL_CUTOUT_PROFILE = 'pbr-cutout/v1' as const;

/** Opaque PBR grammar plus the required emission colour and strength. */
export const MATERIAL_GLOW_PROFILE = 'pbr-glow/v1' as const;

/** Versioned 3D fabrication-aware solid-wood family (T2 C1). */
export const MATERIAL_SOLID_WOOD_PROFILE = 'solid-wood/v1' as const;

/** Closed layered craft-scattering family (T2 C2). */
export const MATERIAL_CRAFT_SURFACE_PROFILE = 'craft-surface/v1' as const;

/** Closed solid dielectric family (T2 G3): volume boundaries traced by G3. */
export const MATERIAL_OPTICAL_SOLID_PROFILE = 'optical-solid/v1' as const;

/** The capability declared in dependency locks for `optical-solid/v1`. */
export const MATERIAL_OPTICAL_SOLID_CAPABILITY = {
	id: 'optical-solid',
	version: '1',
} as const;

/** The capability declared in dependency locks for `craft-surface/v1`. */
export const MATERIAL_CRAFT_SURFACE_CAPABILITY = {
	id: 'craft-surface',
	version: '1',
} as const;

/** The capability declared in dependency locks for `solid-wood/v1`. */
export const MATERIAL_SOLID_WOOD_CAPABILITY = {
	id: 'solid-wood',
	version: '1',
} as const;

/**
 * The conditional thin-pane grammar.
 *
 * The grammar exists so the probe and its refusal are spelled by the owning
 * codec, but the family is **not admitted** to any persisted or user-facing
 * path until the specified optical lane passes on both backends. While
 * `THIN_PANE_ADMITTED` is false this profile is refused as `unknown-profile`
 * exactly like any other unadmitted discriminator.
 */
export const MATERIAL_THIN_PANE_PROFILE = 'pbr-thin-pane/v1' as const;

/** The named family behind one profile discriminator. */
export const MATERIAL_FAMILIES = [
	'opaque',
	'cutout',
	'glow',
	'thin-pane',
	'solid-wood',
	'craft-surface',
	'optical-solid',
] as const;
export type MaterialFamily = (typeof MATERIAL_FAMILIES)[number];

/**
 * Whether the conditional thin-pane family is admitted.
 *
 * This is a production constant, not a test seam. P7's optical probe decides it
 * once: a matched shader/material/GLB lane on both backends with a single
 * intended pane, a behind-pane Artwork patch within ΔE00 3 outside the specular
 * highlight, stable order while panning, and at most one existing transmission
 * pass per view. The probe is recorded on the PR; a failing lane ships cutout
 * and Glow and the existing opaque frame/mat, with no substitute effect.
 */
export const THIN_PANE_ADMITTED = true as const;

/** Every profile this build admits to persisted and user-facing paths. */
export const ADMITTED_MATERIAL_PROFILES: readonly string[] = THIN_PANE_ADMITTED
	? [
			MATERIAL_PROFILE,
			MATERIAL_CUTOUT_PROFILE,
			MATERIAL_GLOW_PROFILE,
			MATERIAL_SOLID_WOOD_PROFILE,
			MATERIAL_CRAFT_SURFACE_PROFILE,
			MATERIAL_THIN_PANE_PROFILE,
			MATERIAL_OPTICAL_SOLID_PROFILE,
		]
	: [
			MATERIAL_PROFILE,
			MATERIAL_CUTOUT_PROFILE,
			MATERIAL_GLOW_PROFILE,
			MATERIAL_SOLID_WOOD_PROFILE,
			MATERIAL_CRAFT_SURFACE_PROFILE,
			MATERIAL_OPTICAL_SOLID_PROFILE,
		];

/** The family of one discriminator, or `null` for a profile this build refuses. */
export function materialFamily(profile: unknown): MaterialFamily | null {
	if (profile === MATERIAL_PROFILE) return 'opaque';
	if (profile === MATERIAL_CUTOUT_PROFILE) return 'cutout';
	if (profile === MATERIAL_GLOW_PROFILE) return 'glow';
	if (profile === MATERIAL_SOLID_WOOD_PROFILE) return 'solid-wood';
	if (profile === MATERIAL_CRAFT_SURFACE_PROFILE) return 'craft-surface';
	if (profile === MATERIAL_THIN_PANE_PROFILE && THIN_PANE_ADMITTED) return 'thin-pane';
	if (profile === MATERIAL_OPTICAL_SOLID_PROFILE) return 'optical-solid';
	return null;
}

/** Whether the exact discriminator is admitted at all. */
export function isAdmittedMaterialProfile(profile: unknown): boolean {
	return materialFamily(profile) !== null;
}

/** The capability a consumer declares for one admitted profile. */
export function materialFamilyCapability(profile: string): { id: string; version: string } | null {
	const family = materialFamily(profile);
	if (family === null) return null;
	if (family === 'solid-wood') return MATERIAL_SOLID_WOOD_CAPABILITY;
	if (family === 'craft-surface') return MATERIAL_CRAFT_SURFACE_CAPABILITY;
	if (family === 'optical-solid') return MATERIAL_OPTICAL_SOLID_CAPABILITY;
	return {
		id: `pbr-${family === 'opaque' ? 'metallic-roughness' : family}`,
		version: '1',
	};
}

/**
 * The capability required in `resource:material` dependency locks for `profile`.
 * Preserves `pbr-metallic-roughness@1` for all existing `pbr-*` definitions
 * while locking `solid-wood/v1` to `solid-wood@1` and `craft-surface/v1` to
 * `craft-surface@1`.
 */
export function expectedMaterialLockCapability(profile: string): {
	readonly id: string;
	readonly version: string;
} {
	const family = materialFamily(profile);
	if (family === 'solid-wood') return MATERIAL_SOLID_WOOD_CAPABILITY;
	if (family === 'craft-surface') return MATERIAL_CRAFT_SURFACE_CAPABILITY;
	if (family === 'thin-pane') return { id: 'pbr-thin-pane', version: '1' };
	if (family === 'optical-solid') return MATERIAL_OPTICAL_SOLID_CAPABILITY;
	return { id: 'pbr-metallic-roughness', version: '1' };
}

/** Whether a family is a procedural 3D craft family that binds a material frame. */
export function familyBindsMaterialFrame(family: MaterialFamily | null): boolean {
	return family === 'solid-wood' || family === 'craft-surface';
}

/** Whether a family reads any map at all. */
export function familyReadsMaps(family: MaterialFamily): boolean {
	return (
		family !== 'thin-pane' &&
		family !== 'optical-solid' &&
		family !== 'solid-wood' &&
		family !== 'craft-surface'
	);
}

/** The map roles a family may bind. A family with no map reads names none. */
export function familyMapRoles(family: MaterialFamily): readonly MapRole[] {
	return familyReadsMaps(family) ? ['color', 'normal', 'roughness', 'metalness', 'occlusion'] : [];
}

/**
 * The roles a family **requires** to be drawable.
 *
 * A cutout is only a cutout when its base-colour carrier is an admitted mapped
 * RGBA image: without one, the alpha channel that decides coverage does not
 * exist. Every other family requires no map.
 */
export function familyRequiredMapRoles(family: MaterialFamily): readonly MapRole[] {
	return family === 'cutout' ? ['color'] : [];
}

/**
 * The target representations a family can be drawn on.
 *
 * Cutout coverage must be identical for colour, depth and shadow, so it starts
 * on the native representations this app owns — primitives, native Forms and
 * Layout surfaces — whose transformed UV0 is the same chart in every pass. An
 * imported model's remap keeps its opaque route.
 */
export function familyAdmitsRepresentation(
	family: MaterialFamily,
	representation: 'native' | 'imported',
): boolean {
	if (family === 'cutout') return representation === 'native';
	// A qualified pane needs the app's own evaluated planar surface and its
	// single transformed UV-free interface; an imported remap keeps its opaque
	// route rather than becoming a pane no producer admitted.
	if (family === 'thin-pane') return representation === 'native';
	// A solid is admitted on any representation; each occurrence's evaluated
	// geometry must still pass G3's closed, oriented two-manifold qualification
	// before any producer treats it as a volume boundary.
	return true;
}

/**
 * One recipe's map bindings.
 *
 * The only way generic code reaches a recipe's maps, so a family with no map
 * reads cannot be read as if it had an empty map set.
 */
export function recipeMapBindings(recipe: Recipe): PbrSurfaceRecipe['maps'] | undefined {
	const family = materialFamily(recipe.profile);
	if (family === null || !familyReadsMaps(family)) return undefined;
	return (recipe as PbrSurfaceRecipe).maps;
}

/** One recipe's canonical signal identity, for diagnostics and delivery. */
export function recipeProfileOf(recipe: Recipe): string {
	return recipe.profile;
}

/** The digest set one recipe binds, keyed by content identity. */
export function recipeDigests(recipe: Recipe): readonly Hash[] {
	const maps = recipeMapBindings(recipe);
	if (maps === undefined) return [];
	const digests = new Set<Hash>();
	for (const binding of Object.values(maps)) {
		if (binding !== undefined) digests.add(binding.image);
	}
	return [...digests];
}
