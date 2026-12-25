/**
 * The observed renderer state of the nearest Canvas host.
 *
 * `CanvasHost` publishes one mutable record; consumers read the *observed* backend
 * (never the requested one) for the two places the renderer's convention reaches
 * product code: Camera realization and the snapshot readback's row order. The
 * record is intentionally not reactive: every read is a frame-time read, and a
 * backend never changes inside a generation.
 */
import { getContext, onDestroy, setContext } from 'svelte';
import type { WebGPURenderer } from 'three/webgpu';
import type { RendererBackend, RendererSurface } from './renderer-backend';
import type { FramePresenter } from './presentation/frame-presenter';
import type { FinishViewGeneration } from './resources/finish-views';
import type { OpticalCoordinator } from './optics/coordinator';
import { createAppCapacity } from './optics/app-capacity';
import { createWorldShelf, type WorldShelf } from './optics/world-shelf';
import type { OpticalCapacity } from './optics/capacity';
import { appLimits, OPTICAL_FLOOR_POLICY, readHostDeviceMemory } from './optics/resource-policy';

export type CanvasRendererState = {
	/** The surface this host serves (`stage`, `preview`, ...), set once by CanvasHost. */
	surface: RendererSurface | null;
	/** The observed backend of the ready generation, or null before readiness. */
	backend: RendererBackend | null;
	/** Which fresh canvas is live; a new number is a new generation. */
	generation: number;
	/**
	 * This host's stable owner id plus the live generation. Finish-view
	 * acquisitions carry it, so one Canvas recovering cannot refuse another
	 * Canvas's in-flight completion.
	 */
	viewGeneration: FinishViewGeneration;
	/**
	 * The **real** renderer of the ready generation.
	 *
	 * Threlte receives the ready-gated facade; the shadow controller must observe the
	 * real renderer's `render` calls, and it must never outlive the generation. The
	 * record is set on readiness and cleared when the generation retires.
	 */
	renderer: WebGPURenderer | null;
	/** The ready generation's presentation owner; cleared with the generation. */
	presenter: FramePresenter | null;
	/**
	 * The optical capture in flight on this generation, if any. A capture draw is
	 * not a presented frame and not a due shadow pass; a presenter or an observer
	 * that must distinguish them reads this. A replacement generation starts at
	 * depth 0, like every other part of the record.
	 */
	capture: { depth: number; reason: string | null };
	/**
	 * The per-Canvas optical scheduling authority. The World scope installs its
	 * coordinator once; presentation and input report timing here so background
	 * optical work yields without a vsync polling loop.
	 */
	opticalCoordinator: OpticalCoordinator | null;
	/**
	 * The optical capacity admission ledger (I2) of this Canvas: incremental optical
	 * GPU and worker bytes are reserved here before dispatch. All canvases of the page
	 * share one budget.
	 */
	opticalCapacity: OpticalCapacity;
	/** Presented frames of this host (CanvasHost's onPresented callback). */
	presentedFrames: number;
	lastPresentedAt: number | null;
};

const KEY = Symbol('biskiq.canvas-renderer-state');

/** The page's one optical budget, made when the first canvas asks for it. */
let appCapacity: ReturnType<typeof createAppCapacity> | null = null;
const pageCapacity = () =>
	(appCapacity ??= createAppCapacity(appLimits({ deviceMemory: readHostDeviceMemory() }), {
		evictionHalfLifeMs: OPTICAL_FLOOR_POLICY.evictionHalfLifeMs,
		elastic: (readHostDeviceMemory() ?? 0) >= 8,
	}));

let worldShelf: WorldShelf | null = null;
/** Where the views of this page leave a solved world for each other. */
export const pageWorldShelf = (): WorldShelf =>
	(worldShelf ??= createWorldShelf(() => pageCapacity().join()));

/** Called once by `CanvasHost`, during its own initialisation. */
export function provideCanvasRendererState(): CanvasRendererState {
	const share = pageCapacity().join();
	onDestroy(share.leave);
	const state: CanvasRendererState = {
		surface: null,
		backend: null,
		generation: 0,
		viewGeneration: { owner: 'global', generation: 0 },
		renderer: null,
		presenter: null,
		capture: { depth: 0, reason: null },
		opticalCoordinator: null,
		opticalCapacity: share.capacity,
		presentedFrames: 0,
		lastPresentedAt: null,
	};
	setContext(KEY, state);
	return state;
}

/** The nearest host's state. Throws outside a hosted Canvas. */
export function useCanvasRendererState(): CanvasRendererState {
	const state = getContext<CanvasRendererState | undefined>(KEY);
	if (state === undefined) {
		throw new Error('renderer state is missing: mount this content inside CanvasHost');
	}
	return state;
}

/**
 * The nearest host's state, or null when this component tree has no Canvas
 * host (a harness or a representation-only test).
 *
 * Render code uses this for the view-generation token only: without a host the
 * acquisition is unowned, which keeps the harness behavior and lets the
 * existing entry-level guards reject late completions.
 */
export function tryUseCanvasRendererState(): CanvasRendererState | null {
	try {
		return getContext<CanvasRendererState | undefined>(KEY) ?? null;
	} catch {
		return null;
	}
}
