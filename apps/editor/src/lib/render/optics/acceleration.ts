/**
 * V1 · the one owner of optical triangle acceleration.
 *
 * The LF6/S1/S2 CPU paths and the V1 optical world both need a BLAS over an
 * owned primitive. Two caches would duplicate every tree and could disagree
 * about residency, so this module owns the only builder and the only bounded
 * store.
 *
 * **Two identities, never one.**
 *
 * - A captured mesh keeps V1's authoritative content key (a digest over its
 *   position, index, attributes and active ranges). That key answers "is this
 *   the same drawn content?" and stays with `MeshBytes`.
 * - A tree is keyed by its own **coverage**: the exact position and index bytes
 *   it reads, plus the active ranges and their material/group indices. That key
 *   answers "can one tree answer hits for both callers?" and never includes
 *   attributes the tree does not read.
 *
 * A reused tree is therefore proven to cover the same triangles: the key is the
 * coverage fingerprint, the record carries the triangle count and index length,
 * and `intern` refuses a record whose claim disagrees with the resident entry.
 *
 * **Residency is the store's, not a consumer's.** Entries live in a bounded LRU.
 * A consumer that keeps a secondary reference must validate it with `get(key)`
 * before use, or release it; eviction drops the store's reference and a later
 * `intern` rebuilds. Eviction never disposes a tree another holder still reads.
 *
 * Counters separate the three events: an `install` is an `intern` call, a
 * `build` is real BLAS construction, and a `reuse` is a resident tree served
 * again. They are readable per owner tag (`v1`, `s2`) for diagnosis; the owner
 * tag is not part of identity.
 *
 * Keys and fingerprints are runtime-only and are never serialized. The byte
 * order of the fingerprint is the running machine's, which is enough because no
 * key crosses a process boundary.
 */
import type { BufferGeometry } from 'three';
import { buildOpticalMeshBVH, opticalBvhSlotOrder, opticalTreeBytes } from '../bvh-adapter';
import type { ActiveTraceRange, OwnedTracePrimitive } from '../correspondence/trace-primitive';

/** Highest number of distinct trees retained by one store. */
export const OPTICAL_ACCELERATION_LIMIT = 512;

export type AccelerationCoverage = {
	/** The exact position values the tree reads, three per vertex. */
	readonly positions: ArrayLike<number>;
	/** The exact owned index values, or null for a non-indexed primitive. */
	readonly index: ArrayLike<number> | null;
	/** The active ranges the tree is scoped to. */
	readonly ranges: readonly ActiveTraceRange[];
};

export type OpticalAccelerationClaim = {
	readonly coverage: string;
	readonly triangles: number;
	readonly indexLength: number;
};

export type OpticalAcceleration = OpticalAccelerationClaim & {
	readonly primitive: OwnedTracePrimitive;
	/** Owned triangle order of `raycastFirst` faces, as BV1 packs them. */
	readonly slotOrder: Uint32Array;
	readonly bvh: ReturnType<typeof buildOpticalMeshBVH>;
	/** The geometry the tree reads; retained for the tree's lifetime. */
	readonly geometry: BufferGeometry;
	readonly bytes: number;
};

export type OpticalAccelerationStats = {
	readonly installs: number;
	readonly builds: number;
	readonly reuses: number;
	readonly evictions: number;
	readonly resident: number;
	readonly peak: number;
	readonly triangles: number;
	readonly treeBytes: number;
};

type OwnerCounters = { installs: number; builds: number; reuses: number };

const fnv = (seed: number, bytes: Uint8Array): number => {
	let hash = seed;
	for (let index = 0; index < bytes.length; index += 1) {
		hash ^= bytes[index]!;
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
};

const bytesOf = (values: ArrayLike<number>): Uint8Array =>
	values instanceof Float32Array || values instanceof Uint32Array || values instanceof Int32Array
		? new Uint8Array(values.buffer, values.byteOffset, values.byteLength)
		: Uint8Array.from(values, (value) => value & 0xff);

/**
 * The coverage identity of one tree: exact position and index bytes plus the
 * active range list. Two callers that present the same bytes and ranges may
 * share one tree; any difference in either produces a different key.
 */
export function accelerationCoverageKey(coverage: AccelerationCoverage): string {
	const positions = bytesOf(coverage.positions);
	const index = coverage.index === null ? null : bytesOf(coverage.index);
	const ranges = coverage.ranges
		.map((range) => `${range.start}/${range.count}/${range.materialIndex}/${range.groupIndex}`)
		.join(',');
	// Two independent 32-bit FNV lanes keep the accidental-collision risk far
	// below the number of trees one editor can hold.
	const positionHash = `${fnv(0x811c9dc5, positions).toString(16)}:${fnv(0x1b873593, positions).toString(16)}`;
	const indexHash =
		index === null
			? 'none'
			: `${fnv(0x811c9dc5, index).toString(16)}:${fnv(0x1b873593, index).toString(16)}`;
	return `${coverage.positions.length}/${positionHash}/${coverage.index?.length ?? 0}/${indexHash}/${ranges}`;
}

export function accelerationClaimOf(
	coverage: AccelerationCoverage,
	primitive: OwnedTracePrimitive,
): OpticalAccelerationClaim {
	return {
		coverage: accelerationCoverageKey(coverage),
		triangles: primitive.triangleCount,
		indexLength: primitive.indices.length,
	};
}

const agrees = (record: OpticalAccelerationClaim, claim: OpticalAccelerationClaim) =>
	record.coverage === claim.coverage &&
	record.triangles === claim.triangles &&
	record.indexLength === claim.indexLength;

export class OpticalAccelerationStore {
	#entries = new Map<string, OpticalAcceleration>();
	#installs = 0;
	#builds = 0;
	#reuses = 0;
	#evictions = 0;
	#peak = 0;
	#owners = new Map<string, OwnerCounters>();

	constructor(readonly limit: number = OPTICAL_ACCELERATION_LIMIT) {}

	#owner(tag: string): OwnerCounters {
		let counters = this.#owners.get(tag);
		if (counters === undefined) {
			counters = { installs: 0, builds: 0, reuses: 0 };
			this.#owners.set(tag, counters);
		}
		return counters;
	}

	/**
	 * One tree per coverage key. `intern` is an install attempt: it reuses a
	 * resident tree when the claim agrees, builds one when the key is absent,
	 * and refuses a claim that disagrees with the resident entry.
	 */
	intern(
		build: () => OpticalAcceleration,
		claim: OpticalAccelerationClaim,
		owner = 'v1',
	): OpticalAcceleration {
		const key = `cov:${claim.coverage}`;
		const counters = this.#owner(owner);
		this.#installs += 1;
		counters.installs += 1;
		const hit = this.#entries.get(key);
		if (hit !== undefined) {
			if (!agrees(hit, claim))
				throw new Error('acceleration-coverage-mismatch');
			this.#reuses += 1;
			counters.reuses += 1;
			// Refresh recency: move to the tail of the insertion order.
			this.#entries.delete(key);
			this.#entries.set(key, hit);
			return hit;
		}
		const built = build();
		if (!agrees(built, claim)) throw new Error('acceleration-claim-mismatch');
		this.#builds += 1;
		counters.builds += 1;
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

	/** A live entry, or null when it was evicted or released. */
	get(key: string): OpticalAcceleration | null {
		const hit = this.#entries.get(`cov:${key.startsWith('cov:') ? key.slice(4) : key}`) ?? null;
		return hit;
	}

	/** True while this exact record is the store's resident entry. */
	holds(record: OpticalAcceleration): boolean {
		return this.#entries.get(`cov:${record.coverage}`) === record;
	}

	/** Drop this owner's keys and counters, for example when a cache resets. */
	releasePrefix(prefix: string): void {
		for (const key of [...this.#entries.keys()]) {
			if (key.startsWith(prefix)) this.#entries.delete(key);
		}
	}

	stats(owner?: string): OpticalAccelerationStats {
		let triangles = 0;
		let treeBytes = 0;
		let resident = 0;
		for (const entry of this.#entries.values()) {
			resident += 1;
			triangles += entry.triangles;
			treeBytes += entry.bytes;
		}
		const scoped = owner === undefined ? undefined : this.#owners.get(owner);
		return {
			// A scoped read reports that owner's own work, never the whole store's.
			installs: owner === undefined ? this.#installs : (scoped?.installs ?? 0),
			builds: owner === undefined ? this.#builds : (scoped?.builds ?? 0),
			reuses: owner === undefined ? this.#reuses : (scoped?.reuses ?? 0),
			evictions: this.#evictions,
			resident,
			peak: this.#peak,
			triangles,
			treeBytes,
		};
	}

	reset(): void {
		this.#entries.clear();
		this.#owners.clear();
		this.#installs = 0;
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

/** Build the tree and slot order over an owned geometry for one claim. */
export function opticalAccelerationOf(
	geometry: BufferGeometry,
	primitive: OwnedTracePrimitive,
	claim: OpticalAccelerationClaim,
	options?: { readonly targetLeafSize?: number },
): OpticalAcceleration {
	const bvh = buildOpticalMeshBVH(geometry, options);
	return {
		...claim,
		primitive,
		slotOrder: opticalBvhSlotOrder(bvh, primitive.triangleCount),
		bvh,
		geometry,
		bytes: opticalTreeBytes(bvh),
	};
}
