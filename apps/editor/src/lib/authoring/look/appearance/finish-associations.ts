/** Accepted-envelope associations used by per-asset Appearance incidents. */
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import type { MapRole } from '@portfolio/project-model/materials';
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
	const record = resource as unknown as {
		readonly pin?: { readonly hash?: string } | null;
		readonly integrity?: { readonly hash?: string };
		readonly sha256?: string;
		readonly name?: string;
		readonly label?: string;
	};
	return {
		pin: record.pin?.hash ?? record.integrity?.hash ?? record.sha256 ?? null,
		file: record.name ?? record.label ?? assetId,
	};
}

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
	if ('material' in instance.base) {
		const materialHash = instance.base.material;
		const def = (envelope.units.resources?.data.resources ?? []).find(
			(entry) => entry.kind === 'material' && entry.id === materialHash,
		) as unknown as
			| {
					readonly maps?: Partial<
						Record<MapRole, { readonly image?: { readonly textureId?: string } }>
					>;
					readonly material?: {
						readonly recipe?: {
							readonly maps?: Partial<
								Record<MapRole, { readonly image?: string | { readonly textureId?: string } }>
							>;
						};
						readonly images?: readonly {
							readonly hash?: string;
							readonly source?: { readonly textureId?: string };
						}[];
					};
			  }
			| undefined;
		const directMap = def?.maps?.[role];
		if (directMap?.image?.textureId !== undefined) return directMap.image.textureId;
		const recipeImage = def?.material?.recipe?.maps?.[role]?.image;
		if (typeof recipeImage === 'string') {
			const match = def?.material?.images?.find((entry) => entry.hash === recipeImage);
			if (match?.source?.textureId !== undefined) return match.source.textureId;
		} else if (recipeImage?.textureId !== undefined) {
			return recipeImage.textureId;
		}
	}
	return null;
}
