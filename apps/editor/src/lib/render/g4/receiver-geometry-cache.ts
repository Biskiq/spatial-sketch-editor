/**
 * G4 Stage 6b WS4a · receiver geometry reuse per geometry epoch.
 *
 * Receiver charts and patch bindings depend only on the accepted scene's
 * geometry epoch, its occurrence/mesh/transform/material structure, and the
 * receiver build budget. They do not depend on sources, shading, the caustic
 * transport route or a display-page replan. One bounded entry is retained per
 * optical scene and is replaced (released) when the geometry key changes; the
 * entry is never a second solver, scheduler or capacity authority.
 */
import type { OpticalScene } from '../optics/scene';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { DependencyProof, ReceiverGeometryDependencies } from './lifecycle-dependencies';
import {
	bindReceiverGeometryDependencies,
	proveReceiverGeometryReuse,
	receiverGeometryKey,
} from './lifecycle-dependencies';
import type { LaunchGuide } from './launch-guide';
import type { buildV1ReceiverGeometry } from './receiver-v1-geometry';
import type { SamplingPlan } from './sampling-plan';

export type BuiltReceiverGeometry = Extract<
	ReturnType<typeof buildV1ReceiverGeometry>,
	{ ok: true }
>;

export type ReceiverGeometryCacheStats = {
	readonly builds: number;
	readonly reuses: number;
	readonly invalidations: number;
	readonly releases: number;
	/** Modeled payload size of the single resident entry (not a ledger figure). */
	readonly residentBytesModeled: number;
	readonly residentKey: string | null;
	readonly lastProof: DependencyProof | null;
};

export type ReceiverGeometryAcquireResult = {
	readonly key: string;
	readonly dependencies: ReceiverGeometryDependencies;
	readonly built: BuiltReceiverGeometry;
	readonly resolvedCellSizeM: number;
	readonly coarsened: boolean;
	readonly reused: boolean;
	readonly proof: DependencyProof;
};

/** Weak-bit and retained-split history for one unchanged receiver geometry. */
export type ReceiverAdaptiveHistory = {
	readonly splitRounds: readonly (readonly string[])[];
	readonly weakBits: Readonly<Record<string, number>>;
};

/** Frozen receiver-fitted guides of one design attempt with their discovery plans. */
export type ReceiverFittedGuides = {
	readonly key: string;
	readonly guides: ReadonlyMap<string, LaunchGuide>;
	readonly pilotPlans: readonly SamplingPlan[];
	readonly bytes: number;
};

type CacheEntry = {
	readonly key: string;
	readonly dependencies: ReceiverGeometryDependencies;
	readonly built: BuiltReceiverGeometry;
	readonly resolvedCellSizeM: number;
	readonly coarsened: boolean;
	readonly modeledBytes: number;
	readonly capacity?: OpticalCapacity;
	lease: CapacityLease | null;
	readonly cacheId: string;
	pinned: boolean;
	adaptiveHistory: ReceiverAdaptiveHistory | null;
	fittedGuides: ReceiverFittedGuides | null;
	guideLease: CapacityLease | null;
};

type CacheState = {
	entry: CacheEntry | null;
	builds: number;
	reuses: number;
	invalidations: number;
	releases: number;
	lastProof: DependencyProof | null;
};

const caches = new WeakMap<OpticalScene, CacheState>();
let cacheSerial = 0;

function mix(hash: number, value: string): number {
	let h = hash >>> 0;
	for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
	return h;
}

/**
 * Exact occurrence/material structure digest: paths, mesh revisions, world
 * matrices, parity, material ids (which encode optical material content) and
 * unqualified markers, in sorted path order. Deterministic across renders.
 */
export function receiverGeometrySceneDigest(scene: OpticalScene): string {
	const paths = [...scene.occurrences.keys()].sort();
	let a = 0x811c9dc5;
	let b = 0x9e3779b9;
	const add = (value: string): void => {
		a = mix(a, value);
		b = mix(b, value);
		b = Math.imul(b ^ 0x85ebca6b, 0x01000193) >>> 0;
	};
	add(`occurrences:${paths.length}`);
	for (const path of paths) {
		const occurrence = scene.occurrences.get(path);
		if (!occurrence) continue;
		add(`path:${path}`);
		add(`mesh:${occurrence.record.mesh}`);
		add(`world:${occurrence.record.world.join(',')}`);
		add(`parity:${occurrence.parity}`);
		add(`materials:${occurrence.materials.map((material) => material?.id ?? '-').join('\u0001')}`);
	}
	add(`unqualified:${scene.unqualified.join('\u0001')}`);
	return `v1-geom:${paths.length}:${a.toString(16).padStart(8, '0')}${b
		.toString(16)
		.padStart(8, '0')}`;
}

/** Accounted payload bytes of one cached receiver geometry (calibrated mesh + wrapper). */
export function estimateReceiverGeometryBytes(built: BuiltReceiverGeometry): number {
	return built.accountedBytes;
}

function stateOf(scene: OpticalScene): CacheState {
	let state = caches.get(scene);
	if (!state) {
		state = {
			entry: null,
			builds: 0,
			reuses: 0,
			invalidations: 0,
			releases: 0,
			lastProof: null,
		};
		caches.set(scene, state);
	}
	return state;
}

function dropFittedGuides(entry: CacheEntry): void {
	if (entry.guideLease && !entry.guideLease.released()) entry.guideLease.release();
	entry.guideLease = null;
	entry.fittedGuides = null;
}

function unregisterEntry(entry: CacheEntry | null): void {
	if (!entry) return;
	dropFittedGuides(entry);
	entry.capacity?.unregisterCache(entry.cacheId);
	if (entry.lease && !entry.lease.released()) {
		entry.lease.release();
	}
	entry.lease = null;
}

export function receiverGeometryCache(scene: OpticalScene, capacity?: OpticalCapacity) {
	const state = stateOf(scene);
	return {
		/**
		 * Reuse only when a verified proof matches the retained geometry key. A
		 * different geometry epoch releases the old entry before the rebuild is
		 * attempted, so a refused build cannot leave stale geometry resident.
		 */
		lookup(dependencies: ReceiverGeometryDependencies): ReceiverGeometryAcquireResult | null {
			const key = receiverGeometryKey(dependencies);
			const entry = state.entry;
			if (!entry) return null;
			const proof = proveReceiverGeometryReuse(entry, dependencies);
			if (entry.key !== key || proof.outcome !== 'reusable') {
				unregisterEntry(entry);
				state.entry = null;
				state.invalidations += 1;
				state.releases += 1;
				state.lastProof = proof.proof;
				return null;
			}
			state.reuses += 1;
			state.lastProof = proof.proof;
			(capacity ?? entry.capacity)?.touchCache(entry.cacheId);
			return {
				key,
				dependencies,
				built: entry.built,
				resolvedCellSizeM: entry.resolvedCellSizeM,
				coarsened: entry.coarsened,
				reused: true,
				proof: proof.proof,
			};
		},
		/**
		 * Bind a fresh build to its requested-budget dependency proof and retain
		 * the resolved cell size (coarsening under `maxLeaves` is part of the
		 * cached result, not part of the requested key).
		 */
		store(
			dependencies: ReceiverGeometryDependencies,
			built: BuiltReceiverGeometry,
			resolvedCellSizeM = dependencies.cellSizeM,
			options: { readonly buildCostMs?: number } = {},
		): ReceiverGeometryAcquireResult {
			const key = receiverGeometryKey(dependencies);
			if (state.entry && state.entry.key !== key) {
				unregisterEntry(state.entry);
				state.invalidations += 1;
				state.releases += 1;
			} else if (state.entry) {
				unregisterEntry(state.entry);
			}
			const coarsened = resolvedCellSizeM > dependencies.cellSizeM * (1 + 1e-9);
			state.builds += 1;
			const modeledBytes = estimateReceiverGeometryBytes(built);
			const proof = bindReceiverGeometryDependencies(dependencies);
			state.lastProof = proof;
			let lease: CapacityLease | null = null;
			if (capacity) {
				lease = capacity.reserve(
					'g4-receiver-geometry-cache',
					{ gpu: 0, cpu: modeledBytes },
					'reproducible-cache',
				);
				// Never retain an uncharged cache entry when the shared pool is full.
				if (!lease) {
					state.entry = null;
					return { key, dependencies, built, resolvedCellSizeM, coarsened, reused: false, proof };
				}
			}
			const cacheId = `receiver-geometry:${++cacheSerial}`;
			const entry: CacheEntry = {
				key,
				dependencies,
				built,
				resolvedCellSizeM,
				coarsened,
				modeledBytes,
				...(capacity ? { capacity } : {}),
				lease,
				cacheId,
				pinned: false,
				adaptiveHistory: null,
				fittedGuides: null,
				guideLease: null,
			};
			state.entry = entry;
			if (capacity) {
				capacity.registerCache({
					id: cacheId,
					owner: 'g4-receiver-geometry-cache',
					bytes: { gpu: 0, cpu: modeledBytes },
					recomputeCostMs: options.buildCostMs ?? 100,
					isPinned: () => entry.pinned,
					evict: () => {
						dropFittedGuides(entry);
						if (entry.lease && !entry.lease.released()) {
							entry.lease.release();
						}
						entry.lease = null;
						if (state.entry === entry) {
							state.entry = null;
							state.releases += 1;
						}
					},
				});
			}
			return { key, dependencies, built, resolvedCellSizeM, coarsened, reused: false, proof };
		},
		/** Bytes currently charged to the shared ledger by this cached entry (0 if uncached/evicted). */
		chargedBytes(): number {
			const lease = state.entry?.lease;
			return lease && !lease.released() ? lease.bytes().cpu : 0;
		},
		/** Retained adaptive topology and weak-bit map for this unchanged geometry entry. */
		getAdaptiveHistory(): ReceiverAdaptiveHistory | null {
			const history = state.entry?.adaptiveHistory;
			if (!history) return null;
			return {
				splitRounds: history.splitRounds.map((round) => Object.freeze([...round])),
				weakBits: { ...history.weakBits },
			};
		},
		/** Replace adaptive history; history is discarded with the geometry entry. */
		setAdaptiveHistory(history: ReceiverAdaptiveHistory): void {
			const entry = state.entry;
			if (!entry) return;
			entry.adaptiveHistory = {
				splitRounds: history.splitRounds.map((round) => Object.freeze([...round])),
				weakBits: { ...history.weakBits },
			};
		},
		getFittedGuides(key: string): ReceiverFittedGuides | null {
			const guides = state.entry?.fittedGuides;
			return guides?.key === key ? guides : null;
		},
		/** Retain one attempt's guides; skipped when the shared pool cannot charge them. */
		setFittedGuides(guides: ReceiverFittedGuides): void {
			const entry = state.entry;
			if (!entry) return;
			dropFittedGuides(entry);
			const pool = capacity ?? entry.capacity;
			if (pool) {
				entry.guideLease = pool.reserve(
					'g4-launch-guides',
					{ gpu: 0, cpu: guides.bytes },
					'reproducible-cache',
				);
				if (!entry.guideLease) return;
			}
			entry.fittedGuides = guides;
		},
		/** Pin the currently retained entry while a producer holds a reference. */
		pin(pinned: boolean): void {
			if (state.entry) state.entry.pinned = pinned;
		},
		/** Release a stale-epoch entry before early admission exits. */
		invalidateStaleEpoch(epoch: string): void {
			const entry = state.entry;
			if (!entry || entry.dependencies.epoch === epoch) return;
			const proof = proveReceiverGeometryReuse(entry, { ...entry.dependencies, epoch });
			unregisterEntry(entry);
			state.entry = null;
			state.invalidations += 1;
			state.releases += 1;
			state.lastProof = proof.proof;
		},
		release(): void {
			if (!state.entry) return;
			unregisterEntry(state.entry);
			state.entry = null;
			state.releases += 1;
		},
		stats(): ReceiverGeometryCacheStats {
			return {
				builds: state.builds,
				reuses: state.reuses,
				invalidations: state.invalidations,
				releases: state.releases,
				residentBytesModeled: state.entry?.modeledBytes ?? 0,
				residentKey: state.entry?.key ?? null,
				lastProof: state.lastProof,
			};
		},
	};
}

export type ReceiverGeometryCache = ReturnType<typeof receiverGeometryCache>;

/**
 * Release the retained geometry entry for a scene. Called when a snapshot
 * commits (the OpticalScene is mutated in place), on host disposal and by
 * tests. Counters remain available for the next epoch's report.
 */
export function releaseReceiverGeometry(scene: OpticalScene): void {
	const state = caches.get(scene);
	if (!state?.entry) return;
	unregisterEntry(state.entry);
	state.entry = null;
	state.invalidations += 1;
	state.releases += 1;
	state.lastProof = null;
}
