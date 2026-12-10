<script lang="ts">
	import { Canvas } from '@threlte/core';
	import OrbitStage from './OrbitStage.svelte';

	let mounted = $state(true);
	Object.assign(window, { __orbitTeardown: () => (mounted = false) });
</script>

<div style="width:100vw;height:100vh;background:#202226">
	{#if mounted}
		<Canvas>
			<OrbitStage />
		</Canvas>
	{/if}
</div>
