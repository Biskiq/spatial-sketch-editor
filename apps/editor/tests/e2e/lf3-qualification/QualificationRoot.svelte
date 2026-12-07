<script lang="ts">
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import QualificationStage from './QualificationStage.svelte';

	let response = $state<DisplayResponse>(CALIBRATED_RESPONSE);
	$effect(() => {
		Object.assign(window, {
			lf3SetResponse(next: DisplayResponse) {
				response = next;
			},
		});
	});
</script>

<CanvasHost surface="stage" renderMode="manual" {response}>
	{#snippet children()}
		<QualificationStage />
	{/snippet}
</CanvasHost>
