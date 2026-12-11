<script lang="ts">
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import QualificationStage from './QualificationStage.svelte';

	const response: DisplayResponse = new URLSearchParams(location.search).get('response') === 'spatial'
		? { kind: 'spatial-v1', exposureEV: 0 }
		: CALIBRATED_RESPONSE;
</script>

<CanvasHost surface="stage" renderMode="manual" {response}>
	{#snippet children()}
		<QualificationStage {response} />
	{/snippet}
</CanvasHost>
