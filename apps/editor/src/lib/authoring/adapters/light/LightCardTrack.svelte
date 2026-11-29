<script lang="ts">
	/**
	 * One Light Card track (rev 4 §3): a full-width native range with its named
	 * stops under it. A stored value outside the track pins a hollow thumb.
	 */
	import { trackPercent, type CardTrackTick } from './light-card-controls';

	let {
		id,
		field,
		min,
		max,
		step,
		value,
		valueText,
		label,
		track,
		ticks = [],
		pinned = false,
		compact = false,
		onDown,
		onInput,
		onChange,
		onKey,
		onReset
	}: {
		id?: string;
		field: string;
		min: number;
		max: number;
		step: number;
		value: number;
		valueText: string;
		label?: string;
		track?: string;
		ticks?: readonly CardTrackTick[];
		pinned?: boolean;
		compact?: boolean;
		onDown: (event: PointerEvent) => void;
		onInput: (value: number) => void;
		onChange: (value: number) => void;
		onKey: (event: KeyboardEvent) => void;
		onReset?: () => void;
	} = $props();
</script>

<div class="track" class:pinned class:compact>
	<input
		type="range"
		{id}
		data-field={field}
		{min}
		{max}
		{step}
		{value}
		style:--track={track}
		aria-label={label}
		aria-valuetext={valueText}
		onpointerdown={onDown}
		oninput={(event) => onInput(Number(event.currentTarget.value))}
		onchange={(event) => onChange(Number(event.currentTarget.value))}
		onkeydown={onKey}
		ondblclick={onReset}
	/>
	{#if ticks.length > 0}
		<div class="ticks" aria-hidden="true">
			{#each ticks as tick (tick.label)}
				<span class={tick.align ?? ''} class:major={tick.major === true} style:left={trackPercent(tick.value, min, max)}
					>{tick.label}</span
				>
			{/each}
		</div>
	{/if}
</div>

<style>
	.track {
		position: relative;
		min-width: 0;
	}
	input {
		--track: var(--shell-surface-sunken);
		display: block;
		width: 100%;
		min-width: 0;
		height: 24px;
		margin: 0;
		background: transparent;
		appearance: none;
		-webkit-appearance: none;
		cursor: pointer;
	}
	input:focus-visible {
		outline: var(--shell-focus-ring);
		outline-offset: 2px;
	}
	input::-webkit-slider-runnable-track {
		height: 8px;
		border-radius: 999px;
		background: var(--track);
		box-shadow: inset 0 0 0 1px rgb(18 38 29 / 0.2), inset 0 1px 2px rgb(18 38 29 / 0.18);
	}
	input::-moz-range-track {
		height: 8px;
		border-radius: 999px;
		background: var(--track);
		box-shadow: inset 0 0 0 1px rgb(18 38 29 / 0.2);
	}
	input::-webkit-slider-thumb {
		-webkit-appearance: none;
		appearance: none;
		width: 20px;
		height: 20px;
		margin-top: -6px;
		border-radius: 50%;
		background: radial-gradient(circle, var(--shell-forest) 0 2.4px, var(--shell-white) 3px);
		border: 2px solid var(--shell-forest);
		box-shadow: 0 1px 3px rgb(18 38 29 / 0.35);
	}
	input::-moz-range-thumb {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: radial-gradient(circle, var(--shell-forest) 0 2.4px, var(--shell-white) 3px);
		border: 2px solid var(--shell-forest);
	}
	.pinned input::-webkit-slider-thumb {
		background: var(--shell-white);
		border-color: var(--shell-leaf);
		box-shadow: 0 0 0 3px var(--shell-leaf-tint);
	}
	.pinned input::-moz-range-thumb {
		background: var(--shell-white);
		border-color: var(--shell-leaf);
	}
	.compact input {
		height: 22px;
	}
	.compact input::-webkit-slider-runnable-track {
		height: 6px;
	}
	.compact input::-webkit-slider-thumb {
		width: 16px;
		height: 16px;
		margin-top: -5px;
	}
	.ticks {
		position: relative;
		height: 14px;
		margin: 0 10px;
		font: 10px var(--shell-mono);
		color: var(--shell-ink-2);
	}
	.ticks span {
		position: absolute;
		top: 0;
		transform: translateX(-50%);
		white-space: nowrap;
	}
	.ticks span.major {
		color: var(--shell-ink);
	}
	.ticks span.start {
		transform: none;
	}
	.ticks span.end {
		transform: translateX(-100%);
	}
	@media (pointer: coarse) {
		input,
		.compact input {
			height: 44px;
		}
	}
</style>
