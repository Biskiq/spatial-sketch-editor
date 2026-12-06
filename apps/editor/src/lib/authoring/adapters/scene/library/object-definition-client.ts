/**
 * The editor's client for saved assemblies in My Objects.
 *
 * Transport only, exactly like the form and group clients: Save posts the shared
 * codec's canonical payload and content id, and read verifies the received bytes
 * against the content id it asked for before re-parsing them with the same strict
 * codec. An object-definition item has no images, receipt or thumbnail, so there
 * is nothing else to fetch or vendor.
 *
 * It is editor-only and lazily imported by the assembly Card's Save action, the
 * saved-objects section and the Open editable copy intake, so the visitor and
 * public chunks cannot reach it.
 */
import {
	OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
	canonicalObjectDefinitionLibraryBytes,
	objectDefinitionLibraryContentId,
	readObjectDefinitionLibraryBytes,
	type ObjectDefinitionLibraryItemSummary,
	type ObjectDefinitionLibraryPayload,
} from '@portfolio/project-model/library';

export type ObjectDefinitionLibraryClientErrorCode =
	| 'network'
	| 'unauthorized'
	| 'not-found'
	| 'library-full'
	| 'refused'
	| 'invalid-response';

export class ObjectDefinitionLibraryClientError extends Error {
	readonly code: ObjectDefinitionLibraryClientErrorCode;
	readonly status: number | null;
	readonly serverCode: string | null;

	constructor(
		code: ObjectDefinitionLibraryClientErrorCode,
		message: string,
		status: number | null = null,
		serverCode: string | null = null,
	) {
		super(message);
		this.name = 'ObjectDefinitionLibraryClientError';
		this.code = code;
		this.status = status;
		this.serverCode = serverCode;
	}
}

export type ObjectDefinitionLibraryClient = {
	list(signal?: AbortSignal): Promise<ObjectDefinitionLibraryItemSummary[]>;
	/**
	 * Read one item's bytes and verify them against the listed content id.
	 * Returns the strict payload or refuses; an older format number is reported
	 * as `unsupported_format_version`, never misread.
	 */
	read(
		item: Pick<ObjectDefinitionLibraryItemSummary, 'id' | 'contentId' | 'formatVersion'>,
		signal?: AbortSignal,
	): Promise<{ readonly payload: ObjectDefinitionLibraryPayload; readonly contentId: string }>;
	save(payload: ObjectDefinitionLibraryPayload): Promise<ObjectDefinitionLibraryItemSummary>;
	remove(id: string): Promise<void>;
};

type FetchLike = typeof fetch;

function originOf(apiOrigin: string): string {
	return apiOrigin.trim().replace(/\/+$/, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readError(body: unknown, status: number): ObjectDefinitionLibraryClientError {
	const serverCode =
		isRecord(body) && isRecord(body.error) && typeof body.error.code === 'string'
			? body.error.code
			: null;
	const message =
		isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string'
			? body.error.message
			: `My Objects request failed (${status}).`;
	if (status === 401 || status === 403)
		return new ObjectDefinitionLibraryClientError('unauthorized', message, status, serverCode);
	if (status === 404)
		return new ObjectDefinitionLibraryClientError('not-found', message, status, serverCode);
	if (status === 409 && serverCode === 'library_full') {
		return new ObjectDefinitionLibraryClientError('library-full', message, status, serverCode);
	}
	if (status >= 400 && status < 500)
		return new ObjectDefinitionLibraryClientError('refused', message, status, serverCode);
	return new ObjectDefinitionLibraryClientError('network', message, status, serverCode);
}

function invalidResponse(): never {
	throw new ObjectDefinitionLibraryClientError(
		'invalid-response',
		'My Objects returned an unexpected response.',
	);
}

function readSummary(value: unknown): ObjectDefinitionLibraryItemSummary {
	if (
		!isRecord(value) ||
		typeof value.id !== 'string' ||
		typeof value.name !== 'string' ||
		value.kind !== 'object-definition' ||
		typeof value.formatVersion !== 'number' ||
		typeof value.contentId !== 'string' ||
		typeof value.createdAt !== 'string'
	) {
		invalidResponse();
	}
	return {
		id: value.id,
		name: value.name,
		kind: 'object-definition',
		formatVersion: value.formatVersion,
		contentId: value.contentId,
		createdAt: value.createdAt,
	};
}

export function createObjectDefinitionLibraryClient(input: {
	readonly apiOrigin: string;
	readonly fetchImpl?: FetchLike;
}): ObjectDefinitionLibraryClient {
	const base = originOf(input.apiOrigin);
	const request = input.fetchImpl ?? fetch;
	const url = (path: string) => `${base}${path}`;
	const itemUrl = (id: string) => url(`/library/items/${encodeURIComponent(id)}`);

	return {
		async list(signal) {
			const response = await request(url('/library/items?kind=object-definition'), {
				method: 'GET',
				credentials: 'include',
				...(signal === undefined ? {} : { signal }),
			});
			if (!response.ok) throw readError(await response.json().catch(() => null), response.status);
			const body: unknown = await response.json().catch(() => invalidResponse());
			if (!isRecord(body) || !Array.isArray(body.items)) invalidResponse();
			// The route is kind-filtered, but a row of another kind is still not an
			// object item this panel can render.
			return body.items
				.filter((entry) => isRecord(entry) && entry.kind === 'object-definition')
				.map(readSummary);
		},

		async read(item, signal) {
			const response = await request(itemUrl(item.id), {
				method: 'GET',
				credentials: 'include',
				...(signal === undefined ? {} : { signal }),
			});
			if (!response.ok) throw readError(await response.json().catch(() => null), response.status);
			const etag = response.headers.get('etag')?.replace(/^"|"$/g, '') ?? null;
			// The listed identity is the pin. A response that advertises a different
			// identity is not the item the creator chose, even if its bytes parse.
			if (etag !== null && etag !== item.contentId) {
				throw new ObjectDefinitionLibraryClientError(
					'refused',
					'The saved item does not match the identity it was listed under.',
					200,
					'content_id_mismatch',
				);
			}
			const headerFormat = Number(response.headers.get('x-library-format-version'));
			const formatVersion =
				Number.isSafeInteger(headerFormat) && headerFormat > 0 ? headerFormat : item.formatVersion;
			if (formatVersion !== OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION) {
				throw new ObjectDefinitionLibraryClientError(
					'refused',
					`This item was made with a format this build does not read (format ${formatVersion}) and cannot be inserted. Remove it, or keep it for reference.`,
					200,
					'unsupported_format_version',
				);
			}
			const bytes = new Uint8Array(await response.arrayBuffer());
			const parsed = await readObjectDefinitionLibraryBytes(bytes, { contentId: item.contentId });
			if (!parsed.success) {
				const first = parsed.issues[0];
				throw new ObjectDefinitionLibraryClientError(
					'refused',
					first?.message ?? 'The saved item could not be read.',
					200,
					first?.code ?? 'invalid_library_item',
				);
			}
			return { payload: parsed.payload, contentId: parsed.contentId };
		},

		async save(payload) {
			const contentId = await objectDefinitionLibraryContentId(payload);
			const canonical = new TextDecoder().decode(canonicalObjectDefinitionLibraryBytes(payload));
			const response = await request(url('/library/items'), {
				method: 'POST',
				credentials: 'include',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ contentId, payload: JSON.parse(canonical) }),
			});
			if (!response.ok) throw readError(await response.json().catch(() => null), response.status);
			return readSummary(await response.json().catch(() => invalidResponse()));
		},

		async remove(id) {
			const response = await request(itemUrl(id), {
				method: 'DELETE',
				credentials: 'include',
			});
			if (!response.ok) throw readError(await response.json().catch(() => null), response.status);
		},
	};
}
