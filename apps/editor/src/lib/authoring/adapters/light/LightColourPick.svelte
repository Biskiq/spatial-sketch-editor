<script lang="ts">
	/**
	 * The Colour view of the Light Card's Colour row (rev 4 §3): a wheel button
	 * that opens the radial dial under the row, and Hue and Amount tracks. The
	 * hue a white light would take is Card-local (`viewHue`) and never stored.
	 */
	import { hsvToHex } from '$lib/authoring/look/light-color';
	import type { CardTrackWriter } from './light-card-controls';
	import LightCardTrack from './LightCardTrack.svelte';
	import LightColourDial from './LightColourDial.svelte';

	let {
		color,
		hue,
		amount,
		live,
		dialOpen,
		viewHue = $bindable(),
		writer,
		onToggleDial
	}: {
		color: string;
		hue: number;
		amount: number;
		live: boolean;
		dialOpen: boolean;
		viewHue: number | null;
		writer: CardTrackWriter;
		onToggleDial: () => void;
	} = $props();

	const hueTrack = `linear-gradient(90deg, ${[0, 60, 120, 180, 240, 300, 360]
		.map((value) => hsvToHex(value, 1))
		.join(', ')})`;
	const amountTrack = $derived(`linear-gradient(90deg, #ffffff, ${hsvToHex(hue, 1)})`);
</script>

<div class="cpick">
	<button
		type="button"
		class="wbtn"
		data-field="colour-wheel"
		aria-label="Open the colour dial"
		aria-expanded={dialOpen}
		onclick={onToggleDial}
	>
		<span class="wheel" class:hollow={!live}>
			<i
				style:left={`${50 + Math.sin((hue * Math.PI) / 180) * amount * 42}%`}
				style:top={`${50 - Math.cos((hue * Math.PI) / 180) * amount * 42}%`}
				style:background={live ? color : 'var(--shell-white)'}
			></i>
		</span>
	</button>
	<div class="tracks">
		<LightCardTrack
			field="hue"
			min={0}
			max={360}
			step={1}
			value={Math.round(hue)}
			track={hueTrack}
			label="Hue"
			valueText={`${Math.round(hue)} degrees`}
			pinned={!live}
			compact
			onDown={writer.down}
			onInput={(value) => {
				viewHue = value;
				writer.input({ color: hsvToHex(value, amount) });
			}}
			onChange={(value) => writer.change({ color: hsvToHex(value, amount) })}
			onKey={(event) =>
				writer.key(event, Math.round(hue), { step: 5, big: 15, min: 0, max: 360 }, (value) => {
					viewHue = value;
					return { color: hsvToHex(value, amount) };
				})}
		/>
		<LightCardTrack
			field="colour-amount"
			min={0}
			max={100}
			step={1}
			value={Math.round(amount * 100)}
			track={amountTrack}
			label="Colour amount"
			valueText={`${Math.round(amount * 100)} percent`}
			pinned={!live}
			compact
			onDown={(event) => {
				viewHue = hue;
				writer.down(event);
			}}
			onInput={(value) => writer.input({ color: hsvToHex(hue, value / 100) })}
			onChange={(value) => writer.change({ color: hsvToHex(hue, value / 100) })}
			onKey={(event) =>
				writer.key(event, Math.round(amount * 100), { step: 5, big: 20, min: 0, max: 100 }, (value) => {
					viewHue = hue;
					return { color: hsvToHex(hue, value / 100) };
				})}
		/>
	</div>
</div>
{#if dialOpen}
	<div class="dial-wrap" data-field="colour-dial">
		<LightColourDial
			{color}
			onPreview={(next) => writer.preview(next === null ? null : { color: next })}
			onCommit={(next) => writer.commit({ color: next })}
		/>
	</div>
{/if}

<style>
	.cpick {
		display: grid;
		grid-template-columns: 44px minmax(0, 1fr);
		gap: 8px;
		align-items: center;
		margin-top: 3px;
	}
	.tracks {
		display: grid;
		min-width: 0;
	}
	.wbtn {
		all: unset;
		box-sizing: border-box;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		cursor: pointer;
		display: grid;
		place-items: center;
	}
	.wbtn:focus-visible {
		outline: var(--shell-focus-ring);
		outline-offset: 2px;
	}
	.wbtn[aria-expanded='true'] {
		box-shadow: 0 0 0 2px var(--shell-white), 0 0 0 4px var(--shell-forest);
	}
	.wheel {
		position: relative;
		width: 40px;
		height: 40px;
		border-radius: 50%;
		background:
			radial-gradient(circle, var(--shell-white) 0 15%, rgb(255 255 255 / 0) 100%),
			conic-gradient(#ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000);
		box-shadow: inset 0 0 0 1px rgb(18 38 29 / 0.28);
	}
	.wheel i {
		position: absolute;
		width: 9px;
		height: 9px;
		border-radius: 50%;
		border: 1.8px solid var(--shell-forest);
		transform: translate(-50%, -50%);
	}
	.wheel.hollow i {
		border-color: var(--shell-leaf);
	}
	.dial-wrap {
		display: grid;
		place-items: center;
		padding-top: 8px;
	}
</style>
