/**
 * I1 · executable worker-side boundary for the four bounded message families.
 *
 * A real worker entry can create this host and feed it messages from the
 * worker global. The host validates complete epoch/generation identity,
 * acknowledges InstallSnapshot only after the supplied integration succeeds,
 * allocates bounded product leases, refuses publication after Cancel or
 * snapshot replacement, and releases a lease only after Release from the last
 * consumer. It keeps only live snapshot/token/lease ownership; retired state
 * is represented by monotone counters, never an unbounded tombstone set.
 */
import {
	MAX_BOUNDED_PAGE_BYTES,
	completeEpoch,
	sameCompleteEpoch,
	transferListOfResponse,
	type BoundedWorkerRequest,
	type BoundedWorkerResponse,
	type Cancel,
	type InstallSnapshot,
	type InstallSnapshotAck,
	type ProductHeader,
	type ProductPage,
	type ProductRecipe,
	type ProductResponse,
	type ProductToken,
	type Release,
	type RequestProduct,
} from './bounded-protocol';
import {
	isArrayBuffer,
	stringArray,
	validateInstall,
	validHeaderShape,
	validPageShape,
	validProductToken,
	validRecipe,
} from './bounded-validation';
import { encodePackedPayload } from './payload';

/** Page metadata for a structured payload; byte lengths and page numbers are filled in. */
export type PayloadPageMeta = Omit<
	ProductPage,
	'kind' | 'page' | 'lease' | 'bytes' | 'byteLength' | 'final' | 'payload'
>;

export type BoundedProductContext = {
	readonly token: ProductToken;
	readonly snapshot: InstallSnapshot;
	readonly recipe: ProductRecipe;
	/** Structured request input and the transferred buffers it addresses. */
	readonly input: RequestProduct['input'];
	readonly inputBuffers: readonly ArrayBuffer[];
	readonly signal: AbortSignal;
	/** Emit the one complete coarse header; false when cancelled/stale/invalid. */
	readonly emitHeader: (header: Omit<ProductHeader, 'lease'>) => boolean;
	/** Emit a bounded page; false when cancelled/stale/invalid. */
	readonly emitPage: (page: Omit<ProductPage, 'lease'>) => boolean;
	/**
	 * Pack one structured value into consecutive bounded pages (the last
	 * carries its schema); false when cancelled/stale/invalid.
	 */
	readonly emitPayload: (value: unknown, meta: PayloadPageMeta, final: boolean) => boolean;
};

export type BoundedSnapshotIntegration = {
	readonly snapshot: InstallSnapshot;
	readonly previous: InstallSnapshot | null;
	readonly changed: ReadonlyMap<string, ArrayBuffer>;
	/** `changed` in posted order, as addressed by `snapshot.content`. */
	readonly buffers: readonly ArrayBuffer[];
	readonly released: readonly string[];
	/**
	 * Aborted when the client abandons this install. An integration checks it
	 * only before its atomic commit; once committed it must report success.
	 */
	readonly signal: AbortSignal;
};

export type BoundedHostLease = {
	readonly raw: string;
	readonly tokenId: number;
	readonly snapshotGeneration: number;
};

export type BoundedLeaseReleaseReason = 'release' | 'cancel' | 'snapshot-superseded' | 'dispose';

export type BoundedWorkerHostOptions = {
	/** Optional fixed realm; when omitted the first valid install establishes it. */
	readonly realm?: number;
	readonly maxPageBytes?: number;
	/** Optional accounting hook before a lease is recorded; return false to refuse. */
	readonly onLeaseAllocated?: (lease: BoundedHostLease) => boolean | void;
	/** Optional accounting hook after a lease is retired by the host. */
	readonly onLeaseReleased?: (
		lease: BoundedHostLease & { readonly reason: BoundedLeaseReleaseReason },
	) => void;
	/**
	 * Build geometry/coverage/textures from the changed buffers. Return false
	 * or throw to refuse the snapshot; the previous snapshot then stays
	 * authoritative and the acknowledgement is ok:false.
	 */
	readonly integrateSnapshot?: (
		input: BoundedSnapshotIntegration,
	) => IntegrationResult | Promise<IntegrationResult>;
	/** Produce the header/pages through the supplied emit functions. */
	readonly requestProduct?: (context: BoundedProductContext) => void | Promise<void>;
	/**
	 * Called when a Cancel arrives for a token whose producer already finished and
	 * emitted its final page (the active token record is retired on final emit).
	 * Lets a producer release an installed worker-resident result that the client
	 * refused while cancelling.
	 */
	readonly onCompletedTokenCancelled?: (tokenId: number) => void;
};

/** false refuses; `{ detail }` accepts and returns a plain structured result. */
export type IntegrationResult = void | boolean | { readonly detail: unknown };

export type BoundedWorkerHostStats = {
	readonly realm: number | null;
	readonly deviceGeneration: number | null;
	readonly snapshotId: string | null;
	readonly snapshotGeneration: number;
	readonly installedSnapshots: number;
	readonly rejectedInstalls: number;
	readonly activeRequests: number;
	readonly liveLeases: number;
	readonly cancelled: number;
	readonly rejectedRequests: number;
	readonly rejectedReleases: number;
	readonly releasedLeases: number;
};

type HostToken = {
	readonly id: number;
	readonly token: ProductToken;
	readonly snapshotId: string;
	readonly snapshotGeneration: number;
	readonly controller: AbortController;
	readonly leases: Set<string>;
	headerSeen: boolean;
	lastPage: number;
	final: boolean;
	cancelled: boolean;
	/** Cancelled by a Cancel message: a terminal reply follows settlement. */
	cancelRequested: boolean;
	/** Producer call has returned; a durable token may still be open. */
	settled: boolean;
	/** Terminal Cancel reply: settlement proof that frees the client's slot. */
	sendCancelled: () => void;
	/** Pages emitted since the last completed payload. */
	payloadPages: number;
};

type HostLease = {
	readonly raw: string;
	readonly snapshotGeneration: number;
	readonly tokenId: number;
};

export type BoundedWorkerHostPort = {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
	removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
};

const EMPTY_EPOCH = { project: '', source: 0, assets: 0, acceptance: 0 } as const;

function reasonOf(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

export function createBoundedWorkerHost(options: BoundedWorkerHostOptions = {}) {
	const maxPageBytes = options.maxPageBytes ?? MAX_BOUNDED_PAGE_BYTES;
	let activeRealm: number | null = options.realm ?? null;
	let snapshot: InstallSnapshot | null = null;
	let snapshotGeneration = 0;
	let leaseSerial = 0;
	const activeTokens = new Map<number, HostToken>();
	const leases = new Map<string, HostLease>();
	const counters = {
		installedSnapshots: 0,
		rejectedInstalls: 0,
		cancelled: 0,
		rejectedRequests: 0,
		rejectedReleases: 0,
		releasedLeases: 0,
	};
	let installChain: Promise<void> = Promise.resolve();
	/** Queued or integrating installs, by request id, for abandonment. */
	const installs = new Map<number, AbortController>();

	function ackFor(
		message: Partial<InstallSnapshot>,
		ok: boolean,
		reason: string | undefined,
	): InstallSnapshotAck {
		return {
			family: 'install-snapshot-ack',
			requestId: typeof message.requestId === 'number' ? message.requestId : -1,
			realm: typeof message.realm === 'number' ? message.realm : -1,
			deviceGeneration:
				typeof message.deviceGeneration === 'number' ? message.deviceGeneration : -1,
			epoch: completeEpoch(message.epoch) ? message.epoch : EMPTY_EPOCH,
			acceptedRevision:
				typeof message.acceptedRevision === 'string' ? message.acceptedRevision : '',
			dependencySignature:
				typeof message.dependencySignature === 'string' ? message.dependencySignature : '',
			snapshotId: typeof message.snapshotId === 'string' ? message.snapshotId : '',
			...(typeof message.snapshotKey === 'string' ? { snapshotKey: message.snapshotKey } : {}),
			...(typeof message.partitionGeneration === 'string'
				? { partitionGeneration: message.partitionGeneration }
				: {}),
			manifestHash: typeof message.manifest?.hash === 'string' ? message.manifest.hash : '',
			ok,
			...(reason === undefined ? {} : { reason }),
			released: stringArray(message.released) ? [...message.released] : [],
		};
	}

	function sendResponse(
		send: (response: BoundedWorkerResponse, transfer?: Transferable[]) => void,
		response: BoundedWorkerResponse,
	): void {
		send(response, transferListOfResponse(response));
	}

	function retireLease(raw: string, reason: BoundedLeaseReleaseReason): boolean {
		const lease = leases.get(raw);
		if (lease === undefined) return false;
		leases.delete(raw);
		options.onLeaseReleased?.({ ...lease, reason });
		return true;
	}

	function cancelTokensFromOldSnapshot(nextSnapshotId: string): void {
		for (const token of [...activeTokens.values()]) {
			if (token.snapshotId === nextSnapshotId && token.snapshotGeneration === snapshotGeneration)
				continue;
			token.cancelled = true;
			token.controller.abort('snapshot-superseded');
			activeTokens.delete(token.id);
			for (const lease of token.leases) retireLease(lease, 'snapshot-superseded');
		}
	}

	async function processInstall(
		message: InstallSnapshot,
		send: (response: BoundedWorkerResponse, transfer?: Transferable[]) => void,
	): Promise<void> {
		const invalid = validateInstall(message);
		if (invalid !== null) {
			counters.rejectedInstalls += 1;
			send(ackFor(message, false, invalid));
			return;
		}
		if (activeRealm === null) activeRealm = message.realm;
		if (message.realm !== activeRealm) {
			counters.rejectedInstalls += 1;
			send(ackFor(message, false, 'realm-mismatch'));
			return;
		}
		const changed = new Map<string, ArrayBuffer>();
		for (const buffer of message.changed) changed.set(buffer.name, buffer.bytes);
		const previous = snapshot;
		const abandon = installs.get(message.requestId) ?? new AbortController();
		if (abandon.signal.aborted) {
			counters.rejectedInstalls += 1;
			send(ackFor(message, false, 'cancelled'));
			return;
		}
		let accepted = true;
		let detail: unknown;
		try {
			const integrated = await options.integrateSnapshot?.({
				snapshot: message,
				previous,
				changed,
				buffers: message.changed.map((buffer) => buffer.bytes),
				released: message.released,
				signal: abandon.signal,
			});
			if (integrated === false) accepted = false;
			else if (typeof integrated === 'object' && integrated !== null) detail = integrated.detail;
		} catch (error) {
			counters.rejectedInstalls += 1;
			send(ackFor(message, false, reasonOf(error, 'snapshot-integration-failed')));
			return;
		}
		if (!accepted) {
			counters.rejectedInstalls += 1;
			send(ackFor(message, false, 'manifest-mismatch'));
			return;
		}
		snapshot = message;
		snapshotGeneration += 1;
		counters.installedSnapshots += 1;
		cancelTokensFromOldSnapshot(message.snapshotId);
		send({ ...ackFor(message, true, undefined), ...(detail === undefined ? {} : { detail }) });
		// Handles from the replaced snapshot are invalid after the acknowledgement;
		// the host releases its allocator records and never lets a stale Release
		// touch a newer snapshot's lease, even if a raw name were reused.
		for (const [raw, lease] of [...leases]) {
			if (lease.snapshotGeneration < snapshotGeneration) {
				if (retireLease(raw, 'snapshot-superseded')) counters.releasedLeases += 1;
			}
		}
		for (const raw of message.released) {
			if (retireLease(raw, 'release')) counters.releasedLeases += 1;
		}
	}

	function productRefusal(
		send: (response: BoundedWorkerResponse, transfer?: Transferable[]) => void,
		message: RequestProduct,
		reason: string,
	): void {
		counters.rejectedRequests += 1;
		if (!validProductToken(message.token)) return;
		const response: ProductResponse = {
			family: 'product',
			token: message.token,
			tokenId: message.token.id,
			realm: activeRealm ?? message.realm,
			deviceGeneration: message.token.deviceGeneration,
			snapshotId: message.snapshotId,
			epoch: message.token.epoch,
			error: reason,
		};
		sendResponse(send, response);
	}

	function validateProductRequest(message: RequestProduct): string | null {
		if (message.family !== 'request-product') return 'invalid-family';
		if (activeRealm === null || message.realm !== activeRealm) return 'realm-mismatch';
		if (snapshot === null) return 'snapshot-not-installed';
		if (message.snapshotId !== snapshot.snapshotId) return 'snapshot-mismatch';
		if (!validProductToken(message.token)) return 'invalid-token';
		const token = message.token;
		if (!sameCompleteEpoch(token.epoch, snapshot.epoch)) return 'epoch-mismatch';
		if (token.project !== snapshot.epoch.project) return 'project-mismatch';
		if (
			token.acceptedRevision !== snapshot.acceptedRevision ||
			token.dependencySignature !== snapshot.dependencySignature
		)
			return 'snapshot-identity-mismatch';
		if (token.snapshotKey !== snapshot.snapshotKey) return 'snapshot-key-mismatch';
		if (token.partitionGeneration !== snapshot.partitionGeneration)
			return 'partition-generation-mismatch';
		if (token.deviceGeneration !== snapshot.deviceGeneration) return 'generation-mismatch';
		const recipeError = validRecipe(message.recipe);
		if (recipeError !== null) return recipeError;
		if (
			message.inputBuffers !== undefined &&
			(!Array.isArray(message.inputBuffers) || !message.inputBuffers.every(isArrayBuffer))
		)
			return 'invalid-input-buffers';
		if (activeTokens.has(token.id)) return 'duplicate-token';
		return null;
	}

	function startProduct(
		message: RequestProduct,
		send: (response: BoundedWorkerResponse, transfer?: Transferable[]) => void,
	): Promise<void> {
		const invalid = validateProductRequest(message);
		if (invalid !== null) {
			productRefusal(send, message, invalid);
			return Promise.resolve();
		}
		const currentSnapshot = snapshot!;
		const token = message.token;
		const controller = new AbortController();
		const record: HostToken = {
			id: token.id,
			token,
			snapshotId: message.snapshotId,
			snapshotGeneration,
			controller,
			leases: new Set(),
			headerSeen: false,
			lastPage: -1,
			final: false,
			cancelled: false,
			cancelRequested: false,
			settled: false,
			sendCancelled: () => {},
			payloadPages: 0,
		};
		activeTokens.set(token.id, record);
		const current = () =>
			!record.cancelled &&
			!controller.signal.aborted &&
			activeTokens.get(record.id) === record &&
			snapshot === currentSnapshot &&
			record.snapshotGeneration === snapshotGeneration;
		const baseResponse = (): Pick<
			ProductResponse,
			'family' | 'token' | 'tokenId' | 'realm' | 'deviceGeneration' | 'snapshotId' | 'epoch'
		> => ({
			family: 'product',
			token: record.token,
			tokenId: record.token.id,
			realm: activeRealm!,
			deviceGeneration: currentSnapshot.deviceGeneration,
			snapshotId: currentSnapshot.snapshotId,
			epoch: currentSnapshot.epoch,
		});
		const allocateLease = (): string | null => {
			leaseSerial += 1;
			const raw = `lease-${record.snapshotGeneration}-${leaseSerial}`;
			const lease: HostLease = {
				raw,
				snapshotGeneration: record.snapshotGeneration,
				tokenId: record.id,
			};
			if (options.onLeaseAllocated?.(lease) === false) return null;
			leases.set(raw, lease);
			record.leases.add(raw);
			return raw;
		};
		const emitHeader = (header: Omit<ProductHeader, 'lease'>): boolean => {
			if (!current() || record.headerSeen || record.lastPage >= 0) return false;
			if (!validHeaderShape(header, message.recipe, maxPageBytes)) return false;
			const lease = allocateLease();
			if (lease === null) return false;
			record.headerSeen = true;
			const response: ProductResponse = {
				...baseResponse(),
				header: { ...header, lease },
			};
			sendResponse(send, response);
			return true;
		};
		const emitPage = (page: Omit<ProductPage, 'lease'>): boolean => {
			if (!current() || record.final) return false;
			if (
				page.payload !== undefined &&
				(typeof page.payload !== 'object' ||
					page.payload === null ||
					!Array.isArray(page.payload.buffers) ||
					page.payload.buffers.length !== record.payloadPages + 1)
			)
				return false;
			if (!validPageShape(page, message.recipe, maxPageBytes) || page.page <= record.lastPage)
				return false;
			const lease = allocateLease();
			if (lease === null) return false;
			record.lastPage = page.page;
			record.final = page.final;
			record.payloadPages = page.payload === undefined ? record.payloadPages + 1 : 0;
			const response: ProductResponse = {
				...baseResponse(),
				page: { ...page, lease },
			};
			sendResponse(send, response);
			if (page.final) activeTokens.delete(record.id);
			return true;
		};
		const emitPayload = (value: unknown, meta: PayloadPageMeta, final: boolean): boolean => {
			if (!current() || record.final || record.payloadPages !== 0) return false;
			let encoded: ReturnType<typeof encodePackedPayload>;
			try {
				encoded = encodePackedPayload(value, maxPageBytes);
			} catch {
				return false;
			}
			const pages = encoded.buffers.length === 0 ? [new ArrayBuffer(0)] : encoded.buffers;
			const schema =
				encoded.buffers.length === 0 ? { ...encoded.schema, buffers: [0] } : encoded.schema;
			for (let index = 0; index < pages.length; index += 1) {
				const last = index === pages.length - 1;
				const bytes = pages[index]!;
				const ok = emitPage({
					...meta,
					kind: 'page',
					page: record.lastPage + 1,
					byteLength: bytes.byteLength,
					bytes,
					final: last && final,
					...(last ? { payload: schema } : {}),
				});
				if (!ok) return false;
			}
			return true;
		};
		const fail = (reason: string): void => {
			record.cancelled = true;
			controller.abort('product-failed');
			activeTokens.delete(record.id);
			sendResponse(send, { ...baseResponse(), error: reason });
		};
		const run = async (): Promise<void> => {
			try {
				await options.requestProduct?.({
					token: record.token,
					snapshot: currentSnapshot,
					recipe: message.recipe,
					input: message.input,
					inputBuffers: message.inputBuffers ?? [],
					signal: controller.signal,
					emitHeader,
					emitPage,
					emitPayload,
				});
			} catch (error) {
				if (current()) fail(reasonOf(error, 'product-request-failed'));
			} finally {
				record.settled = true;
				// Settlement proof for Cancel: the client releases its slot only now.
				if (record.cancelRequested) record.sendCancelled();
			}
		};
		record.sendCancelled = () =>
			sendResponse(send, {
				...baseResponse(),
				cancelled: true,
				leases: [...record.leases],
			});
		return run();
	}

	function cancelProduct(message: Cancel): void {
		if (activeRealm === null || message.realm !== activeRealm) return;
		if ('installRequestId' in message) {
			installs.get(message.installRequestId)?.abort(message.reason ?? 'cancelled');
			return;
		}
		const record = activeTokens.get(message.tokenId);
		if (record === undefined) {
			options.onCompletedTokenCancelled?.(message.tokenId);
			return;
		}
		record.cancelled = true;
		record.cancelRequested = true;
		record.controller.abort(message.reason ?? 'cancelled');
		activeTokens.delete(record.id);
		for (const lease of record.leases) retireLease(lease, 'cancel');
		counters.cancelled += 1;
		// A durable token whose producer already returned has nothing left to settle.
		if (record.settled) record.sendCancelled();
	}

	function releaseHandles(message: Release): void {
		if (activeRealm === null || message.realm !== activeRealm) return;
		if (!stringArray(message.handles)) return;
		for (const raw of new Set(message.handles)) {
			const record = leases.get(raw);
			if (record === undefined) continue;
			if (activeTokens.has(record.tokenId)) {
				counters.rejectedReleases += 1;
				continue;
			}
			if (retireLease(raw, 'release')) counters.releasedLeases += 1;
		}
	}

	async function receive(
		data: unknown,
		send: (response: BoundedWorkerResponse, transfer?: Transferable[]) => void,
	): Promise<void> {
		if (typeof data !== 'object' || data === null || !('family' in data)) return;
		const message = data as BoundedWorkerRequest;
		if (message.family === 'install-snapshot') {
			const requestId = message.requestId;
			const abandon = new AbortController();
			if (Number.isInteger(requestId)) installs.set(requestId, abandon);
			const next = installChain
				.then(() => processInstall(message, send))
				.finally(() => {
					if (installs.get(requestId) === abandon) installs.delete(requestId);
				});
			installChain = next.catch(() => {});
			await next;
			return;
		}
		if (message.family === 'request-product') {
			await startProduct(message, send);
			return;
		}
		if (message.family === 'cancel') {
			cancelProduct(message);
			return;
		}
		if (message.family === 'release') releaseHandles(message);
	}

	function dispose(): void {
		for (const install of installs.values()) install.abort('disposed');
		installs.clear();
		for (const token of activeTokens.values()) {
			token.cancelled = true;
			token.controller.abort('disposed');
		}
		activeTokens.clear();
		for (const raw of [...leases.keys()]) retireLease(raw, 'dispose');
		leases.clear();
		snapshot = null;
	}

	return {
		receive,
		dispose,
		stats(): BoundedWorkerHostStats {
			return {
				realm: activeRealm,
				deviceGeneration: snapshot?.deviceGeneration ?? null,
				snapshotId: snapshot?.snapshotId ?? null,
				snapshotGeneration,
				installedSnapshots: counters.installedSnapshots,
				rejectedInstalls: counters.rejectedInstalls,
				activeRequests: activeTokens.size,
				liveLeases: leases.size,
				cancelled: counters.cancelled,
				rejectedRequests: counters.rejectedRequests,
				rejectedReleases: counters.rejectedReleases,
				releasedLeases: counters.releasedLeases,
			};
		},
		snapshot: () => snapshot,
	} as const;
}

export type BoundedWorkerHost = ReturnType<typeof createBoundedWorkerHost>;

/** Attach a host to a Worker-like port for a real worker entry. */
export function serveBoundedWorkerHost(
	port: BoundedWorkerHostPort,
	options: BoundedWorkerHostOptions = {},
): { readonly host: BoundedWorkerHost; readonly dispose: () => void } {
	const host = createBoundedWorkerHost(options);
	const listener = (event: { data: unknown }) => {
		void host.receive(event.data, (response, transfer = []) => {
			port.postMessage(response, transfer);
		});
	};
	port.addEventListener('message', listener);
	return {
		host,
		dispose() {
			port.removeEventListener('message', listener);
			host.dispose();
		},
	};
}
