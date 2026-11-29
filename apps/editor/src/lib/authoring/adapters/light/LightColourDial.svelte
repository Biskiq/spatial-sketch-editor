<script lang="ts">
	/**
	 * The light colour dial: hue is the angle, Colour amount the radius (HSV at
	 * full value). A drag previews and writes once on release; Esc mid-drag
	 * restores. Advanced › Colour and the Card's Colour view share it.
	 */
	import { colourAmount, hexToHsv, hsvToHex } from '$lib/authoring/look/light-color';

	let {
		color,
		size = 132,
		onPreview,
		onCommit
	}: {
		color: string;
		size?: number;
		onPreview: (color: string | null) => void;
		onCommit: (color: string) => void;
	} = $props();

	const hsv = $derived(hexToHsv(color));
	let pointerId: number | null = null;
	let active = false;

	function read(event: PointerEvent): string | null {
		const element = event.currentTarget as HTMLElement | null;
		if (element === null) return null;
		const rect = element.getBoundingClientRect();
		const radius = rect.width / 2;
		if (!(radius > 0)) return null;
		const dx = event.clientX - (rect.left + radius);
		const dy = event.clientY - (rect.top + radius);
		const amount = Math.min(1, Math.hypot(dx, dy) / radius);
		const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
		return hsvToHex(hue, amount);
	}

	function down(event: PointerEvent): void {
		event.preventDefault();
		const next = read(event);
		if (next === null) return;
		active = true;
		pointerId = event.pointerId;
		(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
		onPreview(next);
	}

	function move(event: PointerEvent): void {
		if (!active || event.pointerId !== pointerId) return;
		const next = read(event);
		if (next !== null) onPreview(next);
	}

	function up(event: PointerEvent): void {
		if (!active || event.pointerId !== pointerId) return;
		active = false;
		pointerId = null;
		const next = read(event);
		if (next === null) onPreview(null);
		else onCommit(next);
	}

	function cancel(): void {
		if (!active) return;
		active = false;
		pointerId = null;
		onPreview(null);
	}

	function key(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			cancel();
			return;
		}
		const step: Record<string, [number, number]> = {
			ArrowLeft: [-5, 0],
			ArrowRight: [5, 0],
			ArrowUp: [0, 0.05],
			ArrowDown: [0, -0.05]
		};
		const delta = step[event.key];
		if (delta === undefined) return;
		event.preventDefault();
		onCommit(hsvToHex(hsv.hue + delta[0], hsv.saturation + delta[1]));
	}
</script>

<div
	class="dial"
	role="slider"
	tabindex="0"
	style:width={`${size}px`}
	style:height={`${size}px`}
	aria-label="Colour hue and amount"
	aria-valuemin={0}
	aria-valuemax={359}
	aria-valuenow={Math.round(hsv.hue)}
	aria-valuetext={`Hue ${Math.round(hsv.hue)}°, amount ${colourAmount(color)}%`}
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={cancel}
	onkeydown={key}
>
	<span
		class="dial-thumb"
		style:left={`${50 + Math.cos((hsv.hue * Math.PI) / 180) * hsv.saturation * 42}%`}
		style:top={`${50 + Math.sin((hsv.hue * Math.PI) / 180) * hsv.saturation * 42}%`}
	></span>
</div>

<style>
	.dial {
		position: relative;
		flex: none;
		border-radius: 50%;
		background:
			radial-gradient(circle, var(--shell-white) 0%, rgb(255 255 255 / 0) 70%),
			conic-gradient(from 90deg, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000);
		touch-action: none;
		cursor: crosshair;
		outline: 1px solid var(--shell-field-line);
	}
	.dial:focus-visible {
		outline: var(--shell-focus-ring);
		outline-offset: 2px;
	}
	.dial-thumb {
		position: absolute;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		border: 1.5px solid var(--shell-ink);
		background: var(--shell-field);
		transform: translate(-50%, -50%);
		pointer-events: none;
	}
</style>
