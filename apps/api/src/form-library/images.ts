/**
 * The owner-only image dependency surface of one saved Finish.
 *
 * A saved item's payload names image digests, never local keys. This module is
 * the one reader that turns those digests into an admitted dependency list and,
 * for a private row, the exact verified bytes. Both operations re-read the
 * item's canonical payload and refuse a manifest that is not exactly its
 * recipe's closure, so a malformed row can never widen what a browser may read.
 *
 * Outcomes are deliberately typed:
 *
 * - opaque 404 for a foreign, missing or nameless item or dependency;
 * - 409 for a changed content id or an item whose rows no longer cover its
 *   recipe;
 * - 410 for an admitted private row whose backing bytes are gone;
 * - 503 for a transient object-store failure.
 *
 * Storage keys never leave this module.
 */
import {
	MATERIAL_LIBRARY_MAX_IMAGES,
	type MaterialLibraryImageDependency,
} from '@portfolio/project-model/library';
import {
	materialLibraryImageDigests,
	readMaterialLibraryBytes,
} from '@portfolio/project-model/library';
import { recipeHash, shippedImage } from '@portfolio/project-model/materials';
import { type DatabasePool } from '../database.js';
import { type ObjectStore } from '../object-store.js';
import { queryRows } from '../project-persistence.js';
import {
	FormLibraryInputError,
	FormLibraryNotFoundError,
	type LibraryRow,
	type MaterialImageRow,
	type ReadyImageMime,
	readNullableString,
	readSafeInteger,
	readString,
} from './shared.js';
import { type Readable } from 'node:stream';

type ItemDependencyRow = MaterialImageRow;

function readDependencyRow(row: MaterialImageRow): {
	readonly hash: string;
	readonly mime: ReadyImageMime;
	readonly byteSize: number;
	readonly sourceKind: 'object' | 'shipped';
	readonly objectKey: string | null;
	readonly sourceUri: string | null;
} {
	const sourceKind =
		row.sourceKind === 'object' || row.sourceKind === 'shipped' ? row.sourceKind : null;
	const mime =
		row.mime === 'image/png' || row.mime === 'image/jpeg' || row.mime === 'image/webp'
			? row.mime
			: null;
	if (sourceKind === null || mime === null) {
		throw new Error('Library image row contained an invalid source');
	}
	const byteSize = readSafeInteger(row.byteSize);
	if (byteSize < 1 || byteSize > 25 * 1024 * 1024) {
		throw new Error('Library image row contained an invalid size');
	}
	const objectKey = readNullableString(row.objectKey);
	const sourceUri = readNullableString(row.sourceUri);
	if (
		(sourceKind === 'object' && (objectKey === null || sourceUri !== null)) ||
		(sourceKind === 'shipped' && (objectKey !== null || sourceUri === null))
	) {
		throw new Error('Library image row contained an inconsistent source');
	}
	return { hash: readString(row.hash), mime, byteSize, sourceKind, objectKey, sourceUri };
}

type DependencySet = {
	readonly rows: readonly ReturnType<typeof readDependencyRow>[];
};

/**
 * Read one item's exact dependency closure.
 *
 * The item must be the owner's `material` item at format 1, at exactly the
 * requested content id, with canonical bytes that reparse to the stored recipe
 * hash, and with image rows whose digests are precisely that recipe's closure.
 * Any failure is a typed refusal; nothing downstream re-derives the closure.
 */
async function readItemDependencies(
	db: Pick<DatabasePool, 'query'>,
	ownerId: string,
	itemId: string,
	contentId: string,
): Promise<DependencySet> {
	const items = await queryRows<LibraryRow>(
		db,
		`SELECT kind, format_version AS "formatVersion", content_id AS "contentId",
		 recipe_hash AS "recipeHash", canonical_bytes AS "canonicalBytes"
		 FROM form_library_items
		 WHERE owner_id = $1 AND id = $2::uuid`,
		[ownerId, itemId],
	);
	const item = items[0];
	// A foreign, missing or non-material item is indistinguishable from a missing one.
	if (item === undefined || item.kind !== 'material') throw new FormLibraryNotFoundError();
	if (readSafeInteger(item.formatVersion) !== 1) {
		throw new FormLibraryInputError(
			'unsupported_format_version',
			409,
			'This material was made with an earlier development version and cannot be read',
		);
	}
	if (readString(item.contentId) !== contentId) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			409,
			'The saved material changed since it was listed. Read it again.',
		);
	}
	const parsed = await readMaterialLibraryBytes(new Uint8Array(item.canonicalBytes as Buffer), {
		contentId,
	});
	if (!parsed.success) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			409,
			'The saved material bytes are invalid',
		);
	}
	const revision = await recipeHash(parsed.payload.recipe);
	if (revision !== readString(item.recipeHash)) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			409,
			'The saved material does not match its stored recipe identity',
		);
	}
	const required = materialLibraryImageDigests(parsed.payload.recipe);
	const imageRows = await queryRows<ItemDependencyRow>(
		db,
		`SELECT hash, mime, byte_size AS "byteSize", source_kind AS "sourceKind",
		 object_key AS "objectKey", source_uri AS "sourceUri"
		 FROM material_library_images WHERE item_id = $1::uuid ORDER BY hash ASC`,
		[itemId],
	);
	const rows = imageRows.map(readDependencyRow);
	if (
		rows.length > MATERIAL_LIBRARY_MAX_IMAGES ||
		rows.length !== required.size ||
		rows.some((row) => !required.has(row.hash))
	) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			409,
			'The saved material image dependencies do not cover its recipe',
		);
	}
	return { rows };
}

/** The at-most-five dependency manifest for one saved item. */
export async function readMaterialLibraryImageManifest(
	pool: DatabasePool,
	ownerId: string,
	itemId: string,
	contentId: string,
): Promise<{ readonly images: readonly MaterialLibraryImageDependency[] }> {
	const { rows } = await readItemDependencies(pool, ownerId, itemId, contentId);
	const images: MaterialLibraryImageDependency[] = [];
	for (const row of rows) {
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
					409,
					'A shipped dependency is outside the frozen manifest',
				);
			}
			images.push({
				hash: row.hash,
				mime: row.mime,
				byteSize: row.byteSize,
				source: { kind: 'shipped', uri: shipped.uri },
			});
			continue;
		}
		images.push({
			hash: row.hash,
			mime: row.mime,
			byteSize: row.byteSize,
			source: { kind: 'private' },
		});
	}
	return { images };
}

export type OpenedLibraryImage =
	| {
			readonly kind: 'private';
			readonly body: Readable;
			readonly mime: ReadyImageMime;
			readonly byteSize: number;
	  }
	| { readonly kind: 'shipped'; readonly uri: string };

/**
 * Open one named dependency.
 *
 * A hash the item's own closure does not name is an opaque 404. A private row
 * whose object is gone is 410; an object-store exception is 503. The MIME and
 * length always come from the immutable verified row, never from the object.
 */
export async function openMaterialLibraryImage(input: {
	readonly pool: DatabasePool;
	readonly ownerId: string;
	readonly itemId: string;
	readonly hash: string;
	readonly contentId: string;
	readonly objectStore: ObjectStore | undefined;
}): Promise<OpenedLibraryImage> {
	const { rows } = await readItemDependencies(
		input.pool,
		input.ownerId,
		input.itemId,
		input.contentId,
	);
	const row = rows.find((candidate) => candidate.hash === input.hash);
	if (row === undefined) throw new FormLibraryNotFoundError('Image not found');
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
				409,
				'A shipped dependency is outside the frozen manifest',
			);
		}
		return { kind: 'shipped', uri: shipped.uri };
	}
	if (input.objectStore === undefined) {
		throw new FormLibraryInputError('storage_unavailable', 503, 'Image storage is unavailable');
	}
	if (row.objectKey === null) {
		throw new FormLibraryInputError(
			'content_missing',
			410,
			'This saved material image has no stored bytes',
		);
	}
	let stored: { body: Readable; contentLength: number } | null;
	try {
		stored = await input.objectStore.get(row.objectKey);
	} catch {
		throw new FormLibraryInputError(
			'storage_unavailable',
			503,
			'Image storage is temporarily unavailable',
		);
	}
	if (stored === null) {
		throw new FormLibraryInputError(
			'content_missing',
			410,
			'This saved material image has no stored bytes',
		);
	}
	if (stored.contentLength !== row.byteSize) {
		stored.body.destroy();
		throw new FormLibraryInputError(
			'content_missing',
			410,
			'This saved material image does not match its verified length',
		);
	}
	return { kind: 'private', body: stored.body, mime: row.mime, byteSize: row.byteSize };
}

/** A structural guard the route uses for a parsed `contentId` query value. */
export function isContentId(value: unknown): value is string {
	return typeof value === 'string' && /^sha256-[0-9a-f]{64}$/.test(value);
}
