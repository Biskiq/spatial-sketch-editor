<script lang="ts">
	/**
	 * The saved-objects lazy boundary.
	 *
	 * Stage first load carries only this toggle. The library client and the shared
	 * payload codec arrive when the creator first opens the section, so a project
	 * that never uses saved assemblies pays none of it.
	 */
	import { tick, type Component } from 'svelte';
	import { myObjectsReveal } from '$lib/authoring/library/my-objects-reveal.svelte';

	import type { ArmedAssemblyCopy } from '../placement';
	import type { ObjectDefinitionLibraryClient } from './object-definition-client';

type ObjectDefinitionObjectsComponent = Component<{
	client?: ObjectDefinitionLibraryClient;
	armedCopy?: ArmedAssemblyCopy | null;
	startOpen?: boolean;
	showToggle?: boolean;
	onArm: (copy: ArmedAssemblyCopy, epoch: number) => boolean;
	onClear: () => void;
	armEpoch: () => number;
}>;

	let {
		client,
		armedCopy = null,
		onArm,
		onClear,
		armEpoch,
	}: {
		/** Injectable for the wrapper test; production reads the API origin. */
		client?: ObjectDefinitionLibraryClient;
		armedCopy?: ArmedAssemblyCopy | null;
		onArm: (copy: ArmedAssemblyCopy, epoch: number) => boolean;
		onClear: () => void;
		armEpoch: () => number;
	} = $props();

	let open = $state(false);
	let Section = $state<ObjectDefinitionObjectsComponent | null>(null);
	let loading = $state(false);
	let loadError = $state<string | null>(null);

	function load(): void {
		if (Section !== null || loading) return;
		loading = true;
		loadError = null;
		// The library client and payload codec arrive only when the creator first
		// opens saved objects, so Stage first load pays only this toggle.
		void import('./AssemblyObjectsSection.svelte')
			.then((module) => {
				Section = module.default as ObjectDefinitionObjectsComponent;
			})
			.catch(() => {
				loadError = 'Saved objects could not be loaded. Check the connection and try again.';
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
		if (!myObjectsReveal.pending('objects')) return;
		myObjectsReveal.consume('objects');
		open = true;
		load();
		void tick().then(() => sectionElement?.scrollIntoView?.({ block: 'nearest' }));
	});
</script>

<section bind:this={sectionElement} class="objects-lazy" aria-label="Saved objects library">
	<button
		type="button"
		class="toggle"
		data-my-objects-objects-toggle
		aria-expanded={open}
		aria-controls="my-objects-objects-lazy-panel"
		onclick={toggle}
	>
		Saved objects
	</button>
	{#if open}
		<div id="my-objects-objects-lazy-panel">
			{#if Section}
				<Section
					{client}
					{armedCopy}
					onArm={onArm}
					onClear={onClear}
					{armEpoch}
					startOpen
					showToggle={false}
				/>
			{:else if loadError}
				<p class="loading" role="alert">{loadError}</p>
				<button type="button" class="toggle" onclick={load}>Try again</button>
			{:else}
				<p class="loading" role="status">Loading saved objects…</p>
			{/if}
		</div>
	{/if}
</section>

<style>
	.objects-lazy {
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
