<script lang="ts">
	/**
	 * The Beam row's joint scrub (Light & Sky rev 4 §3): the true-angle diagram
	 * over one centred track whose outer thumbs set the width and whose inner
	 * notches set the soft edge. The upper band drags Beam and the lower band
	 * Soft unless a thumb is hit; Alt skips detents, Esc restores, a double click
	 * on a thumb resets it.
	 */
	import { degreesToRadians, radiansToDegrees } from '$lib/authoring/look/light-units';
	import type { SceneLightEntity } from '@portfolio/project-model/scene';
	import {
		BEAM_TRACK_HALF_DEGREES,
		beamTrackPositions,
		beamWidthForTrack,
		penumbraForTrack,
		type CardTrackWriter
	} from './light-card-controls';
	import { beamDiagram } from './light-beam-diagram';

	type Spot = Extract<SceneLightEntity, { light: 'spot' }>;
	type Which = 'beam' | 'soft';

	let {
		labelId,
		stored,
		shown,
		writer
	}: { labelId: string; stored: Spot; shown: Spot; writer: CardTrackWriter } = $props();

	const half = (value: Spot): number => radiansToDegrees(value.angle);
	const soft = (value: Spot): number => value.penumbra ?? 0;

	const beam = $derived(beamTrackPositions(half(shown), soft(shown)));
	const diagram = $derived(beamDiagram(half(shown), soft(shown)));
	let hot = $state<Which | null>(null);
	let pointer: number | null = null;
	let control = $state<HTMLElement | null>(null);
	let beamThumb = $state<HTMLElement | null>(null);
	let softThumb = $state<HTMLElement | null>(null);

	function distance(event: PointerEvent): number {
		const rect = control!.getBoundingClientRect();
		const reach = rect.width / 2 - 10;
		return reach > 0 ? Math.abs(event.clientX - rect.left - rect.width / 2) / reach : 0;
	}

	function update(which: Which, at: number, skip: boolean): Record<string, unknown> {
		if (which === 'beam') return { angle: degreesToRadians(beamWidthForTrack(at, skip) / 2) };
		return { penumbra: penumbraForTrack(at, half(shown), skip) };
	}

	function down(event: PointerEvent): void {
		if (control === null) return;
		event.preventDefault();
		const rect = control.getBoundingClientRect();
		const hit = (event.target as HTMLElement).closest<HTMLElement>('[data-beam-thumb]');
		const which = (hit?.dataset.beamThumb as Which | undefined) ?? (event.clientY - rect.top < 23 ? 'beam' : 'soft');
		hot = which;
		pointer = event.pointerId;
		control.setPointerCapture?.(event.pointerId);
		(which === 'beam' ? beamThumb : softThumb)?.focus({ preventScroll: true });
		writer.preview(update(which, distance(event), event.altKey));
	}

	function move(event: PointerEvent): void {
		if (hot === null || event.pointerId !== pointer) return;
		writer.preview(update(hot, distance(event), event.altKey));
	}

	function up(event: PointerEvent): void {
		if (hot === null || event.pointerId !== pointer) return;
		const next = update(hot, distance(event), event.altKey);
		hot = null;
		pointer = null;
		writer.commit(next);
	}

	function cancel(): void {
		if (hot === null) return;
		hot = null;
		pointer = null;
		writer.preview(null);
	}

	function key(event: KeyboardEvent, which: Which): void {
		if (event.key === 'Escape' && hot !== null) {
			event.preventDefault();
			event.stopPropagation();
			cancel();
			return;
		}
		if (which === 'beam') {
			const max = 2 * BEAM_TRACK_HALF_DEGREES;
			writer.key(event, Math.min(2 * half(stored), max), { step: 2, big: 10, min: 2, max }, (width) => ({
				angle: degreesToRadians(width / 2)
			}));
		} else {
			writer.key(event, Math.round(soft(stored) * 100), { step: 5, big: 20, min: 0, max: 100 }, (percent) => ({
				penumbra: percent / 100
			}));
		}
	}

	function reset(event: MouseEvent): void {
		const hit = (event.target as HTMLElement).closest<HTMLElement>('[data-beam-thumb]');
		if (hit === null) return;
		writer.commit(hit.dataset.beamThumb === 'beam' ? { angle: degreesToRadians(18) } : { penumbra: 0 });
	}

	const profile = $derived.by(() => {
		const ratio = beam.edge > 0 ? beam.core / beam.edge : 1;
		return {
			left: `${50 - 50 * beam.edge}%`,
			width: `${Math.max(100 * beam.edge, 0.6)}%`,
			background: `linear-gradient(90deg, color-mix(in srgb, var(--shell-leaf) 12%, transparent), var(--shell-leaf) ${(50 - 50 * ratio).toFixed(1)}%, var(--shell-forest) 50%, var(--shell-leaf) ${(50 + 50 * ratio).toFixed(1)}%, color-mix(in srgb, var(--shell-leaf) 12%, transparent))`
		};
	});
	const widthDegrees = $derived(Math.round(2 * half(shown)));
	const softPercent = $derived(Math.round(soft(shown) * 100));
</script>

<div class="bscrub" class:pinned={beam.pinned} data-hot={hot}>
	<svg class="bs-dia" viewBox="0 0 240 64" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
		<path d={diagram.guide} class="bs-guide" />
		<g class="bs-fall">
			{#each diagram.fall as band, index (index)}<path d={band.d} fill-opacity={band.opacity} />{/each}
		</g>
		{#if diagram.core}<path class="bs-core" d={diagram.core} />{/if}
		<path class="bs-outer" d={diagram.outerArc} />
		{#if diagram.coreArc}<path class="bs-core-arc" d={diagram.coreArc} />{/if}
		{#if diagram.coreLines}<path class="bs-cl" d={diagram.coreLines} />{/if}
		<path class="bs-edge" d={diagram.edges} />
		{#if diagram.angleArc}<path class="bs-angle" d={diagram.angleArc} />{/if}
		<text class="bs-label" x={diagram.label.x} y={diagram.label.y} text-anchor="middle">{diagram.label.text}</text>
		<circle cx={diagram.apex[0]} cy={diagram.apex[1]} r="4.6" class="bs-apex" />
		<circle cx={diagram.apex[0]} cy={diagram.apex[1]} r="2.1" fill={shown.color} class="bs-apex-dot" />
	</svg>
	<div
		class="bs-ctl"
		bind:this={control}
		data-field="beam"
		role="presentation"
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={cancel}
		ondblclick={reset}
	>
		<div class="bs-track">
			<i class="bs-prof" style:left={profile.left} style:width={profile.width} style:background={profile.background}></i>
			<i class="bs-mid"></i>
		</div>
		<span class="bs-th" class:held={hot === 'beam'} data-beam-thumb="beam" style:--x={-beam.edge} aria-hidden="true"></span>
		<span
			bind:this={beamThumb}
			class="bs-th"
			class:held={hot === 'beam'}
			data-beam-thumb="beam"
			data-field="beam-width"
			style:--x={beam.edge}
			role="slider"
			tabindex="0"
			aria-labelledby={labelId}
			aria-label="Beam width"
			aria-valuemin={2}
			aria-valuemax={160}
			aria-valuenow={widthDegrees}
			aria-valuetext={`${widthDegrees} degrees wide`}
			onkeydown={(event) => key(event, 'beam')}
		></span>
		<span class="bs-n" class:held={hot === 'soft'} data-beam-thumb="soft" style:--x={-beam.core} aria-hidden="true"></span>
		<span
			bind:this={softThumb}
			class="bs-n"
			class:held={hot === 'soft'}
			data-beam-thumb="soft"
			data-field="beam-soft"
			style:--x={beam.core}
			role="slider"
			tabindex="0"
			aria-label="Soft edge"
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={softPercent}
			aria-valuetext={`${softPercent} percent soft, full brightness across ${Math.round(widthDegrees * (1 - soft(shown)))} degrees`}
			onkeydown={(event) => key(event, 'soft')}
		></span>
	</div>
</div>

<style>
	.bscrub {
		margin-top: 1px;
		user-select: none;
		-webkit-user-select: none;
	}
	.bs-dia {
		display: block;
		width: 100%;
		height: 58px;
	}
	.bs-guide {
		fill: none;
		stroke: var(--shell-ink);
		stroke-opacity: 0.14;
		stroke-dasharray: 1.5 2.5;
	}
	.bs-fall path,
	.bs-core {
		fill: var(--shell-leaf);
	}
	.bs-core {
		fill-opacity: 0.55;
	}
	.bs-outer {
		fill: none;
		stroke: var(--shell-leaf);
		stroke-opacity: 0.5;
		stroke-width: 1.2;
	}
	.bs-core-arc {
		fill: none;
		stroke: var(--shell-forest);
		stroke-width: 2.4;
		stroke-linecap: round;
	}
	.bs-cl {
		stroke: var(--shell-forest);
		stroke-opacity: 0.75;
		stroke-width: 1;
	}
	.bs-edge {
		stroke: var(--shell-ink);
		stroke-opacity: 0.62;
		stroke-width: 1.1;
		stroke-dasharray: 2.5 2;
	}
	[data-hot='beam'] .bs-edge {
		stroke-opacity: 1;
		stroke-dasharray: none;
		stroke-width: 1.4;
	}
	[data-hot='soft'] .bs-cl {
		stroke-opacity: 1;
		stroke-width: 1.6;
	}
	.bs-angle {
		fill: none;
		stroke: var(--shell-ink);
		stroke-opacity: 0.5;
		stroke-width: 0.9;
	}
	.bs-label {
		font: 10px var(--shell-mono);
		fill: var(--shell-forest);
		stroke: var(--shell-white);
		stroke-width: 3;
		stroke-opacity: 0.85;
		paint-order: stroke;
	}
	.bs-apex {
		fill: var(--shell-white);
		stroke: var(--shell-ink);
		stroke-width: 1.2;
	}
	.bs-apex-dot {
		stroke: var(--shell-ink);
		stroke-opacity: 0.35;
		stroke-width: 0.6;
	}
	.bs-ctl {
		position: relative;
		height: 42px;
		touch-action: none;
		cursor: ew-resize;
	}
	.bs-track {
		position: absolute;
		left: 10px;
		right: 10px;
		top: 8px;
		height: 8px;
		border-radius: 999px;
		background: var(--shell-surface-sunken);
		box-shadow: inset 0 0 0 1px rgb(18 38 29 / 0.2), inset 0 1px 2px rgb(18 38 29 / 0.18);
	}
	.bs-prof {
		position: absolute;
		top: 0;
		bottom: 0;
		border-radius: 999px;
	}
	.bs-mid {
		position: absolute;
		left: 50%;
		top: -3px;
		bottom: -3px;
		width: 1px;
		background: rgb(18 38 29 / 0.35);
	}
	.bs-th {
		position: absolute;
		top: 2px;
		width: 20px;
		height: 20px;
		margin-left: -10px;
		box-sizing: border-box;
		border-radius: 50%;
		left: calc(50% + var(--x, 0) * (50% - 10px));
		background: radial-gradient(circle, var(--shell-forest) 0 2.4px, var(--shell-white) 3px);
		border: 2px solid var(--shell-forest);
		box-shadow: 0 1px 3px rgb(18 38 29 / 0.35);
		cursor: ew-resize;
	}
	.bs-n {
		position: absolute;
		top: 27px;
		width: 11px;
		height: 11px;
		margin-left: -5.5px;
		box-sizing: border-box;
		left: calc(50% + var(--x, 0) * (50% - 10px));
		background: var(--shell-white);
		border: 2px solid var(--shell-leaf);
		border-radius: 0 50% 50% 50%;
		transform: rotate(45deg);
		box-shadow: 0 1px 2px rgb(18 38 29 / 0.3);
		cursor: ew-resize;
	}
	.bs-th:focus-visible,
	.bs-n:focus-visible {
		outline: var(--shell-focus-ring);
		outline-offset: 2px;
	}
	.bs-th.held {
		background: radial-gradient(circle, var(--shell-gold-ink) 0 2.4px, var(--shell-gold) 3px);
		border-color: var(--shell-gold-ink);
	}
	.bs-n.held {
		background: var(--shell-gold);
		border-color: var(--shell-gold-ink);
	}
	.pinned .bs-th {
		background: var(--shell-white);
		border-color: var(--shell-leaf);
		box-shadow: 0 0 0 3px var(--shell-leaf-tint);
	}
	@media (pointer: coarse) {
		.bs-ctl {
			height: 58px;
		}
		.bs-n {
			top: 33px;
			width: 15px;
			height: 15px;
			margin-left: -7.5px;
		}
	}
</style>
