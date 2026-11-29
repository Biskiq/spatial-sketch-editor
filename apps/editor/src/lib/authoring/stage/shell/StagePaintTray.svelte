<script lang="ts">
	/**
	 * The armed Paint tool's tray: one Colours / Materials tray with a
	 * reach control, a swatch row (favourites then recents), the dropper, a
	 * custom colour wheel and an expansion to the full palette or Finishes. It
	 * draws the pick and owns no Finish state (the consequence line is the
	 * Stage view bar's); every command
	 * goes back through the page to the Finish service and the painter.
	 *
	 * A circle is a colour (it keeps relief and sheen); a rounded square is a
	 * material (it replaces the whole Finish). A forest ring marks the pick on the
	 * tray, cobalt on the Stage marks what the next stroke will change. The layout
	 * follows the approved appearance prototype (prototypes/appearance-ux).
	 */
	import type { PaintSwatch, PaintTrayView } from '$lib/authoring/look/finish-authoring.svelte';
	import { PAINT_RADII, paintTileSource, type PaintColour, type PaintRadius } from '$lib/authoring/look/paint-pick';
	import FinishTile from '$lib/authoring/look/FinishTile.svelte';
	import type { FinishTileSource } from '$lib/render/materials/finish-tiles.svelte';
	import type { PaintTrayState, PaintTrayTab } from '$lib/authoring/look/paint-tray-state.svelte';
	import ShellIcon from './ShellIcon.svelte';
	import StagePaintTrayMore from './StagePaintTrayMore.svelte';
	import StagePaintWheel from './StagePaintWheel.svelte';

	let {
		tray,
		view,
		radius,
		onPick,
		onColour,
		onFavourite,
		onDropper,
		onRadius,
		onLibrary,
		palette = null,
		tileSource = () => null
	}: {
		tray: PaintTrayView;
		view: PaintTrayState;
		radius: PaintRadius;
		onPick: (swatch: PaintSwatch) => void;
		onColour: (colour: PaintColour) => void;
		onFavourite: () => void;
		onDropper: () => void;
		onRadius: (radius: PaintRadius) => void;
		onLibrary: () => void;
		/**
		 * Paint › ⌃ › Edit palette: the project palette's own writes, each one
		 * Undo. A slot change reaches every surface that follows it.
		 */
		palette?: {
			readonly slots: readonly { readonly id: string; readonly name: string; readonly color: string; readonly users: number }[];
			readonly room: boolean;
			readonly rename: (slotId: string, name: string) => void;
			readonly setColor: (slotId: string, color: string) => void;
			readonly remove: (slotId: string) => void;
			/** One Undo; resolves to the new slot id when the add is accepted. */
			readonly add: (color: string) => Promise<string | null> | void;
		} | null;
		/** the sample tile’s project-Finish picture source (the route's, shared with the Library shelf). */
		tileSource?: (finishId: string) => FinishTileSource | null;
	} = $props();

	const sourceOf = (swatch: PaintSwatch): FinishTileSource | null =>
		swatch.kind === 'finish' ? paintTileSource(swatch.key, tileSource) : null;

	const tab = $derived<PaintTrayTab>(tray.colourEnabled ? view.tab : 'materials');
	const row = $derived(tab === 'colours' ? tray.colours.row : tray.materials.row);
	const shape = $derived(tab === 'colours' ? 'colour' : 'material');
	const activeInTab = $derived(tray.active !== null && tray.active.kind === (tab === 'colours' ? 'colour' : 'finish'));

	function roving(event: KeyboardEvent): void {
		const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
		if (!keys.includes(event.key)) return;
		const options = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="option"]')];
		const index = options.indexOf(document.activeElement as HTMLButtonElement);
		if (index < 0) return;
		const next =
			event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : Math.min(options.length - 1, Math.max(0, index + (event.key === 'ArrowRight' ? 1 : -1)));
		options[next]?.focus();
		event.preventDefault();
		event.stopPropagation();
	}

	function tabIndex(swatch: PaintSwatch, index: number): number {
		const selected = row.findIndex((entry) => tray.active !== null && entry.key === tray.active.key && entry.kind === tray.active.kind);
		return (selected >= 0 ? selected : 0) === index ? 0 : -1;
	}

	// The pick leads the row only while it is not already one of the row's swatches.
	const leadVisible = $derived(
		activeInTab && tray.active !== null && !row.some((entry) => entry.key === tray.active?.key && entry.kind === tray.active.kind)
	);

	let trayEl = $state<HTMLElement>();
	let wheelTrigger = $state<HTMLButtonElement>();
	let pickerPlace = $state<{ left: number; bottom: number; maxHeight: number } | null>(null);
	const PICKER_WIDTH = 280;

	// A Library shelf left open beside armed Paint (Shift-pick) stacks above the
	// tray, as in the approved prototype: publish the tray's height to the Stage.
	$effect(() => {
		const tray = trayEl;
		const host = tray?.offsetParent;
		if (tray === undefined || !(host instanceof HTMLElement)) return;
		const publish = () => host.style.setProperty('--paint-tray-height', `${tray.offsetHeight}px`);
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
		observer?.observe(tray);
		publish();
		return () => {
			observer?.disconnect();
			host.style.removeProperty('--paint-tray-height');
		};
	});

	/**
	 * *Paint colour* floats above its trigger inside the usable Stage: centred on
	 * *Custom colour*, clamped to the Stage's side gutters, never under the dock.
	 */
	function placePicker(): void {
		const trigger = wheelTrigger;
		const parent = trayEl?.offsetParent;
		if (trigger === undefined || !(parent instanceof HTMLElement)) return;
		const box = parent.getBoundingClientRect();
		const at = trigger.getBoundingClientRect();
		const width = Math.min(PICKER_WIDTH, Math.max(0, box.width - 24));
		const centre = at.left + at.width / 2 - box.left;
		const left = Math.max(12, Math.min(centre - width / 2, box.width - width - 12));
		pickerPlace = {
			left,
			bottom: Math.max(0, box.bottom - at.top + 8),
			maxHeight: Math.max(160, at.top - box.top - 12)
		};
	}

	$effect(() => {
		if (!view.wheelOpen || tab !== 'colours') {
			pickerPlace = null;
			return;
		}
		placePicker();
		const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => placePicker());
		if (trayEl !== undefined) observer?.observe(trayEl);
		const parent = trayEl?.offsetParent;
		if (parent instanceof HTMLElement) observer?.observe(parent);
		window.addEventListener('resize', placePicker);
		return () => {
			observer?.disconnect();
			window.removeEventListener('resize', placePicker);
		};
	});

	function closePicker(): void {
		view.setWheelOpen(false);
		wheelTrigger?.focus();
	}

	const addToPalette = $derived(
		palette === null
			? null
			: async (hex: string): Promise<string | null> => (await palette.add(hex)) ?? null
	);

	const wheelStart = $derived(
		tray.active?.kind === 'colour'
			? tray.active.color
			: tray.colours.palette[0]?.color ?? '#808080'
	);
</script>

{#snippet tile(swatch: PaintSwatch, size: number)}
	<FinishTile source={sourceOf(swatch)} color={swatch.color} imageUri={swatch.imageUri ?? null} {size} />
{/snippet}

<div class="tray" bind:this={trayEl} data-paint-tray aria-label="Paint" data-paint-tab={tab} data-expanded={view.expanded}>
	<div class="head">
		<span class="seg tabs" role="tablist" aria-label="Paint with">
			{#if tray.colourEnabled}
				<button type="button" role="tab" data-paint-tab-button="colours" aria-selected={tab === 'colours'} class:on={tab === 'colours'} onclick={() => view.setTab('colours')}>Colours</button>
			{:else}
				<!-- Colour paint writes through the colour-coat planner. -->
				<button type="button" role="tab" class="future" data-paint-tab-button="colours" aria-selected="false" aria-disabled="true" title="Colour replaces the surface colour and keeps its relief (T) · arrives with colour coats" onclick={(event) => event.preventDefault()}>Colours</button>
			{/if}
			<button type="button" role="tab" title="A material replaces the whole Finish (T)" data-paint-tab-button="materials" aria-selected={tab === 'materials'} class:on={tab === 'materials'} onclick={() => view.setTab('materials')}>Materials</button>
		</span>
		<span class="grow"></span>
		<span class="seg radius" role="group" aria-label="Paint radius">
			<!-- Brush is a decided future radius inside Paint: drawn, inert, with no tool rows until it is built. -->
			<button type="button" class="future" data-paint-radius="brush" aria-disabled="true" title="Brush — paint part of a surface (future)" onclick={(event) => event.preventDefault()}>
				<ShellIcon name="brush" size={14} />
				Brush
			</button>
			{#each PAINT_RADII as option (option.id)}
				<button
					type="button"
					data-paint-radius={option.id}
					aria-pressed={radius === option.id}
					class:on={radius === option.id}
					title={option.hint}
					onclick={() => onRadius(option.id)}
				>
					<ShellIcon name={option.id === 'space' ? 'paintSpace' : 'paintSurface'} size={14} />
					{option.label}
				</button>
			{/each}
		</span>
		<button
			type="button"
			class="ib"
			data-paint-dropper
			aria-pressed={tray.dropper}
			aria-label="Sample"
			title="Sample a surface’s Finish (I) · Alt-click or long-press does it without this button"
			onclick={onDropper}
		>
			<ShellIcon name="dropper" size={18} />
		</button>
	</div>

	<div class="body">
		<span class="strip" role="listbox" aria-label={tab === 'colours' ? 'Colours' : 'Materials'} onkeydown={roving} tabindex="-1">
			{#if leadVisible && tray.active !== null}
				<span class="swatch-button picked {shape}" style={`--swatch: ${tray.active.color}`} data-paint-lead title={`Picked · ${tray.active.label}`} role="img" aria-label={`Picked · ${tray.active.label}`}>
					{#if tray.active.kind === 'finish'}{@render tile(tray.active, 40)}{/if}
				</span>
				<span class="lab">picked</span>
				<span class="sep"></span>
			{/if}
			{#each row as swatch, index (`${swatch.kind}:${swatch.key}`)}
				{@const picked = activeInTab && tray.active?.key === swatch.key}
				{#if !swatch.favourite && index > 0 && row[index - 1]?.favourite}
					<span class="sep"></span>
					<span class="lab">recent</span>
				{:else if !swatch.favourite && index === 0}
					<span class="lab">recent</span>
				{/if}
				<button
					type="button"
					role="option"
					class="swatch-button {shape}"
					class:picked
					style={`--swatch: ${swatch.color}`}
					aria-selected={picked}
					aria-label={`${swatch.label}${swatch.favourite ? ', favourite' : ''}`}
					title={swatch.label}
					tabindex={tabIndex(swatch, index)}
					data-paint-swatch={swatch.key}
					onclick={() => onPick(swatch)}
				>
					{#if swatch.kind === 'finish'}{@render tile(swatch, 40)}{/if}
				</button>
			{/each}
			{#if row.length === 0 && !leadVisible}
				<span class="empty" data-paint-empty>Star colours or materials to keep them here.</span>
			{/if}
			<span class="sep"></span>
			{#if tab === 'colours'}
				<button type="button" class="swatch-button colour dashed" bind:this={wheelTrigger} data-paint-wheel-open aria-haspopup="dialog" aria-expanded={view.wheelOpen} title="Any colour: open Paint colour" aria-label="Custom colour" onclick={() => view.setWheelOpen(!view.wheelOpen)}>
					<ShellIcon name="plus" size={16} />
				</button>
			{:else}
				<button type="button" class="pill" data-paint-library onclick={onLibrary}>
					<ShellIcon name="library" size={15} />
					Browse all
				</button>
			{/if}
			{#if tray.active !== null}
				<button
					type="button"
					class="star"
					class:on={tray.active.favourite}
					data-paint-favourite
					aria-pressed={tray.active.favourite}
					aria-label={tray.active.favourite ? 'Remove from favourites' : 'Add to favourites'}
					title={tray.active.favourite ? 'In favourites: click to remove' : 'Keep the current pick in favourites'}
					onclick={onFavourite}
				>
					<ShellIcon name="star" size={18} />
				</button>
			{/if}
		</span>
		<button
			type="button"
			class="ib"
			data-paint-expand
			aria-expanded={view.expanded}
			aria-label={`${view.expanded ? 'Hide' : 'Show'} ${tab === 'colours' ? 'palette' : 'all materials'}`}
			title={`${view.expanded ? 'Hide' : 'Show'} ${tab === 'colours' ? 'palette' : 'all materials'}`}
			onclick={() => view.toggleExpanded()}
		>
			<ShellIcon name={view.expanded ? 'chevronDown' : 'chevronUp'} size={16} />
		</button>
	</div>

	{#if view.expanded}
		<StagePaintTrayMore {tray} {tab} {palette} {wheelStart} {tile} {onPick} {onColour} {onLibrary} />
	{/if}
</div>

{#if tab === 'colours' && view.wheelOpen}
	<div
		class="picker"
		data-paint-picker
		style:left={pickerPlace === null ? undefined : `${pickerPlace.left}px`}
		style:bottom={pickerPlace === null ? undefined : `${pickerPlace.bottom}px`}
		style:max-height={pickerPlace === null ? undefined : `${pickerPlace.maxHeight}px`}
	>
		<StagePaintWheel
			initial={wheelStart}
			palette={tray.colours.palette}
			room={palette?.room ?? false}
			onAdd={addToPalette}
			onUse={(colour) => {
				onColour(colour);
				closePicker();
			}}
			onClose={closePicker}
		/>
	</div>
{/if}

<style>
	/* Paint colour floats above Custom colour, inside the Stage, over the tray. */
	.picker {
		position: absolute;
		left: calc(12px + var(--index-cover, 0px));
		bottom: calc(var(--lower-column-height, 0px) + 96px);
		z-index: 52; /* above a Library shelf left open beside Paint */
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
	}
	/* A light instrument above the dock, the dock's own width: the approved
	   appearance prototype's tray. Swatch rings and the pill controls are its. */
	.tray {
		/* Centred over the dock: the same inset the lower column keeps from the index.
		   It floats 8px clear of the dock, as in the prototype: the lower column sits
		   10px off the stage edge, so 10px + its height + 8px. */
		position: absolute;
		inset-inline: calc(12px + var(--index-cover, 0px)) 12px;
		bottom: calc(var(--lower-column-height, 0px) + 18px);
		z-index: 13;
		box-sizing: border-box;
		display: flex;
		width: min(41rem, 100%);
		max-height: calc(100% - var(--lower-column-height, 0px) - 4rem);
		flex-direction: column;
		margin-inline: auto;
		padding: 8px 10px 10px;
		overflow: auto;
		border: 1px solid var(--shell-hairline);
		border-radius: var(--shell-instrument-radius);
		background: var(--shell-white);
		color: var(--shell-forest);
		box-shadow: 0 8px 24px rgb(18 38 29 / 16%);
		font-family: var(--shell-sans);
		font-size: var(--shell-text-control);
	}
	.head,
	.body {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.body {
		margin-top: 8px;
	}
	.seg {
		display: inline-flex;
		flex: none;
		gap: 2px;
		padding: 2px;
		border: 1px solid var(--shell-hairline);
		border-radius: 16px;
		background: var(--shell-white);
		box-shadow: 0 1px 2px rgb(18 38 29 / 6%);
	}
	.seg button {
		display: inline-flex;
		min-height: 0;
		align-items: center;
		gap: 4px;
		padding: 4px 12px;
		border: 0;
		border-radius: 999px;
		background: transparent;
		color: var(--shell-forest);
		font: inherit;
		font-size: 12.5px;
		line-height: 1.4;
		cursor: pointer;
	}
	.seg button:hover {
		background: var(--shell-leaf-tint);
	}
	.seg button.future,
	.seg button.future:hover {
		border: 1px dashed var(--shell-hairline-strong);
		background: transparent;
		color: var(--shell-ink-3);
		cursor: default;
	}
	.seg button.on,
	.seg button[aria-pressed='true'] {
		background: var(--shell-forest);
		color: var(--shell-white);
		box-shadow: 0 1px 3px rgb(18 38 29 / 30%);
	}
	.grow {
		flex: 1;
	}
	.strip {
		display: flex;
		min-width: 0;
		flex: 1;
		align-items: center;
		gap: 8px;
		padding: 4px 2px 6px 7px;
		overflow-x: auto;
		overflow-y: visible;
		scroll-padding-left: 7px;
		scrollbar-width: thin;
	}
	.sep {
		width: 1px;
		height: 30px;
		flex: none;
		margin: 0 2px;
		background: var(--shell-hairline);
	}
	.lab {
		flex: none;
		color: var(--shell-ink-3);
		font-family: var(--shell-mono);
		font-size: 9.5px;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		transform: rotate(180deg);
		writing-mode: vertical-rl;
	}
	.empty {
		flex: none;
		color: var(--shell-ink-3);
		font: 400 var(--shell-text-control)/1.3 var(--shell-sans);
		white-space: nowrap;
	}
	.swatch-button {
		position: relative;
		display: block;
		width: 40px;
		height: 40px;
		min-height: 0;
		flex: none;
		padding: 0;
		border: 0;
		background: var(--swatch);
		box-shadow: inset 0 0 0 1px rgb(18 38 29 / 16%);
		cursor: pointer;
		transition:
			box-shadow 0.12s,
			transform 0.12s;
	}
	/* The picture fills the swatch and takes its shape; the ring stays the button's. */
	.swatch-button :global(.finish-tile) {
		width: 100%;
		height: 100%;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1px rgb(18 38 29 / 16%);
		pointer-events: none;
	}
	.swatch-button.colour {
		border-radius: 50%;
	}
	.swatch-button.material {
		border-radius: 22%;
	}
	.swatch-button.small {
		width: 34px;
		height: 34px;
	}
	.swatch-button:hover {
		box-shadow:
			inset 0 0 0 1px rgb(18 38 29 / 16%),
			0 0 0 2px var(--shell-white),
			0 0 0 3.5px var(--shell-leaf);
	}
	.swatch-button.picked,
	.swatch-button[aria-selected='true'] {
		box-shadow:
			inset 0 0 0 1px rgb(18 38 29 / 16%),
			0 0 0 2px var(--shell-white),
			0 0 0 4px var(--shell-forest);
	}
	.swatch-button.dashed {
		display: grid;
		place-items: center;
		border: 1.5px dashed var(--shell-ink-3);
		background: transparent;
		box-shadow: none;
		color: var(--shell-ink-2);
	}
	.swatch-button:focus-visible,
	button:focus-visible {
		outline: 2px solid var(--shell-leaf);
		outline-offset: 4px;
	}
	span.swatch-button {
		cursor: default;
	}
	.ib,
	.star {
		display: grid;
		width: 32px;
		height: 32px;
		min-height: 0;
		flex: none;
		padding: 0;
		place-items: center;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--shell-forest);
		cursor: pointer;
	}
	.ib:hover {
		background: var(--shell-leaf-tint);
	}
	.ib[aria-pressed='true'] {
		background: var(--shell-forest);
		color: var(--shell-white);
	}
	.ib[aria-expanded='true'] {
		background: var(--shell-leaf-tint);
	}
	.star {
		width: 30px;
		height: 30px;
		color: var(--shell-ink-3);
	}
	.star :global(svg) {
		fill: none;
	}
	.star:hover {
		background: var(--shell-index);
		color: var(--shell-gold-ink);
	}
	.star.on {
		color: var(--shell-gold);
	}
	.star.on :global(svg) {
		fill: var(--shell-gold);
		stroke: var(--shell-gold-ink);
	}
	.pill {
		display: inline-flex;
		min-height: 0;
		flex: none;
		align-items: center;
		gap: 6px;
		padding: 3px 9px;
		border: 1px solid var(--shell-hairline);
		border-radius: 999px;
		background: var(--shell-white);
		color: var(--shell-forest);
		font: inherit;
		font-size: var(--shell-text-utility);
		white-space: nowrap;
		cursor: pointer;
	}
	.pill:hover {
		border-color: var(--shell-leaf);
		background: var(--shell-leaf-tint);
	}
	/* D1, as on the Library shelf: the chip sits beside the picture, never over it. */
	@media (max-width: 700px) {
		.head {
			flex-wrap: wrap;
		}
	}
	@media (pointer: coarse) {
		.tray {
			width: min(46rem, 100%);
		}
		.swatch-button {
			width: var(--shell-touch-target);
			height: var(--shell-touch-target);
		}
		.ib,
		.star {
			width: var(--shell-touch-target);
			height: var(--shell-touch-target);
		}
		.seg button,
		.pill {
			min-height: 40px;
		}
	}
</style>
