<script lang="ts">
	/**
	 * The Level Card's writer (§6.8, §6.10).
	 *
	 * The Elevation field previews the datum edit through the same planner
	 * acceptance re-plans, so the carry disclosure it prints is the carry that
	 * is written. The `Carry what rests on it` toggle appears only when the
	 * planner carries at least one root, and is on by default: leaving resting
	 * content behind buries or floats it. A refusal writes nothing and keeps
	 * the field showing the accepted elevation.
	 *
	 * The name is the Card header's own writer; Height to level above and
	 * Contents are read-only facts.
	 */
	import type { Snippet } from 'svelte';
	import {
		stageLayout,
		stageScene,
		type StageAdapterServices,
	} from '$lib/authoring/stage/stage-adapter-host';
	import {
		levelCarryDisclosure,
		levelElevationIntent,
		layoutLevelOf,
		levelEntityNames,
		type LevelCarryDisclosure
	} from './level-card';
	import { levelDatumProposalFor } from './level-datum-proposal';
	import { formatLevelElevation, levelContents } from '@portfolio/layout-core/level';

	let {
		services,
		footer,
		secondary,
		more
	}: {
		services: StageAdapterServices;
		detailOpen?: boolean;
		footer?: Snippet;
		secondary?: Snippet<[Snippet?]>;
		more?: Snippet<[Snippet?]>;
	} = $props();

	let revision = $state(0);
	$effect(() => services.stage.onAdaptersChanged(() => (revision += 1)));

	const level = $derived.by(() => {
		void revision;
		// A Level has no Plan geometry, so it is a semantic subject rather than
		// a plan source: the Card's own subject is the primary reference.
		const primary = services.stage.selectionState().primary;
		if (primary === null || primary.domain !== 'layout' || primary.subject.kind !== 'level') {
			return null;
		}
		const snapshot = services.stage.snapshot();
		const document = stageLayout(snapshot);
		const levelId = primary.subject.id;
		const entry = layoutLevelOf(document, levelId);
		if (entry === null) return null;
		const index = document.levels.findIndex((candidate) => candidate.id === levelId);
		const above = document.levels[index + 1];
		const contents = levelContents(document, levelId);
		const slabs = snapshot.domain.geometry.regions.filter(
			(region) => region.role === 'floor' && region.floorId === levelId
		).length;
		return {
			levelId,
			name: entry.name,
			elevation: entry.elevation,
			heightToAbove: above === undefined ? null : above.elevation - entry.elevation,
			contents,
			slabs
		};
	});

	/** The live elevation field: typed text and a refusal. */
	let draft = $state<string | null>(null);
	let refusal = $state<string | null>(null);
	let busy = $state(false);
	let pressing = false;
	/** The creator's carry choice; on by default once a root qualifies. */
	let carry = $state(true);
	/** Roots the planned value would carry; the toggle shows only when one does. */
	let carriedCount = $state(0);
	/** The preview the disclosure prints; null while the field shows the datum. */
	let disclosure = $state<LevelCarryDisclosure | null>(null);
	let expanded = $state(false);
	/** The planned value Apply commits; null while the draft is unplanned or refused. */
	let planned = $state<number | null>(null);

	/** One proposal per epoch: the Stage draws what this Card previews (§6.10). */
	const proposals = $derived(levelDatumProposalFor(services));
	$effect(() => () => proposals.clear());

	/** §6.9's contents reading, with slabs counted apart from other Regions. */
	const contentsWords = $derived.by(() => {
		const current = level;
		if (current === null) return '';
		const words = [
			`${current.contents.spaces} ${current.contents.spaces === 1 ? 'space' : 'spaces'}`,
			`${current.contents.walls} ${current.contents.walls === 1 ? 'wall' : 'walls'}`,
			...(current.contents.openings === 0
				? []
				: [
						`${current.contents.openings} ${current.contents.openings === 1 ? 'opening' : 'openings'}`
					]),
			...(current.slabs === 0 ? [] : [`${current.slabs} ${current.slabs === 1 ? 'slab' : 'slabs'}`]),
			...(current.contents.regions - current.slabs === 0
				? []
				: [
						`${current.contents.regions - current.slabs} ${
							current.contents.regions - current.slabs === 1 ? 'region' : 'regions'
						}`
					]),
			...(current.contents.objects === 0
				? []
				: [
						`${current.contents.objects} ${current.contents.objects === 1 ? 'object' : 'objects'}`
					])
		];
		return words.join(' · ');
	});

	function begin(): void {
		const current = level;
		if (current === null || draft !== null) return;
		draft = formatLevelElevation(current.elevation).replace(' m', '');
		refusal = null;
		disclosure = null;
		planned = null;
		expanded = false;
		carry = true;
		carriedCount = 0;
	}

	function discard(store = proposals): void {
		draft = null;
		refusal = null;
		disclosure = null;
		planned = null;
		expanded = false;
		carriedCount = 0;
		store.clear();
	}

	function parse(text: string): number | null {
		const parsed = Number(text.trim().replace(/m$/i, ''));
		return text.trim().length > 0 && Number.isFinite(parsed) ? parsed : null;
	}

	/** Print the disclosure for the proposal the Stage is drawing. */
	function disclose(): void {
		const proposal = proposals.current();
		if (proposal === null || proposal.preview.kind !== 'planned') return;
		const snapshot = services.stage.snapshot();
		const document = stageLayout(snapshot);
		const regionName = (id: string) =>
			document.regions.find((region) => region.id === id)?.name ?? 'a surface';
		const roomName = (id: string) =>
			document.rooms.find((room) => room.id === id)?.name ?? 'a room';
		const carryDisclosure = levelCarryDisclosure(
			proposal.preview.movement,
			levelEntityNames(stageScene(snapshot)),
			regionName,
			roomName,
			carry
		);
		// ML10: a moved Level carries its openings rigidly, so an opening can stop
		// reaching a target that stayed behind. The edit is allowed; it is named.
		disclosure = {
			...carryDisclosure,
			warnings: [...carryDisclosure.warnings, ...proposal.preview.openingWarnings]
		};
	}

	function preview(text: string): void {
		const current = level;
		if (current === null) return;
		const parsed = parse(text);
		if (parsed === null) {
			// §6.15: the preview holds the last valid value; commit is disabled.
			refusal = 'Enter a decimal number of meters.';
			planned = null;
			return;
		}
		if (Math.abs(parsed - current.elevation) < 1e-9) {
			refusal = null;
			disclosure = null;
			planned = null;
			carriedCount = 0;
			proposals.clear();
			return;
		}
		const proposal = proposals.propose({ levelId: current.levelId, elevation: parsed, carry });
		if (proposal === null) return;
		if (proposal.preview.kind === 'refused') {
			refusal = proposal.preview.message;
			planned = null;
			return;
		}
		refusal = null;
		planned = parsed;
		carriedCount = proposal.preview.movement.carried.length;
		disclose();
	}

	function setCarry(value: boolean): void {
		carry = value;
		proposals.setCarry(value);
		disclose();
	}

	async function commit(): Promise<void> {
		const current = level;
		const elevation = planned;
		if (current === null || elevation === null || busy) return;
		// Only the live proposal, planned on the accepted revision for this exact
		// value and carry, is committed; anything else re-plans and waits.
		const live = proposals.committable({ levelId: current.levelId, elevation, carry });
		if (live === null) {
			preview(draft ?? String(elevation));
			refusal ??= 'The model changed under this preview. Check the new preview, then move the level.';
			return;
		}
		busy = true;
		// The accept unmounts this Card; keep the services it was opened with.
		const [{ authoring, stage }, store] = [services, proposals];
		try {
			const outcome = await authoring.accept(
				levelElevationIntent(services, {
					levelId: live.levelId,
					elevation: live.elevation,
					carry: live.carry && live.preview.movement.carried.length > 0
				})
			);
			if (outcome.kind === 'refused') {
				refusal = outcome.message;
				return;
			}
			discard(store);
			stage.notifySurfaceChange();
		} finally {
			busy = false;
		}
	}

	/** Leaving the Card (not moving between, or pressing, its own controls) ends the edit. */
	function leave(event: FocusEvent): void {
		const next = event.relatedTarget;
		const card = event.currentTarget as HTMLElement;
		if (busy || pressing || (next instanceof Node && card.contains(next))) return;
		discard();
	}
</script>

<svelte:window onpointerup={() => (pressing = false)} onpointercancel={() => (pressing = false)} />

{#if level !== null}
	<div
		class="level-card"
		role="group"
		aria-label="Level"
		data-layout-level-card
		onfocusout={leave}
		onpointerdown={() => (pressing = true)}
	>
		<div class="level-fields">
			<label>
				<span>Elevation</span>
				<input
					type="text"
					inputmode="decimal"
					aria-label="Level elevation in meters"
					data-layout-level-elevation
					value={draft ?? formatLevelElevation(level.elevation)}
					disabled={busy}
					onfocus={begin}
					oninput={(event) => {
						draft = event.currentTarget.value;
						preview(event.currentTarget.value);
					}}
					onkeydown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							void commit();
						} else if (event.key === 'Escape') {
							event.preventDefault();
							discard();
						}
					}}
				/>
			</label>
			{#if level.heightToAbove !== null}
				<div class="reading" data-layout-level-storey>
					<span>Height to level above</span>
					<span class="value">{formatLevelElevation(level.heightToAbove)}</span>
				</div>
			{/if}
			<div class="reading" data-layout-level-contents>
				<span>Contents</span>
				<span class="value">{contentsWords}</span>
			</div>
		</div>
		{#if disclosure !== null}
			<div class="carry" data-layout-level-carry>
				{#if carriedCount > 0}
					<label class="carry-toggle">
						<input
							type="checkbox"
							checked={carry}
							data-layout-level-carry-toggle
							onchange={(event) => setCarry(event.currentTarget.checked)}
						/>
						<span>Carry what rests on it</span>
					</label>
				{/if}
				<button
					type="button"
					class="disclosure"
					aria-expanded={expanded}
					data-layout-level-carry-line
					onclick={() => (expanded = !expanded)}
				>
					{disclosure.line}
				</button>
				{#if expanded}
					<ul class="carry-list">
						{#each disclosure.stays as stay (stay)}
							<li>{stay}</li>
						{/each}
						{#each disclosure.warnings as warning (warning)}
							<li class="warning">{warning}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
		{#if refusal !== null}<p class="refusal" role="alert">{refusal}</p>{/if}
		{#if draft !== null}
			<div class="datum-actions">
				<button
					type="button"
					class="apply"
					data-layout-level-apply
					disabled={planned === null || busy}
					onclick={() => void commit()}
				>
					Move level
				</button>
				<button type="button" data-layout-level-cancel onclick={() => discard()}>Cancel</button>
			</div>
		{/if}
		{#if footer}{@render footer()}{/if}
		{#if more}{@render more()}{/if}
		{#if secondary}{@render secondary()}{/if}
	</div>
{/if}

<style>
	.level-card {
		display: grid;
		gap: 0.35rem;
	}
	.level-fields {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 3px 8px;
		align-items: center;
		font-size: var(--shell-text-control);
	}
	.level-fields label,
	.reading {
		display: contents;
	}
	.level-fields span:first-child {
		color: var(--shell-ink-quiet);
	}
	.level-fields input {
		width: 100%;
		min-width: 0;
		font-family: var(--shell-mono);
		font-size: var(--shell-text-control);
		color: inherit;
		background: transparent;
		border: 1px solid transparent;
		border-radius: 3px;
		padding: 1px 4px;
	}
	.level-fields input:focus {
		border-color: var(--shell-ink);
		outline: none;
	}
	.value {
		font-family: var(--shell-mono);
	}
	.carry {
		display: grid;
		gap: 4px;
		font-size: var(--shell-text-control);
	}
	.carry-toggle {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--shell-ink-2);
	}
	.disclosure {
		justify-self: start;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--shell-ink-2);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	.disclosure:hover {
		text-decoration: underline;
	}
	.carry-list {
		display: grid;
		gap: 2px;
		margin: 0;
		padding-left: 16px;
		color: var(--shell-ink-2);
	}
	.carry-list .warning {
		color: var(--stage-repair);
	}
	.datum-actions {
		display: flex;
		gap: 6px;
	}
	.datum-actions button {
		min-height: 24px;
		padding: 2px 8px;
		border: 1px solid var(--shell-field-line);
		border-radius: 3px;
		background: transparent;
		color: inherit;
		font: inherit;
		font-size: var(--shell-text-control);
		cursor: pointer;
	}
	.datum-actions .apply {
		border-color: var(--shell-ink);
	}
	.datum-actions button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	@media (pointer: coarse) {
		.datum-actions button {
			min-height: 44px;
		}
	}
	.refusal {
		margin: 0;
		color: var(--stage-erase);
		font-size: var(--shell-text-control);
	}
</style>
