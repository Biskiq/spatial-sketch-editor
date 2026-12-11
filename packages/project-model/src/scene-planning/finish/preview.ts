/**
 * The render-only Finish preview: every listed user — objects and Layout
 * surfaces alike — draws one synthetic instance. It never mutates the accepted
 * Scene, never enters Undo, and removing it restores the accepted bytes exactly.
 */
import { surfaceKey } from '@portfolio/layout-core/plan';
import type {
	SceneEntity,
	SceneMaterialInstance,
	SceneSurfaceFinish,
	SceneSurfaceRef,
} from '../../scene';
import type { SceneSurfaceAlignment } from '../../scene/surface-alignment';
import { isFinishPaintable, type FinishScene } from './model';

export type SurfaceAlignmentPreview = {
	readonly surface: SceneSurfaceRef;
	/** `null` previews a reset (the field's absent identity form). */
	readonly alignment: SceneSurfaceAlignment | null;
};

export type FinishInstancePreview = {
	/** `entity:<id>` / `surface:<surfaceKey>` user keys. */
	readonly users: readonly string[];
	readonly instance: SceneMaterialInstance;
	/** A render-only assignment-local Align preview on one surface. */
	readonly alignment?: SurfaceAlignmentPreview | null;
	/** A render-only 3D material frame preview on the previewed targets. */
	readonly materialFrame?: import('../../materials/material-frame').MaterialFrameBinding | null;
};

export const FINISH_PREVIEW_INSTANCE_ID = 'preview-finish-card';

/** Apply only the alignment half of a preview; never the Finish instance. */
function withAlignmentPreview<TS extends FinishScene>(
	scene: TS,
	preview: SurfaceAlignmentPreview,
): TS {
	const key = surfaceKey(preview.surface);
	const assignments = scene.surfaceFinishes ?? [];
	if (!assignments.some((assignment) => surfaceKey(assignment.surface) === key)) return scene;
	const surfaceFinishes = assignments.map((assignment) => {
		if (surfaceKey(assignment.surface) !== key) return assignment;
		if (preview.alignment === null) {
			const { alignment: _dropped, ...rest } = assignment;
			return rest;
		}
		return { ...assignment, alignment: preview.alignment };
	});
	return { ...scene, surfaceFinishes } as TS;
}

export function withFinishInstancePreview<TS extends FinishScene>(
	scene: TS,
	preview: FinishInstancePreview | null,
): TS {
	if (preview === null) return scene;
	if (preview.users.length === 0) {
		return preview.alignment ? withAlignmentPreview(scene, preview.alignment) : scene;
	}
	const users = new Set(preview.users);
	const id = FINISH_PREVIEW_INSTANCE_ID;
	const materials = [
		...scene.materials.filter((material) => material.id !== id),
		{ ...preview.instance, id },
	];
	const applyFrameEntity = (entity: SceneEntity): SceneEntity => {
		if (!users.has(`entity:${entity.id}`) || !isFinishPaintable(entity)) return entity;
		const withId = { ...entity, materialInstanceId: id };
		if (preview.materialFrame === undefined) return withId as SceneEntity;
		if (preview.materialFrame === null) {
			if ('materialFrame' in withId) {
				const { materialFrame: _dropped, ...rest } = withId;
				return rest as SceneEntity;
			}
			return withId as SceneEntity;
		}
		return { ...withId, materialFrame: preview.materialFrame } as SceneEntity;
	};
	const entities = scene.entities.map(applyFrameEntity);
	const assigned = new Set<string>();
	const replaced = (scene.surfaceFinishes ?? []).map((assignment) => {
		const key = `surface:${surfaceKey(assignment.surface)}`;
		assigned.add(key);
		if (!users.has(key)) return assignment;
		const withId: SceneSurfaceFinish = { ...assignment, finish: { materialInstanceId: id } };
		if (preview.materialFrame === undefined) return withId;
		if (preview.materialFrame === null) {
			const { materialFrame: _dropped, ...rest } = withId;
			return rest;
		}
		return { ...withId, materialFrame: preview.materialFrame };
	});
	// A face with no accepted Finish yet previews its first assignment too.
	const first: SceneSurfaceFinish[] = [];
	for (const user of preview.users) {
		if (!user.startsWith('surface:') || assigned.has(user)) continue;
		const surface = surfaceRefFromKey(user.slice('surface:'.length));
		if (surface !== null) first.push({ surface, finish: { materialInstanceId: id } });
	}
	const surfaceFinishes = first.length === 0 ? scene.surfaceFinishes : [...replaced, ...first];
	const previewed = {
		...scene,
		materials,
		entities,
		...(surfaceFinishes === undefined ? {} : { surfaceFinishes }),
	} as TS;
	return preview.alignment ? withAlignmentPreview(previewed, preview.alignment) : previewed;
}

/** The surface a `surfaceKey` names, or null when the key is not one. */
function surfaceRefFromKey(key: string): SceneSurfaceRef | null {
	let parts: unknown;
	try {
		parts = JSON.parse(key);
	} catch {
		return null;
	}
	if (!Array.isArray(parts) || !parts.every((part) => typeof part === 'string')) return null;
	const [kind, a, b] = parts as string[];
	const ref: SceneSurfaceRef | null =
		kind === 'wall-side' && a !== undefined && (b === 'left' || b === 'right')
			? { kind, wallId: a, side: b }
			: kind === 'room-floor' && a !== undefined
				? { kind, roomId: a }
				: kind === 'room-lid' && a !== undefined
					? { kind, roomId: a }
					: kind === 'region-face' &&
							a !== undefined &&
							(b === 'top' || b === 'underside' || b === 'edge')
						? { kind, regionId: a, face: b }
						: null;
	return ref !== null && surfaceKey(ref) === key ? ref : null;
}
