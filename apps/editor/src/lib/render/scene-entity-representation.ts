/**
 * The retained Scene entity representation for primitives and Forms.
 *
 * Scene primitives and Forms are retained here rather than mounted as one Svelte
 * component per entity, on the representation contract the Wall, object and Room
 * representations share:
 *
 * - **One root, mounted once.** `object3d` is the subtree the shell mounts; it is
 *  never replaced.
 * - **Patched by item key.** `update` compares each item's content key and
 *  touches only what changed. An unchanged entity keeps its group, mesh, buffer,
 *  material and texture lease.
 * - **Geometry and materials come from the stores.** The unit/Form buffer is a
 *  lease on the Canvas `GeometryStore`; the surface is a lease on the Canvas
 *  `MaterialStore`. Equal looks share one material, so 196 primitives with three
 *  looks hold three instances.
 * - **`objectOf` and `onRoot` replace a subtree search.** The host's pick source
 *  registers each item's root; selection reads the same object.
 *
 * Texture variants are loaded per look and bound to the shared material when they
 * arrive. A failed or partial load keeps the untextured surface. Releases are
 * deferred by the texture store, so a rebuilt entity that reuses a look does not
 * delete and re-upload its bytes inside one update.
 *
 * Artwork is a family handler under the same root: `description.artworks`
 * goes to `scene-artwork-representation`, which leases from the same stores.
 *
 * Models are the second family handler: `description.models` goes to
 * `scene-model-representation`, which draws each fallback from the same stores
 * and realizes the loaded template through the lazily injected model support.
 *
 * Deliberately not owned here: lights and any editor affordance. Authored lights
 * are the sibling `scene-light-representation`, realized by the Canvas
 * light store, so one Scene entity is never drawn twice.
 */
import { Group, Mesh, type Object3D } from 'three';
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
	type ArtworkImageSource,
	type SceneArtworkStats,
} from './scene-artwork-representation';
import {
	createSceneModelRepresentation,
	type SceneModelState,
	type SceneModelStats,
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
	beginFinishOutcomeRequest,
	classifyFinishViewIssues,
	type FinishOutcomeSink,
} from './resources/finish-outcome-sink';

/** What one update did, as counts — tests read these, never a stopwatch. */
export type SceneEntityRepresentationStats = {
	/** Drawable items after the update. */
	readonly items: number;
	/** Items rebuilt by this update (new or changed). */
	readonly built: number;
	/** Items kept from the previous update. */
	readonly retained: number;
	/** Items removed and released because the Scene no longer has them. */
	readonly released: number;
	/** Of the built items, how many are Forms: the arrival notification's count. */
	readonly forms: number;
	/** Of the built items, how many acquired a texture variant in this update. */
	readonly textured: number;
	/** The artwork handler's own counts for this update. */
	readonly artworks: SceneArtworkStats;
	/** The model handler's own counts for this update. */
	readonly models: SceneModelStats;
};

export type SceneEntityRepresentationOptions = {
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
	readonly onRoot?: (id: string, root: Object3D) => (() => void) | void;
	/** The artwork scope this Canvas draws images from. Read on every update. */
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
	/** A model's load status changed. */
	readonly onModelState?: (id: string, state: SceneModelState) => void;
	/** Optional Stage-only sink for sampled Finish view outcomes. */
	readonly onFinishOutcome?: FinishOutcomeSink;
};

export type SceneEntityRepresentation = {
	/** The subtree to mount; it is never replaced, only reconciled. */
	readonly object3d: Group;
	update(description: SceneRenderDescription): SceneEntityRepresentationStats;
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

type RetainedItem = {
	readonly key: string;
	readonly item: SceneRenderItem;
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

/** A channel nobody listens to, for a host with no shadow owner. */
const NO_CASTERS: CasterChannel = {
	publish() {},
	subscribe: () => () => {},
	playing: () => 0,
	dispose() {},
};

export function createSceneEntityRepresentation(
	options: SceneEntityRepresentationOptions,
): SceneEntityRepresentation {
	const object3d = new Group();
	object3d.name = 'SceneEntities';
	const artworks = createSceneArtworkRepresentation({
		store: options.store,
		geometry: options.geometry,
		onArrival: (id) => options.onArtworkArrival?.(id),
		onError: (message) => options.onArtworkError?.(message),
	});
	object3d.add(artworks.object3d);
	const models = createSceneModelRepresentation({
		store: options.store,
		geometry: options.geometry,
		casters: options.casters ?? NO_CASTERS,
		viewGeneration: options.viewGeneration,
		onRoot: (id, root) => options.onRoot?.(id, root),
		onDrawn: (id) => options.onModelDrawn?.(id),
		onState: (id, state) => options.onModelState?.(id, state),
		onFinishOutcome: options.onFinishOutcome,
	});
	object3d.add(models.object3d);
	const retained = new Map<string, RetainedItem>();
	const pending = new Set<Promise<void>>();
	let disposed = false;
	let previous: SceneRenderDescription | null = null;

	function releaseItem(entry: RetainedItem): void {
		entry.generation += 1;
		entry.controller?.abort();
		entry.controller = null;
		entry.unregister?.();
		entry.unregister = null;
		entry.group.removeFromParent();
		// The material lease goes back before the variant it binds, so the store
		// never constructs a material whose maps are already on their way out.
		entry.material.release();
		// The views go back after the material that samples them.
		entry.views?.release();
		entry.views = null;
		if (entry.variant !== null) {
			releaseEffectiveVariant(
				entry.variant.seed,
				entry.variant.rx,
				entry.variant.ry,
				entry.variant.rotation,
				entry.variant.scope,
				entry.variant.offset,
			);
			entry.variant = null;
		}
		entry.geometry.release();
	}

	function loadTextures(entry: RetainedItem, item: SceneRenderItem): void {
		const textures = item.textures;
		const scope = options.scope?.() ?? null;
		const finish = item.material.kind === 'standard' ? item.material.finish : undefined;
		if ((finish === undefined || textures === null) && item.finishKey !== undefined) {
			// A Finish that no longer samples any image (Turn off its last role) is
			// healthy. Report that terminal state so an older runtime incident cannot
			// outlive the look that produced it.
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
			// The sampled path: acquire every view the plan names, then bind the
			// node material in one switch. A budget refusal or a failed page keeps
			// the plain resolved surface and reports the scoped diagnostic.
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
					let next: MaterialLease;
					try {
						next = options.store.acquire(item.material, undefined, undefined, lease.views);
					} catch (error) {
						lease.release();
						throw error;
					}
					const base = entry.material;
					entry.material = next;
					entry.views?.release();
					entry.views = lease;
					entry.texturesReady = true;
					entry.mesh.material = next.material;
					base.release();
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
				// A released or rebuilt item, or a disposed representation, must not be
				// patched by a late arrival.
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
				const next: MaterialLease = options.store.acquire(descriptor, maps as MaterialTextureMaps);
				const base = entry.material;
				entry.material = next;
				entry.variant = { seed: textures.variantSeed, rx, ry, rotation, offset, scope };
				entry.texturesReady = true;
				entry.mesh.material = next.material;
				// The untextured surface is no longer this item's look. Another entity
				// still holding it keeps the instance alive.
				base.release();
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

	function build(item: SceneRenderItem): RetainedItem {
		countWork('representation:scene-entity-entry-test');
		const group = new Group();
		group.name = `SceneEntity:${item.id}`;
		group.position.set(...item.transform.position);
		group.rotation.set(...item.transform.rotation);
		group.scale.set(...item.transform.scale);

		const geometry = options.geometry.acquire(item.geometry);
		const sampled = item.material.kind === 'standard' && item.material.finish !== undefined;
		const { finish: _finish, textures: _textures, ...plain } = item.material;
		const material = options.store.acquire(
			sampled ? (plain as StandardMaterialDescriptor) : item.material,
		);
		const mesh = new Mesh(geometry.geometry, material.material);
		mesh.name = `SceneEntityBody:${item.id}`;
		mesh.scale.set(...item.geometryScale);
		mesh.castShadow = item.castShadow;
		mesh.receiveShadow = item.receiveShadow;
		group.add(mesh);
		object3d.add(group);

		const entry: RetainedItem = {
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
			unregister: options.onRoot?.(item.id, group) ?? null,
		};
		loadTextures(entry, item);
		return entry;
	}

	return {
		object3d,

		update(description) {
			if (disposed) throw new Error('the scene entity representation has been disposed');
			// The artwork scope can change without a new description (a Preview
			// replaces its scope), so the artwork handler is asked on every update;
			// it does nothing when neither its items nor its scope changed.
			const artworkStats = artworks.update(description.artworks, options.artworkScope?.() ?? null);
			// Likewise the model support, URLs and texture scope arrive or change without
			// a new description; the handler does nothing when none of them changed.
			const modelStats = models.update(description.models, {
				support: options.modelSupport?.() ?? null,
				urls: options.modelUrls?.() ?? null,
				scope: options.scope?.() ?? null,
			});
			if (previous === description) {
				return {
					items: retained.size,
					built: 0,
					retained: retained.size,
					released: 0,
					forms: 0,
					textured: 0,
					artworks: artworkStats,
					models: modelStats,
				};
			}
			previous = description;
			let built = 0;
			let kept = 0;
			let forms = 0;
			let textured = 0;
			const present = new Set<string>();

			for (const item of description.items) {
				present.add(item.id);
				const existing = retained.get(item.id);
				if (existing !== undefined && existing.key === item.key) {
					kept += 1;
					continue;
				}
				if (existing !== undefined) {
					releaseItem(existing);
					retained.delete(item.id);
				}
				const entry = build(item);
				retained.set(item.id, entry);
				built += 1;
				if (item.geometry.kind === 'form') forms += 1;
				if (entry.textures) textured += 1;
			}

			let released = 0;
			for (const [id, entry] of retained) {
				if (present.has(id)) continue;
				releaseItem(entry);
				retained.delete(id);
				released += 1;
			}

			return {
				items: retained.size,
				built,
				retained: kept,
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

		objectOf(id) {
			return retained.get(id)?.group ?? artworks.objectOf(id) ?? models.objectOf(id);
		},

		modelStateOf(id) {
			return models.stateOf(id);
		},

		async idle() {
			// A handler can enqueue another job (a variant that resolves into a
			// material acquire), so the loop drains until nothing is pending.
			while (pending.size > 0) await Promise.all([...pending]);
			await artworks.idle();
			await models.idle();
		},

		dispose() {
			if (disposed) return;
			disposed = true;
			previous = null;
			for (const entry of retained.values()) releaseItem(entry);
			retained.clear();
			artworks.dispose();
			artworks.object3d.removeFromParent();
			models.dispose();
			models.object3d.removeFromParent();
		},
	};
}
