<script lang="ts">
	/**
	 * The saved-groups lazy boundary.
	 *
	 * Stage first load carries only this toggle. The group client and the shared
	 * payload codec arrive when the creator first opens the section, so a project
	 * that never uses saved groups pays none of it.
	 */
	import { tick, type Component } from 'svelte';
	import { myObjectsReveal } from '$lib/authoring/library/my-objects-reveal.svelte';

	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import type { GroupLibraryClient } from './group-client';

	type GroupObjectsComponent = Component<{
		services: StageAdapterServices;
		client?: GroupLibraryClient;
		startOpen?: boolean;
		showToggle?: boolean;
	}>;

	let {
		services,
		client
	}: {
		services: StageAdapterServices;
		/** Injectable for the wrapper test; production reads the API origin. */
		client?: GroupLibraryClient;
	} = $props();

	let open = $state(false);
	let Section = $state<GroupObjectsComponent | null>(null);
	let loading = $state(false);
	let loadError = $state<string | null>(null);

	function load(): void {
		if (Section !== null || loading) return;
		loading = true;
		loadError = null;
		// The group client and payload codec arrive only when the creator first
		// opens saved groups, so Stage first load pays only this toggle.
		void import('./GroupObjectsSection.svelte')
			.then((module) => {
				Section = module.default as GroupObjectsComponent;
			})
			.catch(() => {
				loadError = 'Saved groups could not be loaded. Check the connection and try again.';
			})
			.finally(() => {
				loading = false;
			});
	}

	function toggle(): void {
		open = !open;
		if (open) load();
	}

	let sectionElement = $state<HTMLElement | null>(null);

	// Library › My objects asks for the saved sections: open this one and bring
	// it into view, whether it was already shown or mounts with the request.
	$effect(() => {
		if (!myObjectsReveal.pending('groups')) return;
		myObjectsReveal.consume('groups');
		open = true;
		load();
		void tick().then(() => sectionElement?.scrollIntoView?.({ block: 'nearest' }));
	});
</script>

<section bind:this={sectionElement} class="groups-lazy" aria-label="Saved groups library">
	<button
		type="button"
		class="toggle"
		data-my-objects-groups-toggle
		aria-expanded={open}
		aria-controls="my-objects-groups-lazy-panel"
		onclick={toggle}
	>
		Saved groups
	</button>
	{#if open}
		<div id="my-objects-groups-lazy-panel">
			{#if Section}
				<Section {services} {client} startOpen showToggle={false} />
			{:else if loadError}
				<p class="loading" role="alert">{loadError}</p>
				<button type="button" class="toggle" onclick={load}>Try again</button>
			{:else}
				<p class="loading" role="status">Loading saved groups…</p>
			{/if}
		</div>
	{/if}
</section>

<style>
	.groups-lazy {
		border-top: 1px solid #4d4655;
		padding-top: 0.55rem;
	}
	.toggle {
		font: inherit;
		min-height: 2.75rem;
		padding: 0 0.5rem;
		border: 1px solid transparent;
		border-radius: 0.3rem;
		background: transparent;
		color: #d9c9ff;
		font-weight: 650;
		cursor: pointer;
	}
	.loading {
		margin: 0.35rem 0 0;
		color: #8f8a99;
		font-size: 0.74rem;
	}
</style>
