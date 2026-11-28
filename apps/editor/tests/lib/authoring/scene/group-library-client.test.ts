/**
 * T2.D8f — the saved-groups transport.
 *
 * The client is a reader and a writer of bytes, never an interpreter: it asks
 * for the group kind, verifies the bytes against the identity it was listed
 * under, refuses an older development format, and posts the codec's canonical
 * payload with its content id. These pin each of those.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	canonicalGroupLibraryBytes,
	canonicalGroupLibraryPayload,
	groupLibraryContentId,
	type GroupLibraryPayload,
} from '@portfolio/project-model/library';

import {
	GroupLibraryClientError,
	createGroupLibraryClient,
} from '$lib/authoring/adapters/scene/library/group-client';

const CONTENT_ID = `sha256-${'a'.repeat(64)}`;

function payload(name = 'Saved arrangement'): GroupLibraryPayload {
	return canonicalGroupLibraryPayload({
		formatVersion: 1,
		kind: 'group',
		name,
		members: [
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Box',
				dimensions: { width: 1, height: 1, depth: 1 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [-0.5, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Box',
				dimensions: { width: 1, height: 1, depth: 1 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [0.5, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
		],
	});
}

/** A response body from canonical bytes (a Uint8Array is not BodyInit here). */
function bytesResponse(bytes: Uint8Array, init: ResponseInit = {}): Response {
	return new Response(bytes as unknown as BodyInit, {
		status: 200,
		headers: { 'Content-Type': 'application/json' },
		...init,
	});
}

/** The recorded (url, init) pairs a fetch mock was called with. */
function calls(fetchImpl: { mock: { calls: unknown[][] } }): [string, RequestInit][] {
	return fetchImpl.mock.calls as [string, RequestInit][];
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { 'Content-Type': 'application/json' },
		...init,
	});
}

const summary = {
	id: '11111111-1111-4111-8111-111111111111',
	name: 'Saved arrangement',
	kind: 'group',
	formatVersion: 1,
	contentId: CONTENT_ID,
	createdAt: '2026-11-28T12:00:00.000Z',
};

describe('saved-groups client', () => {
	it('asks for the group kind and reads only group summaries', async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse({ items: [summary, { ...summary, id: 'other', kind: 'form' }] }),
		);
		const client = createGroupLibraryClient({
			apiOrigin: 'https://api.example.test/',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const items = await client.list();
		expect(String(calls(fetchImpl)[0]?.[0])).toBe(
			'https://api.example.test/library/items?kind=group',
		);
		// A row of another kind is not a group item this client can render.
		expect(items).toHaveLength(1);
		expect(items[0]?.id).toBe(summary.id);
	});

	it('returns the strict payload when the bytes match the listed identity', async () => {
		const body = payload();
		const contentId = await groupLibraryContentId(body);
		const bytes = canonicalGroupLibraryBytes(body);
		const fetchImpl = vi.fn(
			async () =>
				bytesResponse(bytes, {
					headers: {
						'Content-Type': 'application/json',
						ETag: `"${contentId}"`,
						'x-library-format-version': '1',
					},
				}),
		);
		const client = createGroupLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const read = await client.read({ ...summary, contentId });
		expect(read.contentId).toBe(contentId);
		expect(read.payload.name).toBe('Saved arrangement');
		expect(read.payload.members).toHaveLength(2);
	});

	it('refuses bytes whose identity differs from the listed one', async () => {
		const fetchImpl = vi.fn(
			async () =>
				bytesResponse(canonicalGroupLibraryBytes(payload()), {
					headers: { ETag: `"sha256-${'d'.repeat(64)}"`, 'x-library-format-version': '1' },
				}),
		);
		const client = createGroupLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await expect(client.read(summary)).rejects.toMatchObject({
			code: 'refused',
			serverCode: 'content_id_mismatch',
		});
	});

	it('refuses an older development format instead of misreading it', async () => {
		const fetchImpl = vi.fn(
			async () =>
				bytesResponse(canonicalGroupLibraryBytes(payload()), {
					headers: { ETag: `"${CONTENT_ID}"`, 'x-library-format-version': '0' },
				}),
		);
		const client = createGroupLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await expect(client.read({ ...summary, formatVersion: 0 })).rejects.toMatchObject({
			serverCode: 'unsupported_format_version',
		});
	});

	it('posts the canonical payload with its content id', async () => {
		const body = payload();
		const expected = await groupLibraryContentId(body);
		const fetchImpl = vi.fn(async () => jsonResponse({ ...summary, contentId: expected }));
		const client = createGroupLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const saved = await client.save(body);
		expect(saved.id).toBe(summary.id);
		const init = calls(fetchImpl)[0]?.[1] as RequestInit;
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toMatchObject({
			contentId: expected,
			payload: { kind: 'group', name: 'Saved arrangement' },
		});
	});

	it('reports an unauthorized list as unauthorized', async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse({ error: { code: 'unauthorized', message: 'Sign in again.' } }, { status: 401 }),
		);
		const client = createGroupLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await expect(client.list()).rejects.toBeInstanceOf(GroupLibraryClientError);
		await expect(client.list()).rejects.toMatchObject({ code: 'unauthorized' });
	});
});
