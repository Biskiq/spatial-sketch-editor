import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { ReflectionBinding } from './resources/reflection-store';
/**
 * Retain primitives and Forms by draw key, and delegate Artwork and model
 * lifetimes to their family handlers. The Canvas owns every buffer and material.
 * The pick index receives each retained root directly.
 */
import {
	unchangedStats,
	type SceneEntityRepresentationStats,
} from './scene-entity-representation-stats';
export type { SceneEntityRepresentationStats } from './scene-entity-representation-stats';
import { releaseEntityItem } from './scene-entity-release';
import { refreshEntityReflections } from './scene-entity-reflection';
import { createAssemblyDrawRoots } from './scene-assembly-draw-roots';
import { itemBounds } from './scene-item-bounds';
import { registerOpticalEntity } from './optics/identity';
import type { SurfaceProxy } from './resources/exact-surface-material';
import { registerExactCandidate } from './optics/exact-surface-admission';
import { Group, Mesh, type Object3D } from 'three';
import type { EntityReflection } from './reflection-bindings';
import { countWork } from '@portfolio/layout-core/kernel';
import type { MaterialLease, MaterialStore, MaterialTextureMaps } from './resources/material-store';
import type { GeometryLease, GeometryStore } from './resources/geometry-store';
import {
	MATERIAL_TEXTURE_SLOTS,
	type MaterialTextureKeys,
	type StandardMaterialDescriptor,
} from './resources/material-descriptor';
import type { SceneRenderDescription, SceneRenderItem } from './resources/scene-render-item';
import {
	createSceneArtworkRepresentation,
	type SceneRootRegistration,
	type ArtworkImageSource,
} from './scene-artwork-representation';
import {
	createSceneModelRepresentation,
	type SceneModelState,
	type SceneModelSupport,
} from './scene-model-representation';
import type { CasterChannel } from './resources/caster-channel';
import {
	acquireEffectiveVariant,
	effectiveTextureVariantKey,
	loadEffectiveTextures,
	releaseEffectiveVariant,
	type LoadedTextureMaps,
	type TextureLoadScope,
} from './resources/texture-store';
import {
	acquireFinishViews,
	type FinishViewGeneration,
	type FinishViewLease,
} from './resources/finish-views';
import {
	applyLinkedEmission,
	emissionChanged,
	type EmissiveMaterial,
} from './resources/finish-sampling';
import {
	beginFinishOutcomeRequest,
	classifyFinishViewIssues,
	type FinishOutcomeSink,
} from './resources/finish-outcome-sink';

export type SceneEntityRepresentationOptions = {
	readonly reflectionLayout?: () => CompiledLayoutGeometry;
	readonly reflectionAt?: EntityReflection;
	/** The Canvas material store: the one factory for a world surface. */
	readonly store: MaterialStore;
	/** The Canvas geometry store: unit buffers and canonical Form buffers. */
	readonly geometry: GeometryStore;
	/** The texture cache namespace this Canvas loads under (release scope). */
	readonly scope?: () => TextureLoadScope | null;
	/** The owning Canvas's generation; a replacement refuses only its own loads. */
	readonly viewGeneration?: () => FinishViewGeneration | null;
	/**
	 * Register an item's root with the host's pick index. The representation
	 * calls it when an item is built and the returned unregister when it is
	 * released, so the pick source never walks a subtree to find an entity.
	 */
	readonly onRoot?: SceneRootRegistration;
	readonly artworkScope?: () => ArtworkImageSource | null;
	/** An Artwork's image arrived and is drawn. */
	readonly onArtworkArrival?: (id: string) => void;
	/** An Artwork's image could not be drawn. */
	readonly onArtworkError?: (message: string) => void;
	/** The Canvas caster channel the model handler publishes on. */
	readonly casters?: CasterChannel;
	/** The lazily loaded model support; null until it arrives. Read on every update. */
	readonly modelSupport?: () => SceneModelSupport | null;
	/** Resolved approved creator-model bytes. Read on every update. */
	readonly modelUrls?: () => ReadonlyMap<string, string> | null;
	/** A model instance was drawn or restyled. */
	readonly onModelDrawn?: (id: string) => void;
	/** A primitive/Form item drew its arrived texture look. */
	readonly onItemDrawn?: (id: string) => void;
	/** A primitive/Form item reflects another capture; its surface is what it was. */
	readonly onReflectionBound?: (id: string) => void;
	/** A model's load status changed. */
	readonly onModelState?: (id: string, state: SceneModelState) => void;
	/** Optional Stage-only sink for sampled Finish view outcomes. */
	readonly onFinishOutcome?: FinishOutcomeSink;
};

export type SceneEntityRepresentation = {
	/** The subtree to mount; it is never replaced, only reconciled. */
	readonly object3d: Group;
	update(description: SceneRenderDescription): SceneEntityRepresentationStats;
	/** Re-evaluate accepted Room membership and rebind changed receivers. */
	refreshReflection(): number;
	/** The retained root drawing this entity, or null. Reads the owned index. */
	objectOf(id: string): Object3D | null;
	/** A model's load status, or null when no model has this id. */
	modelStateOf(id: string): SceneModelState | null;
	/**
	 * Retry the textures that failed, without rebuilding any item. A creator's
	 * targeted Retry drops the failed source entry first, then calls this: every
	 * item whose images did not arrive asks again, and items that already bound
	 * their variant are left untouched.
	 */
	reloadTextures(): void;
	/** Resolves when no texture variant is still arriving. Observation only. */
	idle(): Promise<void>;
	/** Release every retained item, its leases and its pick registration. Idempotent. */
	dispose(): void;
};

type VariantLease = {
	readonly seed: string;
	readonly rx: number;
	readonly ry: number;
	readonly rotation: number;
	readonly offset: readonly [number, number];
	readonly scope: TextureLoadScope | null;
};

export type RetainedItem = {
	/** V1's admitted exact surface, or null for triangles. */
	exact: SurfaceProxy | null;
	/** Withdraws an authored solid from exact admission. */
	withdraw: (() => void) | null;
	reflection?: ReflectionBinding | null;
	materialInputs: Parameters<MaterialStore['acquire']>;
	readonly key: string;
	/** The latest description for this identity, including a changed emission. */
	item: SceneRenderItem;
	readonly group: Group;
	readonly mesh: Mesh;
	readonly geometry: GeometryLease;
	material: MaterialLease;
	readonly textures: boolean;
	/** Whether a texture variant has been bound; a failed load stays false. */
	texturesReady: boolean;
	variant: VariantLease | null;
	/** The sampled views bound to a Finish surface. */
	views: FinishViewLease | null;
	/** Cancels the in-flight view load when the item is rebuilt or released. */
	controller: AbortController | null;
	/** Bumped whenever the item is rebuilt or released, so a late load cannot patch it. */
	generation: number;
	unregister: (() => void) | null;
};

/**
 * The descriptor a textured material is acquired under.
 *
 * The variant key is the texture store's own name for the loaded maps, so the
 * material key records the texture identity and two entities sharing a look (and
 * therefore a variant) share one material instance.
 */
function texturedDescriptor(
	base: StandardMaterialDescriptor,
	maps: LoadedTextureMaps,
	variantKey: string,
): StandardMaterialDescriptor | null {
	const textures: Partial<Record<(typeof MATERIAL_TEXTURE_SLOTS)[number], string>> = {};
	let bound = false;
	for (const slot of MATERIAL_TEXTURE_SLOTS) {
		if (maps[slot] === undefined) continue;
		textures[slot] = variantKey;
		bound = true;
	}
	if (!bound) return null;
	const keys: MaterialTextureKeys = textures;
	return { ...base, textures: keys } satisfies StandardMaterialDescriptor;
}

function withReflection(
	[descriptor, maps, source, views]: RetainedItem['materialInputs'],
	reflection?: ReflectionBinding | null,
	exact: SurfaceProxy | null = null,
): RetainedItem['materialInputs'] {
	return [descriptor, maps, source, views, reflection, exact];
}

/** The descriptor a retained item acquires, with a sampled plan kept beside it. */
function baseDescriptor(material: SceneRenderItem['material']): StandardMaterialDescriptor {
	if (material.kind !== 'standard' || material.finish === undefined) return material;
	const { finish: _finish, textures: _textures, ...plain } = material;
	return plain as StandardMaterialDescriptor;
}

function reflectionFor(
	item: SceneRenderItem,
	at?: EntityReflection,
	layout?: CompiledLayoutGeometry,
) {
	// Admission is the producer's, not this call site's: the store decides which
	// standard receivers are admissible and whether they carry analytic or local
	// radiance. A matte standard surface simply receives no binding.
	return item.material.kind === 'standard'
		? at?.(item.transform.position, layout, itemBounds(item))
		: null;
}

/** A channel nobody listens to, for a host with no shadow owner. */
const NO_CASTERS: CasterChannel = {
	publish() {},
	subscribe: () => () => {},
	playing: () => 0,
	dispose() {},
};

function setMaterial(
	store: MaterialStore,
	entry: RetainedItem,
	inputs = entry.materialInputs,
	reflection = entry.reflection,
) {
	const next = store.acquire(...withReflection(inputs, reflection, entry.exact));
	entry.mesh.material = next.material;
	entry.material.release();
	entry.material = next;
	entry.materialInputs = inputs;
	entry.reflection = reflection;
}

function place(group: Group, { position, rotation, scale }: SceneRenderItem['transform']): void {
	group.position.set(...position);
	group.rotation.set(...rotation);
	group.scale.set(...scale);
}

function withOpticalRootRegistration(onRoot?: SceneRootRegistration): SceneRootRegistration {
	return (id, root, acceptHit) => {
		registerOpticalEntity(root, id);
		return onRoot?.(id, root, acceptHit);
	};
}

export function createSceneEntityRepresentation(
	options: SceneEntityRepresentationOptions,
): SceneEntityRepresentation {
	const object3d = new Group();
	object3d.name = 'SceneEntities';
	const onRoot = withOpticalRootRegistration(options.onRoot);
	const artworks = createSceneArtworkRepresentation({
		store: options.store,
		geometry: options.geometry,
		onArrival: options.onArtworkArrival,
		onRoot,
		onError: options.onArtworkError,
	});
	const models = createSceneModelRepresentation({
		store: options.store,
		geometry: options.geometry,
		casters: options.casters ?? NO_CASTERS,
		viewGeneration: options.viewGeneration,
		onRoot,
		onDrawn: (id) => options.onModelDrawn?.(id),
		onState: (id, state) => options.onModelState?.(id, state),
		onFinishOutcome: options.onFinishOutcome,
	});
	object3d.add(artworks.object3d, models.object3d);
	const retained = new Map<string, RetainedItem>();
	const assemblyRoots = createAssemblyDrawRoots(object3d, onRoot);
	const pending = new Set<Promise<void>>();
	let disposed = false;
	let previous: SceneRenderDescription | null = null;
	function loadTextures(entry: RetainedItem, item: SceneRenderItem): void {
		const textures = item.textures;
		const scope = options.scope?.() ?? null;
		const finish = item.material.kind === 'standard' ? item.material.finish : undefined;
		if ((finish === undefined || textures === null) && item.finishKey !== undefined) {
			// Retire any older incident when the Finish no longer samples images.
			options.onFinishOutcome?.({
				targetKey: `entity:${item.id}`,
				finishKey: item.finishKey,
				state: 'ready',
				issues: [],
				sampledPins: [],
				requestGeneration: beginFinishOutcomeRequest(),
			});
		}
		if (textures === null) return;
		if (finish !== undefined) {
			// Retain the plain surface until all sampled views are ready.
			const sources = textures.views ?? [];
			const sampledPins = [
				...new Set(sources.flatMap((source) => (source.pin === undefined ? [] : [source.pin]))),
			];
			const generation = entry.generation;
			const controller = new AbortController();
			entry.controller?.abort();
			entry.controller = controller;
			const targetKey = `entity:${item.id}`;
			const requestGeneration = beginFinishOutcomeRequest();
			if (item.finishKey !== undefined) {
				options.onFinishOutcome?.({
					targetKey,
					finishKey: item.finishKey,
					state: 'pending',
					issues: [],
					sampledPins,
					requestGeneration,
				});
			}
			const job: Promise<void> = acquireFinishViews(
				sources,
				scope,
				controller.signal,
				options.viewGeneration?.() ?? undefined,
			)
				.then((lease) => {
					if (disposed || entry.generation !== generation) {
						lease.release();
						return;
					}
					const named = new Set(sources.map((source) => source.view));
					const complete =
						lease.issues.length === 0 && Object.keys(lease.views).length === named.size;
					if (item.finishKey !== undefined) {
						options.onFinishOutcome?.({
							targetKey,
							finishKey: item.finishKey,
							state: classifyFinishViewIssues(lease.issues, complete),
							issues: lease.issues,
							sampledPins,
							requestGeneration,
						});
					}
					if (!complete) {
						lease.release();
						if (import.meta.env.DEV) {
							for (const issue of lease.issues) {
								console.warn(`[scene-entity] ${item.id}: ${issue.code}`, issue);
							}
						}
						return;
					}
					try {
						setMaterial(options.store, entry, [item.material, undefined, undefined, lease.views]);
					} catch (error) {
						lease.release();
						throw error;
					}
					entry.views?.release();
					entry.views = lease;
					entry.texturesReady = true;
					options.onItemDrawn?.(item.id);
				})
				.catch(() => {
					/* A failed view load keeps the resolved untextured surface. */
				});
			pending.add(job);
			const settle = (): void => {
				pending.delete(job);
			};
			void job.then(settle, settle);
			return;
		}
		const [rx, ry] = textures.repeat;
		const { rotation, offset } = textures;
		const generation = entry.generation;
		const job: Promise<void> = loadEffectiveTextures(textures, scope)
			.then((result) => {
				// Ignore stale arrivals.
				if (disposed || entry.generation !== generation) return;
				if (result.status !== 'ready' && result.status !== 'partial') return;
				const maps = acquireEffectiveVariant(textures, rx, ry, rotation, scope, offset);
				const variantKey = effectiveTextureVariantKey(
					textures.variantSeed,
					rx,
					ry,
					rotation,
					scope,
					offset,
				);
				const descriptor = texturedDescriptor(item.material, maps, variantKey);
				if (descriptor === null) {
					releaseEffectiveVariant(textures.variantSeed, rx, ry, rotation, scope, offset);
					return;
				}
				setMaterial(options.store, entry, [descriptor, maps as MaterialTextureMaps]);
				entry.variant = {
					seed: textures.variantSeed,
					rx,
					ry,
					rotation,
					offset,
					scope,
				};
				entry.texturesReady = true;
				options.onItemDrawn?.(item.id);
			})
			.catch(() => {
				/* A failed load keeps the untextured surface, as the component did. */
			});
		pending.add(job);
		const settle = (): void => {
			pending.delete(job);
		};
		void job.then(settle, settle);
	}

	function build(item: SceneRenderItem, reflection?: ReflectionBinding | null): RetainedItem {
		countWork('representation:scene-entity-entry-test');
		const group = new Group();
		group.name = `SceneEntity:${item.id}`;
		place(group, item.transform);

		const geometry = options.geometry.acquire(item.geometry);
		const materialInputs: RetainedItem['materialInputs'] = [baseDescriptor(item.material)];
		const material = options.store.acquire(...withReflection(materialInputs, reflection));
		const mesh = new Mesh(geometry.geometry, material.material);
		mesh.name = `SceneEntityBody:${item.id}`;
		mesh.scale.set(...item.geometryScale);
		mesh.castShadow = item.castShadow;
		mesh.receiveShadow = item.receiveShadow;
		group.add(mesh);
		const unregister =
			item.component === undefined
				? (object3d.add(group), onRoot(item.id, group) ?? null)
				: assemblyRoots.attach(item.component, group, mesh);
		const entry: RetainedItem = {
			exact: null,
			withdraw: null,
			materialInputs,
			reflection,
			key: item.key,
			item,
			group,
			mesh,
			geometry,
			material,
			textures: item.textures !== null,
			texturesReady: false,
			variant: null,
			views: null,
			controller: null,
			generation: 0,
			unregister,
		};
		if (
			item.geometry.kind === 'unit' &&
			(item.geometry.shape === 'sphere' || item.geometry.shape === 'cylinder')
		)
			entry.withdraw = registerExactCandidate(mesh, {
				kind: item.geometry.shape,
				material: () => entry.material.material,
				bind(exact) {
					entry.exact = exact;
					setMaterial(options.store, entry);
					// The silhouette changed: shadow maps and every World product re-read it.
					options.casters?.publish({ kind: 'changed', entity: item.id });
					options.onItemDrawn?.(item.id);
				},
			});
		loadTextures(entry, item);
		return entry;
	}

	let previousLayout: CompiledLayoutGeometry | undefined;
	return {
		object3d,

		update(description) {
			if (disposed) throw new Error('the scene entity representation has been disposed');
			const artworkStats = artworks.update(description.artworks, options.artworkScope?.() ?? null);
			const layout = options.reflectionLayout?.();
			const modelStats = models.update(description.models, {
				reflectionLayout: layout,
				reflectionAt: options.reflectionAt,
				support: options.modelSupport?.() ?? null,
				urls: options.modelUrls?.() ?? null,
				scope: options.scope?.() ?? null,
			});
			if (previous === description && previousLayout === layout)
				return unchangedStats(retained.size, artworkStats, modelStats);
			previous = description;
			previousLayout = layout;
			let built = 0;
			let kept = 0;
			let moved = 0;
			let forms = 0;
			let textured = 0;
			const present = new Set<string>();

			for (const item of description.items) {
				const retainedId =
					item.component === undefined ? `entity:${item.id}` : `component:${item.id}`;
				present.add(retainedId);
				const existing = retained.get(retainedId);
				const reflection = reflectionFor(item, options.reflectionAt, layout);
				if (existing !== undefined && existing.key === item.key) {
					// Glow changes update the uniform on the existing material lease.
					const nextBase = baseDescriptor(item.material);
					const emissionChangedNow = emissionChanged(existing.item.material, item.material);
					if (emissionChangedNow) {
						applyLinkedEmission(
							existing.material.material as unknown as EmissiveMaterial,
							nextBase,
						);
					}
					if (existing.item.placementKey !== item.placementKey) {
						place(existing.group, item.transform);
						moved += 1;
					}
					existing.item = item;
					// With the same key only the glow and the place can differ: arrived textures stay.
					existing.materialInputs = [
						{
							...existing.materialInputs[0],
							emissiveLinear: nextBase.emissiveLinear,
						} as StandardMaterialDescriptor,
						existing.materialInputs[1],
						existing.materialInputs[2],
						existing.materialInputs[3],
						existing.reflection,
					];
					if (existing.reflection !== reflection) {
						setMaterial(options.store, existing, existing.materialInputs, reflection);
						options.onReflectionBound?.(item.id);
					} else if (emissionChangedNow) {
						options.onItemDrawn?.(item.id);
					}
					kept += 1;
					continue;
				}
				if (existing !== undefined) {
					releaseEntityItem(existing);
					retained.delete(retainedId);
				}
				const entry = build(item, reflection);
				retained.set(retainedId, entry);
				built += 1;
				if (item.geometry.kind === 'form') forms += 1;
				if (entry.textures) textured += 1;
			}

			let released = 0;
			for (const [id, entry] of retained) {
				if (present.has(id)) continue;
				releaseEntityItem(entry);
				retained.delete(id);
				released += 1;
			}

			return {
				items: retained.size,
				built,
				retained: kept,
				moved,
				released,
				forms,
				textured,
				artworks: artworkStats,
				models: modelStats,
			};
		},

		reloadTextures() {
			if (disposed) return;
			for (const entry of retained.values()) {
				if (!entry.textures || entry.texturesReady) continue;
				entry.controller?.abort();
				entry.generation += 1;
				loadTextures(entry, entry.item);
			}
			models.reloadTextures();
		},

		refreshReflection() {
			if (disposed) return 0;
			return refreshEntityReflections({
				retained,
				options,
				models,
				reflectionFor,
				apply: (entry, reflection) =>
					setMaterial(options.store, entry, entry.materialInputs, reflection),
			});
		},

		objectOf(id) {
			return (
				assemblyRoots.objectOf(id) ??
				retained.get(`entity:${id}`)?.group ??
				artworks.objectOf(id) ??
				models.objectOf(id)
			);
		},

		modelStateOf(id) {
			return models.stateOf(id);
		},

		async idle() {
			while (pending.size > 0) await Promise.all([...pending]);
			await artworks.idle();
			await models.idle();
		},

		dispose() {
			if (disposed) return;
			disposed = true;
			previous = null;
			for (const entry of retained.values()) releaseEntityItem(entry);
			retained.clear();
			artworks.dispose();
			artworks.object3d.removeFromParent();
			models.dispose();
			models.object3d.removeFromParent();
		},
	};
}
