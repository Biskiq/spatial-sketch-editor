<script lang="ts">
	/**
	 * Saved groups in My Objects (D8f).
	 *
	 * One tile per saved group. Choosing one reads its bytes, verifies the content
	 * id through the shared strict codec and arms the **same** D8p group-copy
	 * session a curated fixture uses, with a `support` origin: the copy stands on
	 * whatever is below the pointer and keeps every member's height above it. The
	 * tile never writes the Scene; the click on the Stage writes one
	 * `place-group-copy`.
	 *
	 * A saved group stores no thumbnail, so the tile is the group mark and the
	 * member count read with the item. An item from another development format
	 * stays listed and removable but can never be armed.
	 */
	import { onMount, untrack } from 'svelte';
	import { env } from '$env/dynamic/public';
	import {
		GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION,
		groupLibraryTemplate,
		type GroupLibraryItemSummary
	} from '@portfolio/project-model/library';

	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import { armGroupCopy, peekArmedGroupCopy } from '../group-copy-arm';
	import {
		GroupLibraryClientError,
		createGroupLibraryClient,
		type GroupLibraryClient
	} from './group-client';

	let {
		services,
		client = createGroupLibraryClient({ apiOrigin: env.PUBLIC_API_ORIGIN ?? '' }),
		startOpen = false,
		showToggle = true
	}: {
		services: StageAdapterServices;
		/** Injectable for tests; production reads the public API origin. */
		client?: GroupLibraryClient;
		startOpen?: boolean;
		showToggle?: boolean;
	} = $props();

	let open = $state(untrack(() => startOpen));
	let loaded = $state(false);
	let loading = $state(false);
	let busyId = $state<string | null>(null);
	let items = $state<readonly GroupLibraryItemSummary[]>([]);
	let counts = $state<Record<string, number>>({});
	let armedId = $state<string | null>(null);
	let error = $state<string | null>(null);
	let message = $state<string | null>(null);
	let confirmingRemove = $state<string | null>(null);
	let listing = 0;

	function projectId(): string {
		return services.stage.snapshot().acceptedRevision.projectId;
	}

	function wordsOf(cause: unknown): string {
		if (cause instanceof GroupLibraryClientError) return cause.message;
		// A lost response is not proof that nothing changed; ask for a refresh.
		return 'My Objects could not be reached; refresh before retrying.';
	}

	async function refresh(): Promise<void> {
		const listingAt = ++listing;
		loading = true;
		error = null;
		message = null;
		try {
			const next = await client.list();
			if (listingAt !== listing) return;
			items = next;
			loaded = true;
		} catch (cause) {
			if (listingAt !== listing) return;
			error = wordsOf(cause);
		} finally {
			if (listingAt === listing) loading = false;
		}
	}

	async function toggle(): Promise<void> {
		open = !open;
		message = null;
		if (open && !loaded) await refresh();
	}

	onMount(() => {
		if (open && !loaded) void refresh();
	});

	// Another surface can replace this arm (a shape, a model or a My Objects
	// copy). The tile must stop claiming it is ready the moment the arm is gone.
	onMount(() =>
		services.stage.onAdaptersChanged?.(() => {
			if (armedId !== null && peekArmedGroupCopy(projectId()) === null) {
				armedId = null;
				message = null;
			}
		})
	);

	async function placeCopy(item: GroupLibraryItemSummary): Promise<void> {
		if (busyId !== null) return;
		busyId = item.id;
		error = null;
		message = null;
		try {
			const { payload } = await client.read(item);
			const template = groupLibraryTemplate(payload);
			counts = { ...counts, [item.id]: template.members.length };
			// The one D8p session: a support origin, so the copy stands on whatever
			// is below the pointer. Arming is session state; no intent is written.
			armGroupCopy(projectId(), {
				template,
				name: payload.name,
				origin: 'support',
			});
			armedId = item.id;
			services.stage.notifySurfaceChange();
			message = `${payload.name} is ready: click the floor to place an editable copy.`;
		} catch (cause) {
			error = wordsOf(cause);
		} finally {
			busyId = null;
		}
	}

	async function remove(item: GroupLibraryItemSummary): Promise<void> {
		if (busyId !== null) return;
		message = null;
		if (confirmingRemove !== item.id) {
			confirmingRemove = item.id;
			error = null;
			return;
		}
		busyId = item.id;
		confirmingRemove = null;
		error = null;
		try {
			await client.remove(item.id);
			items = items.filter((candidate) => candidate.id !== item.id);
			if (armedId === item.id) {
				armGroupCopy(projectId(), null);
				armedId = null;
				services.stage.notifySurfaceChange();
			}
			message = `Removed ${item.name}. Copies already inserted are unaffected.`;
		} catch (cause) {
			error = wordsOf(cause);
		} finally {
			busyId = null;
		}
	}

	const usable = $derived(
		items.filter((item) => item.formatVersion === GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION),
	);
	const older = $derived(items.length - usable.length);
</script>

<section class="groups" aria-label="Saved groups" data-my-objects-groups>
	<div class="head">
		{#if showToggle}
			<button
				type="button"
				class="toggle"
				data-my-objects-groups-toggle
				aria-expanded={open}
				aria-controls="my-objects-groups-panel"
				onclick={() => void toggle()}
			>
				Saved groups{loaded ? ` (${items.length})` : ''}
			</button>
		{:else}
			<span class="heading">Saved groups{loaded ? ` (${items.length})` : ''}</span>
		{/if}
		{#if open}
			<button type="button" class="quiet" onclick={() => void refresh()} disabled={loading}>
				{loading ? 'Loading…' : 'Refresh'}
			</button>
		{/if}
	</div>

	{#if open}
		<div id="my-objects-groups-panel">
			<p class="intro">
				Place a copy on the floor from a saved group. The copy is ordinary Scene source:
				edits to it and to the saved group never reach each other.
			</p>

			{#if loading && !loaded}
				<p class="hint" role="status">Loading saved groups…</p>
			{:else if items.length === 0 && loaded}
				<p class="hint">No groups saved yet. Select a group and choose “Save to My Objects”.</p>
			{:else}
				<ul class="tiles">
					{#each items as item (item.id)}
						{@const olderFormat = item.formatVersion !== GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION}
						{@const count = counts[item.id]}
						<li class:armed={armedId === item.id} data-my-objects-group={item.id}>
							<div class="tile-main">
								<span class="mark" aria-hidden="true" data-group-mark>▣</span>
								<span class="tile-text">
									<strong>{item.name}</strong>
									<span class="line">
										{olderFormat
											? 'Made with an earlier development version'
											: count === undefined
												? 'Saved group'
												: `${count} item${count === 1 ? '' : 's'}`}
									</span>
								</span>
							</div>
							<div class="tile-actions">
								{#if olderFormat}
									<span class="hint">Remove only.</span>
								{:else}
									<button
										type="button"
										data-my-objects-group-place
										onclick={() => void placeCopy(item)}
										disabled={busyId !== null}
									>
										Place copy
									</button>
								{/if}
								<button
									type="button"
									class="quiet destructive"
									data-my-objects-group-remove
									onclick={() => void remove(item)}
									disabled={busyId !== null}
								>
									{confirmingRemove === item.id ? 'Confirm remove' : 'Remove'}
								</button>
								{#if confirmingRemove === item.id}
									<button type="button" class="quiet" onclick={() => (confirmingRemove = null)}>
										Cancel
									</button>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
				{#if older > 0}
					<p class="hint">
						{older} item{older === 1 ? '' : 's'} made with an earlier development version cannot be
						placed. Remove stays available.
					</p>
				{/if}
			{/if}

			{#if message}<p class="notice" role="status">{message}</p>{/if}
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</div>
	{/if}
</section>

<style>
	.groups {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
		border-top: 1px solid #4d4655;
		padding-top: 0.55rem;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.toggle {
		background: transparent;
		border-color: transparent;
		color: #d9c9ff;
		font-weight: 650;
		text-align: left;
	}
	.heading {
		color: #d9c9ff;
		font-weight: 650;
	}
	.intro,
	.hint {
		margin: 0;
		color: #8f8a99;
		font-size: 0.74rem;
	}
	.tiles {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		margin: 0;
		padding: 0;
		list-style: none;
		max-height: 16rem;
		overflow: auto;
	}
	.tiles li {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		border: 1px solid #4d4655;
		border-radius: 0.35rem;
		padding: 0.35rem 0.45rem;
	}
	.tiles li.armed {
		border-color: #c9a9ff;
	}
	.tile-main {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		min-width: 0;
	}
	.mark {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2rem;
		height: 2rem;
		border: 1px solid #6f5c8f;
		border-radius: 0.25rem;
		color: #c9a9ff;
		background: #1f1c27;
	}
	.tile-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.line {
		color: #8f8a99;
		font-size: 0.72rem;
	}
	.tile-actions {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		flex-wrap: wrap;
	}
	button {
		font: inherit;
		min-height: 2.75rem;
		padding: 0 0.5rem;
		border: 1px solid #635a6f;
		border-radius: 0.3rem;
		background: #292632;
		color: inherit;
		cursor: pointer;
	}
	button.quiet {
		background: transparent;
	}
	button.destructive {
		color: #ff9f8a;
	}
	button:disabled {
		cursor: default;
		opacity: 0.5;
	}
	.notice {
		margin: 0;
		color: #bfe5cd;
	}
	.error {
		margin: 0;
		color: #ff9f8a;
	}
</style>
