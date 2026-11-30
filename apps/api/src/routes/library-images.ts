/**
 * The owner-only dependency surface of one saved Finish.
 *
 * The manifest names digests, MIME, lengths and shipped URIs, never a storage
 * key; one named dependency streams the exact verified bytes, or redirects a
 * shipped one to its frozen catalogue URI. A foreign, missing or nameless item
 * is the same opaque 404.
 */
import {
	readMaterialLibraryImageManifest,
	openMaterialLibraryImage,
} from '../form-library/index.js';
import { isContentId } from '../form-library/images.js';
import { type FastifyReply, type FastifyRequest } from 'fastify';
import { errorBody, notFound, sessionUserId, unauthorized } from '../http.js';
import type { RouteDeps } from './deps.js';

export function registerLibraryImageRoutes(
	deps: RouteDeps,
	requireLibrarySession: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
	failure: (reply: FastifyReply, error: unknown, message: string) => unknown,
): void {
	const { app, pool, sessionsEnabled, objectStore, lifecyclePolicy } = deps;

	// The owner-only dependency manifest of one saved Finish. It names digests,
	// MIME, lengths and shipped URIs, never a storage key; a foreign, missing or
	// nameless item is the same opaque 404.
	app.get(
		'/library/items/:itemId/images',
		{ onRequest: requireLibrarySession },
		async (request, reply) => {
			const userId = sessionUserId(request, sessionsEnabled);
			const itemId = (request.params as { itemId?: unknown }).itemId;
			const contentId = (request.query as { contentId?: unknown }).contentId;
			if (!userId) return unauthorized(reply);
			if (!isValidLibraryItemId(itemId)) return notFound(reply);
			if (!isContentId(contentId)) {
				return reply
					.code(400)
					.send(errorBody('invalid_library_item', 'Expected contentId pinning the item revision'));
			}
			try {
				reply.header('Cache-Control', 'private, no-store');
				return await readMaterialLibraryImageManifest(pool, userId, itemId, contentId);
			} catch (error) {
				return failure(reply, error, 'Library image manifest read failed');
			}
		},
	);

	// One named private dependency, streamed with the immutable verified MIME and
	// length. A shipped dependency redirects to its frozen catalogue URI once the
	// manifest proves the exact digest, MIME and size.
	app.get(
		'/library/items/:itemId/images/:hash',
		{
			onRequest: requireLibrarySession,
			handlerTimeout: lifecyclePolicy.handlerTimeoutMs,
		},
		async (request, reply) => {
			const userId = sessionUserId(request, sessionsEnabled);
			const itemId = (request.params as { itemId?: unknown }).itemId;
			const hash = (request.params as { hash?: unknown }).hash;
			const contentId = (request.query as { contentId?: unknown }).contentId;
			if (!userId) return unauthorized(reply);
			if (!isValidLibraryItemId(itemId)) return notFound(reply);
			if (!isContentId(hash) || !isContentId(contentId)) return notFound(reply);
			try {
				const image = await openMaterialLibraryImage({
					pool,
					ownerId: userId,
					itemId,
					hash,
					contentId,
					objectStore,
				});
				if (image.kind === 'shipped') {
					return reply
						.code(302)
						.header('Location', image.uri)
						.header('Cache-Control', 'private, no-store')
						.send();
				}
				return reply
					.header('Content-Type', image.mime)
					.header('Content-Length', String(image.byteSize))
					.header('Cache-Control', 'private, no-store')
					.send(image.body);
			} catch (error) {
				return failure(reply, error, 'Library image read failed');
			}
		},
	);
}

/** One saved item id: the lower-case UUID the library allocates. */
export function isValidLibraryItemId(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
	);
}
