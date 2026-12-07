import type {
	StageAdapterBinding,
	StageAdapterServices,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageScene } from '$lib/authoring/stage/stage-adapter-host';
import { sceneClusterById, sceneMemberEraseNotice } from '../../scene/selection-target';
import {
	assemblyPartOf,
	changeAssemblyPart,
	duplicateAssembly,
	promoteObject,
} from './assembly-commands';
import { groupCardActions } from './group-card';
import { deleteSceneObject, duplicateSceneObject } from './object-card';
import { isSceneObjectEntity } from './object-marks';
import {
	SCENE_PARAMETERS_TASK,
	SCENE_PROFILE_REVISION_ACTION,
	SCENE_PROFILE_REVISION_TASK,
	SCENE_REPEAT_TASK,
	SCENE_REVOLVE_REVISION_ACTION,
	SCENE_REVOLVE_REVISION_TASK,
} from './scene-task-ids';
import { requestParametricFocus } from './parametric-session';

function reportOutcome(result: { kind: string; message?: string }) {
	return result.kind === 'refused'
		? { kind: 'refused' as const, message: result.message ?? 'The edit was refused.' }
		: { kind: 'accepted' as const };
}

function assemblyPartCardActions(
	services: StageAdapterServices,
	entityId: string,
	part: NonNullable<ReturnType<typeof assemblyPartOf>>,
) {
	if (part.kind !== 'literal') {
		return [
			{
				id: 'scene-repeat-edit',
				label: 'Edit repeat',
				group: 'primary' as const,
				inline: true,
				async run() {
					requestParametricFocus({
						kind: 'repeat',
						...(part.repeatId === undefined ? {} : { repeatId: part.repeatId }),
						componentId: part.part.id,
					});
					const result = services.stage.openContributedTask(SCENE_REPEAT_TASK, 'scene');
					return result.kind === 'opened'
						? { kind: 'accepted' as const }
						: { kind: 'refused' as const, message: result.message };
				},
			},
		];
	}
	const isRevolvePart = part.part.leaf.form.generator.kind === 'revolve';
	return [
		{
			id: isRevolvePart ? SCENE_REVOLVE_REVISION_ACTION : SCENE_PROFILE_REVISION_ACTION,
			label: isRevolvePart ? 'Edit revolve' : 'Edit outline',
			group: 'primary' as const,
			inline: true,
			async run() {
				const result = services.stage.openContributedTask(
					isRevolvePart ? SCENE_REVOLVE_REVISION_TASK : SCENE_PROFILE_REVISION_TASK,
					'scene',
				);
				return result.kind === 'opened'
					? { kind: 'accepted' as const }
					: { kind: 'refused' as const, message: result.message };
			},
		},
		...(services.stage.postureScoped()
			? [
					{
						id: 'scene-part-repeat',
						label: 'Repeat part',
						group: 'secondary' as const,
						async run() {
							requestParametricFocus({ kind: 'repeat', componentId: part.part.id });
							const result = services.stage.openContributedTask(SCENE_REPEAT_TASK, 'scene');
							return result.kind === 'opened'
								? { kind: 'accepted' as const }
								: { kind: 'refused' as const, message: result.message };
						},
					},
				]
			: []),
		{
			id: 'scene-part-duplicate',
			label: 'Duplicate part',
			group: 'secondary' as const,
			async run() {
				return reportOutcome(
					await changeAssemblyPart(
						services,
						services.stage.snapshot(),
						entityId,
						part.part.id,
						'duplicate-part',
					),
				);
			},
		},
		{
			id: 'scene-part-remove',
			label: 'Remove part',
			destructive: true,
			async run() {
				return reportOutcome(
					await changeAssemblyPart(
						services,
						services.stage.snapshot(),
						entityId,
						part.part.id,
						'remove',
					),
				);
			},
		},
	];
}

export function sceneCardActions(
	services: StageAdapterServices,
	subject: Parameters<NonNullable<StageAdapterBinding['cardActions']>>[0],
) {
	if (subject.reference?.domain !== 'scene') return [];
	// Read the live accepted source: an immediate command can install a
	// copy whose action row is requested before the next binding rebuild.
	const snapshot = services.stage.snapshot();
	const scene = stageScene(snapshot);
	if (subject.reference.subject.kind === 'cluster') {
		const cluster = sceneClusterById(scene, subject.reference.subject.id);
		return cluster === null ? [] : groupCardActions(services, cluster);
	}
	const entity = scene.entities.find((entity) => entity.id === subject.sourceId);
	if (entity === undefined) return [];
	if (!isSceneObjectEntity(entity) && entity.kind !== 'assembly') return [];
	const componentId = subject.reference.componentId;
	const part =
		entity.kind === 'assembly' && componentId !== null
			? assemblyPartOf(snapshot, entity.id, componentId)
			: null;
	if (part !== null) return assemblyPartCardActions(services, entity.id, part);
	const report = reportOutcome;
	// Immediate commands sit beside the object writer’s exact fields.
	const studio = services.objectStudio;
	return [
		// The scoped root's generator revision is a Studio task; the World offers
		// the same form's Edit in Studio action instead.
		...(entity.kind === 'form' && services.stage.postureScoped()
			? [
					entity.form.generator.kind === 'revolve'
						? {
								id: SCENE_REVOLVE_REVISION_ACTION,
								label: 'Edit revolve',
								compactLabel: 'Revolve',
								group: 'primary' as const,
								inline: true,
								detail: `Revise ${entity.name}'s keyed meridian, axis and diameter. Nothing changes until Apply.`,
								async run() {
									const opened = services.stage.openContributedTask(
										SCENE_REVOLVE_REVISION_TASK,
										'scene',
									);
									return opened.kind === 'opened'
										? { kind: 'accepted' as const }
										: { kind: 'refused' as const, message: opened.message };
								},
							}
						: {
								id: SCENE_PROFILE_REVISION_ACTION,
								label: 'Edit outline',
								compactLabel: 'Outline',
								group: 'primary' as const,
								inline: true,
								detail: `Revise ${entity.name}'s existing outline anchors and extent. Nothing changes until Apply.`,
								async run() {
									const opened = services.stage.openContributedTask(
										SCENE_PROFILE_REVISION_TASK,
										'scene',
									);
									return opened.kind === 'opened'
										? { kind: 'accepted' as const }
										: { kind: 'refused' as const, message: opened.message };
								},
							},
				]
			: []),
		// Studio edits a native form only; imported models and primitives have no Studio.
		...((entity.kind === 'form' || entity.kind === 'assembly') &&
		studio !== undefined &&
		studio.available()
			? [
					{
						id: 'scene-object-edit-in-studio',
						label: 'Edit in Studio',
						compactLabel: 'Studio',
						group: 'primary' as const,
						// Directly discoverable in the Card foot, not only behind the overflow.
						inline: true,
						detail: `Open ${entity.name} in Object Studio. Nothing changes until you edit.`,
						async run() {
							const outcome = studio.edit(entity.id);
							return outcome.kind === 'entered'
								? { kind: 'accepted' as const }
								: { kind: 'refused' as const, message: outcome.message };
						},
					},
				]
			: []),
		...(entity.kind === 'form' &&
		entity.materialInstanceId === undefined &&
		entity.rotation[0] === 0 &&
		entity.rotation[2] === 0
			? [
					{
						id: 'scene-object-promote',
						label: 'Make assembly',
						group: 'secondary' as const,
						detail: 'Keep this object in place and make its form the first part.',
						async run() {
							return report(await promoteObject(services, entity.id));
						},
					},
				]
			: []),
		...(entity.kind === 'assembly' && services.stage.postureScoped()
			? [
					{
						id: 'scene-object-parameters',
						label: 'Parameters',
						group: 'primary' as const,
						inline: true,
						detail: 'Define typed parameters and affine bindings for this assembly.',
						async run() {
							requestParametricFocus({ kind: 'parameters' });
							const opened = services.stage.openContributedTask(SCENE_PARAMETERS_TASK, 'scene');
							return opened.kind === 'opened'
								? { kind: 'accepted' as const }
								: { kind: 'refused' as const, message: opened.message };
						},
					},
				]
			: []),
		...(entity.kind === 'assembly'
			? [
					{
						id: 'scene-object-save-to-my-objects',
						label: 'Save to My Objects',
						group: 'secondary' as const,
						detail: 'Save this object’s part source as an immutable item.',
						async run() {
							const { saveObjectDefinitionToMyObjects } = await import(
								'./library/object-definition-save'
							);
							return saveObjectDefinitionToMyObjects(services, entity.id);
						},
					},
				]
			: []),
		{
			id: 'scene-object-duplicate',
			label: 'Duplicate',
			// Not destructive: a copy is added and Undo removes it. It sits in the
			// Card's More disclosure, so Delete is the one destructive control.
			group: 'secondary' as const,
			detail: `Add one copy of ${entity.name} at +0.5 m X/Z. Undo removes it.`,
			async run() {
				return entity.kind === 'assembly'
					? report(await duplicateAssembly(services, entity.id))
					: duplicateSceneObject(services, services.stage.snapshot(), entity.id);
			},
		},
		{
			id: 'scene-object-delete',
			label: 'Delete object',
			destructive: true,
			detail: `Remove ${entity.name}.${sceneMemberEraseNotice(scene, entity.id)} Undo restores it.`,
			async run() {
				return deleteSceneObject(services, services.stage.snapshot(), entity.id);
			},
		},
	];
}
