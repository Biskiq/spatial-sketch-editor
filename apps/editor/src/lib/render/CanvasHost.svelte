<script lang="ts">
	/**
	 * The product's one Canvas host: stock Threlte `<Canvas>` plus the generation
	 * adapter, selected by PR 1.
	 *
	 * Threlte keeps its DOM canvas, camera/task contexts, resize and scheduler.
	 * Biskiq owns readiness, recovery, error reporting and generation-scoped
	 * retirement:
	 *
	 * - `autoRender` stays false until the observed backend is ready, so the
	 *  scheduler cannot draw on a partially acquired canvas;
	 * - children mount only after readiness, so no task, camera copy or asset lease
	 *  runs against an uninitialized renderer;
	 * - every fresh generation is a **new DOM canvas** through the outer key;
	 * - an exhausted recovery episode shows an in-place unavailable state with
	 *  Retry, keeping the editor shell or visitor chrome around it;
	 * - a captured Stage gesture is cancelled through the existing pointer-cancel
	 *  seam before its canvas leaves the page.
	 *
	 * The host is used by the Stage, Visitor Preview and the published visit, so all
	 * three run the same lifecycle.
	 */
	import { Canvas } from '@threlte/core';
	import { onDestroy, type Snippet } from 'svelte';
	import CanvasCameraProbe from './CanvasCameraProbe.svelte';
	import CanvasCapture from './CanvasCapture.svelte';
	import CanvasQualification from './CanvasQualification.svelte';
	import { PCFShadowMap } from 'three';
	import type { WebGPURenderer } from 'three/webgpu';
	import { CANVAS_TONE_MAPPING, type RendererBackend, type RendererSurface } from './renderer-backend';
	import PresentationBinding from './presentation/PresentationBinding.svelte';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from './presentation/reproduction';
	import { SPATIAL_TONE_MAPPING } from './presentation/spatial-shoulder';
	import { CanvasLifecycle, type LifecycleSnapshot } from './canvas-lifecycle';
	import type { FramePresenter } from './presentation/frame-presenter';
	import type { ScenePresentation } from '@portfolio/project-model/units';
	import type { LensCameraSample } from './presentation/optics/thin-lens';
	import { createRendererGeneration, type GenerationSnapshot } from './renderer-generation';
	import { provideCanvasRendererState, type CanvasRendererState } from './renderer-context';
	import { setFinishViewGeneration } from './resources/finish-views';

	const DPR: [number, number] = [1, 1.5];

	let {
		surface,
		children,
		renderMode = 'on-demand',
		onBackend = null,
		onReady = null,
		onRendererState = null,
		placeholder = null,
		capturedPointers = null,
		response = CALIBRATED_RESPONSE,
		inkLayer = null,
		presentation = null,
		lens = null
	}: {
		surface: RendererSurface;
		children: Snippet;
		renderMode?: 'always' | 'on-demand' | 'manual';
		/** Reports the observed backend and generation once a canvas is ready. */
		onBackend?: ((backend: RendererBackend, generation: number) => void) | null;
		onReady?: ((ready: boolean) => void) | null;
		/** Reports the observed renderer record to a control outside the Canvas DOM. */
		onRendererState?: ((state: CanvasRendererState | null) => void) | null;
		/** The surface tone behind Starting/Recovering/Unavailable. */
		placeholder?: string | null;
		/**
		 * The pointer ids the surface currently holds, read immediately before a
		 * generation is replaced. A surface that has no captured gesture omits it.
		 */
		capturedPointers?: (() => readonly number[]) | null;
		/**
		 * The World's resolved display response. One value sets both Threlte's
		 * tone-mapping prop and the real renderer's state, so they cannot disagree.
		 */
		response?: DisplayResponse;
		/** The layer editor ink draws on, when this surface has any. */
		inkLayer?: number | null;
		/** X2 World presentation record; absent or non-miniature leaves the lens off. */
		presentation?: ScenePresentation | null;
		/** The Camera-core evaluated sample the miniature lens reads. */
		lens?: LensCameraSample | null;
	} = $props();
	const toneMapping = $derived(response.kind === 'calibrated' ? CANVAS_TONE_MAPPING : SPATIAL_TONE_MAPPING);

	const rendererState = provideCanvasRendererState();
	rendererState.surface = surface;
	/** Stable for this host; a replacement canvas advances only this owner. */
	const viewOwner =
		typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
			? `canvas-${crypto.randomUUID()}`
			: `canvas-${Math.random().toString(36).slice(2)}`;
	rendererState.viewGeneration = { owner: viewOwner, generation: 0 };
	let snapshot = $state<LifecycleSnapshot>({
		phase: 'starting',
		attempt: 'auto',
		generation: 0,
		backend: null,
		failure: null,
		episodeLosses: 0
	});
	let generation = $state(0);
	let ready = $state(false);
	let unavailable = $state(false);
	let attempt = $state<'auto' | 'webgl2'>('auto');
	let host = $state<HTMLDivElement | undefined>(undefined);
	/** The real renderer of the live generation; the facade is what Threlte holds. */
	let currentRenderer: WebGPURenderer | null = null;
	let currentPresenter: FramePresenter | null = null;

	const lifecycle = new CanvasLifecycle({
		onChange(next) {
			if (next.generation !== generation) {
				cancelPointerGesture();
				// A new device generation owns new GPU views; old leases stay with
				// their owners and late completions are refused by the view cache.
				// Only this Canvas's owner advances: another host's in-flight
				// acquisition stays valid.
				setFinishViewGeneration(viewOwner, next.generation);
			}
			rendererState.viewGeneration = { owner: viewOwner, generation: next.generation };
			snapshot = next;
			generation = next.generation;
			const nextReady = next.phase === 'ready';
			if (nextReady !== ready) {
				rendererState.backend = nextReady ? next.backend : null;
				rendererState.renderer = nextReady ? currentRenderer : null;
				rendererState.presenter = nextReady ? currentPresenter : null;
				if (nextReady) {
					// The accepted response is in place before the first frame draws.
					currentPresenter?.setInkLayer(inkLayer);
					currentPresenter?.setResponse(response);
					currentPresenter?.setPresentation(presentation);
					currentPresenter?.setLens(lens);
				}
				onReady?.(nextReady);
				onRendererState?.(nextReady ? rendererState : null);
			}
			rendererState.generation = next.generation;
			// Old-generation optical work can never publish into the new renderer.
			rendererState.opticalCoordinator?.setDeviceGeneration(next.generation);
			ready = nextReady;
			unavailable = next.phase === 'unavailable';
			attempt = next.attempt;
			if (nextReady && next.backend !== null) onBackend?.(next.backend, next.generation);
		}
	});
	lifecycle.begin();
	// Teardown must clear the episode timer even when the Canvas subtree already
	// retired the generation.
	onDestroy(() => {
		lifecycle.dispose();
		onRendererState?.(null);
	});

	/**
	 * The existing pointer-cancel seam, not a second gesture authority: the Stage
	 * viewport already listens for `pointercancel`, so a captured drag ends through
	 * the same path a browser-cancelled pointer takes. The surface reports the ids
	 * it actually captured; the host never invents one, because a fabricated id
	 * would not match the live press and the edit would silently survive the
	 * canvas replacement. The host deliberately has no `pointercancel` listener of
	 * its own: this synthetic event bubbles through the viewport, and a forwarding
	 * handler on the host would receive its own dispatch and recurse.
	 */
	function cancelPointerGesture(): void {
		const element = host;
		if (element === undefined) return;
		for (const pointerId of capturedPointers?.() ?? []) {
			const pointer = typeof PointerEvent === 'function'
				? new PointerEvent('pointercancel', { bubbles: true, pointerId })
				: null;
			if (pointer !== null) element.dispatchEvent(pointer);
		}
	}

	function ownerChanged(next: GenerationSnapshot): void {
		if (next.state === 'ready') {
			lifecycle.ready(next.backend ?? 'webgl2');
			return;
		}
		if (next.state !== 'failed') return;
		lifecycle.attemptFailed(next.failure ?? 'init-rejected');
	}

	function noteInput(): void {
		rendererState.opticalCoordinator?.noteInput();
	}

	function notePointerMove(event: PointerEvent): void {
		noteInput();
		if (event.buttons !== 0) {
			rendererState.opticalCoordinator?.noteNavigation();
		}
	}

	function noteWheel(): void {
		noteInput();
		rendererState.opticalCoordinator?.noteNavigation();
	}

	if (import.meta.env.DEV) {
		// Read-only qualification view of this host's lifecycle and presentation counters.
		const hostRead = () => ({
			surface,
			phase: snapshot.phase,
			attempt: snapshot.attempt,
			generation: snapshot.generation,
			backend: snapshot.backend,
			failure: snapshot.failure,
			episodeLosses: snapshot.episodeLosses,
			presentedFrames: rendererState.presentedFrames,
			lastPresentedAt: rendererState.lastPresentedAt,
			dataPhase: host?.dataset.phase ?? null,
			dataBackend: host?.dataset.backend ?? null
		});
		const registry = ((globalThis as { __biskiqCanvasHosts?: Record<string, () => unknown> })
			.__biskiqCanvasHosts ??= {});
		registry[surface] = hostRead;
		onDestroy(() => {
			if (registry[surface] === hostRead) delete registry[surface];
		});
	}

	function createRenderer(canvas: HTMLCanvasElement): never {
		const generationOwner = createRendererGeneration({
			canvas,
			generation,
			attempt,
			surface,
			onChange: ownerChanged,
			onPresented: () => {
				if (import.meta.env.DEV) {
					rendererState.presentedFrames += 1;
					rendererState.lastPresentedAt = performance.now();
				}
				rendererState.opticalCoordinator?.notePresentation();
			}
		});
		currentRenderer = generationOwner.renderer;
		currentPresenter = generationOwner.presenter;
		generationOwner.start();
		return generationOwner.facade as never;
	}
</script>

<!-- The host observes pointer and keyboard input only to time the optical scheduler; the viewport owns gestures. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={host}
	class="canvas-host"
	data-canvas-host={surface}
	data-phase={snapshot.phase}
	data-backend={snapshot.backend ?? ''}
	style:--canvas-placeholder={placeholder ?? '#e9ebe6'}
	onpointerdown={noteInput}
	onpointermove={notePointerMove}
	onwheel={noteWheel}
	onkeydown={noteInput}
>
	{#if unavailable}
		<div class="unavailable" role="alert" data-renderer-unavailable>
			<p>Rendering is unavailable on this device.</p>
			<!-- The Stage viewport captures every press inside it; without this the
			     Retry click is retargeted to the Stage and the button never fires. -->
			<button
				type="button"
				onpointerdown={(event) => event.stopPropagation()}
				onclick={(event) => { event.stopPropagation(); lifecycle.retry(); }}
			>Retry</button>
		</div>
	{:else}
		{#key generation}
			<Canvas
				createRenderer={createRenderer as never}
				dpr={DPR}
				renderMode={renderMode}
				autoRender={ready}
				shadows={PCFShadowMap}
				toneMapping={toneMapping}
			>
				{#if ready}
					{@render children()}
					<PresentationBinding {surface} {response} {inkLayer} {presentation} {lens} />
					<CanvasCameraProbe {surface} />
					{#if import.meta.env.DEV}
						<CanvasCapture {surface} />
						<CanvasQualification {surface} />
					{/if}
				{/if}
			</Canvas>
		{/key}
	{/if}
</div>

<style>
	.canvas-host {
		position: relative;
		width: 100%;
		height: 100%;
		min-height: 0;
		background: var(--canvas-placeholder);
	}
	.unavailable {
		display: grid;
		place-content: center;
		gap: 0.75rem;
		width: 100%;
		height: 100%;
		background: var(--canvas-placeholder);
		color: #11291f;
		font: 500 14px system-ui, sans-serif;
		text-align: center;
	}
	.unavailable button {
		justify-self: center;
		padding: 0.4rem 1rem;
		border: 1px solid rgb(17 41 31 / 25%);
		border-radius: 6px;
		background: transparent;
		font: inherit;
		cursor: pointer;
	}
</style>
