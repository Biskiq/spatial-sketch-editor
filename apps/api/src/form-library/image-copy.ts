/**
 * Verified private image copy: hash, sniff and bound while streaming.
 *
 * One source of truth for a library Save and a transfer, so both prove the same
 * digest, MIME and length before any metadata commits.
 */
import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { shippedImage } from '@portfolio/project-model/materials';
import { type DatabasePool } from '../database.js';
import { type ObjectStore } from '../object-store.js';
import {
	FormLibraryInputError,
	type MaterialDependencyRow,
	type ReadyImageMime,
	deleteObjectQuietly,
	discardStaged,
	recordStaging,
	libraryImageKey,
} from './shared.js';

export type PreparedImage =
	| {
			readonly hash: string;
			readonly mime: ReadyImageMime;
			readonly byteSize: number;
			readonly sourceKind: 'shipped';
			readonly sourceUri: string;
	  }
	| {
			readonly hash: string;
			readonly mime: ReadyImageMime;
			readonly byteSize: number;
			readonly sourceKind: 'object';
			readonly sourceObjectKey: string;
			readonly stagingKey: string;
	  };

export function sniffImageMime(prefix: readonly number[]): ReadyImageMime | null {
	if (
		prefix.length >= 8 &&
		prefix[0] === 0x89 &&
		prefix[1] === 0x50 &&
		prefix[2] === 0x4e &&
		prefix[3] === 0x47 &&
		prefix[4] === 0x0d &&
		prefix[5] === 0x0a &&
		prefix[6] === 0x1a &&
		prefix[7] === 0x0a
	)
		return 'image/png';
	if (
		prefix.length >= 12 &&
		prefix[0] === 0x52 &&
		prefix[1] === 0x49 &&
		prefix[2] === 0x46 &&
		prefix[3] === 0x46 &&
		prefix[8] === 0x57 &&
		prefix[9] === 0x45 &&
		prefix[10] === 0x42 &&
		prefix[11] === 0x50
	)
		return 'image/webp';
	if (prefix.length >= 3 && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff)
		return 'image/jpeg';
	return null;
}

/**
 * Stream one verified private image copy.
 *
 * The source's declared size is the hard bound; every byte is hashed and the
 * container is sniffed. A mismatch deletes the staged key and refuses. The
 * destination metadata is only committed after this resolves.
 */
export async function copyVerifiedImage(input: {
	readonly store: ObjectStore;
	readonly sourceKey: string;
	readonly destinationKey: string;
	readonly expectedHash: string;
	readonly expectedMime: ReadyImageMime;
	readonly expectedSize: number;
	readonly signal?: AbortSignal;
}): Promise<void> {
	const source = await input.store.get(input.sourceKey);
	if (source === null || source.contentLength !== input.expectedSize) {
		if (source !== null) source.body.destroy();
		throw new FormLibraryInputError(
			'image_unavailable',
			422,
			'The source image bytes are missing or the wrong length',
		);
	}
	const output = new PassThrough();
	output.on('error', () => {});
	const hash = createHash('sha256');
	const prefix: number[] = [];
	let length = 0;
	const controller = new AbortController();
	const onAbort = () => {
		const error =
			input.signal?.reason instanceof Error
				? input.signal.reason
				: new Error('Library copy aborted');
		source.body.destroy(error);
		output.destroy(error);
	};
	input.signal?.addEventListener('abort', onAbort, { once: true });
	if (input.signal?.aborted) onAbort();
	let put: Promise<void> | undefined;
	const abortStaging = (error: unknown) => {
		const reason = error instanceof Error ? error : new Error('Library copy failed');
		source.body.destroy(reason);
		output.destroy(reason);
	};
	controller.signal.addEventListener('abort', () => abortStaging(controller.signal.reason), {
		once: true,
	});
	try {
		put = input.store
			.put(input.destinationKey, output, {
				contentType: input.expectedMime,
				contentLength: input.expectedSize,
				signal: controller.signal,
			})
			.catch((error: unknown) => {
				controller.abort(error);
				throw error;
			});
		for await (const chunk of source.body) {
			const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
			length += buffer.length;
			if (length > input.expectedSize) {
				throw new FormLibraryInputError(
					'image_unavailable',
					422,
					'The source image exceeds its pinned length',
				);
			}
			hash.update(buffer as unknown as Uint8Array<ArrayBuffer>);
			if (prefix.length < 12) prefix.push(...buffer.subarray(0, 12 - prefix.length));
			if (!output.write(buffer)) {
				await new Promise<void>((resolve, reject) => {
					const cleanup = () => {
						output.off('drain', onDrain);
						output.off('error', onError);
						output.off('close', onClose);
					};
					const onDrain = () => {
						cleanup();
						resolve();
					};
					const onError = (error: Error) => {
						cleanup();
						reject(error);
					};
					const onClose = () => {
						cleanup();
						reject(new Error('The library copy output closed before draining'));
					};
					output.once('drain', onDrain);
					output.once('error', onError);
					output.once('close', onClose);
				});
			}
		}
		output.end();
		await put;
		input.signal?.removeEventListener('abort', onAbort);
		const digest = `sha256-${hash.digest('hex')}`;
		const mime = sniffImageMime(prefix);
		if (
			length !== input.expectedSize ||
			digest !== input.expectedHash ||
			mime !== input.expectedMime
		) {
			await deleteObjectQuietly(input.store, input.destinationKey);
			throw new FormLibraryInputError(
				'image_unavailable',
				422,
				'The source image does not match its verified pin',
			);
		}
	} catch (error) {
		input.signal?.removeEventListener('abort', onAbort);
		controller.abort(error);
		if (put !== undefined) {
			try {
				await put;
			} catch {
				// The deterministic refusal below is the reported error.
			}
		}
		await deleteObjectQuietly(input.store, input.destinationKey);
		throw error;
	}
}

/**
 * Copy one dependency the source item already owns into a new item's own bytes.
 *
 * A shipped dependency keeps its frozen URI after the manifest proves the exact
 * digest, MIME and length; a private one is copied to a fresh library key, never
 * linked to the source item's key.
 */
export async function copyLibrarySourceImage(input: {
	readonly pool: DatabasePool;
	readonly store: ObjectStore;
	readonly ownerId: string;
	readonly itemId: string;
	readonly namespace: string;
	readonly row: MaterialDependencyRow;
}): Promise<PreparedImage> {
	const { row } = input;
	if (row.sourceKind === 'shipped') {
		const shipped = shippedImage(row.sourceUri ?? '');
		if (
			shipped === undefined ||
			shipped.hash !== row.hash ||
			shipped.mime !== row.mime ||
			shipped.byteSize !== row.byteSize
		) {
			throw new FormLibraryInputError(
				'unsupported_image',
				422,
				'A shipped material image is not in the frozen catalogue at that digest',
			);
		}
		return {
			hash: shipped.hash,
			mime: shipped.mime,
			byteSize: shipped.byteSize,
			sourceKind: 'shipped',
			sourceUri: shipped.uri,
		};
	}
	if (row.objectKey === null) {
		throw new FormLibraryInputError(
			'image_unavailable',
			422,
			'The source item image has no stored object',
		);
	}
	const staging = libraryImageKey(input.ownerId, input.itemId, row.hash, input.namespace);
	try {
		await recordStaging(input.pool, input.ownerId, staging);
		await copyVerifiedImage({
			store: input.store,
			sourceKey: row.objectKey,
			destinationKey: staging,
			expectedHash: row.hash,
			expectedMime: row.mime,
			expectedSize: row.byteSize,
		});
	} catch (error) {
		await discardStaged(input.pool, input.store, input.ownerId, [staging]);
		throw error instanceof FormLibraryInputError
			? error
			: new FormLibraryInputError(
					'image_unavailable',
					422,
					'A source image could not be copied into the library',
				);
	}
	return {
		hash: row.hash,
		mime: row.mime,
		byteSize: row.byteSize,
		sourceKind: 'object',
		sourceObjectKey: row.objectKey,
		stagingKey: staging,
	};
}
