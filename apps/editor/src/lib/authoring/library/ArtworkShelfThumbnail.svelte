<script lang="ts">
	import type { ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
	import type { ArtworkThumbnailLoader, createArtworkThumbnails } from './artwork-thumbnails';

	let { entry, load, thumbnails, generation, place }: {
		entry: ArtworkLibraryEntry;
		load?: ArtworkThumbnailLoader;
		place: () => void;
		thumbnails: ReturnType<typeof createArtworkThumbnails>;
		generation: string;
	} = $props();

	let node = $state<HTMLElement>();
	let visible = $state(false);
	let attempt = $state(0);
	let failure = $state<{ reason: string; retry: boolean } | null>(null);

	$effect(() => {
		if (!node || !load || typeof IntersectionObserver === 'undefined') return;
		const observer = new IntersectionObserver(([hit]) => {
			visible = hit.isIntersecting;
		});
		observer.observe(node);
		return () => observer.disconnect();
	});

	$effect(() => {
		void generation;
		void attempt;
		const target = node;
		failure = null;
		if (!target || !load || !visible) return;
		let canvas: HTMLCanvasElement | undefined;
		const release = thumbnails.request(entry, load, (result) => {
			if (result.kind === 'ready') {
				canvas = result.canvas;
				target.append(canvas);
			} else {
				failure = { reason: result.reason, retry: result.kind === 'retry' };
			}
		});
		return () => {
			canvas?.remove();
			release();
		};
	});
</script>

<button type="button" class="choose" data-library-simple data-library-artwork={entry.assetId} onclick={place}>
	<span class="artwork" bind:this={node} aria-hidden="true">{entry.name.slice(0, 1).toUpperCase()}</span>
	<span class="caption">
		<strong>{entry.name}</strong>
		<span>Project artwork</span>
	</span>
</button>
{#if failure}
	<span role="status">{failure.reason}</span>
	{#if failure.retry}
		<button type="button" onclick={() => attempt++}>Retry thumbnail</button>
	{/if}
{/if}

<style>
	.choose { all: unset; box-sizing: border-box; display: flex; flex-direction: column; width: 100%; cursor: pointer; }
	.choose:focus-visible { outline: 2px solid var(--shell-forest); outline-offset: -2px; }
	.caption { padding: 6px 8px 8px; display: grid; gap: 1px; min-height: 47px; }
	.caption strong { overflow-wrap: anywhere; font-size: 12.5px; font-weight: 600; }
	.caption span { font-size: 11px; color: var(--shell-ink-2); }
	.artwork { position: relative; display: grid; place-items: center; aspect-ratio: 1; background: #e9e6dd; }
	.artwork:has(:global(canvas)) { color: transparent; }
	.artwork :global(canvas) { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
</style>
