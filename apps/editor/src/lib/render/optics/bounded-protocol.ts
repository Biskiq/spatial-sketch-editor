/**
 * I1 · four bounded message families across the optical worker boundary.
 *
 * InstallSnapshot(epoch, manifest, changed buffers, released handles) →
 *   acknowledgement only after geometry, coverage and textures belong to one
 *   manifest.
 * RequestProduct(token, snapshot, recipe, mask, page range, resolution, seeds)
 *   → a complete coarse header or bounded pages with achieved support,
 *   sample/variance counts, byte lengths and an allocator lease.
 * Cancel(token) → prevents publication and returns unused leases.
 * Release(handles) → follows the last consumer; a worker crash retires handles.
 *
 * Transferable arrays are used in both directions. Workers never access scene
 * graphs or authoring sessions.
 */
import type { Epoch } from './types';

export type BoundedHandle = string;

export type SnapshotBuffer = {
	readonly name: string;
	/** Immutable bytes; transferred to the worker and never read after posting. */
	readonly bytes: ArrayBuffer;
	readonly byteLength: number;
};

export type InstallSnapshot = {
	readonly family: 'install-snapshot';
	readonly requestId: number;
	readonly epoch: Epoch;
	readonly acceptedRevision: string;
	readonly dependencySignature: string;
	readonly snapshotId: string;
	readonly manifest: {
		readonly version: string;
		readonly hash: string;
		readonly geometryHash: string;
		readonly coverageHash: string;
		readonly textureHash: string;
		readonly byteLength: number;
	};
	readonly changed: readonly SnapshotBuffer[];
	/** Handles belonging to the replaced snapshot, released after the ack. */
	readonly released: readonly BoundedHandle[];
};

export type InstallSnapshotAck = {
	readonly family: 'install-snapshot-ack';
	readonly requestId: number;
	readonly epoch: Epoch;
	readonly snapshotId: string;
	readonly manifestHash: string;
	readonly ok: boolean;
	readonly reason?: string;
	/** False when a replace was rejected because the manifest did not match. */
	readonly released: readonly BoundedHandle[];
};

export type ProductToken = {
	/** Coordinator token id; the abort signal lives on this side. */
	readonly id: number;
	readonly project: string;
	readonly epoch: Epoch;
	readonly acceptedRevision: string;
	readonly dependencySignature: string;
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
	readonly pageRange: readonly [number, number];
	readonly resolution: number;
	readonly seedRange: readonly [number, number];
};

export type RequestProduct = {
	readonly family: 'request-product';
	readonly token: ProductToken;
	readonly snapshotId: string;
	readonly recipe: ProductRecipe;
};

export type ProductHeader = {
	readonly kind: 'coarse';
	readonly resolution: number;
	readonly support: readonly string[];
	readonly sampleCount: number;
	readonly varianceCount: number;
	readonly byteLength: number;
	readonly lease: BoundedHandle;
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
	readonly lease: BoundedHandle;
	/** Packed immutable page bytes, transferred to the consumer. */
	readonly bytes: ArrayBuffer;
	/** True when the last page of the requested range. */
	readonly final: boolean;
};

export type ProductResponse = {
	readonly family: 'product';
	/** The complete originating request token, echoed by the worker. */
	readonly token: ProductToken;
	readonly tokenId: number;
	readonly snapshotId: string;
	readonly epoch: Epoch;
	/** Present for a complete coarse header, absent for a page. */
	readonly header?: ProductHeader;
	readonly page?: ProductPage;
	readonly bytes?: ArrayBuffer;
	readonly leases?: readonly BoundedHandle[];
};

export type Cancel = {
	readonly family: 'cancel';
	readonly tokenId: number;
	readonly reason?: string;
};

export type Release = {
	readonly family: 'release';
	readonly handles: readonly BoundedHandle[];
};

export type BoundedWorkerRequest = InstallSnapshot | RequestProduct | Cancel | Release;
export type BoundedWorkerResponse = InstallSnapshotAck | ProductResponse;

export function transferListOfRequest(message: BoundedWorkerRequest): Transferable[] {
	if (message.family !== 'install-snapshot') return [];
	return message.changed.map((buffer) => buffer.bytes);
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
