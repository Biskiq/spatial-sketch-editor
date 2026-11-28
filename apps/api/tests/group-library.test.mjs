/**
 * T2 D8e — the `group` kind in owner-scoped My Objects.
 *
 * Real Postgres, **no skip guards**: the contract is an immutable, content-
 * addressed `group` item that belongs to one owner, is never reachable across
 * owners, refuses a canonical mismatch before storing anything, and shares the
 * 256 KiB / 1,000-item bounds with the other kinds. The migration is proved on a
 * throwaway schema so a baseline database, an idempotent re-run and the existing
 * form and material rows are all covered without touching the test database's
 * own rows.
 *
 * Format-side strictness is proved in
 * `packages/project-model/tests/group-library.test.ts`.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import test, { after, before } from 'node:test';

import {
	GROUP_LIBRARY_MAX_CANONICAL_BYTES,
	GROUP_LIBRARY_MAX_ITEMS,
	canonicalGroupLibraryBytes,
	canonicalGroupLibraryPayload,
	groupLibraryContentId
} from '@portfolio/project-model/library';

import { createApp } from '../dist/app.js';
import { runMigrations } from '../dist/migrate.js';

import { SESSION_KEY, memoryObjectStore, sessionCookie } from './test-support.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://localhost:5432/biskiq';

let admin;
let pool;
let app;
const owners = new Set();

const BOX_MEMBER = {
	kind: 'primitive',
	primitive: 'box',
	name: 'Body',
	dimensions: { width: 0.4, height: 0.6, depth: 0.3 },
	materialId: 'plaster-warm',
	castShadow: true,
	receiveShadow: true,
	position: [0, 0.3, 0],
	rotation: [0, 0, 0],
	scale: 1
};

const LIGHT_MEMBER = {
	kind: 'light',
	name: 'Glow',
	light: 'point',
	color: '#ffd9a0',
	intensity: 8,
	castShadow: false,
	position: [0, 0.8, 0],
	rotation: [0, 0, 0]
};

function payload(overrides = {}) {
	return canonicalGroupLibraryPayload({
		formatVersion: 1,
		kind: 'group',
		name: 'Saved sconce',
		members: [BOX_MEMBER, LIGHT_MEMBER],
		...overrides
	});
}

async function newOwner(label) {
	const id = `google:d8e-${label}-${randomUUID()}`;
	await pool.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
	owners.add(id);
	return { id, cookie: await sessionCookie(app, id) };
}

async function postItem(cookie, item) {
	const contentId = await groupLibraryContentId(item);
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

async function listItems(cookie, kind = 'group') {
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
	pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 });
	await pool.query('SELECT 1');
	await runMigrations(pool);
	app = createApp({
		pool,
		sessionKey: SESSION_KEY,
		logger: false,
		objectStore: memoryObjectStore(),
		objectNamespace: 'group-library-test'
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
	if (admin) await admin.end();
});

test('Save stores one canonical owner group item that lists, reads and removes', async () => {
	const owner = await newOwner('owner');
	const item = payload();

	const unauthenticated = await app.inject({ method: 'GET', url: '/library/items?kind=group' });
	assert.equal(unauthenticated.statusCode, 401);
	assert.equal((await postItem(undefined, item)).statusCode, 401);
	assert.equal((await listItems(owner.cookie)).length, 0);

	const saved = await postItem(owner.cookie, item);
	assert.equal(saved.statusCode, 201, saved.body);
	const summary = saved.json();
	assert.equal(summary.name, 'Saved sconce');
	assert.equal(summary.kind, 'group');
	assert.equal(summary.formatVersion, 1);
	assert.equal(summary.contentId, await groupLibraryContentId(item));
	// A group has no image dependencies, receipt or thumbnail, so its summary is
	// the envelope and the client derives member counts after GET.
	assert.equal(summary.recipeHash, undefined);
	assert.equal(summary.imageCount, undefined);
	assert.equal(summary.hasThumbnail, undefined);

	const listed = await listItems(owner.cookie);
	assert.equal(listed.length, 1);
	assert.equal(listed[0].id, summary.id);
	assert.equal(listed[0].kind, 'group');
	assert.equal(listed[0].contentId, summary.contentId);

	// A new signed-in session lists the same owner item: the library is owner
	// data, not a process or cookie cache.
	const secondSession = await sessionCookie(app, owner.id);
	const relisted = await listItems(secondSession);
	assert.equal(relisted.length, 1);
	assert.equal(relisted[0].id, summary.id);

	const read = await app.inject({
		method: 'GET',
		url: `/library/items/${summary.id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(read.statusCode, 200, read.body);
	const expected = Buffer.from(canonicalGroupLibraryBytes(item));
	assert.equal(Buffer.compare(Buffer.from(read.rawPayload), expected), 0);
	assert.equal(read.headers['content-type'], 'application/json; charset=utf-8');
	assert.equal(read.headers.etag, `"${summary.contentId}"`);
	assert.equal(read.headers['x-library-format-version'], '1');
	assert.equal(read.headers['x-library-kind'], 'group');
	assert.equal(read.headers['cache-control'], 'private, no-store');

	const stored = await pool.query(
		'SELECT kind, canonical_bytes, content_id, format_version FROM form_library_items WHERE id = $1::uuid',
		[summary.id]
	);
	assert.equal(stored.rows[0].kind, 'group');
	assert.equal(Buffer.compare(stored.rows[0].canonical_bytes, expected), 0);
	assert.equal(stored.rows[0].content_id, summary.contentId);
	assert.equal(stored.rows[0].format_version, 1);

	const removed = await app.inject({
		method: 'DELETE',
		url: `/library/items/${summary.id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(removed.statusCode, 204);
	assert.equal((await listItems(owner.cookie)).length, 0);
	const gone = await app.inject({
		method: 'GET',
		url: `/library/items/${summary.id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(gone.statusCode, 404);
});

test('another owner cannot list, read or remove a group item, and an unknown id is not found', async () => {
	const owner = await newOwner('scope-owner');
	const stranger = await newOwner('scope-stranger');
	const saved = await postItem(owner.cookie, payload({ name: 'Private sconce' }));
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
	const stillThere = await app.inject({
		method: 'GET',
		url: `/library/items/${id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(stillThere.statusCode, 200);
});

test('a canonical mismatch, a malformed body and an unknown kind store nothing', async () => {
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

	// Equivalent JSON with different whitespace is not the canonical bytes the
	// content id covers, so a client that hashes the pretty spelling is refused.
	const pretty = { ...valid };
	const prettyBytes = Buffer.from(JSON.stringify(pretty, null, 2), 'utf8');
	const prettyId = `sha256-${createHash('sha256').update(prettyBytes).digest('hex')}`;
	const nonCanonical = await app.inject({
		method: 'POST',
		url: '/library/items',
		headers: { cookie: owner.cookie, 'content-type': 'application/json' },
		payload: { contentId: prettyId, payload: pretty }
	});
	assert.equal(nonCanonical.statusCode, 400);
	assert.equal(nonCanonical.json().error.code, 'content_id_mismatch');

	const unknown = await postItem(owner.cookie, { ...valid, extra: true });
	assert.equal(unknown.statusCode, 400);
	assert.equal(unknown.json().error.code, 'invalid_library_item');

	const otherFormat = await postItem(owner.cookie, { ...valid, formatVersion: 2 });
	assert.equal(otherFormat.statusCode, 400);
	assert.equal(otherFormat.json().error.code, 'invalid_library_item');

	const oneMember = await postItem(owner.cookie, { ...valid, members: [BOX_MEMBER] });
	assert.equal(oneMember.statusCode, 400);
	assert.equal(oneMember.json().error.code, 'invalid_library_item');

	const notJson = await app.inject({
		method: 'POST',
		url: '/library/items',
		headers: { cookie: owner.cookie, 'content-type': 'text/plain' },
		payload: '{}'
	});
	assert.equal(notJson.statusCode, 415);

	assert.equal((await listItems(owner.cookie)).length, 0, 'no refused request stored a row');
});

test('a full library refuses a group Save in words and stores nothing', async () => {
	const owner = await newOwner('full');
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
		 SELECT gen_random_uuid(), $1, 'group', 'Bulk ' || value, 1,
			'sha256-' || repeat('a', 64), convert_to('{}', 'UTF8')
		 FROM generate_series(1, $2) AS value`,
		[owner.id, GROUP_LIBRARY_MAX_ITEMS]
	);
	assert.equal((await listItems(owner.cookie)).length, GROUP_LIBRARY_MAX_ITEMS);

	const refused = await postItem(owner.cookie, payload({ name: 'One too many' }));
	assert.equal(refused.statusCode, 409);
	assert.equal(refused.json().error.code, 'library_full');
	assert.match(refused.json().error.message, /Remove an item/i);
	const count = await pool.query(
		'SELECT count(*)::int AS count FROM form_library_items WHERE owner_id = $1',
		[owner.id]
	);
	assert.equal(count.rows[0].count, GROUP_LIBRARY_MAX_ITEMS);
});

test('the stored row refuses more than the 256 KiB canonical ceiling', async () => {
	const owner = await newOwner('too-large');
	const bytes = Buffer.alloc(GROUP_LIBRARY_MAX_CANONICAL_BYTES + 1, 0x20);
	await assert.rejects(
		pool.query(
			`INSERT INTO form_library_items
				(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
			 VALUES ($1::uuid, $2, 'group', 'Oversized', 1, $3, $4)`,
			[randomUUID(), owner.id, `sha256-${'b'.repeat(64)}`, bytes]
		),
		{ code: '23514' }
	);
	assert.equal((await listItems(owner.cookie)).length, 0);
});

test('an item stored by another development format lists, reads and removes', async () => {
	const owner = await newOwner('older-format');
	const bytes = Buffer.from(
		JSON.stringify({ formatVersion: 2, kind: 'group', name: 'Older', members: [] }),
		'utf8'
	);
	const contentId = `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
	const id = randomUUID();
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
		 VALUES ($1::uuid, $2, 'group', 'Older', 2, $3, $4)`,
		[id, owner.id, contentId, bytes]
	);

	const listed = await listItems(owner.cookie);
	const item = listed.find((candidate) => candidate.id === id);
	assert.ok(item);
	assert.equal(item.formatVersion, 2);
	const read = await app.inject({
		method: 'GET',
		url: `/library/items/${id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(read.statusCode, 200);
	assert.equal(read.headers['x-library-format-version'], '2');
	assert.equal(Buffer.compare(Buffer.from(read.rawPayload), bytes), 0);

	const removed = await app.inject({
		method: 'DELETE',
		url: `/library/items/${id}`,
		headers: { cookie: owner.cookie }
	});
	assert.equal(removed.statusCode, 204);
});

test('group, form and material items list independently and all at once', async () => {
	const owner = await newOwner('mixed');
	const group = await postItem(owner.cookie, payload({ name: 'Mixed group' }));
	assert.equal(group.statusCode, 201, group.body);
	const formBytes = Buffer.from(JSON.stringify({ formatVersion: 1, kind: 'form' }), 'utf8');
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
		 VALUES ($1::uuid, $2, 'form', 'Mixed form', 1, $3, $4)`,
		[randomUUID(), owner.id, `sha256-${createHash('sha256').update(formBytes).digest('hex')}`, formBytes]
	);
	await pool.query(
		`INSERT INTO form_library_items
			(id, owner_id, kind, name, format_version, content_id, canonical_bytes, recipe_hash)
		 VALUES ($1::uuid, $2, 'material', 'Mixed material', 1, $3, $4, $5)`,
		[
			randomUUID(),
			owner.id,
			`sha256-${createHash('sha256').update(formBytes).digest('hex')}`,
			formBytes,
			`sha256-${'c'.repeat(64)}`
		]
	);

	assert.equal((await listItems(owner.cookie, 'group')).length, 1);
	assert.equal((await listItems(owner.cookie, 'form')).length, 1);
	assert.equal((await listItems(owner.cookie, 'material')).length, 1);
	const all = await listItems(owner.cookie, 'all');
	assert.equal(all.length, 3);
	assert.deepEqual(all.map((item) => item.kind).sort(), ['form', 'group', 'material']);
	// The material summary keeps its own fields; a group summary never grows them.
	const material = all.find((item) => item.kind === 'material');
	assert.equal(material.recipeHash, `sha256-${'c'.repeat(64)}`);
	assert.equal(material.imageCount, 0);
	const groupItem = all.find((item) => item.kind === 'group');
	assert.equal(groupItem.recipeHash, undefined);
});

test('the group migration applies on a baseline database, is idempotent and preserves form and material rows', async () => {
	const schema = `d8e_${randomUUID().replaceAll('-', '')}`;
	await admin.query(`CREATE SCHEMA ${schema}`);
	const scoped = new Pool({
		connectionString: DATABASE_URL,
		connectionTimeoutMillis: 3000,
		options: `-c search_path=${schema}`
	});
	try {
		// 001 creates the baseline; 002 widens the kind constraints. Both apply.
		await runMigrations(scoped);
		const versions = await scoped.query('SELECT version FROM schema_migrations ORDER BY version');
		const applied = versions.rows.map((row) => row.version);
		// The baseline is version 1 and this slice is version 2; later migrations
		// may follow, so the contract is that both are recorded exactly once and
		// in order, not that nothing else exists.
		assert.equal(applied.filter((version) => version === 1).length, 1);
		assert.equal(applied.filter((version) => version === 2).length, 1);
		assert.deepEqual(applied, [...applied].sort((left, right) => left - right));

		const kindDef = await scoped.query(
			`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
			 WHERE conname = 'form_library_items_kind_check'
			   AND conrelid = 'form_library_items'::regclass`
		);
		assert.match(kindDef.rows[0].def, /group/);

		await scoped.query("INSERT INTO users (id) VALUES ('google:d8e-migration')");
		const formBytes = Buffer.from('{"formatVersion":1,"kind":"form"}', 'utf8');
		const formId = randomUUID();
		const materialId = randomUUID();
		const groupId = randomUUID();
		await scoped.query(
			`INSERT INTO form_library_items
				(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
			 VALUES ($1::uuid, 'google:d8e-migration', 'form', 'Kept form', 1, $2, $3)`,
			[formId, `sha256-${'d'.repeat(64)}`, formBytes]
		);
		await scoped.query(
			`INSERT INTO form_library_items
				(id, owner_id, kind, name, format_version, content_id, canonical_bytes, recipe_hash)
			 VALUES ($1::uuid, 'google:d8e-migration', 'material', 'Kept material', 1, $2, $3, $4)`,
			[materialId, `sha256-${'e'.repeat(64)}`, formBytes, `sha256-${'f'.repeat(64)}`]
		);
		const groupBytes = Buffer.from(canonicalGroupLibraryBytes(payload()), 'utf8');
		await scoped.query(
			`INSERT INTO form_library_items
				(id, owner_id, kind, name, format_version, content_id, canonical_bytes)
			 VALUES ($1::uuid, 'google:d8e-migration', 'group', 'Kept group', 1, $2, $3)`,
			[groupId, `sha256-${'a'.repeat(64)}`, groupBytes]
		);

		// Re-running the runner is a no-op: no version is applied twice and the
		// existing rows are untouched.
		await runMigrations(scoped);
		const reapplied = await scoped.query('SELECT version FROM schema_migrations ORDER BY version');
		assert.deepEqual(
			reapplied.rows.map((row) => row.version),
			applied
		);
		const rows = await scoped.query(
			`SELECT id::text AS id, kind, name, canonical_bytes
			 FROM form_library_items ORDER BY name`
		);
		assert.deepEqual(
			rows.rows.map((row) => [row.id, row.kind, row.name]),
			[
				[formId, 'form', 'Kept form'],
				[groupId, 'group', 'Kept group'],
				[materialId, 'material', 'Kept material']
			]
		);
		const keptGroup = rows.rows.find((row) => row.kind === 'group');
		assert.equal(Buffer.compare(keptGroup.canonical_bytes, groupBytes), 0);

		// The widened constraint still refuses a row that carries a material
		// field under the group kind.
		await assert.rejects(
			scoped.query(
				`INSERT INTO form_library_items
					(id, owner_id, kind, name, format_version, content_id, canonical_bytes, recipe_hash)
				 VALUES ($1::uuid, 'google:d8e-migration', 'group', 'Bad group', 1, $2, $3, $4)`,
				[randomUUID(), `sha256-${'9'.repeat(64)}`, groupBytes, `sha256-${'8'.repeat(64)}`]
			),
			{ code: '23514' }
		);
	} finally {
		await scoped.end();
		await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
	}
});
