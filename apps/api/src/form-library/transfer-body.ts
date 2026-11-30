/**
 * The transfer and the Customise… transfer request body.
 *
 * A legacy insert names only the destination, the item revision and the
 * operation; an optional recipe or name carries one Customise… edit. Nothing
 * else is accepted, so a mistyped field is refused rather than ignored.
 */
import { type MaterialLibraryEdit } from '@portfolio/project-model/library';
import {
	FormLibraryInputError,
	OPERATION_ID_PATTERN,
	PROJECT_ID_PATTERN,
	SHA256_IDENTITY,
	isRecord,
} from './shared';

export type MaterialLibraryTransferBody = {
	readonly destinationProjectId: string;
	readonly contentId: string;
	readonly operationId: string;
	/**
	 * A Customise… edit of the item's portable content. Absent for the ordinary
	 * insert, which keeps its historical receipt digest byte-for-byte.
	 */
	readonly edit?: MaterialLibraryEdit;
};

export function parseMaterialLibraryTransferBody(body: unknown): MaterialLibraryTransferBody {
	if (!isRecord(body)) {
		throw new FormLibraryInputError('invalid_transfer', 400, 'Expected a transfer request');
	}
	const allowed = ['destinationProjectId', 'contentId', 'operationId', 'recipe', 'name'];
	const keys = Object.keys(body);
	if (keys.some((key) => !allowed.includes(key))) {
		throw new FormLibraryInputError(
			'invalid_transfer',
			400,
			'Expected destinationProjectId, contentId, operationId and an optional recipe or name',
		);
	}
	const required = ['destinationProjectId', 'contentId', 'operationId'];
	if (required.some((key) => !Object.hasOwn(body, key))) {
		throw new FormLibraryInputError(
			'invalid_transfer',
			400,
			'Expected destinationProjectId, contentId and operationId',
		);
	}
	if (keys.length > allowed.length) {
		throw new FormLibraryInputError('invalid_transfer', 400, 'Expected a bounded transfer request');
	}
	if (
		typeof body.destinationProjectId !== 'string' ||
		!PROJECT_ID_PATTERN.test(body.destinationProjectId)
	) {
		throw new FormLibraryInputError('invalid_transfer', 400, 'Expected a destination project id');
	}
	if (typeof body.contentId !== 'string' || !SHA256_IDENTITY.test(body.contentId)) {
		throw new FormLibraryInputError('invalid_transfer', 400, 'Expected a canonical content id');
	}
	if (typeof body.operationId !== 'string' || !OPERATION_ID_PATTERN.test(body.operationId)) {
		throw new FormLibraryInputError('invalid_transfer', 400, 'Expected a bounded operation id');
	}
	const edit: { name?: string; recipe?: unknown } = {};
	if (Object.hasOwn(body, 'name')) edit.name = body.name as string;
	if (Object.hasOwn(body, 'recipe')) edit.recipe = body.recipe;
	return {
		destinationProjectId: body.destinationProjectId,
		contentId: body.contentId,
		operationId: body.operationId,
		...(Object.keys(edit).length === 0 ? {} : { edit }),
	};
}
