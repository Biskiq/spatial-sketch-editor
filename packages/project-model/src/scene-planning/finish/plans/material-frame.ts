/**
 * 3D material frame assignment for craft-family Finishes (C1).
 *
 * Sets or resets (`null` / `family-default`) `materialFrame` on selected
 * Scene entities or Layout surfaces. Refuses targets whose current Finish is
 * not a craft family (`solid-wood/v1`, `craft-surface/v1`) so 2D PBR families
 * keep their existing mapping/alignment authority.
 */
import { resolveLayoutSurface, surfaceKey, surfaceLevelId } from '@portfolio/layout-core/plan';
import {
	isDefaultMaterialFrame,
	readMaterialFrameBinding,
	type MaterialFrameBinding,
} from '../../../materials/material-frame';
import { familyBindsMaterialFrame, materialFamily } from '../../../materials/family';
import type { SceneEntity, SceneSurfaceFinish } from '../../../scene';
import { type Result, type FinishPlanContext } from '../context';
import { isFinishPaintable } from '../model';
import { materialRecipesOf, refuse } from '../shared';
import { readEntityIdList } from '../payload';
import { readSurfaceRefs, sortedSurfaceFinishes, surfaceTargetComponent } from '../targets';
import { sceneEntityTargetProblem } from '../../intent-payload';
import { sameSceneValues } from '../../record-scope';
import type { CameraFreeSceneDocument as SceneDocument } from '../../../units/types';

function targetFinishProfile(
	scene: SceneDocument,
	recipes: ReadonlyMap<string, import('../../../materials/types').Recipe>,
	materialInstanceId: string | undefined,
): string | null {
	if (materialInstanceId === undefined) return 'pbr-metallic-roughness/v1';
	const instance = scene.materials.find((m) => m.id === materialInstanceId);
	if (instance === undefined || 'catalogue' in instance.base) return 'pbr-metallic-roughness/v1';
	return recipes.get(instance.base.material)?.profile ?? null;
}

export function planSceneMaterialFrameSet(context: FinishPlanContext): Result {
	const { request, envelope, before, header, reader, complete } = context;
	const payload = reader.object(request.intent.payload, '$.payload', [
		'materialFrame',
		'entityIds',
		'surfaces',
	]);
	if (payload === null) {
		return refuse(reader.issues[0]?.message ?? 'Material frame update needs a payload.');
	}
	let nextFrame: MaterialFrameBinding | undefined;
	if (payload.materialFrame !== null && payload.materialFrame !== undefined) {
		const read = readMaterialFrameBinding(payload.materialFrame, '$.payload.materialFrame');
		if (!read.success) {
			return refuse(
				read.issues[0]?.action ?? 'The material frame binding is invalid.',
				read.issues[0]?.code ?? 'invalid-value',
			);
		}
		if (!isDefaultMaterialFrame(read.frame)) nextFrame = read.frame;
	}

	const entityIds =
		payload.entityIds === undefined
			? []
			: readEntityIdList(reader, payload.entityIds, '$.payload.entityIds', true);
	const surfaces =
		payload.surfaces === undefined
			? []
			: readSurfaceRefs(reader, payload.surfaces, '$.payload.surfaces');
	if (entityIds === null || surfaces === null || reader.issues.length > 0) {
		return refuse(reader.issues[0]?.message ?? 'Material frame targets are invalid.');
	}
	if (entityIds.length + surfaces.length === 0) {
		return refuse('Specify at least one entity or surface.', 'invalid-target');
	}
	if (request.intent.targets.length !== entityIds.length + surfaces.length) {
		return refuse('Targets must match entityIds and surfaces exactly.', 'invalid-target');
	}

	const recipes = materialRecipesOf(envelope);
	const entitySet = new Set(entityIds);
	for (const [index, entityId] of entityIds.entries()) {
		const problem = sceneEntityTargetProblem(
			request.intent.targets[index]!,
			entityId,
			header.contentRevision,
		);
		if (problem !== null) return refuse(problem.message, 'invalid-target');
		const entity = before.entities.find((e) => e.id === entityId);
		if (entity === undefined) {
			return refuse('That object is not in the current revision.', 'unknown-entity');
		}
		if (!isFinishPaintable(entity)) {
			return refuse('That object cannot carry a material frame.', 'not-paintable');
		}
		const profile = targetFinishProfile(before, recipes, entity.materialInstanceId);
		if (!familyBindsMaterialFrame(materialFamily(profile))) {
			return refuse(
				'3D material frames are only admitted on solid-wood and craft-surface Finishes.',
				'material-frame-unsupported-family',
			);
		}
	}

	const layout = envelope.units.layout;
	const surfaceKeys = new Set<string>();
	const existingSurfaces = new Map(
		(before.surfaceFinishes ?? []).map((entry) => [surfaceKey(entry.surface), entry]),
	);
	for (const [index, surface] of surfaces.entries()) {
		const target = request.intent.targets[entityIds.length + index]!;
		const expected = surfaceTargetComponent(surface);
		if (
			target.domain !== 'layout' ||
			target.subject.kind !== expected.kind ||
			target.subject.id !== expected.id ||
			target.componentId !== expected.componentId ||
			target.capabilityId !== null ||
			target.instancePath.length !== 0 ||
			target.revision.kind !== 'exact' ||
			target.revision.contentRevision !== layout.header.contentRevision ||
			target.location.kind !== 'layout-location' ||
			target.location.levelId !== surfaceLevelId(layout.data, surface) ||
			target.location.structureInstancePath.length !== 0
		) {
			return refuse('Need an exact qualified reference for each surface.', 'invalid-target');
		}
		if (resolveLayoutSurface(layout.data, surface) !== 'present') {
			return refuse('That surface changed. Try again.', 'surface_not_present');
		}
		const key = surfaceKey(surface);
		const current = existingSurfaces.get(key);
		const instanceId =
			current !== undefined && 'materialInstanceId' in current.finish
				? current.finish.materialInstanceId
				: undefined;
		if (
			!familyBindsMaterialFrame(materialFamily(targetFinishProfile(before, recipes, instanceId)))
		) {
			return refuse(
				'3D material frames are only admitted on solid-wood and craft-surface Finishes.',
				'material-frame-unsupported-family',
			);
		}
		surfaceKeys.add(key);
	}

	const changedEntityIds: string[] = [];
	const entities: SceneEntity[] = before.entities.map((entity) => {
		if (!entitySet.has(entity.id) || !isFinishPaintable(entity)) return entity;
		const currentFrame = 'materialFrame' in entity ? entity.materialFrame : undefined;
		if (sameSceneValues(currentFrame ?? null, nextFrame ?? null)) return entity;
		changedEntityIds.push(entity.id);
		if (nextFrame === undefined) {
			if ('materialFrame' in entity) {
				const { materialFrame: _dropped, ...rest } = entity;
				return rest as SceneEntity;
			}
			return entity;
		}
		return { ...entity, materialFrame: nextFrame } as SceneEntity;
	});

	const changedSurfaceKeys: string[] = [];
	for (const key of surfaceKeys) {
		const current = existingSurfaces.get(key)!;
		if (sameSceneValues(current.materialFrame ?? null, nextFrame ?? null)) continue;
		changedSurfaceKeys.push(key);
		if (nextFrame === undefined) {
			const { materialFrame: _dropped, ...rest } = current;
			existingSurfaces.set(key, rest as SceneSurfaceFinish);
		} else {
			existingSurfaces.set(key, { ...current, materialFrame: nextFrame });
		}
	}

	if (changedEntityIds.length === 0 && changedSurfaceKeys.length === 0) {
		return refuse('Those targets already have that material frame.', 'no-change');
	}

	const surfaceFinishes = sortedSurfaceFinishes(existingSurfaces);
	const after: SceneDocument = {
		...before,
		entities,
		...(surfaceFinishes.length === 0 ? {} : { surfaceFinishes }),
	};
	return complete(
		after,
		{
			...(changedEntityIds.length === 0
				? {}
				: { changedEntityIds, changedEntityFields: ['materialFrame'] }),
			...(changedSurfaceKeys.length === 0
				? {}
				: { surfaceFinishes: { changedKeys: changedSurfaceKeys } }),
		},
		[...changedEntityIds, ...changedSurfaceKeys],
		['materialFrame'],
	);
}
