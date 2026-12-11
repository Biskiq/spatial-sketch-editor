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

export type SolidWoodMaterialPlan = {
	readonly profile: 'solid-wood/v1';
	readonly space: 'local' | 'world';
	readonly metricScale: V3;
	readonly originMeters: V3;
	readonly invBasis: M3;
	readonly fibreUnit: V3;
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
	readonly transformParity: 1 | -1;
	readonly orientationStatus?: 'defined' | 'ambiguous-roll' | 'undefined-orientation';
	readonly orientationReason?: string;
	readonly coordinateMode?: 'euclidean' | 'wall-development';
	readonly chainageSign?: 1 | -1;
	readonly bevelShape?:
		| { readonly kind: 'box'; readonly halfExtents: V3 }
		| { readonly kind: 'cylinder'; readonly radiusMeters: number; readonly halfHeightMeters: number }
		| { readonly kind: 'extrude'; readonly boundsMin: V3; readonly boundsMax: V3 }
		| { readonly kind: 'wall'; readonly lengthMeters: number; readonly heightMeters: number };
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

function hex2(value: number): string {
	return value.toString(16).padStart(2, '0');
}

/** `#rrggbb`, lowercase, from the two forms a call site may write. */
export function canonicalColor(color: MaterialColor): string {
	if (typeof color === 'number') {
		if (!Number.isFinite(color) || color < 0 || color > 0xffffff) {
			throw new Error(`material descriptor colour ${color} is not a packed 24-bit RGB value`);
		}
		return `#${hex2((color >> 16) & 0xff)}${hex2((color >> 8) & 0xff)}${hex2(color & 0xff)}`;
	}
	const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
	if (match === null) {
		throw new Error(`material descriptor colour "${color}" is not #rgb or #rrggbb`);
	}
	const digits = match[1]!.toLowerCase();
	return digits.length === 3
		? `#${digits[0]!}${digits[0]!}${digits[1]!}${digits[1]!}${digits[2]!}${digits[2]!}`
		: `#${digits}`;
}

/** A number as its canonical key text; `-0` and `0` are the same value to Three. */
function num(value: number): string {
	if (!Number.isFinite(value)) throw new Error(`material descriptor value ${value} is not finite`);
	return String(value === 0 ? 0 : value);
}

/** A bound texture's identity, encoded so it cannot read as a field separator. */
function textureIdentity(map: string | undefined): string {
	return map === undefined ? '-' : encodeURIComponent(map);
}

function bool(value: boolean | undefined, fallback: boolean): string {
	return (value ?? fallback) ? '1' : '0';
}

/** One plan entry as canonical key text; every field the sample graph reads. */
function finishEntryKey(entry: FinishSamplingPlanEntry): string {
	return [
		entry.role,
		encodeURIComponent(entry.view),
		entry.uvSet,
		entry.origin,
		entry.repeat.map(num).join(','),
		num(entry.rotation),
		entry.offset.map(num).join(','),
		entry.convention ?? '-',
		entry.component ?? '-',
		entry.invert === true ? '1' : '0',
	].join(':');
}

/** The canonical text of a sampled plan, sorted by role. */
function finishKey(plan: StandardFinishPlan): string {
	const order: readonly FinishMapRole[] = [
		'color',
		'normal',
		'roughness',
		'metalness',
		'occlusion',
	];
	return [
		plan.profile,
		`ao=${num(plan.occlusionStrength)}`,
		`ns=${num(plan.normalScale)}`,
		[...plan.entries]
			.sort((left, right) => order.indexOf(left.role) - order.indexOf(right.role))
			.map(finishEntryKey)
			.join(';'),
	].join('|');
}

function solidWoodKey(w: SolidWoodMaterialPlan): string {
	const b = w.bevelShape;
	const bk = b === undefined ? '-' : b.kind === 'box' ? `b:${b.halfExtents.map(num).join(',')}` : b.kind === 'cylinder' ? `c:${num(b.radiusMeters)},${num(b.halfHeightMeters)}` : b.kind === 'extrude' ? `e:${b.boundsMin.map(num).join(',')};${b.boundsMax.map(num).join(',')}` : `w:${num(b.lengthMeters)},${num(b.heightMeters)}`;
	return `solidWood=${[
		w.profile, w.space, w.metricScale.map(num).join(','), w.originMeters.map(num).join(','), w.invBasis.map(num).join(','), w.fibreUnit.map(num).join(','),
		w.earlywoodColor.map(num).join(','), w.latewoodColor.map(num).join(','), num(w.ringSpacingMeters), num(w.latewoodFraction), num(w.ringWobbleMeters),
		num(w.wobbleFrequency), num(w.fibreStretch), num(w.poreStrength), num(w.rayStrength), num(w.grainNormalStrength), num(w.bevelRadiusMeters),
		w.roughness.map(num).join(','), w.tangentMode, num(w.anisotropyStrength), num(w.phaseOffset), num(w.colorShift), num(w.roughnessShift),
		w.noiseOffset.map(num).join(','), w.transformParity, w.orientationStatus ?? 'defined', w.coordinateMode ?? 'euclidean', w.chainageSign ?? 1, bk,
	].join('|')}`;
}

/**
 * The canonical key for `descriptor`.
 *
 * Shape: `<kind>|field=value|field=value…`, fields always in the same order, so
 * the text is a stable function of the descriptor's *meaning*.
 */
export function materialKey(descriptor: MaterialDescriptor): string {
	switch (descriptor.kind) {
		case 'standard':
			return [
				'standard',
				`color=${canonicalColor(descriptor.color)}`,
				`roughness=${num(descriptor.roughness)}`,
				`metalness=${num(descriptor.metalness)}`,
				`emissive=${canonicalColor(descriptor.emissive ?? 0x000000)}`,
				`emissiveIntensity=${num(descriptor.emissiveIntensity ?? 1)}`,
				// Only the owner is identity. The emitted value is a uniform the
				// owning surface updates in place, so an emission edit allocates no
				// material, uploads no texture and builds no pipeline.
				...(descriptor.glowKey === undefined
					? []
					: [`glow=${encodeURIComponent(descriptor.glowKey)}`]),
				`toneMapped=${bool(descriptor.toneMapped, true)}`,
				`wireframe=${bool(descriptor.wireframe, false)}`,
				`normalScale=${num(descriptor.normalScale?.[0] ?? 1)},${num(
					descriptor.normalScale?.[1] ?? 1,
				)}`,
				// Fixed slot order, `-` for an unbound slot: the key is a function of
				// which variants are bound, not of how the record was spelled.
				`textures=${MATERIAL_TEXTURE_SLOTS.map(
					(slot) => `${slot}:${descriptor.textures?.[slot] ?? '-'}`,
				).join(';')}`,
				// Appended only when sampled: an untextured descriptor keeps its exact
				// pre-S8 key, and a sampled one can never share it.
				...(descriptor.finish === undefined ? [] : [`finish=${finishKey(descriptor.finish)}`]),
				...(descriptor.solidWood === undefined ? [] : [solidWoodKey(descriptor.solidWood)]),
				// Appended only for a cutout: an opaque descriptor keeps its key.
				...(descriptor.alphaTest === undefined ? [] : [`alphaTest=${num(descriptor.alphaTest)}`]),
				// Absent keeps the normal surface's key exactly; a twin is a distinct
				// lease, never a second use of the same instance.
				...(descriptor.clip === false ? ['clip=0'] : []),
				...(descriptor.polygonOffset
					? [`polygonOffset=${descriptor.polygonOffset.map(num).join(',')}`]
					: []),
				...(descriptor.cutaway === true ? ['cutaway=1'] : []),
			].join('|');
		case 'basic':
			return [
				'basic',
				`color=${canonicalColor(descriptor.color)}`,
				`wireframe=${bool(descriptor.wireframe, false)}`,
				`toneMapped=${bool(descriptor.toneMapped, true)}`,
				`vertexColors=${bool(descriptor.vertexColors, false)}`,
				`depthWrite=${bool(descriptor.depthWrite, true)}`,
				// Absent keeps today's key exactly; `clip: false` is a distinct surface.
				...(descriptor.clip === false ? ['clip=0'] : []),
				...(descriptor.cutaway === true ? ['cutaway=1'] : []),
			].join('|');
		case 'lambert':
			return [
				'lambert',
				`color=${canonicalColor(descriptor.color ?? 0xffffff)}`,
				`map=${textureIdentity(descriptor.map)}`,
				`transparent=${bool(descriptor.transparent, false)}`,
				`opacity=${num(descriptor.opacity ?? 1)}`,
				`depthWrite=${bool(descriptor.depthWrite, true)}`,
				`vertexColors=${bool(descriptor.vertexColors, false)}`,
				// Absent keeps the pre-mask key exactly; a shadow silhouette is a
				// distinct lease from a surface that casts nothing.
				...(descriptor.shadowAlpha === undefined
					? []
					: [`shadowAlpha=${num(descriptor.shadowAlpha)}`]),
				...(descriptor.fog === false ? ['fog=0'] : []),
				...(descriptor.clip === false ? ['clip=0'] : []),
				...(descriptor.skylight === undefined ? [] : [`skylight=${descriptor.skylight}`]),
				...(descriptor.cutaway === true ? ['cutaway=1'] : []),
			].join('|');
		case 'imported': {
			// The asset is an approved URL: encoded so no character of it can be
			// mistaken for a field separator, and the remap is nested in brackets.
			const remap =
				descriptor.remap === undefined
					? '-'
					: `[${materialKey({ kind: 'standard', ...descriptor.remap })}]`;
			return [
				'imported',
				`asset=${encodeURIComponent(descriptor.asset)}`,
				`mesh=${num(descriptor.mesh)}`,
				`slot=${num(descriptor.slot)}`,
				`wireframe=${bool(descriptor.wireframe, false)}`,
				// Appended only when present: a Natural imported surface keeps the
				// exact pre-S6 canonical key.
				...(descriptor.treatment === undefined ? [] : [`treatment=${descriptor.treatment}`]),
				// A receiver primitive's own material is owned per emission site; the
				// remap carries its own owner nested in the standard key.
				...(descriptor.remap === undefined && descriptor.glowKey !== undefined
					? [`glow=${encodeURIComponent(descriptor.glowKey)}`]
					: []),
				`remap=${remap}`,
			].join('|');
		}
		case 'shadow': {
			const offset = descriptor.polygonOffset ?? false;
			return [
				'shadow',
				`opacity=${num(descriptor.opacity ?? 1)}`,
				`depthWrite=${bool(descriptor.depthWrite, true)}`,
				`polygonOffset=${bool(offset, false)}`,
				// The factor and units are read only when the offset is on; normalising
				// them to zero keeps an off descriptor one key however it is spelled.
				`polygonOffsetFactor=${num(offset ? (descriptor.polygonOffsetFactor ?? 0) : 0)}`,
				`polygonOffsetUnits=${num(offset ? (descriptor.polygonOffsetUnits ?? 0) : 0)}`,
			].join('|');
		}
	}
}
