/**
 * The per-Canvas reflection store.
 *
 * It owns at most three stable selections — the two P5 analytic choices and the
 * one LF3 local Room box — and one staging slot: builds are serialized, so no
 * two products can be halfway through a capture at once. A product is immutable
 * once ready; the draw only ever sees the latest leased target for a handle.
 *
 * Every request owns an **abort signal**. A request that is superseded stops its
 * work immediately instead of finishing into a stale install, which is what lets
 * the local producer cancel between cube faces and reject a late filter. A
 * failure preserves the currently active product (an accepted fallback stays
 * visible) and a failed key does not spin: the same key is not retried until a
 * dependency arrival, an explicit request change or a new accepted key.
 *
 * Reference counting is the store's, not a consumer's: a ready product is retired
 * when no selection names it, and exactly once.
 */
import type { Texture } from 'three';

/** The CPU faces an inspection may read; capture owns the concrete producer. */
export type ReflectionFaces = {
	/** Exact installed product key, checked by the inspection transfer. */
	readonly key: string;
	readonly contentKey: string;
	readonly size: number;
	readonly faces: readonly Float32Array[];
	readonly backend: 'webgpu' | 'webgl2';
	/** Present on a local product: where the six faces were captured. */
	readonly origin?: ReflectionVec3;
	readonly box?: ReflectionBox;
};

/** The structural box the producer hands a material; geometry owns the builder. */
export type ReflectionBox = {
	readonly roomId: string;
	readonly center: readonly [number, number, number];
	readonly axisX: readonly [number, number];
	readonly axisZ: readonly [number, number];
	readonly halfExtents: readonly [number, number, number];
	readonly floorElevation: number;
	readonly ceilingElevation: number;
	readonly planArea: number;
};
export type ReflectionVec3 = readonly [number, number, number];

/** Where a local product was captured, in world metres. */
export type ReflectionPlacement = {
	readonly kind: 'local';
	readonly box: ReflectionBox;
	readonly origin: ReflectionVec3;
	/** The accepted-content key the cube belongs to; a late payload is refused by it. */
	readonly contentKey: string;
};

/** What a draw receives when a selection installs a product. */
export type InstalledReflection = {
	readonly texture: Texture;
	/** Present only for a complete local cube; absent on the analytic fallback. */
	readonly local?: ReflectionPlacement;
	/** A local product's completed faces, read only by an inspection generation. */
	readFaces?(signal: AbortSignal): Promise<ReflectionFaces | null>;
};

/** The draw only sees the latest leased reflection for this stable handle. */
export type ReflectionBinding = {
	readonly id: number;
	/**
	 * `analytic` is P5's stored field; `local` is LF3's box-projected capture.
	 * The producer decides the kind, never the display reproduction recipe.
	 */
	readonly kind: 'analytic' | 'local';
	subscribe(update: (reflection: InstalledReflection | null) => void): () => void;
};

export type ReflectionTarget = InstalledReflection & {
	dispose(): void;
};

type Request = {
	readonly key: string;
	readonly acceptedKey?: string;
	/** Explicit wake retry after an external interruption (for example a visibility return). */
	readonly retry?: boolean;
	realize(signal: AbortSignal): Promise<ReflectionTarget>;
};

type Slot = {
	request: Request | null;
	active: string | null;
	/** The exact target last published, so a same-key replacement re-installs. */
	installed: InstalledReflection | null;
	failed: boolean;
	readonly listeners: Set<(reflection: InstalledReflection | null) => void>;
};

export type ReflectionStoreStats = {
	/** Products realized, monotone. */
	readonly builds: number;
	/** Realize calls that threw, monotone. */
	readonly failures: number;
	readonly running: number;
	readonly ready: number;
	readonly peakReady: number;
	/** Completed work discarded because no selection still named it, monotone. */
	readonly staleResults: number;
	/** Builds stopped by a superseded request rather than by failure, monotone. */
	readonly superseded: number;
};

const MAX_SELECTIONS = 3;

let bindingSerial = 0;

export function createReflectionStore(
	onInstall: () => void = () => {},
	maxSelections = MAX_SELECTIONS,
) {
	const ready = new Map<string, ReflectionTarget>();
	const slots: Slot[] = [];
	const lifetime = new AbortController();
	const idle = new Set<() => void>();
	let running = false;
	let scheduled = false;
	let builds = 0;
	let failures = 0;
	let superseded = 0;
	let peakReady = 0;
	let staleResults = 0;
	/** The build whose work is in flight; superseding it aborts its own signal. */
	let build: { readonly key: string; readonly controller: AbortController } | null = null;

	function retire() {
		for (const [key, target] of ready) {
			if (slots.some((slot) => slot.active === key)) continue;
			ready.delete(key);
			target.dispose();
		}
	}

	function install(slot: Slot, key: string | null) {
		const installed = key === null ? null : ready.get(key)!;
		// A retry can realize the same key again; its old target was disposed, so
		// identity, not the key string, decides whether listeners need an update.
		if (slot.active === key && slot.installed === installed) return;
		slot.active = key;
		slot.installed = installed;
		for (const update of slot.listeners) update(installed);
		onInstall();
	}

	function isPending(slot: Slot) {
		return (
			slot.listeners.size > 0 &&
			slot.request !== null &&
			slot.request.key !== slot.active &&
			!slot.failed
		);
	}

	/** Stop the in-flight build when no selection still asks for its key. */
	function supersedeIfUnwanted() {
		if (build === null) return;
		const wanted = slots.some((slot) => isPending(slot) && slot.request!.key === build!.key);
		if (wanted) return;
		build.controller.abort();
	}

	function schedule() {
		if (running || scheduled) return;
		scheduled = true;
		queueMicrotask(() => {
			scheduled = false;
			// A slot listener or retire during next()'s synchronous preamble can
			// request another schedule before running becomes true. The current
			// build's finally will schedule again when it settles; do not start a
			// second realization over the same in-flight builder.
			if (running) return;
			void next();
		});
	}

	async function next() {
		for (const slot of slots) {
			if (isPending(slot) && ready.has(slot.request!.key)) install(slot, slot.request!.key);
		}
		retire();
		supersedeIfUnwanted();
		const request = slots.find(isPending)?.request;
		if (!request || lifetime.signal.aborted) {
			for (const resolve of idle) resolve();
			idle.clear();
			return;
		}
		running = true;
		builds += 1;
		const controller = new AbortController();
		build = { key: request.key, controller };
		const signal = AbortSignal.any([lifetime.signal, controller.signal]);
		try {
			const target = await request.realize(signal);
			const consumers = slots.filter((slot) => slot.request?.key === request.key);
			if (lifetime.signal.aborted || consumers.length === 0) {
				target.dispose();
				staleResults += 1;
			} else if (ready.has(request.key)) {
				// A retry realized the same accepted key while a previous product was
				// already live. Keep the stable product: disposing it here can destroy
				// a PMREM still referenced by a submitted draw.
				target.dispose();
				for (const slot of consumers) install(slot, request.key);
			} else {
				ready.set(request.key, target);
				for (const slot of consumers) install(slot, request.key);
			}
		} catch {
			if (!lifetime.signal.aborted) {
				if (controller.signal.aborted) {
					superseded += 1;
				} else {
					failures += 1;
					for (const slot of slots) {
						if (
							slot.request?.key === request.key &&
							slot.request?.acceptedKey === request.acceptedKey
						)
							slot.failed = true;
					}
				}
			}
		} finally {
			build = null;
			retire();
			peakReady = Math.max(peakReady, ready.size);
			running = false;
			schedule();
		}
	}

	return {
		createHandle(kind: ReflectionBinding['kind'] = 'analytic') {
			if (slots.length === maxSelections)
				throw new Error(
					`Reflection store allows ${maxSelections === 3 ? 'three' : maxSelections} live selections`,
				);
			const slot: Slot = {
				request: null,
				active: null,
				installed: null,
				failed: false,
				listeners: new Set(),
			};
			slots.push(slot);
			const binding: ReflectionBinding = {
				id: ++bindingSerial,
				kind,
				subscribe(update) {
					if (lifetime.signal.aborted) return () => {};
					slot.listeners.add(update);
					schedule();
					update(slot.active === null ? null : ready.get(slot.active)!);
					return () => slot.listeners.delete(update);
				},
			};
			return {
				binding,
				request(request: Request | null) {
					const same =
						request?.key === slot.request?.key &&
						request?.acceptedKey === slot.request?.acceptedKey;
					if (lifetime.signal.aborted || (same && !(request?.retry === true && slot.failed)))
						return;
					slot.request = request;
					slot.failed = false;
					if (request === null) {
						install(slot, null);
						retire();
					}
					schedule();
					// A changed selection supersedes the build it no longer wants
					// before another microtask can start new work.
					supersedeIfUnwanted();
				},
				/** Withdraw this selection: its listeners see none and its product retires. */
				release() {
					const index = slots.indexOf(slot);
					if (index < 0) return;
					slot.request = null;
					install(slot, null);
					slot.listeners.clear();
					slots.splice(index, 1);
					retire();
					supersedeIfUnwanted();
					schedule();
				},
			};
		},
		settled(): Promise<void> {
			if (!running && !scheduled) return Promise.resolve();
			return new Promise((resolve) => idle.add(resolve));
		},
		stats(): ReflectionStoreStats {
			return {
				builds,
				failures,
				running: Number(running),
				ready: ready.size,
				peakReady,
				staleResults,
				superseded,
			};
		},
		dispose() {
			if (lifetime.signal.aborted) return;
			lifetime.abort();
			build?.controller.abort();
			for (const slot of slots) {
				slot.request = null;
				install(slot, null);
				slot.listeners.clear();
			}
			retire();
		},
	};
}

export type ReflectionStore = ReturnType<typeof createReflectionStore>;
