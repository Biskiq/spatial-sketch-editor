/**
 * Read one Finish Card target from the accepted Stage snapshot: the shared
 * Finish, its users, recipes and role images. This is the Card's one target
 * inspection; the Card owns reach and write state only.
 */
import {
	finishKeyOfSurface,
	finishOf,
	finishRefOfKey,
	inspectFinish,
	isFinishPaintable,
	materialInstanceById,
	surfaceFinishFor,
} from '@portfolio/project-model/scene-planning';
import type { Hash, LocalImage, MapRole } from '@portfolio/project-model/materials';
import type {
	MaterialId,
	SceneEntity,
	SceneMaterialInstance,
} from '@portfolio/project-model/scene';
import { stageEnvelope } from '../stage/stage-adapter-host';
import type { StageReadSnapshot } from '../stage/accepted-read';
import { finishCardTargetKey, type FinishCardTarget, type Inspected } from './finish-card-contract';

export type FinishCardInspection =
	| Inspected
	| { kind: 'none' | 'model-own'; targetKey: string }
	| null;

export function inspectFinishTarget(input: {
	readonly shot: StageReadSnapshot;
	readonly target: FinishCardTarget;
	readonly labelForMaterial: (id: MaterialId) => string;
}): FinishCardInspection {
	const { shot, target, labelForMaterial } = input;
	const scene = shot.domain.scene;
	const targetKey = finishCardTargetKey(target);
	let key: string | null;
	let entity: SceneEntity | null = null;
	if (target.kind === 'entity') {
		entity = scene.entities.find((candidate) => candidate.id === target.entityId) ?? null;
		if (entity === null || !isFinishPaintable(entity)) return null;
		key = finishOf(entity, scene.materials);
	} else {
		const assignment = surfaceFinishFor(scene, target.surface);
		key = assignment === null ? null : finishKeyOfSurface(scene, assignment);
	}
	if (key === null) return { kind: 'none', targetKey };
	if (key === 'model-own') return { kind: 'model-own', targetKey };
	const ref = finishRefOfKey(key);
	if (ref === null || ref === 'model-own') return { kind: 'none', targetKey };
	const envelope = stageEnvelope(shot);
	const inspection = inspectFinish(envelope, ref, {
		labelForMaterial: (id) => labelForMaterial(id as MaterialId),
	});
	if (inspection === null) return { kind: 'none', targetKey };
	const instance: SceneMaterialInstance =
		'curated' in ref
			? {
					id: `curated:${ref.curated}`,
					name: labelForMaterial(ref.curated),
					base: { catalogue: ref.curated },
				}
			: (materialInstanceById(scene.materials, ref.project) as SceneMaterialInstance);
	const images: Partial<Record<MapRole, { readonly image: LocalImage; readonly hash: Hash }>> = {};
	for (const role of ['color', 'normal', 'roughness', 'metalness', 'occlusion'] as const) {
		const resolved = inspection.untreated?.maps[role]?.image ?? null;
		if (resolved !== null) images[role] = { image: resolved.source, hash: resolved.hash };
	}
	return {
		target,
		targetKey,
		ref,
		finishKey: key,
		instance,
		users: inspection.users,
		palette: scene.palette ?? [],
		recipes: scene.materialIndex?.definitions ?? new Map(),
		entityKind: entity === null ? null : (entity.kind as 'primitive' | 'form' | 'model'),
		images,
	};
}
