<script lang="ts">
	import { onMount } from 'svelte';
	import { skyFromPreset } from '@portfolio/project-model/units';
	import { useThrelte } from '@threlte/core';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { createQualification } from './qualification';
	import { createQualificationFixture } from './qualification-fixture';

	let { generation = 0 }: { generation?: number } = $props();

	const sky = skyFromPreset('daylight', 0);
	const fixture = createQualificationFixture();
	const stage = provideWorldReflections(() => fixture.geometry, () => sky, { transfer: () => true });
	const { scene } = useThrelte();
	const { renderer, backend } = useCanvasRendererState();

	onMount(() => {
		if (renderer === null || backend === null) throw new Error('Qualification Canvas did not initialize');
		const win = window as Window & { __lf3Renderers?: WeakMap<object, number>; __lf3RendererSeq?: number };
		win.__lf3Renderers ??= new WeakMap();
		let rendererId = win.__lf3Renderers.get(renderer);
		if (rendererId === undefined) {
			win.__lf3RendererSeq = (win.__lf3RendererSeq ?? 0) + 1;
			rendererId = win.__lf3RendererSeq;
			win.__lf3Renderers.set(renderer, rendererId);
		}
		Object.assign(window, {
			lf3: createQualification({ renderer, backend, scene, stage, fixture, generation, rendererId }),
		});
	});
</script>
