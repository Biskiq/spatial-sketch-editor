/**
 * The local reflection capture: a bounded six-face HDR capture, one installed
 * PMREM filter, and the retained scene-linear cube an inspection transfer reads.
 *
 * Work is six independent face units plus one synchronous filter unit. Each unit
 * saves, mutates and restores its own renderer/scene state before returning to
 * the event loop. The accepted-content epoch is checked before every face and
 * again before publication; a capture built from two different worlds is never
 * installed.
 */
import { CubeReflectionMapping, HalfFloatType, LinearFilter, LinearSRGBColorSpace } from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import { beginCaptureScope, type CaptureScopeOwner } from '../capture-scope';
import { boundsDistance, type LocalBounds3 } from '../reflection/local-reflection-geometry';
import {
	LOCAL_REFLECTION_FACE_SIZE,
	LOCAL_REFLECTION_FAR_MARGIN,
	type LocalCapturePlan,
} from './local-reflection-capture-constants';
import { captureAbortError, captureLocalFaces } from './local-reflection-capture-faces';
import { LocalProduct, cubeBytes } from './local-reflection-product';
import { createLocalPmremFilter } from './local-reflection-pmrem';
import {
	createReflectionResourceLedger,
	type ReflectionResourceStats,
} from './reflection-resource-ledger';
import type { InstalledReflection, ReflectionTarget } from './reflection-store';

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
	readonly pendingRetirements: number;
	readonly lastOriginChoice: string | null;
	readonly lastFar: number | null;
	readonly resources: ReflectionResourceStats;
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
	const ledger = createReflectionResourceLedger();
	let stats: Omit<LocalCaptureStats, 'peakLiveBytes' | 'liveBytes' | 'liveTargets' | 'resources'> = {
		captures: 0,
		faces: 0,
		filterRuns: 0,
		filterMs: 0,
		cancelledFaces: 0,
		staleCaptures: 0,
		installs: 0,
		pendingRetirements: 0,
		lastOriginChoice: null,
		lastFar: null,
	};
	let pmremFilter: ReturnType<typeof createLocalPmremFilter> | null = null;

	function currentStats(): LocalCaptureStats {
		const resources = ledger.stats();
		return {
			...stats,
			peakLiveBytes: resources.peakTotalBytes,
			// Live means bound to a product or in flight. A pooled filter target
			// is an idle reusable cache and the generator's source cube is scratch;
			// both remain visible in `resources` and are bounded by the pool limit.
			liveBytes:
				resources.activeBytes +
				resources.stagingBytes +
				resources.pendingRetirementBytes,
			liveTargets:
				resources.activeTargets +
				resources.stagingTargets +
				resources.pendingRetirementTargets,
			pendingRetirements: resources.pendingRetirementTargets,
			resources,
		};
	}

	function publish(): void {
		deps.onStats?.(currentStats());
	}

	function filterFor(renderer: WebGPURenderer) {
		pmremFilter ??= createLocalPmremFilter(renderer, ledger, () =>
			beginCaptureScope(deps.captureScope(), 'local-reflection-filter'),
		);
		return pmremFilter;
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
					const cubeResource = ledger.track(
						cubeBytes(LOCAL_REFLECTION_FACE_SIZE),
						'staging',
						'local capture cube',
					);
					publish();
					let filtered: ReturnType<ReturnType<typeof filterFor>['filter']> | null = null;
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
							captureScope: deps.captureScope,
							ledger,
							onFace: () => {
								stats = { ...stats, faces: stats.faces + 1 };
								publish();
							},
							onCancelledFace: () => {
								stats = { ...stats, cancelledFaces: stats.cancelledFaces + 1 };
							},
						});
						stats = { ...stats, captures: stats.captures + 1 };
						// The filter is its own bounded synchronous unit: yield first so a
						// gesture or a due presented frame is not blocked by starting it.
						await idleChunk();
						if (signal.aborted || deps.epoch() !== expectedEpoch) throw captureAbortError();
						const activeFilter = filterFor(renderer);
						const started = performance.now();
						filtered = activeFilter.filter(cube);
						const filterMs = performance.now() - started;
						stats = {
							...stats,
							filterRuns: stats.filterRuns + 1,
							filterMs: stats.filterMs + filterMs,
						};
						if (signal.aborted || deps.epoch() !== expectedEpoch) {
							stats = { ...stats, staleCaptures: stats.staleCaptures + 1 };
							throw captureAbortError();
						}
						installed = new LocalProduct(
							renderer,
							deps.backend(),
							cube,
							filtered.target,
							{
								kind: 'local',
								box: plan.box,
								origin: plan.origin,
								contentKey: plan.contentKey,
							},
							{
								ledger,
								cube: cubeResource,
								pmrem: filtered.token,
								releasePmrem: (target, resource) => activeFilter.release({ target, token: resource }),
								onReleased: publish,
							},
						);
						stats = { ...stats, installs: stats.installs + 1 };
						publish();
						return installed satisfies InstalledReflection & ReflectionTarget;
					} catch (error) {
						// Anything not transferred to a product is released here, exactly
						// once; a late face or a late filter can never publish into a newer
						// accepted world.
						if (installed !== null) {
							installed.dispose();
						} else {
							if (filtered !== null) filterFor(renderer).release(filtered);
							cube.dispose();
							cubeResource.release();
							publish();
						}
						throw error;
					}
				},
			};
		},
		stats(): LocalCaptureStats {
			return currentStats();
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
export function localCaptureFar(
	origin: readonly [number, number, number],
	bounds: readonly LocalBounds3[],
): number {
	let farthest = 2;
	for (const bound of bounds) farthest = Math.max(farthest, boundsDistance(origin, bound));
	return farthest + LOCAL_REFLECTION_FAR_MARGIN;
}
