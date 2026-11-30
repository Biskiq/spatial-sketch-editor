/**
 * Save as new seeded by one of the owner's own saved items.
 *
 * The source item is authorised by owner and exact content id, its canonical
 * recipe is re-read, and the new payload's image closure is proved to be a
 * subset of it. Copies stage before the metadata transaction, and the
 * transaction rechecks the source revision, the receipt and the quota. A
 * canonical duplicate is a no-op; a distinct name or recipe creates an
 * independent immutable item that owns its own private bytes.
 */
import { expireAbandonedLibraryStaging } from './items.js';
import {
	readRequestDigest,
	readReceipt,
	insertReceipt,
	consumeStagingRows,
	discardStaged,
	reclaimLosingStaged,
} from './shared.js';
import {
	FORM_LIBRARY_MAX_ITEMS,
	type MaterialLibraryItemSummary,
	MATERIAL_LIBRARY_MAX_CANONICAL_BYTES,
	canonicalMaterialLibraryBytes,
	materialLibraryRecipeImages,
	materialLibraryRecipeSubset,
	readMaterialLibraryBytes,
} from '@portfolio/project-model/library';
import { recipeHash } from '@portfolio/project-model/materials';
import { sha256Bytes } from '@portfolio/project-model/package';
import { type DatabasePool } from '../database.js';
import {
	FormLibraryInputError,
	FormLibraryNotFoundError,
	type LibraryRow,
	type MaterialDependencyRow,
	type MaterialImageRow,
	MATERIAL_SUMMARY_COLUMNS,
	materialSummaryOf,
	readMaterialDependencyRow,
	readSafeInteger,
	readString,
	replaySummary,
} from './shared';
import { type ObjectStore } from '../object-store.js';
import { queryRows, withTransaction } from '../project-persistence.js';
import { randomUUID } from 'node:crypto';
import { type PreparedImage, copyLibrarySourceImage, copyVerifiedImage } from './image-copy.js';
import {
	type MaterialLibraryLibrarySaveBody,
	parseMaterialLibraryLibrarySaveBody,
} from './library-save-body.js';

/** One authorised source revision and the exact closure this Save copies. */
type LibrarySaveOrigin = {
	readonly parsed: MaterialLibraryLibrarySaveBody;
	readonly bytes: Uint8Array;
	readonly contentId: string;
	readonly recipeRevision: string;
	readonly digest: string;
	readonly selected: readonly MaterialDependencyRow[];
};

async function readLibrarySaveOrigin(
	pool: DatabasePool,
	objectStore: ObjectStore,
	ownerId: string,
	body: unknown,
): Promise<
	| { readonly kind: 'existing'; readonly summary: MaterialLibraryItemSummary }
	| { readonly kind: 'new'; readonly origin: LibrarySaveOrigin }
> {
	const parsed = parseMaterialLibraryLibrarySaveBody(body);
	const bytes = canonicalMaterialLibraryBytes(parsed.payload);
	if (bytes.byteLength > MATERIAL_LIBRARY_MAX_CANONICAL_BYTES) {
		throw new FormLibraryInputError('payload_too_large', 413, 'The material item is too large');
	}
	const contentId = await sha256Bytes(bytes);
	if (contentId !== parsed.contentId) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			400,
			'The item bytes do not match the content id they were sent as',
		);
	}
	const recipeRevision = await recipeHash(parsed.payload.recipe);
	const sourceRows = await queryRows<LibraryRow>(
		pool,
		`SELECT kind, format_version AS "formatVersion", content_id AS "contentId",
		 recipe_hash AS "recipeHash", canonical_bytes AS "canonicalBytes"
		 FROM form_library_items WHERE owner_id = $1 AND id = $2::uuid`,
		[ownerId, parsed.source.itemId],
	);
	const source = sourceRows[0];
	// A foreign or non-material source is indistinguishable from a missing one.
	if (source === undefined || source.kind !== 'material') throw new FormLibraryNotFoundError();
	if (readSafeInteger(source.formatVersion) !== 1) {
		throw new FormLibraryInputError(
			'unsupported_format_version',
			409,
			'This material was made with an earlier development version and cannot be copied',
		);
	}
	if (readString(source.contentId) !== parsed.source.contentId) {
		throw new FormLibraryInputError(
			'stale_revision',
			409,
			'The saved material changed since it was opened. Open it again.',
		);
	}
	const sourcePayload = await readMaterialLibraryBytes(
		new Uint8Array(source.canonicalBytes as Buffer),
		{ contentId: parsed.source.contentId },
	);
	if (!sourcePayload.success) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			409,
			'The saved material bytes are invalid',
		);
	}
	if ((await recipeHash(sourcePayload.payload.recipe)) !== readString(source.recipeHash)) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			409,
			'The saved material does not match its stored recipe identity',
		);
	}
	const subset = materialLibraryRecipeSubset(parsed.payload.recipe, sourcePayload.payload.recipe);
	if (!subset.ok) {
		throw new FormLibraryInputError(
			'invalid_library_item',
			400,
			subset.issues[0]?.message ?? 'The edited material is outside the saved item',
		);
	}
	const digest = await readRequestDigest({
		kind: 'material-save',
		contentId,
		operationId: parsed.operationId,
		source: {
			kind: 'library',
			itemId: parsed.source.itemId,
			contentId: parsed.source.contentId,
		},
	});

	try {
		await expireAbandonedLibraryStaging(pool, objectStore, ownerId);
	} catch {
		// Cleanup never blocks a Save.
	}

	const replay = await readReceipt(pool, ownerId, 'material-save', parsed.operationId);
	if (replay !== null) {
		if (readString(replay.requestDigest) !== digest) {
			throw new FormLibraryInputError(
				'operation_conflict',
				409,
				'That operation id was already used for a different library save',
			);
		}
		const existing = await queryRows<LibraryRow>(
			pool,
			`SELECT ${MATERIAL_SUMMARY_COLUMNS} FROM form_library_items WHERE owner_id = $1 AND id = $2::uuid`,
			[ownerId, replaySummary(replay).id],
		);
		if (existing[0] === undefined) throw new FormLibraryNotFoundError();
		return { kind: 'existing', summary: materialSummaryOf(existing[0]) };
	}

	// Canonical same-name/same-recipe dedupe: an identical immutable item already
	// exists, so this Save changes nothing.
	const duplicate = await queryRows<LibraryRow>(
		pool,
		`SELECT ${MATERIAL_SUMMARY_COLUMNS} FROM form_library_items
		 WHERE owner_id = $1 AND kind = 'material' AND content_id = $2
		 ORDER BY created_at ASC, id ASC LIMIT 1`,
		[ownerId, contentId],
	);
	if (duplicate[0] !== undefined)
		return { kind: 'existing', summary: materialSummaryOf(duplicate[0]) };

	const imageRows = await queryRows<MaterialImageRow>(
		pool,
		`SELECT hash, mime, byte_size AS "byteSize", source_kind AS "sourceKind",
		 object_key AS "objectKey", source_uri AS "sourceUri"
		 FROM material_library_images WHERE item_id = $1::uuid ORDER BY hash ASC`,
		[parsed.source.itemId],
	);
	const sourceImages = imageRows.map(readMaterialDependencyRow);
	const storedClosure = new Set(materialLibraryRecipeImages(sourcePayload.payload.recipe));
	if (
		storedClosure.size !== sourceImages.length ||
		[...storedClosure].some((hash) => !sourceImages.some((image) => image.hash === hash))
	) {
		throw new FormLibraryInputError(
			'content_id_mismatch',
			409,
			'The saved material image dependencies do not cover its recipe',
		);
	}
	const effectiveClosure = new Set(materialLibraryRecipeImages(parsed.payload.recipe));
	const selected = sourceImages.filter((image) => effectiveClosure.has(image.hash));
	return {
		kind: 'new',
		origin: { parsed, bytes, contentId, recipeRevision, digest, selected },
	};
}

/** Copy the selected source dependencies into the new item's own staged bytes. */
async function prepareLibraryCopy(input: {
	readonly pool: DatabasePool;
	readonly store: ObjectStore;
	readonly ownerId: string;
	readonly namespace: string;
	readonly itemId: string;
	readonly selected: readonly MaterialDependencyRow[];
}): Promise<{
	readonly prepared: PreparedImage[];
	readonly stagedKeys: string[];
}> {
	const { pool, ownerId, selected, itemId } = input;
	const objectStore = input.store;
	const objectNamespace = input.namespace;
	const prepared: PreparedImage[] = [];
	const stagedKeys: string[] = [];
	try {
		for (const row of selected) {
			const image = await copyLibrarySourceImage({
				pool,
				store: objectStore,
				ownerId,
				itemId,
				namespace: objectNamespace,
				row,
			});
			prepared.push(image);
			if (image.sourceKind === 'object') stagedKeys.push(image.stagingKey);
		}
	} catch (error) {
		await discardStaged(pool, objectStore, ownerId, stagedKeys);
		throw error;
	}

	return { prepared, stagedKeys };
}

/** Commit the prepared copies and the new immutable item in one transaction. */
async function commitLibraryCopy(input: {
	readonly pool: DatabasePool;
	readonly store: ObjectStore;
	readonly ownerId: string;
	readonly origin: LibrarySaveOrigin;
	readonly itemId: string;
	readonly prepared: readonly PreparedImage[];
	readonly stagedKeys: readonly string[];
}): Promise<MaterialLibraryItemSummary> {
	const { pool, ownerId, origin, itemId, prepared } = input;
	const objectStore = input.store;
	const stagedKeys = [...input.stagedKeys];
	const { parsed, bytes, contentId, recipeRevision, digest } = origin;
	let summary: MaterialLibraryItemSummary;
	let replayed = false;
	try {
		summary = await withTransaction(pool, async (client) => {
			await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
				`material-save:${ownerId}:${parsed.operationId}`,
			]);
			const committed = await readReceipt(client, ownerId, 'material-save', parsed.operationId);
			if (committed !== null) {
				if (readString(committed.requestDigest) !== digest) {
					throw new FormLibraryInputError(
						'operation_conflict',
						409,
						'That operation id was already used for a different library save',
					);
				}
				const existing = await queryRows<LibraryRow>(
					client,
					`SELECT ${MATERIAL_SUMMARY_COLUMNS} FROM form_library_items WHERE owner_id = $1 AND id = $2::uuid`,
					[ownerId, replaySummary(committed).id],
				);
				if (existing[0] === undefined) throw new FormLibraryNotFoundError();
				replayed = true;
				return materialSummaryOf(existing[0]);
			}
			// The source must still be the owner's item at the exact revision: a
			// concurrent Remove or a changed item cannot seed a copy.
			const stillThere = await queryRows<LibraryRow>(
				client,
				`SELECT content_id AS "contentId" FROM form_library_items
				 WHERE owner_id = $1 AND id = $2::uuid AND kind = 'material' FOR SHARE`,
				[ownerId, parsed.source.itemId],
			);
			if (
				stillThere[0] === undefined ||
				readString(stillThere[0].contentId) !== parsed.source.contentId
			) {
				throw new FormLibraryNotFoundError('The source item was removed during the save');
			}
			await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [
				ownerId,
			]);
			await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [ownerId]);
			const counted = await client.query<{ count: string }>(
				'SELECT count(*)::text AS count FROM form_library_items WHERE owner_id = $1',
				[ownerId],
			);
			if (Number(counted.rows[0]?.count ?? 0) >= FORM_LIBRARY_MAX_ITEMS) {
				throw new FormLibraryInputError(
					'library_full',
					409,
					`My Objects holds at most ${FORM_LIBRARY_MAX_ITEMS} items. Remove an item to save another.`,
				);
			}
			if (stagedKeys.length > 0) {
				const claimed = await consumeStagingRows(client, ownerId, stagedKeys);
				if (claimed.length !== stagedKeys.length) {
					throw new FormLibraryInputError(
						'stale_revision',
						409,
						'A staged library image expired before commit; retry saving the material.',
					);
				}
			}
			const inserted = await client.query<LibraryRow>(
				`INSERT INTO form_library_items
					(id, owner_id, kind, name, format_version, content_id, canonical_bytes, recipe_hash)
				 VALUES ($1::uuid, $2, 'material', $3, 1, $4, $5, $6)
				 RETURNING ${MATERIAL_SUMMARY_COLUMNS}`,
				[itemId, ownerId, parsed.payload.name, contentId, Buffer.from(bytes), recipeRevision],
			);
			const row = inserted.rows[0];
			if (row === undefined) throw new Error('The material library item was not stored');
			for (const image of prepared) {
				await client.query(
					`INSERT INTO material_library_images
						(item_id, hash, mime, byte_size, source_kind, object_key, source_uri)
					 VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)`,
					[
						itemId,
						image.hash,
						image.mime,
						image.byteSize,
						image.sourceKind,
						image.sourceKind === 'object' ? image.stagingKey : null,
						image.sourceKind === 'shipped' ? image.sourceUri : null,
					],
				);
			}
			const stored = { ...materialSummaryOf(row), imageCount: prepared.length };
			await insertReceipt(client, {
				ownerId,
				kind: 'material-save',
				operationId: parsed.operationId,
				digest,
				destinationSavedBase: null,
				response: stored,
			});
			return stored;
		});
	} catch (error) {
		await discardStaged(pool, objectStore, ownerId, stagedKeys);
		throw error;
	}
	if (replayed) {
		await reclaimLosingStaged(pool, objectStore, ownerId, stagedKeys);
	}
	return summary;
}

/** Save as new from one of the owner's own items. */
export async function saveMaterialLibraryItemFromLibrary(
	pool: DatabasePool,
	ownerId: string,
	body: unknown,
	objectStore: ObjectStore,
	objectNamespace: string,
): Promise<MaterialLibraryItemSummary> {
	const read = await readLibrarySaveOrigin(pool, objectStore, ownerId, body);
	if (read.kind === 'existing') return read.summary;
	const itemId = randomUUID();
	const { prepared, stagedKeys } = await prepareLibraryCopy({
		pool,
		store: objectStore,
		ownerId,
		namespace: objectNamespace,
		itemId,
		selected: read.origin.selected,
	});
	return commitLibraryCopy({
		pool,
		store: objectStore,
		ownerId,
		origin: read.origin,
		itemId,
		prepared,
		stagedKeys,
	});
}
