<script lang="ts">
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import ParityStage from './ParityStage.svelte';
</script>

<CanvasHost surface="stage" renderMode="manual">
	{#snippet children()}
		<ParityStage />
	{/snippet}
</CanvasHost>
