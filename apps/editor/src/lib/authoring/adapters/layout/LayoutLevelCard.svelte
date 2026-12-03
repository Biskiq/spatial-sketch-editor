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
		previewLevelDatum,
		levelEntityNames,
		type LevelCarryDisclosure,
		type LevelDatumPreview,
	} from './level-card';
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

	/** The live elevation field: typed text, its preview and a refusal. */
	let draft = $state<string | null>(null);
	let refusal = $state<string | null>(null);
	let busy = $state(false);
	/** The creator's carry choice; on by default once a root qualifies. */
	let carry = $state(true);
	/** The preview the disclosure prints; null while the field shows the datum. */
	let disclosure = $state<LevelCarryDisclosure | null>(null);
	let expanded = $state(false);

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
		if (current === null) return;
		draft = formatLevelElevation(current.elevation).replace(' m', '');
		refusal = null;
		disclosure = null;
		expanded = false;
		carry = true;
	}

	function discard(): void {
		draft = null;
		refusal = null;
		disclosure = null;
		expanded = false;
	}

	function preview(text: string): void {
		const current = level;
		if (current === null) return;
		const parsed = Number(text.trim().replace(/m$/i, ''));
		if (!Number.isFinite(parsed)) {
			refusal = 'Enter a decimal number of meters.';
			disclosure = null;
			return;
		}
		const snapshot = services.stage.snapshot();
		const document = stageLayout(snapshot);
		const scene = stageScene(snapshot);
		const planned: LevelDatumPreview = previewLevelDatum({
			document,
			geometry: snapshot.domain.geometry,
			scene,
			levelId: current.levelId,
			elevation: parsed
		});
		if (planned.kind === 'refused') {
			refusal = planned.message;
			disclosure = null;
			return;
		}
		refusal = null;
		const names = levelEntityNames(scene);
		const regionName = (id: string) =>
			document.regions.find((region) => region.id === id)?.name ?? 'a surface';
		const roomName = (id: string) =>
			document.rooms.find((room) => room.id === id)?.name ?? 'a room';
		disclosure = levelCarryDisclosure(planned.movement, names, regionName, roomName);
	}

	async function commit(): Promise<void> {
		const current = level;
		const text = draft;
		if (current === null || text === null || busy) return;
		const parsed = Number(text.trim().replace(/m$/i, ''));
		if (!Number.isFinite(parsed)) {
			refusal = 'Enter a decimal number of meters.';
			return;
		}
		if (Math.abs(parsed - current.elevation) < 1e-9) {
			discard();
			return;
		}
		busy = true;
		try {
			const outcome = await services.authoring.accept(
				levelElevationIntent(services, {
					levelId: current.levelId,
					elevation: parsed,
					carry
				})
			);
			if (outcome.kind === 'refused') {
				refusal = outcome.message;
				return;
			}
			discard();
			services.stage.notifySurfaceChange();
		} finally {
			busy = false;
		}
	}
</script>

{#if level !== null}
	<div class="level-card" data-layout-level-card>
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
					onblur={() => {
						if (!busy) discard();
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
				{#if (disclosure.line.length > 0 && level.elevation !== Number.parseFloat(draft ?? ''))}
					<label class="carry-toggle">
						<input
							type="checkbox"
							checked={carry}
							data-layout-level-carry-toggle
							onchange={(event) => (carry = event.currentTarget.checked)}
						/>
						<span>Carry what rests on it</span>
					</label>
				{/if}
				<button
					type="button"
					class="disclosure"
					aria-expanded={expanded}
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
	.refusal {
		margin: 0;
		color: var(--stage-erase);
		font-size: var(--shell-text-control);
	}
</style>
