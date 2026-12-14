/**
 * One generation's presentation owner: the display response and the three ways a
 * frame can reach the canvas under it.
 *
 * | Frame | Path |
 * | --- | --- |
 * | Calibrated | Unchanged: `NoToneMapping`, one `render`. |
 * | Spatial, no editor ink in the camera mask (Preview, published visit) | Three's built-in output: `CustomToneMapping` runs the registered shoulder at `toneMappingExposure = 2^EV`, then the sRGB transfer, in the one existing draw. |
 * | Spatial, ink only (Paper) | Plain draw with the mapping suspended: ink is never graded. |
 * | Spatial, World **and** ink (the Stage) | The mixed frame below. |
 *
 * ## The mixed frame
 *
 * 1. Draw the World (camera mask minus the ink layer) into a renderer-owned
 *    half-float MSAA target with depth/stencil. This is the frame the surface
 *    asked for: it goes through the renderer's outermost `render`, so the frame
 *    counter and the shadow controller see exactly one enclosing scene render.
 * 2. Grade the resolved colour into a scratch target (unassociate by coverage,
 *    shoulder, reassociate). No pass samples an attachment it writes.
 * 3. Write the graded colour back over the World target with depth/stencil
 *    writes and tests off and nothing cleared. The target keeps its multisampled
 *    colour and depth/stencil (`storeMultisampled*`) so the original per-mark
 *    depth behaviour survives the rebind.
 * 4. Draw the ink layer onto the preserved depth/stencil, with the same evaluated
 *    camera, no background and no clear.
 * 5. Present once: a full-target pass whose only transform is the output pass's
 *    sRGB transfer.
 *
 * Attachments are allocated lazily on the first mixed frame, resized with the
 * drawing buffer, and released exactly once with the generation. Internal passes
 * use the renderer's unwrapped `render`, so only the World draw is counted.
 *
 * The presenter reads no optical state and writes none: exposure is a uniform on
 * the renderer, and nothing here triggers a capture, a shadow refresh or a
 * material rebuild.
 */
import {
	LinearToneMapping,
	NoToneMapping,
	type Camera,
	type Object3D,
	type Scene,
	type ToneMapping,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import {
	displayGain,
	sameDisplayResponse,
	CALIBRATED_RESPONSE,
	type DisplayResponse,
} from './reproduction';
import { createMixedPass, type MixedPassStats } from './mixed-pass';
import { SPATIAL_TONE_MAPPING } from './spatial-shoulder';
import {
	createFrameOptics,
	type FrameOptics,
	type OpticalFrameStats,
} from '../optical/frame-optics';

/** How the last draw reached the canvas; read by the witness and arch tests. */
export type PresentationPath =
	| 'calibrated'
	| 'spatial-plain'
	| 'spatial-ink-only'
	| 'spatial-mixed';

export type PresentationStats = {
	readonly path: PresentationPath | null;
	/** Mixed frames drawn by this generation. */
	readonly mixedFrames: number;
	/** Live attachment bytes (colour, MSAA, depth/stencil, scratch). 0 until the first mixed frame. */
	readonly attachmentBytes: number;
	readonly attachmentSamples: number;
	readonly attachmentSize: readonly [number, number] | null;
	/** Internal draws issued by the last mixed frame: world, grade, writeback, ink, present. */
	readonly lastFrameDraws: number;
	readonly disposed: boolean;
	/** The qualified optical stage's last resolved frame (G2). */
	readonly optics: OpticalFrameStats;
};

export type FramePresenterOptions = {
	readonly renderer: WebGPURenderer;
	/** The real renderer's unwrapped draw; internal passes never double-count. */
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
	/** Request one more visible frame (exposure edit); omitted headless. */
	readonly requestFrame?: () => void;
};

export type FramePresenter = {
	readonly response: DisplayResponse;
	/** The layer index of editor ink on this surface; `null` when it has none. */
	setInkLayer(layer: number | null): void;
	/** The surface's scheduler hook; an exposure edit calls it once. */
	setFrameRequester(request: (() => void) | null): void;
	/** Apply a resolved response: renderer state, plus one frame request when it changed. */
	setResponse(response: DisplayResponse): void;
	/**
	 * Apply a presentation-only view baseline gain (e.g. geographic sky metering
	 * or held baseline). Affects only `toneMappingExposure` and requests one
	 * frame; triggers zero optical rebuilds. Both sky and practicals pass through
	 * this one gain.
	 */
	setViewGain(gain: number): void;
	/** The optical stage's resolved sources, for witnesses and diagnostics. */
	sources(): ReturnType<FrameOptics['sources']>;
	/**
	 * Route one scene draw. `forward` is the surface's ordinary counted draw; the
	 * presenter calls it exactly once.
	 */
	draw(scene: Scene, camera: Camera, forward: () => void): void;
	stats(): PresentationStats;
	dispose(): void;
};

/**
 * The renderer's output transform for one response and view gain: the single
 * place exposure is applied. The live frame and the Stage snapshot both use it,
 * so an offscreen image is graded exactly as the canvas is.
 */
export function presentationOutputState(
	response: DisplayResponse,
	viewGain: number,
): { readonly toneMapping: ToneMapping; readonly toneMappingExposure: number } {
	if (response.kind === 'calibrated') {
		return viewGain === 1
			? { toneMapping: NoToneMapping, toneMappingExposure: 1 }
			: { toneMapping: LinearToneMapping, toneMappingExposure: viewGain };
	}
	return {
		toneMapping: SPATIAL_TONE_MAPPING,
		toneMappingExposure: displayGain(response) * viewGain,
	};
}

export function createFramePresenter(options: FramePresenterOptions): FramePresenter {
	const { renderer, rawRender } = options;
	const mixed = createMixedPass({ renderer, rawRender });
	let requestFrame = options.requestFrame ?? null;
	// The one optical stage. It resolves nothing when the scene has no qualified
	// pane or planar mirror, so an ordinary World pays a graph walk only. A
	// secondary pass that had to hold a due shadow map off asks for one follow-up
	// frame, so the reflected view settles instead of keeping the previous map.
	const optics = createFrameOptics({
		renderer,
		rawRender,
		// The surface's scheduler clears a request made during its own draw
		// (Threlte resets its invalidation after the render task returns), so the
		// follow-up lands on the next task, not the frame that just cleared it.
		requestFrame: () => queueMicrotask(() => requestFrame?.()),
	});
	let response: DisplayResponse = CALIBRATED_RESPONSE;
	let viewGain = 1;
	let inkLayer: number | null = null;
	let disposed = false;
	let path: PresentationPath | null = null;

	function applyRendererState(): void {
		const state = presentationOutputState(response, viewGain);
		renderer.toneMapping = state.toneMapping;
		renderer.toneMappingExposure = state.toneMappingExposure;
	}

	return {
		get response() {
			return response;
		},
		setInkLayer(layer) {
			inkLayer = layer;
		},
		setFrameRequester(request) {
			requestFrame = request;
		},
		setResponse(next) {
			if (disposed || sameDisplayResponse(next, response)) return;
			response = next;
			applyRendererState();
			// An exposure or response edit is a uniform change that owes one frame.
			requestFrame?.();
		},
		setViewGain(next) {
			const normalized = Number.isFinite(next) && next > 0 ? next : 1;
			if (disposed || normalized === viewGain) return;
			viewGain = normalized;
			applyRendererState();
			requestFrame?.();
		},
		draw(scene, camera, forward) {
			if (disposed) return;
			// Resolve the sources the pane and mirror materials sample. This is the
			// plan's one extra background pass and the secondary reflected views;
			// the World draw below stays the single output. A draw without a real
			// scene and camera carries no optics (the generation facade's hidden
			// surface forwards placeholder arguments); the World draw is unchanged.
			if (scene.isObject3D === true && camera.isCamera === true)
				optics.prepare(scene, camera, inkLayer);
			if (response.kind === 'calibrated') {
				path = 'calibrated';
				forward();
				return;
			}
			const bit = inkLayer === null ? 0 : 1 << inkLayer;
			const mask = camera.layers.mask;
			if ((mask & bit) === 0 || bit === 0) {
				path = 'spatial-plain';
				applyRendererState();
				forward();
				return;
			}
			if ((mask & ~bit) === 0) {
				// Ink alone: nothing here is World, so no highlight response applies.
				path = 'spatial-ink-only';
				const tone = renderer.toneMapping;
				renderer.toneMapping = NoToneMapping;
				try {
					forward();
				} finally {
					renderer.toneMapping = tone;
				}
				return;
			}
			path = 'spatial-mixed';
			applyRendererState();
			mixed.run(scene, camera, inkLayer as number, forward);
		},
		sources: () => optics.sources(),
		stats() {
			return { path, ...mixed.stats(), disposed, optics: optics.stats() };
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			mixed.dispose();
			optics.dispose();
		},
	};
}
