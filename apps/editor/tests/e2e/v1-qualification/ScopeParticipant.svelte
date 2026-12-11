<script lang="ts">
	import { T } from '@threlte/core';
	import { onMount } from 'svelte';
	import type { Object3D } from 'three';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';

	type Scope = NonNullable<ReturnType<typeof useWorldReflections>>;
	let { root, ready }: { root: Object3D; ready: (scope: Scope) => void } = $props();
	const scope = useWorldReflections()!;
	onMount(() => {
		const release = scope.registerCaptureRoot(root, 'content');
		ready(scope);
		return release;
	});
</script>

<T is={root} />
