<script lang="ts">
	/**
	 * The group Card's Save to My Objects row (D8f).
	 *
	 * It sits in its own row above the Card foot, as the D8s specimen (§9.7)
	 * decided: the G1 foot is full, and Save is a Library action rather than a
	 * Scene edit. An ineligible group disables the button and shows the first
	 * reason beside it, so the creator reads the words before the click.
	 *
	 * A Finish-bearing group saves in two steps: the first click reveals the
	 * disclosure, and only the Save inside it writes the item. Save never opens a
	 * task, takes a lease, writes a revision or adds an Undo step.
	 */
	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import {
		GROUP_FINISH_DISCLOSURE,
		groupSaveEligibility,
		saveGroupToMyObjects,
	} from './group-save';

	let {
		services,
		clusterId
	}: {
		services: StageAdapterServices;
		clusterId: string;
	} = $props();

	let busy = $state(false);
	let confirmingFinish = $state(false);
	let notice = $state<string | null>(null);
	let error = $state<string | null>(null);

	/**
	 * The accepted revision this row was last rebuilt against.
	 *
	 * Eligibility reads the accepted Scene, which is not a rune: a group whose
	 * members change (an Ungroup, an Undo, another object's erase) or a project
	 * that reopens under the same Card must re-ask, or the row would keep offering
	 * a Save for a group that no longer exists in that shape.
	 */
	let revision = $state(0);
	$effect(() => services.stage.onAdaptersChanged?.(() => (revision += 1)));

	const eligibility = $derived.by(() => {
		void revision;
		return groupSaveEligibility(services, clusterId);
	});

	async function save(): Promise<void> {
		if (busy) return;
		busy = true;
		error = null;
		notice = null;
		try {
			const outcome = await saveGroupToMyObjects(services, clusterId);
			if (outcome.kind === 'accepted') {
				notice = outcome.message ?? 'Saved to My Objects. Find it in Library › My objects.';
				confirmingFinish = false;
			} else {
				error = outcome.message ?? 'The group could not be saved.';
			}
		} finally {
			busy = false;
		}
	}
</script>

<div class="group-save" data-group-save>
	{#if eligibility.kind === 'ineligible'}
		<button type="button" disabled data-group-save-button>Save to My Objects</button>
		<p class="reason" data-group-save-reason role="status">{eligibility.reason}</p>
	{:else if eligibility.hasFinish && !confirmingFinish}
		<button
			type="button"
			data-group-save-button
			onclick={() => {
				confirmingFinish = true;
				notice = null;
				error = null;
			}}>Save to My Objects</button
		>
	{:else}
		<button
			type="button"
			data-group-save-button
			disabled={busy}
			onclick={() => void save()}
		>
			{busy ? 'Saving…' : eligibility.hasFinish ? 'Save anyway' : 'Save to My Objects'}
		</button>
	{/if}
	{#if eligibility.kind === 'eligible' && eligibility.hasFinish && confirmingFinish}
		<p class="disclosure" data-group-save-disclosure role="note">{GROUP_FINISH_DISCLOSURE}</p>
	{/if}
	{#if notice}<p class="notice" data-group-save-notice role="status">{notice}</p>{/if}
	{#if error}<p class="error" data-group-save-error role="alert">{error}</p>{/if}
</div>

<style>
	.group-save {
		display: flex;
		flex-direction: column;
		gap: 3px;
		padding: 6px 12px 8px;
		border-top: 1px solid var(--shell-hairline);
	}
	button {
		align-self: flex-start;
		min-height: 26px;
		padding: 0 8px;
		border: 1px solid var(--shell-hairline-strong);
		border-radius: 6px;
		background: transparent;
		color: var(--shell-ink);
		font: inherit;
		font-size: var(--shell-text-utility);
		cursor: pointer;
	}
	button:not(:disabled):hover {
		background: var(--shell-hover);
	}
	button:disabled {
		color: var(--shell-ink-3);
		cursor: default;
	}
	p {
		margin: 0;
		font-size: var(--shell-text-label);
	}
	.reason {
		color: var(--shell-ink-2);
	}
	.disclosure {
		color: var(--shell-ink-2);
	}
	.notice {
		color: var(--shell-ink-2);
	}
	.error {
		color: var(--shell-refuse);
	}
	@media (pointer: coarse) {
		button {
			min-height: 44px;
		}
	}
</style>
