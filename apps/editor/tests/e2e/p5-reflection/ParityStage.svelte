<script lang="ts">
	import { onMount, tick } from 'svelte';
	import type { SceneSky } from '@portfolio/project-model/units';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { inspectionParity, parityFixture } from './inspection-parity';

	const fixture = parityFixture();
	let accepted = $state.raw<SceneSky | null>(null);
	let shown = $state.raw<SceneSky | null>(null);
	// Same generation and selector as StageCanvas. Only the map of controls is test-owned.
	const stage = provideWorldReflections(
		() => fixture.geometry, () => shown === null || shown.preset === 'studio' ? null : accepted,
	);
	const { renderer, backend } = useCanvasRendererState();
	onMount(() => {
		if (!renderer || !backend) throw new Error('Parity Canvas did not initialize');
		Object.assign(window, { p5Proof: inspectionParity(renderer, backend, fixture, stage, async (next, preview) => {
			accepted = next;
			shown = preview;
			await tick();
			await stage.settled();
		}) });
	});
</script>
