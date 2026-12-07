<script lang="ts">
	/** The witness's scene content and its orthographic camera (1 world unit = 1 CSS px). */
	import { T, useThrelte } from '@threlte/core';
	import { OrthographicCamera } from 'three';
	import { onMount } from 'svelte';
	import { Group } from 'three';
	import { buildGroup, INK_LAYER } from './chart';
	import { buildLit, type LitContent } from './lit';

	let { scene: kind }: { scene: 'chart' | 'ink' | 'lit' } = $props();

	const { size, invalidate } = useThrelte();
	const camera = new OrthographicCamera(-480, 480, 300, -300, 0.1, 1000);
	camera.position.set(0, 0, 100);
	camera.layers.enable(INK_LAYER);
	const group = kind === 'lit' ? new Group() : buildGroup(1, kind);
	let lit: LitContent | null = null;
	onMount(() => {
		if (kind !== 'lit') {
			(window as unknown as { lf2ContentReady: boolean }).lf2ContentReady = true;
			return;
		}
		void buildLit(1).then((built) => {
			lit = built;
			group.add(built.group);
			invalidate();
			(window as unknown as { lf2Lit: unknown; lf2ContentReady: boolean }).lf2Lit = built.regions;
			(window as unknown as { lf2ContentReady: boolean }).lf2ContentReady = true;
		});
		return () => lit?.dispose();
	});

	$effect(() => {
		const { width, height } = $size;
		camera.left = -width / 2;
		camera.right = width / 2;
		camera.top = height / 2;
		camera.bottom = -height / 2;
		camera.updateProjectionMatrix();
	});
</script>

<T is={camera} makeDefault />
<T is={group} />
