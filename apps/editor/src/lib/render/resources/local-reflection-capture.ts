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
import type { OpticalCoordinator, OpticalWorkToken } from '../optics/coordinator';
import type { Epoch } from '../optics/types';
import { beginCaptureScope, type CaptureScopeOwner } from '../capture-scope';
import { boundsDistance, type LocalBounds3 } from '../reflection/local-reflection-geometry';
import {
	LOCAL_REFLECTION_FACE_SIZE,
	LOCAL_REFLECTION_FAR_MARGIN,
	type LocalCapturePlan,
} from './local-reflection-capture-constants';
import { captureAbortError, captureLocalFaces } from './local-reflection-capture-faces';
import { LocalProduct, cubeBytes } from './local-reflection-product';
import {
	createLocalPmremFilter,
	type FilteredPmrem,
	type LocalPmremGuards,
	type LocalPmremSlicedJob,
	type SlicedFilterStep,
} from './local-reflection-pmrem';
import { createGpuRetirement } from './reflection-retirement';
import {
	createReflectionResourceLedger,
	type ReflectionResourceLedger,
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
	/** Bounded mip-range slices submitted by the sliced filter. */
	readonly filterSlices: number;
	/** Runs that advanced through the sliced path. */
	readonly slicedFilterRuns: number;
	/** Runs that used the public monolithic fallback. */
	readonly fallbackFilterRuns: number;
	/** Filter jobs dropped before publication by cancellation or supersession. */
	readonly cancelledFilters: number;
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
	/** Per-Canvas optical scheduling authority over all LF producers. */
	readonly coordinator?: OpticalCoordinator;
	/**
	 * Accepted request identity for coordinator admission: project epoch, F4
	 * revision, dependency signature and renderer device generation. Omitted in
	 * legacy/harness wiring, where the capture uses the local guards directly.
	 */
	readonly admission?: () => {
		readonly project: string;
		readonly epoch: Epoch;
		readonly acceptedRevision: string;
		readonly dependencySignature: string;
		readonly deviceGeneration: number;
	};
	readonly onStats?: (stats: LocalCaptureStats) => void;
	/** Yield seam for deterministic lifecycle tests; defaults to an idle chunk. */
	readonly yieldUnit?: () => Promise<void>;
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

async function waitForRetirement(retirement: GpuRetirement, signal: AbortSignal): Promise<void> {
	if (retirement.pending() === 0) return;
	if (signal.aborted) throw captureAbortError();
	await new Promise<void>((resolve, reject) => {
		const onAbort = () => reject(captureAbortError());
		signal.addEventListener('abort', onAbort, { once: true });
		void retirement.settled().then(
			() => {
				signal.removeEventListener('abort', onAbort);
				resolve();
			},
			(error) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}

type CaptureStatCounters = Omit<
	LocalCaptureStats,
	'peakLiveBytes' | 'liveBytes' | 'liveTargets' | 'resources'
>;

type PmremFilter = ReturnType<typeof createLocalPmremFilter>;
type GpuRetirement = ReturnType<typeof createGpuRetirement>;

function createCaptureCube(ledger: ReflectionResourceLedger) {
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
	return { cube, cubeResource };
}

async function realizeLocalCapture(context: {
	readonly plan: LocalCapturePlan;
	readonly signal: AbortSignal;
	readonly deps: LocalCaptureDeps;
	readonly ledger: ReflectionResourceLedger;
	readonly products: Set<LocalProduct>;
	readonly isDisposed: () => boolean;
	readonly filterFor: (renderer: WebGPURenderer) => PmremFilter;
	readonly yieldUnit: () => Promise<void>;
	readonly retireFor: (renderer: WebGPURenderer) => GpuRetirement;
	readonly updateStats: (patch: (current: CaptureStatCounters) => CaptureStatCounters) => void;
	readonly publish: () => void;
}): Promise<InstalledReflection & ReflectionTarget> {
	const {
		plan,
		signal: requestSignal,
		deps,
		ledger,
		products,
		isDisposed,
		filterFor,
		yieldUnit,
		retireFor,
		updateStats,
		publish,
	} = context;
	if (isDisposed()) throw captureAbortError();
	const renderer = deps.renderer();
	const scene = deps.scene();
	if (renderer === null || scene === null) throw new Error('no local capture canvas');
	await renderer.init();
	if (isDisposed() || requestSignal.aborted) throw captureAbortError();
	const coordinator = deps.coordinator ?? null;
	const admission = coordinator !== null ? deps.admission?.() : undefined;
	const token: OpticalWorkToken | null =
		coordinator !== null && admission !== undefined
			? coordinator.open({
					...admission,
					producer: 'local-reflection',
					producerVersion: 'lf3-sliced/1',
					coverage: 'qualified-local-room',
					resolution: LOCAL_REFLECTION_FACE_SIZE,
					purpose: 'coarse',
				})
			: null;
	const closeToken = (): void => {
		if (token !== null) coordinator?.close(token);
	};
	const signal = token !== null ? AbortSignal.any([requestSignal, token.signal]) : requestSignal;
	if (isDisposed() || signal.aborted) {
		closeToken();
		throw captureAbortError();
	}
	const expectedEpoch = deps.epoch();
	const tokenCurrent = (): boolean =>
		token === null || (coordinator !== null && coordinator.isCurrent(token));
	const guards: LocalPmremGuards = {
		isCurrent: () =>
			!isDisposed() && !signal.aborted && deps.epoch() === expectedEpoch && tokenCurrent(),
		reason: () =>
			signal.aborted
				? 'capture-aborted'
				: deps.epoch() !== expectedEpoch
					? 'accepted-epoch-changed'
					: 'stale-filter-token',
	};
	updateStats((current) => ({
		...current,
		lastOriginChoice: plan.originChoice,
		lastFar: plan.far,
	}));
	const retirement = retireFor(renderer);
	if (retirement.pending() > 0) {
		try {
			await waitForRetirement(retirement, signal);
			if (isDisposed() || signal.aborted || deps.epoch() !== expectedEpoch)
				throw captureAbortError();
		} catch (error) {
			closeToken();
			throw error;
		}
	}
	const { cube, cubeResource } = createCaptureCube(ledger);
	publish();
	let activeFilter: PmremFilter | null = null;
	let filtered: FilteredPmrem | null = null;
	let installed: LocalProduct | null = null;
	let filterCancellationCounted = false;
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
			yieldUnit,
			schedule:
				coordinator !== null && token !== null
					? async (draw) => {
							const outcome = await coordinator.submit(token, {
								kind: 'gpu',
								producer: 'local-reflection-capture',
								keepAlive: true,
								current: () => !signal.aborted && deps.epoch() === expectedEpoch,
								run: draw,
							});
							if (outcome.status !== 'completed') return false;
							return guards.isCurrent();
						}
					: undefined,
			onFace: () => {
				updateStats((current) => ({ ...current, faces: current.faces + 1 }));
				publish();
			},
			onCancelledFace: () => {
				updateStats((current) => ({ ...current, cancelledFaces: current.cancelledFaces + 1 }));
			},
			retire: (release) => retireFor(renderer).retire(release),
		});
		updateStats((current) => ({ ...current, captures: current.captures + 1 }));
		// The filter is its own bounded synchronous unit: yield first so a
		// gesture or a due presented frame is not blocked by starting it.
		await yieldUnit();
		if (signal.aborted || deps.epoch() !== expectedEpoch) throw captureAbortError();
		if (retirement.pending() > 0) {
			await waitForRetirement(retirement, signal);
			if (isDisposed() || signal.aborted || deps.epoch() !== expectedEpoch)
				throw captureAbortError();
		}
		activeFilter = filterFor(renderer);
		const started = performance.now();
		let slices = 0;
		let usedSliced = false;
		const runMonolithic = async (): Promise<FilteredPmrem> => {
			if (coordinator !== null && token !== null) {
				const outcome = await coordinator.submit(token, {
					kind: 'gpu',
					producer: 'local-reflection-filter',
					keepAlive: true,
					current: () => guards.isCurrent(),
					run: () => {
						if (!guards.isCurrent()) throw captureAbortError();
						return activeFilter!.filter(cube);
					},
				});
				if (outcome.status !== 'completed') throw captureAbortError();
				return outcome.value;
			}
			return activeFilter!.filter(cube);
		};
		const runSliced = async (job: LocalPmremSlicedJob): Promise<FilteredPmrem> => {
			while (!job.done && !job.cancelled) {
				if (!guards.isCurrent()) throw captureAbortError();
				let step: SlicedFilterStep;
				if (coordinator !== null && token !== null) {
					const outcome = await coordinator.submit(token, {
						kind: 'gpu',
						producer: 'local-reflection-filter',
						keepAlive: true,
						current: () => guards.isCurrent(),
						run: () => job.step(),
					});
					if (outcome.status !== 'completed') throw captureAbortError();
					step = outcome.value;
				} else {
					if (slices > 0) await yieldUnit();
					if (!guards.isCurrent()) throw captureAbortError();
					step = job.step();
				}
				slices += 1;
				if (step.status === 'cancelled') throw captureAbortError();
				if (step.status === 'complete') {
					if (!job.verify()) {
						// Verification happens immediately before swapping the complete
						// lease. The target was already handed off by the schedule, so it
						// must be retired here rather than leaked or returned to the pool.
						job.cancel('stale-before-install');
						if (step.filtered !== null) activeFilter!.drop(step.filtered);
						throw captureAbortError();
					}
					return step.filtered;
				}
				// Between bounded slices, return to the event loop so input and a
				// presented frame have priority even when coordinated.
				await yieldUnit();
			}
			if (job.cancelled) throw captureAbortError();
			const done = job.result();
			if (done === null || !job.verify()) {
				job.cancel('stale-before-install');
				if (done !== null) activeFilter!.drop(done);
				throw captureAbortError();
			}
			return done;
		};
		const beginFilter = (activeFilter as Partial<PmremFilter>).beginFilter;
		const slicedCapable =
			typeof (activeFilter as Partial<PmremFilter>).slicedCapable === 'function' &&
			activeFilter.slicedCapable();
		if (typeof beginFilter === 'function') {
			// WebGL2 and other non-WebGPU backends expose the same bounded job
			// interface, but it is a one-step compatibility filter there. Only count
			// a run as sliced when the backend actually supports the sliced path.
			usedSliced = slicedCapable;
			const job = beginFilter.call(activeFilter, cube, guards);
			try {
				filtered = await runSliced(job);
			} catch (error) {
				if (!job.handedOff) job.cancel('capture-failed');
				// Keep the public monolithic filter as the compatibility fallback for
				// a sliced-path failure when the accepted inputs are still current.
				if (!guards.isCurrent()) throw error;
				updateStats((current) => ({
					...current,
					fallbackFilterRuns: current.fallbackFilterRuns + 1,
				}));
				await yieldUnit();
				if (!guards.isCurrent()) throw captureAbortError();
				filtered = await runMonolithic();
				usedSliced = false;
			}
		} else {
			filtered = await runMonolithic();
		}
		const filterMs = performance.now() - started;
		updateStats((current) => ({
			...current,
			filterRuns: current.filterRuns + 1,
			filterMs: current.filterMs + filterMs,
			filterSlices: current.filterSlices + slices,
			slicedFilterRuns: current.slicedFilterRuns + (usedSliced ? 1 : 0),
		}));
		if (!guards.isCurrent()) {
			filterCancellationCounted = true;
			updateStats((current) => ({
				...current,
				staleCaptures: current.staleCaptures + 1,
				cancelledFilters: current.cancelledFilters + 1,
			}));
			throw captureAbortError();
		}
		const product = new LocalProduct(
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
				releasePmrem: (target, resource) => activeFilter!.release({ target, token: resource }),
				retire: (release) => retireFor(renderer).retire(release),
				onReleased: () => {
					products.delete(product);
					publish();
				},
			},
		);
		installed = product;
		products.add(product);
		updateStats((current) => ({ ...current, installs: current.installs + 1 }));
		publish();
		closeToken();
		return product;
	} catch (error) {
		// Anything not transferred to a product is released here, exactly
		// once; a late face or a late filter can never publish into a newer
		// accepted world.
		if (installed !== null) {
			installed.dispose();
		} else {
			if (activeFilter !== null && !filterCancellationCounted) {
				// A sliced/monolithic job dropped by cancellation, stale verification
				// or a failed unit before publication is counted once here.
				updateStats((current) => ({
					...current,
					cancelledFilters: current.cancelledFilters + 1,
				}));
			}
			if (filtered !== null) activeFilter?.release(filtered);
			// Earlier faces may still be in the submitted queue. The unfinished
			// cube is retired through the same owner as every other capture
			// target, never destroyed at the catch site.
			cubeResource.transition('pending-retirement');
			retireFor(renderer).retire(() => {
				cube.dispose();
				cubeResource.release();
				publish();
			});
		}
		closeToken();
		throw error;
	}
}

export function createLocalReflectionCapture(deps: LocalCaptureDeps) {
	const ledger = createReflectionResourceLedger();
	let stats: CaptureStatCounters = {
		captures: 0,
		faces: 0,
		filterRuns: 0,
		filterMs: 0,
		filterSlices: 0,
		slicedFilterRuns: 0,
		fallbackFilterRuns: 0,
		cancelledFilters: 0,
		cancelledFaces: 0,
		staleCaptures: 0,
		installs: 0,
		pendingRetirements: 0,
		lastOriginChoice: null,
		lastFar: null,
	};
	let pmremFilter: PmremFilter | null = null;
	let retirement: GpuRetirement | null = null;
	let disposed = false;
	let disposing: Promise<void> | null = null;
	const lifetime = new AbortController();
	const inFlight = new Set<Promise<unknown>>();
	const products = new Set<LocalProduct>();

	function currentStats(): LocalCaptureStats {
		const resources = ledger.stats();
		return {
			...stats,
			peakLiveBytes: resources.peakTotalBytes,
			// Live is the complete ledger, including the bounded idle pool and the
			// generator's scratch source. At capture disposal all five kinds reach
			// zero; during churn the kind breakdown remains available in `resources`.
			liveBytes: resources.totalBytes,
			liveTargets: resources.totalTargets,
			pendingRetirements: resources.pendingRetirementTargets,
			resources,
		};
	}

	function publish(): void {
		deps.onStats?.(currentStats());
	}

	function retireFor(renderer: WebGPURenderer): GpuRetirement {
		retirement ??= createGpuRetirement(renderer);
		return retirement;
	}

	function filterFor(renderer: WebGPURenderer): PmremFilter {
		if (disposed) throw new Error('local reflection capture is disposed');
		pmremFilter ??= createLocalPmremFilter(
			renderer,
			ledger,
			() => beginCaptureScope(deps.captureScope(), 'local-reflection-filter'),
			retireFor(renderer),
		);
		return pmremFilter;
	}

	return {
		request(plan: LocalCapturePlan) {
			return {
				key: plan.key,
				acceptedKey: plan.key,
				realize: (requestSignal: AbortSignal) => {
					const signal = AbortSignal.any([requestSignal, lifetime.signal]);
					const run = realizeLocalCapture({
						plan,
						signal,
						deps,
						ledger,
						products,
						isDisposed: () => disposed,
						filterFor,
						yieldUnit: deps.yieldUnit ?? idleChunk,
						retireFor,
						updateStats: (patch) => {
							stats = patch(stats);
						},
						publish,
					});
					const tracked = run.finally(() => {
						inFlight.delete(tracked);
					});
					inFlight.add(tracked);
					return tracked;
				},
			};
		},
		stats(): LocalCaptureStats {
			return currentStats();
		},
		dispose(): Promise<void> {
			if (disposing !== null) return disposing;
			disposed = true;
			lifetime.abort();
			publish();
			disposing = (async () => {
				// An in-flight realization owns a staging cube and may be between
				// faces. Abort it and wait for its catch path to retire that cube
				// before draining products, dismantling the filter, or resolving teardown.
				await Promise.allSettled([...inFlight]);
				await Promise.allSettled([...products].map((product) => product.drain()));
				const active = pmremFilter;
				pmremFilter = null;
				await active?.dispose();
				await retirement?.settled();
				publish();
			})();
			return disposing;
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
