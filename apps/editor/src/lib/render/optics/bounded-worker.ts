/**
 * I1 · bounded worker client with crash restart-once and passive fallback.
 *
 * One active tracing worker. On a worker crash every handle from that realm is
 * retired, the current immutable manifest is restored on a fresh worker once
 * (via `restoreManifest`, supplying fresh immutable buffers because the old
 * buffers were transferred into the dead realm), and a repeated failure keeps
 * passive fallback (no restart loop) until the manifest key changes or
 * `retry()` is called. Every reply must match its originating token id,
 * epoch and current snapshot; a stale reply's leases are released.
 */
import {
	sameProductToken,
	transferListOfRequest,
	type BoundedHandle,
	type BoundedWorkerRequest,
	type BoundedWorkerResponse,
	type InstallSnapshot,
	type InstallSnapshotAck,
	type ProductHeader,
	type ProductPage,
	type ProductResponse,
	type ProductToken,
	type Release,
	type RequestProduct,
} from './bounded-protocol';

export type BoundedWorkerLike = {
	onmessage: ((event: MessageEvent<unknown>) => void) | null;
	onerror: ((event: { message?: string }) => void) | null;
	onmessageerror: (() => void) | null;
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate(): void;
};

export type BoundedWorkerStats = {
	readonly generation: number;
	readonly restarts: number;
	readonly passiveFallback: boolean;
	readonly activeRequests: number;
	readonly retiredHandles: number;
	readonly cancelled: number;
	readonly supersededReplies: number;
	readonly releasedLeases: number;
	readonly snapshotInstalls: number;
	readonly manifestHash: string | null;
};

export type BoundedWorkerClientOptions = {
	readonly createWorker: () => BoundedWorkerLike;
	/** Supply fresh immutable buffers for the accepted manifest after a crash. */
	readonly restoreManifest?: (previous: InstallSnapshot) => InstallSnapshot | null;
	readonly onHandlesRetired?: (handles: readonly BoundedHandle[]) => void;
	readonly onPassiveFallback?: (reason: string) => void;
};

type PendingInstall = {
	readonly snapshot: InstallSnapshot;
	readonly resolve: (ack: InstallSnapshotAck) => void;
	readonly reject: (reason: unknown) => void;
};

type PendingProduct = {
	readonly token: ProductToken;
	readonly snapshotId: string;
	readonly onHeader?: (header: ProductHeader) => void;
	readonly onPage: (page: ProductPage) => void;
	readonly resolve: () => void;
	readonly reject: (reason: unknown) => void;
	readonly leases: BoundedHandle[];
};

export function createBoundedWorkerClient(options: BoundedWorkerClientOptions) {
	let worker: BoundedWorkerLike | null = null;
	let generation = 0;
	let restarts = 0;
	let passiveFallback = false;
	let passiveKey: string | null = null;
	let disposed = false;
	let manifest: InstallSnapshot | null = null;
	let manifestHash: string | null = null;
	let snapshotId: string | null = null;
	let requestSerial = 0;
	const pendingInstalls = new Map<number, PendingInstall>();
	const pendingProducts = new Map<number, PendingProduct>();
	const handles = new Set<BoundedHandle>();
	const retired = new Set<BoundedHandle>();
	let retiredCount = 0;
	let cancelled = 0;
	let supersededReplies = 0;
	let releasedLeases = 0;
	let snapshotInstalls = 0;

	function retireAll(reason: string): void {
		const list = [...handles];
		handles.clear();
		for (const handle of list) retired.add(handle);
		retiredCount += list.length;
		if (list.length > 0) options.onHandlesRetired?.(list);
		for (const pending of pendingProducts.values()) pending.reject(new Error(reason));
		pendingProducts.clear();
	}

	function failPendingInstalls(reason: string): void {
		for (const pending of pendingInstalls.values()) {
			pending.resolve({
				family: 'install-snapshot-ack',
				requestId: pending.snapshot.requestId,
				epoch: pending.snapshot.epoch,
				snapshotId: pending.snapshot.snapshotId,
				manifestHash: pending.snapshot.manifest.hash,
				ok: false,
				reason,
				released: [],
			});
		}
		pendingInstalls.clear();
	}

	function workerFailed(reason: string): void {
		if (disposed) return;
		worker?.terminate();
		worker = null;
		generation += 1;
		retireAll(reason);
		failPendingInstalls(reason);
		const key = manifest?.manifest.hash ?? null;
		if (restarts === 0 && manifest !== null) {
			// Restart once from the current manifest on a new worker generation.
			restarts += 1;
			const restore = options.restoreManifest?.(manifest);
			if (restore !== null && restore !== undefined) void installSnapshot(restore);
			return;
		}
		if (key === null) return;
		// Repeated failure: passive fallback until a changed key or explicit retry.
		passiveFallback = true;
		passiveKey = key;
		options.onPassiveFallback?.(reason);
	}

	function ensureWorker(): BoundedWorkerLike | null {
		if (disposed || passiveFallback) return null;
		if (worker !== null) return worker;
		try {
			worker = options.createWorker();
		} catch (error) {
			workerFailed(error instanceof Error ? error.message : 'worker-construction-failed');
			return null;
		}
		generation += 1;
		worker.onmessage = (event) => receive(event.data);
		worker.onerror = () => workerFailed('worker-error');
		worker.onmessageerror = () => workerFailed('worker-message-error');
		return worker;
	}

	function releaseHandles(handlesToRelease: readonly BoundedHandle[], notify = true): void {
		const fresh = [...new Set(handlesToRelease)].filter((handle) => !retired.has(handle));
		if (fresh.length === 0) return;
		for (const handle of fresh) {
			handles.delete(handle);
			retired.add(handle);
			releasedLeases += 1;
		}
		if (notify && worker !== null && !passiveFallback) {
			const message: Release = { family: 'release', handles: fresh };
			try {
				worker.postMessage(message);
			} catch {
				// Crash path retires the realm's handles once.
			}
		}
	}

	function releaseLeases(leases: readonly BoundedHandle[] | undefined): void {
		if (leases !== undefined && leases.length > 0) releaseHandles(leases);
	}

	function refuseReply(message: ProductResponse, pending: PendingProduct | undefined): void {
		supersededReplies += 1;
		const leases: BoundedHandle[] = [];
		if (message.header !== undefined) leases.push(message.header.lease);
		if (message.page !== undefined) leases.push(message.page.lease);
		if (message.leases !== undefined) leases.push(...message.leases);
		releaseLeases(leases);
		if (pending !== undefined) {
			pendingProducts.delete(pending.token.id);
			pending.reject(new Error('superseded-worker-reply'));
		}
	}

	function receive(data: unknown): void {
		if (disposed) return;
		if (typeof data !== 'object' || data === null) {
			workerFailed('unreadable-worker-reply');
			return;
		}
		const message = data as BoundedWorkerResponse;
		if (message.family === 'install-snapshot-ack') {
			const pending = pendingInstalls.get(message.requestId);
			if (pending === undefined) {
				supersededReplies += 1;
				return;
			}
			pendingInstalls.delete(message.requestId);
			if (
				!message.ok ||
				message.snapshotId !== pending.snapshot.snapshotId ||
				message.manifestHash !== pending.snapshot.manifest.hash ||
				message.epoch.project !== pending.snapshot.epoch.project ||
				message.epoch.acceptance !== pending.snapshot.epoch.acceptance
			) {
				supersededReplies += 1;
			}
			pending.resolve(message);
			return;
		}
		if (message.family === 'product') {
			const pending = pendingProducts.get(message.tokenId);
			if (pending === undefined) {
				refuseReply(message, undefined);
				return;
			}
			// The reply must carry the originating token id and matching epoch and
			// current snapshot; the stored request holds the full token identity.
			const epoch = pending.token.epoch;
			if (
				!sameProductToken(pending.token, message.token) ||
				pending.token.id !== message.tokenId ||
				pending.snapshotId !== message.snapshotId ||
				snapshotId !== message.snapshotId ||
				epoch.project !== message.epoch.project ||
				epoch.source !== message.epoch.source ||
				epoch.assets !== message.epoch.assets ||
				epoch.acceptance !== message.epoch.acceptance
			) {
				refuseReply(message, pending);
				return;
			}
			if (message.header !== undefined) {
				if (!handles.has(message.header.lease) && retired.has(message.header.lease)) {
					refuseReply(message, pending);
					return;
				}
				handles.add(message.header.lease);
				pending.leases.push(message.header.lease);
				pending.onHeader?.(message.header);
			}
			if (message.page !== undefined) {
				handles.add(message.page.lease);
				pending.leases.push(message.page.lease);
				pending.onPage(message.page);
				if (message.page.final) {
					pendingProducts.delete(message.tokenId);
					pending.resolve();
				}
			}
		}
	}

	function post(message: BoundedWorkerRequest): boolean {
		const target = ensureWorker();
		if (target === null) return false;
		try {
			target.postMessage(message, transferListOfRequest(message));
			return true;
		} catch (error) {
			workerFailed(error instanceof Error ? error.message : 'worker-post-failed');
			return false;
		}
	}

	function rejectAck(snapshot: InstallSnapshot, reason: string): InstallSnapshotAck {
		return {
			family: 'install-snapshot-ack',
			requestId: snapshot.requestId,
			epoch: snapshot.epoch,
			snapshotId: snapshot.snapshotId,
			manifestHash: snapshot.manifest.hash,
			ok: false,
			reason,
			released: [],
		};
	}

	function installSnapshot(snapshot: InstallSnapshot): Promise<InstallSnapshotAck> {
		if (disposed) return Promise.resolve(rejectAck(snapshot, 'disposed'));
		const key = snapshot.manifest.hash;
		// A changed manifest key clears passive fallback.
		if (passiveFallback && passiveKey !== key) {
			passiveFallback = false;
			passiveKey = null;
			restarts = 0;
		}
		if (passiveFallback) return Promise.resolve(rejectAck(snapshot, 'worker-passive-fallback'));
		if (manifestHash !== null && manifestHash !== key) {
			// A changed manifest invalidates all prior derived products/handles.
			retireAll('manifest-changed');
		}
		manifest = snapshot;
		manifestHash = key;
		snapshotId = snapshot.snapshotId;
		const requestId = snapshot.requestId;
		return new Promise<InstallSnapshotAck>((resolve, reject) => {
			pendingInstalls.set(requestId, { snapshot, resolve, reject });
			if (!post(snapshot)) {
				pendingInstalls.delete(requestId);
				resolve(rejectAck(snapshot, passiveFallback ? 'worker-passive-fallback' : 'worker-unavailable'));
			}
		}).then((ack) => {
			if (ack.ok && ack.snapshotId === snapshot.snapshotId && ack.manifestHash === key) {
				snapshotInstalls += 1;
				// Release handles from the replaced snapshot after the acknowledgement.
				releaseHandles(snapshot.released, false);
			} else if (ack.ok) {
				supersededReplies += 1;
			}
			return ack;
		});
	}

	function requestProduct(
		message: RequestProduct,
		callbacks: {
			readonly onHeader?: (header: ProductHeader) => void;
			readonly onPage: (page: ProductPage) => void;
		},
	): { readonly promise: Promise<void>; readonly cancel: () => void } {
		const { token } = message;
		if (disposed || passiveFallback) {
			return {
				promise: Promise.reject(new Error(disposed ? 'disposed' : 'worker-passive-fallback')),
				cancel: () => {},
			};
		}
		if (manifest === null || snapshotId === null || snapshotId !== message.snapshotId) {
			return { promise: Promise.reject(new Error('snapshot-mismatch')), cancel: () => {} };
		}
		if (pendingProducts.has(token.id)) {
			return { promise: Promise.reject(new Error('duplicate-token')), cancel: () => {} };
		}
		const promise = new Promise<void>((resolve, reject) => {
			pendingProducts.set(token.id, {
				token,
				snapshotId: message.snapshotId,
				onHeader: callbacks.onHeader,
				onPage: callbacks.onPage,
				resolve,
				reject,
				leases: [],
			});
			if (!post(message)) {
				const pending = pendingProducts.get(token.id);
				pendingProducts.delete(token.id);
				if (pending !== undefined) pending.reject(new Error('worker-unavailable'));
			}
		});
		return {
			promise,
			cancel: () => {
				const pending = pendingProducts.get(token.id);
				if (pending === undefined) return;
				pendingProducts.delete(token.id);
				cancelled += 1;
				post({ family: 'cancel', tokenId: token.id, reason: 'cancelled' });
				if (pending.leases.length > 0) releaseHandles(pending.leases);
				pending.reject(new Error('cancelled'));
			},
		};
	}

	/** Explicit retry after repeated failure: allow a fresh worker realm. */
	function retry(): void {
		if (disposed) return;
		passiveFallback = false;
		passiveKey = null;
		restarts = 0;
		worker?.terminate();
		worker = null;
		generation += 1;
	}

	function dispose(): void {
		if (disposed) return;
		disposed = true;
		worker?.terminate();
		worker = null;
		retireAll('disposed');
		failPendingInstalls('disposed');
		handles.clear();
	}

	return {
		installSnapshot,
		requestProduct,
		release: (list: readonly BoundedHandle[]) => releaseHandles(list),
		restoreManifest: (snapshot: InstallSnapshot) => installSnapshot(snapshot),
		retry,
		dispose,
		/** Exposed for callers that need a fresh request/token serial. */
		nextRequestId: () => ++requestSerial,
		stats(): BoundedWorkerStats {
			return {
				generation,
				restarts,
				passiveFallback,
				activeRequests: pendingProducts.size,
				retiredHandles: retiredCount,
				cancelled,
				supersededReplies,
				releasedLeases,
				snapshotInstalls,
				manifestHash,
			};
		},
		manifest: () => manifest,
		snapshotId: () => snapshotId,
		/** Test/qualification seam to simulate a realm crash deterministically. */
		_failRealmForTest: (reason = 'worker-error') => workerFailed(reason),
	};
}

export type BoundedWorkerClient = ReturnType<typeof createBoundedWorkerClient>;
