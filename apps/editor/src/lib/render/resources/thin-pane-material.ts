/**
 * The qualified thin-pane material recipe.
 *
 * A recipe is the store's immutable look: sheet colour and roughness, a lit
 * opaque fallback, and no resolved texture. Every pane occurrence gets its own
 * binding material from `instantiate`, with its own uniforms, so identical
 * recipes on distinct panes never share a source. The frame stage owns those
 * occurrence bindings; the store owns the recipe.
 *
 * ## Two responses, one occurrence
 *
 * The recipe's own material is the **authored opaque fallback**: an ordinary lit
 * standard surface. A refused pane, a pane with no frame bind and a pane drawn by
 * any other consumer (a capture, a preview, an inspection) therefore shows a
 * shaded surface under the scene's own lights, never a flat self-luminous
 * colour. It is double-sided and its shadow side is double-sided too, so a
 * single-quad sheet looks and shadows the same from either face.
 *
 * The occurrence material is the **optical response**: it combines the resolved
 * background (filtered by the incoherent two-interface sheet transmission and
 * the authored colour in linear light) with the Fresnel-weighted reflected view,
 * filtered by a deterministic five-tap kernel. The blend factor is the binding's
 * own `optical` uniform: zero renders the authored opaque response, one the
 * resolved optical response. A pane drawn without a frame bind is therefore
 * opaque, never white or stale.
 *
 * Both materials are double-sided: a zero-thickness interface has no "outside",
 * and a front-face-only draw would turn an admitted pane seen from behind into a
 * silent hole. The Fresnel term uses the absolute cosine, so both faces evaluate
 * the same coefficients.
 */
import { DataTexture, DoubleSide, Vector2, type Material, type Texture } from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
	abs,
	clamp,
	dot,
	float,
	max,
	mix,
	normalWorld,
	positionWorld,
	cameraPosition,
	screenUV,
	sqrt,
	texture,
	uniform,
	vec2,
	vec3,
} from 'three/tsl';
import { SHEET_IOR, isQualifiedSheetRoughness, srgbToLinear } from '../optical/sheet-optics';

type TslNode = any;

/** The authored pane surface the shader and the worker both evaluate. */
export type OpticalPaneSurface = {
	readonly colour: string;
	readonly roughness: number;
};

/**
 * One occurrence's resolved sources. It is the only material that names a
 * specific pane's background and reflected view; the recipe never does.
 */
export type PaneOccurrenceMaterial = {
	readonly material: MeshBasicNodeMaterial;
	readonly surface: OpticalPaneSurface;
	/** Bind this frame's sources. Sets the optical response active. */
	setSources(background: Texture, reflection: Texture, resolution: Vector2): void;
	/** The authored opaque fallback, used by a refused or unbound pane. */
	setInactive(): void;
	dispose(): void;
};

/**
 * The shared look: appearance only. The store constructs one and equal panes
 * share it; the stage never writes a source into it.
 */
export type PaneRecipe = {
	/** The authored lit opaque fallback, and what the store leases. */
	readonly material: MeshStandardNodeMaterial;
	readonly surface: OpticalPaneSurface;
	/** A fresh occurrence material with its own uniforms. */
	instantiate(): PaneOccurrenceMaterial;
};

type PaneMaterialHandle = {
	material: MeshBasicNodeMaterial;
	setSources(background: Texture, reflection: Texture, resolution: Vector2): void;
	setInactive(): void;
};

const PANE_RECIPES = new WeakMap<Material, PaneRecipe>();
const PANE_OCCURRENCES = new WeakMap<Material, PaneOccurrenceMaterial>();

function placeholder(): Texture {
	// One opaque white texel. It is only the initial value of a binding's
	// uniforms; a pane that is not bound renders its authored opaque colour and
	// never samples this texel, so it cannot enter a supported frame.
	const data = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
	data.needsUpdate = true;
	return data;
}

/** The authored pane's plain-data surface, for either the recipe or a binding. */
export function paneSurfaceOf(material: Material | null | undefined): OpticalPaneSurface | null {
	if (!material) return null;
	return PANE_RECIPES.get(material)?.surface ?? PANE_OCCURRENCES.get(material)?.surface ?? null;
}

/** The shared recipe a store material was built from, or null. */
export function paneRecipeOf(material: Material | null | undefined): PaneRecipe | null {
	return material ? (PANE_RECIPES.get(material) ?? null) : null;
}

/**
 * r187's unpolarized dielectric Fresnel, mirrored in TSL. The CPU twin is
 * `sheet-optics.ts` `dielectricFresnel`; the probe compares them.
 */
function fresnelNode(cosIncident: TslNode): { reflected: TslNode; transmitted: TslNode } {
	const one = float(1);
	const eta = float(SHEET_IOR);
	const sin2 = one.sub(cosIncident.mul(cosIncident)).div(eta.mul(eta));
	const cosTransmitted = sqrt(max(float(0), one.sub(sin2)));
	const rs = cosIncident.sub(eta.mul(cosTransmitted)).div(cosIncident.add(eta.mul(cosTransmitted)));
	const rp = eta.mul(cosIncident).sub(cosTransmitted).div(eta.mul(cosIncident).add(cosTransmitted));
	const f = clamp(rs.mul(rs).add(rp.mul(rp)).mul(0.5), float(0), one);
	const denominator = one.add(f);
	return { reflected: f.mul(2).div(denominator), transmitted: one.sub(f).div(denominator) };
}

/** The plain-data tag V1's capture reads without importing a renderer module. */
function tag(material: Material, surface: OpticalPaneSurface): void {
	material.userData.biskiqOpticalPane = {
		colour: surface.colour,
		roughness: surface.roughness,
	};
}

function buildPaneFallback(surface: OpticalPaneSurface): MeshStandardNodeMaterial {
	const material = new MeshStandardNodeMaterial({
		color: surface.colour,
		roughness: surface.roughness,
		metalness: 0,
	});
	material.name = 'biskiq.thin-pane.fallback';
	tag(material, surface);
	material.side = DoubleSide;
	// A one-quad sheet has no outside face: an orientation-dependent shadow side
	// would make the same pane a caster from one side and not the other.
	material.shadowSide = DoubleSide;
	material.fog = false;
	return material;
}

function buildPaneMaterial(surface: OpticalPaneSurface): PaneMaterialHandle {
	if (!isQualifiedSheetRoughness(surface.roughness)) throw new Error('unqualified-sheet-roughness');
	const material = new MeshBasicNodeMaterial();
	material.name = 'biskiq.thin-pane';
	tag(material, surface);
	// A sheet writes depth: ordinary parallax and occlusion stay the raster's.
	// It is not blended, so it cannot invent a second output path.
	material.transparent = false;
	material.depthWrite = true;
	material.fog = false;
	// A zero-thickness interface has no back face; the shader's Fresnel already
	// uses the absolute cosine, so both sides are the same physical sheet.
	material.side = DoubleSide;
	material.shadowSide = DoubleSide;

	const resolution = uniform(new Vector2(1, 1));
	const texel = vec2(float(1).div(resolution.x), float(1).div(resolution.y));
	const roughness = float(surface.roughness);
	// Up to ~5 screen pixels at the qualified roughness ceiling. The kernel is a
	// deterministic cross, so the same view resolves the same value.
	const radius = texel.mul(float(1).add(roughness.mul(24)));
	// The reflected camera is built right-handed from the reflected pose, so its
	// image is the physical mirror image with the screen x axis negated. Every
	// reflected lookup therefore flips x; the background is the primary view and
	// must not. Sampling the reflection at the unflipped screenUV would put the
	// world behind the viewer on the wrong side of the pane.
	const reflectedUV = vec2(float(1).sub(screenUV.x), screenUV.y);
	const uv = [
		reflectedUV,
		reflectedUV.add(vec2(radius.x, float(0))),
		reflectedUV.sub(vec2(radius.x, float(0))),
		reflectedUV.add(vec2(float(0), radius.y)),
		reflectedUV.sub(vec2(float(0), radius.y)),
	];
	const background = texture(placeholder(), screenUV) as TslNode;
	const taps = uv.map((coordinate) => texture(placeholder(), coordinate) as TslNode);

	const toViewer = cameraPosition.sub(positionWorld).normalize();
	const cosine = clamp(abs(dot(normalWorld, toViewer)), float(0), float(1));
	const { reflected: rSheet, transmitted: tSheet } = fresnelNode(cosine);
	const blurred = taps[0]!.rgb
		.mul(2)
		.add(taps[1]!.rgb)
		.add(taps[2]!.rgb)
		.add(taps[3]!.rgb)
		.add(taps[4]!.rgb)
		.mul(1 / 6);

	const linearColour = srgbToLinear(surface.colour);
	const filter = vec3(linearColour[0], linearColour[1], linearColour[2]);
	const transmitted = background.rgb.mul(tSheet).mul(filter);
	const optical = transmitted.add(blurred.mul(rSheet));
	// Zero is the authored opaque response; one is the resolved optical response.
	const binding = uniform(0);
	material.colorNode = mix(
		vec3(linearColour[0], linearColour[1], linearColour[2]),
		optical,
		binding as unknown as TslNode,
	) as never;

	return {
		material,
		setSources(nextBackground, nextReflection, nextResolution) {
			background.value = nextBackground as never;
			for (const tap of taps) tap.value = nextReflection as never;
			resolution.value.copy(nextResolution);
			binding.value = 1;
		},
		setInactive() {
			binding.value = 0;
		},
	};
}

/**
 * The store's one pane recipe for a look. It owns the authored fallback the store
 * leases and the immutable surface descriptor; every occurrence binding is built
 * from it with `instantiate`.
 */
export function createThinPaneMaterial(surface: OpticalPaneSurface): PaneRecipe {
	const fallback = buildPaneFallback(surface);
	const recipe: PaneRecipe = {
		material: fallback,
		surface,
		instantiate() {
			const own = buildPaneMaterial(surface);
			let disposed = false;
			const result: PaneOccurrenceMaterial = {
				material: own.material,
				surface,
				setSources: own.setSources,
				setInactive: own.setInactive,
				dispose() {
					if (disposed) return;
					disposed = true;
					PANE_OCCURRENCES.delete(own.material);
					own.material.dispose();
				},
			};
			PANE_OCCURRENCES.set(own.material, result);
			return result;
		},
	};
	PANE_RECIPES.set(fallback, recipe);
	return recipe;
}
