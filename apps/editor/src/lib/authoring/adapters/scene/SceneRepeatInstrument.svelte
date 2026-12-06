<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import {
		bindingTargetKey,
		type ObjectRepeatAxis,
	} from '@portfolio/project-model/scene-planning';
	import {
		makeRepeatMemberIndependent,
		removeAssemblyRepeat,
		setRepeatMemberSuppressed,
	} from './assembly-parametric-commands';
	import {
		parametricSession,
		requestParametricFocus,
		type ParametricSessionState,
	} from './parametric-session';
	import { SCENE_PARAMETERS_TASK } from './scene-task-ids';

	let { services }: { services: StageAdapterServices } = $props();
	const session = parametricSession();
	let view = $state<ParametricSessionState | null>(session?.state() ?? null);
	let busy = $state(false);
	let message = $state('');
	let pendingNav = $state<{
		repeatId: string;
		port: 'origin-x' | 'origin-y' | 'origin-z' | 'spacing' | 'count';
	} | null>(null);

	function refresh() {
		view = session?.state() ?? null;
	}
	const unsubscribe = session?.subscribe(refresh);
	onDestroy(() => unsubscribe?.());

	function boundRepeatPort(repeatId: string, port: 'origin-x' | 'origin-y' | 'origin-z' | 'spacing' | 'count'): boolean {
		if (view === null) return false;
		const key = bindingTargetKey({ scope: 'repeat', repeatId, port });
		return view.bindings.some((b) => bindingTargetKey(b.target) === key);
	}

	function navigateToParameters(
		repeatId: string,
		port: 'origin-x' | 'origin-y' | 'origin-z' | 'spacing' | 'count',
	) {
		requestParametricFocus({ kind: 'parameters', target: { scope: 'repeat', repeatId, port } });
		session?.discard();
		services.stage.closeTask();
		services.stage.openContributedTask(SCENE_PARAMETERS_TASK, 'scene');
	}

	function openBindingEditor(repeatId: string, port: 'origin-x' | 'origin-y' | 'origin-z' | 'spacing' | 'count') {
		if (view?.dirty) {
			pendingNav = { repeatId, port };
			return;
		}
		navigateToParameters(repeatId, port);
	}

	async function onApplyAndNavigate() {
		if (session === null || busy || pendingNav === null) return;
		const target = pendingNav;
		busy = true;
		message = '';
		try {
			const outcome = await session.apply();
			if (outcome.kind === 'refused') {
				message = outcome.message;
				pendingNav = null;
			} else {
				pendingNav = null;
				navigateToParameters(target.repeatId, target.port);
			}
		} finally {
			busy = false;
		}
	}

	function onDiscardAndNavigate() {
		if (pendingNav === null || busy) return;
		const target = pendingNav;
		pendingNav = null;
		navigateToParameters(target.repeatId, target.port);
	}

	async function runMemberAction(action: () => Promise<{ kind: string; message?: string }>) {
		if (busy) return;
		busy = true;
		message = '';
		try {
			const result = await action();
			if (result.kind === 'refused') {
				message = result.message ?? 'The edit was refused.';
			} else {
				session?.discard();
				services.stage.closeTask();
			}
		} finally {
			busy = false;
		}
	}

	async function onApply() {
		if (session === null || busy) return;
		busy = true;
		message = '';
		try {
			const outcome = await session.apply();
			if (outcome.kind === 'refused') {
				message = outcome.message;
			} else {
				services.stage.closeTask();
			}
		} finally {
			busy = false;
		}
	}

	function onDiscard() {
		session?.discard();
		services.stage.closeTask();
	}
</script>

{#if view?.repeatDraft}
	{@const draft = view.repeatDraft}
	<div class="repeat-instrument" aria-label="Linear Repeat">
		<header class="instrument-head">
			<strong>{draft.mode === 'create' ? 'Create Repeat' : `Repeat · ${draft.name}`}</strong>
			<span class="reach">Edit reach: {draft.name}</span>
		</header>

		<div class="fields">
			<label>Name
				<input type="text" value={draft.name}
					oninput={(e) => session?.updateRepeatDraft({ name: e.currentTarget.value })} />
			</label>
			<label>Axis
				<select value={draft.axis}
					onchange={(e) => session?.updateRepeatDraft({ axis: e.currentTarget.value as ObjectRepeatAxis })}>
					<option value="x">X</option>
					<option value="y">Y</option>
					<option value="z">Z</option>
				</select>
			</label>
			<label>Spacing (m)
				{#if boundRepeatPort(draft.repeatId, 'spacing')}
					<button type="button" onclick={() => openBindingEditor(draft.repeatId, 'spacing')}>Driven · Edit</button>
				{:else}
					<input type="number" step="any" value={draft.spacing}
						oninput={(e) => {
							const raw = e.currentTarget.value.trim();
							session?.updateRepeatDraft({ spacing: raw === '' ? Number.NaN : Number(raw) });
						}} />
				{/if}
			</label>
			<label>Count
				{#if boundRepeatPort(draft.repeatId, 'count')}
					<button type="button" onclick={() => openBindingEditor(draft.repeatId, 'count')}>Driven ({draft.count}) · Edit</button>
				{:else}
					<input type="number" step="1" min="1" max="128" value={draft.count}
						oninput={(e) => {
							const raw = e.currentTarget.value.trim();
							session?.updateRepeatDraft({ count: raw === '' ? Number.NaN : Number(raw) });
						}} />
				{/if}
			</label>
		</div>

		{#if draft.mode === 'edit'}
			<section class="members">
				<h3>Members ({draft.members.length})</h3>
				<ul>
					{#each draft.members as member, index (member.id)}
						<li>
							<span>{draft.name} {index + 1} · {member.suppressed ? 'Suppressed' : 'Active'}</span>
							<div class="btn-row">
								<button type="button" disabled={busy || view.dirty}
									onclick={() => runMemberAction(() => setRepeatMemberSuppressed(services, services.stage.snapshot(), view!.rootId, draft.repeatId, member.id, !member.suppressed))}>
									{member.suppressed ? 'Restore' : 'Suppress'}
								</button>
								{#if !member.suppressed}
									<button type="button" disabled={busy || view.dirty}
										onclick={() => runMemberAction(() => makeRepeatMemberIndependent(services, services.stage.snapshot(), view!.rootId, draft.repeatId, member.id))}>
										Make independent
									</button>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
				<button type="button" class="danger" disabled={busy || view.dirty}
					onclick={() => runMemberAction(() => removeAssemblyRepeat(services, services.stage.snapshot(), view!.rootId, draft.repeatId))}>
					Remove repeat
				</button>
			</section>
		{/if}

		{#if view.refusal || message}
			<p class="refusal" role="alert">{view.refusal ?? message}</p>
		{/if}

		{#if pendingNav}
			<div class="pending-exit" role="region" aria-label="Pending repeat changes">
				<p>Apply or discard pending repeat changes before opening Parameters.</p>
				<div class="btn-row">
					<button type="button" disabled={busy || view.refusal !== null} onclick={onApplyAndNavigate}>Apply and open Parameters</button>
					<button type="button" disabled={busy} onclick={onDiscardAndNavigate}>Discard and open Parameters</button>
					<button type="button" disabled={busy} onclick={() => { pendingNav = null; }}>Continue editing</button>
				</div>
			</div>
		{/if}

		<footer class="actions">
			<button type="button" disabled={busy || !view.dirty || view.refusal !== null} onclick={onApply}>Apply</button>
			<button type="button" disabled={busy} onclick={onDiscard}>Discard</button>
		</footer>
	</div>
{/if}

<style>
	.repeat-instrument { display: grid; gap: 10px; padding: 10px 12px; font-size: 12px; }
	.instrument-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
	.reach { color: var(--shell-ink-2); font-size: 11px; }
	.fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
	label { display: grid; gap: 2px; font-size: 11px; color: var(--shell-ink-2); }
	.members { display: grid; gap: 6px; border-top: 1px solid var(--shell-hairline); padding-top: 8px; }
	.members h3 { margin: 0; font-size: 12px; }
	.members ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 4px; max-height: 200px; overflow: auto; }
	.members li { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
	.btn-row, .actions { display: flex; gap: 8px; flex-wrap: wrap; }
	.pending-exit { display: grid; gap: 6px; padding: 8px; border: 1px solid var(--shell-hairline); border-radius: 6px; background: var(--shell-field); }
	.pending-exit p { margin: 0; font-size: 11px; color: var(--shell-ink-2); }
	.refusal { color: var(--shell-refuse); margin: 0; }
	input, select, button { min-height: 30px; border: 1px solid var(--shell-field-line); border-radius: 6px; background: var(--shell-field); color: var(--shell-ink); padding: 2px 6px; font: inherit; }
	button { cursor: pointer; padding: 4px 10px; }
	button:disabled { opacity: 0.55; cursor: default; }
	@media (pointer: coarse) { input, select, button { min-height: 44px; } }
</style>
