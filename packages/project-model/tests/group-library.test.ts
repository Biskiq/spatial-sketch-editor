/**
 * T2 D8e — the `group` library payload and the shared kind dispatch.
 *
 * These are the claims the editor, the API and the inserter share:
 *
 * 1. **One canonical identity.** The strict reader and the canonical writer
 *    agree byte for byte, and the content id is the SHA-256 of exactly those
 *    bytes, so a saved item reads back under the identity it was pinned to.
 * 2. **Template reuse.** A group item is the D8b template plus its envelope: the
 *    member codec admits what a template admits, and a captured id or project
 *    Finish is dropped by the template writer, never carried in the item.
 * 3. **Kind dispatch.** One reader selects `form`, `material` or `group` by the
 *    envelope's kind and refuses any other value instead of guessing.
 * 4. **Bounded.** 256 KiB canonical bytes and the template's 2–64 members hold,
 *    and an older format lists and reads as unusable without being misread.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';

import {
	canonicalGroupLibraryBytes,
	canonicalGroupLibraryJson,
	canonicalGroupLibraryPayload,
	GROUP_LIBRARY_MAX_CANONICAL_BYTES,
	groupLibraryContentId,
	groupLibraryPayloadFromTemplate,
	groupLibraryTemplate,
	readGroupLibraryBytes,
	readGroupLibraryPayload,
	type GroupLibraryPayload,
} from '@portfolio/project-model/library';
import {
	canonicalFormLibraryBytes,
	canonicalFormLibraryPayload,
	formLibraryContentId,
	LIBRARY_ITEM_KINDS,
	readLibraryItemBytes,
	readLibraryItemPayload,
} from '@portfolio/project-model/library';
import type { GroupTemplate, GroupTemplateMember } from '@portfolio/project-model/scene-planning';

function boxMember(
	name: string,
	position: [number, number, number],
	rotation: [number, number, number] = [0, 0, 0],
): GroupTemplateMember {
	return {
		kind: 'primitive',
		primitive: 'box',
		name,
		dimensions: { width: 0.4, height: 0.6, depth: 0.3 },
		materialId: 'plaster-warm',
		castShadow: true,
		receiveShadow: true,
		position,
		rotation,
		scale: 1,
	};
}

function lightMember(name: string, position: [number, number, number]): GroupTemplateMember {
	return {
		kind: 'light',
		name,
		light: 'point',
		color: '#ffd9a0',
		intensity: 8,
		castShadow: false,
		position,
		rotation: [0, 0, 0],
	};
}

function template(overrides: Partial<GroupTemplate> = {}): GroupTemplate {
	return {
		name: 'Saved sconce',
		members: [boxMember('Body', [0, 0.3, 0]), lightMember('Glow', [0, 0.8, 0])],
		...overrides,
	};
}

function payload(overrides: Partial<GroupLibraryPayload> = {}): GroupLibraryPayload {
	return canonicalGroupLibraryPayload({
		formatVersion: 3,
		kind: 'group',
		name: 'Saved sconce',
		members: template().members,
		...overrides,
	});
}

const FORM_PAYLOAD = canonicalFormLibraryPayload({
	formatVersion: 3,
	kind: 'form',
	name: 'Saved plinth',
	form: {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			outline: [
				{ key: 1, u: 0, v: 0, smooth: false },
				{ key: 2, u: 1, v: 0, smooth: false },
				{ key: 3, u: 1, v: 1, smooth: false },
				{ key: 4, u: 0, v: 1, smooth: false },
			],
			extent: 0.5,
			holes: [],
		},
		scale: [1, 1, 1],
		nextKey: 5,
	},
	materialId: 'wood-walnut',
	castShadow: true,
	receiveShadow: true,
});

describe('group library payload — canonical identity', () => {
	it('writes one canonical payload and derives the content id from exactly those bytes', async () => {
		const item = payload();
		const bytes = canonicalGroupLibraryBytes(item);
		expect(new TextDecoder().decode(bytes)).toBe(canonicalGroupLibraryJson(item));
		expect(await groupLibraryContentId(item)).toBe(
			`sha256-${createHash('sha256').update(bytes).digest('hex')}`,
		);
		// The envelope is part of the identity, not a side channel.
		expect(item.formatVersion).toBe(3);
		expect(item.kind).toBe('group');
		expect(item.name).toBe('Saved sconce');
		expect(item.members).toHaveLength(2);
	});

	it('has one byte spelling independent of the object key order it was built in', () => {
		const item = payload();
		const reordered = {
			members: item.members.map((member) => {
				const entries = Object.entries(member as unknown as Record<string, unknown>);
				return Object.fromEntries(entries.reverse()) as unknown as GroupTemplateMember;
			}),
			name: item.name,
			kind: item.kind,
			formatVersion: item.formatVersion,
		} as GroupLibraryPayload;
		expect(canonicalGroupLibraryJson(reordered)).toBe(canonicalGroupLibraryJson(item));
	});

	it('trims the name and preserves authored member order', () => {
		const canonical = canonicalGroupLibraryPayload({
			...payload(),
			name: '  Saved sconce  ',
			members: [lightMember('Glow', [0, 0.8, 0]), boxMember('Body', [0, 0.3, 0])],
		});
		expect(canonical.name).toBe('Saved sconce');
		expect(canonical.members.map((member) => member.name)).toEqual(['Glow', 'Body']);
	});

	it('copies a template into an item without carrying an id or a project Finish', async () => {
		const item = groupLibraryPayloadFromTemplate(template());
		expect(groupLibraryTemplate(item)).toEqual({
			name: 'Saved sconce',
			members: item.members,
		});
		const text = new TextDecoder().decode(canonicalGroupLibraryBytes(item));
		expect(text).not.toContain('materialInstanceId');
		expect(text).not.toContain('"id"');
	});

	it('round-trips through the strict reader byte for byte', async () => {
		const item = payload();
		const bytes = canonicalGroupLibraryBytes(item);
		const parsed = readGroupLibraryPayload(JSON.parse(new TextDecoder().decode(bytes)));
		expect(parsed.success).toBe(true);
		if (!parsed.success) return;
		expect(parsed.payload).toEqual(item);
		expect(parsed.canonicalJson).toBe(canonicalGroupLibraryJson(item));

		const verified = await readGroupLibraryBytes(bytes, {
			contentId: await groupLibraryContentId(item),
		});
		expect(verified.success).toBe(true);
		if (verified.success) expect(verified.contentId).toBe(await groupLibraryContentId(item));
	});
});

describe('group library payload — strict refusals', () => {
	it('refuses an unknown key, another format and a wrong kind by name', () => {
		const unknown = readGroupLibraryPayload({ ...payload(), extra: true });
		expect(unknown.success).toBe(false);
		if (!unknown.success) {
			expect(unknown.issues.map((issue) => issue.code)).toContain('unknown_property');
		}

		const other = readGroupLibraryPayload({ ...payload(), formatVersion: 1 });
		expect(other.success).toBe(false);
		if (!other.success) {
			expect(other.issues[0]?.code).toBe('unsupported_format_version');
		}

		const wrongKind = readGroupLibraryPayload({ ...payload(), kind: 'form' });
		expect(wrongKind.success).toBe(false);
		if (!wrongKind.success) {
			expect(wrongKind.issues.map((issue) => issue.code)).toContain('unsupported_kind');
		}
	});

	it('refuses an empty or overlong name', () => {
		const empty = readGroupLibraryPayload({ ...payload(), name: '   ' });
		expect(empty.success).toBe(false);
		if (!empty.success) expect(empty.issues.map((issue) => issue.code)).toContain('empty_name');

		const long = readGroupLibraryPayload({ ...payload(), name: 'x'.repeat(121) });
		expect(long.success).toBe(false);
		if (!long.success) expect(long.issues.map((issue) => issue.code)).toContain('name_too_long');
	});

	it('refuses a group outside the template member bounds', () => {
		const one = readGroupLibraryPayload({
			...payload(),
			members: [boxMember('Only', [0, 0.3, 0])],
		});
		expect(one.success).toBe(false);
		if (!one.success) expect(one.issues.map((issue) => issue.code)).toContain('group_too_small');
	});

	it('refuses an Artwork member and a captured id through the template codec', () => {
		const artwork = readGroupLibraryPayload({
			...payload(),
			members: [
				boxMember('Body', [0, 0.3, 0]),
				{
					kind: 'artwork',
					name: 'Picture',
					artworkId: 'artwork-1',
					position: [0, 1, 0],
					rotation: [0, 0, 0],
				},
			],
		});
		expect(artwork.success).toBe(false);

		const captured = readGroupLibraryPayload({
			...payload(),
			members: [{ ...boxMember('Body', [0, 0.3, 0]), id: 'captured-id' }, lightMember('Glow', [0, 0.8, 0])],
		});
		expect(captured.success).toBe(false);
		if (!captured.success) expect(captured.issues.map((issue) => issue.code)).toContain('unknown-key');
	});

	it('verifies received bytes against the pinned content id before parsing', async () => {
		const item = payload();
		const bytes = canonicalGroupLibraryBytes(item);

		const wrongId = await readGroupLibraryBytes(bytes, { contentId: `sha256-${'0'.repeat(64)}` });
		expect(wrongId.success).toBe(false);
		if (!wrongId.success) expect(wrongId.issues[0]?.code).toBe('content_id_mismatch');

		// Equivalent JSON with different whitespace hashes differently and is not
		// the canonical bytes the content id covers; it must never be admitted.
		const pretty = new TextEncoder().encode(
			JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)), null, 2),
		);
		const prettyId = `sha256-${createHash('sha256').update(pretty).digest('hex')}`;
		const nonCanonical = await readGroupLibraryBytes(pretty, { contentId: prettyId });
		expect(nonCanonical.success).toBe(false);
		if (!nonCanonical.success) expect(nonCanonical.issues[0]?.code).toBe('non_canonical_payload');

		const tooLarge = await readGroupLibraryBytes(
			new Uint8Array(GROUP_LIBRARY_MAX_CANONICAL_BYTES + 1),
		);
		expect(tooLarge.success).toBe(false);
		if (!tooLarge.success) expect(tooLarge.issues[0]?.code).toBe('payload_too_large');
	});
});

describe('library kind dispatch', () => {
	it('admits every declared kind', () => {
		expect([...LIBRARY_ITEM_KINDS]).toEqual([
			'form',
			'material',
			'group',
			'object-definition',
		]);
	});

	it('dispatches a form payload to the form reader', () => {
		const read = readLibraryItemPayload(FORM_PAYLOAD);
		expect(read.success).toBe(true);
		if (!read.success) return;
		expect(read.kind).toBe('form');
		expect(read.canonicalJson).toBe(new TextDecoder().decode(canonicalFormLibraryBytes(FORM_PAYLOAD)));
	});

	it('dispatches a group payload to the group reader', () => {
		const item = payload();
		const read = readLibraryItemPayload(item);
		expect(read.success).toBe(true);
		if (!read.success) return;
		expect(read.kind).toBe('group');
		expect(read.canonicalJson).toBe(canonicalGroupLibraryJson(item));
	});

	it('dispatches a material payload to the material reader, not to another kind', () => {
		// The body is deliberately incomplete; the point is that the refusal is
		// the material reader's own recipe issue, proving the dispatch.
		const read = readLibraryItemPayload({ formatVersion: 1, kind: 'material', name: 'Saved finish' });
		expect(read.success).toBe(false);
		if (read.success) return;
		expect(read.issues.some((issue) => issue.path.startsWith('$.recipe'))).toBe(true);
	});

	it('refuses an unknown or absent kind instead of guessing', () => {
		for (const input of [
			{ formatVersion: 2, kind: 'fixture', name: 'Nope' },
			{ formatVersion: 2, name: 'Nope' },
			null,
			[],
		]) {
			const read = readLibraryItemPayload(input);
			expect(read.success).toBe(false);
			if (read.success) continue;
			expect(read.issues.map((issue) => issue.code)).toContain('unsupported_kind');
		}
	});

	it('verifies received bytes of any kind and refuses an unknown one', async () => {
		const form = await readLibraryItemBytes(canonicalFormLibraryBytes(FORM_PAYLOAD), {
			contentId: await formLibraryContentId(FORM_PAYLOAD),
		});
		expect(form.success).toBe(true);
		if (form.success) expect(form.kind).toBe('form');

		const item = payload();
		const group = await readLibraryItemBytes(canonicalGroupLibraryBytes(item), {
			contentId: await groupLibraryContentId(item),
		});
		expect(group.success).toBe(true);
		if (group.success) expect(group.kind).toBe('group');

		const unknown = await readLibraryItemBytes(
			new TextEncoder().encode(JSON.stringify({ formatVersion: 2, kind: 'fixture' })),
		);
		expect(unknown.success).toBe(false);
		if (!unknown.success) expect(unknown.issues[0]?.code).toBe('unsupported_kind');
	});
});
