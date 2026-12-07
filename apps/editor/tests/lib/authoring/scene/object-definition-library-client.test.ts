/**
 * T5 assembly reuse — the saved-objects transport.
 *
 * The client is a reader and a writer of bytes, never an interpreter: it asks
 * for the object-definition kind, verifies the bytes against the identity it was
 * listed under, refuses an older development format, and posts the shared
 * codec's canonical payload with its content id. These pin each of those.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	canonicalObjectDefinitionLibraryBytes,
	canonicalObjectDefinitionLibraryPayload,
	objectDefinitionLibraryContentId,
	type ObjectDefinitionLibraryPayload,
} from '@portfolio/project-model/library';

import {
	ObjectDefinitionLibraryClientError,
	createObjectDefinitionLibraryClient,
} from '$lib/authoring/adapters/scene/library/object-definition-client';

const CONTENT_ID = `sha256-${'a'.repeat(64)}`;

function payload(name = 'Saved table'): ObjectDefinitionLibraryPayload {
	return canonicalObjectDefinitionLibraryPayload({
		formatVersion: 4,
		kind: 'object-definition',
		name,
		components: [
			{
				id: 'top',
				name: 'Top',
				position: [0, -0.72, 0],
				rotation: [0, 0, 0],
				leaf: {
					kind: 'form',
					form: {
						generator: {
							kind: 'extrude',
							plane: 'plan',
							outline: [
								{ key: 1, u: -0.6, v: -0.4, smooth: false },
								{ key: 2, u: 0.6, v: -0.4, smooth: false },
								{ key: 3, u: 0.6, v: 0.4, smooth: false },
								{ key: 4, u: -0.6, v: 0.4, smooth: false },
							],
							extent: 0.05,
							holes: []
							},
						scale: [1, 1, 1],
						nextKey: 5,
					},
					materialId: 'wood-walnut',
					castShadow: true,
					receiveShadow: true,
				},
			},
		],
	});
}

function bytesResponse(bytes: Uint8Array, init: ResponseInit = {}): Response {
	return new Response(bytes as unknown as BodyInit, {
		status: 200,
		headers: { 'Content-Type': 'application/json' },
		...init,
	});
}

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
	name: 'Saved table',
	kind: 'object-definition',
	formatVersion: 4,
	contentId: CONTENT_ID,
	createdAt: '2026-12-05T12:00:00.000Z',
};

describe('saved-objects client', () => {
	it('asks for the object-definition kind and reads only those summaries', async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse({ items: [summary, { ...summary, id: 'other', kind: 'group' }] }),
		);
		const client = createObjectDefinitionLibraryClient({
			apiOrigin: 'https://api.example.test/',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const items = await client.list();
		expect(String(calls(fetchImpl)[0]?.[0])).toBe(
			'https://api.example.test/library/items?kind=object-definition',
		);
		expect(items).toHaveLength(1);
		expect(items[0]?.id).toBe(summary.id);
	});

	it('returns the strict payload when the bytes match the listed identity', async () => {
		const body = payload();
		const contentId = await objectDefinitionLibraryContentId(body);
		const fetchImpl = vi.fn(
			async () =>
				bytesResponse(canonicalObjectDefinitionLibraryBytes(body), {
					headers: {
						'Content-Type': 'application/json',
						ETag: `"${contentId}"`,
						'x-library-format-version': '3',
					},
				}),
		);
		const client = createObjectDefinitionLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const read = await client.read({ ...summary, contentId });
		expect(read.contentId).toBe(contentId);
		expect(read.payload.name).toBe('Saved table');
		expect(read.payload.components.map((component) => component.id)).toEqual(['top']);
	});

	it('refuses bytes whose identity differs from the listed one', async () => {
		const fetchImpl = vi.fn(
			async () =>
				bytesResponse(canonicalObjectDefinitionLibraryBytes(payload()), {
					headers: { ETag: `"sha256-${'d'.repeat(64)}"`, 'x-library-format-version': '3' },
				}),
		);
		const client = createObjectDefinitionLibraryClient({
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
				bytesResponse(canonicalObjectDefinitionLibraryBytes(payload()), {
					headers: { ETag: `"${CONTENT_ID}"`, 'x-library-format-version': '0' },
				}),
		);
		const client = createObjectDefinitionLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await expect(client.read({ ...summary, formatVersion: 0 })).rejects.toMatchObject({
			serverCode: 'unsupported_format_version',
		});
	});

	it('posts the canonical payload with its content id', async () => {
		const body = payload();
		const expected = await objectDefinitionLibraryContentId(body);
		const fetchImpl = vi.fn(async () => jsonResponse({ ...summary, contentId: expected }));
		const client = createObjectDefinitionLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const saved = await client.save(body);
		expect(saved.id).toBe(summary.id);
		const init = calls(fetchImpl)[0]?.[1] as RequestInit;
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toMatchObject({
			contentId: expected,
			payload: { kind: 'object-definition', name: 'Saved table' },
		});
	});

	it('reports an unauthorized list as unauthorized', async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse({ error: { code: 'unauthorized', message: 'Sign in again.' } }, { status: 401 }),
		);
		const client = createObjectDefinitionLibraryClient({
			apiOrigin: 'https://api.example.test',
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await expect(client.list()).rejects.toBeInstanceOf(ObjectDefinitionLibraryClientError);
		await expect(client.list()).rejects.toMatchObject({ code: 'unauthorized' });
	});
});
