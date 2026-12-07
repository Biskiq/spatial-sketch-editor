<script lang="ts">
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import QualificationStage from './QualificationStage.svelte';

	let response = $state<DisplayResponse>(CALIBRATED_RESPONSE);
	let hostGeneration = $state(0);

	$effect(() => {
		Object.assign(window, {
			lf3SetResponse(next: DisplayResponse) {
				response = next;
			},
			lf3RemountGeneration() {
				hostGeneration += 1;
				return hostGeneration;
			},
			lf3Generation() {
				return hostGeneration;
			},
		});
	});
</script>

{#key hostGeneration}
	<CanvasHost surface="stage" renderMode="manual" {response}>
		{#snippet children()}
			<QualificationStage generation={hostGeneration} />
		{/snippet}
	</CanvasHost>
{/key}
