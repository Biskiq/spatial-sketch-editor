/**
 * The material descriptor: plain data, one canonical key.
 *
 * A descriptor says **what a world surface looks like**, never how to build it.
 * It is the portability seam the rendering contract names: the material
 * store turns one into a Three material today, and a future node-material
 * backend replaces that construction step and nothing above it.
 *
 * This module is deliberately dependency-free — no Three, no Svelte, no content
 * catalogue, no authored-unit reader. `render-layer-boundary` asserts that, and
 * `material-factory-boundary` asserts the constructors live only in the store.
 *
 * ## The key
 *
 * `materialKey` serialises a descriptor in a fixed field order with every
 * omitted field normalised to the value the constructor would have used. Two
 * things follow, and both are tested:
 *
 * - **Order-independent.** The key is built from named fields in a fixed order,
 *  so two descriptors with the same values in a different property order are
 *  the same key.
 * - **Default-equivalent.** `toneMapped` absent and `toneMapped: true` are the
 *  same key, because they are the same material. A key that told them apart
 *  would hand one look two instances, which is the defect this store removes.
 *
 * Colours are normalised to lowercase `#rrggbb`. A numeric `0xff2fd4` and the
 * string `'#ff2fd4'` produce one key for the same colour. Only those two forms
 * are accepted: every call site in this repository writes one of them, and a
 * silent fallback for a third spelling is how a key stops being a proof.
 */

/**
 * An `optical-solid/v1` recipe as the store reads it: the project-model
 * recipe is structurally one (the descriptor imports nothing).
 */
export type OpticalSolidDescriptor = {
	readonly transmittance: readonly [number, number, number];
	readonly distance: number;
	readonly refraction:
		| { readonly kind: 'constant'; readonly ior: number }
		| { readonly kind: 'cauchy'; readonly a: number; readonly b: number };
	readonly roughness: number;
};

/** A colour as Three accepts it at the constructor: a packed RGB number or `#rgb`/`#rrggbb`. */
export type MaterialColor = number | string;

/** A resolve-time Treatment, render-local so a representation reads no authored truth. */
export type MaterialTreatment = 'flat-colour' | 'clay';

/**
 * The frozen Treatment constants. They live in this dependency-free module so the
 * one material store can apply them without importing the resolver or a content
 * barrel; `render/materials/treatment.ts` re-exports them for resolve-time use.
 */
export const FLAT_MIN_ROUGHNESS = 0.6;
export const CLAY_COLOR = '#d6d3cd';
export const CLAY_ROUGHNESS = 0.9;

/**
 * The texture slots a world surface may bind, in the one order every key uses.
 *
 * This is the same five slots the authored material catalogue names; the union
 * lives here so a descriptor can carry texture identity without importing a
 * content module (this module has no imports at all, by design).
 */
export type MaterialTextureSlotKey =
	| 'map'
	| 'normalMap'
	| 'roughnessMap'
	| 'aoMap'
	| 'metalnessMap';

export const MATERIAL_TEXTURE_SLOTS: readonly MaterialTextureSlotKey[] = [
	'map',
	'normalMap',
	'roughnessMap',
	'aoMap',
	'metalnessMap',
];

/**
 * One texture-variant identity per bound slot. The value is the variant key the
 * texture store issued — plain text, so two looks that bind the same loaded
 * variant produce the same material key.
 */
export type MaterialTextureKeys = Readonly<Partial<Record<MaterialTextureSlotKey, string>>>;

/** The five portable map roles; a sampled Finish lowers to these. */
export type FinishMapRole = 'color' | 'normal' | 'roughness' | 'metalness' | 'occlusion';

/**
 * One role's sampling instruction inside a descriptor.
 *
 * `view` names the acquired GPU view the sample graph reads; the view is supplied
 * beside the descriptor through `MaterialStore.acquire`, never carried here. The
 * affine transform lives in the sample graph, so rotating a map needs no second
 * uploaded bitmap.
 */
export type FinishSamplingPlanEntry = {
	readonly role: FinishMapRole;
	readonly view: string;
	readonly uvSet: 0 | 1;
	/** `legacy` samples row `1−v`; `gltf` samples row `v`. */
	readonly origin: 'legacy' | 'gltf';
	readonly repeat: readonly [number, number];
	readonly rotation: number;
	readonly offset: readonly [number, number];
	readonly convention?: '+Y' | '-Y';
	readonly component?: 'r' | 'g' | 'b' | 'a';
	readonly invert?: boolean;
};

/**
 * The sampled v1 plan on a standard descriptor. Its presence is what selects the
 * node-material path; an untextured or legacy descriptor keeps the stock
 * constructor and its exact canonical key.
 */
export type StandardFinishPlan = {
	/** The family discriminator the plan was bound under. */
	readonly profile: string;
	readonly entries: readonly FinishSamplingPlanEntry[];
	/** `1 + strength × (sample − 1)` on indirect lighting. */
	readonly occlusionStrength: number;
	/** The normalized signed normal strength; the convention supplies the Y sign. */
	readonly normalScale: number;
	/**
	 * The plan is a carrier-alpha silhouette only.
	 *
	 * A Flat/Clay Treatment replaces every appearance signal, but a cutout's
	 * coverage is geometry, not appearance: the colour role's alpha must still
	 * decide the drawn, depth and shadow silhouette. When set, the colour sample
	 * contributes only its alpha; its decorative RGB never tints the treated
	 * colour.
	 */
	readonly carrierAlphaOnly?: true;
};

type V3 = readonly [number, number, number];
type M3 = readonly [number, number, number, number, number, number, number, number, number];

/** The C1 stock-frame fields every fabrication-aware plan carries (solid wood, craft). */
export type MaterialFramePlan = {
	readonly space: 'local' | 'world';
	readonly metricScale: V3;
	readonly originMeters: V3;
	readonly invBasis: M3;
	readonly fibreUnit: V3;
	readonly transformParity: 1 | -1;
	readonly orientationStatus?: 'defined' | 'ambiguous-roll' | 'undefined-orientation';
	readonly orientationReason?: string;
	readonly coordinateMode?: 'euclidean' | 'wall-development';
	readonly chainageSign?: 1 | -1;
};

export type SolidWoodMaterialPlan = MaterialFramePlan & {
	readonly profile: 'solid-wood/v1';
	/** X2 miniature variant: scales the metric stock coordinate q (>0); absent is authored. */
	readonly presentationDetailScale?: number;
	readonly earlywoodColor: V3;
	readonly latewoodColor: V3;
	readonly ringSpacingMeters: number;
	readonly latewoodFraction: number;
	readonly ringWobbleMeters: number;
	readonly wobbleFrequency: number;
	readonly fibreStretch: number;
	readonly poreStrength: number;
	readonly rayStrength: number;
	readonly grainNormalStrength: number;
	readonly bevelRadiusMeters: number;
	readonly roughness: readonly [number, number];
	readonly tangentMode: 'wood-fibre' | 'circumferential' | 'isotropic';
	readonly anisotropyStrength: number;
	readonly phaseOffset: number;
	readonly colorShift: number;
	readonly roughnessShift: number;
	readonly noiseOffset: V3;
	/** Evaluator relief constants, resolved by the builder: the store imports no project-model. */
	readonly relief: {
		readonly ringRelief: number;
		readonly poreRelief: number;
		readonly noiseDerivativeVariance: number;
		readonly ringDerivativeMinWidth: number;
		readonly slopeMax: number;
		readonly ringDerivativeMeanSquare: number; // of this plan's latewood fraction
	};
	readonly bevelShape?:
		| { readonly kind: 'box'; readonly halfExtents: V3; readonly center?: V3 }
		| {
				readonly kind: 'cylinder';
				readonly radiusMeters: number;
				readonly halfHeightMeters: number;
		  };
};

export type CraftFramePlan = MaterialFramePlan & {
	readonly tangentMode: 'wood-fibre' | 'circumferential';
	readonly bevelRadiusMeters: 0;
};

/** C2 · `craft-surface/v1` raster plan; linear colours, negative anisotropy widens across. */
export type CraftSurfaceMaterialPlan = {
	readonly profile: 'craft-surface/v1';
	readonly wettable?: {
		readonly porous: boolean;
		readonly uptake: number;
		readonly saturation?: number;
	};
	readonly substrate: 'timber' | 'ceramic' | 'metal' | 'cloth';
	readonly solidWood?: SolidWoodMaterialPlan; // timber: C1 owns colour, roughness, frame
	readonly frame?: CraftFramePlan; // other substrates: the authored stock frame
	readonly color: V3; // ceramic body, metal F0 or cloth warp
	readonly ior: number;
	readonly roughness: number;
	readonly anisotropy: number;
	readonly cloth?: {
		readonly weftColor: V3;
		readonly gapColor: V3;
		readonly pitchMeters: readonly [number, number];
		readonly coverage: readonly [number, number];
	};
	readonly coat?: { readonly weight: number; readonly roughness: number };
	readonly sheen?: { readonly color: V3; readonly roughness: number };
};

export type StandardMaterialDescriptor = {
	readonly kind: 'standard';
	readonly polygonOffset?: readonly [factor: number, units: number];
	readonly color: MaterialColor;
	readonly roughness: number;
	readonly metalness: number;
	/** Emitted colour; absent means black, as the constructor does. */
	readonly emissive?: MaterialColor;
	/** How much of `emissive` shows unlit; absent means 1. */
	readonly emissiveIntensity?: number;
	/**
	 * Emitted **linear-light** RGB for a Glow surface.
	 *
	 * Authored Glow and a linked Glow both compute their emission once, in linear
	 * light, and hand it to the constructor without a second sRGB round trip.
	 *
	 * The value is deliberately **not** part of `materialKey`: an emission edit is
	 * a uniform change on the surface that already exists, never a new identity.
	 * Which surface owns the uniform is `glowKey`; the current value is applied on
	 * acquire and updated in place by the representation that owns the lease.
	 * `emissiveIntensity` is not applied to this field — the factor is already
	 * inside the value.
	 */
	readonly emissiveLinear?: readonly [number, number, number];
	/**
	 * The stable owner of this surface's emission uniform.
	 *
	 * Two surfaces with different owners must never share one material, or an
	 * emission edit on one fixture would relight another. Because only the owner —
	 * not the emitted value — participates in the key, a linked fixture keeps one
	 * material while its emitter moves, dims or changes colour.
	 */
	readonly glowKey?: string;
	/** Absent means `true`, as Three's default. */
	readonly toneMapped?: boolean;
	/** Absent means `false`, as Three's default. */
	readonly wireframe?: boolean;
	/**
	 * The normal map's `(x, y)` scale; absent means Three's `(1, 1)`. A negative
	 * `y` flips green, which is what the authored `normalFlipY` writes.
	 */
	readonly normalScale?: readonly [number, number];
	/**
	 * The sampled metallic–roughness plan; absent keeps the stock constructor. When
	 * present, `textures` is absent: the plan's views are the only sampling inputs
	 * and the stock map slots stay empty to prevent a second multiply or decode.
	 */
	readonly finish?: StandardFinishPlan;
	readonly solidWood?: SolidWoodMaterialPlan;
	readonly craftSurface?: CraftSurfaceMaterialPlan;
	/**
	 * The qualified thin-pane interface (T2 G2).
	 *
	 * Present only on a surface the material store must realize as an optical
	 * sheet: the store builds the one production pane material, which samples the
	 * frame's resolved background and reflected view. The colour is an optical
	 * filter in linear light and the roughness is the qualified lobe width. A
	 * pane has no maps, metalness, emission or transmission scalar, so it can
	 * never enter an opaque transport path by accident.
	 */
	readonly thinPane?: { readonly colour: string; readonly roughness: number };
	/**
	 * A qualified `optical-solid/v1` boundary (T2 G3).
	 *
	 * The store realizes it as the one optical-solid material: a navigation
	 * refraction preview for the raster and a plain-data medium tag V1 reads.
	 * Settled pixels whose primary ray meets the solid are G3's.
	 */
	readonly opticalSolid?: OpticalSolidDescriptor;
	/**
	 * The cutout coverage threshold: a fragment is covered when the carrier's
	 * sampled alpha is above this value.
	 *
	 * It is the same number the colour, depth and shadow passes read, because
	 * r187's shadow nodes already sample `colorNode.a` and copy `alphaTest` to the
	 * shadow-pass material. Blend stays off and depth writes stay on, so a covered
	 * fragment writes depth exactly as an opaque one does. Absent keeps the opaque
	 * key byte for byte.
	 */
	readonly alphaTest?: number;
	/**
	 * Bound texture variants by slot; absent means an untextured surface. A
	 * descriptor that names a slot is constructed with that slot's maps, so an
	 * untextured acquire can never stand in for a textured key.
	 */
	readonly textures?: MaterialTextureKeys;
	/**
	 * `false` exempts the surface from the Canvas's slice clipping, as the basic
	 * family already allows. An inspection swatch is never part of the cut World.
	 */
	readonly clip?: false;
	/**
	 * The descriptor of the **cutaway twin**: the same surface, driven by the
	 * StageClip's live cutaway top instead of the constant never-cut value.
	 *
	 * The flag participates in the canonical key exactly like `clip: false`, so a
	 * twin and its normal sibling can never share one instance. It is not a second
	 * material system: the shader program is the same (`biskiq.slice-clip@2`), and
	 * the only difference is which uniform object the fragment test reads.
	 */
	readonly cutaway?: true;
};

export type BasicMaterialDescriptor = {
	readonly kind: 'basic';
	readonly color: MaterialColor;
	/**
	 * A scene-linear colour applied without 8-bit quantization, in the renderer's
	 * working space. A G1 luminous face carries its panel's radiance in nits
	 * (Lᵥ = Φ/(πA)), which no sRGB hex can represent; absent keeps `color` exactly.
	 */
	readonly linear?: readonly [number, number, number];
	readonly wireframe?: boolean;
	readonly toneMapped?: boolean;
	/** Absent means `false`: the geometry's colour attribute is ignored. */
	readonly vertexColors?: boolean;
	/** Absent means `true`, as Three's default. */
	readonly depthWrite?: boolean;
	/**
	 * `false` exempts the surface from the Canvas's slice clipping planes.
	 *
	 * It exists for the environment ground, which is not part of the model a Slice
	 * inspects: a finite depth must never remove the world under the creator's feet.
	 * Absent means the surface is clipped like every other world surface.
	 */
	readonly clip?: false;
	/** The cutaway twin (see `StandardMaterialDescriptor.cutaway`). */
	readonly cutaway?: true;
};

/**
 * A Lambert surface. Gate A names `MeshLambertMaterial` as the approved
 * artwork baseline; the environment ground uses it too.
 *
 * `map` is the identity of the one loaded texture the surface binds, never a
 * texture object: an artwork names its decoded image by the texture's own id, so
 * equal images share one material and a replaced source cannot reuse a material
 * that still binds the old texture.
 */
/** How a material receives the spatial skylight: an ordinary surface, or the one exterior ground. */
export type SkylightRole = 'surface' | 'exterior-ground';

/**
 * A descriptor's skylight role, or `null`. Every Slice-clipped world surface is
 * an ordinary receiver; `clip: false` alone never makes one. Of the unclipped
 * surfaces only the declared exterior ground receives, through the receiver's
 * exterior-ground read and never as an LF5/LF6 participant.
 */
export function skylightRole(descriptor: MaterialDescriptor): SkylightRole | null {
	if (descriptor.kind === 'lambert' && descriptor.skylight === 'exterior-ground')
		return 'exterior-ground';
	return 'clip' in descriptor && descriptor.clip === false ? null : 'surface';
}

export type LambertMaterialDescriptor = {
	readonly kind: 'lambert';
	/** Absent means white, as the constructor does. */
	readonly color?: MaterialColor;
	readonly map?: string;
	/** Absent means `false`. */
	readonly transparent?: boolean;
	/** Absent means 1. */
	readonly opacity?: number;
	/** Absent means `true`. */
	readonly depthWrite?: boolean;
	/** Absent means `false`. */
	readonly vertexColors?: boolean;
	/** Editor-only surfaces stay legible through atmospheric haze. */
	readonly fog?: false;
	/** `false` exempts the surface from the Canvas's slice clipping planes. */
	readonly clip?: false;
	/**
	 * `'exterior-ground'` declares the World environment's lit ground: the one
	 * unclipped surface that receives the spatial skylight, through the receiver's
	 * exterior-ground read (open sky only outside the LF5 lattice and the World's
	 * footprint). Absent keeps the clip-derived behaviour.
	 */
	readonly skylight?: 'exterior-ground';
	/** The cutaway twin (see `StandardMaterialDescriptor.cutaway`). */
	readonly cutaway?: true;
	/**
	 * The alpha threshold of this surface's **cast shadow** silhouette.
	 *
	 * A transparent image blends every texel in the colour pass, so an
	 * `alphaTest` on the surface would discard its soft edge. r187's shadow pass
	 * instead reads a material mask: texels above this threshold cast, the rest do
	 * not. Absent means no shadow mask, which is every opaque surface.
	 */
	readonly shadowAlpha?: number;
};

/**
 * A shadow-catcher surface. `polygonOffset` is normalised as a boolean: Three
 * only reads the factor and units when it is set, so a descriptor that names
 * them without setting it is the same material as one that omits them.
 */
export type ShadowMaterialDescriptor = {
	readonly kind: 'shadow';
	readonly opacity?: number;
	readonly depthWrite?: boolean;
	readonly polygonOffset?: boolean;
	readonly polygonOffsetFactor?: number;
	readonly polygonOffsetUnits?: number;
};

/**
 * A surface of an imported model. Its identity is the asset, the mesh and
 * slot it sits on, and the remap it wears: `remap` absent means the asset's own
 * material, cloned once by the store; present means the resolved look, which
 * replaces the imported material on that mesh. N instances of one model therefore
 * hold one material per (mesh, slot, remap) rather than one each.
 */
export type ImportedMaterialDescriptor = {
	readonly kind: 'imported';
	/**
	 * The resolve-time Treatment the store applies to this asset's own material.
	 * Absent is Natural and exactly today's key, clone and lease counts. A `remap`
	 * carries its Treatment in the resolved look instead, so it is never set here.
	 */
	readonly treatment?: MaterialTreatment;
	/**
	 * A per-owner emission uniform on the asset's own material, for the exact
	 * primitive a linked Glow emits on. Present only for a receiver primitive; the
	 * other primitives keep the shared asset key and their authored appearance.
	 */
	readonly glowKey?: string;
	/** The current linear emission, applied to the clone; not part of the key. */
	readonly emissiveLinear?: readonly [number, number, number];
	/** The approved asset bytes' identity (the URL the loader was given). */
	readonly asset: string;
	/** The mesh's index in the source hierarchy's depth-first Mesh order. */
	readonly mesh: number;
	/** The material slot on that mesh; `0` for a single material. */
	readonly slot: number;
	/**
	 * Always explicit. A look that names `false` overrides a source whose own material
	 * draws wireframe, so the source's flag never decides identity or appearance.
	 */
	readonly wireframe: boolean;
	/** The resolved look that replaces the imported material, if any. */
	readonly remap?: Omit<StandardMaterialDescriptor, 'kind'>;
};

export type MaterialDescriptor =
	| StandardMaterialDescriptor
	| BasicMaterialDescriptor
	| LambertMaterialDescriptor
	| ShadowMaterialDescriptor
	| ImportedMaterialDescriptor;

/** Whether a standard descriptor is built from node plans (sampled, wood or craft). */
export function hasNodePlan(descriptor: StandardMaterialDescriptor): boolean {
	return (
		descriptor.finish !== undefined ||
		descriptor.solidWood !== undefined ||
		descriptor.craftSurface !== undefined
	);
}
