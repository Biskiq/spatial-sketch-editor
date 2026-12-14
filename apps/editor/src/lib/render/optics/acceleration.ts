/**
 * V1 · the one owner of optical triangle acceleration.
 *
 * The LF6/S1/S2 CPU paths and the V1 optical world both need a BLAS over an
 * owned primitive. Building one per caller would duplicate every tree and let
 * two caches disagree about residency, so this module owns the only builder and
 * the only bounded store:
 *
 * - `opticalAccelerationStore` is the process default. `OpticalScene.install`
 *   interns each of its mesh ranges here; S2's shared definition geometry
 *   interns each leaf body here. A key that is already resident is reused, so
 *   a turned finial that V1 captured and S2 traced has one tree, not two.
 * - Residency is bounded by an LRU over keys. Eviction only drops this owner's
 *   reference: a live `OpticalScene` still holds the ranges it needs, and the
 *   tree stays valid. That is why eviction never disposes geometry here; the
 *   last holder does.
 * - Counters are honest work measurements (`builds`, `reuses`, resident peak,
 *   triangles, tree bytes) and can be read per key prefix, so a caller can
 *   separate its own traffic from another owner's.
 *
 * Keys are opaque and namespaced by the owner: `v1:<meshKey>#<rangeIndex>` and
 * `s2:<formKey>`. Nothing here is serialized.
 */
import type { BufferGeometry } from 'three';
import { buildOpticalMeshBVH, opticalBvhSlotOrder, opticalTreeBytes } from '../bvh-adapter';
import type { OwnedTracePrimitive } from '../correspondence/trace-primitive';

/** Highest number of distinct trees retained by one store. */
export const OPTICAL_ACCELERATION_LIMIT = 512;

export type OpticalAcceleration = {
	readonly key: string;
	readonly primitive: OwnedTracePrimitive;
	/** Owned triangle order of `raycastFirst` faces, as BV1 packs them. */
	readonly slotOrder: Uint32Array;
	readonly bvh: ReturnType<typeof buildOpticalMeshBVH>;
	/** The geometry the tree reads; retained for the tree's lifetime. */
	readonly geometry: BufferGeometry;
	readonly bytes: number;
};

export type OpticalAccelerationStats = {
	readonly builds: number;
	readonly reuses: number;
	readonly evictions: number;
	readonly resident: number;
	readonly peak: number;
	readonly triangles: number;
	readonly treeBytes: number;
};

type NamespaceCounters = { builds: number; reuses: number };

/** `v1:` or `s2:` — the owner namespaces that share this store. */
const namespaceOf = (key: string) => {
	const colon = key.indexOf(':');
	return colon < 0 ? key : key.slice(0, colon + 1);
};

export class OpticalAccelerationStore {
	#entries = new Map<string, OpticalAcceleration>();
	#builds = 0;
	#reuses = 0;
	#evictions = 0;
	#peak = 0;
	#namespaces = new Map<string, NamespaceCounters>();

	constructor(readonly limit: number = OPTICAL_ACCELERATION_LIMIT) {}

	#namespace(key: string): NamespaceCounters {
		const name = namespaceOf(key);
		let counters = this.#namespaces.get(name);
		if (counters === undefined) {
			counters = { builds: 0, reuses: 0 };
			this.#namespaces.set(name, counters);
		}
		return counters;
	}

	/** One tree per key. The builder runs only on a miss. */
	intern(key: string, build: () => OpticalAcceleration): OpticalAcceleration {
		const hit = this.#entries.get(key);
		if (hit !== undefined) {
			this.#reuses += 1;
			this.#namespace(key).reuses += 1;
			// Refresh recency: move to the tail of the insertion order.
			this.#entries.delete(key);
			this.#entries.set(key, hit);
			return hit;
		}
		const built = build();
		this.#builds += 1;
		this.#namespace(key).builds += 1;
		this.#entries.set(key, built);
		this.#peak = Math.max(this.#peak, this.#entries.size);
		while (this.#entries.size > this.limit) {
			const oldest = this.#entries.keys().next();
			if (oldest.done === true) break;
			this.#entries.delete(oldest.value);
			this.#evictions += 1;
		}
		return built;
	}

	get(key: string): OpticalAcceleration | null {
		return this.#entries.get(key) ?? null;
	}

	/** Drop this owner's keys and counters, for example when a cache resets. */
	releasePrefix(prefix: string): void {
		for (const key of [...this.#entries.keys()]) {
			if (key.startsWith(prefix)) this.#entries.delete(key);
		}
		this.#namespaces.delete(namespaceOf(prefix + 'x'));
	}

	stats(prefix?: string): OpticalAccelerationStats {
		let triangles = 0;
		let treeBytes = 0;
		let resident = 0;
		for (const [key, entry] of this.#entries) {
			if (prefix !== undefined && !key.startsWith(prefix)) continue;
			resident += 1;
			triangles += entry.primitive.triangleCount;
			treeBytes += entry.bytes;
		}
		const scoped =
			prefix === undefined ? undefined : this.#namespaces.get(namespaceOf(prefix + 'x'));
		return {
			// A scoped read reports that owner's own work, never the whole store's.
			builds: prefix === undefined ? this.#builds : (scoped?.builds ?? 0),
			reuses: prefix === undefined ? this.#reuses : (scoped?.reuses ?? 0),
			evictions: this.#evictions,
			resident,
			peak: this.#peak,
			triangles,
			treeBytes,
		};
	}

	reset(): void {
		this.#entries.clear();
		this.#namespaces.clear();
		this.#builds = 0;
		this.#reuses = 0;
		this.#evictions = 0;
		this.#peak = 0;
	}
}

/**
 * The process default. V1's worker has its own instance (it is another
 * process); inside one process every owner shares this one.
 */
export const opticalAccelerationStore = new OpticalAccelerationStore();

/** Build the tree and slot order over an owned geometry. */
export function opticalAccelerationOf(
	key: string,
	geometry: BufferGeometry,
	primitive: OwnedTracePrimitive,
	options?: { readonly targetLeafSize?: number },
): OpticalAcceleration {
	const bvh = buildOpticalMeshBVH(geometry, options);
	return {
		key,
		primitive,
		slotOrder: opticalBvhSlotOrder(bvh, primitive.triangleCount),
		bvh,
		geometry,
		bytes: opticalTreeBytes(bvh),
	};
}

/*
 * Share the tree between V1 and S2 without aliasing their ownership rules.
 * V1 clears its meshes when they stop being used; S2's entries are released by
 * prefix when its definition cache resets. Neither disposes a tree another
 * holder still reads.
 */
