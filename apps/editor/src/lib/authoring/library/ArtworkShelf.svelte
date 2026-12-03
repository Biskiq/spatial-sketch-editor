<script lang="ts">
	import type { ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
	import { createArtworkThumbnails, type ArtworkThumbnailLoader } from './artwork-thumbnails';
	import ArtworkShelfThumbnail from './ArtworkShelfThumbnail.svelte';

	let { artwork, entries, openArtworkImport, onClearSearch, onArtwork, onArtworkAsFinish,
		loadArtworkThumbnail, artworkThumbnailGeneration }: {
		artwork: readonly ArtworkLibraryEntry[] | null;
		entries: readonly ArtworkLibraryEntry[];
		openArtworkImport: () => void;
		onClearSearch: () => void;
		onArtwork: (entry: ArtworkLibraryEntry) => void;
		onArtworkAsFinish?: (entry: ArtworkLibraryEntry) => void;
		loadArtworkThumbnail?: ArtworkThumbnailLoader;
		artworkThumbnailGeneration: string;
	} = $props();
	const artworkThumbnails = createArtworkThumbnails();
</script>

{#if entries.length === 0}
	<div class="lb-empty">
		<strong>{artwork === null || artwork.length === 0 ? 'No artwork in this project.' : 'No artwork matches.'}</strong>
		<span>{artwork === null || artwork.length === 0 ? 'Import an image to pin it in this World.' : 'Clear the search to see every artwork.'}</span>
		{#if artwork === null || artwork.length === 0}
			<button type="button" onclick={openArtworkImport}>Import artwork</button>
		{:else}
			<button type="button" onclick={onClearSearch}>Clear search</button>
		{/if}
	</div>
{:else}
	<div class="lb-grid">
		{#each entries as entry (entry.assetId)}
			<article class="mc simple">
				<ArtworkShelfThumbnail {entry} load={loadArtworkThumbnail} thumbnails={artworkThumbnails}
					generation={artworkThumbnailGeneration} place={() => onArtwork(entry)} />
				{#if onArtworkAsFinish}
					<button type="button" class="finish" onclick={() => onArtworkAsFinish?.(entry)}>Use as Finish</button>
				{/if}
			</article>
		{/each}
	</div>
{/if}


<style>
	.lb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(124px, 1fr)); gap: 12px; }
	.lb-empty { display: grid; gap: 8px; padding: 16px; }
	.mc { display: flex; flex-direction: column; border-radius: 12px; overflow: hidden; background: var(--shell-card); border: 1px solid var(--shell-hairline-strong); }
	.mc:hover { border-color: var(--shell-forest); }
	.finish { margin: auto 8px 8px; border: 1px solid var(--shell-hairline-strong); border-radius: 6px; background: var(--shell-field); color: var(--shell-ink); font: inherit; cursor: pointer; }
</style>
