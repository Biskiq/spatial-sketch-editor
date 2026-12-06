/**
 * T5 assembly reuse — the `object-definition` kind in owner-scoped My Objects.
 *
 * Real Postgres, no skip guards: an immutable, content-addressed saved assembly
 * belongs to one owner, is never reachable across owners, refuses a canonical
 * mismatch before storing anything, lists beside the other kinds, and stores an
 * older development format without misreading it. The additive migration is
 * proved on a throwaway schema, including an idempotent re-run and the existing
 * form, material and group rows.
 *
 * Format-side strictness is proved in
 * `packages/project-model/tests/object-definition-library.test.ts`.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import test, { after, before } from 'node:test';

import {
	OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
	canonicalObjectDefinitionLibraryBytes,
	canonicalObjectDefinitionLibraryPayload,
	objectDefinitionLibraryContentId
} from '@portfolio/project-model/library';
import { sha256Bytes } from '@portfolio/project-model/package';

import { createApp } from '../dist/app.js';
import { parseObjectDefinitionLibrarySaveBody } from '../dist/form-library/object-definition.js';
import { runMigrations } from '../dist/migrate.js';

import { SESSION_KEY, memoryObjectStore, sessionCookie } from './test-support.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://localhost:5432/biskiq';

let admin;
let pool;
let app;
const owners = new Set();
// The route contract runs in its own schema so it exercises migration 003 even
// when a developer database has an unrelated migration numbered 3 from another
// branch. Nothing here reads or writes the database's own library rows.
const SCHEMA = `t5_${randomUUID().replaceAll('-', '')}`;

const FORM = {
	generator: {
		kind: 'extrude',
		plane: 'plan',
		outline: [
			{ key: 1, u: -0.6, v: -0.4, smooth: false },
			{ key: 2, u: 0.6, v: -0.4, smooth: false },
			{ key: 3, u: 0.6, v: 0.4, smooth: false },
			{ key: 4, u: -0.6, v: 0.4, smooth: false }
		],
		extent: 0.05,
		holes: []
		},
	scale: [1, 1, 1],
	nextKey: 5
};

function part(id, name, x, z) {
	return {
		id,
		name,
		position: [x, -0.72, z],
		rotation: [0, 0, 0],
		leaf: {
			kind: 'form',
			form: FORM,
			materialId: 'wood-walnut',
			castShadow: true,
			receiveShadow: true
		}
	};
}

function payload(overrides = {}) {
	return canonicalObjectDefinitionLibraryPayload({
		formatVersion: OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'object-definition',
		name: 'Saved table',
		components: [part('top', 'Top', 0, 0), part('leg', 'Leg', -0.5, 0.3)],
		...overrides
	});
}

async function newOwner(label) {
	const id = `google:t5-${label}-${randomUUID()}`;
	await pool.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
	owners.add(id);
	return { id, cookie: await sessionCookie(app, id) };
}

async function postItem(cookie, item) {
	const contentId = await objectDefinitionLibraryContentId(item);
	return app.inject({
		method: 'POST',
		url: '/library/items',
		headers: {
			...(cookie === undefined ? {} : { cookie }),
			'content-type': 'application/json'
		},
		payload: { contentId, payload: item }
	});
}

async function listItems(cookie, kind = 'object-definition') {
	const response = await app.inject({
		method: 'GET',
		url: `/library/items?kind=${kind}`,
		headers: { cookie }
	});
	assert.equal(response.statusCode, 200, response.body);
	assert.equal(response.headers['cache-control'], 'private, no-store');
	return response.json().items;
}

before(async () => {
	admin = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 });
	await admin.query(`CREATE SCHEMA ${SCHEMA}`);
	pool = new Pool({
		connectionString: DATABASE_URL,
		connectionTimeoutMillis: 3000,
		options: `-c search_path=${SCHEMA}`
	});
	await pool.query('SELECT 1');
	await runMigrations(pool);
	app = createApp({
		pool,
		sessionKey: SESSION_KEY,
		logger: false,
		objectStore: memoryObjectStore(),
		objectNamespace: 'object-definition-library-test'
	});
	await app.ready();
});

after(async () => {
	for (const owner of owners) {
		await pool.query('DELETE FROM form_library_items WHERE owner_id = $1', [owner]);
	}
	for (const owner of owners) await pool.query('DELETE FROM users WHERE id = $1', [owner]);
	if (app) await app.close();
	else if (pool) await pool.end();
	if (admin) {
		await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
		await admin.end();
	}
});

test('saves one canonical owner item that lists, reads and removes', async () => {
	const owner = await newOwner('owner');
	const item = payload();

	const unauthenticated = await app.inject({
		method: 'GET',
		url: '/library/items?kind=object-definition'
	});
	assert.equal(unauthenticated.statusCode, 401);
	assert.equal((await postItem(undefined, item)).statusCode, 401);
	assert.equal((await listItems(owner.cookie)).length, 0);

	const saved = await postItem(owner.cookie, item);
	assert.equal(saved.statusCode, 201, saved.body);
	const summary = saved.json();
	assert.equal(summary.name, 'Saved table');
	assert.equal(summary.kind, 'object-definition');
	assert.equal(summary.formatVersion, OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION);
	assert.equal(summary.contentId, await objectDefinitionLibraryContentId(item));
	// The whole dependency set is the payload: no recipe hash or thumbnail.
	assert.equal(summary.recipeHash, undefined);
	assert.equal(summary.imageCount, undefined);
	assert.equal(summary.hasThumbnail, undefined);

	const listed = await listItems(owner.cookie);
	assert.equal(listed.length, 1);
	assert.equal(listed[0].id, summary.id);
	assert.equal(listed[0].kind, 'object-definition');

	const secondSession = await sessionCookie(app, owner.id);
	assert.equal((await listItems(secondSession)).length, 1);

	const read = await app.inject({
		method: 'GET',
		url: `/library/items/${summary.id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(read.statusCode, 200, read.body);
	const expected = Buffer.from(canonicalObjectDefinitionLibraryBytes(item));
	assert.equal(Buffer.compare(Buffer.from(read.rawPayload), expected), 0);
	assert.equal(read.headers.etag, `"${summary.contentId}"`);
	assert.equal(read.headers['x-library-format-version'], String(OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION));
	assert.equal(read.headers['x-library-kind'], 'object-definition');

	const stored = await pool.query(
		'SELECT kind, canonical_bytes, content_id FROM form_library_items WHERE id = $1::uuid',
		[summary.id]
	);
	assert.equal(stored.rows[0].kind, 'object-definition');
	assert.equal(Buffer.compare(stored.rows[0].canonical_bytes, expected), 0);

	const removed = await app.inject({
		method: 'DELETE',
		url: `/library/items/${summary.id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(removed.statusCode, 204);
	assert.equal((await listItems(owner.cookie)).length, 0);
});

test('another owner cannot list, read or remove an item', async () => {
	const owner = await newOwner('scope-owner');
	const stranger = await newOwner('scope-stranger');
	const saved = await postItem(owner.cookie, payload({ name: 'Private table' }));
	assert.equal(saved.statusCode, 201, saved.body);
	const id = saved.json().id;

	assert.equal((await listItems(stranger.cookie)).length, 0);
	for (const method of ['GET', 'DELETE']) {
		const response = await app.inject({
			method,
			url: `/library/items/${id}`,
			headers: { cookie: stranger.cookie }
		});
		assert.equal(response.statusCode, 404, `${method} by a stranger must be not found`);
	}
	assert.equal(
		(
			await app.inject({
				method: 'GET',
				url: `/library/items/${id}`,
				headers: { cookie: owner.cookie }
			})
		).statusCode,
		200
	);
});

test('a canonical mismatch, a malformed body or an unsupported version stores nothing', async () => {
	const owner = await newOwner('refusals');
	const valid = payload();

	const mismatch = await app.inject({
		method: 'POST',
		url: '/library/items',
		headers: { cookie: owner.cookie, 'content-type': 'application/json' },
		payload: { contentId: `sha256-${'0'.repeat(64)}`, payload: valid }
	});
	assert.equal(mismatch.statusCode, 400);
	assert.equal(mismatch.json().error.code, 'content_id_mismatch');

	const unknown = await postItem(owner.cookie, { ...valid, extra: true });
	assert.equal(unknown.statusCode, 400);
	assert.equal(unknown.json().error.code, 'invalid_library_item');

	const otherFormat = await postItem(owner.cookie, { ...valid, formatVersion: 2 });
	assert.equal(otherFormat.statusCode, 400);
	assert.equal(otherFormat.json().error.code, 'invalid_library_item');

	const noParts = await postItem(owner.cookie, { ...valid, components: [] });
	assert.equal(noParts.statusCode, 400);
	assert.equal(noParts.json().error.code, 'invalid_library_item');

	const unknownKind = await postItem(owner.cookie, { ...valid, kind: 'group' });
	assert.equal(unknownKind.statusCode, 400);

	assert.equal((await listItems(owner.cookie)).length, 0, 'no refused request stored a row');
});

test('an item stored by a format this build does not read lists, reads and removes', async () => {
	const owner = await newOwner('older-format');
	const bytes = Buffer.from(
		JSON.stringify({ formatVersion: 1, kind: 'object-definition', name: 'Older', components: [] }),
		'utf8'
	);
	const contentId = `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
	const id = randomUUID();
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
		 VALUES ($1::uuid, $2, 'object-definition', 'Older', 1, $3, $4)`,
		[id, owner.id, contentId, bytes]
	);

	const listed = await listItems(owner.cookie);
	assert.equal(listed.find((candidate) => candidate.id === id)?.formatVersion, 1);
	const read = await app.inject({
		method: 'GET',
		url: `/library/items/${id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(read.statusCode, 200);
	assert.equal(read.headers['x-library-format-version'], '1');
	const removed = await app.inject({
		method: 'DELETE',
		url: `/library/items/${id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(removed.statusCode, 204);
});

test('object-definition, form, material and group items list independently and all at once', async () => {
	const owner = await newOwner('mixed');
	const saved = await postItem(owner.cookie, payload({ name: 'Mixed table' }));
	assert.equal(saved.statusCode, 201, saved.body);
	const formBytes = Buffer.from(JSON.stringify({ formatVersion: 1, kind: 'form' }), 'utf8');
	const contentId = `sha256-${createHash('sha256').update(formBytes).digest('hex')}`;
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
		 VALUES ($1::uuid, $2, 'form', 'Mixed form', 1, $3, $4)`,
		[randomUUID(), owner.id, contentId, formBytes]
	);
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes, recipe_hash)
		 VALUES ($1::uuid, $2, 'material', 'Mixed material', 1, $3, $4, $5)`,
		[randomUUID(), owner.id, contentId, formBytes, `sha256-${'c'.repeat(64)}`]
	);
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
		 VALUES ($1::uuid, $2, 'group', 'Mixed group', 2, $3, $4)`,
		[randomUUID(), owner.id, contentId, formBytes]
	);

	assert.equal((await listItems(owner.cookie, 'object-definition')).length, 1);
	assert.equal((await listItems(owner.cookie, 'form')).length, 1);
	assert.equal((await listItems(owner.cookie, 'material')).length, 1);
	assert.equal((await listItems(owner.cookie, 'group')).length, 1);
	const all = await listItems(owner.cookie, 'all');
	assert.deepEqual(
		all.map((item) => item.kind).sort(),
		['form', 'group', 'material', 'object-definition']
	);
	assert.equal(all.find((item) => item.kind === 'material').recipeHash, `sha256-${'c'.repeat(64)}`);
});

test('the migration applies on a baseline, is idempotent and preserves earlier rows', async () => {
	const schema = `t5_${randomUUID().replaceAll('-', '')}`;
	await admin.query(`CREATE SCHEMA ${schema}`);
	const scoped = new Pool({
		connectionString: DATABASE_URL,
		connectionTimeoutMillis: 3000,
		options: `-c search_path=${schema}`
	});
	try {
		await runMigrations(scoped);
		const versions = await scoped.query('SELECT version FROM schema_migrations ORDER BY version');
		const applied = versions.rows.map((row) => row.version);
		assert.equal(applied.filter((version) => version === 1).length, 1);
		assert.equal(applied.filter((version) => version === 2).length, 1);
		assert.equal(applied.filter((version) => version === 3).length, 1);

		const kindDef = await scoped.query(
			`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
			 WHERE conname = 'form_library_items_kind_check'
			   AND conrelid = 'form_library_items'::regclass`
		);
		assert.match(kindDef.rows[0].def, /object-definition/);

		await scoped.query("INSERT INTO users (id) VALUES ('google:t5-migration')");
		const formBytes = Buffer.from('{"formatVersion":1,"kind":"form"}', 'utf8');
		const formId = randomUUID();
		await scoped.query(
			`INSERT INTO form_library_items
				(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
			 VALUES ($1::uuid, 'google:t5-migration', 'form', 'Kept form', 1, $2, $3)`,
			[formId, `sha256-${'d'.repeat(64)}`, formBytes]
		);
		const objectBytes = Buffer.from(canonicalObjectDefinitionLibraryBytes(payload()), 'utf8');
		const objectId = randomUUID();
		await scoped.query(
			`INSERT INTO form_library_items
				(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
			 VALUES ($1::uuid, 'google:t5-migration', 'object-definition', 'Kept object', 1, $2, $3)`,
			[objectId, `sha256-${'a'.repeat(64)}`, objectBytes]
		);

		await runMigrations(scoped);
		const reapplied = await scoped.query('SELECT version FROM schema_migrations ORDER BY version');
		assert.deepEqual(reapplied.rows.map((row) => row.version), applied);
		const rows = await scoped.query(
			`SELECT id::text AS id, kind, name FROM form_library_items ORDER BY name`
		);
		assert.deepEqual(
			rows.rows.map((row) => [row.id, row.kind, row.name]),
			[
				[formId, 'form', 'Kept form'],
				[objectId, 'object-definition', 'Kept object']
			]
		);

		// An object item carries no material-only field.
		await assert.rejects(
			scoped.query(
				`INSERT INTO form_library_items
					(id, owner_id, kind, name, format_version, content_id, canonical_bytes, recipe_hash)
				 VALUES ($1::uuid, 'google:t5-migration', 'object-definition', 'Bad object', 1, $2, $3, $4)`,
				[randomUUID(), `sha256-${'9'.repeat(64)}`, objectBytes, `sha256-${'8'.repeat(64)}`]
			),
			{ code: '23514' }
		);

		// A parametric/repeat object-definition payload (format 3) round-trips through canonical validation.
		const parametric = {
			...payload(),
			parameters: [{ id: 'p-1', name: 'Width', type: 'length', value: 1.5, min: 0.4, max: 3 }],
			bindings: [
				{
					id: 'b-1',
					target: { scope: 'component', componentId: 'top', family: 'form', port: 'size-x' },
					expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-1', coefficient: 1 }] },
				},
			],
		};
		const paramBytes = Buffer.from(canonicalObjectDefinitionLibraryBytes(parametric), 'utf8');
		const paramContentId = await sha256Bytes(paramBytes);
		const parsedParam = parseObjectDefinitionLibrarySaveBody({ contentId: paramContentId, payload: parametric });
		assert.equal(parsedParam.payload.parameters?.length, 1);
		assert.equal(parsedParam.payload.bindings?.length, 1);
	} finally {
		await scoped.end();
		await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
	}
});
