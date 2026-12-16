<script lang="ts">
	/**
	 * Binds the World reflection scope's read-only illumination field to the
	 * presentation overlay. The presenter stays free of reflection imports; this
	 * composition root is the one place that reads the scope and passes the field
	 * and demand lease down as data.
	 */
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { RuntimeScene } from '@portfolio/project-model/scene';
	import StyleOverlay from './presentation/style/StyleOverlay.svelte';
	import { useWorldReflections } from './world-reflection-context.svelte';

	let {
		geometry,
		scene = null,
		modelUrls = null,
		modelPins = null,
		enableStyleLayer = false,
		surface = 'stage'
	}: {
		geometry: CompiledLayoutGeometry;
		scene?: RuntimeScene | null;
		modelUrls?: ReadonlyMap<string, string> | null;
		modelPins?: ReadonlyMap<string, string> | null;
		enableStyleLayer?: boolean;
		surface?: 'stage' | 'preview';
	} = $props();

	const reflections = useWorldReflections();
</script>

<StyleOverlay {geometry} {scene} {modelUrls} {modelPins} {enableStyleLayer} {surface} {reflections} />
