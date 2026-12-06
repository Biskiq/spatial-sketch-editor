<script lang="ts">
	/**
	 * Saved objects in My Objects (T5 assembly reuse).
	 *
	 * One tile per immutable object-definition item. Inserting reads the item's
	 * bytes, verifies the content id through the shared strict codec and submits
	 * one `place-object-definition-copy`: a new root, definition, definition
	 * revision and every part identity are captured before planning, and the
	 * root, resource and exact lock install as one accepted result. A refusal
	 * writes nothing.
	 *
	 * The item is captured at the datum (X/Z 0, yaw 0) with the union's evaluated
	 * contact seated on support. The copy is ordinary Scene source: it holds no
	 * link to the item, and edits to either side never reach the other. An item
	 * from another development format stays listed and removable but can never be
	 * inserted.
	 */
	import { onMount, untrack } from 'svelte';
	import { projectApiOrigin } from '$lib/platform/api-origin';
	import {
		OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
		type ObjectDefinitionLibraryItemSummary,
	} from '@portfolio/project-model/library';

	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import { insertObjectDefinitionCopy } from '../assembly-commands';
	import {
		ObjectDefinitionLibraryClientError,
		createObjectDefinitionLibraryClient,
		type ObjectDefinitionLibraryClient,
	} from './object-definition-client';

	let {
		services,
		client = createObjectDefinitionLibraryClient({ apiOrigin: projectApiOrigin() ?? '' }),
		startOpen = false,
		showToggle = true,
	}: {
		services: StageAdapterServices;
		/** Injectable for tests; production reads the public API origin. */
		client?: ObjectDefinitionLibraryClient;
		startOpen?: boolean;
		showToggle?: boolean;
	} = $props();

	let open = $state(untrack(() => startOpen));
	let loaded = $state(false);
	let loading = $state(false);
	let busyId = $state<string | null>(null);
	let items = $state<readonly ObjectDefinitionLibraryItemSummary[]>([]);
	let counts = $state<Record<string, number>>({});
	let error = $state<string | null>(null);
	let message = $state<string | null>(null);
	let confirmingRemove = $state<string | null>(null);
	let listing = 0;
	let destroyed = false;

	function wordsOf(cause: unknown): string {
		if (cause instanceof ObjectDefinitionLibraryClientError) return cause.message;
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

	// A destroyed panel owns no read: a completion arriving afterwards must not
	// write into a task the creator has already left.
	onMount(() => () => {
		destroyed = true;
	});

	async function insert(item: ObjectDefinitionLibraryItemSummary): Promise<void> {
		if (busyId !== null) return;
		const request = listing;
		busyId = item.id;
		error = null;
		message = null;
		try {
			const { payload } = await client.read(item);
			if (destroyed || request !== listing) return;
			counts = { ...counts, [item.id]: payload.components.length };
			const outcome = await insertObjectDefinitionCopy(services, payload);
			if (destroyed) return;
			if (outcome.kind === 'refused') {
				error = outcome.message;
				return;
			}
			message = `Inserted “${payload.name}” at X 0, Z 0. It is selected; Undo removes it.`;
		} catch (cause) {
			if (destroyed) return;
			error = wordsOf(cause);
		} finally {
			if (!destroyed) busyId = null;
		}
	}

	async function remove(item: ObjectDefinitionLibraryItemSummary): Promise<void> {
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
			message = `Removed ${item.name}. Copies already inserted are unaffected.`;
		} catch (cause) {
			error = wordsOf(cause);
		} finally {
			busyId = null;
		}
	}

	const usable = $derived(
		items.filter((item) => item.formatVersion === OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION),
	);
	const older = $derived(items.length - usable.length);
</script>

<section class="objects" aria-label="Saved objects" data-my-objects-objects>
	<div class="head">
		{#if showToggle}
			<button
				type="button"
				class="toggle"
				data-my-objects-objects-toggle
				aria-expanded={open}
				aria-controls="my-objects-objects-panel"
				onclick={() => void toggle()}
			>
				Saved objects{loaded ? ` (${items.length})` : ''}
			</button>
		{:else}
			<span class="heading">Saved objects{loaded ? ` (${items.length})` : ''}</span>
		{/if}
		{#if open}
			<button type="button" class="quiet" onclick={() => void refresh()} disabled={loading}>
				{loading ? 'Loading…' : 'Refresh'}
			</button>
		{/if}
	</div>

	{#if open}
		<div id="my-objects-objects-panel">
			<p class="intro">
				Insert a detached copy of a saved assembly at the datum. Every part gets a fresh identity;
				edits to the copy and to the saved item never reach each other.
			</p>

			{#if loading && !loaded}
				<p class="hint" role="status">Loading saved objects…</p>
			{:else if items.length === 0 && loaded}
				<p class="hint">
					Nothing saved yet. Select an assembly and choose “Save to My Objects”.
				</p>
			{:else}
				<ul class="tiles">
					{#each items as item (item.id)}
						{@const olderFormat =
							item.formatVersion !== OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION}
						{@const count = counts[item.id]}
						<li data-my-objects-object={item.id}>
							<div class="tile-main">
								<span class="mark" aria-hidden="true" data-object-mark>◫</span>
								<span class="tile-text">
									<strong>{item.name}</strong>
									<span class="line">
										{olderFormat
											? 'Made with a format this build cannot insert'
											: count === undefined
												? 'Saved object'
												: `${count} part${count === 1 ? '' : 's'}`}
									</span>
								</span>
							</div>
							<div class="tile-actions">
								{#if olderFormat}
									<span class="hint">Remove only.</span>
								{:else}
									<button
										type="button"
										data-my-objects-object-insert
										onclick={() => void insert(item)}
										disabled={busyId !== null}
									>
										Insert copy
									</button>
								{/if}
								<button
									type="button"
									class="quiet destructive"
									data-my-objects-object-remove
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
						{older} item{older === 1 ? '' : 's'} made with a format this build cannot insert. Remove
						stays available.
					</p>
				{/if}
			{/if}

			{#if message}<p class="notice" role="status">{message}</p>{/if}
			{#if error}<p class="error" role="alert">{error}</p>{/if}
		</div>
	{/if}
</section>

<style>
	.objects {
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
