/**
 * The library payloads the editor and the API share.
 *
 * Each kind owns its own payload, strict reader and canonical writer. This
 * module is the one place that dispatches on `kind`, so a caller that receives
 * bytes of unknown kind reads them through the same admission the writer used
 * and never needs to guess.
 */
import {
	type FormLibraryIssue,
	type FormLibraryItemSummary,
	type FormLibraryPayload,
	readFormLibraryBytes,
	readFormLibraryPayload,
} from './form-library';
import {
	type GroupLibraryIssue,
	type GroupLibraryItemSummary,
	type GroupLibraryPayload,
	readGroupLibraryBytes,
	readGroupLibraryPayload,
} from './group-library';
import {
	type MaterialLibraryIssue,
	type MaterialLibraryItemSummary,
	type MaterialLibraryPayload,
	readMaterialLibraryBytes,
	readMaterialLibraryPayload,
} from './material-library';
import {
	type ObjectDefinitionLibraryIssue,
	type ObjectDefinitionLibraryItemSummary,
	type ObjectDefinitionLibraryPayload,
	readObjectDefinitionLibraryBytes,
	readObjectDefinitionLibraryPayload,
} from './object-definition-library';

export {
	canonicalFormLibraryBytes,
	canonicalFormLibraryPayload,
	canonicalFormSource,
	FORM_LIBRARY_MAX_CANONICAL_BYTES,
	FORM_LIBRARY_MAX_ITEMS,
	FORM_LIBRARY_NAME_MAX_LENGTH,
	FORM_LIBRARY_PAYLOAD_FORMAT_VERSION,
	formLibraryContentId,
	formLibraryPayloadFromEntity,
	readFormLibraryBytes,
	readFormLibraryPayload,
} from './form-library';

export type {
	FormLibraryIssue,
	FormLibraryItemSummary,
	FormLibraryKind,
	FormLibraryPayload,
	FormLibraryReadResult,
} from './form-library';

export {
	canonicalMaterialLibraryBytes,
	canonicalMaterialLibraryJson,
	canonicalMaterialLibraryPayload,
	MATERIAL_LIBRARY_MAX_CANONICAL_BYTES,
	MATERIAL_LIBRARY_MAX_IMAGES,
	MATERIAL_LIBRARY_MAX_THUMBNAIL_BYTES,
	MATERIAL_LIBRARY_MAX_THUMBNAIL_EDGE,
	MATERIAL_LIBRARY_NAME_MAX_LENGTH,
	MATERIAL_LIBRARY_PAYLOAD_FORMAT_VERSION,
	materialLibraryContentId,
	materialLibraryImageBindings,
	materialLibraryImageDigests,
	materialLibraryRecipeHash,
	readMaterialLibraryBytes,
	readMaterialLibraryPayload,
} from './material-library';

export type {
	MaterialLibraryBytesResult,
	MaterialLibraryImageBinding,
	MaterialLibraryIssue,
	MaterialLibraryItemSummary,
	MaterialLibraryKind,
	MaterialLibraryPayload,
	MaterialLibraryReadResult,
	MaterialLibraryTransfer,
	MaterialLibraryTransferImage,
} from './material-library';

export {
	LIBRARY_OPTICAL_DEFAULTS,
	composeFinishLibraryRecipe,
	finishLibraryDraftFromScene,
	flattenFinishForLibrary,
	opticalEditChanged,
	opticalEditFromRecipe,
} from './material-composition';

export type {
	FinishLibraryCapture,
	FinishLibraryDraft,
	FinishLibraryDraftResult,
	FinishRecipeComposition,
	LibraryOpticalEdit,
} from './material-composition';

export {
	materialLibraryRecipeImages,
	materialLibraryRecipeSubset,
	readEditedMaterialLibraryPayload,
	readMaterialLibraryImageManifest,
} from './material-edit';

export type {
	MaterialLibraryEdit,
	MaterialLibraryEditedPayload,
	MaterialLibraryImageDependency,
} from './material-edit';

export {
	canonicalObjectDefinitionLibraryBytes,
	canonicalObjectDefinitionLibraryPayload,
	OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES,
	OBJECT_DEFINITION_LIBRARY_MAX_ITEMS,
	OBJECT_DEFINITION_LIBRARY_NAME_MAX_LENGTH,
	OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
	objectDefinitionLibraryContentId,
	objectDefinitionLibraryDefinition,
	objectDefinitionLibraryPayloadFromDefinition,
	readObjectDefinitionLibraryBytes,
	readObjectDefinitionLibraryPayload,
} from './object-definition-library';

export type {
	ObjectDefinitionLibraryBytesResult,
	ObjectDefinitionLibraryIssue,
	ObjectDefinitionLibraryItemSummary,
	ObjectDefinitionLibraryKind,
	ObjectDefinitionLibraryPayload,
	ObjectDefinitionLibraryReadResult,
} from './object-definition-library';

export {
	canonicalGroupLibraryBytes,
	canonicalGroupLibraryJson,
	canonicalGroupLibraryPayload,
	GROUP_LIBRARY_MAX_CANONICAL_BYTES,
	GROUP_LIBRARY_MAX_ITEMS,
	GROUP_LIBRARY_MAX_MEMBERS,
	GROUP_LIBRARY_MIN_MEMBERS,
	GROUP_LIBRARY_NAME_MAX_LENGTH,
	GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION,
	groupLibraryContentId,
	groupLibraryPayloadFromTemplate,
	groupLibraryTemplate,
	readGroupLibraryBytes,
	readGroupLibraryPayload,
} from './group-library';

export type {
	GroupLibraryBytesResult,
	GroupLibraryIssue,
	GroupLibraryItemSummary,
	GroupLibraryKind,
	GroupLibraryPayload,
	GroupLibraryReadResult,
} from './group-library';

/** The one canonical byte ceiling shared by every library kind. */
export const LIBRARY_MAX_CANONICAL_BYTES = 256 * 1024;

/** One owner may retain at most 1,000 items across every kind. */
export const LIBRARY_MAX_ITEMS = 1000;

/** The admitted kinds, so a caller never repeats the list. */
export const LIBRARY_ITEM_KINDS = ['form', 'material', 'group', 'object-definition'] as const;

export type LibraryItemKind = (typeof LIBRARY_ITEM_KINDS)[number];

export type LibraryItemPayload =
	| FormLibraryPayload
	| MaterialLibraryPayload
	| GroupLibraryPayload
	| ObjectDefinitionLibraryPayload;

export type LibraryItemSummary =
	| FormLibraryItemSummary
	| MaterialLibraryItemSummary
	| GroupLibraryItemSummary
	| ObjectDefinitionLibraryItemSummary;

export type LibraryItemIssue =
	| FormLibraryIssue
	| MaterialLibraryIssue
	| GroupLibraryIssue
	| ObjectDefinitionLibraryIssue;

export type LibraryItemReadResult =
	| {
			readonly success: true;
			readonly kind: LibraryItemKind;
			readonly payload: LibraryItemPayload;
			readonly canonicalJson: string;
	  }
	| { readonly success: false; readonly issues: readonly LibraryItemIssue[] };

export type LibraryItemBytesResult =
	| {
			readonly success: true;
			readonly kind: LibraryItemKind;
			readonly payload: LibraryItemPayload;
			readonly canonicalJson: string;
			readonly contentId: string;
	  }
	| { readonly success: false; readonly issues: readonly LibraryItemIssue[] };

export function isLibraryItemKind(value: unknown): value is LibraryItemKind {
	return typeof value === 'string' && (LIBRARY_ITEM_KINDS as readonly string[]).includes(value);
}

/** The envelope kind of a candidate payload, or `undefined`. */
export function readLibraryItemKind(input: unknown): unknown {
	return typeof input === 'object' && input !== null && !Array.isArray(input)
		? (input as { kind?: unknown }).kind
		: undefined;
}

/**
 * Read one payload of any admitted kind.
 *
 * The envelope's `kind` selects the reader, and every other value refuses
 * `unsupported_kind`; a caller never falls back to a default kind, so a payload
 * written by another development format is reported rather than misread.
 */
export function readLibraryItemPayload(input: unknown): LibraryItemReadResult {
	switch (readLibraryItemKind(input)) {
		case 'form': {
			const parsed = readFormLibraryPayload(input);
			return parsed.success
				? {
						success: true,
						kind: 'form',
						payload: parsed.payload,
						canonicalJson: parsed.canonicalJson,
					}
				: parsed;
		}
		case 'material': {
			const parsed = readMaterialLibraryPayload(input);
			return parsed.success
				? {
						success: true,
						kind: 'material',
						payload: parsed.payload,
						canonicalJson: parsed.canonicalJson,
					}
				: parsed;
		}
		case 'group': {
			const parsed = readGroupLibraryPayload(input);
			return parsed.success
				? {
						success: true,
						kind: 'group',
						payload: parsed.payload,
						canonicalJson: parsed.canonicalJson,
					}
				: parsed;
		}
		case 'object-definition': {
			const parsed = readObjectDefinitionLibraryPayload(input);
			return parsed.success
				? {
						success: true,
						kind: 'object-definition',
						payload: parsed.payload,
						canonicalJson: parsed.canonicalJson,
					}
				: parsed;
		}
		default:
			return {
				success: false,
				issues: [
					{
						path: '$.kind',
						code: 'unsupported_kind',
						message: `Unsupported library kind: ${String(readLibraryItemKind(input))}`,
					},
				],
			};
	}
}

/**
 * Read and verify the bytes one item's read route returned, whatever its kind.
 *
 * The kind is discovered from the envelope and then re-read by that kind's own
 * byte reader, so the pinned content id and the canonical-byte comparison are
 * the same checks the writer's kind enforces.
 */
export async function readLibraryItemBytes(
	bytes: Uint8Array,
	options: { readonly contentId?: string } = {},
): Promise<LibraryItemBytesResult> {
	if (bytes.byteLength > LIBRARY_MAX_CANONICAL_BYTES) {
		return {
			success: false,
			issues: [
				{
					path: '$',
					code: 'payload_too_large',
					message: `A library item is at most ${LIBRARY_MAX_CANONICAL_BYTES} canonical bytes`,
				},
			],
		};
	}
	let input: unknown;
	try {
		input = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return {
			success: false,
			issues: [{ path: '$', code: 'invalid_json', message: 'The item bytes are not JSON' }],
		};
	}
	switch (readLibraryItemKind(input)) {
		case 'form': {
			const read = await readFormLibraryBytes(bytes, options);
			return read.success
				? {
						success: true,
						kind: 'form',
						payload: read.payload,
						canonicalJson: read.canonicalJson,
						contentId: read.contentId,
					}
				: read;
		}
		case 'material': {
			const read = await readMaterialLibraryBytes(bytes, options);
			return read.success
				? {
						success: true,
						kind: 'material',
						payload: read.payload,
						canonicalJson: read.canonicalJson,
						contentId: read.contentId,
					}
				: read;
		}
		case 'group': {
			const read = await readGroupLibraryBytes(bytes, options);
			return read.success
				? {
						success: true,
						kind: 'group',
						payload: read.payload,
						canonicalJson: read.canonicalJson,
						contentId: read.contentId,
					}
				: read;
		}
		case 'object-definition': {
			const read = await readObjectDefinitionLibraryBytes(bytes, options);
			return read.success
				? {
						success: true,
						kind: 'object-definition',
						payload: read.payload,
						canonicalJson: read.canonicalJson,
						contentId: read.contentId,
					}
				: read;
		}
		default:
			return {
				success: false,
				issues: [
					{
						path: '$.kind',
						code: 'unsupported_kind',
						message: `Unsupported library kind: ${String(readLibraryItemKind(input))}`,
					},
				],
			};
	}
}
