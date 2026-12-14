/**
 * `pbr-metallic-roughness/v1` wire vocabulary.
 *
 * This module is the portable grammar for a material **definition** and the
 * sparse **instance overrides** that sit on top of it. It is deliberately
 * runtime-safe: editor, API and visitor all read the same values, and the
 * module has no dependency on Three, Svelte or the editor.
 *
 * A recipe carries portable signal meanings, not Biskiq identities:
 *
 * - `color` is an opaque sRGB `#rrggbb` factor.
 * - map images are content digests (`Maps<Hash>`), never local texture ids, so
 *  the same recipe in two projects with different local ids has one identity.
 * - `mapping` states the coordinate intent of the whole set; a binding may
 *  carry its own mapping instead.
 *
 * The canonical form (see `recipe.ts`) always carries every scalar property and
 * a `maps` object, even when empty. Only those normalized bytes determine the
 * recipe revision.
 */

import {
	MATERIAL_CUTOUT_PROFILE,
	MATERIAL_GLOW_PROFILE,
	MATERIAL_PROFILE,
	MATERIAL_SOLID_WOOD_PROFILE,
	MATERIAL_CRAFT_SURFACE_PROFILE,
	MATERIAL_THIN_PANE_PROFILE,
	MATERIAL_OPTICAL_SOLID_PROFILE,
	materialFamily,
	type MaterialFamily,
} from './family';
import type { SolidWoodRecipe } from './solid-wood';
import type { CraftSurfaceRecipe } from './craft-surface';

/** The one frozen material family and evaluator version. */
export { MATERIAL_PROFILE };
export type MaterialProfile = typeof MATERIAL_PROFILE;

/** The capability a consumer declares for a material resource. */
export const MATERIAL_CAPABILITY = {
	id: 'pbr-metallic-roughness',
	version: '1',
} as const;

/**
 * The frozen untextured catalogue base. A resource-backed Finish always names a
 * `materialId`, and this base is the neutral one it uses. It is technical: it is
 * excluded from creator-facing catalogue counts.
 */
export const MATERIAL_NEUTRAL_BASE_ID = 'pbr-neutral-v1' as const;
export type MaterialNeutralBaseId = typeof MATERIAL_NEUTRAL_BASE_ID;

/** A lowercase `sha256-<64 hex>` content identity. */
export type Hash = string;

/** One project texture record, or one allowlisted immutable shipped texture. */
export type LocalImage = { readonly textureId: string } | { readonly shipped: string };

/** Authored physical tiling: one tile's real size, rotation and shift. */
export type Metric = {
	readonly tileMeters: readonly [number, number];
	/** Radians about the UV centre, normalized to [0, 2π). */
	readonly rotation: number;
	/** Shift in tile fractions, each normalized to [0, 1). */
	readonly offset: readonly [number, number];
};

/**
 * The coordinate intent of a set or one binding.
 *
 * - `target` uses the target's metric basis when it has one and identity UV0
 *  otherwise (a legacy model remap).
 * - `surface` requires a metric basis and refuses without one.
 * - `uv` reads the named native UV set directly with the authored repeat.
 */
export type TargetMapping = { readonly kind: 'target'; readonly metric: Metric };
export type SurfaceMapping = { readonly kind: 'surface'; readonly metric: Metric };
export type UvMapping = {
	readonly kind: 'uv';
	readonly set: 0 | 1;
	readonly repeat: readonly [number, number];
	/** Radians about the UV centre, normalized to [0, 2π). */
	readonly rotation: number;
	/** Shift in tile fractions, each normalized to [0, 1). */
	readonly offset: readonly [number, number];
};
export type Mapping = TargetMapping | SurfaceMapping | UvMapping;

export type Colour<I> = {
	readonly image: I;
	/** Absent follows the set mapping. */
	readonly mapping?: Mapping;
};

export type NormalConvention = '+Y' | '-Y';

export type Normal<I> = {
	readonly image: I;
	readonly convention: NormalConvention;
	/** Absent follows the set mapping. */
	readonly mapping?: Mapping;
};

export const SCALAR_COMPONENTS = ['r', 'g', 'b', 'a'] as const;
export type ScalarComponent = (typeof SCALAR_COMPONENTS)[number];

export type Scalar<I> = {
	readonly image: I;
	readonly component: ScalarComponent;
	readonly invert: boolean;
	/** Absent follows the set mapping. */
	readonly mapping?: Mapping;
};

export const MATERIAL_MAP_ROLES = [
	'color',
	'normal',
	'roughness',
	'metalness',
	'occlusion',
] as const;
export type MapRole = (typeof MATERIAL_MAP_ROLES)[number];

export type Maps<I> = {
	readonly color?: Colour<I>;
	readonly normal?: Normal<I>;
	readonly roughness?: Scalar<I>;
	readonly metalness?: Scalar<I>;
	readonly occlusion?: Scalar<I>;
};

/**
 * The opaque PBR surface signals every physical family shares.
 *
 * A family variant adds only its own keys to this set; the readers reuse the
 * same clauses, so a recipe that is opaque today keeps exactly its bytes.
 */
export type PbrSurfaceRecipe = {
	readonly color: string;
	readonly roughness: number;
	readonly metalness: number;
	readonly occlusionStrength: number;
	readonly normalScale: number;
	readonly mapping: Mapping;
	readonly maps: Maps<Hash>;
};

/** The frozen opaque family: exactly the pre-P7 grammar and identity. */
export type OpaqueRecipe = PbrSurfaceRecipe & {
	readonly profile: typeof MATERIAL_PROFILE;
};

/** Opaque PBR plus a required finite coverage threshold in (0, 1]. */
export type CutoutRecipe = PbrSurfaceRecipe & {
	readonly profile: typeof MATERIAL_CUTOUT_PROFILE;
	readonly alphaCutoff: number;
};

/** Opaque PBR plus the declared linear emission (colour once converted). */
export type GlowRecipe = PbrSurfaceRecipe & {
	readonly profile: typeof MATERIAL_GLOW_PROFILE;
	/** Canonical sRGB `#rrggbb`; converted once at evaluation. */
	readonly emissionColor: string;
	/** Finite, in [0, 1]. */
	readonly emissionStrength: number;
};

/**
 * The conditional thin-pane grammar: literal colour and roughness only.
 *
 * It has no maps, metalness, alpha blending, volume, shadow tint or nesting, so
 * a pane cannot become a general glass authoring surface. The reader refuses it
 * until the optical lane is admitted.
 */
export type ThinPaneRecipe = {
	readonly profile: typeof MATERIAL_THIN_PANE_PROFILE;
	readonly color: string;
	/** Finite, in [0, 0.2]. */
	readonly roughness: number;
};

/** A wavelength-dependent index of refraction, or a constant one. */
export type OpticalSolidRefraction =
	| { readonly kind: 'constant'; readonly ior: number }
	/** Cauchy n(λ) = a + b / λ², λ in micrometres, b in µm². */
	| {
			readonly kind: 'cauchy';
			readonly a: number;
			readonly b: number;
			readonly unit: 'micrometre';
	  };

/**
 * `optical-solid/v1` (T2 G3): one homogeneous dielectric volume bounded by a
 * closed, consistently oriented surface. It has no maps and no surface lobe:
 * every response is the interface's Fresnel/microfacet scattering and Beer
 * absorption inside, evaluated by G3 on actual geometry.
 */
export type OpticalSolidRecipe = {
	readonly profile: typeof MATERIAL_OPTICAL_SOLID_PROFILE;
	/** Linear transmittance per channel over `distance`, each in [0, 1]; 0 is opaque in that band. */
	readonly transmittance: readonly [number, number, number];
	/** The reference path length for `transmittance`, metres, in (0, 1000]. */
	readonly distance: number;
	readonly refraction: OpticalSolidRefraction;
	/** Perceptual microfacet roughness in [0, 1]; below r187's floor the interface is smooth. */
	readonly roughness: number;
};

/**
 * One normalized recipe. Every field is present after `readRecipe`; `maps` is
 * an empty object when no map is bound.
 *
 * The conditional pane grammar is deliberately outside this union: it is not
 * admitted to any persisted or user-facing path until its optical lane passes,
 * so no consumer can accidentally read a pane as a physical surface.
 */
export type Recipe =
	| OpaqueRecipe
	| CutoutRecipe
	| GlowRecipe
	| ThinPaneRecipe
	| OpticalSolidRecipe
	| SolidWoodRecipe
	| CraftSurfaceRecipe;

/** The 2D-mapped PBR families: the only recipes that carry `maps` and `mapping`. */
export type PbrRecipe = OpaqueRecipe | CutoutRecipe | GlowRecipe;

/** Procedural 3D craft families: colour/roughness overrides and a 3D material frame. */
export type ProceduralRecipe = SolidWoodRecipe | CraftSurfaceRecipe;

/** Whether one recipe is a 2D-mapped PBR family (the guard every map reader uses). */
export function isPbrRecipe(recipe: Recipe): recipe is PbrRecipe {
	return (
		recipe.profile === MATERIAL_PROFILE ||
		recipe.profile === MATERIAL_CUTOUT_PROFILE ||
		recipe.profile === MATERIAL_GLOW_PROFILE
	);
}

/** Whether one recipe is the qualified thin-pane family (no maps, no surface grammar). */
export function isThinPaneRecipe(recipe: Recipe): recipe is ThinPaneRecipe {
	return recipe.profile === MATERIAL_THIN_PANE_PROFILE;
}

/** Whether one recipe is the G3 closed solid dielectric family. */
export function isOpticalSolidRecipe(recipe: Recipe): recipe is OpticalSolidRecipe {
	return recipe.profile === MATERIAL_OPTICAL_SOLID_PROFILE;
}

/** Whether one recipe is an optical interface (a pane or a solid): no maps, no surface grammar. */
export function isOpticalInterfaceRecipe(
	recipe: Recipe,
): recipe is ThinPaneRecipe | OpticalSolidRecipe {
	return isThinPaneRecipe(recipe) || isOpticalSolidRecipe(recipe);
}

/** Whether one recipe is a procedural 3D craft family (no maps, a 3D material frame). */
export function isProceduralRecipe(recipe: Recipe): recipe is ProceduralRecipe {
	return (
		recipe.profile === MATERIAL_SOLID_WOOD_PROFILE ||
		recipe.profile === MATERIAL_CRAFT_SURFACE_PROFILE
	);
}

export type CatalogueBaseRef = { readonly catalogue: string };
export type MaterialBaseRef = { readonly material: Hash };
export type FinishBase = CatalogueBaseRef | MaterialBaseRef;

/** A colour override: a literal or a follower of one palette slot. */
export type FinishColor = string | { readonly slot: string };

/**
 * A sparse instance override. An absent field inherits the complete base value;
 * `null` explicitly disables one map. A present factor equal to its base
 * remains authored, so inspection can report provenance.
 */
export type OverrideMaps = {
	readonly color?: Colour<LocalImage> | null;
	readonly normal?: Normal<LocalImage> | null;
	readonly roughness?: Scalar<LocalImage> | null;
	readonly metalness?: Scalar<LocalImage> | null;
	readonly occlusion?: Scalar<LocalImage> | null;
};

export type FinishOverrides = {
	readonly color?: FinishColor;
	readonly roughness?: number;
	readonly metalness?: number;
	readonly occlusionStrength?: number;
	readonly normalScale?: number;
	readonly mapping?: Mapping;
	readonly maps?: OverrideMaps;
};

/** One named Finish: a catalogue or resource base plus sparse overrides. */
export type Finish = {
	readonly id: string;
	readonly name: string;
	readonly base: FinishBase;
	/** Omitted when empty; an empty override container is never persisted. */
	readonly overrides?: FinishOverrides;
};

export type PaletteSlot = {
	readonly id: string;
	readonly name: string;
	readonly color: string;
};

/**
 * A verified image identity: the content digest plus its local source.
 *
 * `channels` is a **verified** container fact, not authored data: the storing
 * channel count the bytes were read with (`1` grey, `2` grey + alpha, `3` RGB,
 * `4` RGBA). It is recorded only by an authority that has actually inspected
 * those exact bytes, and it never enters a persisted format or a recipe digest.
 * Absence means "not verified here" — never "RGB only" — so a consumer that
 * needs alpha must treat absence as unknown and defer to its own byte check
 * rather than refusing.
 */
export type ResolvedImage = {
	readonly hash: Hash;
	readonly source: LocalImage;
	readonly channels?: 1 | 2 | 3 | 4;
};

export type ResolvedColour = {
	/** Null when the digest has no verified local pin. */
	readonly image: ResolvedImage | null;
	readonly mapping: Mapping;
};

export type ResolvedNormal = ResolvedColour & {
	readonly convention: NormalConvention;
};

export type ResolvedScalar = ResolvedColour & {
	readonly component: ScalarComponent;
	readonly invert: boolean;
};

export type ResolvedMaps = {
	readonly color?: ResolvedColour;
	readonly normal?: ResolvedNormal;
	readonly roughness?: ResolvedScalar;
	readonly metalness?: ResolvedScalar;
	readonly occlusion?: ResolvedScalar;
};

/** Where an effective value came from. */
export type ValueSource = 'base' | 'override' | 'disabled';

export type FieldProvenance = {
	readonly source: ValueSource;
	/** Present when the effective colour follows this palette slot. */
	readonly paletteSlot?: string;
};

export type ScalarField = 'color' | 'roughness' | 'metalness' | 'occlusionStrength' | 'normalScale';

export type FinishProvenance = {
	readonly color: FieldProvenance;
	readonly roughness: FieldProvenance;
	readonly metalness: FieldProvenance;
	readonly occlusionStrength: FieldProvenance;
	readonly normalScale: FieldProvenance;
	readonly mapping: FieldProvenance;
	readonly maps: Readonly<Record<MapRole, FieldProvenance>>;
};

/** The effective PBR surface signals every physical family shares. */
export type PbrBoundSurface = {
	readonly color: string;
	readonly roughness: number;
	readonly metalness: number;
	readonly occlusionStrength: number;
	readonly normalScale: number;
	readonly mapping: Mapping;
	readonly maps: ResolvedMaps;
	readonly provenance: FinishProvenance;
};

export type OpaqueBoundInputs = PbrBoundSurface & {
	readonly profile: typeof MATERIAL_PROFILE;
};

export type CutoutBoundInputs = PbrBoundSurface & {
	readonly profile: typeof MATERIAL_CUTOUT_PROFILE;
	readonly alphaCutoff: number;
};

export type GlowBoundInputs = PbrBoundSurface & {
	readonly profile: typeof MATERIAL_GLOW_PROFILE;
	readonly emissionColor: string;
	readonly emissionStrength: number;
};

/**
 * Resolved inputs for a `solid-wood/v1` Finish. Carries the full versioned
 * solid-wood source plus representative summary fields for flat/clay/legacy
 * consumers; `maps` is always empty.
 */
export type SolidWoodBoundInputs = PbrBoundSurface & {
	readonly profile: typeof MATERIAL_SOLID_WOOD_PROFILE;
	readonly solidWood: SolidWoodRecipe;
};

/**
 * Resolved inputs for a `craft-surface/v1` Finish: the effective recipe after
 * the admitted overrides, plus representative summary fields; `maps` is empty.
 */
export type CraftSurfaceBoundInputs = PbrBoundSurface & {
	readonly profile: typeof MATERIAL_CRAFT_SURFACE_PROFILE;
	readonly craftSurface: CraftSurfaceRecipe;
};

/**
 * The effective, untreated inputs of one Finish, discriminated by family.
 * Treatment is a render-layer concern; these values are what a Treatment starts
 * from and what inspection reports before treatment.
 */
export type BoundInputs =
	| OpaqueBoundInputs
	| CutoutBoundInputs
	| GlowBoundInputs
	| SolidWoodBoundInputs
	| CraftSurfaceBoundInputs;

/** The family of one resolved input, from the same authority as its recipe. */
export function boundInputsFamily(inputs: BoundInputs): MaterialFamily {
	const family = materialFamily(inputs.profile);
	if (family === null) throw new Error(`unadmitted material profile ${inputs.profile}`);
	return family;
}

/** A resolved input's map bindings, or `undefined` for a family with none. */
export function boundInputsMaps(inputs: BoundInputs): ResolvedMaps {
	return inputs.maps;
}

/** The metric UV basis and surface dimensions a `target`/`surface` mapping needs. */
export type TargetMetricBasis = {
	/**
	 * Metres spanned by one native UV unit, u and v. A metre chart is [1, 1]; a
	 * normalized chart spans the rendered surface in each unit.
	 */
	readonly uvMeters: readonly [number, number];
	/** Rendered surface dimensions in metres, for acceptance and tile counts. */
	readonly surfaceMeters: readonly [number, number];
};

/** Availability facts for one draw call or one replaced primitive. */
export type TargetDraw = {
	readonly drawKey: string;
	/** Native UV sets with a finite pair for every referenced vertex. */
	readonly uvSets: readonly (0 | 1)[];
	/** UV sets with at least one nonzero-area, non-singular tangent frame. */
	readonly normalFrameSets: readonly (0 | 1)[];
	/**
	 * The active range had malformed indices/groups/positions. An empty range is
	 * valid and contributes no requirement; malformed geometry is not authorable
	 * and must be repaired rather than treated as an empty draw.
	 */
	readonly invalidGeometry?: true;
};

/**
 * Derived target facts, never authored and never persisted. Enumerating the
 * actual triangles is the geometry adapter's job; qualification is pure.
 */
export type TargetFacts = {
	/** Stable subject identity (entity, surface or mesh use). */
	readonly subject: string;
	/** The geometry or asset revision these facts were derived from. */
	readonly geometryRevision: string;
	readonly metricBasis?: TargetMetricBasis;
	/**
	 * The retained representation that owns the resolved Finish. `native` is a
	 * primitive, a native Form or a Layout surface whose transformed UV0 is the
	 * same chart in the colour, depth and shadow passes; `imported` is an
	 * imported model's own geometry or remap. Absent means `native`, which is
	 * every pre-P7 caller.
	 */
	readonly representation?: 'native' | 'imported';
	/**
	 * A terminal qualification outcome from the host's analysis. `unsupported`
	 * means the approved bytes were read but cannot be represented by this
	 * profile (for example a model with no drawable meshes); `failed` means the
	 * approved bytes could not be read at all. Both are terminal reasons, never
	 * an indefinite pending target. Absent means the draws below are qualified.
	 */
	readonly analysis?: 'unsupported' | 'failed';
	/** Why the analysis is terminal; a UI-safe sentence, never a raw error. */
	readonly analysisReason?: string;
	readonly draws: readonly TargetDraw[];
};

/** One selected target whose geometry the host must qualify. */
export type TargetAnalysisRequest = {
	readonly subject: string;
	readonly domain: 'scene' | 'layout';
	/** Present for a Scene entity target; its id is also its subject. */
	readonly entityId?: string;
	/** Present for a Scene-owned Layout surface target. */
	readonly surface?: import('../scene').SceneSurfaceRef;
	/** The revision the host must analyse; another revision is not an answer. */
	readonly expectedGeometryRevision: string;
};

/** Facts derived by the host, keyed by the subject the caller selected. */
export type TargetAnalysis = (
	requests: readonly TargetAnalysisRequest[],
) => readonly TargetFacts[] | null;

/** One role's resolved sampling instruction for a bound draw. */
export type SamplingEntry = {
	readonly role: MapRole;
	readonly image: ResolvedImage;
	readonly uvSet: 0 | 1;
	/**
	 * Where the image's rows start. `legacy` is the repository's established
	 * TextureLoader upload convention and samples row `1−v`; `gltf` is an explicit
	 * glTF UV binding and samples row `v`.
	 */
	readonly origin: 'legacy' | 'gltf';
	readonly basis: 'metric' | 'identity';
	/** Multiplier applied to the target's native UVs, not a surface tile count. */
	readonly repeat: readonly [number, number];
	readonly rotation: number;
	readonly offset: readonly [number, number];
	readonly convention?: NormalConvention;
	readonly component?: ScalarComponent;
	readonly invert?: boolean;
};

/** A Finish bound to one qualified target. */
export type BoundFinish = {
	readonly subject: string;
	readonly geometryRevision: string;
	/** The family discriminator the binding was qualified under. */
	readonly profile: string;
	readonly samples: readonly SamplingEntry[];
	readonly draws: readonly string[];
};

/** The binding target: facts plus the revision the caller expects them at. */
export type BindingTarget = {
	readonly subject: string;
	/** Null means no analysis exists yet: the Finish is authorable but not drawable. */
	readonly facts: TargetFacts | null;
	/** When supplied, facts from another revision are stale and must be requalified. */
	readonly expectedGeometryRevision?: string;
	/**
	 * Assignment-local Align for this one target. Composed into the metric
	 * sampling before the role map's own repeat/rotation/offset; refused on a
	 * non-metric target.
	 */
	readonly alignment?: import('./alignment').MetricAlignment;
	/** Optional 3D material frame binding (admitted for craft families only). */
	readonly materialFrame?: import('./material-frame').MaterialFrameBinding;
};

export type FinishResolution = {
	/** Null only when the base itself cannot be read. */
	readonly inputs: BoundInputs | null;
	readonly issues: readonly import('./issues').MaterialIssue[];
};

export type FinishBinding = {
	readonly inputs: BoundInputs | null;
	readonly bound: BoundFinish | null;
	readonly issues: readonly import('./issues').MaterialIssue[];
};

/**
 * The runtime-only material index a scene preparation derives from the
 * resources unit. It is never serialized: a definition is reached by its
 * digest, and every digest maps to exactly one verified local image identity.
 */
export type MaterialRuntimeIndex = {
	readonly definitions: ReadonlyMap<Hash, Recipe>;
	/**
	 * Each definition's own image mappings, keyed by the definition digest. A
	 * binding is resolved through its definition, never through a flat hash table
	 * where an unrelated texture with the same bytes could win.
	 */
	readonly definitionImages: ReadonlyMap<Hash, readonly ResolvedImage[]>;
	/** Verified Scene texture pins, used for instance override bindings. */
	readonly images: readonly ResolvedImage[];
};
