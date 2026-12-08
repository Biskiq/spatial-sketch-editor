<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		SCENE_GEOGRAPHIC_UTC_MAX,
		SCENE_GEOGRAPHIC_UTC_MIN,
		isGeographicSky,
		type SceneGeographicSky,
	} from '@portfolio/project-model/units';
	import type { LookAuthoring } from '../look/look-authoring.svelte';
	import {
		GEOGRAPHIC_DIAL_CENTER,
		GEOGRAPHIC_DIAL_RADIUS,
		GEOGRAPHIC_DIAL_SIZE,
		buildGeographicDial,
		formatLocalDate,
		nearestGeographicDialInstant,
		type DialDragMode,
		type DialPath,
	} from '../look/geographic-dial';

	let {
		look,
		onPinSun,
	}: {
		look: LookAuthoring;
		onPinSun: () => void;
	} = $props();

	const source = $derived(isGeographicSky(look.shownSky) ? (look.shownSky as SceneGeographicSky) : null);
	const model = $derived(source === null ? null : buildGeographicDial(source));
	const local = $derived.by(() => {
		if (source === null) return { date: '', time: '' };
		const shifted = new Date((source.instant.utcSeconds + source.instant.offsetMinutes * 60) * 1000);
		const pad = (value: number) => String(value).padStart(2, '0');
		return {
			date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
			time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
		};
	});
	const valueText = $derived.by(() => {
		if (model === null) return 'No geographic sky';
		const sun = model.current === null
			? 'Sun below the geometric horizon'
			: `Sun ${Math.round(model.current.azimuthDegrees)} degrees around, ${Math.round(model.current.altitudeDegrees)} degrees high`;
		return `${formatLocalDate(model.localDate)} ${local.time}. ${sun}. Annual band ${Math.round(model.annualCoverage * 100)} percent of reachable directions.`;
	});

	let dragPointer = $state<number | null>(null);
	let dragMode = $state<DialDragMode>('time');
	let previewing = $state(false);
	let keyboardHeld = $state(false);
	let pending = $state<SceneGeographicSky | null>(null);

	function pointOf(event: PointerEvent): { x: number; y: number } {
		const svg = event.currentTarget as SVGElement;
		const rect = svg.getBoundingClientRect();
		return {
			x: ((event.clientX - rect.left) / rect.width) * GEOGRAPHIC_DIAL_SIZE,
			y: ((event.clientY - rect.top) / rect.height) * GEOGRAPHIC_DIAL_SIZE,
		};
	}

	function previewAt(event: PointerEvent, mode: DialDragMode): void {
		if (model === null || source === null || look.busy) return;
		const instant = nearestGeographicDialInstant(
			model,
			pointOf(event),
			mode,
			source.instant.offsetMinutes,
		);
		if (instant === null) return;
		pending = {
			...source,
			instant: {
				utcSeconds: instant.utcSeconds,
				offsetMinutes: source.instant.offsetMinutes,
			},
		};
		look.previewGeographic(pending);
		previewing = true;
	}

	function press(event: PointerEvent): void {
		if (event.button !== 0 || model === null || look.busy) return;
		if (model.daily === null && model.annual.length === 0) return;
		dragMode = model.daily === null ? 'date' : 'time';
		// Drag on the accepted path changes the time; drag anywhere else reaches
		// for a date on the annual band. A polar date with no path goes straight
		// to the band instead of inventing a sunrise.
		const pointer = pointOf(event);
		const dailyDistance = model.daily === null
			? Number.POSITIVE_INFINITY
			: Math.min(...model.daily.samples.map((sample) =>
				Math.hypot(sample.x - pointer.x, sample.y - pointer.y)));
		if (dailyDistance > 24) dragMode = 'date';
		const svg = event.currentTarget as SVGElement;
		svg.focus();
		svg.setPointerCapture(event.pointerId);
		dragPointer = event.pointerId;
		previewAt(event, dragMode);
	}

	function move(event: PointerEvent): void {
		if (dragPointer !== event.pointerId) return;
		previewAt(event, dragMode);
	}

	function release(event: PointerEvent): void {
		if (dragPointer !== event.pointerId) return;
		previewAt(event, dragMode);
		dragPointer = null;
		previewing = false;
		const committed = pending;
		pending = null;
		if (committed !== null) void look.commitGeographicInstant(committed);
	}

	function cancel(): void {
		dragPointer = null;
		previewing = false;
		keyboardHeld = false;
		pending = null;
		look.clearGeographicPreview();
	}

	function keyDown(event: KeyboardEvent): void {
		if (source === null || model === null || look.busy) return;
		const direction = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 1
			: ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 0;
		if (direction === 0) return;
		event.preventDefault();
		event.stopPropagation();
		const dayStep = event.key === 'ArrowUp' || event.key === 'ArrowDown';
		const amount = dayStep
			? direction * (event.shiftKey ? 7 : 1) * 24 * 60 * 60
			: direction * (event.shiftKey ? 60 : 15 * 60);
		// Repeated keydowns accumulate from the live preview, not the accepted
		// source, so holding an arrow keeps moving instead of restarting at step 1.
		const base = pending ?? source;
		const next = Math.min(
			SCENE_GEOGRAPHIC_UTC_MAX,
			Math.max(SCENE_GEOGRAPHIC_UTC_MIN, base.instant.utcSeconds + amount),
		);
		if (next === base.instant.utcSeconds) return;
		pending = {
			...source,
			instant: { utcSeconds: next, offsetMinutes: source.instant.offsetMinutes },
		};
		look.previewGeographic(pending);
		previewing = true;
		keyboardHeld = true;
	}

	function keyUp(event: KeyboardEvent): void {
		if (!keyboardHeld) return;
		event.preventDefault();
		event.stopPropagation();
		keyboardHeld = false;
		previewing = false;
		const committed = pending;
		pending = null;
		if (committed !== null) void look.commitGeographicInstant(committed);
	}

	function escape(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || (!previewing && dragPointer === null)) return;
		event.preventDefault();
		event.stopPropagation();
		cancel();
	}

	function pathData(path: DialPath): string {
		return path.segments
			.map((segment) =>
				segment
					.map((sample, index) =>
						`${index === 0 ? 'M' : 'L'}${sample.x.toFixed(1)} ${sample.y.toFixed(1)}`)
					.join(' '))
			.join(' ');
	}

	onMount(() => {
		window.addEventListener('keydown', escape, true);
	});
	onDestroy(() => {
		window.removeEventListener('keydown', escape, true);
		look.clearGeographicPreview();
	});
</script>

{#if model !== null && source !== null}
	<div class="dial" data-geographic-dial data-dial-mode={dragMode}
		data-geographic-date={local.date} data-geographic-time={local.time}
		data-geographic-previewing={previewing ? 'true' : 'false'}
		data-sun-x={model.current?.x.toFixed(2) ?? ''} data-sun-y={model.current?.y.toFixed(2) ?? ''}
		data-annual-count={model.annual.length}>
		<svg viewBox={`0 0 ${GEOGRAPHIC_DIAL_SIZE} ${GEOGRAPHIC_DIAL_SIZE}`} role="slider" tabindex="0"
			aria-label="Annual sun band and local time"
			aria-valuemin={SCENE_GEOGRAPHIC_UTC_MIN} aria-valuemax={SCENE_GEOGRAPHIC_UTC_MAX}
			aria-valuenow={source.instant.utcSeconds} aria-valuetext={valueText}
			class:busy={look.busy}
			onpointerdown={press} onpointermove={move} onpointerup={release}
			onpointercancel={cancel}
			onlostpointercapture={() => { if (dragPointer !== null) cancel(); }} onblur={cancel}
			onkeydown={keyDown} onkeyup={keyUp}>
			<circle class="sky" cx={GEOGRAPHIC_DIAL_CENTER} cy={GEOGRAPHIC_DIAL_CENTER} r={GEOGRAPHIC_DIAL_RADIUS} />
			<circle class="ring" cx={GEOGRAPHIC_DIAL_CENTER} cy={GEOGRAPHIC_DIAL_CENTER} r={GEOGRAPHIC_DIAL_RADIUS * 0.66} />
			<circle class="ring" cx={GEOGRAPHIC_DIAL_CENTER} cy={GEOGRAPHIC_DIAL_CENTER} r={GEOGRAPHIC_DIAL_RADIUS * 0.33} />
			<line class="axis" x1={GEOGRAPHIC_DIAL_CENTER} y1={GEOGRAPHIC_DIAL_CENTER - GEOGRAPHIC_DIAL_RADIUS}
				x2={GEOGRAPHIC_DIAL_CENTER} y2={GEOGRAPHIC_DIAL_CENTER + GEOGRAPHIC_DIAL_RADIUS} />
			<line class="axis" x1={GEOGRAPHIC_DIAL_CENTER - GEOGRAPHIC_DIAL_RADIUS} y1={GEOGRAPHIC_DIAL_CENTER}
				x2={GEOGRAPHIC_DIAL_CENTER + GEOGRAPHIC_DIAL_RADIUS} y2={GEOGRAPHIC_DIAL_CENTER} />
			<text class="compass" x={GEOGRAPHIC_DIAL_CENTER} y="12" text-anchor="middle">N</text>
			<text class="compass" x={GEOGRAPHIC_DIAL_SIZE - 8} y={GEOGRAPHIC_DIAL_CENTER + 4} text-anchor="middle">E</text>
			<text class="compass" x={GEOGRAPHIC_DIAL_CENTER} y={GEOGRAPHIC_DIAL_SIZE - 2} text-anchor="middle">S</text>
			<text class="compass" x="8" y={GEOGRAPHIC_DIAL_CENTER + 4} text-anchor="middle">W</text>
			{#each model.annual as path, index (index)}
				<path class="annual" d={pathData(path)} />
			{/each}
			{#if model.daily !== null}
				<path class="daily" d={pathData(model.daily)} />
			{/if}
			{#if model.current !== null}
				<circle class="sun" cx={model.current.x} cy={model.current.y} r="7" />
				<circle class="sun-core" cx={model.current.x} cy={model.current.y} r="3" />
			{:else}
				<circle class="below" cx={GEOGRAPHIC_DIAL_CENTER} cy={GEOGRAPHIC_DIAL_CENTER} r="7" />
			{/if}
		</svg>
		<div class="readout">
			<strong>{local.date} · {local.time}</strong>
			<span>
				{#if model.current === null}
					Sun below the geometric horizon
				{:else}
					Sun {Math.round(model.current.altitudeDegrees)}° high, {Math.round(model.current.azimuthDegrees)}° bearing
				{/if}
			</span>
			<span class="hint">
				{#if model.daily === null && model.annual.length === 0}
					No sunlight this year. Pin a direction to author an artistic sky.
				{:else if model.daily === null}
					No sunlight today. Drag a band date or use the date field.
				{:else}
					Band covers {Math.round(model.annualCoverage * 100)}% of reachable directions. Drag the path for time, elsewhere for date.
				{/if}
			</span>
		</div>
		{#if model.current === null && model.annual.length > 0}
			<button type="button" class="pin" disabled={look.busy} onclick={onPinSun}>Artistic Pin…</button>
		{/if}
	</div>
{/if}

<style>
	.dial { display: grid; gap: 4px; }
	svg { display: block; width: min(100%, 220px); margin: 0 auto; touch-action: none; cursor: grab; }
	svg:active { cursor: grabbing; }
	svg:focus-visible { outline: 2px solid var(--shell-forest); outline-offset: 2px; border-radius: 50%; }
	svg.busy { opacity: .55; cursor: default; }
	.sky { fill: transparent; stroke: var(--shell-hairline); stroke-width: 1; }
	.ring { fill: none; stroke: var(--shell-hairline); stroke-width: .75; stroke-dasharray: 2 4; }
	.axis { stroke: var(--shell-hairline); stroke-width: .5; }
	.compass { font: 9px var(--shell-sans); fill: var(--shell-ink-2); }
	.annual { fill: none; stroke: color-mix(in srgb, var(--shell-forest) 38%, transparent); stroke-width: 1; }
	.daily { fill: none; stroke: var(--shell-forest); stroke-width: 2; stroke-linecap: round; }
	.sun { fill: color-mix(in srgb, #f4c35c 30%, transparent); stroke: #b97716; stroke-width: 1; }
	.sun-core { fill: #f4c35c; }
	.below { fill: none; stroke: var(--shell-ink-2); stroke-width: 1; stroke-dasharray: 2 2; }
	.readout { display: grid; gap: 1px; text-align: center; }
	.readout strong { font: 12px var(--shell-mono); color: var(--shell-ink); }
	.readout span { font-size: 10px; color: var(--shell-ink-2); }
	.readout .hint { line-height: 1.35; }
	.pin { padding: 4px 0; font: 11px var(--shell-sans); color: inherit; background: transparent; border: 1px solid var(--shell-hairline); border-radius: 5px; cursor: pointer; }
</style>
