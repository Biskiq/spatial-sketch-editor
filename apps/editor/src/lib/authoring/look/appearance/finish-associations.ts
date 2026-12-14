/** Accepted-envelope associations used by per-asset Appearance incidents. */
import type {
	MaterialResourceDetail,
	ProjectEnvelope,
	TypedResource,
} from '@portfolio/project-model/units';
import {
	isPbrRecipe,
	isProceduralRecipe,
	materialImageIndex,
	type MapRole,
} from '@portfolio/project-model/materials';
import {
	catalogueBaseOf,
	finishKeyOfSurface,
	isFinishPaintable,
	isPristineInstance,
	type FinishKey,
} from '@portfolio/project-model/scene-planning';
import { surfaceKey } from '@portfolio/layout-core/plan';

export const PROJECT_ASSET_URI = /^(?:project-asset:\/\/|\/project-assets\/)([^/?#]+)/;

/**
 * Runtime callers name a project instance even when it is pristine.
 * A pristine instance renders exactly as its catalogue base, and
 * `inspectFinish` only lists users under that curated key, so the runtime key
 * must be canonicalised the same way or its issue is dropped.
 */
export function canonicalFinishKey(envelope: ProjectEnvelope, key: FinishKey): FinishKey {
	if (!key.startsWith('project:')) return key;
	const id = key.slice('project:'.length);
	const instance = (envelope.units.scene.data.materials ?? []).find((entry) => entry.id === id);
	if (instance === undefined || !isPristineInstance(instance)) return key;
	const catalogue = catalogueBaseOf(instance);
	return catalogue === null ? key : `curated:${catalogue}`;
}

export function activeFinishKeys(envelope: ProjectEnvelope): readonly FinishKey[] {
	const scene = envelope.units.scene.data;
	const keys = new Set<FinishKey>();
	for (const instance of scene.materials ?? []) {
		keys.add(`project:${instance.id}`);
		if (isPristineInstance(instance)) {
			const catalogue = catalogueBaseOf(instance);
			if (catalogue !== null) keys.add(`curated:${catalogue}`);
		}
	}
	for (const entity of scene.entities) {
		if (!isFinishPaintable(entity)) continue;
		if (entity.materialInstanceId !== undefined) {
			keys.add(`project:${entity.materialInstanceId}`);
		} else if (entity.kind !== 'model' || entity.materialId !== undefined) {
			const id = entity.materialId;
			if (id !== undefined) keys.add(`curated:${id}`);
		}
	}
	for (const assignment of scene.surfaceFinishes ?? []) {
		keys.add(finishKeyOfSurface(scene, assignment));
	}
	return [...keys];
}

/** Every target key a current accepted revision can still draw. */
export function activeTargetKeys(envelope: ProjectEnvelope): ReadonlySet<string> {
	const scene = envelope.units.scene.data;
	const keys = new Set<string>();
	for (const entity of scene.entities) {
		if (isFinishPaintable(entity)) keys.add(`entity:${entity.id}`);
	}
	for (const assignment of scene.surfaceFinishes ?? []) {
		keys.add(`surface:${surfaceKey(assignment.surface)}`);
	}
	return keys;
}

export function pinForAsset(
	envelope: ProjectEnvelope,
	assetId: string | null,
): { readonly pin: string | null; readonly file: string | null } {
	if (assetId === null) return { pin: null, file: null };
	const resource = (envelope.units.resources?.data.resources ?? []).find(
		(entry) => entry.kind === 'texture' && entry.id === assetId,
	);
	if (resource === undefined) return { pin: null, file: assetId };
	// The typed resource record owns the pin (`ResourcePin.hash`); a texture
	// resource carries no display name, so its asset id stays the label.
	return { pin: resource.pin?.hash ?? null, file: assetId };
}

/**
 * One canonical in-project material definition by digest.
 *
 * A `material` resource is the only place an imported recipe lives: its strict
 * reader requires both the recipe and the exact digest→image mappings, so the
 * effective base binding and the verified local identity are read from there.
 * Nothing reconstructs a second map shape beside it.
 */
function materialDefinition(envelope: ProjectEnvelope, id: string): MaterialResourceDetail | null {
	const resource = (envelope.units.resources?.data.resources ?? []).find(
		(entry): entry is TypedResource & { readonly material: MaterialResourceDetail } =>
			entry.kind === 'material' && entry.id === id && entry.material !== undefined,
	);
	return resource?.material ?? null;
}

/**
 * The project texture id one effective role samples.
 *
 * A sparse override names its local image directly. A base definition names a
 * recipe digest, which the definition's own image index resolves to the
 * verified local identity — the same bridge the Finish resolver uses.
 */
export function assetIdForFinishRole(
	envelope: ProjectEnvelope,
	finishKey: FinishKey,
	role: MapRole | null,
): string | null {
	if (role === null || !finishKey.startsWith('project:')) return null;
	const instanceId = finishKey.slice('project:'.length);
	const instance = (envelope.units.scene.data.materials ?? []).find(
		(entry) => entry.id === instanceId,
	);
	if (instance === undefined) return null;
	const override = instance.overrides?.maps?.[role];
	if (override !== undefined && override !== null && 'image' in override) {
		const image = override.image;
		if (image !== undefined && 'textureId' in image) return image.textureId;
	}
	if (!('material' in instance.base)) return null;
	const definition = materialDefinition(envelope, instance.base.material);
	if (definition === null || !isPbrRecipe(definition.recipe)) return null;
	const hash = definition.recipe.maps[role]?.image;
	if (typeof hash !== 'string') return null;
	const source = materialImageIndex(definition.images).byHash(hash)?.source ?? null;
	return source !== null && 'textureId' in source ? source.textureId : null;
}
