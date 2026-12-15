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
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import { isSceneModelEntity, type RuntimeScene } from '@portfolio/project-model/scene';
	import { T } from '@threlte/core';
	import { styleSession, worldSignature } from '$lib/render/presentation/style/session.svelte';
	import type { ImportStyleOccurrence } from '$lib/render/presentation/style/import-domains';
	import { createStyleOverlay } from '$lib/render/presentation/style/overlay';
	import { createStyleSurfaceSource } from '$lib/render/presentation/style/surface-source';
	import { STYLE_RENDER_LAYER } from '$lib/render/render-layers';

	let {
		geometry,
		scene = null,
		modelUrls = null,
		modelPins = null,
		enableStyleLayer = false
	}: {
		geometry: CompiledLayoutGeometry;
		scene?: RuntimeScene | null;
		/** Runtime-safe approved model bytes, resolved by the owning session. */
		modelUrls?: ReadonlyMap<string, string> | null;
		/** Approved resource pin hashes, `assetId` → content hash. */
		modelPins?: ReadonlyMap<string, string> | null;
		/** The Preview camera has no Stage mask: it enables the style layer here. */
		enableStyleLayer?: boolean;
	} = $props();

	const { invalidate, camera } = useThrelte();
	const overlay = createStyleOverlay();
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
		const current = camera.current;
		current?.layers.enable(STYLE_RENDER_LAYER);
		return () => {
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
			styleSession.choice === null ||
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
		const inspection = scene?.environment?.treatment !== undefined;
		const recipe = inspection ? null : styleSession.choice;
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
			if (import.meta.env.DEV) {
				(globalThis as { __biskiqStyleStats?: unknown }).__biskiqStyleStats = null;
			}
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
			if (import.meta.env.DEV) {
				(globalThis as { __biskiqStyleStats?: unknown }).__biskiqStyleStats = source.stats();
			}
		}
		overlay.update(source.layout(recipe), recipe);
		invalidate();
	});

	$effect(() => () => {
		importGeneration += 1;
		overlay.dispose();
		source?.dispose();
		source = null;
		if (import.meta.env.DEV) {
			(globalThis as { __biskiqStyleStats?: unknown }).__biskiqStyleStats = null;
		}
	});
</script>

{#if styleSession.choice !== null}
	<T is={overlay.object3d} />
{/if}
