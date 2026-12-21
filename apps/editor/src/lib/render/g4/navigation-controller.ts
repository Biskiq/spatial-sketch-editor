/**
 * G4 Stage 6b WS2 · main-thread raster navigation controller.
 *
 * It mirrors the verified caustic request observed by the G3 stage each frame
 * and the D1 display layout currently in the raster bank. A navigation bank is
 * requested only when the full target identity (generation, epoch, level,
 * layout and worker residency) changes, never on camera motion, and is
 * installed only if that identity is still current when the reply arrives. Any
 * change of generation, epoch, layout, residency, invalidation, withholding,
 * release or display layout clears the installed term synchronously before the
 * next draw. Failed or transient requests retry with backoff and never hot-loop.
 */
import type { D1DisplayLayout } from '../skylight/bounce-d1';
import type { CausticStageRequest } from './publication-binding';
import type {
	CausticNavigationBank,
	CausticNavigationOutcome,
	CausticNavigationRequest,
	CausticNavigationStats,
} from './navigation-display';
import { CAUSTIC_GENERATION_CONTRACT } from './publication';

export type CausticNavigationClient = {
	causticNavigation(
		request: CausticNavigationRequest,
		signal?: AbortSignal,
	): Promise<CausticNavigationOutcome>;
	/** Worker realm/snapshot residency identity; null when residency is lost. */
	residencyKey(): string | null;
};

export type CausticNavigationReceiver = {
	/** Install a bank atomically; false means the receiver refused it. */
	installCausticNavigation(bank: CausticNavigationBank | null): boolean;
	clearCausticNavigation(): void;
	/** Optional receiver-side invalidation signal (display/sky/detach/forget/dispose). */
	subscribeCausticNavigationInvalidated?(listener: () => void): () => void;
};

export type CausticNavigationStatus = {
	readonly state: 'absent' | 'pending' | 'installed' | 'withheld';
	readonly reason: string | null;
	readonly generationId: string | null;
	readonly layoutKey: string | null;
	readonly level: D1DisplayLayout['level'] | null;
	readonly installedKey: string | null;
	readonly requests: number;
	readonly installs: number;
	readonly clears: number;
	readonly superseded: number;
	readonly rejected: number;
	readonly withheld: number;
	readonly bytes: number;
	readonly labels: readonly string[];
	readonly lastStats: CausticNavigationStats | null;
};

type Source = {
	readonly generationId: string;
	readonly epochKey: string;
	readonly level: D1DisplayLayout['level'];
	readonly layoutKey: string;
	readonly sites: D1DisplayLayout['sites'];
	readonly charts: D1DisplayLayout['charts'];
};

type Pending = {
	readonly key: string;
	readonly token: number;
	readonly controller: AbortController;
	readonly job: CausticNavigationRequest;
};

export type CausticNavigationStage = ReturnType<typeof createCausticNavigationStage>;

const RETRY_DELAY_MS = 200;
/** Receiver refusals retry this many times before the target stays withheld. */
const MAX_RECEIVER_RETRIES = 2;

/** Resolve the navigation source from a verified caustic request and display layout. */
export function causticNavigationSource(
	request: CausticStageRequest | null,
	layout: D1DisplayLayout | null,
): Source | null {
	if (!request || !layout) return null;
	const candidate = request.candidate;
	if (!candidate || typeof candidate !== 'object' || !('generation' in candidate)) return null;
	const generation = candidate.generation;
	if (!generation || generation.contract !== CAUSTIC_GENERATION_CONTRACT) return null;
	if (typeof generation.generationId !== 'string' || generation.generationId.length === 0)
		return null;
	if (typeof generation.epochKey !== 'string' || generation.epochKey.length === 0) return null;
	const readback = generation.readback;
	if (!readback) return null;
	if (readback.domain !== 'world') return null;
	if (readback.causticStatus !== 'qualified' || !readback.qualified) return null;
	if (readback.fieldStatus !== 'measured') return null;
	if (!readback.patchReturnAvailable) return null;
	return {
		generationId: generation.generationId,
		epochKey: generation.epochKey,
		level: layout.level,
		layoutKey: layout.layoutKey,
		sites: layout.sites,
		charts: layout.charts,
	};
}

/** Full target identity checked against every worker reply field and residency. */
function targetIdentity(source: Source, residency: string): string {
	return `${source.generationId}\u0000${source.epochKey}\u0000${source.level}\u0000${source.layoutKey}\u0000${residency}`;
}

export function createCausticNavigationStage(options: {
	readonly client: CausticNavigationClient;
	readonly receiver: CausticNavigationReceiver;
	readonly display: () => D1DisplayLayout | null;
	readonly invalidate: () => void;
}) {
	let disposed = false;
	let observed: CausticStageRequest | null = null;
	let desiredKey: string | null = null;
	let installedKey: string | null = null;
	let withheldKey: string | null = null;
	let pending: Pending | null = null;
	let tokenSerial = 0;
	let retryTimer: ReturnType<typeof setTimeout> | null = null;
	let installFailures = 0;
	let state: CausticNavigationStatus['state'] = 'absent';
	let reason: string | null = null;
	let generationId: string | null = null;
	let layoutKey: string | null = null;
	let level: D1DisplayLayout['level'] | null = null;
	let requests = 0;
	let installs = 0;
	let clears = 0;
	let superseded = 0;
	let rejected = 0;
	let withheld = 0;
	let bytes = 0;
	let labels: readonly string[] = [];
	let lastStats: CausticNavigationStats | null = null;

	const stopReceiverListener =
		options.receiver.subscribeCausticNavigationInvalidated?.(() => {
			if (disposed) return;
			// A receiver-side clear (new display/sky, detach, forget, dispose) retires
			// the installed bank; the next observe starts a fresh request if current.
			installedKey = null;
			desiredKey = null;
			withheldKey = null;
			cancelPending();
			cancelRetry();
			installFailures = 0;
			state = 'absent';
			reason = 'receiver-cleared';
			generationId = null;
			layoutKey = null;
			level = null;
			labels = [];
			bytes = 0;
			lastStats = null;
		}) ?? null;

	const status = (): CausticNavigationStatus => ({
		state,
		reason,
		generationId,
		layoutKey,
		level,
		installedKey,
		requests,
		installs,
		clears,
		superseded,
		rejected,
		withheld,
		bytes,
		labels,
		lastStats,
	});

	function cancelPending(): void {
		if (pending) {
			pending.controller.abort();
			pending = null;
		}
	}

	function cancelRetry(): void {
		if (retryTimer !== null) {
			clearTimeout(retryTimer);
			retryTimer = null;
		}
	}

	function clearInstalled(): void {
		cancelPending();
		if (installedKey !== null) {
			options.receiver.clearCausticNavigation();
			installedKey = null;
			clears++;
		}
		bytes = 0;
		lastStats = null;
	}

	function currentSource(): Source | null {
		return causticNavigationSource(observed, options.display());
	}

	function currentResidency(): string | null {
		return options.client.residencyKey?.() ?? null;
	}

	function fail(key: string, why: string, resultLabels: readonly string[]): void {
		if (withheldKey !== key) withheld++;
		withheldKey = key;
		clearInstalled();
		installFailures = 0;
		state = 'withheld';
		reason = why;
		labels = resultLabels;
		bytes = 0;
		lastStats = null;
	}

	function scheduleRetry(): void {
		if (disposed || retryTimer !== null) return;
		retryTimer = setTimeout(() => {
			retryTimer = null;
			if (disposed) return;
			reconcile();
			options.invalidate();
		}, RETRY_DELAY_MS);
	}

	async function start(source: Source, key: string): Promise<void> {
		cancelPending();
		const token = ++tokenSerial;
		const job: CausticNavigationRequest = {
			generationId: source.generationId,
			epochKey: source.epochKey,
			level: source.level,
			layoutKey: source.layoutKey,
			sites: source.sites,
			charts: source.charts,
		};
		const controller = new AbortController();
		pending = { key, token, controller, job };
		state = 'pending';
		reason = null;
		labels = [];
		requests++;
		let outcome: CausticNavigationOutcome;
		try {
			outcome = await options.client.causticNavigation(job, controller.signal);
		} catch {
			if (disposed || !pending || pending.token !== token) return;
			pending = null;
			superseded++;
			state = 'absent';
			reason = 'request-failed';
			labels = [];
			scheduleRetry();
			return;
		}
		if (disposed || !pending || pending.token !== token) return;
		pending = null;
		if (desiredKey !== key) {
			superseded++;
			return;
		}
		// The reply is valid only for the full identity it was requested for.
		// A changed residency without an observe schedules the retry instead of
		// dispatching immediately, so a moving realm never hot-loops.
		const nowSource = currentSource();
		const nowResidency = currentResidency();
		const nowKey =
			nowSource && nowResidency !== null ? targetIdentity(nowSource, nowResidency) : null;
		if (nowKey !== key) {
			superseded++;
			if (nowSource === null || nowResidency === null) {
				reconcile();
			} else {
				state = 'absent';
				reason = 'residency-changed';
				labels = [];
				bytes = 0;
				lastStats = null;
				scheduleRetry();
			}
			return;
		}
		if (outcome.status === 'published') {
			if (
				outcome.generationId !== job.generationId ||
				outcome.layoutKey !== job.layoutKey ||
				outcome.level !== job.level ||
				outcome.epochKey !== job.epochKey
			) {
				rejected++;
				fail(key, 'stale-layout', ['stale-layout']);
				return;
			}
			if (!options.receiver.installCausticNavigation(outcome.bank)) {
				rejected++;
				installFailures++;
				installedKey = null;
				state = 'absent';
				reason = 'receiver-rejected';
				labels = ['receiver-rejected'];
				bytes = 0;
				lastStats = null;
				if (installFailures > MAX_RECEIVER_RETRIES) {
					fail(key, 'receiver-rejected', ['receiver-rejected']);
					options.invalidate();
				} else {
					scheduleRetry();
				}
				return;
			}
			installedKey = key;
			withheldKey = null;
			installFailures = 0;
			state = 'installed';
			reason = null;
			labels = outcome.bank.labels;
			lastStats = outcome.bank.stats;
			bytes = outcome.bank.stats.bytes;
			installs++;
			options.invalidate();
			return;
		}
		if (outcome.status === 'withheld') {
			fail(key, outcome.reason, outcome.labels);
			return;
		}
		// Transient cancellation/supersession without a local abort: retry with
		// backoff. Do not invalidate here; the retry timer notifies when it fires.
		superseded++;
		state = 'absent';
		reason = outcome.reason ?? 'superseded';
		labels = [];
		bytes = 0;
		lastStats = null;
		scheduleRetry();
	}

	function reconcile(): void {
		if (disposed) return;
		const source = currentSource();
		const residency = currentResidency();
		const key = source && residency !== null ? targetIdentity(source, residency) : null;
		if (key !== desiredKey) {
			// Target identity changed: withdraw at once and dispatch only for a
			// complete, resident target. A changed target cancels any retry wait.
			cancelPending();
			cancelRetry();
			if (installedKey !== null) {
				options.receiver.clearCausticNavigation();
				installedKey = null;
				clears++;
			}
			desiredKey = key;
			withheldKey = null;
			installFailures = 0;
			reason = null;
			labels = [];
			bytes = 0;
			lastStats = null;
			generationId = source?.generationId ?? null;
			layoutKey = source?.layoutKey ?? null;
			level = source?.level ?? null;
			if (!source || residency === null) {
				state = 'absent';
				if (source) reason = 'residency-lost';
				return;
			}
			void start(source, key!);
			return;
		}
		if (!source || residency === null) {
			cancelPending();
			cancelRetry();
			clearInstalled();
			state = 'absent';
			if (source) reason = 'residency-lost';
			return;
		}
		generationId = source.generationId;
		layoutKey = source.layoutKey;
		level = source.level;
		if (installedKey === key) {
			state = 'installed';
			return;
		}
		if (pending) {
			state = 'pending';
			return;
		}
		if (withheldKey === key) {
			state = 'withheld';
			return;
		}
		// A pending retry owns the next dispatch for this identity.
		if (retryTimer !== null) {
			state = 'absent';
			return;
		}
		void start(source, key!);
	}

	return {
		/** Called once per World frame before draw with the G3 stage's observed request. */
		observe(request: CausticStageRequest | null): void {
			if (disposed) return;
			observed = request;
			reconcile();
		},
		status,
		/** Withdraw the navigation term at once (dispose, controller loss). */
		clear(why = 'cleared'): void {
			cancelRetry();
			clearInstalled();
			desiredKey = null;
			withheldKey = null;
			installFailures = 0;
			generationId = null;
			layoutKey = null;
			level = null;
			labels = [];
			reason = why;
			state = 'absent';
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			stopReceiverListener?.();
			cancelRetry();
			clearInstalled();
			desiredKey = null;
			withheldKey = null;
			state = 'absent';
		},
	};
}
