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

export type BoundedProductContext = {
	readonly token: ProductToken;
	readonly snapshot: InstallSnapshot;
	readonly recipe: ProductRecipe;
	readonly signal: AbortSignal;
	/** Emit the one complete coarse header; false when cancelled/stale/invalid. */
	readonly emitHeader: (header: Omit<ProductHeader, 'lease'>) => boolean;
	/** Emit a bounded page; false when cancelled/stale/invalid. */
	readonly emitPage: (page: Omit<ProductPage, 'lease'>) => boolean;
};

export type BoundedSnapshotIntegration = {
	readonly snapshot: InstallSnapshot;
	readonly previous: InstallSnapshot | null;
	readonly changed: ReadonlyMap<string, ArrayBuffer>;
	readonly released: readonly string[];
};

export type BoundedWorkerHostOptions = {
	/** Optional fixed realm; when omitted the first valid install establishes it. */
	readonly realm?: number;
	readonly maxPageBytes?: number;
	/**
	 * Build geometry/coverage/textures from the changed buffers. Return false
	 * or throw to refuse the snapshot; the previous snapshot then stays
	 * authoritative and the acknowledgement is ok:false.
	 */
	readonly integrateSnapshot?: (
		input: BoundedSnapshotIntegration,
	) => void | boolean | Promise<void | boolean>;
	/** Produce the header/pages through the supplied emit functions. */
	readonly requestProduct?: (context: BoundedProductContext) => void | Promise<void>;
};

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

function isArrayBuffer(value: unknown): value is ArrayBuffer {
	return (
		value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]'
	);
}

function stringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function finiteNonnegative(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function validateInstall(message: InstallSnapshot): string | null {
	if (message.family !== 'install-snapshot') return 'invalid-family';
	if (!Number.isInteger(message.requestId) || message.requestId < 0) return 'invalid-request-id';
	if (!Number.isInteger(message.realm) || message.realm < 0) return 'invalid-realm';
	if (!finiteNonnegative(message.deviceGeneration)) return 'invalid-device-generation';
	if (!completeEpoch(message.epoch)) return 'incomplete-epoch';
	if (typeof message.acceptedRevision !== 'string' || message.acceptedRevision.length === 0)
		return 'invalid-accepted-revision';
	if (typeof message.dependencySignature !== 'string' || message.dependencySignature.length === 0)
		return 'invalid-dependency-signature';
	if (typeof message.snapshotId !== 'string' || message.snapshotId.length === 0)
		return 'invalid-snapshot-id';
	const manifest = message.manifest;
	if (
		typeof manifest !== 'object' ||
		manifest === null ||
		typeof manifest.version !== 'string' ||
		manifest.version.length === 0 ||
		typeof manifest.hash !== 'string' ||
		manifest.hash.length === 0 ||
		typeof manifest.geometryHash !== 'string' ||
		typeof manifest.coverageHash !== 'string' ||
		typeof manifest.textureHash !== 'string' ||
		!finiteNonnegative(manifest.byteLength)
	)
		return 'invalid-manifest';
	if (!Array.isArray(message.changed)) return 'invalid-changed';
	const names = new Set<string>();
	let changedBytes = 0;
	for (const buffer of message.changed) {
		if (
			typeof buffer !== 'object' ||
			buffer === null ||
			typeof buffer.name !== 'string' ||
			buffer.name.length === 0 ||
			names.has(buffer.name) ||
			!isArrayBuffer(buffer.bytes) ||
			!finiteNonnegative(buffer.byteLength) ||
			!Number.isInteger(buffer.byteLength) ||
			buffer.bytes.byteLength !== buffer.byteLength
		)
			return 'invalid-snapshot-buffer';
		names.add(buffer.name);
		changedBytes += buffer.byteLength;
	}
	if (changedBytes > manifest.byteLength) return 'changed-bytes-exceed-manifest';
	if (!stringArray(message.released)) return 'invalid-released-handles';
	return null;
}

function validProductToken(token: ProductToken): boolean {
	if (typeof token !== 'object' || token === null) return false;
	if (!Number.isInteger(token.id) || token.id < 0) return false;
	if (typeof token.project !== 'string' || token.project.length === 0) return false;
	if (!completeEpoch(token.epoch)) return false;
	if (typeof token.acceptedRevision !== 'string' || token.acceptedRevision.length === 0)
		return false;
	if (typeof token.dependencySignature !== 'string' || token.dependencySignature.length === 0)
		return false;
	if (typeof token.producer !== 'string' || token.producer.length === 0) return false;
	if (typeof token.producerVersion !== 'string' || token.producerVersion.length === 0) return false;
	if (typeof token.purpose !== 'string' || token.purpose.length === 0) return false;
	if (!finiteNonnegative(token.deviceGeneration)) return false;
	if (token.view !== undefined) {
		const view = token.view;
		if (
			typeof view !== 'object' ||
			view === null ||
			typeof view.cameraKey !== 'string' ||
			view.cameraKey.length === 0 ||
			typeof view.projection !== 'string' ||
			typeof view.displayPurpose !== 'string' ||
			!Array.isArray(view.viewport) ||
			view.viewport.length !== 2 ||
			!Number.isFinite(view.viewport[0]) ||
			!Number.isFinite(view.viewport[1])
		)
			return false;
	}
	return true;
}

function validRecipe(recipe: ProductRecipe): string | null {
	if (typeof recipe !== 'object' || recipe === null) return 'invalid-recipe';
	if (typeof recipe.name !== 'string' || recipe.name.length === 0) return 'invalid-recipe-name';
	if (typeof recipe.version !== 'string' || recipe.version.length === 0)
		return 'invalid-recipe-version';
	if (!stringArray(recipe.sourceMask) || !stringArray(recipe.pathMask))
		return 'invalid-recipe-mask';
	if (
		!Array.isArray(recipe.pageRange) ||
		recipe.pageRange.length !== 2 ||
		!Number.isInteger(recipe.pageRange[0]) ||
		!Number.isInteger(recipe.pageRange[1]) ||
		recipe.pageRange[0] < 0 ||
		recipe.pageRange[1] < recipe.pageRange[0]
	)
		return 'invalid-page-range';
	if (
		typeof recipe.resolution !== 'number' ||
		!Number.isFinite(recipe.resolution) ||
		recipe.resolution <= 0
	)
		return 'invalid-resolution';
	if (
		!Array.isArray(recipe.seedRange) ||
		recipe.seedRange.length !== 2 ||
		!Number.isFinite(recipe.seedRange[0]) ||
		!Number.isFinite(recipe.seedRange[1])
	)
		return 'invalid-seed-range';
	return null;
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

	function cancelTokensFromOldSnapshot(nextSnapshotId: string): void {
		for (const token of [...activeTokens.values()]) {
			if (token.snapshotId === nextSnapshotId && token.snapshotGeneration === snapshotGeneration)
				continue;
			token.cancelled = true;
			token.controller.abort('snapshot-superseded');
			activeTokens.delete(token.id);
			for (const lease of token.leases) leases.delete(lease);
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
		let accepted = true;
		try {
			const integrated = await options.integrateSnapshot?.({
				snapshot: message,
				previous,
				changed,
				released: message.released,
			});
			if (integrated === false) accepted = false;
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
		send(ackFor(message, true, undefined));
		// Handles from the replaced snapshot are invalid after the acknowledgement;
		// the host releases its allocator records and never lets a stale Release
		// touch a newer snapshot's lease, even if a raw name were reused.
		for (const [raw, lease] of [...leases]) {
			if (lease.snapshotGeneration < snapshotGeneration) {
				leases.delete(raw);
				counters.releasedLeases += 1;
			}
		}
		for (const raw of message.released) {
			if (leases.delete(raw)) counters.releasedLeases += 1;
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
		if (token.deviceGeneration !== snapshot.deviceGeneration) return 'generation-mismatch';
		const recipeError = validRecipe(message.recipe);
		if (recipeError !== null) return recipeError;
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
		const allocateLease = (): string => {
			leaseSerial += 1;
			const raw = `lease-${record.snapshotGeneration}-${leaseSerial}`;
			leases.set(raw, {
				raw,
				snapshotGeneration: record.snapshotGeneration,
				tokenId: record.id,
			});
			record.leases.add(raw);
			return raw;
		};
		const emitHeader = (header: Omit<ProductHeader, 'lease'>): boolean => {
			if (!current() || record.headerSeen || record.lastPage >= 0) return false;
			if (
				header.kind !== 'coarse' ||
				typeof header.resolution !== 'number' ||
				!Number.isFinite(header.resolution) ||
				header.resolution <= 0 ||
				header.resolution > message.recipe.resolution ||
				!stringArray(header.support) ||
				!finiteNonnegative(header.sampleCount) ||
				!finiteNonnegative(header.varianceCount) ||
				!finiteNonnegative(header.byteLength) ||
				!Number.isInteger(header.byteLength) ||
				header.byteLength > maxPageBytes
			)
				return false;
			const lease = allocateLease();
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
				page.kind !== 'page' ||
				!Number.isInteger(page.page) ||
				page.page < message.recipe.pageRange[0] ||
				page.page >= message.recipe.pageRange[1] ||
				page.page <= record.lastPage ||
				typeof page.resolution !== 'number' ||
				!Number.isFinite(page.resolution) ||
				page.resolution <= 0 ||
				page.resolution > message.recipe.resolution ||
				(page.achievedError !== null &&
					(typeof page.achievedError !== 'number' || !Number.isFinite(page.achievedError))) ||
				!stringArray(page.achievedSupport) ||
				!finiteNonnegative(page.sampleCount) ||
				!finiteNonnegative(page.varianceCount) ||
				!isArrayBuffer(page.bytes) ||
				!finiteNonnegative(page.byteLength) ||
				!Number.isInteger(page.byteLength) ||
				page.byteLength !== page.bytes.byteLength ||
				page.byteLength > maxPageBytes ||
				typeof page.final !== 'boolean'
			)
				return false;
			const lease = allocateLease();
			record.lastPage = page.page;
			record.final = page.final;
			const response: ProductResponse = {
				...baseResponse(),
				page: { ...page, lease },
			};
			sendResponse(send, response);
			if (page.final) activeTokens.delete(record.id);
			return true;
		};
		const run = async (): Promise<void> => {
			try {
				await options.requestProduct?.({
					token: record.token,
					snapshot: currentSnapshot,
					recipe: message.recipe,
					signal: controller.signal,
					emitHeader,
					emitPage,
				});
			} catch (error) {
				if (current()) {
					record.cancelled = true;
					controller.abort('product-failed');
					activeTokens.delete(record.id);
					sendResponse(send, {
						...baseResponse(),
						error: reasonOf(error, 'product-request-failed'),
					});
				}
			}
		};
		return run();
	}

	function cancelProduct(message: Cancel): void {
		if (activeRealm === null || message.realm !== activeRealm) return;
		const record = activeTokens.get(message.tokenId);
		if (record === undefined) return;
		record.cancelled = true;
		record.controller.abort(message.reason ?? 'cancelled');
		activeTokens.delete(record.id);
		for (const lease of record.leases) leases.delete(lease);
		counters.cancelled += 1;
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
			leases.delete(raw);
			counters.releasedLeases += 1;
		}
	}

	async function receive(
		data: unknown,
		send: (response: BoundedWorkerResponse, transfer?: Transferable[]) => void,
	): Promise<void> {
		if (typeof data !== 'object' || data === null || !('family' in data)) return;
		const message = data as BoundedWorkerRequest;
		if (message.family === 'install-snapshot') {
			const next = installChain.then(() => processInstall(message, send));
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
		for (const token of activeTokens.values()) {
			token.cancelled = true;
			token.controller.abort('disposed');
		}
		activeTokens.clear();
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
