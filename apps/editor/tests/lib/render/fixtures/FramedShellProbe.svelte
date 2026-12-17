<script lang="ts">
	/**
	 * The real visitor Layout shell, with door frames, under the part of a Threlte
	 * Canvas that `<T>` itself depends on: scene, parent, disposal and scheduler.
	 *
	 * jsdom has no WebGL, so there is no renderer and no DOM context. Everything
	 * that decides whether a frame's geometry is created, attached or disposed is
	 * stock Threlte.
	 */
	import type { Scene } from 'three';
	import {
		createDisposalContext,
		createParentContext,
		createParentObject3DContext,
		createSceneContext,
		createSchedulerContext
	} from '@threlte/core';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';

	let {
		geometry,
		onScene
	}: {
		geometry: CompiledLayoutGeometry;
		onScene: (scene: Scene) => void;
	} = $props();

	const { scene } = createSceneContext();
	createParentContext(() => scene);
	createParentObject3DContext(() => scene);
	createDisposalContext();
	createSchedulerContext(() => ({ renderMode: 'manual' }));
	provideRenderResources();
	// svelte-ignore state_referenced_locally
	onScene(scene);
</script>

<VisitorLayoutShell {geometry} plinth={false} />
