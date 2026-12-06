/**
 * T5 assembly reuse — the `object-definition` library payload.
 *
 * These are the claims the editor, the API and the inserter share:
 *
 * 1. **One canonical identity.** The strict reader and the canonical writer
 *    agree byte for byte, and the content id is the SHA-256 of exactly those
 *    bytes, so a saved item reads back under the identity it was pinned to.
 * 2. **Source only.** The item is the assembly definition: ordered parts with
 *    their own IDs, local poses and native forms. Nothing generated is stored.
 * 3. **Complete closure.** A nested definition, a component lock, a project
 *    Finish or any other private dependency refuses instead of being copied
 *    incompletely.
 * 4. **Explicit re-identification.** A copy's part remap is a captured
 *    from/to list; names, order and equal geometry never choose it.
 * 5. **Kind dispatch and bounds.** One reader selects the kind and refuses any
 *    other value; 256 KiB and 1–128 parts hold, and an older format reads as
 *    unusable without being misread.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';

import {
	canonicalObjectDefinitionLibraryBytes,
	canonicalObjectDefinitionLibraryPayload,
	LIBRARY_ITEM_KINDS,
	OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES,
	OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
	objectDefinitionLibraryContentId,
	objectDefinitionLibraryDefinition,
	objectDefinitionLibraryPayloadFromDefinition,
	readLibraryItemBytes,
	readLibraryItemPayload,
	readObjectDefinitionLibraryBytes,
	readObjectDefinitionLibraryPayload,
	type ObjectDefinitionLibraryPayload,
} from '@portfolio/project-model/library';
import {
	objectDefinitionBounds,
	remapObjectDefinitionComponents,
	type ObjectComponent,
	type ObjectDefinition,
} from '@portfolio/project-model/scene-planning';

function form(extent = 0.05) {
	return {
		generator: {
			kind: 'extrude' as const,
			plane: 'plan' as const,
			outline: [
				{ key: 1, u: -0.6, v: -0.4, smooth: false },
				{ key: 2, u: 0.6, v: -0.4, smooth: false },
				{ key: 3, u: 0.6, v: 0.4, smooth: false },
				{ key: 4, u: -0.6, v: 0.4, smooth: false },
			],
			holes: [],
			extent,
		},
		scale: [1, 1, 1] as [number, number, number],
		nextKey: 5,
	};
}

function part(id: string, name: string, x: number, z: number): ObjectComponent {
	return {
		id,
		name,
		position: [x, -0.72, z],
		rotation: [0, 0, 0],
		leaf: {
			kind: 'form',
			form: form(),
			materialId: 'wood-walnut',
			castShadow: true,
			receiveShadow: true,
		},
	};
}

function definition(): ObjectDefinition {
	return {
		components: [
			part('top', 'Top', 0, 0),
			part('apron', 'Apron', 0, 0.3),
			part('leg', 'Front left', -0.5, 0.3),
		],
	};
}

function payload(overrides: Partial<ObjectDefinitionLibraryPayload> = {}) {
	return canonicalObjectDefinitionLibraryPayload({
		formatVersion: OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'object-definition',
		name: 'Saved table',
		components: definition().components,
		...overrides,
	});
}

describe('object-definition library payload — canonical identity', () => {
	it('writes one canonical payload and derives the content id from exactly those bytes', async () => {
		const item = payload();
		const bytes = canonicalObjectDefinitionLibraryBytes(item);
		expect(new TextDecoder().decode(bytes)).toBe(JSON.stringify(item));
		expect(await objectDefinitionLibraryContentId(item)).toBe(
			`sha256-${createHash('sha256').update(bytes).digest('hex')}`,
		);
		expect(item.kind).toBe('object-definition');
		expect(item.name).toBe('Saved table');
		expect(item.components).toHaveLength(3);
	});

	it('has one byte spelling independent of the object key order it was built in', () => {
		const item = payload();
		const reordered = {
			components: item.components.map((component) => {
				const entries = Object.entries(component as unknown as Record<string, unknown>);
				return Object.fromEntries(entries.reverse()) as unknown as ObjectComponent;
			}),
			name: item.name,
			kind: item.kind,
			formatVersion: item.formatVersion,
		} as ObjectDefinitionLibraryPayload;
		expect(new TextDecoder().decode(canonicalObjectDefinitionLibraryBytes(reordered))).toBe(
			new TextDecoder().decode(canonicalObjectDefinitionLibraryBytes(item)),
		);
	});

	it('trims the item name and preserves authored part order, names and keys', () => {
		const item = payload({ name: '  Saved table  ' });
		expect(item.name).toBe('Saved table');
		expect(item.components.map((component) => component.name)).toEqual([
			'Top',
			'Apron',
			'Front left',
		]);
		expect(item.components[0]!.leaf.form.generator.outline.map((anchor) => anchor.key)).toEqual([
			1, 2, 3, 4,
		]);
	});

	it('round-trips the accepted definition and its evaluated union unchanged', () => {
		const source = definition();
		const item = objectDefinitionLibraryPayloadFromDefinition(source, 'Saved table');
		// The item is captured, not aliased: revising the project part afterwards
		// cannot change bytes that were already saved.
		(source.components[0] as { name: string }).name = 'Mutated later';
		expect(item.components[0]?.name).toBe('Top');
		(source.components[0] as { name: string }).name = 'Top';
		const parsed = readObjectDefinitionLibraryPayload(item);
		expect(parsed.success).toBe(true);
		if (!parsed.success) return;
		expect(objectDefinitionLibraryDefinition(parsed.payload)).toEqual(definition());
		expect(objectDefinitionBounds({ components: parsed.payload.components })).toEqual(
			objectDefinitionBounds(definition()),
		);
	});

	it('dispatches the one kind and reads the item back under its own content id', async () => {
		expect(LIBRARY_ITEM_KINDS).toContain('object-definition');
		const item = payload();
		const parsed = readLibraryItemPayload(item);
		expect(parsed).toMatchObject({ success: true, kind: 'object-definition' });
		const contentId = await objectDefinitionLibraryContentId(item);
		const bytes = canonicalObjectDefinitionLibraryBytes(item);
		const read = await readLibraryItemBytes(bytes, { contentId });
		expect(read).toMatchObject({ success: true, kind: 'object-definition', contentId });
	});
});

describe('object-definition library payload — strict admission', () => {
	it('refuses another format version before it reads the parts', () => {
		expect(
			readObjectDefinitionLibraryPayload({ ...payload(), formatVersion: 2 }),
		).toMatchObject({
			success: false,
			issues: [{ path: '$.formatVersion', code: 'unsupported_format_version' }],
		});
		expect(
			readObjectDefinitionLibraryPayload({
				...payload(),
				formatVersion: OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION + 1,
			}),
		).toMatchObject({
			success: false,
			issues: [{ path: '$.formatVersion', code: 'unsupported_format_version' }],
		});
	});

	it('refuses an unknown kind instead of guessing one', () => {
		expect(readObjectDefinitionLibraryPayload({ ...payload(), kind: 'group' })).toMatchObject({
			success: false,
			issues: expect.arrayContaining([expect.objectContaining({ code: 'unsupported_kind' })]),
		});
	});

	it('refuses a nested definition, component lock or private dependency key', () => {
		const nested = structuredClone(payload()) as unknown as {
			components: { leaf: Record<string, unknown> }[];
		};
		nested.components[0]!.leaf.definitionId = 'nested';
		expect(readObjectDefinitionLibraryPayload(nested)).toMatchObject({
			success: false,
			issues: expect.arrayContaining([expect.objectContaining({ code: 'unknown-key' })]),
		});
		const finish = structuredClone(payload()) as unknown as {
			components: { leaf: Record<string, unknown> }[];
		};
		finish.components[0]!.leaf.materialInstanceId = 'project-finish';
		expect(readObjectDefinitionLibraryPayload(finish)).toMatchObject({ success: false });
	});

	it('refuses duplicate part identities and an unknown catalogue Finish', () => {
		const duplicate = structuredClone(payload()) as unknown as {
			components: { id: string }[];
		};
		duplicate.components[1]!.id = duplicate.components[0]!.id;
		expect(readObjectDefinitionLibraryPayload(duplicate)).toMatchObject({
			success: false,
			issues: expect.arrayContaining([expect.objectContaining({ code: 'duplicate-identity' })]),
		});
		const unknown = structuredClone(payload()) as unknown as {
			components: { leaf: { materialId: string } }[];
		};
		unknown.components[0]!.leaf.materialId = 'not-a-finish';
		expect(readObjectDefinitionLibraryPayload(unknown)).toMatchObject({
			success: false,
			issues: expect.arrayContaining([expect.objectContaining({ code: 'unknown-material' })]),
		});
	});

	it('refuses an empty part table and one beyond the 128-part bound', () => {
		expect(readObjectDefinitionLibraryPayload({ ...payload(), components: [] })).toMatchObject({
			success: false,
			issues: expect.arrayContaining([expect.objectContaining({ code: 'component-count' })]),
		});
		const many = {
			...payload(),
			components: Array.from({ length: 129 }, (_, index) =>
				part(`part-${index}`, `Part ${index}`, 0, 0),
			),
		};
		expect(readObjectDefinitionLibraryPayload(many)).toMatchObject({ success: false });
	});

	it('refuses bytes whose spelling is not the canonical one or whose pin differs', async () => {
		const item = payload();
		const canonical = canonicalObjectDefinitionLibraryBytes(item);
		const contentId = await objectDefinitionLibraryContentId(item);
		const spaced = new TextEncoder().encode(JSON.stringify(item, null, 2));
		expect(await readObjectDefinitionLibraryBytes(spaced, { contentId })).toMatchObject({
			success: false,
			issues: expect.arrayContaining([expect.objectContaining({ code: 'content_id_mismatch' })]),
		});
		const nonCanonical = new TextDecoder().decode(canonical).replace('"name":"Saved table"', '"name": "Saved table"');
		expect(
			await readObjectDefinitionLibraryBytes(new TextEncoder().encode(nonCanonical)),
		).toMatchObject({
			success: false,
			issues: expect.arrayContaining([expect.objectContaining({ code: 'non_canonical_payload' })]),
		});
		expect(canonical.byteLength).toBeLessThanOrEqual(
			OBJECT_DEFINITION_LIBRARY_MAX_CANONICAL_BYTES,
		);
	});
});

describe('object-definition copy remap', () => {
	it('re-identifies every part from the explicit captured pairs only', () => {
		const remapped = remapObjectDefinitionComponents(definition(), [
			{ from: 'top', to: 'copy-top' },
			{ from: 'apron', to: 'copy-apron' },
			{ from: 'leg', to: 'copy-leg' },
		]);
		expect(remapped.kind).toBe('remapped');
		if (remapped.kind !== 'remapped') return;
		expect(remapped.definition.components.map((component: ObjectComponent) => component.id)).toEqual([
			'copy-top',
			'copy-apron',
			'copy-leg',
		]);
		expect(remapped.mapping.get('leg')).toBe('copy-leg');
		expect(remapped.definition.components[0]!.leaf).toEqual(definition().components[0]!.leaf);
	});

	it('refuses a missing, duplicated or inherited pair instead of leaving a part behind', () => {
		expect(
			remapObjectDefinitionComponents(definition(), [
				{ from: 'top', to: 'copy-top' },
				{ from: 'apron', to: 'copy-apron' },
			]),
		).toMatchObject({ kind: 'refused', code: 'invalid-remap' });
		expect(
			remapObjectDefinitionComponents(definition(), [
				{ from: 'top', to: 'copy-top' },
				{ from: 'top', to: 'copy-apron' },
				{ from: 'leg', to: 'copy-leg' },
			]),
		).toMatchObject({ kind: 'refused', code: 'invalid-remap' });
		expect(
			remapObjectDefinitionComponents(definition(), [
				{ from: 'top', to: 'copy-top' },
				{ from: 'apron', to: 'copy-apron' },
				{ from: 'missing', to: 'copy-leg' },
			]),
		).toMatchObject({ kind: 'refused', code: 'invalid-remap' });
		// Moving a part onto another part's old identity is not re-identification.
		expect(
			remapObjectDefinitionComponents(definition(), [
				{ from: 'top', to: 'apron' },
				{ from: 'apron', to: 'copy-apron' },
				{ from: 'leg', to: 'copy-leg' },
			]),
		).toMatchObject({ kind: 'refused', code: 'invalid-remap' });
	});
});
