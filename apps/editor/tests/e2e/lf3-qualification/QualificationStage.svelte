<script lang="ts">
	import { onMount } from 'svelte';
	import { skyFromPreset } from '@portfolio/project-model/units';
	import { useThrelte } from '@threlte/core';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { createQualification } from './qualification';
	import { createQualificationFixture } from './qualification-fixture';

	const sky = skyFromPreset('daylight', 0);
	const fixture = createQualificationFixture();
	const stage = provideWorldReflections(() => fixture.geometry, () => sky, { transfer: () => true });
	const { scene } = useThrelte();
	const { renderer, backend } = useCanvasRendererState();

	onMount(() => {
		if (renderer === null || backend === null) throw new Error('Qualification Canvas did not initialize');
		Object.assign(window, {
			lf3: createQualification({ renderer, backend, scene, stage, fixture }),
		});
	});
</script>
