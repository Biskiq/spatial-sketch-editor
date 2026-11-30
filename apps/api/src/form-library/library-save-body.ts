/**
 * The Save as new body whose source is one of the owner's own saved items.
 *
 * The project-source body stays exactly as it was; this reader only accepts the
 * library source, so an item cannot name a project and a project cannot name an
 * item in the same request.
 */
import {
	type MaterialLibraryPayload,
	readMaterialLibraryPayload,
} from '@portfolio/project-model/library';
import { FormLibraryInputError, OPERATION_ID_PATTERN, SHA256_IDENTITY, isRecord } from './shared';

/**
 * A Save as new seeded by one of the owner's own saved items.
 *
 * The edit is already the complete payload: the route re-reads the source
 * item's canonical recipe, proves the new image closure is a subset of it and
 * copies that closure into the new item's own bytes. No project is named and
 * no project row is touched.
 */
export type MaterialLibraryLibrarySaveBody = {
	readonly contentId: string;
	readonly operationId: string;
	readonly payload: MaterialLibraryPayload;
	readonly source: {
		readonly kind: 'library';
		readonly itemId: string;
		readonly contentId: string;
	};
};

/**
 * Read a Save as new body whose source is one of the owner's saved items.
 *
 * The project-source body stays exactly as it was; this reader only accepts the
 * library source, so an item cannot name a project and a project cannot name an
 * item in the same request.
 */
export function parseMaterialLibraryLibrarySaveBody(body: unknown): MaterialLibraryLibrarySaveBody {
	if (!isRecord(body)) {
		throw new FormLibraryInputError(
			'invalid_library_item',
			400,
			'Expected a material library request',
		);
	}
	const allowed = ['contentId', 'operationId', 'payload', 'source'];
	if (
		Object.keys(body).some((key) => !allowed.includes(key)) ||
		Object.keys(body).length !== allowed.length
	) {
		throw new FormLibraryInputError(
			'invalid_library_item',
			400,
			'Expected contentId, operationId, payload and a library source',
		);
	}
	if (typeof body.contentId !== 'string' || !SHA256_IDENTITY.test(body.contentId)) {
		throw new FormLibraryInputError('invalid_library_item', 400, 'Expected a canonical content id');
	}
	if (typeof body.operationId !== 'string' || !OPERATION_ID_PATTERN.test(body.operationId)) {
		throw new FormLibraryInputError('invalid_library_item', 400, 'Expected a bounded operation id');
	}
	if (!isRecord(body.source) || body.source.kind !== 'library') {
		throw new FormLibraryInputError('invalid_library_item', 400, 'Expected a library source');
	}
	if (Object.keys(body.source).length !== 3) {
		throw new FormLibraryInputError(
			'invalid_library_item',
			400,
			'A library source names kind, itemId and contentId only',
		);
	}
	const itemId = body.source.itemId;
	const sourceContentId = body.source.contentId;
	if (
		typeof itemId !== 'string' ||
		!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(itemId)
	) {
		throw new FormLibraryInputError('invalid_library_item', 400, 'Expected a source item id');
	}
	if (typeof sourceContentId !== 'string' || !SHA256_IDENTITY.test(sourceContentId)) {
		throw new FormLibraryInputError('invalid_library_item', 400, 'Expected a source content id');
	}
	const parsed = readMaterialLibraryPayload(body.payload);
	if (!parsed.success) {
		const first = parsed.issues[0];
		const tooLarge = first?.code === 'payload_too_large';
		throw new FormLibraryInputError(
			tooLarge ? 'payload_too_large' : 'invalid_library_item',
			tooLarge ? 413 : 400,
			first?.message ?? 'The material library item is not valid',
		);
	}
	return {
		contentId: body.contentId,
		operationId: body.operationId,
		payload: parsed.payload,
		source: { kind: 'library', itemId, contentId: sourceContentId },
	};
}
