<script lang="ts">
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';
	/**
	 * Scene entities in the world frame, shared by the editor Stage and the visitor.
	 *
	 * A Scene is world-local: every entity position is already project/world space,
	 * so entities render directly under the world root with no frame transform.
	 *
	 * Primitives, Forms, Artwork and models draw through the retained Scene entity
	 * representation (mounted once as `entities.object3d`, patched by item key);
	 * authored lights draw through the retained Scene light representation. Exactly
	 * one path draws any given entity, so nothing renders twice.
	 *
	 * The model support (glTF loader and skeleton-aware realization) is a prop
	 * rather than an import: the public preview supplies it statically (unchanged
	 * first-load graph), while the editor Stage supplies a lazily loaded one. Until
	 * it arrives every model draws its fallback. Geometry and material resolution
	 * have exactly one implementation, so editor and visitor cannot drift.
	 */
	import type { SceneRootRegistration } from '$lib/render/scene-artwork-representation';
	import { T, useThrelte } from '@threlte/core';
	import { untrack } from 'svelte';
	import type { RuntimeScene } from '@portfolio/project-model/scene';
	import { isSceneFormEntity } from '@portfolio/project-model/scene';
	import type { TextureLoadScope } from '$lib/render/resources/texture-store';
	import type { ProjectTextureScope } from '$lib/render/resources/project-texture-scope';
	import type { FinishOutcomeSink } from '$lib/render/resources/finish-outcome-sink';
	import { useRenderResources } from '$lib/render/resources/render-resources';
	import { tryUseCanvasRendererState } from '$lib/render/renderer-context';
	import { createSceneEntityRepresentation } from '$lib/render/scene-entity-representation';
	import type { SceneRenderDescription } from '$lib/render/resources/scene-render-item';
	import type { SceneModelSupport } from '$lib/render/scene-model-representation';
	import {
		describeSceneRender,
		type SceneFormSupport
	} from '$lib/render/scene-render-description';
	import type { ArtworkScope } from '$lib/render/artwork/artwork-scope';
	import { createSceneLightRepresentation } from '$lib/render/scene-light-representation';
	import { createAreaLightFaces } from '$lib/render/area-light-faces';
	import { describeSceneLights, EMPTY_SCENE_LIGHT_DESCRIPTION } from '$lib/render/scene-light-description';
	import { physicalLightKey } from '$lib/render/resources/light-descriptor';
	import { carrierChannelsForScene } from '$lib/render/materials/scene-finish';

	let {
		scene,
		textureScope = null,
		textureRevision = 0,
		artworkScope = null,
		onArtworkError,
		modelUrls = null,
		onFormRendererReady,
		onEntityRoot,
		/** Paper is an editor-only reading: it never draws authored Scene lights. */
		includeLights = true,
		modelSupport,
		onModelDrawn,
		onFinishOutcome
	}: {
		scene: RuntimeScene;
		textureScope?: TextureLoadScope | null;
		/**
		 * Bumped after a targeted texture Retry. A changed value asks only the
		 * items whose textures did not arrive to load them again; a bound look is
		 * left alone.
		 */
		textureRevision?: number;
		artworkScope?: ArtworkScope | null;
		onArtworkError?: (message: string) => void;
		/** Runtime-safe approved model bytes: model resource id → derivative URL. */
		modelUrls?: ReadonlyMap<string, string> | null;
		/** Optional Stage-only notification after a Form body has been built. */
		onFormRendererReady?: () => void;
		/** Optional renderer lifecycle observer; no authoring behavior lives here. */
		onEntityRoot?: SceneRootRegistration;
		/** The model support; `null` until a lazy host has fetched it. */
		modelSupport: SceneModelSupport | null;
		/** Optional Stage-only notification after a model instance was drawn or restyled. */
		onModelDrawn?: () => void;
		includeLights?: boolean;
		/** Optional Stage-only sink for sampled Finish view outcomes. */
		onFinishOutcome?: FinishOutcomeSink;
	} = $props();

	/**
	 * The retained primitive/Form subtree: one root for the shell's whole
	 * lifetime, one group and mesh per drawable entity, patched by content key.
	 * Materials and geometry are leases on this Canvas's stores.
	 */
	const resources = useRenderResources();
	const { invalidate } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const reflections = useWorldReflections();
	/** Every accepted Scene identity is a new optical source, even a light edit. */
	let sceneIdentity: RuntimeScene | null = null;
	let realizedScene: RuntimeScene | null = null;
	let realizedDescription: SceneRenderDescription | null = null;

	function incompleteGeometry() {
		if (realizedScene !== scene || realizedDescription === null) return 'scene-update-pending';
		const body = realizedDescription.unrealizedBodies?.[0];
		if (body !== undefined) return 'body:' + body;
		// The artwork handler attaches its retained group only after it draws the body.
		const artwork = realizedDescription.artworks.find(({ id }) => !entities.objectOf(id)?.parent);
		return artwork ? 'artwork:' + artwork.id : null;
	}
	/**
	 * Physical source identity of a Scene: every top-level member except the
	 * presentation-bearing environment. A presentation-only edit (lens, halo,
	 * material variant, artistic light scale) republishes `environment` and keeps
	 * every other member by reference, so it must not invalidate physical optical
	 * transport. Geometry, entity, material, texture and palette edits still do.
	 */
	function samePhysicalScene(a: RuntimeScene, b: RuntimeScene): boolean {
		const left = a as unknown as Record<string, unknown>;
		const right = b as unknown as Record<string, unknown>;
		const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
		for (const key of keys) {
			if (key === 'environment') continue;
			if (!Object.is(left[key], right[key])) return false;
		}
		return true;
	}
	$effect(() => {
		if (sceneIdentity === scene) return;
		const previous = sceneIdentity;
		sceneIdentity = scene;
		if (previous === null || !samePhysicalScene(previous, scene)) reflections?.markWorldChanged();
		else invalidate();
	});
	const entities = createSceneEntityRepresentation({
		reflectionAt: reflections?.at,
		reflectionLayout: reflections?.readLayout,
		store: resources.materials,
		geometry: resources.geometry,
		scope: () => textureScope,
		viewGeneration: rendererState === null ? undefined : () => rendererState.viewGeneration,
		onRoot: (id, root, acceptHit) => onEntityRoot?.(id, root, acceptHit),
		// Read inside the update effect, so a replaced scope re-runs it.
		artworkScope: () => artworkScope,
		onArtworkArrival: () => {
			reflections?.markWorldChanged('assets');
			invalidate();
			onFormRendererReady?.();
		},
		onArtworkError: (message) => onArtworkError?.(message),
		casters: resources.casters,
		// Read inside the update effect, so an arriving support or new URLs re-run it.
		modelSupport: () => modelSupport,
		modelUrls: () => modelUrls,
		onModelDrawn: () => {
			reflections?.markWorldChanged('assets');
			invalidate();
			onModelDrawn?.();
		},
		onItemDrawn: () => {
			reflections?.markWorldChanged('assets');
			invalidate();
			onModelDrawn?.();
		},
		onFinishOutcome: (outcome) => onFinishOutcome?.(outcome)
	});

	// A selected local Room changes which receivers own it. Scene entities that
	// were built before that selection hold an analytic binding; rebind them
	// in place (materials only, no geometry or entity rebuild).
	$effect(() => {
		void reflections?.selectionRevision;
		untrack(() => {
			if (entities.refreshReflection() > 0) invalidate();
		});
	});

	/**
	 * The Form kernel is fetched only once a document carries a form, so a project
	 * without forms never downloads the evaluator or its adapter. Until it arrives
	 * the description omits form items — the same visibility the lazy component
	 * mount had — and the next update builds them.
	 */
	let formSupport = $state<SceneFormSupport | null>(null);
	const hasForms = $derived(scene.entities.some((entity) => isSceneFormEntity(entity) || entity.kind === 'assembly'));
	$effect(() => {
		if (formSupport !== null || !hasForms) return;
		let cancelled = false;
		let attempt = 0;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const load = (): void => {
			void import('$lib/render/scene-form-support')
				.then((module) => {
					if (!cancelled) formSupport = module.sceneFormSupport;
				})
				.catch(() => {
					attempt += 1;
					if (!cancelled && attempt < 3) timer = setTimeout(load, 2_000);
				});
		};
		load();
		return () => {
			cancelled = true;
			if (timer !== null) clearTimeout(timer);
		};
	});

	/**
	 * One update per description identity. `describeSceneRender` memoises by the
	 * retained `RuntimeScene`, so an edit that does not touch Scene hands back the
	 * same description and the representation does nothing.
	 */
	$effect(() => {
		// A verified carrier channel count is a new description input: a Cutout
		// that was waiting on byte facts can now admit or repair itself.
		void textureRevision;
		const carrierScope = textureScope as ProjectTextureScope | null;
		const channelsOf =
			carrierScope === null || typeof carrierScope.carrierChannelsOf !== 'function'
				? undefined
				: carrierChannelsForScene(scene, (assetId) => carrierScope.carrierChannelsOf(assetId));
		const description = describeSceneRender(scene, formSupport, channelsOf, textureRevision);
		const stats = entities.update(description);
		realizedScene = scene;
		realizedDescription = description;
		if (stats.forms > 0) onFormRendererReady?.();
		const art = stats.artworks;
		// A moved or rebuilt Artwork changed the frame imperatively; Threlte cannot see it.
		if (art.rebodied + art.moved + art.released + art.detached > 0) invalidate();
		if (art.rebodied + art.moved + art.released + art.detached + art.sourced > 0)
			reflections?.markWorldChanged('assets');
		const models = stats.models;
		// Built, moved, replaced or released models changed the frame imperatively.
		if (models.built + models.moved + models.replaced + models.refallbacked + models.released > 0) invalidate();
		// Accepted Scene content is part of the capture source identity. Appearance
		// arrivals mark themselves; a structural change marks here, once per update.
		if (
			stats.built + stats.released + models.built + models.moved + models.replaced +
			models.refallbacked + models.released > 0
		)
			reflections?.markWorldChanged();
	});

	/** The revision whose retry has already been applied; the first effect run is a no-op. */
	let seenTextureRevision: number | null = null;
	$effect(() => {
		// Read the revision so a creator's Retry re-runs this effect. The initial
		// mount already asked for every item's textures in the update effect above.
		if (seenTextureRevision === null) {
			seenTextureRevision = textureRevision;
			return;
		}
		if (textureRevision === seenTextureRevision) return;
		seenTextureRevision = textureRevision;
		entities.reloadTextures();
	});

	$effect(() => () => entities.dispose());

	/**
	 * Authored Point, Spot and Area lights: resolved once per Scene identity,
	 * realized by this Canvas's light store and placed by one retained root. An
	 * unrelated edit hands back the same description and touches no light; a
	 * changed light updates in place; a changed kind is replaced. Paper draws no
	 * authored light, so it releases them all. An Area's luminous face is a world
	 * surface drawn beside it from the material store.
	 */
	const lights = createSceneLightRepresentation({ lights: resources.lights });
	const areaFaces = createAreaLightFaces({ materials: resources.materials });
	/** Physical light identity: ignores artistic raster-only departures. */
	function physicalLightsIdentity(description: ReturnType<typeof describeSceneLights>): string {
		return description.items
			.map((item) => `${item.id}|${item.placementKey}|${physicalLightKey(item.light)}`)
			.join('\n');
	}
	let physicalLightsKey: string | null = null;
	$effect(() => {
		const description = includeLights ? describeSceneLights(scene) : EMPTY_SCENE_LIGHT_DESCRIPTION;
		const nextPhysicalKey = physicalLightsIdentity(description);
		const previousPhysicalKey = physicalLightsKey;
		physicalLightsKey = nextPhysicalKey;
		const stats = lights.update(description);
		areaFaces.update(description, (id) => lights.lightOf(id));
		const structural = stats.built + stats.moved + stats.released > 0;
		const physicalLightChanged =
			previousPhysicalKey === null
				? structural || stats.updated > 0
				: nextPhysicalKey !== previousPhysicalKey;
		if (structural || physicalLightChanged) reflections?.markWorldChanged();
		if (stats.built + stats.updated + stats.moved + stats.released > 0) invalidate();
	});
	$effect(() => () => {
		areaFaces.dispose();
		lights.dispose();
	});

	/**
	 * The retained Scene root is the capture-visible content: primitives, Forms,
	 * Artworks and models, but never editor ink. Registration is by root, so a
	 * rebuilt item needs no second registration.
	 */
	$effect(() => reflections?.registerCaptureRoot(entities.object3d, 'content', incompleteGeometry));
</script>

<!-- The retained Scene root (primitives, Forms, Artworks, models): mounted once, patched in place. -->
<T is={entities.object3d} />

<!-- The retained authored lights: mounted once, patched in place. -->
<T is={lights.object3d} />
