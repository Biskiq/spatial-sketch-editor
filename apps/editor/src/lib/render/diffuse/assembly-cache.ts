/**
 * D4 · byte-bounded prototype-row table cache and allocation accounting.
 *
 * Tables own canonical patch geometry plus preallocated per-local-patch ray
 * slabs sized to the admitted `maxRays` capacity, so refinement never replaces
 * old and new typed arrays at the memory ceiling. Residency is measured from
 * actual typed-array bytes plus stated JS overhead. Cache admission reserves
 * each update's exact table bytes and descriptor working set against one hard
 * byte budget before allocating new tables. Pinned entries removed from the LRU
 * remain live and counted until their last reader releases them.
 */

export const TABLE_OVERHEAD = 256;
export const PATCH_OVERHEAD = 128;
export const SLOT_OVERHEAD = 64;
export const BYTES_PER_RAY = 4 + 4 + 8 * 6 + 4; // target + distance + origin/direction + pdf

export type CanonicalPatch = {
	pL: number;
	memberKey: string;
	memberLocal: number;
	samplingKey: string;
	covered: boolean;
	triangles: Float64Array;
	normals: Float64Array;
	faces: Int32Array;
	cdf: Float64Array;
};

export type RaySlot = {
	count: number;
	target: Int32Array;
	distance: Float32Array;
	origin: Float64Array;
	direction: Float64Array;
	pdf: Float32Array;
};

export type PrototypeTable = {
	key: string;
	localPatches: number;
	patches: CanonicalPatch[];
	slots: RaySlot[];
	bytes(): number;
};

function slotBytes(slot: RaySlot): number {
	return (
		slot.target.byteLength +
		slot.distance.byteLength +
		slot.origin.byteLength +
		slot.direction.byteLength +
		slot.pdf.byteLength +
		SLOT_OVERHEAD
	);
}

export function tableBytes(table: PrototypeTable): number {
	let total = TABLE_OVERHEAD;
	for (const patch of table.patches)
		total +=
			patch.triangles.byteLength +
			patch.normals.byteLength +
			patch.faces.byteLength +
			patch.cdf.byteLength +
			PATCH_OVERHEAD;
	for (const slot of table.slots) total += slotBytes(slot);
	return total;
}

export function allocatedSlot(capacity: number): RaySlot {
	const rays = Math.max(0, Math.floor(capacity));
	return {
		count: 0,
		target: new Int32Array(rays),
		distance: new Float32Array(rays),
		origin: new Float64Array(rays * 3),
		direction: new Float64Array(rays * 3),
		pdf: new Float32Array(rays),
	};
}

/** Byte cost of one slot admitted at `capacity` rays (arrays plus fixed overhead). */
export function slotCapacityBytes(capacity: number): number {
	return Math.max(0, Math.floor(capacity)) * BYTES_PER_RAY + SLOT_OVERHEAD;
}

type CacheEntry = {
	table: PrototypeTable;
	reserveBytes: number;
	refs: number;
	last: number;
};

export type AssemblyCacheStats = {
	budgetBytes: number;
	retainedBytes: number;
	liveBytes: number;
	evictedLiveBytes: number;
	peakBytes: number;
	reservedBytes: number;
	evictions: number;
	evictedLiveEvents: number;
	overBudget: boolean;
};

/**
 * Byte-bounded LRU prototype-table cache with explicit pin accounting.
 * `prepare` reserves the exact bytes of all tables needed by one update
 * plus its descriptor working set before any table is inserted. A pinned entry
 * removed by `clear`/eviction stays in `#evictedLive`, counted in `liveBytes`
 * until its last reader releases it.
 */
export class AssemblyRowCache {
	readonly budgetBytes: number;
	#entries = new Map<string, CacheEntry>();
	#evictedLive = new Map<string, CacheEntry>();
	#clock = 0;
	#updatePeak = 0;
	#updateEvictions = 0;
	#updateEvictedLive = 0;
	#evictions = 0;
	#evictedLiveEvents = 0;
	#overBudget = false;

	constructor(budgetBytes: number) {
		this.budgetBytes = Math.max(0, budgetBytes);
	}

	beginUpdate() {
		this.#updatePeak = 0;
		this.#updateEvictions = 0;
		this.#updateEvictedLive = 0;
		this.observe(0);
	}

	table(key: string): PrototypeTable | null {
		return (this.#entries.get(key) ?? this.#evictedLive.get(key))?.table ?? null;
	}

	private retainedBytes(): number {
		let sum = 0;
		for (const entry of this.#entries.values()) sum += entry.table.bytes();
		return sum;
	}

	private evictedLiveBytes(): number {
		let sum = 0;
		for (const entry of this.#evictedLive.values()) sum += entry.table.bytes();
		return sum;
	}

	private reservedBytes(): number {
		let sum = 0;
		for (const entry of this.#entries.values()) sum += entry.reserveBytes;
		for (const entry of this.#evictedLive.values()) sum += entry.reserveBytes;
		return sum;
	}

	private evict(key: string) {
		const entry = this.#entries.get(key);
		if (!entry) return;
		this.#entries.delete(key);
		this.#evictions++;
		this.#updateEvictions++;
		if (entry.refs > 0) {
			this.#evictedLive.set(key, entry);
			this.#evictedLiveEvents++;
			this.#updateEvictedLive++;
		}
	}

	/** Admit one update's whole working set before allocating any new table. */
	prepare(
		needed: ReadonlySet<string>,
		newReserves: ReadonlyMap<string, number>,
		workingBytes: number,
	): boolean {
		let existingKept = 0;
		for (const key of needed) {
			const entry = this.#entries.get(key) ?? this.#evictedLive.get(key);
			if (entry) existingKept += entry.reserveBytes;
		}
		let newReserve = 0;
		for (const value of newReserves.values()) newReserve += value;
		if (existingKept + newReserve + workingBytes > this.budgetBytes) return false;
		const kept = new Set(needed);
		while (true) {
			let reserved = 0;
			for (const entry of this.#entries.values()) reserved += entry.reserveBytes;
			for (const entry of this.#evictedLive.values()) reserved += entry.reserveBytes;
			for (const value of newReserves.values()) reserved += value;
			if (reserved + workingBytes <= this.budgetBytes) break;
			const victim = [...this.#entries.entries()]
				.filter(([key, entry]) => !kept.has(key) && entry.refs === 0)
				.sort((a, b) => a[1].last - b[1].last)[0];
			if (!victim) return false;
			this.evict(victim[0]);
		}
		this.observe(workingBytes);
		return true;
	}

	insert(table: PrototypeTable, reserveBytes: number): boolean {
		const existing = this.#entries.get(table.key);
		if (existing) {
			existing.last = ++this.#clock;
			return true;
		}
		let reserved = reserveBytes;
		for (const entry of this.#entries.values()) reserved += entry.reserveBytes;
		for (const entry of this.#evictedLive.values()) reserved += entry.reserveBytes;
		if (reserved > this.budgetBytes) return false;
		this.#entries.set(table.key, { table, reserveBytes, refs: 0, last: ++this.#clock });
		return true;
	}

	pin(key: string): PrototypeTable | null {
		const entry = this.#entries.get(key) ?? this.#evictedLive.get(key);
		if (!entry) return null;
		entry.refs++;
		entry.last = ++this.#clock;
		return entry.table;
	}

	unpin(key: string) {
		const entry = this.#entries.get(key) ?? this.#evictedLive.get(key);
		if (!entry) return;
		if (entry.refs > 0) entry.refs--;
		if (entry.refs === 0 && this.#evictedLive.has(key)) this.#evictedLive.delete(key);
	}

	/** Evict every cache entry; pinned entries remain live until released. */
	clear() {
		for (const key of [...this.#entries.keys()]) this.evict(key);
	}

	observe(workingBytes: number) {
		const actual = this.retainedBytes() + this.evictedLiveBytes() + workingBytes;
		if (actual > this.budgetBytes) this.#overBudget = true;
		this.#updatePeak = Math.max(this.#updatePeak, actual);
	}

	stats(): AssemblyCacheStats {
		const retainedBytes = this.retainedBytes();
		const evictedLiveBytes = this.evictedLiveBytes();
		return {
			budgetBytes: this.budgetBytes,
			retainedBytes,
			liveBytes: evictedLiveBytes,
			evictedLiveBytes,
			peakBytes: this.#updatePeak,
			reservedBytes: this.reservedBytes(),
			evictions: this.#updateEvictions,
			evictedLiveEvents: this.#updateEvictedLive,
			overBudget: this.#overBudget,
		};
	}
}
