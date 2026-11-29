<script lang="ts">
	// Mirrors AppearanceWorldRegions: the sheet exists only while the session is open.
	import MaterialImportSheet from '$lib/authoring/library/MaterialImportSheet.svelte';
	import type { MaterialImportSession } from '$lib/authoring/library/material-import.svelte';

	let { session }: { session: MaterialImportSession } = $props();
</script>

{#if session.open}
	<MaterialImportSheet {session} />
{/if}
