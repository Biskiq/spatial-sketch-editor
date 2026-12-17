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
 * | X2 miniature lens qualified | World into a linear lens target (optional ink layer split out), bounded 32-tap DoF gather, grade/writeback preserving depth, optional ungraded ink, sRGB present. Physical, zero-aperture, orthographic and unavailable lens cases keep the ordinary routes above. |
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
 *
 * ## Snapshot draws
 *
 * A Stage snapshot is a fourth route, not a presented frame. It owns its camera,
 * target, grading and authored materials, and it must not resolve optics: a
 * reflection prepared at the snapshot pose would sample the presenting camera's
 * sources at the wrong pixel. `drawSnapshot` marks that purpose explicitly. The
 * ordinary `draw` still runs (the facade calls it), but inside the scope it only
 * forwards. Generation checks, the frame counter and shadow observation stay on
 * the same route, and the live optical sources are left exactly as they were.
 */
import {
	LinearToneMapping,
	NoToneMapping,
	Vector2,
	type Camera,
	type Object3D,
	type Scene,
	type ToneMapping,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { ScenePresentation } from '@portfolio/project-model/units';
import {
	displayGain,
	sameDisplayResponse,
	CALIBRATED_RESPONSE,
	type DisplayResponse,
} from './reproduction';
import { createMixedPass } from './mixed-pass';
import {
	resolvePresentationLens,
	type LensCameraSample,
	type PresentationLens,
} from './optics/thin-lens';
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
	| 'spatial-mixed'
	| 'calibrated-lens-plain'
	| 'calibrated-lens-mixed'
	| 'spatial-lens-plain'
	| 'spatial-lens-mixed';

const DRAW_BUFFER = new Vector2();

function sameLensCamera(a: LensCameraSample | null, b: LensCameraSample | null): boolean {
	if (a === b) return true;
	if (a === null || b === null) return false;
	return (
		a.projection === b.projection &&
		a.verticalFovDegrees === b.verticalFovDegrees &&
		a.focusDistanceMeters === b.focusDistanceMeters &&
		a.nearMeters === b.nearMeters &&
		a.farMeters === b.farMeters
	);
}

export type PresentationStats = {
	readonly path: PresentationPath | null;
	/** Mixed frames drawn by this generation. */
	readonly mixedFrames: number;
	/** Live attachment bytes across allocated World, lens and scratch targets. */
	readonly attachmentBytes: number;
	readonly attachmentSamples: number;
	readonly attachmentSize: readonly [number, number] | null;
	/** Internal draws issued by the last mixed or lens frame. */
	readonly lastFrameDraws: number;
	/** Lens frames presented by this generation. */
	readonly lensFrames: number;
	/** Depth-of-field gathers issued by this generation. */
	readonly dofFrames: number;
	/** The last resolved miniature lens (identity, unavailable or qualified). */
	readonly lensResolution: PresentationLens | null;
	readonly disposed: boolean;
	/** Draws that took the explicit snapshot purpose. */
	readonly snapshotDraws: number;
	/** The qualified optical stage's last resolved frame (G2). */
	readonly optics: OpticalFrameStats;
};

export type FramePresenterOptions = {
	readonly renderer: WebGPURenderer;
	/** The real renderer's unwrapped draw; internal passes never double-count. */
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
	/** Request one more visible frame (exposure edit); omitted headless. */
	readonly requestFrame?: () => void;
	/** Report a presented frame to the Canvas optical coordinator (no snapshot). */
	readonly onPresented?: () => void;
};

export type FramePresenter = {
	readonly response: DisplayResponse;
	/** The layer index of editor ink on this surface; `null` when it has none. */
	setInkLayer(layer: number | null): void;
	/** The surface's scheduler hook; an exposure edit calls it once. */
	setFrameRequester(request: (() => void) | null): void;
	/** Apply a resolved response: renderer state, plus one frame request when it changed. */
	setResponse(response: DisplayResponse): void;
	/** The World's authored presentation record; changes request one view frame only. */
	setPresentation(presentation: ScenePresentation | null): void;
	/** The evaluated Camera sample the presentation lens reads; never a second pose. */
	setLens(lens: LensCameraSample | null): void;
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
	/**
	 * Draw one Stage snapshot under this owner. The snapshot owns the camera,
	 * target, grading and authored materials, so every `draw` inside this scope
	 * forwards without optical preparation or presentation routing. Returns null
	 * when the owner is already disposed.
	 */
	drawSnapshot<T>(draw: () => T): T | null;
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
	const presented = (): void => options.onPresented?.();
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
	let presentation: ScenePresentation | null = null;
	let lensCamera: LensCameraSample | null = null;
	let lensResolution: PresentationLens | null = null;
	let disposed = false;
	let path: PresentationPath | null = null;
	/** Nested snapshot scopes; while positive, `draw` only forwards. */
	let snapshotDepth = 0;
	let snapshotDraws = 0;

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
		setPresentation(next) {
			if (disposed || next === presentation) return;
			presentation = next;
			requestFrame?.();
		},
		setLens(next) {
			if (disposed || sameLensCamera(next, lensCamera)) return;
			lensCamera = next;
			requestFrame?.();
		},
		draw(scene, camera, forward) {
			if (disposed) return;
			// A snapshot owns its resolution. The facade still calls this method, so
			// the purpose must short-circuit before optics, output state or the mixed
			// pass: the live binding stays live and the authored seam stays applied.
			if (snapshotDepth > 0) {
				snapshotDraws += 1;
				forward();
				return;
			}
			// Resolve the sources the pane and mirror materials sample. This is the
			// plan's one extra background pass and the secondary reflected views;
			// the World draw below stays the single output. A draw without a real
			// scene and camera carries no optics (the generation facade's hidden
			// surface forwards placeholder arguments); the World draw is unchanged.
			if (scene.isObject3D === true && camera.isCamera === true)
				optics.prepare(scene, camera, inkLayer);
			const buffer =
				typeof renderer.getDrawingBufferSize === 'function'
					? renderer.getDrawingBufferSize(DRAW_BUFFER)
					: null;
			const viewportHeightPx =
				buffer !== null && Number.isFinite(buffer.y) && buffer.y > 0 ? buffer.y : 720;
			const resolvedLens = resolvePresentationLens(presentation, lensCamera, { viewportHeightPx });
			lensResolution = resolvedLens;
			const qualifiedLens = resolvedLens.status === 'qualified' ? resolvedLens : null;
			if (response.kind === 'calibrated' && qualifiedLens === null) {
				path = 'calibrated';
				forward();
				presented();
				return;
			}
			const bit = inkLayer === null ? 0 : 1 << inkLayer;
			const mask = camera.layers.mask;
			const hasWorld = (mask & ~bit) !== 0;
			const inkInMask = inkLayer !== null && (mask & bit) !== 0;
			if (qualifiedLens !== null && hasWorld) {
				const spatial = response.kind === 'spatial-v1';
				path = spatial
					? inkInMask
						? 'spatial-lens-mixed'
						: 'spatial-lens-plain'
					: inkInMask
						? 'calibrated-lens-mixed'
						: 'calibrated-lens-plain';
				applyRendererState();
				mixed.runLens(scene, camera, forward, {
					lens: qualifiedLens,
					spatial,
					exposure: spatial ? displayGain(response) * viewGain : 1,
					calibratedGain: viewGain,
					inkLayer: inkInMask ? (inkLayer as number) : null,
				});
				presented();
				return;
			}
			if (response.kind === 'calibrated') {
				path = 'calibrated';
				forward();
				presented();
				return;
			}
			if ((mask & bit) === 0 || bit === 0) {
				path = 'spatial-plain';
				applyRendererState();
				forward();
				presented();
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
				presented();
				return;
			}
			path = 'spatial-mixed';
			applyRendererState();
			mixed.run(scene, camera, inkLayer as number, forward);
			presented();
		},
		drawSnapshot(draw) {
			if (disposed) return null;
			snapshotDepth += 1;
			try {
				return draw();
			} finally {
				snapshotDepth = Math.max(0, snapshotDepth - 1);
			}
		},
		sources: () => optics.sources(),
		stats() {
			return {
				path,
				...mixed.stats(),
				lensResolution,
				disposed,
				snapshotDraws,
				optics: optics.stats(),
			};
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			mixed.dispose();
			optics.dispose();
		},
	};
}
