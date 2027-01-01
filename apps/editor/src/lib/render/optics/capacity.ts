/**
 * Optical capacity admission (I2; G4 §7 "Capacity admission"; Stage 6b WS5).
 *
 * One shared ledger meters the **incremental** optical data producers add on
 * top of ordinary draw resources: GPU textures/buffers and worker/CPU state.
 * A producer reserves its bytes **before** dispatching allocating work (or
 * declares a phase timeline for atomic-swap coexistence), commits the measured
 * size once the work settles, and releases the lease when the product is
 * replaced or abandoned.
 *
 * Four residency classes share one pool (adjudication C9):
 * - `pinned-structural`: required geometry/BVH/active transport state
 * - `committed-optical`: live published optical products (D1, G4, LF3)
 * - `reproducible-cache`: evictable unpinned caches (GreedyDual-Size, C17)
 * - `job-scratch`: transient working buffers during a single job
 *
 * On unified-memory architectures (e.g. Apple M2), `unified` bounds the joint
 * `gpu + cpu` sum alongside the individual domain caps (adjudication C3).
 * `OPTICAL_GPU_TRIAL_BYTES` (64 MiB) and `OPTICAL_CPU_TRIAL_BYTES` (128 MiB)
 * remain exported as the historical I2 comparison baselines.
 */

export const OPTICAL_GPU_TRIAL_BYTES = 64 * 2 ** 20;
export const OPTICAL_CPU_TRIAL_BYTES = 128 * 2 ** 20;

export type CapacityDomain = 'gpu' | 'cpu' | 'unified';

export type CapacityBytes = { readonly gpu: number; readonly cpu: number };

export type CapacityLimits = CapacityBytes & {
	/** Optional joint unified-memory cap on UMA devices (`used.gpu + used.cpu <= unified`). */
	readonly unified?: number;
	/** The joint cap while a job's scratch is part of the sum; `unified` when absent. */
	readonly peak?: number;
};

export type CapacityResidencyClass =
	| 'pinned-structural'
	| 'committed-optical'
	| 'reproducible-cache'
	| 'job-scratch';

export const CAPACITY_RESIDENCY_CLASSES: readonly CapacityResidencyClass[] = Object.freeze([
	'pinned-structural',
	'committed-optical',
	'reproducible-cache',
	'job-scratch',
]);

export type CapacityRefusal = {
	readonly phase: string;
	readonly domain: CapacityDomain;
	readonly entry: string;
	readonly requiredBytes: number;
	readonly limitBytes: number;
	readonly usedBytes: number;
	readonly evictableBytes: number;
	readonly deficitBytes: number;
};

export type ReproducibleCacheRegistration = {
	readonly id: string;
	readonly owner: string;
	readonly bytes: CapacityBytes;
	/** Estimated cost to recompute this cache entry if evicted (ms). */
	readonly recomputeCostMs: number;
	readonly lastUsedAt?: number;
	/** Pinned entries cannot be evicted by GreedyDual-Size. */
	readonly isPinned?: () => boolean;
	/** Goes before anything but another cache is refused, however it was asked for. */
	readonly yields?: boolean;
	/**
	 * What evicting it gives back once `gone` have been evicted, where caches hold parts of one
	 * another; its `bytes` unless told.
	 */
	readonly frees?: (gone: ReadonlySet<string>) => CapacityBytes;
	/**
	 * Lets the entry's memory go. A promise says that its bytes stay charged until then, as those of
	 * buffers in use do.
	 */
	readonly evict: () => void | Promise<unknown>;
};

/** Bytes that may depend on which caches have been evicted, as when a cache shares parts of them. */
export type CapacityRequest = CapacityBytes | ((gone: ReadonlySet<string>) => CapacityBytes);

export type CapacityTimelinePhase = {
	readonly name: string;
	/** Total incremental bytes required live during this phase (including coexistence). */
	readonly bytes: CapacityBytes;
	readonly residencyClass?: CapacityResidencyClass;
};

export type CapacityTrueUpOptions = {
	/** Exact post-measurement bytes per declared phase, replacing the preflight estimate. */
	readonly phaseTable?: readonly { readonly name: string; readonly bytes: CapacityBytes }[];
	/** The bytes do not exist yet: a refusal leaves the charge and the phases as they were. */
	readonly bid?: boolean;
};

export type CapacityTimelineAdmission =
	| {
			readonly ok: true;
			readonly lease: CapacityTimelineLease;
			readonly evicted: readonly string[];
			readonly evictedBytes: CapacityBytes;
			readonly peak: CapacityBytes;
	  }
	| {
			readonly ok: false;
			readonly refusal: CapacityRefusal;
	  };

export type CapacityTimelineLease = {
	readonly owner: string;
	readonly phase: () => string;
	readonly bytes: () => CapacityBytes;
	readonly released: () => boolean;
	/** Advance to a declared phase; updates charged bytes and checks limits. */
	advancePhase(phaseName: string): boolean;
	/**
	 * True up the current charge to measured bytes (may record an overrun) and
	 * carry that measurement into every later phase, so a following
	 * `advancePhase` never reverts the charge to the stale preflight estimate.
	 *
	 * - With `options.phaseTable`: each named (declared) phase is replaced by the
	 *   caller's exact post-measurement bytes (e.g. after a receiver build). An
	 *   undeclared name throws `RangeError` without changing any state.
	 * - Without it: every other declared phase is scaled by
	 *   `measured / preflight(currentPhase)` per resource (a resource whose
	 *   preflight baseline is zero is left unchanged), and the current phase's
	 *   entry becomes `measured`.
	 */
	trueUp(measured: CapacityBytes, options?: CapacityTrueUpOptions): boolean;
	/**
	 * Transition the timeline lease to its final committed residency footprint and
	 * class (e.g. releasing transient scratch after publish).
	 */
	commit(finalBytes: CapacityBytes, residencyClass?: CapacityResidencyClass): boolean;
	/** O(1) rollback/release of all bytes held by this timeline lease. */
	release(): void;
};

export type CapacityLease = {
	readonly owner: string;
	readonly residencyClass: CapacityResidencyClass;
	/** Bytes currently charged to this lease. */
	readonly bytes: () => CapacityBytes;
	/**
	 * Replace the charge with the measured size. Shrinking always succeeds; a
	 * measured size that does not fit is still charged (the allocation exists)
	 * and returns false so the owner applies pressure.
	 */
	commit(measured: CapacityBytes): boolean;
	/** Grow or shrink before allocation; refused growth leaves the charge unchanged. */
	resize(next: CapacityBytes): boolean;
	release(): void;
	readonly released: () => boolean;
};

export type OpticalCapacityStats = {
	limits: CapacityLimits;
	used: CapacityBytes;
	peak: CapacityBytes;
	unified: {
		limit: number | null;
		used: number;
		peak: number;
	};
	byClass: Record<CapacityResidencyClass, CapacityBytes>;
	leases: number;
	reservations: number;
	refusals: number;
	/** Commits whose measured size exceeded the remaining limit. */
	overruns: number;
	evictions: number;
	evictedBytes: CapacityBytes;
	cacheCount: number;
	lastRefusal: CapacityRefusal | null;
	owners: Record<string, CapacityBytes>;
	/** Of that, the scratch of jobs, which is all given back when the last one leaves. */
	scratchOwners: Record<string, CapacityBytes>;
};

const valid = (bytes: CapacityBytes) =>
	Number.isFinite(bytes.gpu) && Number.isFinite(bytes.cpu) && bytes.gpu >= 0 && bytes.cpu >= 0;

const validLimits = (limits: CapacityLimits) =>
	valid(limits) &&
	(limits.unified === undefined || (Number.isFinite(limits.unified) && limits.unified >= 0)) &&
	(limits.peak === undefined || (Number.isFinite(limits.peak) && limits.peak >= 0));

/** The smaller of each limit. */
function within(limits: CapacityLimits, ceiling: CapacityLimits): CapacityLimits {
	const least = (a = Number.POSITIVE_INFINITY, b = Number.POSITIVE_INFINITY) => Math.min(a, b);
	const unified = least(limits.unified, ceiling.unified);
	const peak = least(limits.peak, ceiling.peak);
	return {
		gpu: least(limits.gpu, ceiling.gpu),
		cpu: least(limits.cpu, ceiling.cpu),
		...(Number.isFinite(unified) ? { unified } : {}),
		...(Number.isFinite(peak) ? { peak } : {}),
	};
}

/** One ledger action, recorded only while an opt-in observer is attached. */
export type OpticalCapacityEvent = {
	readonly at: number;
	readonly kind:
		| 'reserve'
		| 'require'
		| 'commit'
		| 'resize'
		| 'release'
		| 'limits'
		| 'evict'
		| 'timeline-admit'
		| 'timeline-phase';
	readonly owner: string;
	readonly ok: boolean;
	readonly residencyClass?: CapacityResidencyClass;
	readonly phase?: string;
	readonly request?: CapacityBytes;
	readonly measured?: CapacityBytes;
	readonly evicted?: readonly string[];
	readonly refusal?: CapacityRefusal;
	readonly used: CapacityBytes;
	readonly leases: number;
};

/** The most that was ever asked for at once, whether it was there or not, and failed allocations. */
export type CapacityDemand = {
	readonly gpu: number;
	readonly cpu: number;
	readonly unified: number;
	readonly shortages: number;
};

export type OpticalCapacityOptions = {
	/** What `setLimits` cannot exceed: the initial `limits` unless told, nothing when `null`. */
	readonly ceiling?: CapacityLimits | null;
	/** Told what the work of this ledger asked for, so that an elastic budget can follow. */
	readonly learn?: (demand: CapacityDemand, strained: boolean) => void;
	/** How far an elastic budget lets work that already runs go on asking. `null` while it is strained. */
	readonly reach?: () => CapacityLimits | null;
	/** GreedyDual-Size decay half-life (ms, C17). Default 30 s. */
	readonly evictionHalfLifeMs?: number;
	/** What other ledgers under the same limits hold now. */
	readonly others?: () => CapacityBytes;
	readonly now?: () => number;
};

type LiveEntry = {
	owner: string;
	residencyClass: CapacityResidencyClass;
	gpu: number;
	cpu: number;
	tag: string | null;
};

type CacheEntry = {
	readonly id: string;
	readonly owner: string;
	bytes: CapacityBytes;
	recomputeCostMs: number;
	lastUsedAt: number;
	readonly isPinned?: () => boolean;
	readonly yields?: boolean;
	readonly frees?: (gone: ReadonlySet<string>) => CapacityBytes;
	readonly evict: () => void | Promise<unknown>;
};

const NONE_GONE: ReadonlySet<string> = new Set();
const DEFAULT_EVICTION_HALF_LIFE_MS = 30_000;
const NOTHING: CapacityBytes = Object.freeze({ gpu: 0, cpu: 0 });

export function createOpticalCapacity(
	limits: CapacityLimits = { gpu: OPTICAL_GPU_TRIAL_BYTES, cpu: OPTICAL_CPU_TRIAL_BYTES },
	options: OpticalCapacityOptions = {},
) {
	if (!validLimits(limits)) {
		throw new RangeError('capacity limits must be finite and non-negative');
	}
	const ceiling = options.ceiling === null ? null : { ...(options.ceiling ?? limits) };
	if (ceiling && !validLimits(ceiling)) {
		throw new RangeError('capacity ceiling must be finite and non-negative');
	}
	const now =
		options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
	const evictionHalfLifeMs = Math.max(
		1,
		options.evictionHalfLifeMs ?? DEFAULT_EVICTION_HALF_LIFE_MS,
	);

	let current: CapacityLimits = ceiling ? within(limits, ceiling) : { ...limits };
	/** Limits that a request may still raise these to, before the next word of who decides them. */
	let reach: CapacityLimits | null = null;
	/** What other ledgers under the same budget hold: this one has only the rest. */
	const others = options.others ?? (() => NOTHING);

	const used = { gpu: 0, cpu: 0 };
	const peak = { gpu: 0, cpu: 0 };
	let unifiedPeak = 0;
	/** Bytes of what was evicted that are still charged, and when they no longer are. */
	const leaving = new Map<Promise<unknown>, CapacityBytes>();
	const byClass: Record<CapacityResidencyClass, { gpu: number; cpu: number }> = {
		'pinned-structural': { gpu: 0, cpu: 0 },
		'committed-optical': { gpu: 0, cpu: 0 },
		'reproducible-cache': { gpu: 0, cpu: 0 },
		'job-scratch': { gpu: 0, cpu: 0 },
	};
	const live = new Set<LiveEntry>();
	const caches = new Map<string, CacheEntry>();
	let inflationL = 0;
	let reservations = 0;
	let refusals = 0;
	let overruns = 0;
	let evictions = 0;
	const evictedBytes = { gpu: 0, cpu: 0 };
	let lastRefusal: CapacityRefusal | null = null;
	const demanded = { gpu: 0, cpu: 0, unified: 0 };
	let shortages = 0;
	const observers = new Set<(event: OpticalCapacityEvent) => void>();

	function emit(event: Omit<OpticalCapacityEvent, 'at' | 'used' | 'leases'>): void {
		if (observers.size === 0) return;
		const full: OpticalCapacityEvent = {
			at: now(),
			...event,
			used: { ...used },
			leases: live.size,
		};
		for (const observer of observers) observer(full);
	}

	/** The joint cap for bytes of a class. */
	const joint = (residencyClass?: CapacityResidencyClass): number =>
		residencyClass === 'job-scratch'
			? Math.max(current.unified ?? Number.POSITIVE_INFINITY, current.peak ?? 0)
			: (current.unified ?? Number.POSITIVE_INFINITY);

	function overflowDomain(
		deltaGpu: number,
		deltaCpu: number,
		residencyClass?: CapacityResidencyClass,
	): CapacityDomain | null {
		const other = others();
		const gpu = used.gpu + other.gpu + deltaGpu;
		const cpu = used.cpu + other.cpu + deltaCpu;
		if (gpu > current.gpu) return 'gpu';
		if (cpu > current.cpu) return 'cpu';
		return gpu + cpu > joint(residencyClass) ? 'unified' : null;
	}

	const fits = (gpu: number, cpu: number, residencyClass?: CapacityResidencyClass) =>
		overflowDomain(gpu, cpu, residencyClass) === null;

	function charge(
		entry: LiveEntry,
		next: CapacityBytes,
		nextClass: CapacityResidencyClass = entry.residencyClass,
	) {
		const prevClass = byClass[entry.residencyClass];
		prevClass.gpu -= entry.gpu;
		prevClass.cpu -= entry.cpu;
		used.gpu += next.gpu - entry.gpu;
		used.cpu += next.cpu - entry.cpu;
		entry.gpu = next.gpu;
		entry.cpu = next.cpu;
		entry.residencyClass = nextClass;
		const targetClass = byClass[nextClass];
		targetClass.gpu += entry.gpu;
		targetClass.cpu += entry.cpu;
		peak.gpu = Math.max(peak.gpu, used.gpu);
		peak.cpu = Math.max(peak.cpu, used.cpu);
		unifiedPeak = Math.max(unifiedPeak, used.gpu + used.cpu);
		demand(used.gpu, used.cpu);
	}

	function demand(gpu: number, cpu: number): void {
		demanded.gpu = Math.max(demanded.gpu, gpu);
		demanded.cpu = Math.max(demanded.cpu, cpu);
		demanded.unified = Math.max(demanded.unified, gpu + cpu);
	}

	function makeRefusal(
		phase: string,
		entry: string,
		deltaGpu: number,
		deltaCpu: number,
		evictableGpu: number,
		evictableCpu: number,
		residencyClass?: CapacityResidencyClass,
	): CapacityRefusal {
		const domain = overflowDomain(deltaGpu, deltaCpu, residencyClass) ?? 'cpu';
		const other = others();
		const held = { gpu: used.gpu + other.gpu, cpu: used.cpu + other.cpu };
		demand(held.gpu + deltaGpu, held.cpu + deltaCpu);
		if (domain === 'gpu') {
			const requiredBytes = held.gpu + deltaGpu;
			return {
				phase,
				domain,
				entry,
				requiredBytes,
				limitBytes: current.gpu,
				usedBytes: held.gpu,
				evictableBytes: evictableGpu,
				deficitBytes: Math.max(0, requiredBytes - evictableGpu - current.gpu),
			};
		}
		if (domain === 'unified') {
			const limitBytes = joint(residencyClass);
			const requiredBytes = held.gpu + held.cpu + deltaGpu + deltaCpu;
			const evictableBytes = evictableGpu + evictableCpu;
			return {
				phase,
				domain,
				entry,
				requiredBytes,
				limitBytes,
				usedBytes: held.gpu + held.cpu,
				evictableBytes,
				deficitBytes: Math.max(0, requiredBytes - evictableBytes - limitBytes),
			};
		}
		const requiredBytes = held.cpu + deltaCpu;
		return {
			phase,
			domain: 'cpu',
			entry,
			requiredBytes,
			limitBytes: current.cpu,
			usedBytes: held.cpu,
			evictableBytes: evictableCpu,
			deficitBytes: Math.max(0, requiredBytes - evictableCpu - current.cpu),
		};
	}

	/**
	 * Cost-aware GreedyDual-Size priority (C17):
	 *   H = L + (cost / sizeBytes) * 0.5^(age / halfLifeMs)
	 * Lower priority entries are evicted first.
	 */
	function gdSizePriority(entry: CacheEntry, at: number): number {
		const sizeBytes = Math.max(1, entry.bytes.gpu + entry.bytes.cpu);
		const ageMs = Math.max(0, at - entry.lastUsedAt);
		const decay = 0.5 ** (ageMs / evictionHalfLifeMs);
		const costPerByte = Math.max(0, entry.recomputeCostMs) / sizeBytes;
		return inflationL + costPerByte * decay;
	}

	/** Caches that may be evicted, those that save the least time for their bytes first. */
	function byPriority(): { readonly entry: CacheEntry; readonly priority: number }[] {
		const at = now();
		return [...caches.values()]
			.filter((entry) => entry.isPinned?.() !== true)
			.map((entry) => ({ entry, priority: gdSizePriority(entry, at) }))
			.sort(
				(a, b) =>
					a.priority - b.priority ||
					(a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0),
			);
	}

	type EvictionPlan = {
		readonly ok: boolean;
		readonly victims: readonly CacheEntry[];
		readonly offendingPhase: CapacityTimelinePhase | null;
		readonly evictableGpu: number;
		readonly evictableCpu: number;
	};

	/**
	 * Dry-run eviction plan over `candidates` in their order. Checks every phase of the timeline
	 * against `gpu`, `cpu`, and `unified` caps at once, so disjoint GPU-heavy and CPU-heavy phases
	 * never trigger a false unified refusal. Counts what each cache gives back after those before it,
	 * and asks for the timeline that holds once they are gone. Changes nothing.
	 *
	 * `below` is the priority that every victim must stay under, given what is then asked for.
	 */
	function planEviction(
		timelineOf: (gone: ReadonlySet<string>) => readonly CapacityTimelinePhase[],
		candidates: readonly { readonly entry: CacheEntry; readonly priority: number }[],
		below: (timeline: readonly CapacityTimelinePhase[]) => number = () => Number.POSITIVE_INFINITY,
		/** Whether whoever asks waits for what is leaving, so that nothing more has to go for it. */
		patient = false,
	): EvictionPlan {
		const freed = { gpu: 0, cpu: 0 };
		if (patient)
			for (const { gpu, cpu } of leaving.values()) {
				freed.gpu += gpu;
				freed.cpu += cpu;
			}
		const firstFailingPhase = (
			timeline: readonly CapacityTimelinePhase[],
		): CapacityTimelinePhase | null => {
			const other = others();
			for (const phase of timeline) {
				const nextGpu = other.gpu + Math.max(0, used.gpu - freed.gpu) + phase.bytes.gpu;
				const nextCpu = other.cpu + Math.max(0, used.cpu - freed.cpu) + phase.bytes.cpu;
				if (nextGpu > current.gpu) return phase;
				if (nextCpu > current.cpu) return phase;
				if (nextGpu + nextCpu > joint(phase.residencyClass ?? 'job-scratch')) return phase;
			}
			return null;
		};
		const gone = new Set<string>();
		const victims: CacheEntry[] = [];
		let failing = firstFailingPhase(timelineOf(gone));
		for (const { entry, priority } of candidates) {
			if (failing === null) break;
			const frees = entry.frees?.(gone) ?? entry.bytes;
			gone.add(entry.id);
			const timeline = timelineOf(gone);
			// The rest are worth more still.
			if (!(priority < below(timeline))) break;
			victims.push(entry);
			freed.gpu += frees.gpu;
			freed.cpu += frees.cpu;
			failing = firstFailingPhase(timeline);
		}
		if (failing === null && victims.length === 0 && patient) {
			freed.gpu = freed.cpu = 0;
			failing = firstFailingPhase(timelineOf(gone));
		}
		return {
			ok: failing === null,
			victims: failing === null ? victims : [],
			offendingPhase: failing,
			evictableGpu: freed.gpu,
			evictableCpu: freed.cpu,
		};
	}

	function executeEviction(victims: readonly CacheEntry[]): readonly string[] {
		if (victims.length === 0) return [];
		const at = now();
		const ids: string[] = [];
		for (const victim of victims) {
			if (caches.get(victim.id) !== victim) continue;
			const { bytes } = victim;
			const before = { ...used };
			const priority = gdSizePriority(victim, at);
			if (Number.isFinite(priority)) inflationL = Math.max(inflationL, priority);
			caches.delete(victim.id);
			let gone: void | Promise<unknown>;
			try {
				gone = victim.evict();
			} catch {
				// Whatever it still holds stays charged. It is no candidate again: it would fail again.
				emit({ kind: 'evict', owner: victim.owner, ok: false, measured: bytes });
				continue;
			}
			// What another cache still holds of it is charged to that one now.
			const released = { gpu: before.gpu - used.gpu, cpu: before.cpu - used.cpu };
			if (gone) {
				const done: Promise<unknown> = Promise.resolve(gone).then(
					() => leaving.delete(done),
					() => leaving.delete(done),
				);
				leaving.set(done, {
					gpu: Math.max(0, bytes.gpu - released.gpu),
					cpu: Math.max(0, bytes.cpu - released.cpu),
				});
			}
			evictions += 1;
			evictedBytes.gpu += released.gpu;
			evictedBytes.cpu += released.cpu;
			ids.push(victim.id);
			emit({
				kind: 'evict',
				owner: victim.owner,
				ok: true,
				residencyClass: 'reproducible-cache',
				evicted: [victim.id],
				measured: released,
			});
		}
		return ids;
	}

	/**
	 * Carry a plan out until the work fits. An eviction that fails leaves its bytes, so the rest is
	 * planned anew. Every round leaves fewer caches.
	 */
	function evictBy(plan: () => EvictionPlan) {
		const evicted: string[] = [];
		const freed = { gpu: 0, cpu: 0 };
		for (;;) {
			const next = plan();
			if (!next.ok || next.victims.length === 0) return { ...next, evicted, freed };
			const before = { ...used };
			evicted.push(...executeEviction(next.victims));
			freed.gpu += before.gpu - used.gpu;
			freed.cpu += before.cpu - used.cpu;
		}
	}
	const evictFor = (timeline: readonly CapacityTimelinePhase[]) =>
		evictBy(() => planEviction(() => timeline, byPriority()));

	/**
	 * Raises the limits for a request that fits within reach and not within them. An elastic budget
	 * follows what is asked for, and a job that began under the old limits would only learn it late.
	 */
	function stretch(gpu: number, cpu: number, residencyClass?: CapacityResidencyClass): void {
		if (!reach || fits(gpu, cpu, residencyClass)) return;
		const before = current;
		current = ceiling ? within(reach, ceiling) : reach;
		if (!fits(gpu, cpu, residencyClass)) {
			current = before;
			return;
		}
		reach = null;
		emit({
			kind: 'limits',
			owner: 'limits',
			ok: true,
			measured: { gpu: current.gpu, cpu: current.cpu },
		});
	}

	/** Whether what is never refused fits, once those that yield have made way. */
	function roomFor(gpu: number, cpu: number, residencyClass?: CapacityResidencyClass): boolean {
		stretch(gpu, cpu, residencyClass);
		for (const entry of [...caches.values()]) {
			if (fits(gpu, cpu, residencyClass)) return true;
			if (entry.yields) executeEviction([entry]);
		}
		return fits(gpu, cpu, residencyClass);
	}

	/**
	 * Whether a request fits. Caches that yield make way for it, and for another cache those that save
	 * less time for their bytes than it does. None goes unless the request then fits.
	 */
	function admits(
		request: CapacityRequest,
		residencyClass: CapacityResidencyClass,
		savesMs: number,
		patient: boolean,
	): boolean {
		const timelineOf = (gone: ReadonlySet<string>) => [
			{
				name: 'reserve',
				bytes: typeof request === 'function' ? request(gone) : request,
				residencyClass,
			},
		];
		if (residencyClass !== 'reproducible-cache')
			return evictBy(() =>
				planEviction(
					timelineOf,
					[...caches.values()]
						.filter((entry) => entry.yields)
						.map((entry) => ({ entry, priority: 0 })),
					undefined,
					patient,
				),
			).ok;
		return evictBy(() =>
			planEviction(
				timelineOf,
				byPriority(),
				([{ bytes }]: readonly CapacityTimelinePhase[]) =>
					inflationL + savesMs / Math.max(1, bytes.gpu + bytes.cpu),
				patient,
			),
		).ok;
	}

	function open(
		owner: string,
		request: CapacityBytes,
		residencyClass: CapacityResidencyClass,
		tag: string | null = null,
	): CapacityLease {
		reservations += 1;
		const entry: LiveEntry = { owner, residencyClass, gpu: 0, cpu: 0, tag };
		live.add(entry);
		charge(entry, request, residencyClass);
		let released = false;
		return {
			owner,
			residencyClass,
			bytes: () => ({ gpu: entry.gpu, cpu: entry.cpu }),
			commit(measured) {
				if (released) return false;
				if (!valid(measured)) throw new RangeError('measured bytes must be finite');
				const deltaGpu = measured.gpu - entry.gpu;
				const deltaCpu = measured.cpu - entry.cpu;
				const grows = deltaGpu > 0 || deltaCpu > 0;
				const ok = !grows || roomFor(deltaGpu, deltaCpu, entry.residencyClass);
				if (!ok) {
					overruns += 1;
					lastRefusal = makeRefusal(
						'commit',
						owner,
						deltaGpu,
						deltaCpu,
						0,
						0,
						entry.residencyClass,
					);
				}
				charge(entry, measured);
				emit({ kind: 'commit', owner, ok, residencyClass: entry.residencyClass, measured });
				return ok;
			},
			resize(next) {
				if (released || !valid(next)) return false;
				if (next.gpu === entry.gpu && next.cpu === entry.cpu) return true;
				const deltaGpu = next.gpu - entry.gpu;
				const deltaCpu = next.cpu - entry.cpu;
				if (!roomFor(deltaGpu, deltaCpu, entry.residencyClass)) {
					refusals += 1;
					const refusal = makeRefusal(
						'resize',
						owner,
						deltaGpu,
						deltaCpu,
						0,
						0,
						entry.residencyClass,
					);
					lastRefusal = refusal;
					emit({
						kind: 'resize',
						owner,
						ok: false,
						residencyClass: entry.residencyClass,
						measured: next,
						refusal,
					});
					return false;
				}
				charge(entry, next);
				emit({
					kind: 'resize',
					owner,
					ok: true,
					residencyClass: entry.residencyClass,
					measured: next,
				});
				return true;
			},
			release() {
				if (released) return;
				released = true;
				charge(entry, { gpu: 0, cpu: 0 });
				live.delete(entry);
				emit({ kind: 'release', owner, ok: true, residencyClass: entry.residencyClass });
			},
			released: () => released,
		};
	}

	function refuseTimeline(
		owner: string,
		{ name, bytes, residencyClass = 'job-scratch' }: CapacityTimelinePhase,
		evictableGpu: number,
		evictableCpu: number,
	): CapacityTimelineAdmission {
		refusals += 1;
		const refusal = makeRefusal(
			name,
			owner,
			bytes.gpu,
			bytes.cpu,
			evictableGpu,
			evictableCpu,
			residencyClass,
		);
		lastRefusal = refusal;
		emit({ kind: 'timeline-admit', owner, ok: false, phase: name, request: bytes, refusal });
		return { ok: false, refusal };
	}

	function admitTimelineWithTag(
		owner: string,
		timeline: readonly CapacityTimelinePhase[],
		admitOptions: { readonly allowEviction?: boolean } = {},
		tag: string | null = null,
	): CapacityTimelineAdmission {
		if (timeline.length === 0) {
			throw new RangeError('capacity timeline must contain at least one phase');
		}
		let peakGpu = 0;
		let peakCpu = 0;
		let peakPhase = timeline[0]!;
		for (const phase of timeline) {
			if (!valid(phase.bytes)) {
				throw new RangeError(
					`capacity timeline phase "${phase.name}" bytes must be finite and non-negative`,
				);
			}
			const score = phase.bytes.gpu + phase.bytes.cpu;
			const bestScore = peakGpu + peakCpu;
			if (phase.bytes.gpu > peakGpu || phase.bytes.cpu > peakCpu || score > bestScore) {
				peakGpu = Math.max(peakGpu, phase.bytes.gpu);
				peakCpu = Math.max(peakCpu, phase.bytes.cpu);
				peakPhase = phase;
			}
		}

		stretch(peakGpu, peakCpu, peakPhase.residencyClass ?? 'job-scratch');
		// Nothing is evicted unless the full timeline is confirmed to fit.
		const room = admitOptions.allowEviction === false ? null : evictFor(timeline);
		const failing = room
			? room.ok
				? null
				: (room.offendingPhase ?? timeline[0]!)
			: timeline.find(
					({ bytes, residencyClass }) =>
						!fits(bytes.gpu, bytes.cpu, residencyClass ?? 'job-scratch'),
				);
		if (failing)
			return refuseTimeline(owner, failing, room?.evictableGpu ?? 0, room?.evictableCpu ?? 0);
		const evicted = room?.evicted ?? [];
		const first = timeline[0]!;
		const initialClass = first.residencyClass ?? 'job-scratch';
		const entry: LiveEntry = { owner, residencyClass: initialClass, gpu: 0, cpu: 0, tag };
		reservations += 1;
		live.add(entry);
		charge(entry, first.bytes, initialClass);
		let currentPhaseName = first.name;
		let released = false;
		// Mutable post-true-up table: preflight estimates until `trueUp` records
		// measured bytes, so `advancePhase` never reverts to stale estimates.
		const phaseByName = new Map<string, CapacityTimelinePhase>(timeline.map((p) => [p.name, p]));

		emit({
			kind: 'timeline-admit',
			owner,
			ok: true,
			residencyClass: initialClass,
			phase: peakPhase.name,
			request: { gpu: peakGpu, cpu: peakCpu },
			...(evicted.length > 0 ? { evicted } : {}),
		});

		const lease: CapacityTimelineLease = {
			owner,
			phase: () => currentPhaseName,
			bytes: () => ({ gpu: entry.gpu, cpu: entry.cpu }),
			released: () => released,
			advancePhase(phaseName) {
				if (released) return false;
				const next = phaseByName.get(phaseName);
				if (!next) return false;
				currentPhaseName = next.name;
				const deltaGpu = next.bytes.gpu - entry.gpu;
				const deltaCpu = next.bytes.cpu - entry.cpu;
				const nextClass = next.residencyClass ?? entry.residencyClass;
				const ok = (deltaGpu <= 0 && deltaCpu <= 0) || fits(deltaGpu, deltaCpu, nextClass);
				if (!ok) {
					overruns += 1;
					lastRefusal = makeRefusal(next.name, owner, deltaGpu, deltaCpu, 0, 0, nextClass);
				}
				charge(entry, next.bytes, nextClass);
				emit({
					kind: 'timeline-phase',
					owner,
					ok,
					phase: next.name,
					residencyClass: entry.residencyClass,
					measured: next.bytes,
				});
				return ok;
			},
			trueUp(measured, options) {
				if (released || !valid(measured)) return false;
				const table = options?.phaseTable;
				if (table) {
					for (const row of table) {
						if (!phaseByName.has(row.name))
							throw new RangeError(`capacity true-up names undeclared phase "${row.name}"`);
						if (!valid(row.bytes))
							throw new RangeError(
								`capacity true-up phase "${row.name}" bytes must be finite and non-negative`,
							);
					}
				}
				const deltaGpu = measured.gpu - entry.gpu;
				const deltaCpu = measured.cpu - entry.cpu;
				const held = entry.residencyClass;
				const ok = (deltaGpu <= 0 && deltaCpu <= 0) || fits(deltaGpu, deltaCpu, held);
				if (!ok) {
					lastRefusal = makeRefusal(currentPhaseName, owner, deltaGpu, deltaCpu, 0, 0, held);
					if (options?.bid) {
						refusals += 1;
						return false;
					}
					overruns += 1;
				}
				charge(entry, measured);
				if (table) {
					for (const row of table)
						phaseByName.set(row.name, { ...phaseByName.get(row.name)!, bytes: row.bytes });
				} else {
					const base = phaseByName.get(currentPhaseName)!.bytes;
					const scaleGpu = base.gpu > 0 ? measured.gpu / base.gpu : 1;
					const scaleCpu = base.cpu > 0 ? measured.cpu / base.cpu : 1;
					for (const [name, phase] of phaseByName) {
						phaseByName.set(
							name,
							name === currentPhaseName
								? { ...phase, bytes: measured }
								: {
										...phase,
										bytes: { gpu: phase.bytes.gpu * scaleGpu, cpu: phase.bytes.cpu * scaleCpu },
									},
						);
					}
				}
				emit({
					kind: 'commit',
					owner,
					ok,
					phase: currentPhaseName,
					residencyClass: entry.residencyClass,
					measured,
				});
				return ok;
			},
			commit(finalBytes, residencyClass = 'committed-optical') {
				if (released || !valid(finalBytes)) return false;
				const deltaGpu = finalBytes.gpu - entry.gpu;
				const deltaCpu = finalBytes.cpu - entry.cpu;
				const ok = (deltaGpu <= 0 && deltaCpu <= 0) || fits(deltaGpu, deltaCpu, residencyClass);
				if (!ok) {
					overruns += 1;
					lastRefusal = makeRefusal('commit', owner, deltaGpu, deltaCpu, 0, 0, residencyClass);
				}
				charge(entry, finalBytes, residencyClass);
				emit({
					kind: 'commit',
					owner,
					ok,
					phase: 'commit',
					residencyClass,
					measured: finalBytes,
				});
				return ok;
			},
			release() {
				if (released) return;
				released = true;
				charge(entry, { gpu: 0, cpu: 0 });
				live.delete(entry);
				emit({
					kind: 'release',
					owner,
					ok: true,
					phase: currentPhaseName,
					residencyClass: entry.residencyClass,
				});
			},
		};

		return {
			ok: true,
			lease,
			evicted,
			evictedBytes: room?.freed ?? NOTHING,
			peak: { gpu: peakGpu, cpu: peakCpu },
		};
	}

	function reserveWithTag(
		owner: string,
		asked: CapacityRequest,
		residencyClass: CapacityResidencyClass = 'committed-optical',
		savesMs = 0,
		patient = false,
		tag: string | null = null,
	): CapacityLease | null {
		const bytesNow = () => {
			const bytes = typeof asked === 'function' ? asked(NONE_GONE) : asked;
			if (!valid(bytes)) throw new RangeError('capacity request must be finite and non-negative');
			return bytes;
		};
		const first = bytesNow();
		stretch(first.gpu, first.cpu, residencyClass);
		const room = admits(asked, residencyClass, savesMs, patient);
		const request = bytesNow();
		if (!room) {
			refusals += 1;
			const refusal = makeRefusal(
				'reserve',
				owner,
				request.gpu,
				request.cpu,
				0,
				0,
				residencyClass,
			);
			lastRefusal = refusal;
			emit({ kind: 'reserve', owner, ok: false, residencyClass, request, refusal });
			return null;
		}
		const lease = open(owner, request, residencyClass, tag);
		emit({ kind: 'reserve', owner, ok: true, residencyClass, request });
		return lease;
	}

	function requireWithTag(
		owner: string,
		request: CapacityBytes,
		residencyClass: CapacityResidencyClass = 'pinned-structural',
		tag: string | null = null,
	): CapacityLease {
		if (!valid(request)) throw new RangeError('capacity request must be finite and non-negative');
		const ok = roomFor(request.gpu, request.cpu, residencyClass);
		if (!ok) {
			overruns += 1;
			lastRefusal = makeRefusal('require', owner, request.gpu, request.cpu, 0, 0);
		}
		const lease = open(owner, request, residencyClass, tag);
		emit({ kind: 'require', owner, ok, residencyClass, request });
		return lease;
	}

	const base = {
		/** All scoped views of this pool share one object-charge registry. */
		ledgerIdentity: Object.freeze({}),
		/**
		 * Reserve before dispatch; `null` is pressure (nothing is charged). A cache that says how much
		 * time it saves may take the place of caches that save less for their bytes. Nothing is evicted
		 * for a request that is refused.
		 */
		reserve(
			owner: string,
			asked: CapacityRequest,
			residencyClass: CapacityResidencyClass = 'committed-optical',
			savesMs = 0,
			/** Whether this is asked again once `settled`: then no more is evicted than makes the room by then. */
			patient = false,
		): CapacityLease | null {
			return reserveWithTag(owner, asked, residencyClass, savesMs, patient, null);
		},
		/** When all that was evicted so far is no longer charged; `null` where none is. */
		settled: (): Promise<unknown> | null => (leaving.size ? Promise.all(leaving.keys()) : null),
		/**
		 * Charge required state that is never refused: the physical transport
		 * problem and the coarsest complete field. Over the limit it is an overrun,
		 * reported, and every optional reservation is refused until it shrinks.
		 */
		require(
			owner: string,
			request: CapacityBytes,
			residencyClass: CapacityResidencyClass = 'pinned-structural',
		): CapacityLease {
			return requireWithTag(owner, request, residencyClass, null);
		},
		/**
		 * Admit an ordered phase timeline with dry-run GreedyDual-Size eviction of
		 * unpinned reproducible caches before mutating state (C12/C17).
		 */
		admitTimeline(
			owner: string,
			timeline: readonly CapacityTimelinePhase[],
			admitOptions: { readonly allowEviction?: boolean } = {},
		): CapacityTimelineAdmission {
			return admitTimelineWithTag(owner, timeline, admitOptions, null);
		},
		/**
		 * Register an evictable reproducible cache entry (receiver geometry,
		 * relightable source channels, etc.) for dry-run GreedyDual-Size eviction.
		 */
		registerCache(registration: ReproducibleCacheRegistration): void {
			if (!valid(registration.bytes)) {
				throw new RangeError('cache entry bytes must be finite and non-negative');
			}
			caches.set(registration.id, {
				id: registration.id,
				owner: registration.owner,
				bytes: { gpu: registration.bytes.gpu, cpu: registration.bytes.cpu },
				recomputeCostMs: Math.max(0, registration.recomputeCostMs),
				lastUsedAt: registration.lastUsedAt ?? now(),
				...(registration.isPinned ? { isPinned: registration.isPinned } : {}),
				...(registration.yields ? { yields: true } : {}),
				...(registration.frees ? { frees: registration.frees } : {}),
				evict: registration.evict,
			});
		},
		touchCache(id: string, recomputeCostMs?: number): void {
			const entry = caches.get(id);
			if (!entry) return;
			entry.lastUsedAt = now();
			if (recomputeCostMs !== undefined && Number.isFinite(recomputeCostMs)) {
				entry.recomputeCostMs = Math.max(0, recomputeCostMs);
			}
		},
		/** An entry holds more or less than when it was registered. */
		resizeCache(id: string, bytes: CapacityBytes): void {
			if (!valid(bytes)) throw new RangeError('cache entry bytes must be finite and non-negative');
			const entry = caches.get(id);
			if (entry) entry.bytes = { gpu: bytes.gpu, cpu: bytes.cpu };
		},
		unregisterCache(id: string): boolean {
			return caches.delete(id);
		},
		/**
		 * Derive a smaller cap from device support; never larger than the ledger's ceiling. Once, a
		 * request may raise it as far as `further`.
		 */
		setLimits(next: CapacityLimits, further: CapacityLimits | null = null) {
			if (!validLimits(next) || (further && !validLimits(further)))
				throw new RangeError('capacity limits must be finite and non-negative');
			current = ceiling ? within(next, ceiling) : { ...next };
			reach = further && { ...further };
			emit({
				kind: 'limits',
				owner: 'limits',
				ok: true,
				measured: { gpu: current.gpu, cpu: current.cpu },
			});
		},
		/** Let unpinned caches go, cheapest to rebuild first, until no more than `target` is held. */
		trim(target: number): readonly string[] {
			const evicted: string[] = [];
			for (;;) {
				const at = now();
				const other = others();
				if (used.gpu + used.cpu + other.gpu + other.cpu <= target) return evicted;
				const next = [...caches.values()]
					.filter((entry) => entry.isPinned?.() !== true)
					.sort((a, b) => gdSizePriority(a, at) - gdSizePriority(b, at))[0];
				if (!next) return evicted;
				evicted.push(...executeEviction([next]));
			}
		},
		/** Opt-in event observer: no allocation or callback when unused. */
		observe(observer: (event: OpticalCapacityEvent) => void): () => void {
			observers.add(observer);
			return () => observers.delete(observer);
		},
		limits: () => ({ ...current }),
		/** What a ledger that follows this one may raise its limits to by itself. */
		reach: (): CapacityLimits | null => options.reach?.() ?? null,
		demand: (): CapacityDemand => ({ ...demanded, shortages }),
		/** An allocation that the ledger had room for failed. */
		noteShortage(): void {
			shortages += 1;
			reach = null;
		},
		/** Hands on what the work asked for, here or in the worker whose bytes this ledger counts. */
		learn(demand: CapacityDemand, strained: boolean): void {
			options.learn?.(demand, strained);
		},
		held: (): CapacityBytes => ({ gpu: used.gpu, cpu: used.cpu }),
		others: (): CapacityBytes => others(),
		stats(): OpticalCapacityStats {
			const owners: Record<string, { gpu: number; cpu: number }> = {};
			const scratchOwners: Record<string, { gpu: number; cpu: number }> = {};
			for (const { owner, gpu, cpu, residencyClass } of live) {
				const total = (owners[owner] ??= { gpu: 0, cpu: 0 });
				total.gpu += gpu;
				total.cpu += cpu;
				if (residencyClass === 'job-scratch' && (gpu || cpu)) {
					const scratch = (scratchOwners[owner] ??= { gpu: 0, cpu: 0 });
					scratch.gpu += gpu;
					scratch.cpu += cpu;
				}
			}
			return {
				limits: { ...current },
				used: { ...used },
				peak: { ...peak },
				unified: {
					limit: current.unified ?? null,
					used: used.gpu + used.cpu,
					peak: unifiedPeak,
				},
				byClass: {
					'pinned-structural': { ...byClass['pinned-structural'] },
					'committed-optical': { ...byClass['committed-optical'] },
					'reproducible-cache': { ...byClass['reproducible-cache'] },
					'job-scratch': { ...byClass['job-scratch'] },
				},
				leases: live.size,
				reservations,
				refusals,
				overruns,
				evictions,
				evictedBytes: { ...evictedBytes },
				cacheCount: caches.size,
				lastRefusal,
				owners,
				scratchOwners,
			};
		},
		/** Live `job-scratch` bytes owned by a specific scope tag. */
		scratchFor(tag: string): {
			readonly gpu: number;
			readonly cpu: number;
			readonly owners: Record<string, CapacityBytes>;
		} {
			let gpu = 0;
			let cpu = 0;
			const owners: Record<string, { gpu: number; cpu: number }> = {};
			for (const entry of live) {
				if (entry.residencyClass !== 'job-scratch' || entry.tag !== tag) continue;
				if (!entry.gpu && !entry.cpu) continue;
				gpu += entry.gpu;
				cpu += entry.cpu;
				const own = (owners[entry.owner] ??= { gpu: 0, cpu: 0 });
				own.gpu += entry.gpu;
				own.cpu += entry.cpu;
			}
			return { gpu, cpu, owners };
		},
		/** Live `job-scratch` grouped by non-null scope tag. */
		scratchByTag(): Record<
			string,
			{ readonly gpu: number; readonly cpu: number; readonly owners: Record<string, CapacityBytes> }
		> {
			const byTag: Record<
				string,
				{ gpu: number; cpu: number; owners: Record<string, { gpu: number; cpu: number }> }
			> = {};
			for (const entry of live) {
				if (entry.residencyClass !== 'job-scratch' || entry.tag === null) continue;
				if (!entry.gpu && !entry.cpu) continue;
				const bucket = (byTag[entry.tag] ??= { gpu: 0, cpu: 0, owners: {} });
				bucket.gpu += entry.gpu;
				bucket.cpu += entry.cpu;
				const own = (bucket.owners[entry.owner] ??= { gpu: 0, cpu: 0 });
				own.gpu += entry.gpu;
				own.cpu += entry.cpu;
			}
			return byTag;
		},
		/** Reassign ownership tag on live leases (e.g. when a continuation adopts an early look). */
		retag(
			fromTag: string,
			toTag: string | null,
			options?: { readonly onlyJobScratch?: boolean; readonly onlyWithCpu?: boolean },
		): number {
			let moved = 0;
			for (const entry of live) {
				if (entry.tag !== fromTag) continue;
				if (options?.onlyJobScratch && entry.residencyClass !== 'job-scratch') continue;
				if (options?.onlyWithCpu && entry.cpu <= 0) continue;
				entry.tag = toTag;
				moved += 1;
			}
			return moved;
		},
	};

	type ScopedLedger = typeof base & {
		/**
		 * Return a view backed by this exact ledger that tags newly created leases
		 * with `tag` (static string or dynamic getter evaluated at reservation time).
		 */
		scoped(tag: string | (() => string | null)): ScopedLedger;
	};

	const scoped = (tag: string | (() => string | null)): ScopedLedger => {
		const resolveTag = () => (typeof tag === 'function' ? tag() : tag);
		return {
			...base,
			reserve(owner, asked, residencyClass = 'committed-optical', savesMs = 0, patient = false) {
				return reserveWithTag(owner, asked, residencyClass, savesMs, patient, resolveTag());
			},
			require(owner, request, residencyClass = 'pinned-structural') {
				return requireWithTag(owner, request, residencyClass, resolveTag());
			},
			admitTimeline(owner, timeline, admitOptions = {}) {
				return admitTimelineWithTag(owner, timeline, admitOptions, resolveTag());
			},
			scoped,
		};
	};

	return { ...base, scoped };
}

export type OpticalCapacity = ReturnType<typeof createOpticalCapacity>;
