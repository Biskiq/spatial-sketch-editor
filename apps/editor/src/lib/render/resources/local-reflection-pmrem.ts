/**
 * The local capture's PMREM filter and its bounded target pool.
 *
 * Two filters live here:
 * - the public monolithic `fromCubemap` filter is the incumbent and compatibility
 *   fallback;
 * - a sliced r187 filter captures the retained linear cube into the generator's
 *   private source target, then advances r187's own per-level arithmetic over
 *   bounded mip ranges into a staged target. Each step saves and restores the
 *   renderer state, checks the accepted capture epoch, recipe and device
 *   generation before submission and again before handing over a complete lease,
 *   and never writes a target a previous draw still leases. Cancelled targets
 *   are dropped through the existing GPU retirement queue.
 *
 * The pool owns the targets it hands to products; allocation is public and no
 * generator internals are patched. The generator's own source target is
 * registered as scratch for its lifetime.
 */
import type { CubeRenderTarget, WebGPURenderer } from 'three/webgpu';
import { CubeRenderTarget as CubeTarget, PMREMGenerator } from 'three/webgpu';
import { HalfFloatType, LinearMipmapLinearFilter, LinearSRGBColorSpace, type Texture } from 'three';
import {
	beginLinearCapture,
	restoreRenderer,
	saveRenderer,
} from './local-reflection-capture-basis';
import type { createGpuRetirement } from './reflection-retirement';
import type {
	ReflectionResourceLedger,
	ReflectionResourceToken,
} from './reflection-resource-ledger';

const PMREM_SIZE = 256;
const PMREM_MAX_LOD = 5;
const PMREM_LEVEL_COUNT = PMREM_MAX_LOD + 1;

/** The published mip chain: 256² through 8², six faces, RGBA half. */
function pmremBytes(): number {
	let total = 0;
	for (let level = PMREM_SIZE; level >= 8; level >>= 1) total += level * level * 6 * 8;
	return total;
}

/** The generator's internal 256² source cube, with its depth buffer. */
export const PMREM_SCRATCH_BYTES = PMREM_SIZE * PMREM_SIZE * 6 * 8 * 2;
export const PMREM_BYTES = pmremBytes();
const POOL_LIMIT = 2;

type Pooled = { target: CubeRenderTarget; token: ReflectionResourceToken };

export type FilteredPmrem = {
	readonly target: CubeRenderTarget;
	readonly token: ReflectionResourceToken;
};

export type PmremSlice =
	| { readonly kind: 'source' }
	| { readonly kind: 'levels'; readonly first: number; readonly end: number };

export type LocalPmremGuards = {
	/** True while the capture epoch, recipe, device generation and token match. */
	readonly isCurrent: () => boolean;
	readonly reason?: () => string;
};

export type SlicedFilterStep =
	| {
			readonly status: 'progress';
			readonly slice: PmremSlice;
			readonly completed: number;
			readonly total: number;
	  }
	| {
			readonly status: 'complete';
			readonly filtered: FilteredPmrem;
			readonly completed: number;
			readonly total: number;
	  }
	| {
			readonly status: 'cancelled';
			readonly reason: string;
			readonly completed: number;
			readonly total: number;
	  };

export type LocalPmremSlicedJob = {
	readonly slices: readonly PmremSlice[];
	readonly nextSlice: number;
	readonly done: boolean;
	readonly cancelled: boolean;
	/** True once the final step handed a complete target to its caller. */
	readonly handedOff: boolean;
	step(): SlicedFilterStep;
	/** Re-check guards immediately before the complete lease is swapped in. */
	verify(): boolean;
	result(): FilteredPmrem | null;
	cancel(reason?: string): void;
};

/** The bounded schedule: one source conversion, then mip ranges. */
export function pmremSlices(
	levelCount = PMREM_LEVEL_COUNT,
	lodsPerSlice = 1,
): readonly PmremSlice[] {
	const step = Math.max(1, Math.floor(lodsPerSlice));
	const slices: PmremSlice[] = [{ kind: 'source' }];
	for (let first = 0; first < levelCount; first += step) {
		slices.push({ kind: 'levels', first, end: Math.min(levelCount, first + step) });
	}
	return slices;
}

export type SlicedPmremScheduleOptions = {
	readonly slices?: readonly PmremSlice[];
	readonly guards: LocalPmremGuards;
	readonly acquire: () => FilteredPmrem;
	/** Render one bounded slice into the staged target. */
	readonly runSlice: (slice: PmremSlice, filtered: FilteredPmrem) => void;
	/**
	 * Drop a cancelled/failed staged target through the retirement owner. The
	 * target must never be destroyed synchronously while submitted work may use it.
	 */
	readonly drop: (filtered: FilteredPmrem) => void;
};

/**
 * Pure scheduling core for sliced filtering. It owns one staged target, checks
 * guards before and after every slice, drops the target exactly once on
 * cancellation/failure, and hands it over exactly once when complete.
 */
export function createSlicedPmremSchedule(
	options: SlicedPmremScheduleOptions,
): LocalPmremSlicedJob {
	const slices = options.slices ?? pmremSlices();
	const filtered = options.acquire();
	let next = 0;
	let state: 'active' | 'done' | 'cancelled' = 'active';
	let dropped = false;
	let handedOff = false;
	let cancelReason = 'cancelled';

	function drop(): void {
		if (dropped || handedOff) return;
		dropped = true;
		options.drop(filtered);
	}

	function cancel(reason = 'cancelled'): void {
		if (state === 'done') return;
		cancelReason = reason;
		state = 'cancelled';
		drop();
	}

	function guardReason(): string {
		return options.guards.reason?.() ?? 'stale';
	}

	function step(): SlicedFilterStep {
		if (state === 'cancelled') {
			return { status: 'cancelled', reason: cancelReason, completed: next, total: slices.length };
		}
		if (state === 'done') {
			return { status: 'complete', filtered, completed: next, total: slices.length };
		}
		if (!options.guards.isCurrent()) {
			cancel(guardReason());
			return { status: 'cancelled', reason: cancelReason, completed: next, total: slices.length };
		}
		const slice = slices[next];
		if (slice === undefined) {
			state = 'done';
			handedOff = true;
			return { status: 'complete', filtered, completed: next, total: slices.length };
		}
		try {
			options.runSlice(slice, filtered);
		} catch (error) {
			cancel('filter-error');
			throw error;
		}
		next += 1;
		// A cancellation that arrives during a synchronous GPU submission may not
		// preempt it; check again as soon as it returns and drop the staged target.
		if (!options.guards.isCurrent()) {
			cancel(guardReason());
			return { status: 'cancelled', reason: cancelReason, completed: next, total: slices.length };
		}
		if (next === slices.length) {
			state = 'done';
			handedOff = true;
			return { status: 'complete', filtered, completed: next, total: slices.length };
		}
		return { status: 'progress', slice, completed: next, total: slices.length };
	}

	return {
		slices,
		get nextSlice() {
			return next;
		},
		get done() {
			return state === 'done';
		},
		get cancelled() {
			return state === 'cancelled';
		},
		get handedOff() {
			return handedOff;
		},
		step,
		verify() {
			return state === 'done' && handedOff && !dropped && options.guards.isCurrent();
		},
		result() {
			return state === 'done' && handedOff && !dropped ? filtered : null;
		},
		cancel,
	};
}

type PMREMPrivate = PMREMGenerator & {
	_cubeSize: number;
	_sourceTarget: CubeRenderTarget | null;
	_setSize(size: number): void;
	_textureToCubemap(texture: Texture): void;
	_applyPMREM(target: CubeRenderTarget): void;
	_renderCube(target: CubeRenderTarget, lod: number, material: unknown): void;
};

export type LocalPmremFilterOptions = {
	/** Disable slicing for the monolithic incumbent/fallback. */
	readonly sliced?: boolean;
	/** Mip levels per slice; 1 is the most responsive bounded unit. */
	readonly lodsPerSlice?: number;
};

export function createLocalPmremFilter(
	renderer: WebGPURenderer,
	ledger: ReflectionResourceLedger,
	beginScope: () => () => void,
	retirement: ReturnType<typeof createGpuRetirement>,
	options: LocalPmremFilterOptions = {},
) {
	let generator: PMREMGenerator | null = null;
	let scratch: ReflectionResourceToken | null = null;
	let disposed = false;
	let activeJob: LocalPmremSlicedJob | null = null;
	const pool: Pooled[] = [];

	function createTarget(): CubeRenderTarget {
		const target = new CubeTarget(PMREM_SIZE, {
			minFilter: LinearMipmapLinearFilter,
			generateMipmaps: false,
			type: HalfFloatType,
			colorSpace: LinearSRGBColorSpace,
			depthBuffer: false,
		});
		for (let lod = 0; lod <= PMREM_MAX_LOD; lod += 1) {
			const size = PMREM_SIZE >> lod;
			(target.texture as unknown as { mipmaps: { width: number; height: number }[] }).mipmaps.push({
				width: size,
				height: size,
			});
		}
		target.texture.name = 'LocalReflectionPMREM';
		target.texture.isPMREMTexture = true;
		return target;
	}

	function ensureGenerator(): PMREMGenerator {
		if (generator !== null) return generator;
		generator = new PMREMGenerator(renderer);
		scratch = ledger.track(PMREM_SCRATCH_BYTES, 'scratch', 'PMREM generator source');
		return generator;
	}

	function acquire(): FilteredPmrem {
		const recycled = pool.pop();
		if (recycled !== undefined) {
			recycled.token.transition('staging');
			return recycled;
		}
		const target = createTarget();
		return { target, token: ledger.track(PMREM_BYTES, 'staging', 'PMREM filter target') };
	}

	function drop(filtered: FilteredPmrem): void {
		// A failed or cancelled filter may already have submitted partial work.
		// Retire its target through the queue rather than destroying it here and
		// never return it to the idle pool as if it were a clean target.
		const token = filtered.token;
		if (token.kind !== 'pending-retirement') token.transition('pending-retirement');
		retirement.retire(() => {
			filtered.target.dispose();
			token.release();
		});
	}

	function release(filtered: FilteredPmrem): void {
		filtered.token.transition('pending-retirement');
		retirement.retire(() => {
			if (!disposed && pool.length < POOL_LIMIT) {
				pool.push({ target: filtered.target, token: filtered.token });
				filtered.token.transition('pooled');
				return;
			}
			filtered.target.dispose();
			filtered.token.release();
		});
	}

	function monolithic(cube: CubeRenderTarget): FilteredPmrem {
		if (disposed) throw new Error('local PMREM filter is disposed');
		const filtered = acquire();
		const saved = saveRenderer(renderer);
		const endScope = beginScope();
		try {
			const active = ensureGenerator();
			beginLinearCapture(renderer);
			active.fromCubemap(cube.texture, filtered.target);
			filtered.target.texture.name = 'LocalReflectionPMREM';
			filtered.target.texture.isPMREMTexture = true;
			return filtered;
		} catch (error) {
			drop(filtered);
			throw error;
		} finally {
			endScope();
			restoreRenderer(renderer, saved);
		}
	}

	function canSlice(): boolean {
		if (options.sliced === false || disposed) return false;
		const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend;
		// r187's per-mip cube rendering and backend cube-mip layout are WebGPU
		// properties. Other backends keep the public monolithic filter.
		if (backend?.isWebGPUBackend !== true) return false;
		const prototype = PMREMGenerator.prototype as unknown as Record<string, unknown>;
		return (
			typeof prototype._setSize === 'function' &&
			typeof prototype._textureToCubemap === 'function' &&
			typeof prototype._applyPMREM === 'function' &&
			typeof prototype._renderCube === 'function'
		);
	}

	function runSlicedSlice(
		slice: PmremSlice,
		filtered: FilteredPmrem,
		cube: CubeRenderTarget,
	): void {
		const saved = saveRenderer(renderer);
		const endScope = beginScope();
		try {
			const active = ensureGenerator() as PMREMPrivate;
			beginLinearCapture(renderer);
			if (slice.kind === 'source') {
				active._setSize(PMREM_SIZE);
				active._textureToCubemap(cube.texture);
			} else {
				const original = active._renderCube;
				// Re-run r187's own _applyPMREM arithmetic; only the bounded mip
				// range renders into this staged target. Every level is independent
				// in r187 (all read the source cube), so sliced and monolithic results
				// are texel-identical.
				active._renderCube = function patched(
					this: PMREMGenerator,
					target: CubeRenderTarget,
					lod: number,
					material: unknown,
				): void {
					if (lod >= slice.first && lod < slice.end) {
						original.call(this, target, lod, material);
					}
				};
				try {
					active._applyPMREM(filtered.target);
				} finally {
					active._renderCube = original;
				}
				filtered.target.texture.name = 'LocalReflectionPMREM';
				filtered.target.texture.isPMREMTexture = true;
			}
		} finally {
			endScope();
			restoreRenderer(renderer, saved);
		}
	}

	return {
		/** One synchronous incumbent filter unit: no renderer state survives. */
		filter(cube: CubeRenderTarget): FilteredPmrem {
			return monolithic(cube);
		},
		/**
		 * Begin a bounded sliced filter. Without WebGPU/r187 slice support this
		 * returns a one-step monolithic job, so the incumbent stays the fallback.
		 */
		beginFilter(cube: CubeRenderTarget, guards: LocalPmremGuards): LocalPmremSlicedJob {
			if (disposed) throw new Error('local PMREM filter is disposed');
			// One generator/job at a time: cancel an unfinished previous staging job
			// so it can never mix slices from two captures in the shared source cube.
			if (activeJob !== null && !activeJob.done && !activeJob.cancelled)
				activeJob.cancel('superseded');
			let job: LocalPmremSlicedJob;
			if (canSlice()) {
				job = createSlicedPmremSchedule({
					slices: pmremSlices(PMREM_LEVEL_COUNT, options.lodsPerSlice ?? 1),
					guards,
					acquire,
					runSlice: (slice, filtered) => runSlicedSlice(slice, filtered, cube),
					drop,
				});
			} else {
				// Compatibility fallback: the public monolithic filter is one bounded
				// unit but still checks guards before submission and before handover.
				let staged: FilteredPmrem | null = null;
				let next = 0;
				let done = false;
				let cancelled = false;
				let handed = false;
				let reason = 'cancelled';
				const slices: readonly PmremSlice[] = [{ kind: 'source' }];
				const cancel = (nextReason = 'cancelled') => {
					if (done) return;
					reason = nextReason;
					cancelled = true;
					if (staged !== null) {
						const target = staged;
						staged = null;
						drop(target);
					}
				};
				job = {
					slices,
					get nextSlice() {
						return next;
					},
					get done() {
						return done;
					},
					get cancelled() {
						return cancelled;
					},
					get handedOff() {
						return handed;
					},
					step() {
						if (cancelled) return { status: 'cancelled', reason, completed: next, total: 1 };
						if (done && staged !== null) {
							return { status: 'complete', filtered: staged, completed: 1, total: 1 };
						}
						if (!guards.isCurrent()) {
							cancel(guards.reason?.() ?? 'stale');
							return { status: 'cancelled', reason, completed: next, total: 1 };
						}
						try {
							staged = monolithic(cube);
						} catch (error) {
							cancel('filter-error');
							throw error;
						}
						next = 1;
						if (!guards.isCurrent()) {
							cancel(guards.reason?.() ?? 'stale');
							return { status: 'cancelled', reason, completed: next, total: 1 };
						}
						done = true;
						handed = true;
						return { status: 'complete', filtered: staged, completed: 1, total: 1 };
					},
					verify() {
						return done && handed && staged !== null && guards.isCurrent();
					},
					result() {
						return done && handed ? staged : null;
					},
					cancel,
				};
			}
			activeJob = job;
			return {
				...job,
				get slices() {
					return job.slices;
				},
				get nextSlice() {
					return job.nextSlice;
				},
				get done() {
					return job.done;
				},
				get cancelled() {
					return job.cancelled;
				},
				get handedOff() {
					return job.handedOff;
				},
				step() {
					const result = job.step();
					if (result.status === 'complete' && activeJob === job) activeJob = null;
					if (result.status === 'cancelled' && activeJob === job) activeJob = null;
					return result;
				},
				verify: () => job.verify(),
				result: () => job.result(),
				cancel(reason) {
					job.cancel(reason);
					if (activeJob === job) activeJob = null;
				},
			};
		},
		/** True when the bounded r187 sliced path is available on this renderer. */
		slicedCapable: () => canSlice(),
		/** Retire a staged target that was never installed (guards changed at handover). */
		drop,
		release,
		dispose(): Promise<void> {
			if (disposed) return retirement.settled();
			disposed = true;
			if (activeJob !== null) {
				activeJob.cancel('disposed');
				activeJob = null;
			}
			// Pool entries are no longer bound to a material, but a render that
			// submitted before the replacement binding may still reference one.
			// Retire them through the submitted queue like an active target.
			for (const entry of pool.splice(0)) {
				entry.token.transition('pending-retirement');
				retirement.retire(() => {
					entry.target.dispose();
					entry.token.release();
				});
			}
			const active = generator;
			const source = scratch;
			generator = null;
			scratch = null;
			if (active !== null || source !== null) {
				source?.transition('pending-retirement');
				retirement.retire(() => {
					active?.dispose();
					source?.release();
				});
			}
			return retirement.settled();
		},
	};
}
