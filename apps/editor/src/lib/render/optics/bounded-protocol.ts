/**
 * I1 · four bounded message families across the optical worker boundary.
 *
 * InstallSnapshot(epoch, realm, generation, manifest, changed buffers, released handles) →
 *   acknowledgement only after geometry, coverage and textures belong to one
 *   manifest in that worker realm and device generation.
 * RequestProduct(token, snapshot, recipe, mask, page range, resolution, seeds)
 *   → a complete coarse header or bounded pages with achieved support,
 *   sample/variance counts, byte lengths and an allocator lease.
 * Cancel(token) → prevents publication and returns unused leases.
 * Release(handles) → follows the last consumer; a worker crash retires handles.
 *
 * Transferable arrays are used in both directions. Workers never access scene
 * graphs or authoring sessions.
 *
 * Wire lease handles are raw worker-realm handles. The client exposes opaque
 * composite `BoundedHandle` values scoped by realm, accepted snapshot and
 * device generation so a stale realm or snapshot can never release a newer
 * lease that happens to reuse the same raw string.
 */
import type { PayloadSchema } from './payload';
import type { Epoch } from './types';

/** Opaque client-side handle scoped by realm + snapshot generation + device generation. */
export type BoundedHandle = string;

/** A bounded page must not exceed this default payload size. */
export const MAX_BOUNDED_PAGE_BYTES = 8 * 1024 * 1024;

export type SnapshotBuffer = {
	readonly name: string;
	/** Immutable bytes; transferred to the worker and never read after posting. */
	readonly bytes: ArrayBuffer;
	readonly byteLength: number;
};

export type InstallSnapshot = {
	readonly family: 'install-snapshot';
	readonly requestId: number;
	/** Worker realm generation this install is addressed to. */
	readonly realm: number;
	/** Renderer generation the immutable bytes belong to. */
	readonly deviceGeneration: number;
	readonly epoch: Epoch;
	readonly acceptedRevision: string;
	readonly dependencySignature: string;
	readonly snapshotId: string;
	/** Optional G4 snapshot identity (accepted snapshot key). */
	readonly snapshotKey?: string;
	/** Optional G4 partition generation identity. */
	readonly partitionGeneration?: string;
	readonly manifest: {
		readonly version: string;
		readonly hash: string;
		readonly geometryHash: string;
		readonly coverageHash: string;
		readonly textureHash: string;
		readonly byteLength: number;
	};
	readonly changed: readonly SnapshotBuffer[];
	/** Structured content whose buffer indices address `changed` in order. */
	readonly content?: PayloadSchema;
	/** Raw handles belonging to the replaced snapshot, released after the ack. */
	readonly released: readonly string[];
};

/** Caller-supplied install input; the client fills realm and deviceGeneration. */
export type InstallSnapshotInput = Omit<InstallSnapshot, 'realm' | 'deviceGeneration'> & {
	readonly realm?: number;
	readonly deviceGeneration?: number;
};

export type InstallSnapshotAck = {
	readonly family: 'install-snapshot-ack';
	readonly requestId: number;
	readonly realm: number;
	readonly deviceGeneration: number;
	readonly epoch: Epoch;
	readonly acceptedRevision: string;
	readonly dependencySignature: string;
	readonly snapshotId: string;
	readonly snapshotKey?: string;
	readonly partitionGeneration?: string;
	readonly manifestHash: string;
	readonly ok: boolean;
	readonly reason?: string;
	/** Raw handles from the replaced snapshot that were released after acceptance. */
	readonly released: readonly string[];
	/** Plain structured result of an accepted integration (e.g. V1 install work). */
	readonly detail?: unknown;
};

export type ProductToken = {
	/** Coordinator token id; the abort signal lives on this side. */
	readonly id: number;
	readonly project: string;
	readonly epoch: Epoch;
	readonly acceptedRevision: string;
	readonly dependencySignature: string;
	/** Optional G4 snapshot identity checked against the installed snapshot. */
	readonly snapshotKey?: string;
	/** Optional G4 partition generation checked against the installed snapshot. */
	readonly partitionGeneration?: string;
	readonly producer: string;
	readonly producerVersion: string;
	readonly purpose: string;
	readonly deviceGeneration: number;
	readonly view?: {
		readonly cameraKey: string;
		readonly projection: string;
		readonly viewport: readonly [number, number];
		readonly displayPurpose: string;
	};
};

export type ProductRecipe = {
	readonly name: string;
	readonly version: string;
	/** Source/path mask selected for this product. */
	readonly sourceMask: readonly string[];
	readonly pathMask: readonly string[];
	/** Half-open [firstPage, endPage) range. */
	readonly pageRange: readonly [number, number];
	readonly resolution: number;
	readonly seedRange: readonly [number, number];
};

export type RequestProduct = {
	readonly family: 'request-product';
	readonly realm: number;
	readonly token: ProductToken;
	readonly snapshotId: string;
	readonly recipe: ProductRecipe;
	/** Structured request input; buffer indices address `inputBuffers`. */
	readonly input?: PayloadSchema;
	/** Transferred with the request; never read by the client after posting. */
	readonly inputBuffers?: readonly ArrayBuffer[];
};

export type ProductHeader = {
	readonly kind: 'coarse';
	readonly resolution: number;
	readonly support: readonly string[];
	readonly sampleCount: number;
	readonly varianceCount: number;
	readonly byteLength: number;
	/** Raw worker-realm lease; the client exposes a scoped handle. */
	readonly lease: string;
};

export type ProductPage = {
	readonly kind: 'page';
	readonly page: number;
	readonly resolution: number;
	readonly achievedError: number | null;
	readonly achievedSupport: readonly string[];
	readonly sampleCount: number;
	readonly varianceCount: number;
	readonly byteLength: number;
	/** Raw worker-realm lease; the client exposes a scoped handle. */
	readonly lease: string;
	/** Packed immutable page bytes, transferred to the consumer. */
	readonly bytes: ArrayBuffer;
	/** True when the last page of the requested range. */
	readonly final: boolean;
	/**
	 * Present on the page that completes one structured payload; its buffer
	 * indices address the pages since the previous completed payload, this
	 * page last.
	 */
	readonly payload?: PayloadSchema;
};

export type ProductResponse = {
	readonly family: 'product';
	/** The complete originating request token, echoed by the worker. */
	readonly token: ProductToken;
	readonly tokenId: number;
	readonly realm: number;
	readonly deviceGeneration: number;
	readonly snapshotId: string;
	readonly epoch: Epoch;
	/** Present for a complete coarse header, absent for a page. */
	readonly header?: ProductHeader;
	readonly page?: ProductPage;
	readonly bytes?: ArrayBuffer;
	/** Raw leases returned with a refused/cancelled product. */
	readonly leases?: readonly string[];
	/** Present when the worker refuses an otherwise identified request. */
	readonly error?: string;
	/**
	 * Terminal reply to Cancel, sent only after the cancelled work settled;
	 * `leases` then lists the unused leases it returns.
	 */
	readonly cancelled?: true;
};

/**
 * Cancel a product by token id, or abandon a not yet acknowledged install
 * (its acknowledgement is then ok:false `cancelled`).
 */
export type Cancel =
	| {
			readonly family: 'cancel';
			readonly realm: number;
			readonly tokenId: number;
			readonly reason?: string;
	  }
	| {
			readonly family: 'cancel';
			readonly realm: number;
			readonly installRequestId: number;
			readonly reason?: string;
	  };

export type Release = {
	readonly family: 'release';
	readonly realm: number;
	/** Raw worker-realm handles. */
	readonly handles: readonly string[];
};

export type BoundedWorkerRequest = InstallSnapshot | RequestProduct | Cancel | Release;
export type BoundedWorkerResponse = InstallSnapshotAck | ProductResponse;

export function transferListOfRequest(message: BoundedWorkerRequest): Transferable[] {
	if (message.family === 'request-product') return [...new Set(message.inputBuffers ?? [])];
	if (message.family !== 'install-snapshot') return [];
	return [...new Set(message.changed.map((buffer) => buffer.bytes))];
}

export function transferListOfResponse(message: BoundedWorkerResponse): Transferable[] {
	if (message.family !== 'product') return [];
	const list: Transferable[] = [];
	if (message.page !== undefined) list.push(message.page.bytes);
	if (message.bytes !== undefined) list.push(message.bytes);
	return list;
}

export function sameProductToken(a: ProductToken, b: ProductToken): boolean {
	return (
		a.id === b.id &&
		a.project === b.project &&
		a.epoch.project === b.epoch.project &&
		a.epoch.source === b.epoch.source &&
		a.epoch.assets === b.epoch.assets &&
		a.epoch.acceptance === b.epoch.acceptance &&
		a.acceptedRevision === b.acceptedRevision &&
		a.dependencySignature === b.dependencySignature &&
		a.snapshotKey === b.snapshotKey &&
		a.partitionGeneration === b.partitionGeneration &&
		a.producer === b.producer &&
		a.producerVersion === b.producerVersion &&
		a.purpose === b.purpose &&
		a.deviceGeneration === b.deviceGeneration &&
		(a.view === undefined
			? b.view === undefined
			: b.view !== undefined &&
				a.view.cameraKey === b.view.cameraKey &&
				a.view.projection === b.view.projection &&
				a.view.viewport[0] === b.view.viewport[0] &&
				a.view.viewport[1] === b.view.viewport[1] &&
				a.view.displayPurpose === b.view.displayPurpose)
	);
}

export function completeEpoch(epoch: Epoch | null | undefined): epoch is Epoch {
	return (
		epoch !== null &&
		epoch !== undefined &&
		typeof epoch.project === 'string' &&
		epoch.project.length > 0 &&
		Number.isFinite(epoch.source) &&
		Number.isFinite(epoch.assets) &&
		Number.isFinite(epoch.acceptance)
	);
}

export function sameCompleteEpoch(
	a: Epoch | null | undefined,
	b: Epoch | null | undefined,
): boolean {
	return (
		completeEpoch(a) &&
		completeEpoch(b) &&
		a.project === b.project &&
		a.source === b.source &&
		a.assets === b.assets &&
		a.acceptance === b.acceptance
	);
}

/** Opaque client handle format. Raw handles remain worker-local. */
export function scopeBoundedHandle(
	realm: number,
	deviceGeneration: number,
	snapshotGeneration: number,
	snapshotId: string,
	raw: string,
): BoundedHandle {
	return `bh/${realm}/${deviceGeneration}/${snapshotGeneration}/${encodeURIComponent(snapshotId)}/${encodeURIComponent(raw)}`;
}

export function parseBoundedHandle(handle: BoundedHandle): {
	readonly realm: number;
	readonly deviceGeneration: number;
	readonly snapshotGeneration: number;
	readonly snapshotId: string;
	readonly raw: string;
} | null {
	if (!handle.startsWith('bh/')) return null;
	const parts = handle.split('/');
	if (parts.length !== 6) return null;
	const realm = Number(parts[1]);
	const deviceGeneration = Number(parts[2]);
	const snapshotGeneration = Number(parts[3]);
	if (
		!Number.isInteger(realm) ||
		realm < 0 ||
		!Number.isFinite(deviceGeneration) ||
		!Number.isInteger(snapshotGeneration) ||
		snapshotGeneration < 0
	)
		return null;
	try {
		const snapshotId = decodeURIComponent(parts[4]!);
		const raw = decodeURIComponent(parts[5]!);
		if (snapshotId.length === 0 || raw.length === 0) return null;
		return { realm, deviceGeneration, snapshotGeneration, snapshotId, raw };
	} catch {
		return null;
	}
}
