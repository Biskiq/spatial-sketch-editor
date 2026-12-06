<script lang="ts">
	/** The witness's scene content and its orthographic camera (1 world unit = 1 CSS px). */
	import { T, useThrelte } from '@threlte/core';
	import { OrthographicCamera } from 'three';
	import { buildGroup, INK_LAYER } from './chart';

	let { scene: kind }: { scene: 'chart' | 'ink' } = $props();

	const { size } = useThrelte();
	const camera = new OrthographicCamera(-480, 480, 300, -300, 0.1, 1000);
	camera.position.set(0, 0, 100);
	camera.layers.enable(INK_LAYER);
	const group = buildGroup(1, kind);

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
