/**
 * The Scene look adapter, projected through the canonical v1 contract.
 *
 * `sceneLookFor` keeps the pre-S8 descriptor shape the look golden froze.
 * `sceneFinishFor` returns the same plain descriptor **plus** the sampled plan and
 * the view sources the renderer acquires. Both come from one resolution:
 *
 * 1. the Scene 12 instance is already the v1 Finish grammar;
 * 2. `resolveFinish` applies sparse overrides, palette followers and provenance;
 * 3. `bindFinish` qualifies the target and produces per-role UV sets, transforms
 *  and origins;
 * 4. `finishSamplingPlan` freezes the portable plan;
 * 5. this module assigns the renderer's view keys and URIs.
 *
 * Treatment is applied once, here, to the effective factors; Clay and Flat Colour
 * remove every sample. A dangling Scene texture id is dropped before adaptation,
 * preserving the shipped resolver's fallback to the base slot; the pure resolver
 * would otherwise report `missing-pin` for a record the Scene already lost.
 */
import {
	bindFinish,
	MATERIAL_THIN_PANE_PROFILE,
	materialImageIndex,
	mergeImageIndexes,
	pruneOverrides,
	resolveFinish,
	shippedImage,
	shippedImageIndex,
	MATERIAL_CUTOUT_PROFILE,
	type BoundInputs,
	type Finish,
	type FinishOverrides,
	type ImageIndex,
	type MapRole,
	type MaterialIssue,
	type ResolvedMaps,
	type TargetFacts,
} from '@portfolio/project-model/materials';
import { computeTextureRepeat, materialById } from '$lib/content/materials';
import { countWork } from '@portfolio/layout-core/kernel';
import type { MaterialDefinition, MaterialId, MaterialTextureSlot } from '$lib/types/materials';
import type { RuntimeScene, SceneTextureAsset } from '@portfolio/project-model/scene';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import type { SceneTextureSpec } from '$lib/render/resources/scene-render-item';
import { sampledFinish } from './scene-finish-plan';
import { proceduralPlansForInputs } from './craft-surface-plan';
import { solidWoodBindingTarget, type SolidWoodContextSource } from './solid-wood-plan';
import { applyTreatment } from './treatment';
import { carrierSurvivesTreatment, repairLook, standardDescriptor } from './finish-family';
import type { SceneFinishRepresentation } from './finish-family';

const SLOT_ORDER: MaterialTextureSlot[] = [
	'map',
	'normalMap',
	'roughnessMap',
	'aoMap',
	'metalnessMap',
];

const SLOT_FOR_ROLE: Readonly<Record<MapRole, MaterialTextureSlot>> = {
	color: 'map',
	normal: 'normalMap',
	roughness: 'roughnessMap',
	occlusion: 'aoMap',
	metalness: 'metalnessMap',
};

export type LookSource = Pick<RuntimeScene, 'materials' | 'textures' | 'palette' | 'environment'> &
	Pick<Partial<RuntimeScene>, 'materialIndex'>;

export type ResolveTarget = {
	materialInstanceId: string | null;
	fallbackCatalogueId: MaterialId;
};

/**
 * The target's native UV meaning.
 *
 * `uvMeters` is metres per native UV unit. Forms, Walls, Room floors/lids and
 * Region faces are metre charts (`[1,1]`); a normalized primitive states its
 * rendered span. A legacy model remap has identity UV0 and no metric basis.
 */
export type SceneFinishGeometry =
	| {
			readonly kind: 'metric';
			readonly uvMeters: readonly [number, number];
			readonly surfaceMeters: readonly [number, number];
	  }
	| {
			readonly kind: 'legacy';
			/** Native UV sets the draw actually has; defaults to UV0 only. */
			readonly uvSets?: readonly (0 | 1)[];
			readonly normalFrameSets?: readonly (0 | 1)[];
	  };

export type { SceneFinishRepresentation } from './finish-family';

export type SceneFinishLook = {
	/** The catalogue base the look resolved through, if any. */
	readonly catalogue: MaterialId | null;
	readonly material: StandardMaterialDescriptor;
	readonly textures: SceneTextureSpec | null;
	/** The effective untreated inputs, retained for inspection. */
	readonly inputs: BoundInputs | null;
	readonly issues: readonly MaterialIssue[];
};

export type EffectiveSceneMaterial = {
	catalogue: MaterialId | null;
	slotUris: Partial<Record<MaterialTextureSlot, string>>;
	roughness: number;
	metalness: number;
	color: string;
	defaultTileSizeMeters: [number, number];
	rotation: number;
	offset: [number, number];
	normalScale: [number, number] | null;
	variantSeed: string;
};

export type SceneLook = {
	readonly material: StandardMaterialDescriptor;
	readonly textures: SceneTextureSpec | null;
};

// Static property access required — Vite's module runner rejects dynamic import.meta.env reads.
const isDevEnv = import.meta.env.DEV;

function djb2(input: string): string {
	let hash = 5381;
	for (let i = 0; i < input.length; i += 1) {
		hash = ((hash << 5) + hash + input.charCodeAt(i)) & 0xffffffff;
	}
	return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

function findTexture(
	document: LookSource,
	textureId: string | undefined,
): SceneTextureAsset | undefined {
	if (!textureId) return undefined;
	return document.textures.find((texture) => texture.id === textureId);
}

/**
 * Image identities for the Scene's local records and the shipped catalogue.
 * A local record's identity is its authored texture id: the Scene format carries
 * no digest until D, and this resolver must not invent one. The render layer's
 * view key names the same identity, so bytes are shared by record, not by URI
 * spelling alone.
 */
/**
 * The verified storing channels of one Scene texture, from the route's byte
 * authority. Absence is "not verified yet", never "RGB only".
 */
export type CarrierChannelsOf = (textureId: string) => 1 | 2 | 3 | 4 | null;

const PROJECT_ASSET_PREFIX = '/project-assets/';

/**
 * Map a Scene texture id to the route scope's verified byte fact. This is the
 * only production bridge: it reads the scope, never a second decoder or cache.
 */
export function carrierChannelsForScene(
	document: Pick<LookSource, 'textures'>,
	channelsOfAsset: ((assetId: string) => 1 | 2 | 3 | 4 | null) | undefined,
): CarrierChannelsOf | undefined {
	if (channelsOfAsset === undefined) return undefined;
	return (textureId) => {
		const uri = document.textures.find((texture) => texture.id === textureId)?.uri;
		if (uri === undefined || !uri.startsWith(PROJECT_ASSET_PREFIX)) return null;
		return channelsOfAsset(uri.slice(PROJECT_ASSET_PREFIX.length));
	};
}

function withCarrierChannels(
	image: import('@portfolio/project-model/materials').ResolvedImage,
	channelsOf: CarrierChannelsOf | undefined,
): import('@portfolio/project-model/materials').ResolvedImage {
	if (image.channels !== undefined || channelsOf === undefined) return image;
	if (!('textureId' in image.source)) return image;
	const channels = channelsOf(image.source.textureId);
	return channels === null ? image : { ...image, channels };
}

function sceneImageIndex(
	document: LookSource,
	definitionHash?: string,
	carrierChannelsOf?: CarrierChannelsOf,
): ImageIndex {
	const allImages = document.materialIndex?.images ?? [];
	const proofImages =
		definitionHash === undefined
			? allImages
			: (document.materialIndex?.definitionImages.get(definitionHash) ?? []);
	// A definition's own mappings win over an unrelated texture with the same
	// bytes. Overrides may still pin another texture from this Scene, so the full
	// registry remains a fallback rather than being dropped.
	return mergeImageIndexes(
		shippedImageIndex(),
		materialImageIndex(proofImages.map((image) => withCarrierChannels(image, carrierChannelsOf))),
		materialImageIndex(allImages.map((image) => withCarrierChannels(image, carrierChannelsOf))),
	);
}

/** The recipe a resource-backed Finish names, from its derived runtime index. */
function definitionRecipe(document: LookSource, hash: string) {
	return document.materialIndex?.definitions.get(hash) ?? null;
}

/** A URI for one resolved image, or null when a local record no longer exists. */
type ImageRef = {
	readonly source: import('@portfolio/project-model/materials').LocalImage;
	readonly hash?: string;
};

function imageUri(document: LookSource, image: ImageRef): string | null {
	if ('textureId' in image.source) {
		return findTexture(document, image.source.textureId)?.uri ?? null;
	}
	const shipped = shippedImage(image.source.shipped);
	return shipped?.uri ?? null;
}

/** Drop a map entry whose Scene texture record no longer exists. */
function sanitizeInstance(
	document: LookSource,
	instance: Finish,
): { instance: Finish; dropped: string[] } {
	const maps = instance.overrides?.maps;
	if (maps === undefined) return { instance, dropped: [] };
	const kept: Record<string, NonNullable<FinishOverrides['maps']>[MapRole]> = {};
	const dropped: string[] = [];
	for (const role of Object.keys(maps) as MapRole[]) {
		const binding = maps[role];
		if (binding === undefined) continue;
		if (binding === null) {
			// `null` disables the base's map; losing a sibling must not switch it back on.
			kept[role] = null;
			continue;
		}
		const textureId = 'textureId' in binding.image ? binding.image.textureId : null;
		if (textureId !== null && findTexture(document, textureId) === undefined) {
			dropped.push(`${role}:${textureId}`);
			continue;
		}
		kept[role] = binding;
	}
	if (dropped.length === 0) return { instance, dropped };
	if (isDevEnv) {
		for (const entry of dropped) {
			console.warn(`[scene-finish] Unknown finish map: ${entry}`);
		}
	}
	const overrides = pruneOverrides({
		...instance.overrides,
		...(Object.keys(kept).length === 0
			? { maps: undefined }
			: { maps: kept as NonNullable<FinishOverrides['maps']> }),
	});
	return {
		instance: {
			id: instance.id,
			name: instance.name,
			base: instance.base,
			...(overrides === undefined ? {} : { overrides }),
		},
		dropped,
	};
}

function targetFacts(
	instanceId: string | null,
	catalogueId: string | null,
	geometry: SceneFinishGeometry,
	representation: SceneFinishRepresentation,
): TargetFacts {
	const subject = instanceId ?? `catalogue:${catalogueId ?? 'unknown'}`;
	if (geometry.kind === 'legacy') {
		return {
			subject,
			geometryRevision: `legacy:${(geometry.uvSets ?? [0]).join(',')}`,
			representation,
			draws: [
				{
					drawKey: 'legacy-draw',
					uvSets: [...(geometry.uvSets ?? [0])],
					normalFrameSets: [...(geometry.normalFrameSets ?? geometry.uvSets ?? [0])],
				},
			],
		};
	}
	const revision = `metric:${geometry.uvMeters[0]},${geometry.uvMeters[1]}:${geometry.surfaceMeters[0]},${geometry.surfaceMeters[1]}`;
	return {
		subject,
		geometryRevision: revision,
		representation,
		metricBasis: {
			uvMeters: [geometry.uvMeters[0], geometry.uvMeters[1]],
			surfaceMeters: [geometry.surfaceMeters[0], geometry.surfaceMeters[1]],
		},
		// Native metric targets carry UV0 only; UV1 comes from an approved model derivative.
		draws: [{ drawKey: 'native-draw', uvSets: [0], normalFrameSets: [0] }],
	};
}

export function mappingMetric(inputs: BoundInputs): {
	tileMeters: [number, number];
	rotation: number;
	offset: [number, number];
} {
	const mapping = inputs.mapping;
	if (mapping.kind === 'uv') {
		return { tileMeters: [1, 1], rotation: 0, offset: [0, 0] };
	}
	return {
		tileMeters: [mapping.metric.tileMeters[0], mapping.metric.tileMeters[1]],
		rotation: mapping.metric.rotation,
		offset: [mapping.metric.offset[0], mapping.metric.offset[1]],
	};
}

function slotUrisFor(
	document: LookSource,
	maps: ResolvedMaps,
): { slotUris: Partial<Record<MaterialTextureSlot, string>>; uris: Map<MapRole, string> } {
	const slotUris: Partial<Record<MaterialTextureSlot, string>> = {};
	const uris = new Map<MapRole, string>();
	for (const role of ['color', 'normal', 'roughness', 'metalness', 'occlusion'] as const) {
		const binding = maps[role];
		if (binding?.image == null) continue;
		const uri = imageUri(document, binding.image);
		if (uri === null) continue;
		uris.set(role, uri);
		slotUris[SLOT_FOR_ROLE[role]] = uri;
	}
	return { slotUris, uris };
}

/** The legacy variant identity, preserved byte-for-byte for the look golden. */
function legacyVariantSeed(
	slotUris: Partial<Record<MaterialTextureSlot, string>>,
	roughness: number,
	metalness: number,
	treatment: 'flat-colour' | 'clay' | undefined,
): string {
	const sortedEntries = SLOT_ORDER.filter((slot) => slotUris[slot] !== undefined)
		.map((slot) => `${slot}=${slotUris[slot]}`)
		.join('&');
	const treatmentSeed = treatment === undefined ? '' : `|${treatment}`;
	return `v${djb2(
		`${sortedEntries}|${Math.round(roughness * 1000)}|${Math.round(metalness * 1000)}${treatmentSeed}`,
	)}`;
}

/**
 * One Scene look through the canonical contract.
 *
 * A target that cannot be bound returns the effective factors and the legacy
 * slot map without a plan: the surface draws its fallback colour exactly as the
 * shipped resolver would, and the ordered issues say why. This is a draft-time
 * degradation, never a silent substitute for a qualified plan.
 */
function fallbackRepairLook(
	document: LookSource,
	fallbackCatalogue: MaterialDefinition | undefined,
	code: MaterialIssue['code'],
	path: string,
	action: string,
): SceneFinishLook {
	const fallback = applyTreatment(document.environment?.treatment, {
		color: fallbackCatalogue?.fallbackColor ?? '#c4b4a0',
		roughness: fallbackCatalogue?.roughness ?? 0.5,
		metalness: 0,
		slotUris: {},
		normalScale: null,
	});
	return repairLook({ catalogue: null, fallback, issues: [{ code, path, action }] });
}

export function sceneFinishFor(
	document: LookSource,
	target: ResolveTarget,
	geometry: SceneFinishGeometry,
	alignment?: import('@portfolio/project-model/materials').MetricAlignment,
	representation: SceneFinishRepresentation = 'native',
	carrierChannelsOf?: CarrierChannelsOf,
	solidWoodContext?: SolidWoodContextSource,
): SceneFinishLook {
	countWork('material:resolve');
	const instance = target.materialInstanceId
		? document.materials.find((material) => material.id === target.materialInstanceId)
		: undefined;
	if (target.materialInstanceId && !instance && isDevEnv) {
		console.warn(
			`[scene-instance-material] Unknown materialInstanceId: ${target.materialInstanceId}`,
		);
	}
	const base = instance?.base;
	const definitionHash = base !== undefined && 'material' in base ? base.material : null;
	const baseRecipe = definitionHash === null ? null : definitionRecipe(document, definitionHash);
	let catalogueId: MaterialId | null =
		base !== undefined && 'catalogue' in base
			? (base.catalogue as MaterialId)
			: instance === undefined
				? target.fallbackCatalogueId
				: null;
	if (catalogueId !== null && !materialById.has(catalogueId)) catalogueId = null;
	const catalogue: MaterialDefinition | undefined = catalogueId
		? materialById.get(catalogueId)
		: undefined;
	const fallbackCatalogue = materialById.get(target.fallbackCatalogueId);
	if (base !== undefined && 'material' in base && baseRecipe === null) {
		return fallbackRepairLook(
			document,
			fallbackCatalogue,
			'missing-definition',
			'$.base.material',
			'Re-import the material definition so its recipe and images are available.',
		);
	}
	if (catalogueId === null && baseRecipe === null) {
		return fallbackRepairLook(
			document,
			fallbackCatalogue,
			'unknown-catalogue-base',
			'$.base.catalogue',
			'Use an admitted catalogue base.',
		);
	}
	if (baseRecipe !== null && baseRecipe.profile === MATERIAL_THIN_PANE_PROFILE) {
		// The qualified thin pane is an optical interface, not a PBR surface. Its
		// own adapter hands the store one pane descriptor: no maps, no metalness
		// and no standard construction, so no opaque path can read it as glass
		// with a transmission scalar. A representation that cannot carry the
		// app's evaluated planar sheet keeps its opaque repair and says why.
		if (representation !== 'native') {
			return repairLook({
				catalogue: null,
				fallback: { color: baseRecipe.color, roughness: baseRecipe.roughness, metalness: 0 },
				issues: [
					{
						code: 'unsupported-representation',
						path: '$.base.material.profile',
						action: 'Assign the pane to a native Form or Layout surface on a single planar face.',
					},
				],
			});
		}
		return {
			catalogue: null,
			material: {
				kind: 'standard',
				color: baseRecipe.color,
				roughness: baseRecipe.roughness,
				metalness: 0,
				toneMapped: true,
				thinPane: { colour: baseRecipe.color, roughness: baseRecipe.roughness },
			},
			textures: null,
			inputs: null,
			issues: [],
		};
	}

	const issues: MaterialIssue[] = [];
	const sanitized = instance === undefined ? undefined : sanitizeInstance(document, instance);
	const source = sanitized?.instance ?? instance;
	const resolution =
		baseRecipe !== null
			? resolveFinish(
					{ material: baseRecipe },
					source?.overrides,
					document.palette,
					sceneImageIndex(document, definitionHash ?? undefined, carrierChannelsOf),
				)
			: resolveFinish(
					{ catalogue: catalogue!.id },
					source?.overrides,
					document.palette,
					sceneImageIndex(document, undefined, carrierChannelsOf),
				);
	issues.push(...resolution.issues);
	warnIssues(target.materialInstanceId ?? catalogueId ?? 'material', resolution.issues);
	const inputs = resolution.inputs;
	if (inputs === null) {
		const fallback = applyTreatment(document.environment?.treatment, {
			color: catalogue?.fallbackColor ?? fallbackCatalogue?.fallbackColor ?? '#c4b4a0',
			roughness: catalogue?.roughness ?? fallbackCatalogue?.roughness ?? 0.5,
			metalness: catalogue?.metalness ?? 0,
			slotUris: {},
			normalScale: null,
		});
		return repairLook({ catalogue: catalogueId, fallback, issues });
	}
	const facts = targetFacts(instance?.id ?? null, catalogueId, geometry, representation);
	const bindTarget = solidWoodBindingTarget(facts, alignment, solidWoodContext);
	const binding = bindFinish(resolution, bindTarget);
	issues.push(...binding.issues);
	const treatment = document.environment?.treatment;
	const treated = applyTreatment(treatment, {
		color: inputs.color,
		roughness: inputs.roughness,
		metalness: inputs.metalness,
		slotUris: {},
		normalScale: null,
	});
	const { roughness, metalness } = treated;
	if (binding.bound === null && inputs.profile === MATERIAL_CUTOUT_PROFILE) {
		// A cutout without a qualified carrier has no honest silhouette: its
		// coverage *is* the alpha the plan could not sample. Keep the visible solid
		// repair (never the RGB image drawn fully opaque) and the typed issue; a
		// Retry or a verified RGBA image rebuilds this look with a plan.
		return repairLook({
			catalogue: catalogueId,
			fallback: treated,
			issues,
		});
	}
	const subject = target.materialInstanceId ?? catalogue?.id ?? catalogueId ?? 'material';
	warnIssues(subject, binding.issues);
	const { slotUris, uris } = slotUrisFor(document, inputs.maps);

	const metric = mappingMetric(inputs);
	// The legacy repeat is the surface span divided by the tile on a normalized
	// chart and 1/tile on a metre chart; the metric basis already encodes which.
	const legacyRepeat: [number, number] =
		geometry.kind === 'metric'
			? computeTextureRepeat(
					geometry.uvMeters[0] === 1 && geometry.uvMeters[1] === 1
						? [1, 1]
						: [geometry.surfaceMeters[0], geometry.surfaceMeters[1]],
					metric.tileMeters,
				)
			: [1, 1];
	const rotation = geometry.kind === 'metric' ? metric.rotation : 0;
	const offset: [number, number] =
		geometry.kind === 'metric' ? [metric.offset[0], metric.offset[1]] : [0, 0];

	const carrierSurvives = carrierSurvivesTreatment(inputs, treatment);
	const bound = binding.bound;
	// A Treatment is not a textured look: Clay and Flat Colour drop every sample.
	// The one exception is a cutout's carrier alpha, which is its silhouette and
	// must survive colour, depth and shadow exactly as authored.
	const sampled =
		bound !== null && (treatment === undefined || carrierSurvives)
			? sampledFinish({ bound, uris, inputs, carrierSurvives })
			: { finish: undefined, views: [] };

	const normalBinding = inputs.maps.normal;
	const normalScale: [number, number] | null =
		normalBinding === undefined || normalBinding.image === null
			? null
			: [
					inputs.normalScale,
					normalBinding.convention === '-Y' ? -inputs.normalScale : inputs.normalScale,
				];

	// The owner of a Glow emission uniform is the Finish itself: every surface
	// sharing one Finish shares its emission, and two Finishes never collide.
	const glowKey =
		instance?.id !== undefined
			? `project:${instance.id}`
			: catalogueId !== null
				? `catalogue:${catalogueId}`
				: definitionHash !== null
					? `definition:${definitionHash}`
					: undefined;
	// A refused binding (solid wood on an imported model) keeps the uniform look.
	const procedural = bound
		? proceduralPlansForInputs(inputs, treatment, solidWoodContext, issues)
		: {};
	const descriptor = standardDescriptor({
		inputs,
		treatment,
		color: treated.color,
		roughness,
		metalness,
		normalScale,
		finish: sampled.finish,
		...procedural,
		...(glowKey === undefined ? {} : { glowKey }),
	});

	// Keep the legacy slot map for the frozen projection and the sampled views
	// for the new path.
	const effectiveSlotUris: Partial<Record<MaterialTextureSlot, string>> = {};
	if (treatment === undefined) {
		for (const slot of SLOT_ORDER) {
			const uri = slotUris[slot];
			if (uri !== undefined) effectiveSlotUris[slot] = uri;
		}
	}
	// A treated cutout has no legacy slot map, but it still owns the one sampled
	// carrier view: dropping that view here would leave the descriptor with an
	// alphaTest and no image to sample, drawing the solid surface instead of its
	// silhouette. Keep the spec whenever either route needs textures.
	const boundTextures = Object.keys(effectiveSlotUris).length > 0 || sampled.views.length > 0;
	const textures: SceneTextureSpec | null = boundTextures
		? {
				variantSeed: legacyVariantSeed(effectiveSlotUris, roughness, metalness, treatment),
				slotUris: effectiveSlotUris,
				repeat: legacyRepeat,
				rotation,
				offset,
				...(sampled.views.length === 0 ? {} : { views: sampled.views }),
			}
		: null;

	return { catalogue: catalogueId, material: descriptor, textures, inputs, issues };
}

/**
 * Preserve the shipped resolver's dev warnings for a degraded resolution. The
 * pure contract returns ordered issues; the editor has always mirrored them to
 * the console while a creator is editing, so a missing palette slot or a normal
 * image with no pin still says why the surface fell back.
 */
const warned = new Set<string>();
function warnIssues(subject: string, issues: readonly MaterialIssue[]): void {
	if (!isDevEnv) return;
	for (const issue of issues) {
		const key = `${subject}|${issue.code}|${issue.path}`;
		if (warned.has(key)) continue;
		warned.add(key);
		console.warn(`[scene-instance-material] ${issue.code} at ${issue.path}: ${issue.action}`);
	}
}

/** Project one resolved look to the frozen pre-S8 descriptor shape. */
export function projectSceneLook(look: SceneFinishLook): SceneLook {
	const { finish: _finish, ...material } = look.material;
	const textures =
		look.textures === null
			? null
			: (() => {
					const { views: _views, ...legacy } = look.textures;
					return legacy;
				})();
	return { material: material as StandardMaterialDescriptor, textures };
}

/** The resolved look for one entity at one surface size, in the frozen shape. */
export function sceneLookFor(
	document: LookSource,
	target: ResolveTarget,
	surfaceSize: readonly [number, number],
): SceneLook {
	return projectSceneLook(
		sceneFinishFor(document, target, {
			kind: 'metric',
			uvMeters: [surfaceSize[0], surfaceSize[1]],
			surfaceMeters: [surfaceSize[0], surfaceSize[1]],
		}),
	);
}

/**
 * The tile/rotation/offset projection of one resolution, for the frozen
 * `EffectiveSceneMaterial` caller. The tile is the base metric's unless the
 * instance authored a target mapping.
 */
function defaultsFor(
	document: LookSource,
	target: ResolveTarget,
): {
	tileMeters: [number, number];
	rotation: number;
	offset: [number, number];
} {
	const instance = target.materialInstanceId
		? document.materials.find((material) => material.id === target.materialInstanceId)
		: undefined;
	const baseRecipe =
		instance !== undefined && 'material' in instance.base
			? definitionRecipe(document, instance.base.material)
			: null;
	const catalogueId =
		instance !== undefined && 'catalogue' in instance.base
			? (instance.base.catalogue as MaterialId)
			: target.fallbackCatalogueId;
	const catalogue = materialById.get(catalogueId);
	const baseMapping = baseRecipe && 'mapping' in baseRecipe ? baseRecipe.mapping : undefined;
	const override = instance?.overrides?.mapping;
	const metric =
		override !== undefined && override.kind !== 'uv'
			? override.metric
			: baseMapping !== undefined && baseMapping.kind !== 'uv'
				? baseMapping.metric
				: undefined;
	const tile = metric?.tileMeters ?? catalogue?.defaultTileSizeMeters ?? [1, 1];
	return {
		tileMeters: [tile[0], tile[1]],
		rotation: metric?.rotation ?? 0,
		offset: metric ? [metric.offset[0], metric.offset[1]] : [0, 0],
	};
}

/**
 * The frozen `EffectiveSceneMaterial` reading. It is the scalar/tile projection of
 * the same resolution, kept for callers that need a value rather than a material.
 */
export function resolveSceneMaterial(
	document: LookSource,
	target: ResolveTarget,
): EffectiveSceneMaterial {
	const look = sceneFinishFor(document, target, {
		kind: 'metric',
		uvMeters: [1, 1],
		surfaceMeters: [1, 1],
	});
	const defaults = defaultsFor(document, target);
	return {
		catalogue: look.catalogue,
		slotUris: look.textures?.slotUris ?? {},
		roughness: look.material.roughness,
		metalness: look.material.metalness,
		color: typeof look.material.color === 'string' ? look.material.color : '#ffffff',
		defaultTileSizeMeters: defaults.tileMeters,
		rotation: defaults.rotation,
		offset: defaults.offset,
		normalScale:
			look.material.normalScale === undefined
				? null
				: [look.material.normalScale[0], look.material.normalScale[1]],
		variantSeed: look.textures?.variantSeed ?? `v${djb2(`${defaults.tileMeters.join(',')}`)}`,
	};
}
