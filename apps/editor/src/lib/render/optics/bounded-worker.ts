/**
 * I1 · bounded worker client with acknowledged snapshot authority, generation-safe
 * handle ownership, crash restart-once and passive fallback.
 *
 * The accepted snapshot is authoritative only after a complete, matching
 * acknowledgement from the current worker realm and device generation. Until
 * then the previous snapshot remains the only one requests may target. Handles
 * are opaque values scoped by realm, device generation, accepted snapshot
 * generation and snapshot id; the worker only receives raw handles on Release
 * after the last consumer releases them. A worker crash retires that realm's
 * handles and rejects its products; the authoritative manifest is restored
 * once on a fresh realm from fresh immutable buffers, then repeated failure
 * keeps passive fallback until a changed key or explicit retry.
 */
import {
	MAX_BOUNDED_PAGE_BYTES,
	completeEpoch,
	sameCompleteEpoch,
	sameProductToken,
	scopeBoundedHandle,
	transferListOfRequest,
	type BoundedHandle,
	type BoundedWorkerRequest,
	type BoundedWorkerResponse,
	type InstallSnapshot,
	type InstallSnapshotAck,
	type InstallSnapshotInput,
	type ProductHeader,
	type ProductPage,
	type ProductRecipe,
	type ProductResponse,
	type ProductToken,
	type Release,
	type RequestProduct,
} from './bounded-protocol';
import {
	ackMatchesInstall,
	replyBody,
	validHeaderShape,
	validLeased,
	validPageShape,
} from './bounded-validation';

export type BoundedWorkerLike = {
	onmessage: ((event: MessageEvent<unknown>) => void) | null;
	onerror: ((event: { message?: string }) => void) | null;
	onmessageerror: (() => void) | null;
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate(): void;
};

/** Request input; the client fills in the current worker realm. */
export type RequestProductInput = Omit<RequestProduct, 'realm'> & { readonly realm?: number };

export type BoundedWorkerStats = {
	readonly generation: number;
	readonly realm: number;
	readonly deviceGeneration: number;
	readonly restarts: number;
	readonly passiveFallback: boolean;
	/** The manifest key passive fallback holds for; a changed key clears it. */
	readonly passiveKey: string | null;
	readonly activeRequests: number;
	/** Cancelled requests whose worker work has not yet confirmed settlement. */
	readonly cancellingRequests: number;
	readonly pendingInstalls: number;
	readonly workerFailures: number;
	readonly liveHandles: number;
	readonly retiredHandles: number;
	readonly cancelled: number;
	readonly supersededReplies: number;
	readonly staleRealmReplies: number;
	readonly rejectedAcks: number;
	readonly releasedLeases: number;
	readonly snapshotInstalls: number;
	readonly manifestHash: string | null;
	readonly snapshotId: string | null;
	readonly acceptedRealm: number;
	readonly snapshotGeneration: number;
};

export type BoundedWorkerClientOptions = {
	readonly createWorker: () => BoundedWorkerLike;
	/**
	 * Supply fresh immutable buffers for the accepted manifest after a crash.
	 * `on-demand`: the owner reinstalls the current manifest itself on its next
	 * request (the accepted snapshot is cleared, the one restart is spent).
	 */
	readonly restoreManifest?: (
		previous: InstallSnapshot,
	) => InstallSnapshotInput | null | 'on-demand';
	readonly onHandlesRetired?: (handles: readonly BoundedHandle[]) => void;
	readonly onPassiveFallback?: (reason: string) => void;
	/** Current renderer generation; defaults to the snapshot input's generation/0. */
	readonly deviceGeneration?: () => number;
	readonly maxPageBytes?: number;
};

type PendingInstall = {
	readonly posted: InstallSnapshot;
	readonly restoring: 'crash' | 'retry' | null;
	readonly resolve: (ack: InstallSnapshotAck) => void;
	readonly reject: (reason: unknown) => void;
};

type PendingProduct = {
	readonly token: ProductToken;
	readonly snapshotId: string;
	readonly snapshotGeneration: number;
	readonly realm: number;
	readonly deviceGeneration: number;
	readonly recipe: ProductRecipe;
	readonly onHeader?: (header: ProductHeader) => void;
	readonly onPage: (page: ProductPage) => void;
	readonly resolve: () => void;
	readonly reject: (reason: unknown) => void;
	readonly leases: BoundedHandle[];
	headerSeen: boolean;
	lastPage: number;
	/** Cancel was posted: nothing publishes, the entry waits for settlement. */
	cancelling: boolean;
};

type LeaseRecord = {
	readonly handle: BoundedHandle;
	readonly raw: string;
	readonly realm: number;
	readonly deviceGeneration: number;
	readonly snapshotGeneration: number;
	readonly snapshotId: string;
	readonly owners: Map<number, number>;
	superseded: boolean;
};

function errorMessage(error: unknown, fallback: string): string {
	return error instanceof Error ? error.message : fallback;
}

export function createBoundedWorkerClient(options: BoundedWorkerClientOptions) {
	let worker: BoundedWorkerLike | null = null;
	let realmSerial = 0;
	let activeRealm = 0;
	let realmReady = false;
	let restarts = 0;
	let passiveFallback = false;
	let passiveKey: string | null = null;
	let disposed = false;
	let accepted: InstallSnapshot | null = null;
	let acceptedRealm = 0;
	let snapshotGeneration = 0;
	let requestSerial = 0;
	let currentDeviceGeneration = options.deviceGeneration?.() ?? 0;
	const maxPageBytes = options.maxPageBytes ?? MAX_BOUNDED_PAGE_BYTES;
	const pendingInstalls = new Map<number, PendingInstall>();
	const pendingProducts = new Map<number, PendingProduct>();
	const leases = new Map<BoundedHandle, LeaseRecord>();
	const counters = {
		workerFailures: 0,
		cancelled: 0,
		supersededReplies: 0,
		staleRealmReplies: 0,
		rejectedAcks: 0,
		releasedLeases: 0,
		retiredHandles: 0,
		snapshotInstalls: 0,
	};

	function failureAck(
		snapshot: {
			readonly requestId: number;
			readonly realm: number;
			readonly deviceGeneration: number;
			readonly epoch: InstallSnapshot['epoch'];
			readonly acceptedRevision: string;
			readonly dependencySignature: string;
			readonly snapshotId: string;
			readonly manifest: InstallSnapshot['manifest'];
		},
		reason: string,
	): InstallSnapshotAck {
		return {
			family: 'install-snapshot-ack',
			requestId: snapshot.requestId,
			realm: snapshot.realm,
			deviceGeneration: snapshot.deviceGeneration,
			epoch: snapshot.epoch,
			acceptedRevision: snapshot.acceptedRevision,
			dependencySignature: snapshot.dependencySignature,
			snapshotId: snapshot.snapshotId,
			manifestHash: snapshot.manifest.hash,
			ok: false,
			reason,
			released: [],
		};
	}

	function notifyRetired(handles: readonly BoundedHandle[]): void {
		if (handles.length > 0) options.onHandlesRetired?.(handles);
	}

	function retireRecord(record: LeaseRecord, viaRelease: boolean): string | null {
		leases.delete(record.handle);
		counters.retiredHandles += 1;
		if (viaRelease) counters.releasedLeases += 1;
		const current =
			viaRelease &&
			!record.superseded &&
			record.realm === activeRealm &&
			record.realm === acceptedRealm &&
			record.snapshotId === accepted?.snapshotId &&
			record.snapshotGeneration === snapshotGeneration &&
			record.deviceGeneration === currentDeviceGeneration &&
			worker !== null &&
			!passiveFallback;
		notifyRetired([record.handle]);
		return current ? record.raw : null;
	}

	function retireAllLeases(reasonFilter?: (record: LeaseRecord) => boolean): void {
		const retired: BoundedHandle[] = [];
		for (const record of [...leases.values()]) {
			if (reasonFilter !== undefined && !reasonFilter(record)) continue;
			leases.delete(record.handle);
			counters.retiredHandles += 1;
			retired.push(record.handle);
			// A dead/superseded realm or snapshot never receives Release for its handles.
		}
		notifyRetired(retired);
	}

	function post(message: BoundedWorkerRequest): boolean {
		if (disposed || worker === null) return false;
		const target = worker;
		const realm = activeRealm;
		try {
			target.postMessage(message, transferListOfRequest(message));
			return true;
		} catch (error) {
			realmFailed(errorMessage(error, 'worker-post-failed'), target, realm);
			return false;
		}
	}

	function markPassive(reason: string, key: string | null = accepted?.manifest.hash ?? null): void {
		if (disposed) return;
		const was = passiveFallback;
		passiveFallback = true;
		passiveKey = key;
		if (!was) options.onPassiveFallback?.(reason);
	}

	function rejectPendingProducts(reason: string): void {
		const pending = [...pendingProducts.values()];
		pendingProducts.clear();
		for (const entry of pending) entry.reject(new Error(reason));
	}

	function failPendingInstalls(reason: string): void {
		const pending = [...pendingInstalls.values()];
		pendingInstalls.clear();
		for (const entry of pending) entry.resolve(failureAck(entry.posted, reason));
	}

	function startRestore(reason: string, kind: 'crash' | 'retry'): void {
		const previous = accepted;
		if (previous === null) return;
		const restore = options.restoreManifest?.(previous) ?? null;
		if (restore === 'on-demand') {
			accepted = null;
			acceptedRealm = 0;
			realmReady = false;
			if (kind === 'retry') restarts = 0;
			return;
		}
		if (restore === null) {
			if (kind === 'retry') {
				accepted = null;
				acceptedRealm = 0;
				realmReady = false;
				return;
			}
			markPassive(reason);
			return;
		}
		void installSnapshotInternal(restore, kind).then(
			(ack) => {
				if (!ack.ok) markPassive(ack.reason ?? 'manifest-restore-rejected');
			},
			() => markPassive('manifest-restore-error'),
		);
	}

	function workerCreationFailed(reason: string): void {
		if (disposed) return;
		counters.workerFailures += 1;
		if (accepted !== null && restarts === 0) {
			restarts = 1;
			startRestore(reason, 'crash');
			return;
		}
		if (accepted !== null) markPassive(reason);
	}

	function createRealm(): BoundedWorkerLike | null {
		if (disposed || passiveFallback) return null;
		if (worker !== null) return worker;
		let created: BoundedWorkerLike;
		try {
			created = options.createWorker();
		} catch (error) {
			workerCreationFailed(errorMessage(error, 'worker-construction-failed'));
			return null;
		}
		const realm = ++realmSerial;
		activeRealm = realm;
		realmReady = false;
		worker = created;
		created.onmessage = (event) => {
			if (disposed || worker !== created || activeRealm !== realm) {
				counters.staleRealmReplies += 1;
				return;
			}
			receive(event.data, realm, created);
		};
		created.onerror = () => {
			if (disposed || worker !== created || activeRealm !== realm) {
				counters.staleRealmReplies += 1;
				return;
			}
			realmFailed('worker-error', created, realm);
		};
		created.onmessageerror = () => {
			if (disposed || worker !== created || activeRealm !== realm) {
				counters.staleRealmReplies += 1;
				return;
			}
			realmFailed('worker-message-error', created, realm);
		};
		return created;
	}

	function realmFailed(
		reason: string,
		failedWorker?: BoundedWorkerLike,
		failedRealm?: number,
	): void {
		if (disposed) return;
		if (failedWorker !== undefined && (worker !== failedWorker || activeRealm !== failedRealm)) {
			counters.staleRealmReplies += 1;
			return;
		}
		const deadRealm = failedRealm ?? activeRealm;
		const dying = worker;
		if (dying !== null) {
			dying.onmessage = null;
			dying.onerror = null;
			dying.onmessageerror = null;
			dying.terminate();
			if (worker === dying) worker = null;
		}
		realmReady = false;
		retireAllLeases((record) => record.realm === deadRealm);
		rejectPendingProducts(reason);
		// An install that died with its realm counts as that manifest's failure
		// even before any snapshot was accepted: no restart loop on first install.
		const installing =
			[...pendingInstalls.values()].find((entry) => entry.restoring === null)?.posted ?? null;
		failPendingInstalls(reason);
		counters.workerFailures += 1;
		if (accepted !== null) {
			if (restarts === 0) {
				restarts = 1;
				startRestore(reason, 'crash');
				return;
			}
			markPassive(reason);
		} else if (installing !== null) {
			if (restarts === 0) restarts = 1;
			else markPassive(reason, installing.manifest.hash);
		}
	}

	function receiveAck(message: InstallSnapshotAck, realm: number): void {
		const pending = pendingInstalls.get(message.requestId);
		if (pending === undefined) {
			counters.supersededReplies += 1;
			return;
		}
		const posted = pending.posted;
		if (!ackMatchesInstall(message, posted, realm, currentDeviceGeneration)) {
			pendingInstalls.delete(message.requestId);
			counters.rejectedAcks += 1;
			pending.reject(new Error('mismatched-install-ack'));
			if (pending.restoring !== null) markPassive('mismatched-restore-ack');
			return;
		}
		pendingInstalls.delete(message.requestId);
		if (!message.ok) {
			pending.resolve(message);
			if (pending.restoring !== null) markPassive(message.reason ?? 'manifest-restore-rejected');
			return;
		}
		// The acknowledgement is complete and current: commit authority atomically.
		const previous = accepted;
		accepted = posted;
		acceptedRealm = realm;
		snapshotGeneration += 1;
		realmReady = true;
		counters.snapshotInstalls += 1;
		// Previous snapshot products and leases become superseded only now.
		if (previous !== null) {
			for (const record of leases.values()) {
				if (
					record.realm !== acceptedRealm ||
					record.deviceGeneration !== posted.deviceGeneration ||
					record.snapshotGeneration !== snapshotGeneration ||
					record.snapshotId !== posted.snapshotId
				) {
					record.superseded = true;
				}
			}
			const pending = [...pendingProducts.values()];
			pendingProducts.clear();
			for (const entry of pending) {
				releaseTokenLeases(entry, false);
				entry.reject(new Error('snapshot-superseded'));
			}
			// Retire superseded records that no consumer still owns.
			for (const record of [...leases.values()]) {
				if (record.superseded && record.owners.size === 0) retireRecord(record, false);
			}
		}
		if (pending.restoring === 'retry') restarts = 0;
		pending.resolve(message);
	}

	function releaseHandleForConsumer(
		handle: BoundedHandle,
		consumerId: number | undefined,
		viaRelease: boolean,
	): string | null {
		const record = leases.get(handle);
		if (record === undefined) return null;
		if (consumerId !== undefined) {
			const owned = record.owners.get(consumerId);
			if (owned === undefined) return null;
			if (owned > 1) {
				record.owners.set(consumerId, owned - 1);
				return null;
			}
			record.owners.delete(consumerId);
		} else {
			record.owners.clear();
		}
		if (record.owners.size > 0) return null;
		return retireRecord(record, viaRelease);
	}

	function releaseTokenLeases(pending: PendingProduct, viaRelease: boolean): void {
		const raw: string[] = [];
		for (const handle of pending.leases) {
			const released = releaseHandleForConsumer(handle, pending.token.id, viaRelease);
			if (released !== null) raw.push(released);
		}
		sendRelease(raw);
	}

	function sendRelease(rawHandles: readonly string[]): void {
		if (rawHandles.length === 0 || disposed || worker === null || activeRealm === 0) return;
		const unique = [...new Set(rawHandles)];
		if (unique.length === 0) return;
		const message: Release = { family: 'release', realm: activeRealm, handles: unique };
		try {
			worker.postMessage(message);
		} catch (error) {
			const target = worker;
			realmFailed(errorMessage(error, 'worker-post-failed'), target, activeRealm);
		}
	}

	function release(handles: readonly BoundedHandle[], consumerId?: number): void {
		if (disposed) return;
		const raw: string[] = [];
		for (const handle of handles) {
			const released = releaseHandleForConsumer(handle, consumerId, true);
			if (released !== null) raw.push(released);
		}
		sendRelease(raw);
	}

	function collectMessageLeases(
		message: ProductResponse,
		scope: {
			readonly realm: number;
			readonly deviceGeneration: number;
			readonly snapshotGeneration: number;
			readonly snapshotId: string;
		},
	): { readonly handles: BoundedHandle[]; readonly raw: string[] } {
		const raw: string[] = [];
		if (message.header !== undefined && typeof message.header.lease === 'string') {
			raw.push(message.header.lease);
		}
		if (message.page !== undefined && typeof message.page.lease === 'string') {
			raw.push(message.page.lease);
		}
		if (Array.isArray(message.leases)) {
			for (const handle of message.leases) if (typeof handle === 'string') raw.push(handle);
		}
		return {
			handles: raw.map((entry) =>
				scopeBoundedHandle(
					scope.realm,
					scope.deviceGeneration,
					scope.snapshotGeneration,
					scope.snapshotId,
					entry,
				),
			),
			raw,
		};
	}

	function refuseReply(
		message: ProductResponse,
		pending: PendingProduct | undefined,
		realm: number,
	): void {
		counters.supersededReplies += 1;
		const currentIdentity =
			accepted !== null &&
			realm === activeRealm &&
			realm === acceptedRealm &&
			message.realm === realm &&
			message.deviceGeneration === currentDeviceGeneration &&
			message.deviceGeneration === accepted.deviceGeneration &&
			message.snapshotId === accepted.snapshotId &&
			sameCompleteEpoch(message.epoch, accepted.epoch);
		if (currentIdentity && accepted !== null) {
			const scope = {
				realm: activeRealm,
				deviceGeneration: currentDeviceGeneration,
				snapshotGeneration,
				snapshotId: accepted.snapshotId,
			};
			const collected = collectMessageLeases(message, scope);
			const unownedRaw: string[] = [];
			for (let index = 0; index < collected.handles.length; index += 1) {
				const handle = collected.handles[index]!;
				const record = leases.get(handle);
				const raw = collected.raw[index]!;
				if (record !== undefined) {
					// A lease owned by another still-live token must not be released here.
					if (pending !== undefined && record.owners.has(pending.token.id)) {
						const released = releaseHandleForConsumer(handle, pending.token.id, true);
						if (released !== null) unownedRaw.push(released);
					}
				} else {
					// An unregistered current-snapshot lease is released back to the worker once.
					counters.releasedLeases += 1;
					counters.retiredHandles += 1;
					unownedRaw.push(raw);
				}
			}
			sendRelease(unownedRaw);
		}
		if (pending !== undefined) {
			pendingProducts.delete(pending.token.id);
			releaseTokenLeases(pending, true);
			pending.reject(new Error(pending.cancelling ? 'cancelled' : 'superseded-worker-reply'));
		}
	}

	function validProductResponse(
		message: ProductResponse,
		pending: PendingProduct,
		realm: number,
	): boolean {
		if (
			message.family !== 'product' ||
			message.realm !== realm ||
			message.realm !== activeRealm ||
			message.realm !== pending.realm ||
			message.deviceGeneration !== currentDeviceGeneration ||
			message.deviceGeneration !== pending.deviceGeneration ||
			message.deviceGeneration !== pending.token.deviceGeneration ||
			message.snapshotId !== pending.snapshotId ||
			message.snapshotId !== accepted?.snapshotId ||
			message.token.snapshotKey !== accepted?.snapshotKey ||
			message.token.partitionGeneration !== accepted?.partitionGeneration ||
			accepted === null ||
			realm !== acceptedRealm ||
			!sameCompleteEpoch(message.epoch, pending.token.epoch) ||
			!sameCompleteEpoch(message.epoch, accepted.epoch) ||
			message.tokenId !== pending.token.id ||
			message.token.id !== pending.token.id ||
			!sameProductToken(pending.token, message.token)
		)
			return false;
		const body = replyBody(message);
		if (body === null || (body === 'cancelled' && !pending.cancelling)) return false;
		if (message.header !== undefined) {
			if (pending.headerSeen || pending.lastPage >= 0) return false;
			if (
				!validLeased(message.header.lease) ||
				!validHeaderShape(message.header, pending.recipe, maxPageBytes)
			)
				return false;
		}
		if (message.page !== undefined) {
			if (
				!validLeased(message.page.lease) ||
				!validPageShape(message.page, pending.recipe, maxPageBytes)
			)
				return false;
			if (message.page.page <= pending.lastPage) return false;
		}
		return true;
	}

	function registerLease(
		raw: string,
		pending: PendingProduct,
	): { readonly handle: BoundedHandle; readonly record: LeaseRecord } | null {
		const handle = scopeBoundedHandle(
			pending.realm,
			pending.deviceGeneration,
			pending.snapshotGeneration,
			pending.snapshotId,
			raw,
		);
		let record = leases.get(handle);
		if (record !== undefined) {
			if (
				record.superseded ||
				record.realm !== pending.realm ||
				record.deviceGeneration !== pending.deviceGeneration ||
				record.snapshotGeneration !== pending.snapshotGeneration ||
				record.snapshotId !== pending.snapshotId
			)
				return null;
		} else {
			record = {
				handle,
				raw,
				realm: pending.realm,
				deviceGeneration: pending.deviceGeneration,
				snapshotGeneration: pending.snapshotGeneration,
				snapshotId: pending.snapshotId,
				owners: new Map(),
				superseded: false,
			};
			leases.set(handle, record);
		}
		record.owners.set(pending.token.id, (record.owners.get(pending.token.id) ?? 0) + 1);
		pending.leases.push(handle);
		return { handle, record };
	}

	function receiveProduct(message: ProductResponse, realm: number): void {
		const pending = pendingProducts.get(message.tokenId);
		if (pending === undefined) {
			refuseReply(message, undefined, realm);
			return;
		}
		if (!validProductResponse(message, pending, realm)) {
			refuseReply(message, pending, realm);
			return;
		}
		if (pending.cancelling) {
			if (message.cancelled === true) {
				// The worker dropped this token's leases with the cancellation.
				pendingProducts.delete(pending.token.id);
				releaseTokenLeases(pending, false);
				pending.reject(new Error('cancelled'));
				return;
			}
			// Work finished before Cancel arrived: its leases, and those of replies
			// already in flight (tracked here), go back through Release.
			const lease = message.header?.lease ?? message.page?.lease;
			const done = message.error !== undefined || message.page?.final === true;
			if (done || (lease !== undefined && registerLease(lease, pending) === null))
				refuseReply(message, pending, realm);
			else counters.supersededReplies += 1;
			return;
		}
		if (message.error !== undefined) {
			pendingProducts.delete(pending.token.id);
			releaseTokenLeases(pending, true);
			pending.reject(new Error(`worker-refused:${message.error}`));
			return;
		}
		if (message.header !== undefined) {
			const registered = registerLease(message.header.lease, pending);
			if (registered === null) {
				refuseReply(message, pending, realm);
				return;
			}
			pending.headerSeen = true;
			const scoped: ProductHeader = { ...message.header, lease: registered.handle };
			try {
				pending.onHeader?.(scoped);
			} catch {
				refuseReply(message, pending, realm);
			}
			return;
		}
		if (message.page !== undefined) {
			const registered = registerLease(message.page.lease, pending);
			if (registered === null) {
				refuseReply(message, pending, realm);
				return;
			}
			pending.lastPage = message.page.page;
			const scoped: ProductPage = { ...message.page, lease: registered.handle };
			try {
				pending.onPage(scoped);
			} catch {
				refuseReply(message, pending, realm);
				return;
			}
			if (scoped.final) {
				pendingProducts.delete(pending.token.id);
				pending.resolve();
			}
		}
	}

	function receive(data: unknown, realm: number, source: BoundedWorkerLike): void {
		if (disposed || worker !== source || activeRealm !== realm) {
			counters.staleRealmReplies += 1;
			return;
		}
		if (typeof data !== 'object' || data === null || !('family' in data)) {
			realmFailed('unreadable-worker-reply', source, realm);
			return;
		}
		const message = data as BoundedWorkerResponse;
		if (message.family === 'install-snapshot-ack') receiveAck(message, realm);
		else if (message.family === 'product') receiveProduct(message, realm);
		else realmFailed('unknown-worker-reply', source, realm);
	}

	function installSnapshotInternal(
		input: InstallSnapshotInput,
		restoring: 'crash' | 'retry' | null,
		signal?: AbortSignal,
	): Promise<InstallSnapshotAck> {
		const fallbackRealm = input.realm ?? activeRealm;
		const fallbackDevice = input.deviceGeneration ?? currentDeviceGeneration;
		const fallback = {
			requestId: input.requestId,
			realm: fallbackRealm,
			deviceGeneration: fallbackDevice,
			epoch: input.epoch,
			acceptedRevision: input.acceptedRevision,
			dependencySignature: input.dependencySignature,
			snapshotId: input.snapshotId,
			manifest: input.manifest,
		};
		if (disposed) return Promise.resolve(failureAck(fallback, 'disposed'));
		const key = input.manifest.hash;
		if (passiveFallback && passiveKey !== key) {
			passiveFallback = false;
			passiveKey = null;
			restarts = 0;
		}
		if (passiveFallback) return Promise.resolve(failureAck(fallback, 'worker-passive-fallback'));
		if (!Number.isInteger(input.requestId) || pendingInstalls.has(input.requestId))
			return Promise.resolve(failureAck(fallback, 'duplicate-request-id'));
		if (restoring === null) {
			if (!input.manifest.version || !key || !input.snapshotId)
				return Promise.resolve(failureAck(fallback, 'invalid-install-snapshot'));
		}
		const target = createRealm();
		if (target === null) {
			return Promise.resolve(
				failureAck(fallback, passiveFallback ? 'worker-passive-fallback' : 'worker-unavailable'),
			);
		}
		const posted: InstallSnapshot = {
			...input,
			realm: activeRealm,
			deviceGeneration: currentDeviceGeneration,
			changed: input.changed,
			released: input.released ?? [],
		};
		const abandon = () => {
			if (pendingInstalls.get(posted.requestId)?.posted !== posted) return;
			// The acknowledgement still decides: a committed integration reports ok.
			post({ family: 'cancel', realm: posted.realm, installRequestId: posted.requestId });
		};
		const acknowledged = new Promise<InstallSnapshotAck>((resolve, reject) => {
			pendingInstalls.set(posted.requestId, { posted, restoring, resolve, reject });
			if (!post(posted)) {
				const still = pendingInstalls.get(posted.requestId);
				if (still !== undefined) {
					pendingInstalls.delete(posted.requestId);
					still.resolve(failureAck(posted, 'worker-unavailable'));
				}
				return;
			}
			if (signal?.aborted) abandon();
			else signal?.addEventListener('abort', abandon, { once: true });
		});
		return signal
			? acknowledged.finally(() => signal.removeEventListener('abort', abandon))
			: acknowledged;
	}

	function installSnapshot(
		snapshot: InstallSnapshotInput,
		installOptions: { readonly signal?: AbortSignal } = {},
	): Promise<InstallSnapshotAck> {
		return installSnapshotInternal(snapshot, null, installOptions.signal);
	}

	function requestProduct(
		input: RequestProductInput,
		callbacks: {
			readonly onHeader?: (header: ProductHeader) => void;
			readonly onPage: (page: ProductPage) => void;
		},
	): { readonly promise: Promise<void>; readonly cancel: () => void } {
		const rejectNow = (reason: string) => ({
			promise: Promise.reject(new Error(reason)),
			cancel: () => {},
		});
		if (disposed) return rejectNow('disposed');
		if (passiveFallback) return rejectNow('worker-passive-fallback');
		if (accepted === null || activeRealm === 0) return rejectNow('snapshot-not-acknowledged');
		if (pendingInstalls.size > 0) return rejectNow('snapshot-install-pending');
		if (!realmReady) return rejectNow('snapshot-not-acknowledged');
		if (input.snapshotId !== accepted.snapshotId) return rejectNow('snapshot-mismatch');
		const { token } = input;
		if (!completeEpoch(token.epoch) || !sameCompleteEpoch(token.epoch, accepted.epoch))
			return rejectNow('epoch-mismatch');
		if (token.project !== accepted.epoch.project) return rejectNow('project-mismatch');
		if (
			token.acceptedRevision !== accepted.acceptedRevision ||
			token.dependencySignature !== accepted.dependencySignature
		)
			return rejectNow('snapshot-identity-mismatch');
		if (token.snapshotKey !== accepted.snapshotKey) return rejectNow('snapshot-key-mismatch');
		if (token.partitionGeneration !== accepted.partitionGeneration)
			return rejectNow('partition-generation-mismatch');
		if (
			token.deviceGeneration !== currentDeviceGeneration ||
			accepted.deviceGeneration !== currentDeviceGeneration
		)
			return rejectNow('generation-mismatch');
		const workerNow = createRealm();
		if (workerNow === null) {
			return rejectNow(passiveFallback ? 'worker-passive-fallback' : 'worker-unavailable');
		}
		if (pendingProducts.has(token.id)) return rejectNow('duplicate-token');
		const pending: PendingProduct = {
			token,
			snapshotId: input.snapshotId,
			snapshotGeneration,
			realm: activeRealm,
			deviceGeneration: currentDeviceGeneration,
			recipe: input.recipe,
			onHeader: callbacks.onHeader,
			onPage: callbacks.onPage,
			resolve: () => {},
			reject: () => {},
			leases: [],
			headerSeen: false,
			lastPage: -1,
			cancelling: false,
		};
		const message: RequestProduct = { ...input, realm: activeRealm };
		const promise = new Promise<void>((resolve, reject) => {
			const stored: PendingProduct = { ...pending, resolve, reject };
			pendingProducts.set(token.id, stored);
			if (!post(message)) {
				const still = pendingProducts.get(token.id);
				if (still !== undefined) {
					pendingProducts.delete(token.id);
					reject(new Error('worker-unavailable'));
				}
			}
		});
		return {
			promise,
			cancel: () => {
				const currentPending = pendingProducts.get(token.id);
				if (currentPending === undefined || currentPending.cancelling) return;
				counters.cancelled += 1;
				if (worker === null || activeRealm !== currentPending.realm) {
					// The realm that owned the work is gone: nothing can still run it.
					pendingProducts.delete(token.id);
					releaseTokenLeases(currentPending, false);
					currentPending.reject(new Error('cancelled'));
					return;
				}
				// Nothing publishes from here, but the request stays registered (and
				// its scheduling slot held) until the worker proves settlement with
				// its terminal reply, or the realm is terminated.
				currentPending.cancelling = true;
				post({ family: 'cancel', realm: activeRealm, tokenId: token.id, reason: 'cancelled' });
			},
		};
	}

	function retry(): void {
		if (disposed) return;
		passiveFallback = false;
		passiveKey = null;
		const existing = worker;
		if (existing !== null) {
			existing.onmessage = null;
			existing.onerror = null;
			existing.onmessageerror = null;
			existing.terminate();
			worker = null;
		}
		realmReady = false;
		retireAllLeases((record) => record.realm === activeRealm);
		rejectPendingProducts('worker-retry');
		failPendingInstalls('worker-retry');
		restarts = 0;
		if (accepted !== null) {
			restarts = 1;
			startRestore('worker-retry', 'retry');
		}
	}

	function setDeviceGeneration(generation: number): void {
		if (disposed || generation === currentDeviceGeneration) return;
		const previous = worker;
		if (previous !== null) {
			previous.onmessage = null;
			previous.onerror = null;
			previous.onmessageerror = null;
			previous.terminate();
			worker = null;
		}
		currentDeviceGeneration = generation;
		realmReady = false;
		retireAllLeases();
		rejectPendingProducts('device-generation-changed');
		failPendingInstalls('device-generation-changed');
		accepted = null;
		acceptedRealm = 0;
		passiveFallback = false;
		passiveKey = null;
		restarts = 0;
	}

	function dispose(): void {
		if (disposed) return;
		disposed = true;
		const existing = worker;
		if (existing !== null) {
			existing.onmessage = null;
			existing.onerror = null;
			existing.onmessageerror = null;
			existing.terminate();
			worker = null;
		}
		realmReady = false;
		retireAllLeases();
		rejectPendingProducts('disposed');
		failPendingInstalls('disposed');
		accepted = null;
		acceptedRealm = 0;
	}

	return {
		installSnapshot,
		requestProduct,
		release,
		restoreManifest: (snapshot: InstallSnapshotInput) => installSnapshot(snapshot),
		retry,
		setDeviceGeneration,
		dispose,
		/** Exposed for callers that need a fresh request/token serial. */
		nextRequestId: () => ++requestSerial,
		stats(): BoundedWorkerStats {
			return {
				generation: activeRealm,
				realm: activeRealm,
				deviceGeneration: currentDeviceGeneration,
				restarts,
				passiveFallback,
				passiveKey,
				activeRequests: pendingProducts.size,
				cancellingRequests: [...pendingProducts.values()].filter((entry) => entry.cancelling)
					.length,
				pendingInstalls: pendingInstalls.size,
				workerFailures: counters.workerFailures,
				liveHandles: leases.size,
				retiredHandles: counters.retiredHandles,
				cancelled: counters.cancelled,
				supersededReplies: counters.supersededReplies,
				staleRealmReplies: counters.staleRealmReplies,
				rejectedAcks: counters.rejectedAcks,
				releasedLeases: counters.releasedLeases,
				snapshotInstalls: counters.snapshotInstalls,
				manifestHash: accepted?.manifest.hash ?? null,
				snapshotId: accepted?.snapshotId ?? null,
				acceptedRealm,
				snapshotGeneration,
			};
		},
		manifest: () => accepted,
		snapshotId: () => accepted?.snapshotId ?? null,
		/** Test/qualification seam to simulate a realm crash deterministically. */
		_failRealmForTest: (reason = 'worker-error') => {
			if (worker !== null) realmFailed(reason, worker, activeRealm);
			else realmFailed(reason);
		},
	} as const;
}

export type BoundedWorkerClient = ReturnType<typeof createBoundedWorkerClient>;
