<script lang="ts">
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import { CALIBRATED_RESPONSE } from '$lib/render/presentation/reproduction';
	import QualificationStage from './QualificationStage.svelte';
</script>

<CanvasHost surface="stage" renderMode="manual" response={CALIBRATED_RESPONSE}>
	{#snippet children()}
		<QualificationStage />
	{/snippet}
</CanvasHost>
