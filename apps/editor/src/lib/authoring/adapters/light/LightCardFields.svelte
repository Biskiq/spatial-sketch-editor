<script lang="ts">
	/**
	 * The Light Card (Light & Sky rev 4, §3).
	 *
	 * Four stacked everyday rows — Brightness · Colour · Beam (Spot) or Reach
	 * (Point) · Shadow — each a label and readout over one full-width control,
	 * so nothing in the Card is wider than the Card. Advanced expands in the same
	 * Card, below them, as a registry of groups with one group open at a time.
	 *
	 * Every control writes only on a drag or a key, never on open, focus or Tab:
	 * a drag follows the thumb through the session-only light preview and writes
	 * once on release; a key writes one step; Esc mid-drag restores the stored
	 * value. A stored value outside a track pins a hollow thumb at that end and
	 * reads its true value. The White | Colour switch is a Card-local view and
	 * writes nothing.
	 */
	import type { Snippet } from 'svelte';
	import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import { ShellIcon, stageScene } from '$lib/authoring/stage/stage-adapter-host';
	import { sceneEntityBaseY } from '$lib/authoring/stage/subject-base';
	import { acceptFormCommand } from '../scene/form-card-command';
	import type { SceneLightEntity } from '@portfolio/project-model/scene';
	import { lightKindLabel, radiansToDegrees } from '$lib/authoring/look/light-units';
	import {
		hexToHsv,
		hexToRgb,
		hsvToHex,
		LIGHT_WARMTH_STOPS,
		nearestWarmth,
		warmthColorAt,
		warmthName
	} from '$lib/authoring/look/light-color';
	import {
		brightnessPinnedEnd,
		brightnessTrackValue,
		beamTrackPositions,
		CARD_BRIGHTNESS_MAX,
		CARD_BRIGHTNESS_MIN,
		CARD_BRIGHTNESS_TICKS,
		CARD_REACH_TICKS,
		CARD_WARMTH_TICKS,
		cardBeamText,
		cardBrightnessText,
		cardReachText,
		cardShadowReason,
		cardSummary,
		cardTrackKeyValue,
		intensityForTrack,
		REACH_TRACK,
		reachForTrack,
		reachTrackValue,
		snapBrightnessTrack,
		snapWarmthTrack,
		trackPercent,
		type CardTrackSteps,
		type CardTrackWriter
	} from './light-card-controls';
	import { advancedGroupsFor, type LightAdvancedKind } from './light-advanced';
	import LightAdvancedGroups from './LightAdvancedGroups.svelte';
	import LightBeamScrub from './LightBeamScrub.svelte';
	import LightCardTrack from './LightCardTrack.svelte';
	import LightColourPick from './LightColourPick.svelte';


	let {
		services,
		detailOpen = false,
		footer,
		secondary
	}: {
		services: StageAdapterServices;
		detailOpen?: boolean;
		footer?: Snippet<[string?]>;
		secondary?: Snippet<[Snippet?]>;
		more?: Snippet<[Snippet?]>;
	} = $props();

	type Light = SceneLightEntity;
	type Update = Record<string, unknown>;

	function selectedLight(): Light | null {
		const primary = services.stage.selectionState().primary;
		if (primary?.domain !== 'scene' || primary.subject.kind !== 'entity') return null;
		const entity = stageScene(services.stage.snapshot()).entities.find(
			(candidate) => candidate.id === primary.subject.id
		);
		return entity?.kind === 'light' ? entity : null;
	}

	let light = $state.raw<Light | null>(null);
	let previewLight = $state.raw<Light | null>(null);
	let message = $state('');
	let busy = $state(false);
	/** Card-local view state: never stored, forgotten when another light is shown. */
	let colourView = $state<'white' | 'colour' | null>(null);
	let viewHue = $state<number | null>(null);
	let dialOpen = $state(false);
	let shownId: string | null = null;

	// ML6b: readouts measure from the accepted Light's own Level, never the
	// working datum; a preview never re-bases its own readout.
	const datum = $derived(
		light === null ? Number.NaN : sceneEntityBaseY(services.stage.snapshot().domain, light.position)
	);
	const shown = $derived.by(() => previewLight ?? light);
	const kind = $derived<LightAdvancedKind | null>(light?.light ?? null);
	const groups = $derived(kind === null ? [] : advancedGroupsFor(kind));
	const shadowReason = $derived(shown === null ? null : cardShadowReason(shown));

	$effect(() => {
		void services.stage.selectionState().primary;
		sync();
	});

	function rangeOf(value: Light): number | undefined {
		return 'range' in value ? value.range : undefined;
	}

	function halfDegrees(value: Light): number {
		return value.light === 'spot' ? radiansToDegrees(value.angle) : 0;
	}

	function penumbraOf(value: Light): number {
		return value.light === 'spot' ? (value.penumbra ?? 0) : 0;
	}

	function sync(): void {
		const next = selectedLight();
		light = next;
		previewLight = null;
		if (next?.id !== shownId) {
			shownId = next?.id ?? null;
			// The view opens on White exactly when the stored colour is on the ramp,
			// then stays put while this light is shown, whatever a write lands on.
			colourView = next === null ? null : nearestWarmth(next.color).exact ? 'white' : 'colour';
			viewHue = null;
			dialOpen = false;
		}
	}

	async function commit(update: Update): Promise<boolean> {
		const current = light;
		if (current === null || busy) return false;
		busy = true;
		message = '';
		try {
			const outcome = await acceptFormCommand(
				services,
				services.stage.snapshot(),
				current.id,
				'update-light',
				{ entityId: current.id, ...update }
			);
			if (outcome.kind === 'refused') {
				message = outcome.message;
				return false;
			}
			sync();
			return true;
		} finally {
			busy = false;
		}
	}

	/** Publish the proposed light for this frame; nothing is written. */
	function preview(update: Update | null): void {
		const current = light;
		const target = services.stage.lightPreview?.() ?? null;
		if (update === null) {
			previewLight = null;
			if (current !== null) target?.clearOverride(current.id);
			target?.flush();
			return;
		}
		if (current === null) return;
		const next = { ...(previewLight ?? current), ...update } as Record<string, unknown>;
		for (const key of Object.keys(update)) if (update[key] === null) delete next[key];
		previewLight = next as Light;
		target?.setOverride(current.id, previewLight);
	}

	async function commitPreview(update: Update): Promise<void> {
		const accepted = await commit(update);
		const current = light;
		const target = services.stage.lightPreview?.() ?? null;
		previewLight = null;
		if (current !== null) target?.clearOverride(current.id);
		target?.flush();
		if (!accepted) sync();
	}

	/* ----- One drag on a native track: Alt skips detents, Esc restores ----- */

	let skipDetents = false;
	let dragCancelled = false;

	function trackDown(event: PointerEvent): void {
		skipDetents = event.altKey;
		dragCancelled = false;
	}

	function trackInput(update: Update): void {
		if (dragCancelled) return;
		preview(update);
	}

	function trackChange(update: Update): void {
		if (dragCancelled) {
			dragCancelled = false;
			return;
		}
		void commitPreview(update);
	}

	/** Arrow keys step (Shift for a big step), Home/End jump; each key is one write. */
	function trackKey(event: KeyboardEvent, current: number, steps: CardTrackSteps, write: (value: number) => Update): void {
		if (event.key === 'Escape') {
			if (previewLight === null) return;
			event.preventDefault();
			event.stopPropagation();
			dragCancelled = true;
			preview(null);
			return;
		}
		const next = cardTrackKeyValue(event.key, event.shiftKey, current, steps);
		if (next === null) return;
		event.preventDefault();
		void commitPreview(write(next));
	}

	const writer: CardTrackWriter = {
		skipDetents: () => skipDetents,
		down: trackDown,
		input: trackInput,
		change: trackChange,
		key: trackKey,
		preview,
		commit: (update) => void commitPreview(update)
	};

	/* ----- Brightness ----- */

	const brightnessValue = $derived(shown === null ? null : brightnessTrackValue(shown.intensity));
	const brightnessPinned = $derived(brightnessValue === null);
	const brightnessThumb = $derived(
		shown === null ? 0 : (brightnessValue ?? brightnessPinnedEnd(shown.intensity))
	);

	function brightnessUpdate(raw: number): Update {
		return { intensity: intensityForTrack(snapBrightnessTrack(raw, skipDetents)) };
	}

	/* ----- Colour ----- */

	const mode = $derived<'white' | 'colour'>(colourView ?? 'white');
	const warmth = $derived(shown === null ? { w: 0, exact: false } : nearestWarmth(shown.color));
	const hsv = $derived(shown === null ? { hue: 0, saturation: 0, value: 1 } : hexToHsv(shown.color));
	const hue = $derived(hsv.saturation > 0.001 ? hsv.hue : (viewHue ?? 0));
	const amount = $derived(hsv.saturation);
	const colourLive = $derived(shown !== null && sameColour(hsvToHex(hue, amount), shown.color));
	const rampTrack = `linear-gradient(90deg, ${LIGHT_WARMTH_STOPS.map(
		(stop) => `${stop.color} ${trackPercent(stop.w, -100, 100)}`
	).join(', ')})`;

	function sameColour(left: string, right: string): boolean {
		const a = hexToRgb(left);
		const b = hexToRgb(right);
		if (a === null || b === null) return false;
		return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b)) <= 1.5;
	}

	function colourReadout(): string {
		if (mode === 'white') return warmth.exact ? warmthName(warmth.w) : 'Colour kept';
		return colourLive ? `${Math.round(hue)}° · ${Math.round(amount * 100)}%` : 'White kept';
	}

	function showView(next: 'white' | 'colour'): void {
		colourView = next;
		if (next === 'white') dialOpen = false;
	}

	function toggleDial(): void {
		colourView = 'colour';
		dialOpen = !dialOpen;
	}

	/* ----- Beam (Spot) ----- */

	const beamPinned = $derived(
		shown?.light === 'spot' ? beamTrackPositions(halfDegrees(shown), penumbraOf(shown)).pinned : false
	);

	/* ----- Reach (Point) ----- */

	const reach = $derived(shown === null ? null : reachTrackValue(rangeOf(shown)));

	function reachUpdate(raw: number): Update {
		return { range: reachForTrack(raw) };
	}

	/* ----- Foot ----- */

	const summary = $derived.by(() => {
		if (shown === null) return '';
		return shown.light === 'spot'
			? cardSummary({ light: 'spot', angleDegrees: halfDegrees(shown), intensity: shown.intensity, castShadow: shown.castShadow })
			: cardSummary({ light: 'point', range: rangeOf(shown), intensity: shown.intensity });
	});
</script>

{#if light !== null && shown !== null}
	{@const id = `light-${light.id}`}
	<div class="light-fields" data-light-fields>
		<div class="kind-line">
			<p class="kind"><ShellIcon name="light" size={15} />{lightKindLabel(light.light)}</p>
			<button
				type="button"
				class="swatch-button"
				data-field="colour-swatch"
				aria-label={`Light colour ${shown.color}: open the colour dial`}
				aria-expanded={dialOpen}
				onclick={toggleDial}
			><span class="swatch-face" style:background={shown.color}></span></button>
		</div>

		<div class="cr" class:pinned={brightnessPinned} data-row="brightness">
			<div class="cr-top">
				<label for={`${id}-brightness`}><ShellIcon name="lightBrightness" size={15} />Brightness</label>
				<span class="rv" class:out={brightnessPinned} data-field="brightness-readout">{cardBrightnessText(shown.intensity)}</span>
			</div>
			<div class="cr-ctl">
				<LightCardTrack
					id={`${id}-brightness`}
					field="brightness"
					min={CARD_BRIGHTNESS_MIN}
					max={CARD_BRIGHTNESS_MAX}
					step={0.01}
					value={brightnessThumb}
					valueText={cardBrightnessText(shown.intensity)}
					ticks={CARD_BRIGHTNESS_TICKS}
					pinned={brightnessPinned}
					onDown={trackDown}
					onInput={(value) => trackInput(brightnessUpdate(value))}
					onChange={(value) => trackChange(brightnessUpdate(value))}
					onKey={(event) =>
						trackKey(event, brightnessThumb, { step: 0.25, big: 1, min: CARD_BRIGHTNESS_MIN, max: CARD_BRIGHTNESS_MAX }, (value) => ({
							intensity: intensityForTrack(Math.round(value * 4) / 4)
						}))}
					onReset={() => void commitPreview({ intensity: intensityForTrack(0) })}
				/>
			</div>
		</div>

		<div class="cr" class:pinned={mode === 'white' ? !warmth.exact : !colourLive} data-row="colour">
			<div class="cr-top">
				<div class="mseg" role="group" aria-label="Light colour view">
					<button type="button" data-field="colour-view-white" aria-pressed={mode === 'white'} onclick={() => showView('white')}>
						<ShellIcon name="sun" size={13} />White
					</button>
					<button type="button" data-field="colour-view-colour" aria-pressed={mode === 'colour'} onclick={() => showView('colour')}>
						<ShellIcon name="lightColour" size={13} />Colour
					</button>
				</div>
				<span
					class="rv"
					class:out={mode === 'white' ? !warmth.exact : !colourLive}
					data-field="colour-readout"
					title={(mode === 'white' ? warmth.exact : colourLive) ? undefined : 'The stored colour is unchanged until you drag or press a key'}
				>{colourReadout()}</span>
			</div>
			{#if mode === 'white'}
				<div class="cr-ctl">
					<LightCardTrack
						field="warmth"
						min={-100}
						max={100}
						step={1}
						value={warmth.w}
						track={rampTrack}
						label="Warmth"
						valueText={warmthName(warmth.w)}
						ticks={CARD_WARMTH_TICKS}
						pinned={!warmth.exact}
						onDown={trackDown}
						onInput={(value) => trackInput({ color: warmthColorAt(snapWarmthTrack(value, skipDetents)) })}
						onChange={(value) => trackChange({ color: warmthColorAt(snapWarmthTrack(value, skipDetents)) })}
						onKey={(event) => trackKey(event, warmth.w, { step: 5, big: 25, min: -100, max: 100 }, (w) => ({ color: warmthColorAt(w) }))}
						onReset={() => void commitPreview({ color: warmthColorAt(0) })}
					/>
				</div>
			{:else}
				<LightColourPick color={shown.color} {hue} {amount} live={colourLive} {dialOpen} bind:viewHue {writer} onToggleDial={toggleDial} />
			{/if}
		</div>

		{#if light.light === 'spot' && shown.light === 'spot'}
			<div class="cr" class:pinned={beamPinned} data-row="beam">
				<div class="cr-top">
					<span class="row-label" id={`${id}-beam-label`}><ShellIcon name="lightShape" size={15} />Beam</span>
					<span class="rv" data-field="beam-readout">{cardBeamText(halfDegrees(shown), penumbraOf(shown))}</span>
				</div>
				<LightBeamScrub labelId={`${id}-beam-label`} stored={light} {shown} {writer} />
			</div>
		{/if}

		{#if light.light === 'point' && reach !== null}
			<div class="cr" class:pinned={reach.pinned} data-row="reach">
				<div class="cr-top">
					<label for={`${id}-reach`}><ShellIcon name="lightPosition" size={15} />Reach</label>
					<span class="rv" class:out={reach.pinned} data-field="reach-readout">{cardReachText(rangeOf(shown))}</span>
				</div>
				<div class="cr-ctl">
					<LightCardTrack
						id={`${id}-reach`}
						field="reach"
						min={REACH_TRACK.min}
						max={REACH_TRACK.infinity}
						step={0.005}
						value={reach.value}
						valueText={cardReachText(rangeOf(shown))}
						ticks={CARD_REACH_TICKS}
						pinned={reach.pinned}
						onDown={trackDown}
						onInput={(value) => trackInput(reachUpdate(value))}
						onChange={(value) => trackChange(reachUpdate(value))}
						onKey={(event) =>
							trackKey(event, reach.value, { step: 0.1, big: 0.5, min: REACH_TRACK.min, max: REACH_TRACK.infinity }, reachUpdate)}
						onReset={() => void commitPreview({ range: null })}
					/>
				</div>
			</div>
		{/if}

		<div class="cr" data-row="shadow">
			<div class="cr-top">
				<span class="row-label" id={`${id}-shadow-label`}><ShellIcon name="lightShadows" size={15} />Shadow</span>
				<button
					type="button"
					class="switch"
					role="switch"
					data-field="shadow"
					aria-checked={light.castShadow}
					aria-labelledby={`${id}-shadow-label`}
					onclick={() => void commit({ castShadow: !light!.castShadow })}
				></button>
			</div>
			{#if shadowReason !== null}
				<p class="refusal" role="status" data-field="shadow-reason">{shadowReason}</p>
			{/if}
		</div>

		{#if message !== ''}<p class="refusal" role="status">{message}</p>{/if}

		{#if kind !== null}
			<LightAdvancedGroups
				{light}
				{shown}
				{kind}
				{groups}
				{datum}
				open={detailOpen}
				onPreview={preview}
				onCommitPreview={commitPreview}
				onSync={sync}
			/>
		{/if}

		{#if footer}{@render footer(detailOpen ? undefined : summary)}{/if}
		{#if secondary}{@render secondary()}{/if}
	</div>
{/if}

<style>
	.light-fields {
		display: grid;
		min-width: 0;
	}
	.kind-line {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 0 12px 6px;
	}
	.kind {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		color: var(--shell-ink-2);
		font: 10.5px var(--shell-mono);
	}
	.swatch-button {
		display: grid;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		border: 0;
		cursor: pointer;
		padding: 0;
		background: transparent;
	}
	.swatch-face {
		width: 22px;
		height: 22px;
		border-radius: 50%;
		border: 1px solid rgb(18 38 29 / 0.28);
	}
	.swatch-button:focus-visible,
	.mseg button:focus-visible,
	.switch:focus-visible {
		outline: var(--shell-focus-ring);
		outline-offset: 2px;
	}
	/* Rows align with the Card head's 12 px inset; hairlines stay full width. */
	.cr {
		padding: 8px 12px 9px;
		border-top: 1px solid var(--shell-hairline);
		min-width: 0;
	}
	.cr-top {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 20px;
		min-width: 0;
	}
	.cr-top label,
	.row-label {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--shell-ink-2);
		font-size: 12px;
	}
	.rv {
		margin-left: auto;
		font: 11.5px var(--shell-mono);
		color: var(--shell-ink);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}
	.rv.out {
		color: var(--shell-leaf);
	}
	.cr-ctl {
		position: relative;
		margin-top: 3px;
	}

	.mseg {
		display: inline-flex;
		padding: 2px;
		border-radius: 999px;
		background: var(--shell-surface);
		box-shadow: inset 0 0 0 1px var(--shell-hairline-strong);
	}
	.mseg button {
		all: unset;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		cursor: pointer;
		font-size: 12px;
		padding: 1px 9px 1px 7px;
		border-radius: 999px;
		color: var(--shell-ink-2);
		line-height: 18px;
	}
	.mseg button[aria-pressed='true'] {
		background: var(--shell-forest);
		color: var(--shell-white);
	}

	.switch {
		all: unset;
		box-sizing: border-box;
		position: relative;
		display: inline-block;
		width: 36px;
		height: 20px;
		margin-left: auto;
		border-radius: 999px;
		background: var(--shell-surface-sunken);
		box-shadow: inset 0 0 0 1px rgb(18 38 29 / 0.18);
		cursor: pointer;
	}
	.switch::after {
		content: '';
		position: absolute;
		top: 2px;
		left: 2px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--shell-white);
		box-shadow: 0 1px 2px rgb(18 38 29 / 0.35);
		transition: transform 0.15s;
	}
	.switch[aria-checked='true'] {
		background: var(--shell-forest);
	}
	.switch[aria-checked='true']::after {
		transform: translateX(16px);
	}
	.refusal {
		color: var(--shell-caution);
		font-size: 11px;
		margin: 0 0 6px;
	}
	@media (pointer: coarse) {
		.swatch-button { width: var(--shell-touch-target); height: var(--shell-touch-target); }
		.mseg button {
			min-width: var(--shell-touch-target);
			min-height: var(--shell-touch-target);
		}
		.switch {
			width: var(--shell-touch-target);
			height: var(--shell-touch-target);
			background: transparent;
			box-shadow: none;
		}
		.switch::before {
			content: '';
			position: absolute;
			inset: 12px 4px;
			border-radius: 999px;
			background: var(--shell-surface-sunken);
			box-shadow: inset 0 0 0 1px rgb(18 38 29 / 0.18);
		}
		.switch::after { top: 14px; left: 6px; }
		.switch[aria-checked='true'] { background: transparent; }
		.switch[aria-checked='true']::before { background: var(--shell-forest); }
	}
</style>
