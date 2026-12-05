<script lang="ts">
	/**
	 * ML10 — the **Opening** Card writer.
	 *
	 * Name, exact size, rotation, floor-local span and the explicit target list.
	 * A listed target the current contour no longer meets reads `No longer cuts …`
	 * and stays listed; a flat carrier the opening newly meets offers `Also cut …`.
	 * Every edit is one captured intent through the void planners, so the Card can
	 * never invent a target or bypass the document gate.
	 */
	import { type Snippet } from 'svelte';
	import type { LayoutVoid } from '@portfolio/layout-core/wall';
	import {
		stageLayout,
		type StageAdapterServices
	} from '$lib/authoring/stage/stage-adapter-host';
	import {
		layoutVoidCardActions,
		voidCardModel,
		voidEdits,
		type VoidCardModel
	} from './layout-void-card-actions';

	let { services, footer }: {
		services: StageAdapterServices;
		detailOpen?: boolean;
		footer?: Snippet;
		secondary?: Snippet<[Snippet?]>;
		more?: Snippet<[Snippet?]>;
	} = $props();

	let revision = $state(0);
	$effect(() => services.stage.onAdaptersChanged(() => (revision += 1)));

	const selectionKey = $derived.by(() => {
		const selection = services.stage.selection();
		return selection === null ? null : `${selection.sourceKind}:${selection.sourceId}`;
	});
	const voidId = $derived.by(() => {
		void selectionKey;
		const selection = services.stage.selection();
		return selection !== null && (selection.sourceKind as string) === 'void'
			? selection.sourceId
			: null;
	});
	const document = $derived.by(() => {
		void revision;
		void selectionKey;
		return stageLayout(services.stage.snapshot());
	});
	const geometry = $derived.by(() => {
		void revision;
		void selectionKey;
		return services.stage.snapshot().domain.geometry;
	});
	const voidRecord = $derived<LayoutVoid | null>(
		voidId === null ? null : (document.voids.find((entry) => entry.id === voidId) ?? null)
	);
	const model = $derived<VoidCardModel | null>(
		voidRecord === null ? null : voidCardModel(document, geometry, voidRecord)
	);
	const edits = $derived(voidEdits(services, document));
	const actions = $derived(
		voidId === null ? [] : layoutVoidCardActions({ services, voidId })
	);
	const levelName = $derived.by(() => {
		const levelId = voidRecord?.levelId;
		return document.levels.find((level) => level.id === levelId)?.name ?? levelId ?? '';
	});

	/** Field drafts: null means "show the accepted value". */
	let widthDraft = $state<string | null>(null);
	let depthDraft = $state<string | null>(null);
	let rotationDraft = $state<string | null>(null);
	let bottomDraft = $state<string | null>(null);
	let topDraft = $state<string | null>(null);
	let refusal = $state<string | null>(null);
	let busy = $state(false);

	$effect(() => {
		// A new accepted document or a new selection resets every uncommitted draft.
		void revision;
		void selectionKey;
		widthDraft = null;
		depthDraft = null;
		rotationDraft = null;
		bottomDraft = null;
		topDraft = null;
		refusal = null;
	});

	function numberOrNull(text: string | null): number | null {
		if (text === null || text.trim().length === 0) return null;
		const value = Number(text);
		return Number.isFinite(value) ? value : null;
	}

	async function run(operation: () => Promise<{ kind: string; message?: string }>) {
		if (busy) return;
		busy = true;
		refusal = null;
		try {
			const outcome = await operation();
			if (outcome.kind === 'refused') refusal = outcome.message ?? 'That opening edit was refused.';
		} finally {
			busy = false;
		}
	}

	function applySize() {
		const current = model;
		if (current === null || (widthDraft === null && depthDraft === null)) return;
		const width = numberOrNull(widthDraft) ?? current.width;
		const depth = numberOrNull(depthDraft) ?? current.depth;
		void run(() => edits.size(current.voidRecord.id, width, depth));
	}

	function applyRotation() {
		const current = model;
		if (current === null || rotationDraft === null) return;
		const degrees = numberOrNull(rotationDraft) ?? current.rotationDegrees;
		void run(() => edits.rotation(current.voidRecord.id, degrees));
	}

	function applySpan() {
		const current = model;
		if (current === null || (bottomDraft === null && topDraft === null)) return;
		const bottom = numberOrNull(bottomDraft) ?? current.voidRecord.span.bottom;
		const top = numberOrNull(topDraft) ?? current.voidRecord.span.top;
		void run(() => edits.span(current.voidRecord.id, bottom, top));
	}

	function toggleTarget(regionId: string, checked: boolean) {
		const current = model;
		if (current === null) return;
		const listed = current.voidRecord.cuts.filter((id) => id !== regionId);
		const cuts = checked ? [...listed, regionId] : listed;
		if (cuts.length === 0) {
			refusal = 'An opening needs at least one target.';
			return;
		}
		void run(() => edits.cuts(current.voidRecord.id, cuts));
	}

	function metres(value: number): string {
		return value.toFixed(2);
	}

	/** An accepted field value without float noise: at most millimetres. */
	function field(value: number): string {
		return String(Number(value.toFixed(3)));
	}
</script>

{#if model === null}
	<p class="empty">Select an opening to edit its size, span and targets.</p>
{:else}
	<div class="void-fields">
		<div class="fact-row">
			<span class="fact-label">Level</span>
			<span class="value">{levelName}</span>
		</div>
		<div class="fact-row">
			<span class="fact-label">World span</span>
			<span class="value">{metres(model.worldBottom)} → {metres(model.worldTop)} m</span>
		</div>
		<div class="field-grid">
			<label>
				<span>Width</span>
				<input
					class="value"
					inputmode="decimal"
					value={widthDraft ?? field(model.width)}
					oninput={(event) => (widthDraft = event.currentTarget.value)}
					onblur={applySize}
				/>
			</label>
			<label>
				<span>Depth</span>
				<input
					class="value"
					inputmode="decimal"
					value={depthDraft ?? field(model.depth)}
					oninput={(event) => (depthDraft = event.currentTarget.value)}
					onblur={applySize}
				/>
			</label>
			<label>
				<span>Rotation</span>
				<input
					class="value"
					inputmode="decimal"
					value={rotationDraft ?? model.rotationDegrees.toFixed(1)}
					oninput={(event) => (rotationDraft = event.currentTarget.value)}
					onblur={applyRotation}
				/>
			</label>
			<label>
				<span>Span bottom</span>
				<input
					class="value"
					inputmode="decimal"
					value={bottomDraft ?? field(model.voidRecord.span.bottom)}
					oninput={(event) => (bottomDraft = event.currentTarget.value)}
					onblur={applySpan}
				/>
			</label>
			<label>
				<span>Span top</span>
				<input
					class="value"
					inputmode="decimal"
					value={topDraft ?? field(model.voidRecord.span.top)}
					oninput={(event) => (topDraft = event.currentTarget.value)}
					onblur={applySpan}
				/>
			</label>
		</div>

		<div class="targets">
			<h3>Targets</h3>
			{#each model.targets as reading (reading.target.regionId)}
				<label class="target">
					<input
						type="checkbox"
						checked={reading.listed}
						disabled={busy}
						onchange={(event) => toggleTarget(reading.target.regionId, event.currentTarget.checked)}
					/>
					<span>{reading.target.name}</span>
					{#if reading.listed && !reading.met}
						<span class="stale">No longer cuts {reading.target.name}</span>
					{:else if reading.listed && !reading.reaches}
						<span class="stale">Opening no longer reaches {reading.target.name}</span>
					{:else if !reading.listed}
						<span class="offer">Also cut {reading.target.name}</span>
					{/if}
				</label>
			{/each}
			{#if model.targets.length === 0}
				<p class="empty">No flat carrier meets this opening at its current size.</p>
			{/if}
			{#if model.obstructions.length > 0}
				<p class="stops-at">
					Stops at {model.obstructions[0]!.name}{#if model.obstructions.length > 1} · {model.obstructions.length - 1} lower
						membrane{model.obstructions.length > 2 ? 's stay' : ' stays'} whole{/if}
				</p>
			{/if}
		</div>

		{#each actions as action (action.id)}
			<button
				class="delete"
				disabled={busy}
				title={action.detail}
				onclick={() => run(() => action.run())}
			>
				{action.label}
			</button>
		{/each}

		{#if refusal !== null}
			<p class="refusal" role="alert">{refusal}</p>
		{/if}
	</div>
	{@render footer?.()}
{/if}

<style>
	.void-fields {
		display: grid;
		gap: 8px;
	}
	.fact-row {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		font-size: var(--shell-text-control);
	}
	.fact-label {
		color: var(--shell-ink-2);
	}
	.value {
		font-family: var(--shell-mono);
	}
	.field-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 6px 10px;
	}
	.field-grid label {
		display: grid;
		gap: 2px;
		font-size: var(--shell-text-control);
		color: var(--shell-ink-2);
	}
	.field-grid input {
		width: 100%;
		box-sizing: border-box;
		color: inherit;
		background: transparent;
		border: 1px solid transparent;
		border-radius: 3px;
		padding: 1px 4px;
	}
	.field-grid input:focus {
		border-color: var(--shell-ink);
		outline: none;
	}
	.targets {
		display: grid;
		gap: 4px;
	}
	.targets h3 {
		margin: 4px 0 0;
		font-size: var(--shell-text-control);
		font-weight: 500;
		color: var(--shell-ink-2);
	}
	.target {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: var(--shell-text-control);
	}
	.target .stale {
		color: var(--stage-repair);
	}
	.target .offer {
		color: var(--shell-ink-2);
		font-style: italic;
	}
	.empty,
	.stops-at {
		margin: 0;
		color: var(--shell-ink-2);
		font-size: var(--shell-text-control);
	}
	.delete {
		justify-self: start;
		min-height: 24px;
		padding: 2px 8px;
		border: 1px solid var(--shell-field-line);
		border-radius: 3px;
		background: transparent;
		color: var(--stage-erase);
		font: inherit;
		font-size: var(--shell-text-control);
		cursor: pointer;
	}
	.delete:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.refusal {
		margin: 0;
		color: var(--stage-erase);
		font-size: var(--shell-text-control);
	}
	@media (pointer: coarse) {
		.delete {
			min-height: 44px;
		}
	}
</style>
