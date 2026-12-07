/**
 * The `group` library payload (format 1).
 *
 * My Objects stores one reusable group template's authored source, never a
 * generated mesh, a captured entity id or a project Finish:
 *
 *  { formatVersion: 2, kind: 'group', name, members }
 *
 * The body is exactly the D8b `GroupTemplate`, so this module is a thin wrapper:
 * `readGroupTemplate` admits and normalizes the members, and `sortedKeys` gives
 * the one canonical byte spelling. The content identity is the digest of those
 * exact bytes, so an inserter reads back the identity it pinned.
 *
 * A group has no image dependencies, staging, receipt, transfer route or
 * thumbnail: everything it needs travels in the payload, and a member's model
 * asset is a shipped pin the destination resolves by id.
 *
 * The module is runtime-safe: it uses the template codec and the byte digest
 * only, imports no editor, renderer, DOM or API module, and the editor and the
 * API share it.
 */
import { sha256Bytes } from '../package-sha';
import {
	canonicalGroupTemplate,
	GROUP_TEMPLATE_MAX_MEMBERS,
	GROUP_TEMPLATE_MIN_MEMBERS,
	GROUP_TEMPLATE_NAME_MAX_LENGTH,
	readGroupTemplate,
	sortedKeys,
	type GroupTemplate,
	type GroupTemplateIssue,
	type GroupTemplateMember,
} from '../scene-planning/group-template';
import { addIssue, assertAllowedKeys, isRecord } from '../scene-codec/readers';

/** The one payload format this tree writes and reads for group items. */
export const GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION = 3 as const;

/** A user-chosen library name is bounded so the list stays readable. */
export const GROUP_LIBRARY_NAME_MAX_LENGTH = GROUP_TEMPLATE_NAME_MAX_LENGTH;

/** One item's canonical bytes never exceed 256 KiB, like a form item. */
export const GROUP_LIBRARY_MAX_CANONICAL_BYTES = 256 * 1024;

/** One owner may retain at most 1,000 items across every kind. */
export const GROUP_LIBRARY_MAX_ITEMS = 1000;

/** A group item carries the template's own member bound. */
export const GROUP_LIBRARY_MIN_MEMBERS = GROUP_TEMPLATE_MIN_MEMBERS;
export const GROUP_LIBRARY_MAX_MEMBERS = GROUP_TEMPLATE_MAX_MEMBERS;

export type GroupLibraryKind = 'group';

/** The one payload of a `group` library item: the template plus its envelope. */
export type GroupLibraryPayload = {
	readonly formatVersion: typeof GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION;
	readonly kind: GroupLibraryKind;
	readonly name: string;
	readonly members: readonly GroupTemplateMember[];
};

/** What the owner's list returns; payload bytes stay behind the read route. */
export type GroupLibraryItemSummary = {
	readonly id: string;
	readonly name: string;
	readonly kind: GroupLibraryKind;
	readonly formatVersion: number;
	readonly contentId: string;
	readonly createdAt: string;
};

export type GroupLibraryIssue = {
	readonly path: string;
	readonly code: string;
	readonly message: string;
};

export type GroupLibraryReadResult =
	| {
			readonly success: true;
			readonly payload: GroupLibraryPayload;
			readonly canonicalJson: string;
	  }
	| { readonly success: false; readonly issues: readonly GroupLibraryIssue[] };

export type GroupLibraryBytesResult =
	| {
			readonly success: true;
			readonly payload: GroupLibraryPayload;
			readonly canonicalJson: string;
			readonly contentId: string;
	  }
	| { readonly success: false; readonly issues: readonly GroupLibraryIssue[] };

function issue(path: string, code: string, message: string): GroupLibraryIssue {
	return { path, code, message };
}

/**
 * The one canonical payload object.
 *
 * The name is trimmed and every member is projected through the template
 * writer, which drops a captured id or project Finish and preserves authored
 * member order. Nothing is renumbered or re-evaluated.
 */
export function canonicalGroupLibraryPayload(payload: GroupLibraryPayload): GroupLibraryPayload {
	const template = canonicalGroupTemplate({ name: payload.name, members: payload.members });
	return {
		formatVersion: GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'group',
		name: template.name,
		members: template.members,
	};
}

/** Deterministic canonical JSON for a group payload, reusing the template order. */
export function canonicalGroupLibraryJson(payload: GroupLibraryPayload): string {
	return JSON.stringify(sortedKeys(canonicalGroupLibraryPayload(payload)));
}

/** The only canonical byte producer for a `group` library item. */
export function canonicalGroupLibraryBytes(payload: GroupLibraryPayload): Uint8Array {
	return new TextEncoder().encode(canonicalGroupLibraryJson(payload));
}

/** The content identity of one canonical payload. */
export async function groupLibraryContentId(payload: GroupLibraryPayload): Promise<string> {
	return sha256Bytes(canonicalGroupLibraryBytes(payload));
}

/** The payload of one accepted template, ready to save. */
export function groupLibraryPayloadFromTemplate(template: GroupTemplate): GroupLibraryPayload {
	return canonicalGroupLibraryPayload({
		formatVersion: GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'group',
		name: template.name,
		members: template.members,
	});
}

/** The template a payload carries, so an inserter never re-reads the envelope. */
export function groupLibraryTemplate(payload: GroupLibraryPayload): GroupTemplate {
	return { name: payload.name, members: payload.members };
}

/**
 * Read one payload strictly.
 *
 * `formatVersion` is checked before shape so an item saved by another
 * development format is reported as unusable rather than misread. The members
 * are admitted by the one template reader, so an Artwork member, a plane, a
 * non-upright body or an unpinned model refuses with that codec's typed issue.
 */
export function readGroupLibraryPayload(input: unknown): GroupLibraryReadResult {
	if (!isRecord(input)) {
		return {
			success: false,
			issues: [issue('$', 'invalid_type', 'Expected a group library item object')],
		};
	}
	if (input.formatVersion !== GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION) {
		return {
			success: false,
			issues: [
				issue(
					'$.formatVersion',
					'unsupported_format_version',
					`Unsupported group library formatVersion ${JSON.stringify(input.formatVersion)}; recognized value: ${GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION}`,
				),
			],
		};
	}
	const issues: GroupTemplateIssue[] = [];
	assertAllowedKeys(input, ['formatVersion', 'kind', 'name', 'members'], '$', issues);
	if (input.kind !== 'group') {
		addIssue(
			issues,
			'$.kind',
			'unsupported_kind',
			`Unsupported group library kind: ${String(input.kind)}`,
		);
	}
	let name: string | undefined;
	if (typeof input.name !== 'string') {
		addIssue(issues, '$.name', 'invalid_type', 'A group library item needs a name');
	} else {
		name = input.name.trim();
		if (name.length === 0) {
			addIssue(issues, '$.name', 'empty_name', 'A library item needs a name');
		} else if (name.length > GROUP_LIBRARY_NAME_MAX_LENGTH) {
			addIssue(
				issues,
				'$.name',
				'name_too_long',
				`A library item name is at most ${GROUP_LIBRARY_NAME_MAX_LENGTH} characters`,
			);
		}
	}
	if (issues.length > 0 || name === undefined) return { success: false, issues };
	const template = readGroupTemplate({ name, members: input.members });
	if (!template.success) return { success: false, issues: template.issues };
	const payload = canonicalGroupLibraryPayload({
		formatVersion: GROUP_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'group',
		name,
		members: template.template.members,
	});
	const canonicalJson = canonicalGroupLibraryJson(payload);
	if (new TextEncoder().encode(canonicalJson).byteLength > GROUP_LIBRARY_MAX_CANONICAL_BYTES) {
		return {
			success: false,
			issues: [
				issue(
					'$',
					'payload_too_large',
					`A library item is at most ${GROUP_LIBRARY_MAX_CANONICAL_BYTES} canonical bytes`,
				),
			],
		};
	}
	return { success: true, payload, canonicalJson };
}

/**
 * Read and verify the bytes one item's read route returned.
 *
 * The content id is recomputed from the received bytes and compared with the
 * one the caller pinned. A mismatch, malformed JSON, a non-canonical spelling or
 * an unsupported body refuses before anything can be inserted.
 */
export async function readGroupLibraryBytes(
	bytes: Uint8Array,
	options: { readonly contentId?: string } = {},
): Promise<GroupLibraryBytesResult> {
	if (bytes.byteLength > GROUP_LIBRARY_MAX_CANONICAL_BYTES) {
		return {
			success: false,
			issues: [
				issue(
					'$',
					'payload_too_large',
					`A library item is at most ${GROUP_LIBRARY_MAX_CANONICAL_BYTES} canonical bytes`,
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
	const parsed = readGroupLibraryPayload(input);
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
