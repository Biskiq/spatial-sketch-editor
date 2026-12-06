/**
 * The `object-definition` library payload (format 1).
 *
 * My Objects stores one reusable assembly's authored definition, never a
 * generated mesh, a placed root, a definition revision identity or a project
 * Finish:
 *
 *  { formatVersion: 1, kind: 'object-definition', name, components }
 *
 * `components` is exactly the Scene object-definition source: 1–128 ordered
 * parts, each with its own opaque ID, rigid local pose and tagged native form
 * with a catalogue Finish. The reader reuses the Scene definition reader, so a
 * nested definition, a component-level lock, an imported model, a project
 * Finish instance or any private-resource dependency refuses rather than being
 * copied incompletely.
 *
 * The payload is content only: inserting re-allocates the root, definition and
 * every part identity, so no copy shares a mutable definition with another and
 * deleting the item cannot break a copy. The content identity is the digest of
 * the canonical bytes an inserter reads back.
 *
 * The module is runtime-safe: it uses the Scene definition reader and the byte
 * digest only, imports no editor, renderer, DOM or API module, and the editor
 * and the API share it.
 */
import type { ObjectComponent, ObjectDefinition } from '../object-definition';
import { addIssue, assertAllowedKeys, isRecord } from '../scene-codec/readers';
import { canonicalFormSource } from './form-library';
import { sha256Bytes } from '../package-sha';
import { ShapeReader } from '../strict-shape';
import { readObjectDefinition } from '../units/validate/object-definition';

/** The one payload format this tree writes and reads. */
export const OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION = 1 as const;

/** A user-chosen library name is bounded so the list stays readable. */
export const OBJECT_DEFINITION_LIBRARY_NAME_MAX_LENGTH = 120;

/** One item's canonical bytes never exceed 256 KiB, like every library kind. */
export const OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES = 256 * 1024;

/** One owner may retain at most 1,000 items across every kind. */
export const OBJECT_DEFINITION_LIBRARY_MAX_ITEMS = 1000;

export type ObjectDefinitionLibraryKind = 'object-definition';

/** The one payload of an `object-definition` library item. */
export type ObjectDefinitionLibraryPayload = {
	readonly formatVersion: typeof OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION;
	readonly kind: ObjectDefinitionLibraryKind;
	readonly name: string;
	readonly components: readonly ObjectComponent[];
};

/** What the owner's list returns; payload bytes stay behind the read route. */
export type ObjectDefinitionLibraryItemSummary = {
	readonly id: string;
	readonly name: string;
	readonly kind: ObjectDefinitionLibraryKind;
	readonly formatVersion: number;
	readonly contentId: string;
	readonly createdAt: string;
};

export type ObjectDefinitionLibraryIssue = {
	readonly path: string;
	readonly code: string;
	readonly message: string;
};

export type ObjectDefinitionLibraryReadResult =
	| {
			readonly success: true;
			readonly payload: ObjectDefinitionLibraryPayload;
			readonly canonicalJson: string;
	  }
	| { readonly success: false; readonly issues: readonly ObjectDefinitionLibraryIssue[] };

export type ObjectDefinitionLibraryBytesResult =
	| {
			readonly success: true;
			readonly payload: ObjectDefinitionLibraryPayload;
			readonly canonicalJson: string;
			readonly contentId: string;
	  }
	| { readonly success: false; readonly issues: readonly ObjectDefinitionLibraryIssue[] };

function issue(path: string, code: string, message: string): ObjectDefinitionLibraryIssue {
	return { path, code, message };
}

/**
 * The one canonical component.
 *
 * Key order is fixed here so the bytes are stable across editor, API and test.
 * Every authored value is stored verbatim: the part ID, name, local pose, the
 * native form's keys and scale, and its catalogue appearance. Nothing is
 * renumbered or re-evaluated.
 */
function canonicalComponent(component: ObjectComponent): ObjectComponent {
	return {
		id: component.id,
		name: component.name,
		position: [component.position[0], component.position[1], component.position[2]],
		rotation: [component.rotation[0], component.rotation[1], component.rotation[2]],
		leaf: {
			kind: 'form',
			form: canonicalFormSource(component.leaf.form),
			materialId: component.leaf.materialId,
			castShadow: component.leaf.castShadow,
			receiveShadow: component.leaf.receiveShadow,
		},
	};
}

/** The one canonical payload object. */
export function canonicalObjectDefinitionLibraryPayload(
	payload: ObjectDefinitionLibraryPayload,
): ObjectDefinitionLibraryPayload {
	return {
		formatVersion: OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'object-definition',
		name: payload.name.trim(),
		components: payload.components.map(canonicalComponent),
	};
}

/** The only canonical byte producer for an `object-definition` library item. */
export function canonicalObjectDefinitionLibraryBytes(
	payload: ObjectDefinitionLibraryPayload,
): Uint8Array {
	return new TextEncoder().encode(
		JSON.stringify(canonicalObjectDefinitionLibraryPayload(payload)),
	);
}

/** The content identity of one canonical payload. */
export async function objectDefinitionLibraryContentId(
	payload: ObjectDefinitionLibraryPayload,
): Promise<string> {
	return sha256Bytes(canonicalObjectDefinitionLibraryBytes(payload));
}

/** The payload of one accepted definition, ready to save. */
export function objectDefinitionLibraryPayloadFromDefinition(
	definition: ObjectDefinition,
	name: string,
): ObjectDefinitionLibraryPayload {
	return canonicalObjectDefinitionLibraryPayload({
		formatVersion: OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'object-definition',
		name,
		components: definition.components,
	});
}

/** The definition a payload carries, so an inserter never re-reads a project. */
export function objectDefinitionLibraryDefinition(
	payload: ObjectDefinitionLibraryPayload,
): ObjectDefinition {
	return { components: payload.components };
}

/**
 * Read one payload strictly.
 *
 * `formatVersion` is checked before shape so an item saved by another
 * development format is reported as unusable rather than misread. The parts are
 * admitted by the one Scene definition reader, so a duplicate ID, an unknown
 * Finish, an unevaluable native form, or any key that would smuggle in a nested
 * definition, private resource or behaviour refuses with that reader's typed
 * issue.
 */
export function readObjectDefinitionLibraryPayload(
	input: unknown,
): ObjectDefinitionLibraryReadResult {
	if (!isRecord(input)) {
		return {
			success: false,
			issues: [
				issue('$', 'invalid_type', 'Expected an object-definition library item object'),
			],
		};
	}
	if (input.formatVersion !== OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION) {
		return {
			success: false,
			issues: [
				issue(
					'$.formatVersion',
					'unsupported_format_version',
					`Unsupported object-definition library formatVersion ${JSON.stringify(input.formatVersion)}; recognized value: ${OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION}`,
				),
			],
		};
	}
	const issues: ObjectDefinitionLibraryIssue[] = [];
	assertAllowedKeys(input, ['formatVersion', 'kind', 'name', 'components'], '$', issues);
	if (input.kind !== 'object-definition') {
		addIssue(
			issues,
			'$.kind',
			'unsupported_kind',
			`Unsupported object-definition library kind: ${String(input.kind)}`,
		);
	}
	let name: string | undefined;
	if (typeof input.name !== 'string') {
		addIssue(issues, '$.name', 'invalid_type', 'An object-definition library item needs a name');
	} else {
		name = input.name.trim();
		if (name.length === 0) {
			addIssue(issues, '$.name', 'empty_name', 'A library item needs a name');
		} else if (name.length > OBJECT_DEFINITION_LIBRARY_NAME_MAX_LENGTH) {
			addIssue(
				issues,
				'$.name',
				'name_too_long',
				`A library item name is at most ${OBJECT_DEFINITION_LIBRARY_NAME_MAX_LENGTH} characters`,
			);
		}
	}
	if (issues.length > 0 || name === undefined) return { success: false, issues };

	const reader = new ShapeReader();
	const definition = readObjectDefinition(reader, { components: input.components }, '$');
	if (definition === null || reader.issues.length > 0) {
		return {
			success: false,
			issues: reader.issues.map((entry) => issue(entry.path, entry.code, entry.message)),
		};
	}
	const payload = canonicalObjectDefinitionLibraryPayload({
		formatVersion: OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'object-definition',
		name,
		components: definition.components,
	});
	const canonicalJson = JSON.stringify(payload);
	if (
		new TextEncoder().encode(canonicalJson).byteLength >
		OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES
	) {
		return {
			success: false,
			issues: [
				issue(
					'$',
					'payload_too_large',
					`A library item is at most ${OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES} canonical bytes`,
				),
			],
		};
	}
	return { success: true, payload, canonicalJson };
}

/**
 * Read and verify the bytes one item's read route returned.
 *
 * The content id is recomputed from the received bytes and compared with the one
 * the caller pinned. A mismatch, malformed JSON, a non-canonical spelling or an
 * unsupported body refuses before anything can be inserted.
 */
export async function readObjectDefinitionLibraryBytes(
	bytes: Uint8Array,
	options: { readonly contentId?: string } = {},
): Promise<ObjectDefinitionLibraryBytesResult> {
	if (bytes.byteLength > OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES) {
		return {
			success: false,
			issues: [
				issue(
					'$',
					'payload_too_large',
					`A library item is at most ${OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES} canonical bytes`,
				),
			],
		};
	}
	const contentId = await sha256Bytes(bytes);
	if (options.contentId !== undefined && options.contentId !== contentId) {
		return {
			success: false,
			issues: [
				issue(
					'$',
					'content_id_mismatch',
					'The item bytes do not match the content id they were read as',
				),
			],
		};
	}
	let input: unknown;
	try {
		input = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return {
			success: false,
			issues: [issue('$', 'invalid_json', 'The item bytes are not JSON')],
		};
	}
	const parsed = readObjectDefinitionLibraryPayload(input);
	if (!parsed.success) return parsed;
	// The content identity covers the canonical bytes, not merely equivalent
	// JSON. A non-canonical spelling has a different hash and must never be
	// admitted under the identity of the canonical payload an inserter writes.
	const canonical = new TextEncoder().encode(parsed.canonicalJson);
	if (
		canonical.byteLength !== bytes.byteLength ||
		canonical.some((value, index) => value !== bytes[index])
	) {
		return {
			success: false,
			issues: [
				issue(
					'$',
					'non_canonical_payload',
					'The item bytes are not the canonical serialization they claim to be',
				),
			],
		};
	}
	return { success: true, payload: parsed.payload, canonicalJson: parsed.canonicalJson, contentId };
}
