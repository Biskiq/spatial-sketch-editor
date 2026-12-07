/**
 * The local reflection capture: bounded six-face HDR capture, one installed PMREM
 * filter, and the retained scene-linear cube an inspection transfer reads.
 *
 * Work is a sequence of explicitly yielded units — one face per idle chunk, then
 * one separately scheduled filter — so ordinary interaction and the Stage's
 * presented frame are never starved by an optical rebuild. Each unit checks the
 * accepted-content epoch before it runs and again before it publishes; a capture
 * built from two different worlds is never installed.
 */
import { CubeReflectionMapping, HalfFloatType, LinearFilter, LinearSRGBColorSpace } from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import { beginCaptureScope, type CaptureScopeOwner } from '../capture-scope';
import {
	boundsDistance,
	type LocalBounds3,
} from '../reflection/local-reflection-geometry';
import { restoreRenderer, saveRenderer } from './local-reflection-capture-basis';
import {
	LOCAL_REFLECTION_FACE_SIZE,
	LOCAL_REFLECTION_FAR_MARGIN,
	type LocalCapturePlan,
} from './local-reflection-capture-constants';
import {
	captureAbortError,
	captureLocalFaces,
} from './local-reflection-capture-faces';
import {
	LocalProduct,
	cubeBytes,
} from './local-reflection-product';
import {
	PMREM_BYTES,
	createLocalPmremFilter,
} from './local-reflection-pmrem';
import type {
	InstalledReflection,
	ReflectionTarget,
} from './reflection-store';

export {
	LOCAL_REFLECTION_FACE_ORDER,
	LOCAL_REFLECTION_FACE_SIZE,
	LOCAL_REFLECTION_FAR_MARGIN,
	LOCAL_REFLECTION_NEAR,
	type LocalCapturePlan,
	type LocalReflectionFace,
	type LocalReflectionFaces,
} from './local-reflection-capture-constants';
export { localCaptureFace } from './local-reflection-capture-basis';
export { localReflectionLiveProducts } from './local-reflection-product';

export type LocalCaptureStats = {
	readonly captures: number;
	readonly faces: number;
	readonly filterRuns: number;
	readonly filterMs: number;
	readonly cancelledFaces: number;
	readonly staleCaptures: number;
	readonly installs: number;
	readonly peakLiveBytes: number;
	readonly liveBytes: number;
	readonly liveTargets: number;
	readonly lastOriginChoice: string | null;
	readonly lastFar: number | null;
};

export type LocalCaptureDeps = {
	readonly renderer: () => WebGPURenderer | null;
	readonly backend: () => 'webgpu' | 'webgl2';
	readonly scene: () => import('three').Scene | null;
	/** Registered optical participants; only these are tagged for the capture. */
	readonly captureRoots: () => readonly import('three').Object3D[];
	/** The accepted-content epoch; a change between faces cancels the build. */
	readonly epoch: () => number;
	readonly captureScope: () => CaptureScopeOwner | null;
	readonly onStats?: (stats: LocalCaptureStats) => void;
};

function idleChunk(): Promise<void> {
	return new Promise((resolve) => {
		const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback : null;
		if (idle !== null) {
			idle(() => resolve(), { timeout: 250 });
			return;
		}
		setTimeout(resolve, 0);
	});
}

export function createLocalReflectionCapture(deps: LocalCaptureDeps) {
	let stats: LocalCaptureStats = {
		captures: 0,
		faces: 0,
		filterRuns: 0,
		filterMs: 0,
		cancelledFaces: 0,
		staleCaptures: 0,
		installs: 0,
		peakLiveBytes: 0,
		liveBytes: 0,
		liveTargets: 0,
		lastOriginChoice: null,
		lastFar: null,
	};
	let peakLiveBytes = 0;
	let pmremFilter: ReturnType<typeof createLocalPmremFilter> | null = null;

	function publish(): void {
		deps.onStats?.(stats);
	}

	function addLive(bytes: number): void {
		stats = { ...stats, liveBytes: stats.liveBytes + bytes, liveTargets: stats.liveTargets + 1 };
		peakLiveBytes = Math.max(peakLiveBytes, stats.liveBytes);
		stats = { ...stats, peakLiveBytes };
	}

	function removeLive(bytes: number): void {
		stats = {
			...stats,
			liveBytes: Math.max(0, stats.liveBytes - bytes),
			liveTargets: Math.max(0, stats.liveTargets - 1),
		};
	}

	return {
		request(plan: LocalCapturePlan) {
			return {
				key: plan.key,
				acceptedKey: plan.key,
				realize: async (signal: AbortSignal) => {
					const renderer = deps.renderer();
					const scene = deps.scene();
					if (renderer === null || scene === null) throw new Error('no local capture canvas');
					await renderer.init();
					if (signal.aborted) throw captureAbortError();
					const expectedEpoch = deps.epoch();
					stats = {
						...stats,
						lastOriginChoice: plan.originChoice,
						lastFar: plan.far,
					};
					const cube = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE, {
						minFilter: LinearFilter,
						magFilter: LinearFilter,
						generateMipmaps: false,
						type: HalfFloatType,
						colorSpace: LinearSRGBColorSpace,
						depthBuffer: true,
						samples: 0,
					});
					cube.texture.mapping = CubeReflectionMapping;
					cube.texture.name = 'LocalReflectionCapture';
					addLive(cubeBytes(LOCAL_REFLECTION_FACE_SIZE));
					publish();
					const saved = saveRenderer(renderer);
					const scope = beginCaptureScope(deps.captureScope(), 'local-reflection-capture');
					let pmrem: CubeRenderTarget | null = null;
					let pmremCounted = false;
					let installed: LocalProduct | null = null;
					try {
						await captureLocalFaces({
							renderer,
							scene,
							plan,
							cube,
							signal,
							expectedEpoch,
							epoch: deps.epoch,
							captureRoots: deps.captureRoots,
							addLive,
							removeLive,
							onFace: () => {
								stats = { ...stats, faces: stats.faces + 1 };
							},
							onCancelledFace: () => {
								stats = { ...stats, cancelledFaces: stats.cancelledFaces + 1 };
							},
						});
						stats = { ...stats, captures: stats.captures + 1 };
						// The filter is its own bounded unit: yield first so a gesture or a
						// due presented frame is not blocked by starting it.
						await idleChunk();
						if (signal.aborted || deps.epoch() !== expectedEpoch) throw captureAbortError();
						pmremFilter ??= createLocalPmremFilter(renderer);
						const started = performance.now();
						pmrem = await pmremFilter.filter(cube);
						const filterMs = performance.now() - started;
						stats = {
							...stats,
							filterRuns: stats.filterRuns + 1,
							filterMs: stats.filterMs + filterMs,
						};
						pmrem.texture.name = 'LocalReflectionPMREM';
						addLive(PMREM_BYTES);
						pmremCounted = true;
						if (signal.aborted || deps.epoch() !== expectedEpoch) {
							stats = { ...stats, staleCaptures: stats.staleCaptures + 1 };
							throw captureAbortError();
						}
						installed = new LocalProduct(
							renderer,
							deps.backend(),
							cube,
							pmrem,
							{
								kind: 'local',
								box: plan.box,
								origin: plan.origin,
								contentKey: plan.contentKey,
							},
							() => {
								// One cube and one PMREM, counted as two allocations; each is a
								// separate live-target decrement even though both go together.
								removeLive(cubeBytes(LOCAL_REFLECTION_FACE_SIZE));
								removeLive(PMREM_BYTES);
								publish();
							},
							(pmremTarget) => pmremFilter?.release(pmremTarget),
						);
						stats = { ...stats, installs: stats.installs + 1 };
						peakLiveBytes = Math.max(peakLiveBytes, stats.liveBytes);
						stats = { ...stats, peakLiveBytes };
						publish();
						return installed satisfies InstalledReflection & ReflectionTarget;
					} catch (error) {
						// Anything not transferred to a product is released here, exactly
						// once; a late face or a late filter can never publish into a newer
						// accepted world.
						if (installed !== null) {
							installed.dispose();
						} else {
							if (pmrem !== null) pmremFilter?.release(pmrem);
							cube.dispose();
							if (pmremCounted) removeLive(PMREM_BYTES);
							removeLive(cubeBytes(LOCAL_REFLECTION_FACE_SIZE));
							publish();
						}
						throw error;
					} finally {
						scope();
						restoreRenderer(renderer, saved);
					}
				},
			};
		},
		stats(): LocalCaptureStats {
			return stats;
		},
		dispose(): void {
			publish();
			pmremFilter?.dispose();
			pmremFilter = null;
		},
	};
}

export type LocalReflectionCapture = ReturnType<typeof createLocalReflectionCapture>;

/** The far plane: the farthest registered participant corner plus one metre. */
export function localCaptureFar(origin: readonly [number, number, number], bounds: readonly LocalBounds3[]): number {
	let farthest = 2;
	for (const bound of bounds) farthest = Math.max(farthest, boundsDistance(origin, bound));
	return farthest + LOCAL_REFLECTION_FAR_MARGIN;
}
