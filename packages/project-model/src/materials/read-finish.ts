/**
 * The Finish reader: one material instance's base and sparse overrides.
 *
 * It shares the recipe reader's one `MaterialReader` and normalization, so a
 * Finish's base names an admitted recipe or catalogue id and its overrides carry
 * only keys the recipe owns. This module is the identity half; `read.ts` owns the
 * recipe and override grammar it imports.
 */
import type { Finish, FinishBase, FinishColor, FinishOverrides, MapRole } from './types';
import { deepFreeze } from './immutable';
import { sortMaterialIssues } from './issues';
import { MATERIAL_MAP_ROLES } from './types';
import {
	MaterialReader,
	readMapping,
	readOverrideMaps,
	resultIssues,
	type FinishReadResult,
	type OverridesReadResult,
} from './read';
import { FINISH_KEYS, METRIC_KEYS, OVERRIDE_KEYS, ROLE_SELECTORS, UV_KEYS } from './read-keys';

function readFinishColor(reader: MaterialReader, input: unknown, path: string): FinishColor | null {
	if (typeof input === 'string') return reader.colour(input, path);
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, ['slot']);
	const slotValue = reader.required(record, path, 'slot');
	if (slotValue === undefined) return null;
	const slot = reader.opaque(slotValue, `${path}.slot`);
	return slot === null ? null : { slot };
}

/** Read sparse instance overrides. An empty result is legal and later omitted. */
export function readOverrides(input: unknown): OverridesReadResult {
	const reader = new MaterialReader();
	const record = reader.object(input, '$');
	if (record === null) return { success: false, issues: resultIssues(reader) };
	reader.keys(record, '$', OVERRIDE_KEYS);

	const color =
		record.color === undefined ? undefined : readFinishColor(reader, record.color, '$.color');
	const roughness =
		record.roughness === undefined ? undefined : reader.unit(record.roughness, '$.roughness');
	const metalness =
		record.metalness === undefined ? undefined : reader.unit(record.metalness, '$.metalness');
	const occlusionStrength =
		record.occlusionStrength === undefined
			? undefined
			: reader.unit(record.occlusionStrength, '$.occlusionStrength');
	const normalScale =
		record.normalScale === undefined
			? undefined
			: reader.normalScale(record.normalScale, '$.normalScale');
	const mapping =
		record.mapping === undefined ? undefined : readMapping(reader, record.mapping, '$.mapping');
	const maps =
		record.maps === undefined ? undefined : readOverrideMaps(reader, record.maps, '$.maps');

	if (reader.issues.length > 0) return { success: false, issues: resultIssues(reader) };
	const overrides: FinishOverrides = {
		...(typeof color === 'string' || (color !== null && typeof color === 'object')
			? { color }
			: {}),
		...(typeof roughness === 'number' ? { roughness } : {}),
		...(typeof metalness === 'number' ? { metalness } : {}),
		...(typeof occlusionStrength === 'number' ? { occlusionStrength } : {}),
		...(typeof normalScale === 'number' ? { normalScale } : {}),
		...(mapping !== null && mapping !== undefined ? { mapping } : {}),
		...(maps !== null && maps !== undefined ? { maps } : {}),
	};
	return { success: true, overrides: deepFreeze(overrides) };
}

/** Drop empty override containers; `undefined` means "no overrides authored". */
export function pruneOverrides(
	overrides: FinishOverrides | undefined,
): FinishOverrides | undefined {
	if (overrides === undefined) return undefined;
	const next: Record<string, unknown> = {};
	for (const key of OVERRIDE_KEYS) {
		const value = overrides[key as keyof FinishOverrides];
		if (value === undefined) continue;
		if (key === 'maps' && typeof value === 'object' && value !== null) {
			if (Object.keys(value).length === 0) continue;
			next[key] = value;
			continue;
		}
		next[key] = value;
	}
	return Object.keys(next).length === 0 ? undefined : (next as FinishOverrides);
}

function readBase(reader: MaterialReader, input: unknown, path: string): FinishBase | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, ['catalogue', 'material']);
	const hasCatalogue = 'catalogue' in record;
	const hasMaterial = 'material' in record;
	if (hasCatalogue === hasMaterial) {
		reader.problem(path, 'wrong-role-selector', 'Use exactly one of catalogue or material.');
		return null;
	}
	if (hasCatalogue) {
		const catalogue = reader.opaque(record.catalogue, `${path}.catalogue`);
		return catalogue === null ? null : { catalogue };
	}
	const material = reader.hash(record.material, `${path}.material`);
	return material === null ? null : { material };
}

/** Read one Finish: identity, display name, base and sparse overrides. */
export function readFinish(input: unknown): FinishReadResult {
	const reader = new MaterialReader();
	const record = reader.object(input, '$');
	if (record === null) return { success: false, issues: resultIssues(reader) };
	reader.keys(record, '$', FINISH_KEYS);
	for (const key of FINISH_KEYS) {
		if (key === 'overrides') continue;
		reader.required(record, '$', key);
	}
	const id = record.id === undefined ? null : reader.opaque(record.id, '$.id');
	const nameValue = record.name === undefined ? null : reader.string(record.name, '$.name');
	const name =
		nameValue === null
			? null
			: (() => {
					const trimmed = nameValue.trim();
					if (trimmed.length < 1 || trimmed.length > 120) {
						reader.problem('$.name', 'out-of-range', 'Use a display name of 1–120 characters.');
						return null;
					}
					return trimmed;
				})();
	const base = record.base === undefined ? null : readBase(reader, record.base, '$.base');
	const overrides =
		record.overrides === undefined
			? undefined
			: (() => {
					const read = readOverrides(record.overrides);
					if (!read.success) {
						reader.issues.push(
							...read.issues.map((issue) => ({
								...issue,
								path: issue.path === '$' ? '$.overrides' : `$.overrides${issue.path.slice(1)}`,
							})),
						);
						return undefined;
					}
					return pruneOverrides(read.overrides);
				})();

	if (reader.issues.length > 0 || id === null || name === null || base === null) {
		return { success: false, issues: resultIssues(reader) };
	}
	const finish: Finish = {
		id,
		name,
		base,
		...(overrides === undefined ? {} : { overrides }),
	};
	return { success: true, finish: deepFreeze(finish) };
}

/**
 * Every local texture id one Finish's overrides bind, with the role that names
 * it. Used by the Scene unit's texture-reference closure and the project-image
 * enumerator; a definition's digest bindings are a separate list.
 */
export function finishTextureBindings(
	finish: Finish,
): readonly { readonly role: MapRole; readonly textureId: string }[] {
	const bindings: { role: MapRole; textureId: string }[] = [];
	for (const role of MATERIAL_MAP_ROLES) {
		const binding = finish.overrides?.maps?.[role];
		if (binding === undefined || binding === null) continue;
		const source = binding.image;
		if ('textureId' in source) bindings.push({ role, textureId: source.textureId });
	}
	return bindings;
}

/** Whether a Finish is a pristine catalogue instance (its base alone). */
export function isPristineFinish(finish: Finish): boolean {
	return 'catalogue' in finish.base && finish.overrides === undefined;
}

/** The display-free identity key: pristine catalogue or project Finish. */
export function finishIdentityKey(finish: Finish): string {
	return 'catalogue' in finish.base && finish.overrides === undefined
		? `curated:${finish.base.catalogue}`
		: `project:${finish.id}`;
}

export { sortMaterialIssues };
