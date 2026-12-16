<script lang="ts">
	/**
	 * X1 · the World's expressive overlay.
	 *
	 * Mounted beside the retained World roots on the Stage and in Preview. It
	 * reads the session's presentation choice, builds marks from the accepted
	 * Layout compile, the accepted Scene primitives and the approved imported
	 * model islands, and asks for exactly one frame after a rebuild. A physical
	 * presentation mounts nothing.
	 *
	 * The layer is enabled here only for the Preview surface; the Stage's own
	 * camera mask includes the style layer when the World is visible, so Paper
	 * (which hides the World) hides the treatment with it.
	 */
	import { useThrelte } from '@threlte/core';
	import { untrack } from 'svelte';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import { isSceneModelEntity, type RuntimeScene } from '@portfolio/project-model/scene';
	import { T } from '@threlte/core';
	import { styleSession, worldSignature } from '$lib/render/presentation/style/session.svelte';
	import { styleRecipeOfPresentation } from '$lib/render/presentation/style/recipe';
	import type { ImportStyleOccurrence } from '$lib/render/presentation/style/import-domains';
	import { createStyleOverlay } from '$lib/render/presentation/style/overlay';
	import { artisticBounceEnabled } from '$lib/render/presentation/style/illumination';
	import { createStyleSurfaceSource } from '$lib/render/presentation/style/surface-source';
	import type { IlluminationField } from '$lib/render/illumination/field';
	import { STYLE_RENDER_LAYER } from '$lib/render/render-layers';

	let {
		geometry,
		scene = null,
		modelUrls = null,
		modelPins = null,
		enableStyleLayer = false,
		surface = 'stage',
		reflections = null
	}: {
		geometry: CompiledLayoutGeometry;
		scene?: RuntimeScene | null;
		/** Runtime-safe approved model bytes, resolved by the owning session. */
		modelUrls?: ReadonlyMap<string, string> | null;
		/** Approved resource pin hashes, `assetId` → content hash. */
		modelPins?: ReadonlyMap<string, string> | null;
		/** The Preview camera has no Stage mask: it enables the style layer here. */
		enableStyleLayer?: boolean;
		/** DEV inspection identity, so a hidden Preview never masks the Stage's stats. */
		surface?: 'stage' | 'preview';
		/**
		 * The World scope's read-only illumination field and demand lease. The
		 * presenter receives them as data; it never imports the reflection scope.
		 */
		reflections?: {
			readonly illumination: IlluminationField | null;
			acquireIllumination(): () => void;
		} | null;
	} = $props();
	function publishStats(value: unknown): void {
		if (!import.meta.env.DEV) return;
		const global = globalThis as { __biskiqStyleStatsBySurface?: Record<string, unknown> };
		const bySurface = (global.__biskiqStyleStatsBySurface ??= {});
		bySurface[surface] = value;
	}

	const { invalidate, camera } = useThrelte();
	// Accepted Scene 26 presentation is the authority; session comparison is a
	// transient A/B overlay only and never writes the document.
	const acceptedRecipe = $derived.by(() => styleRecipeOfPresentation(scene?.environment?.presentation));
	const comparison = $derived(styleSession.comparison);
	const effectiveRecipe = $derived(
		scene?.environment?.treatment !== undefined ? null : (comparison ?? acceptedRecipe),
	);
	const overlay = createStyleOverlay();

	// Hold presentation demand on the World scope only while a style is shown.
	// The effect depends on the boolean presence, not on the recipe or on the
	// published field, so Illustrated <-> Painterly never releases demand or
	// re-solves optical transport; Physical releases it and cancels probe work.
	const styleShown = $derived(effectiveRecipe !== null);
	$effect(() => {
		if (!styleShown) return;
		// Demand is a side effect keyed only by style presence: keep the
		// acquisition untracked so a published field never releases and
		// reacquires demand in a loop.
		return untrack(() => reflections?.acquireIllumination());
	});
	const NO_IMPORTS: readonly ImportStyleOccurrence[] = [];
	let source: ReturnType<typeof createStyleSurfaceSource> | null = null;
	let sourceGeometry: CompiledLayoutGeometry | null = null;
	let sourceScene: RuntimeScene | null | undefined;
	let sourceImports: readonly ImportStyleOccurrence[] | null = null;
	let imports = $state.raw<readonly ImportStyleOccurrence[]>(NO_IMPORTS);
	let importSignature = '';
	let importGeneration = 0;

	$effect(() => {
		if (!enableStyleLayer) return;
		// `camera.current` is untracked; subscribe so the layer follows makeDefault cameras.
		let current = camera.current;
		current?.layers.enable(STYLE_RENDER_LAYER);
		const unsubscribe = camera.subscribe((next) => {
			if (next === current) return;
			current?.layers.disable(STYLE_RENDER_LAYER);
			current = next;
			current?.layers.enable(STYLE_RENDER_LAYER);
		});
		return () => {
			unsubscribe();
			current?.layers.disable(STYLE_RENDER_LAYER);
		};
	});

	// The accepted World owns the session's choice. A different World has its
	// own (absent) choice, so one project's transient style cannot leak.
	$effect(() => {
		styleSession.register(worldSignature(geometry, scene));
	});

	// Approved model bytes become pinned triangle islands. The model entity id
	// and approved pin hash are the occurrence key, so a rigid move reloads from
	// cache and keeps every mark, while a re-export changes the pin and marks.
	$effect(() => {
		const currentScene = scene;
		const urls = modelUrls;
		const pins = modelPins;
		const models = currentScene === null ? [] : currentScene.entities.filter(isSceneModelEntity);
		if (
			effectiveRecipe === null ||
			currentScene === null ||
			urls === null ||
			pins === null ||
			models.length === 0
		) {
			importSignature = '';
			importGeneration += 1;
			imports = NO_IMPORTS;
			return;
		}
		const signature = models
			.map((entity) =>
				[
					entity.id,
					entity.assetId,
					entity.position.join(','),
					entity.rotation.join(','),
					entity.scale ?? 1,
					pins.get(entity.assetId) ?? '',
					urls.get(entity.assetId) ?? '',
				].join(':'),
			)
			.join('|');
		if (signature === importSignature) return;
		importSignature = signature;
		const generation = ++importGeneration;
		imports = NO_IMPORTS;
		void import('./import-loader')
			.then(({ loadImportOccurrences }) =>
				loadImportOccurrences({ scene: currentScene, urls, pins }),
			)
			.then((result) => {
				if (generation !== importGeneration) return;
				if (import.meta.env.DEV && result.failures > 0) {
					console.warn(`[style] ${result.failures} approved model(s) could not become islands`);
				}
				imports = result.occurrences;
			})
			.catch(() => {
				if (generation === importGeneration) imports = NO_IMPORTS;
			});
	});

	$effect(() => {
		// Flat and Clay are inspection treatments of the same World. The
		// expressive presentation is a reading of the physical World, so an
		// inspection treatment wins and the style is absent, not composited.
		const recipe = effectiveRecipe;
		const illumination = reflections?.illumination ?? null;
		if (recipe === null) {
			if (overlay.stats().visible) {
				overlay.clear();
				invalidate();
			}
			source?.dispose();
			source = null;
			sourceGeometry = null;
			sourceScene = undefined;
			sourceImports = null;
			publishStats(null);
			return;
		}
		const importList = imports;
		if (
			source === null ||
			sourceGeometry !== geometry ||
			sourceScene !== scene ||
			sourceImports !== importList
		) {
			source?.dispose();
			source = createStyleSurfaceSource({ geometry, scene, imports: importList });
			sourceGeometry = geometry;
			sourceScene = scene;
			sourceImports = importList;
			publishStats(source.stats());
		}
					const layout = source.layout(recipe, { illumination });
			overlay.update(layout, recipe);
			if (import.meta.env.DEV) {
				publishStats({
					...source.stats(),
					presentation: recipe.kind,
					accepted: acceptedRecipe?.kind ?? 'physical',
					comparison: comparison?.kind ?? null,
					hasAcceptedRecord: scene?.environment?.presentation !== undefined,
					marks: layout.marks.length,
					segments: layout.segments.length,
					layoutIdentity: layout.identity,
					illumination:
						illumination === null
							? null
							: {
									key: illumination.key,
									generation: illumination.generation,
									source: illumination.source,
									qualified: illumination.qualified,
									artisticEmphasis: artisticBounceEnabled(illumination, recipe.bounce),
								},
					overlay: overlay.stats(),
				});
			}
			invalidate();
		});

	$effect(() => () => {
		importGeneration += 1;
		overlay.dispose();
		source?.dispose();
		source = null;
		publishStats(null);
	});
</script>

{#if effectiveRecipe !== null}
	<T is={overlay.object3d} />
{/if}
