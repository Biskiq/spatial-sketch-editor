/**
 * I1/I2 · shape validation shared by the bounded worker host (requests, and
 * what its producers emit) and client (what the worker replies). Identity and
 * ordering checks stay with their owner; these only refuse malformed values.
 */
import {
	completeEpoch,
	sameCompleteEpoch,
	type InstallSnapshot,
	type InstallSnapshotAck,
	type ProductHeader,
	type ProductPage,
	type ProductRecipe,
	type ProductResponse,
	type ProductToken,
} from './bounded-protocol';

export function isArrayBuffer(value: unknown): value is ArrayBuffer {
	return (
		value instanceof ArrayBuffer || Object.prototype.toString.call(value) === '[object ArrayBuffer]'
	);
}

export function stringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

export function finiteNonnegative(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function validateInstall(message: InstallSnapshot): string | null {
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
	if (
		message.snapshotKey !== undefined &&
		(typeof message.snapshotKey !== 'string' || message.snapshotKey.length === 0)
	)
		return 'invalid-snapshot-key';
	if (
		message.partitionGeneration !== undefined &&
		(typeof message.partitionGeneration !== 'string' || message.partitionGeneration.length === 0)
	)
		return 'invalid-partition-generation';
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
	if (
		message.content !== undefined &&
		(typeof message.content !== 'object' ||
			message.content === null ||
			!Array.isArray(message.content.buffers) ||
			message.content.buffers.length !== message.changed.length)
	)
		return 'invalid-snapshot-content';
	if (!stringArray(message.released)) return 'invalid-released-handles';
	return null;
}

export function validProductToken(token: ProductToken): boolean {
	if (typeof token !== 'object' || token === null) return false;
	if (!Number.isInteger(token.id) || token.id < 0) return false;
	if (typeof token.project !== 'string' || token.project.length === 0) return false;
	if (!completeEpoch(token.epoch)) return false;
	if (typeof token.acceptedRevision !== 'string' || token.acceptedRevision.length === 0)
		return false;
	if (typeof token.dependencySignature !== 'string' || token.dependencySignature.length === 0)
		return false;
	if (
		token.snapshotKey !== undefined &&
		(typeof token.snapshotKey !== 'string' || token.snapshotKey.length === 0)
	)
		return false;
	if (
		token.partitionGeneration !== undefined &&
		(typeof token.partitionGeneration !== 'string' || token.partitionGeneration.length === 0)
	)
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

export function validRecipe(recipe: ProductRecipe): string | null {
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

export function validLeased(lease: unknown): boolean {
	return typeof lease === 'string' && lease.length > 0;
}

export function validHeaderShape(
	header: Omit<ProductHeader, 'lease'>,
	recipe: ProductRecipe,
	maxBytes: number,
): boolean {
	return (
		header.kind === 'coarse' &&
		typeof header.resolution === 'number' &&
		Number.isFinite(header.resolution) &&
		header.resolution > 0 &&
		header.resolution <= recipe.resolution &&
		stringArray(header.support) &&
		finiteNonnegative(header.sampleCount) &&
		finiteNonnegative(header.varianceCount) &&
		finiteNonnegative(header.byteLength) &&
		Number.isInteger(header.byteLength) &&
		header.byteLength <= maxBytes
	);
}

export function validPageShape(
	page: Omit<ProductPage, 'lease'>,
	recipe: ProductRecipe,
	maxBytes: number,
): boolean {
	return (
		page.kind === 'page' &&
		Number.isInteger(page.page) &&
		page.page >= recipe.pageRange[0] &&
		page.page < recipe.pageRange[1] &&
		typeof page.resolution === 'number' &&
		Number.isFinite(page.resolution) &&
		page.resolution > 0 &&
		page.resolution <= recipe.resolution &&
		(page.achievedError === null ||
			(typeof page.achievedError === 'number' && Number.isFinite(page.achievedError))) &&
		stringArray(page.achievedSupport) &&
		finiteNonnegative(page.sampleCount) &&
		finiteNonnegative(page.varianceCount) &&
		isArrayBuffer(page.bytes) &&
		finiteNonnegative(page.byteLength) &&
		Number.isInteger(page.byteLength) &&
		page.byteLength === page.bytes.byteLength &&
		page.byteLength <= maxBytes &&
		typeof page.final === 'boolean'
	);
}

/** A well-formed acknowledgement naming exactly the posted install. */
export function ackMatchesInstall(
	message: InstallSnapshotAck,
	posted: InstallSnapshot,
	realm: number,
	deviceGeneration: number,
): boolean {
	return (
		typeof message.realm === 'number' &&
		typeof message.deviceGeneration === 'number' &&
		typeof message.snapshotId === 'string' &&
		typeof message.manifestHash === 'string' &&
		typeof message.acceptedRevision === 'string' &&
		typeof message.dependencySignature === 'string' &&
		typeof message.ok === 'boolean' &&
		stringArray(message.released) &&
		completeEpoch(message.epoch) &&
		message.requestId === posted.requestId &&
		message.realm === posted.realm &&
		message.realm === realm &&
		message.deviceGeneration === posted.deviceGeneration &&
		message.deviceGeneration === deviceGeneration &&
		sameCompleteEpoch(message.epoch, posted.epoch) &&
		message.acceptedRevision === posted.acceptedRevision &&
		message.dependencySignature === posted.dependencySignature &&
		message.snapshotId === posted.snapshotId &&
		message.snapshotKey === posted.snapshotKey &&
		message.partitionGeneration === posted.partitionGeneration &&
		message.manifestHash === posted.manifest.hash &&
		(message.reason === undefined || typeof message.reason === 'string')
	);
}

/** The one body a product reply carries, or null when it carries none or several. */
export function replyBody(
	message: ProductResponse,
): 'cancelled' | 'error' | 'header' | 'page' | null {
	const bodies =
		Number(message.cancelled !== undefined) +
		Number(message.error !== undefined) +
		Number(message.header !== undefined) +
		Number(message.page !== undefined);
	if (bodies !== 1) return null;
	if (message.cancelled !== undefined)
		return message.cancelled === true && message.bytes === undefined ? 'cancelled' : null;
	if (message.error !== undefined)
		return typeof message.error === 'string' && message.bytes === undefined ? 'error' : null;
	return message.header !== undefined ? 'header' : 'page';
}
