/**
 * I1 · two bounded cooperative work units.
 *
 * The coherent receiver batch uses one fixed-cap kernel. Divergent secondary
 * paths compare compact active slots, a material-sorted queue and indirect
 * trace/shadow dispatch at equal seeds and completed queries. Receiver and
 * sample ids survive compaction. Both units stop issuing work on cancellation
 * and check the request token when an already-submitted batch completes.
 */
import { yieldCooperative } from './yield';

/**
 * One wall-clock slice that exceeded the watchdog, with enough context to
 * attribute it (WS5 qualification): the work phase it ran in, absolute worker
 * time (`timeOrigin + now`, comparable to Chrome trace GC events), and the JS
 * heap delta across the slice (`null` where `performance.memory` is absent). A
 * negative delta means a collection ran inside the slice.
 */
export type SliceBreach = {
	/** 1-based breach serial within this clock. */
	readonly serial: number;
	readonly phase: string | null;
	readonly elapsedMs: number;
	readonly startedAtMs: number;
	readonly endedAtMs: number;
	readonly heapUsedBeforeBytes: number | null;
	readonly heapUsedAfterBytes: number | null;
};

/** Cap on retained breach records (the count itself is never capped). */
export const SLICE_BREACH_RECORD_LIMIT = 64;

export type SliceClockStats = {
	readonly longestUnitMs: number;
	readonly sliceCount: number;
	readonly yieldCount: number;
	readonly watchdogBreaches: number;
	readonly totalWorkMs: number;
	/** First `SLICE_BREACH_RECORD_LIMIT` watchdog breaches, in order. */
	readonly breaches: readonly SliceBreach[];
};

export type SliceClock = {
	/**
	 * Start a slice, or relabel the one already running: work continues in the same task until
	 * something yields, so consecutive phases count as one slice. `phase` labels this and
	 * following slices until the next labelled call.
	 */
	beginUnit(phase?: string): void;
	/** Close and record the current slice. Call it only where the task really ends or yields. */
	endUnit(): void;
	/** True when elapsed work since `beginUnit()` reached `softBudgetMs`. */
	shouldYield(): boolean;
	/**
	 * Check cancellation and, when `shouldYield()` holds, record the completed
	 * unit duration, yield cooperatively, restart the slice clock, and re-check
	 * cancellation. Returns `false` if cancelled before or after yielding.
	 */
	checkpoint(shouldStop?: () => boolean): Promise<boolean>;
	/** Finalize the current slice duration and return accumulated telemetry. */
	finish(): SliceClockStats;
	stats(): SliceClockStats;
	/** Counts what another clock measured on this thread, too. */
	absorb(other: SliceClockStats): void;
};

/**
 * Cooperative slice clock enforcing 8 ms soft / 16 ms watchdog budgets (WS5/C18).
 */
export function createSliceClock(
	options: {
		readonly softBudgetMs?: number;
		readonly watchdogMs?: number;
		readonly now?: () => number;
		readonly yieldTask?: () => Promise<void>;
		/** Totals of an earlier clock on the same job, continued by this one. */
		readonly resume?: SliceClockStats;
	} = {},
): SliceClock {
	const softBudgetMs = Math.max(0.5, options.softBudgetMs ?? 8);
	const watchdogMs = Math.max(softBudgetMs, options.watchdogMs ?? 16);
	const now =
		options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
	const yieldTask = options.yieldTask ?? yieldCooperative;

	let unitStart = now();
	let active = true;
	let longestUnitMs = options.resume?.longestUnitMs ?? 0;
	let sliceCount = options.resume?.sliceCount ?? 0;
	let yieldCount = options.resume?.yieldCount ?? 0;
	let watchdogBreaches = options.resume?.watchdogBreaches ?? 0;
	let totalWorkMs = options.resume?.totalWorkMs ?? 0;
	let phase: string | null = null;
	let unitStartHeap: number | null = null;
	let unitStartEpochMs = 0;
	const breaches: SliceBreach[] = [...(options.resume?.breaches ?? [])];
	const heapUsed = (): number | null => {
		const memory = (globalThis as { performance?: { memory?: { usedJSHeapSize?: number } } })
			.performance?.memory;
		return typeof memory?.usedJSHeapSize === 'number' ? memory.usedJSHeapSize : null;
	};
	const epochMs = (): number =>
		typeof performance !== 'undefined' ? performance.timeOrigin + performance.now() : Date.now();
	const openUnit = () => {
		unitStart = now();
		active = true;
		unitStartHeap = heapUsed();
		unitStartEpochMs = epochMs();
	};

	const closeUnit = () => {
		if (!active) return;
		const elapsed = Math.max(0, now() - unitStart);
		active = false;
		totalWorkMs += elapsed;
		sliceCount += 1;
		if (elapsed > longestUnitMs) longestUnitMs = elapsed;
		if (elapsed > watchdogMs) {
			watchdogBreaches += 1;
			if (breaches.length < SLICE_BREACH_RECORD_LIMIT) {
				breaches.push({
					serial: watchdogBreaches,
					phase,
					elapsedMs: elapsed,
					startedAtMs: unitStartEpochMs,
					endedAtMs: epochMs(),
					heapUsedBeforeBytes: unitStartHeap,
					heapUsedAfterBytes: heapUsed(),
				});
			}
		}
	};

	const snapshot = (): SliceClockStats => ({
		longestUnitMs,
		sliceCount,
		yieldCount,
		watchdogBreaches,
		totalWorkMs,
		breaches: breaches.slice(),
	});

	return {
		beginUnit(label) {
			if (label !== undefined) phase = label;
			if (!active) openUnit();
		},
		endUnit() {
			closeUnit();
		},
		shouldYield() {
			return now() - unitStart >= softBudgetMs;
		},
		async checkpoint(shouldStop) {
			if (shouldStop?.()) {
				closeUnit();
				return false;
			}
			if (now() - unitStart >= softBudgetMs) {
				closeUnit();
				yieldCount += 1;
				await yieldTask();
				openUnit();
				if (shouldStop?.()) {
					closeUnit();
					return false;
				}
			}
			return true;
		},
		finish() {
			closeUnit();
			return snapshot();
		},
		stats: snapshot,
		absorb(other) {
			longestUnitMs = Math.max(longestUnitMs, other.longestUnitMs);
			sliceCount += other.sliceCount;
			yieldCount += other.yieldCount;
			watchdogBreaches += other.watchdogBreaches;
			totalWorkMs += other.totalWorkMs;
			breaches.push(...other.breaches.slice(0, SLICE_BREACH_RECORD_LIMIT - breaches.length));
		},
	};
}

/** Run a paused build to completion without pausing. */
export function drainSteps<T>(steps: Generator<void, T, void>): T {
	let step = steps.next();
	while (!step.done) step = steps.next();
	return step.value;
}

/**
 * Drive a paused build to completion, yielding whenever the slice budget is
 * spent. Returns `null` when cancelled.
 */
export async function runCooperativeSteps<T>(
	/** A promise that it yields is waited for: nothing can be done here until then. */
	steps: Generator<void | Promise<unknown>, T, void>,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<{ readonly value: T } | null> {
	for (;;) {
		const step = steps.next();
		if (step.done) return { value: step.value };
		if (step.value) {
			clock.endUnit();
			await step.value;
			if (shouldStop?.()) return null;
			clock.beginUnit();
			continue;
		}
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	}
}

/** Adaptive batch size: 32–256 operations or one elapsed-time ceiling. */
export type CooperativeBatchOptions = {
	readonly min?: number;
	readonly max?: number;
	/** Stop extending a batch after this many ms of observed CPU cost. */
	readonly budgetMs?: number;
	readonly now?: () => number;
};

export type CooperativeStats = {
	readonly batches: number;
	readonly items: number;
	readonly skipped: number;
	readonly longestBatchMs: number;
	readonly maxBatchSize: number;
};

export type CooperativeStopReason = 'cancelled' | 'superseded' | 'budget' | null;

/** Run `operate` over ids in bounded batches, yielding to the event loop. */
export async function runCooperativeBatches<T>(
	ids: readonly number[],
	operate: (id: number, index: number) => T | Promise<T>,
	shouldStop: () => boolean,
	yieldTask: () => Promise<void>,
	options: CooperativeBatchOptions = {},
): Promise<{
	readonly values: T[];
	readonly stopped: CooperativeStopReason;
	readonly stats: CooperativeStats;
}> {
	const min = Math.max(1, options.min ?? 32);
	const max = Math.max(min, options.max ?? 256);
	const budgetMs = options.budgetMs ?? 4;
	const now = options.now ?? (() => performance.now());
	const values: T[] = [];
	let batches = 0;
	let items = 0;
	let skipped = 0;
	let longestBatchMs = 0;
	let maxBatchSize = 0;
	let index = 0;
	while (index < ids.length) {
		if (shouldStop()) {
			return {
				values,
				stopped: 'cancelled',
				stats: { batches, items, skipped, longestBatchMs, maxBatchSize },
			};
		}
		const start = now();
		let completed = 0;
		let batchSize = 0;
		while (index < ids.length && batchSize < max) {
			if (batchSize >= min) {
				if (now() - start >= budgetMs) break;
				if (shouldStop()) {
					return {
						values,
						stopped: 'cancelled',
						stats: { batches, items, skipped, longestBatchMs, maxBatchSize },
					};
				}
			}
			const id = ids[index]!;
			values.push(await operate(id, index));
			index += 1;
			batchSize += 1;
			completed += 1;
			items += 1;
		}
		batches += 1;
		maxBatchSize = Math.max(maxBatchSize, batchSize);
		longestBatchMs = Math.max(longestBatchMs, now() - start);
		if (completed === 0) break;
		if (index < ids.length) await yieldTask();
	}
	return {
		values,
		stopped: shouldStop() ? 'cancelled' : null,
		stats: { batches, items, skipped, longestBatchMs, maxBatchSize },
	};
}

/** One coherent receiver batch: one fixed tile/work cap per kernel dispatch. */
export type CoherentBatchResult<T> = {
	readonly values: readonly { readonly receiver: number; readonly value: T }[];
	readonly tiles: number;
	readonly workCap: number;
	readonly stopped: boolean;
};

export async function runCoherentReceiverBatch<T>(
	receivers: readonly number[],
	tileCap: number,
	workCap: number,
	operate: (receiver: number) => T | Promise<T>,
	shouldStop: () => boolean,
	yieldTask: () => Promise<void>,
	now: () => number = () => performance.now(),
): Promise<CoherentBatchResult<T>> {
	const values: { receiver: number; value: T }[] = [];
	const cap = Math.max(1, Math.min(tileCap, workCap));
	let tiles = 0;
	let work = 0;
	for (let start = 0; start < receivers.length; start += cap) {
		if (shouldStop()) return { values, tiles, workCap, stopped: true };
		const end = Math.min(receivers.length, start + cap);
		for (let index = start; index < end; index += 1) {
			if (work >= workCap) {
				if (tiles > 0) await yieldTask();
				tiles += 1;
				work = 0;
				if (shouldStop()) return { values, tiles, workCap, stopped: true };
			}
			const receiver = receivers[index]!;
			values.push({ receiver, value: await operate(receiver) });
			work += 1;
		}
		tiles += 1;
		if (end < receivers.length) await yieldTask();
		// Touch the clock so the caller can account actual elapsed work when
		// adapting the cap, without introducing a timer here.
		void now();
	}
	return { values, tiles, workCap, stopped: shouldStop() };
}

/** A divergent secondary path item; ids are preserved through compaction. */
export type DivergentPath = {
	readonly receiver: number;
	readonly sample: number;
	readonly material: string;
	readonly kind: 'trace' | 'shadow';
	/** Pre-drawn random numbers or seed; identical across strategies. */
	readonly seed: number;
	readonly weight: number;
};

export type DivergentResult<T> = {
	readonly receiver: number;
	readonly sample: number;
	readonly value: T;
};

export type DivergentStrategy = 'compact-active' | 'material-sorted' | 'dispatch';

export type DivergentComparison<T> = {
	readonly strategy: DivergentStrategy;
	readonly results: readonly DivergentResult<T>[];
	readonly dispatches: number;
	readonly completed: number;
	readonly abandoned: number;
	readonly bytes: number;
	readonly order: readonly number[];
};

/**
 * Execute divergent paths in one of the three bounded strategies. Every
 * strategy draws the same per-item seed and preserves receiver/sample ids, so
 * results compare exactly. Compaction removes completed or cancelled slots
 * before the next dispatch; cancellation stops issuing dispatches.
 */
export function runDivergentPaths<T>(
	paths: readonly DivergentPath[],
	strategy: DivergentStrategy,
	dispatch: (path: DivergentPath, dispatchIndex: number) => T,
	shouldStop: () => boolean,
	dispatchCap = 256,
): DivergentComparison<T> {
	const active = paths.map((path, index) => ({ path, index }));
	const results: DivergentResult<T>[] = [];
	let dispatches = 0;
	let completed = 0;
	let abandoned = 0;
	let bytes = 0;
	const order: number[] = [];
	const cap = Math.max(1, dispatchCap);
	const emit = (entry: (typeof active)[number]): void => {
		dispatches += 1;
		order.push(entry.index);
		const value = dispatch(entry.path, dispatches);
		completed += 1;
		results.push({
			receiver: entry.path.receiver,
			sample: entry.path.sample,
			value,
		});
		// Rough accounting for one result packet (id + value in bytes).
		bytes += 8 + 8 * 4;
	};
	if (strategy === 'dispatch') {
		// Independent trace and shadow queues issue bounded alternating dispatches.
		const trace = active.filter((entry) => entry.path.kind === 'trace');
		const shadow = active.filter((entry) => entry.path.kind === 'shadow');
		let stopped = false;
		while (!stopped && (trace.length > 0 || shadow.length > 0)) {
			if (shouldStop()) {
				abandoned += trace.length + shadow.length;
				break;
			}
			const batch: typeof active = [];
			for (const list of [trace, shadow]) {
				while (list.length > 0 && batch.length < cap) batch.push(list.shift()!);
			}
			if (batch.length === 0) break;
			for (let index = 0; index < batch.length; index += 1) {
				if (shouldStop()) {
					abandoned += batch.length - index + trace.length + shadow.length;
					trace.length = 0;
					shadow.length = 0;
					stopped = true;
					break;
				}
				emit(batch[index]!);
			}
		}
	} else {
		// Compact active slots keep original order; material-sorted orders by
		// material then receiver/sample. Both compact consumed slots before the
		// next bounded dispatch and preserve original ids on every result.
		const remaining =
			strategy === 'material-sorted'
				? active
						.slice()
						.sort(
							(a, b) =>
								a.path.material.localeCompare(b.path.material) ||
								a.path.receiver - b.path.receiver ||
								a.path.sample - b.path.sample ||
								a.index - b.index,
						)
				: active.slice();
		let stopped = false;
		while (!stopped && remaining.length > 0) {
			if (shouldStop()) {
				abandoned += remaining.length;
				break;
			}
			const batch = remaining.splice(0, cap);
			for (let index = 0; index < batch.length; index += 1) {
				if (shouldStop()) {
					abandoned += batch.length - index + remaining.length;
					remaining.length = 0;
					stopped = true;
					break;
				}
				emit(batch[index]!);
			}
		}
	}
	if (results.length > 1) {
		results.sort((a, b) => a.receiver - b.receiver || a.sample - b.sample);
	}
	return { strategy, results, dispatches, completed, abandoned, bytes, order };
}

const SORT_RUN = 2048;

/** `[...items].sort(compare)`, stable, pausing between short runs and merges. */
export function* sortedSteps<T>(
	items: readonly T[],
	compare: (a: T, b: T) => number,
): Generator<void, T[], void> {
	let from: T[] = [];
	for (let start = 0; start < items.length; start += SORT_RUN) {
		for (const item of items.slice(start, start + SORT_RUN).sort(compare)) from.push(item);
		yield;
	}
	for (let width = SORT_RUN; width < items.length; width *= 2) {
		const to: T[] = [];
		for (let start = 0; start < from.length; start += 2 * width) {
			const middle = Math.min(start + width, from.length);
			const end = Math.min(start + 2 * width, from.length);
			let left = start;
			let right = middle;
			while (left < middle || right < end) {
				const takeLeft = right >= end || (left < middle && compare(from[left]!, from[right]!) <= 0);
				to.push(from[takeLeft ? left++ : right++]!);
				if (to.length % SORT_RUN === 0) yield;
			}
		}
		from = to;
	}
	return from;
}
