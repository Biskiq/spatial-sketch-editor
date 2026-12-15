<script lang="ts">
	/**
	 * X1 · the World's expressive overlay.
	 *
	 * Mounted beside the retained World roots on the Stage and in Preview. It
	 * reads the session's presentation choice, builds marks from the accepted
	 * Layout compile and the accepted Scene primitives, and asks for exactly one
	 * frame after a rebuild. A physical presentation mounts nothing.
	 *
	 * The layer is enabled here only for the Preview surface; the Stage's own
	 * camera mask includes the style layer when the World is visible, so Paper
	 * (which hides the World) hides the treatment with it.
	 */
	import { useThrelte } from '@threlte/core';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { RuntimeScene } from '@portfolio/project-model/scene';
	import { T } from '@threlte/core';
	import { styleSession, worldSignature } from '$lib/render/presentation/style/session.svelte';
	import { createStyleOverlay } from '$lib/render/presentation/style/overlay';
	import { createStyleSurfaceSource } from '$lib/render/presentation/style/surface-source';
	import { STYLE_RENDER_LAYER } from '$lib/render/render-layers';

	let {
		geometry,
		scene = null,
		enableStyleLayer = false
	}: {
		geometry: CompiledLayoutGeometry;
		scene?: RuntimeScene | null;
		/** The Preview camera has no Stage mask: it enables the style layer here. */
		enableStyleLayer?: boolean;
	} = $props();

	const { invalidate, camera } = useThrelte();
	const overlay = createStyleOverlay();
	let source: ReturnType<typeof createStyleSurfaceSource> | null = null;
	let sourceGeometry: CompiledLayoutGeometry | null = null;
	let sourceScene: RuntimeScene | null | undefined;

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
			return;
		}
		if (source === null || sourceGeometry !== geometry || sourceScene !== scene) {
			source?.dispose();
			source = createStyleSurfaceSource({ geometry, scene });
			sourceGeometry = geometry;
			sourceScene = scene;
		}
		overlay.update(source.layout(recipe), recipe);
		invalidate();
	});

	$effect(() => () => {
		overlay.dispose();
		source?.dispose();
		source = null;
	});
</script>

{#if styleSession.choice !== null}
	<T is={overlay.object3d} />
{/if}
