<script lang="ts">
	import type { FinishCardTarget } from './finish-card.svelte';
	import type {
		AppearanceIssue,
		AppearanceIssueActionKind,
		AppearanceIssuesService,
	} from './appearance-issues.svelte';

	let {
		issue,
		issues,
		actions,
		target,
		onAction
	}: {
		issue: AppearanceIssue;
		issues: Pick<
			AppearanceIssuesService,
			'isRetrying' | 'isRepairing' | 'isRecovering' | 'refusalFor' | 'actionsForTarget'
		> | null;
		actions: AppearanceIssue['actions'];
		target: FinishCardTarget;
		onAction: (
			issue: AppearanceIssue,
			kind: AppearanceIssueActionKind,
			target: FinishCardTarget,
			file?: File
		) => void | Promise<unknown>;
	} = $props();

	let fileInput = $state<HTMLInputElement>();
	let pendingKind = $state<'relink' | 'replace' | null>(null);

	function trigger(kind: AppearanceIssueActionKind): void {
		if (kind !== 'relink' && kind !== 'replace') {
			void onAction(issue, kind, target);
			return;
		}
		pendingKind = kind;
		if (fileInput !== undefined) {
			fileInput.value = '';
			fileInput.click();
		}
	}

	async function chosen(event: Event): Promise<void> {
		const file = (event.currentTarget as HTMLInputElement).files?.[0];
		const kind = pendingKind;
		pendingKind = null;
		if (file === undefined || kind === null) return;
		await onAction(issue, kind, target, file);
	}
</script>

<div class="diag" role="alert" data-finish-diag={issue.code}>
	<b class="diag-title">
		<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
			<path d="M8 2.2 14.2 13.4H1.8Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
			<path d="M8 6.4v3.3M8 11.4v.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
		</svg>
		{issue.title}
	</b>
	<div class="diag-text">{issue.text}</div>
	{#if issue.file}
		<div class="diag-file">{issue.file}</div>
	{/if}
	{#if issue.places.length > 0}
		<div class="diag-place" data-diag-place>{issue.places.join(' · ')}</div>
	{/if}
	<div class="diag-acts">
		{#each actions as action (action.kind)}
			{@const pending =
				(action.kind === 'retry' && (issues?.isRetrying(issue.id) ?? false)) ||
				(action.kind === 'relink' &&
					((issues?.isRepairing(issue.id) ?? false) ||
						(issues?.isRecovering(issue.id) ?? false)))}
			<button
				type="button"
				class="diag-btn"
				class:pri={action.primary}
				data-diag-action={action.kind}
				disabled={pending}
				aria-busy={pending}
				onclick={() => trigger(action.kind)}
			>
				{pending
					? action.kind === 'relink'
						? (issues?.isRecovering(issue.id) ?? false)
							? 'Confirming draw…'
							: 'Relinking…'
						: 'Retrying…'
					: action.label}
			</button>
		{/each}
	</div>
	{#if issues?.refusalFor(issue.id)}
		<div class="diag-refusal" data-diag-refusal>{issues.refusalFor(issue.id)}</div>
	{/if}
	<div class="diag-note">
		Surfaces keep an amber hatch until repaired. Every authored repair is one undo.
	</div>
	<input
		bind:this={fileInput}
		type="file"
		accept="image/*"
		class="sr-only"
		tabindex="-1"
		onchange={(event) => void chosen(event)}
	/>
</div>

<style>
	.diag {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 9px 10px;
		margin: 4px 0 6px;
		border-radius: 8px;
		border: 1px solid color-mix(in srgb, var(--shell-caution) 36%, transparent);
		background: var(--shell-caution-bg);
		color: var(--shell-ink);
		font-size: 12px;
		line-height: 1.4;
	}
	.diag-title {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 12px;
		font-weight: 600;
		color: var(--shell-caution);
	}
	.diag-file {
		font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
		font-size: 11px;
		overflow-wrap: anywhere;
		color: var(--shell-ink-2);
	}
	.diag-place { font-size: 11px; color: var(--shell-ink-2); }
	.diag-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-top: 2px;
	}
	.diag-btn {
		padding: 4px 9px;
		border: 1px solid var(--shell-hairline);
		border-radius: 6px;
		background: var(--shell-surface);
		color: var(--shell-ink);
		font: 500 11.5px/1.2 var(--shell-font);
		cursor: pointer;
	}
	.diag-btn.pri {
		border-color: var(--shell-caution);
		background: var(--shell-caution);
		color: #fff;
	}
	.diag-btn:disabled {
		cursor: progress;
		opacity: 0.72;
	}
	.diag-refusal {
		font-size: 11.5px;
		color: var(--shell-danger, #9e2a2b);
	}
	.diag-note {
		font-size: 11px;
		color: var(--shell-caution);
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
</style>
