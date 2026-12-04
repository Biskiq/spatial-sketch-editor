<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import {
		ARTWORK_TRIM_IDENTITY, artworkTrimUv, readArtworkTrim, resizeArtworkTrim, straightenArtwork,
		type ArtworkTrim,
	} from '@portfolio/project-model/artwork';
	import type { SceneArtworkEntity } from '@portfolio/project-model/scene';
	import { ARTWORK_TRIM } from '@portfolio/project-model/scene-planning';
	import { stageScene, type StageAdapterServices } from '../stage/stage-adapter-host';
	import { decodeArtworkBitmap } from '$lib/render/artwork/artwork-decode';
	import { artworkCommand } from './artwork-command';
	import { artworkTrimDisplayBox, artworkTrimSourceScale } from './artwork-trim-display';

	const TASK = 'artwork-trim';
	const handles = [
		[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0],
	] as const;
	type Handle = (typeof handles)[number];
	type Drag = { pointer: number; handle: Handle; x: number; y: number; origin: ArtworkTrim };
	type SourceRead = (signal: AbortSignal) => Promise<{ bytes: Uint8Array; mime: string }>;
	let { entity, services, preview, readSource }: {
		entity: SceneArtworkEntity;
		services: StageAdapterServices;
		preview: (entity: SceneArtworkEntity | null) => void;
		/** The route's authenticated verified bytes for this exact source. */
		readSource?: SourceRead;
	} = $props();
	let draft = $state.raw<ArtworkTrim | null>(null);
	let angleOrigin: ArtworkTrim | null = null;
	let drag: Drag | null = null;
	let sourceBox = $state<HTMLDivElement>();
	let sourceCanvas = $state<HTMLCanvasElement>();
	let trigger = $state<HTMLButtonElement>();
	let slider = $state<HTMLInputElement>();
	let message = $state('');
	let sourceMessage = $state('');
	let busy = $state(false);
	let displayAspect = $state.raw(1);
	let displayStatus = $state.raw<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
	let displayLoad: AbortController | null = null;
	let displayBitmap = $state.raw<ImageBitmap | null>(null);
	let capture: ReturnType<StageAdapterServices['stage']['snapshot']> | null = null;
	let unsubscribe: (() => void) | null = null;

	const displayWidth = $derived(Math.round(artworkTrimDisplayBox(displayAspect).width));
	const points = $derived(draft === null ? [] : handles.map(([x, y]) => {
		const [u, v] = artworkTrimUv(entity.source, draft!, (x + 1) / 2, (y + 1) / 2);
		return [u * 100, (1 - v) * 100] as const;
	}));

	function sourceAspect(): number {
		const aspect = entity.source.pixelWidth / entity.source.pixelHeight;
		return Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
	}

	/** Release the transient display decode, its canvas and its read. */
	function releaseDisplay() {
		displayLoad?.abort();
		displayLoad = null;
		displayBitmap?.close();
		displayBitmap = null;
		if (sourceCanvas) sourceCanvas.width = sourceCanvas.height = 0;
		displayAspect = sourceAspect();
		displayStatus = 'idle';
		sourceMessage = '';
	}

	async function loadDisplay() {
		if (readSource === undefined || displayStatus === 'loading') return;
		const abort = new AbortController();
		displayLoad = abort;
		displayAspect = sourceAspect();
		displayStatus = 'loading';
		sourceMessage = '';
		try {
			const { bytes, mime } = await readSource(abort.signal);
			abort.signal.throwIfAborted();
			const bitmap = await decodeArtworkBitmap(bytes, mime, entity.source);
			if (abort.signal.aborted || displayLoad !== abort) {
				bitmap.close();
				return;
			}
			displayBitmap = bitmap;
			displayAspect = bitmap.width / bitmap.height;
		} catch (error) {
			if (abort.signal.aborted) return;
			displayStatus = 'unavailable';
			sourceMessage =
				error instanceof Error ? error.message : 'Artwork source preview is unavailable.';
		}
	}

	// Draw once the decode and the task's canvas are both available, so a fast
	// read cannot race the first render. The bitmap is released by close().
	$effect(() => {
		const bitmap = displayBitmap;
		const canvas = sourceCanvas;
		if (displayStatus !== 'loading' || bitmap === null || !canvas) return;
		try {
			const scale = artworkTrimSourceScale(bitmap.width, bitmap.height);
			canvas.width = Math.max(1, Math.round(bitmap.width * scale));
			canvas.height = Math.max(1, Math.round(bitmap.height * scale));
			const context = canvas.getContext('2d');
			if (context === null) throw new Error('Artwork source preview is unavailable.');
			context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			displayStatus = 'ready';
		} catch (error) {
			displayStatus = 'unavailable';
			sourceMessage =
				error instanceof Error ? error.message : 'Artwork source preview is unavailable.';
		}
	});

	function close(restoreFocus = true) {
		if (capture === null) return;
		capture = null;
		unsubscribe?.();
		unsubscribe = null;
		drag = null;
		angleOrigin = null;
		releaseDisplay();
		draft = null;
		preview(null);
		if (services.stage.session.task()?.kind === TASK) services.stage.closeTask();
		if (restoreFocus) void tick().then(() => trigger?.focus());
	}

	function start() {
		if (capture !== null) return;
		services.selectTool?.();
		const opened = services.stage.openContributedTask(TASK, 'scene');
		if (opened.kind !== 'opened') {
			message = opened.message;
			return;
		}
		const snapshot = services.stage.snapshot();
		capture = snapshot;
		const target = entity;
		draft = entity.trim ?? ARTWORK_TRIM_IDENTITY;
		preview(entity);
		message = '';
		void loadDisplay();
		unsubscribe = services.stage.onAdaptersChanged(() => {
			const current = services.stage.snapshot();
			const currentSource = stageScene(current).entities.find((item) => item.id === target.id);
			if (
				services.stage.session.task()?.kind !== TASK ||
				current.sessionEpoch !== snapshot.sessionEpoch ||
				(!busy && current.acceptedRevision.revisionId !== snapshot.acceptedRevision.revisionId) ||
				services.stage.selectionState().primary?.subject.id !== target.id ||
				currentSource?.kind !== 'artwork' || currentSource.source.assetId !== target.source.assetId
			) close();
		});
		void tick().then(() => slider?.focus());
	}

	function update(trim: ArtworkTrim) {
		const read = readArtworkTrim(trim, entity.source, entity.widthMeters);
		if (read.error !== undefined) {
			message = read.error;
			return;
		}
		draft = read.trim ?? ARTWORK_TRIM_IDENTITY;
		message = '';
		const { trim: _trim, ...accepted } = entity;
		preview(read.trim === undefined ? accepted : { ...accepted, trim: read.trim });
	}
	function startDrag(event: PointerEvent, handle: Handle) {
		if (draft === null || busy) return;
		event.preventDefault();
		try {
			(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		} catch {
			return;
		}
		drag = { pointer: event.pointerId, handle, x: event.clientX, y: event.clientY, origin: draft };
	}
	function resize(event: PointerEvent) {
		if (drag?.pointer !== event.pointerId || !sourceBox) return;
		const rect = sourceBox.getBoundingClientRect();
		const x = (event.clientX - drag.x) * entity.source.pixelWidth / rect.width;
		const y = (event.clientY - drag.y) * entity.source.pixelHeight / rect.height;
		const cos = Math.cos(drag.origin.angle);
		const sin = Math.sin(drag.origin.angle);
		update(resizeArtworkTrim(entity.source, drag.origin, drag.handle, [cos * x - sin * y, sin * x + cos * y]));
	}
	function endDrag(event: PointerEvent, cancelled = false) {
		if (drag?.pointer !== event.pointerId) return;
		const origin = drag.origin;
		drag = null;
		if (cancelled) update(origin);
	}
	function straighten(event: Event) {
		if (draft === null) return;
		angleOrigin ??= draft;
		const angle = Number((event.currentTarget as HTMLInputElement).value) * Math.PI / 180;
		update(straightenArtwork(entity.source, angleOrigin, angle));
	}
	async function apply() {
		if (capture === null || draft === null || busy) return;
		const read = readArtworkTrim(draft, entity.source, entity.widthMeters);
		if (read.error !== undefined) return;
		if (JSON.stringify(read.trim) === JSON.stringify(entity.trim)) {
			close();
			return;
		}
		busy = true;
		try {
			const result = await artworkCommand(services, ARTWORK_TRIM, {
				assetId: entity.source.assetId, trim: read.trim ? {
					center: [...read.trim.center], size: [...read.trim.size], angle: read.trim.angle,
				} : null,
			}, { target: entity.id, expectedRevision: capture.acceptedRevision });
			if (result.kind === 'refused') message = result.message;
			else close();
		} finally {
			busy = false;
		}
	}

	function escape(event: KeyboardEvent) {
		if (event.key !== 'Escape' || capture === null || busy) return;
		event.preventDefault();
		event.stopPropagation();
		close();
	}

	onDestroy(() => {
		close(false);
		releaseDisplay();
	});
</script>

<svelte:window onkeydowncapture={escape} />

{#if draft === null}
	<button type="button" bind:this={trigger} onclick={start}>Crop and Straighten</button>
{:else}
	<section aria-label="Crop and Straighten" data-artwork-trim>
		<div class="source" bind:this={sourceBox} data-artwork-source-frame
			data-artwork-source-aspect={displayAspect.toFixed(6)}
			style:width={`min(100%, ${displayWidth}px)`} style:aspect-ratio={displayAspect}>
			{#if readSource !== undefined}
				<canvas bind:this={sourceCanvas} class="original" data-artwork-source
					data-artwork-source-status={displayStatus} aria-label="Original Artwork source"></canvas>
			{/if}
			<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
				<polygon points={points.filter((_, i) => i % 2 === 0).map((point) => point.join(',')).join(' ')} />
			</svg>
			{#each points as [x, y], i (i)}
				<button type="button" class="grip" style:left={`${x}%`} style:top={`${y}%`}
					aria-label={['Crop top left', 'Crop top', 'Crop top right', 'Crop right',
						'Crop bottom right', 'Crop bottom', 'Crop bottom left', 'Crop left'][i]}
					onpointerdown={(event) => startDrag(event, handles[i])}
					onpointermove={resize}
					onpointerup={(event) => endDrag(event)}
					onpointercancel={(event) => endDrag(event, true)}
					onlostpointercapture={(event) => endDrag(event, true)}
					onkeydown={(event) => {
						if (!draft || busy) return;
						const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
						const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
						if (!dx && !dy) return;
						event.preventDefault();
						const step = event.shiftKey ? 10 : 1;
						update(resizeArtworkTrim(entity.source, draft, handles[i], [dx * step, dy * step]));
					}}></button>
			{/each}
		</div>
		{#if readSource !== undefined && displayStatus === 'loading'}
			<p class="source-message" role="status" data-artwork-source-message>Loading original…</p>
		{:else if readSource !== undefined && displayStatus === 'unavailable'}
			<p class="source-message error" role="status" data-artwork-source-message>{sourceMessage}</p>
		{/if}
		<label>Straighten
			<input type="range" min="-15" max="15" step="0.1" bind:this={slider}
				value={draft.angle * 180 / Math.PI} disabled={busy} oninput={straighten}
				onchange={() => angleOrigin = null} />
			<output>{(draft.angle * 180 / Math.PI).toFixed(1)}°</output>
		</label>
		<div class="actions">
			<button type="button" disabled={busy} onclick={() => { angleOrigin = null; update(ARTWORK_TRIM_IDENTITY); }}>Reset</button>
			<button type="button" disabled={busy} onclick={() => close()}>Cancel</button>
			<button type="button" disabled={busy} onclick={() => void apply()}>Apply</button>
		</div>
	</section>
{/if}
{#if message}<p role="status">{message}</p>{/if}

<style>
	section { display: grid; gap: 10px; }
	.source { position: relative; margin: 10px auto; background: var(--shell-field); outline: 1px solid var(--shell-hairline-strong); }
	.original { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
	svg { position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; pointer-events: none; }
	polygon { fill: color-mix(in srgb, var(--shell-gold) 12%, transparent); stroke: var(--shell-gold); vector-effect: non-scaling-stroke; }
	.grip { position: absolute; z-index: 2; transform: translate(-50%, -50%); width: 14px; height: 14px; padding: 0; border: 1px solid var(--shell-gold); border-radius: 3px; background: var(--shell-card); touch-action: none; cursor: move; }
	.grip:focus-visible { outline: 2px solid var(--shell-forest); }
	.source-message { margin: 0; color: var(--shell-ink-2); font: 10px var(--shell-mono); text-align: center; }
	.source-message.error { color: var(--shell-caution); }
	label { display: flex; gap: 6px; align-items: center; }
	input { min-width: 0; flex: 1; }
	.actions { display: flex; justify-content: flex-end; gap: 6px; }
</style>
