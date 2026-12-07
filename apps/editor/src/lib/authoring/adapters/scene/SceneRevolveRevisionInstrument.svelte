<script lang="ts">
	/**
	 * The Object Studio revolve revision Card.
	 *
	 * Edits the keyed meridian anchors (radius, axial height, smooth), turning
	 * axis, seam angle and radial diameter as one reviewable candidate. Nothing
	 * commits until Apply; Discard restores the accepted source.
	 */
	import { onDestroy } from 'svelte';
	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import type { SceneRevolveAxis } from '@portfolio/project-model/scene';
	import {
		revolveRevisionSession,
		type RevolveRevisionSession,
		type RevolveRevisionState
	} from './revolve-revision';

	let { services }: { services: StageAdapterServices } = $props();

	const session: RevolveRevisionSession | null = revolveRevisionSession();
	let view = $state<RevolveRevisionState | null>(session?.state() ?? null);
	let busy = $state(false);
	let message = $state('');
	let focused = $state<string | null>(null);
	let uText = $state<string[]>([]);
	let vText = $state<string[]>([]);
	let diameterText = $state('');
	let seamText = $state('');
	let alive = true;

	function syncFields(state: RevolveRevisionState | null): void {
		uText = state?.anchors.map((a) => String(a.u)) ?? [];
		vText = state?.anchors.map((a) => String(a.v)) ?? [];
		diameterText = state === null ? '' : String(state.diameter);
		seamText = state === null ? '' : String(state.seamDegrees);
	}

	function refresh(): void {
		view = session?.state() ?? null;
		if (focused === null) syncFields(view);
	}

	refresh();
	const unsubscribe = session?.subscribe(refresh);
	onDestroy(() => {
		alive = false;
		unsubscribe?.();
	});

	function parse(text: string): number | null {
		const trimmed = text.trim();
		if (trimmed.length === 0) return null;
		const value = Number(trimmed);
		return Number.isFinite(value) ? value : null;
	}

	function editAnchor(index: number, axis: 'u' | 'v', text: string): void {
		if (axis === 'u') uText = uText.map((entry, at) => (at === index ? text : entry));
		else vText = vText.map((entry, at) => (at === index ? text : entry));
		const value = parse(text);
		if (value === null) return;
		session?.setAnchor(index, axis === 'u' ? { u: value } : { v: value });
	}

	function editDiameter(text: string): void {
		diameterText = text;
		const value = parse(text);
		if (value === null || !(value > 0)) return;
		session?.setDiameter(value);
	}

	function editSeam(text: string): void {
		seamText = text;
		const value = parse(text);
		if (value === null) return;
		session?.setSeamDegrees(value);
	}

	function chooseAxis(axis: SceneRevolveAxis): void {
		session?.setAxis(axis);
	}

	async function apply(): Promise<void> {
		if (busy || session === null) return;
		busy = true;
		message = '';
		try {
			const outcome = await session.apply();
			if (!alive) return;
			if (outcome.kind === 'installed' || outcome.kind === 'no-op') {
				message = outcome.kind === 'installed' ? 'Revolve applied.' : 'Nothing changed.';
				services.stage.closeTask();
				return;
			}
			if (outcome.kind === 'refused') message = outcome.message;
		} finally {
			if (alive) busy = false;
		}
	}

	function discard(): void {
		session?.discard();
		message = '';
		services.stage.closeTask();
	}
</script>

{#if view === null}
	<p class="empty">No revolved form selected.</p>
{:else}
	<div class="revolve-instrument" data-revolve-entity={view.entityId}>
		<header class="head">
			<strong>{view.name}</strong>
			<span class="meta">Axis {view.axis.toUpperCase()} · {view.anchors.length} meridian pts</span>
		</header>

		<div class="controls">
			<div class="field-row">
				<span class="field-label">Axis</span>
				<div class="axis-group" role="group" aria-label="Revolve axis">
					{#each ['y', 'x', 'z'] as axis (axis)}
						<button
							type="button"
							class:active={view.axis === axis}
							onclick={() => chooseAxis(axis as SceneRevolveAxis)}
						>
							{axis.toUpperCase()}
						</button>
					{/each}
				</div>
			</div>

			<label class="field-row">
				<span class="field-label">Diameter (m)</span>
				<input
					type="text"
					inputmode="decimal"
					value={diameterText}
					onfocus={() => (focused = 'diameter')}
					onblur={() => {
						focused = null;
						syncFields(view);
					}}
					oninput={(e) => editDiameter((e.currentTarget as HTMLInputElement).value)}
				/>
			</label>

			<label class="field-row">
				<span class="field-label">Seam (°)</span>
				<input
					type="text"
					inputmode="decimal"
					value={seamText}
					onfocus={() => (focused = 'seam')}
					onblur={() => {
						focused = null;
						syncFields(view);
					}}
					oninput={(e) => editSeam((e.currentTarget as HTMLInputElement).value)}
				/>
			</label>
		</div>

		<div class="meridian-list">
			{#each view.anchors as anchor, index (anchor.key)}
				<div class="anchor-row">
					<span class="anchor-key">#{anchor.key}</span>
					<input
						type="text"
						inputmode="decimal"
						aria-label={`Anchor ${anchor.key} radius`}
						value={uText[index] ?? String(anchor.u)}
						onfocus={() => (focused = `u:${index}`)}
						onblur={() => {
							focused = null;
							syncFields(view);
						}}
						oninput={(e) => editAnchor(index, 'u', (e.currentTarget as HTMLInputElement).value)}
					/>
					<input
						type="text"
						inputmode="decimal"
						aria-label={`Anchor ${anchor.key} axial`}
						value={vText[index] ?? String(anchor.v)}
						onfocus={() => (focused = `v:${index}`)}
						onblur={() => {
							focused = null;
							syncFields(view);
						}}
						oninput={(e) => editAnchor(index, 'v', (e.currentTarget as HTMLInputElement).value)}
					/>
					<label class="smooth-toggle">
						<input
							type="checkbox"
							checked={anchor.smooth}
							onchange={(e) =>
								session?.setAnchor(index, {
									smooth: (e.currentTarget as HTMLInputElement).checked
								})}
						/>
						<span>Smooth</span>
					</label>
				</div>
			{/each}
		</div>

		{#if view.refusal || message}
			<p class="refusal" role="status">{view.refusal ?? message}</p>
		{/if}

		<footer class="actions">
			<button type="button" onclick={discard} disabled={busy}>Discard</button>
			<button
				type="button"
				class="primary"
				onclick={apply}
				disabled={busy || view.refusal !== null}
			>
				Apply
			</button>
		</footer>
	</div>
{/if}

<style>
	.revolve-instrument {
		display: grid;
		gap: 10px;
	}
	.head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 8px;
	}
	.meta {
		font-size: 12px;
		opacity: 0.7;
	}
	.controls {
		display: grid;
		gap: 6px;
	}
	.field-row {
		display: grid;
		grid-template-columns: 96px 1fr;
		align-items: center;
		gap: 8px;
	}
	.axis-group {
		display: flex;
		gap: 4px;
	}
	.axis-group button.active {
		font-weight: 600;
		text-decoration: underline;
	}
	.meridian-list {
		display: grid;
		gap: 4px;
		max-height: 200px;
		overflow-y: auto;
	}
	.anchor-row {
		display: grid;
		grid-template-columns: 34px 1fr 1fr auto;
		align-items: center;
		gap: 6px;
	}
	.anchor-key {
		font-size: 12px;
		opacity: 0.7;
	}
	.smooth-toggle {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 12px;
	}
	.refusal {
		margin: 0;
		font-size: 12px;
		color: #b42318;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
</style>
