import type { CorrespondenceEntry, DomainPlanner, PlannerRequest } from '../f4/types';
import {
	allObjectDefinitionMemberIds,
	objectDefinitionOf,
	type SceneAssemblyEntity,
} from '../object-definition';
import { ShapeReader } from '../strict-shape';
import { replaceUnitData } from '../units/envelope';
import { prepared } from '../units/planning/experience/update';
import { reference, refuse } from '../units/planning/shared';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import type { ProjectEnvelope } from '../units/types';
import { readObjectDefinition } from '../units/validate/object-definition';
import {
	applyCreateRepeat,
	applyMakeBindingIndependent,
	applyMakeRepeatMemberIndependent,
	applyRemoveRepeat,
	applySetRepeatMemberSuppressed,
	applyUpdateParametric,
	applyUpdateRepeat,
	type ParametricOpContext,
} from './object-definition-parametric-ops';
import { writeDefinition } from './object-definition-planner';

export const EDIT_OBJECT_PARAMETRIC = 'edit-object-parametric';

function plan(request: PlannerRequest<ProjectEnvelope>) {
	const source = request.snapshot.domain.source;
	const scene = source.units.scene.data;
	const target = request.intent.targets[0];
	const sceneRevision = source.units.scene.header.contentRevision;
	if (
		request.intent.targets.length !== 1 ||
		target?.domain !== 'scene' ||
		target.subject.kind !== 'entity' ||
		target.location.kind !== 'project-root' ||
		target.instancePath.length ||
		target.capabilityId !== null ||
		target.revision.kind !== 'exact' ||
		target.revision.contentRevision !== sceneRevision
	) {
		return refuse('invalid-target', 'Choose a current Scene assembly.');
	}
	const root = scene.entities.find((entity) => entity.id === target.subject.id);
	if (root?.kind !== 'assembly') return refuse('missing-object', 'Choose an assembly.');
	const previous = objectDefinitionOf(source, root)?.objectDefinition;
	if (previous === undefined) {
		return refuse('missing-definition', 'The exact object definition is unavailable.');
	}
	if (
		scene.entities.some(
			(entity) =>
				entity.kind === 'assembly' &&
				entity.id !== root.id &&
				entity.definitionId === root.definitionId,
		)
	) {
		return refuse('shared-definition', 'This definition is used by more than one object.');
	}

	const reader = new ShapeReader();
	const payload = reader.object(request.intent.payload, '$.payload', [
		'action',
		'parameters',
		'bindings',
		'bindingId',
		'componentId',
		'repeatId',
		'memberId',
		'suppressed',
		'name',
		'origin',
		'axis',
		'spacing',
		'count',
		'template',
	]);
	if (payload === null) {
		return refuse('invalid-payload', 'Choose a parametric assembly operation.', reader.issues);
	}
	const action = reader.tag(payload.action, '$.payload.action', [
		'update-parametric',
		'make-binding-independent',
		'create-repeat',
		'update-repeat',
		'set-repeat-member-suppressed',
		'make-repeat-member-independent',
		'remove-repeat',
	] as const);
	if (action === null || reader.issues.length > 0) {
		return refuse(
			'invalid-payload',
			'Choose a supported parametric assembly operation.',
			reader.issues,
		);
	}

	const captured = [...request.intent.allocatedIds];
	function take(kind: string): string | null {
		const allocation = captured.shift();
		return allocation?.kind === kind ? allocation.id : null;
	}
	const revision = take('object-definition-revision');
	if (
		revision === null ||
		source.units.resources.data.resources.some((entry) => entry.contentRevision === revision)
	) {
		return refuse('invalid-allocation', 'Capture a fresh definition revision.');
	}

	const rootRef = reference('scene', 'entity', root.id, [], sceneRevision);
	const correspondence: CorrespondenceEntry[] = [
		{ relation: 'preserved', before: rootRef, after: rootRef },
	];
	const ctx: ParametricOpContext = {
		previous,
		existingMemberIds: new Set(allObjectDefinitionMemberIds(previous)),
		rootRef,
		correspondence,
		take,
		capturedRemaining: () => captured.length,
	};

	const result = (() => {
		switch (
			action as
				| 'update-parametric'
				| 'make-binding-independent'
				| 'create-repeat'
				| 'update-repeat'
				| 'set-repeat-member-suppressed'
				| 'make-repeat-member-independent'
				| 'remove-repeat'
		) {
			case 'update-parametric':
				return applyUpdateParametric(reader, payload, ctx);
			case 'make-binding-independent':
				return applyMakeBindingIndependent(reader, payload, ctx);
			case 'create-repeat':
				return applyCreateRepeat(reader, payload, ctx);
			case 'update-repeat':
				return applyUpdateRepeat(reader, payload, ctx);
			case 'set-repeat-member-suppressed':
				return applySetRepeatMemberSuppressed(reader, payload, ctx);
			case 'make-repeat-member-independent':
				return applyMakeRepeatMemberIndependent(reader, payload, ctx);
			case 'remove-repeat':
				return applyRemoveRepeat(reader, payload, ctx);
		}
	})();
	if (result.kind !== 'ok') return result;

	if (captured.length !== 0) {
		return refuse('invalid-allocation', 'Unexpected object identity allocations.');
	}
	const validated = readObjectDefinition(reader, result.definition, '$.definition');
	if (validated === null || reader.issues.length > 0) {
		return refuse(
			reader.issues[0]?.code ?? 'invalid-definition',
			reader.issues[0]?.message ?? 'Check the parametric object definition.',
			reader.issues,
		);
	}

	const nextRoot: SceneAssemblyEntity = { ...root, definitionRevision: revision };
	const entities = scene.entities.map((entry) => (entry.id === nextRoot.id ? nextRoot : entry));
	const candidate = writeDefinition(
		replaceUnitData(source, 'scene', { ...scene, entities }),
		nextRoot.definitionId,
		revision,
		validated,
	);
	return prepared(
		request,
		candidate,
		[
			{
				kind: `scene.object-definition.${action}`,
				subjectIds: [nextRoot.id],
				fields: ['entities'],
			},
			{
				kind: 'resource.object-definition.revised',
				subjectIds: [nextRoot.definitionId],
				fields: ['objectDefinition', 'lock'],
			},
		],
		correspondence,
	);
}

export function createObjectDefinitionParametricPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: 'scene.object-definition-parametric',
		kind: EDIT_OBJECT_PARAMETRIC,
		admission: { domain: 'scene', compound: false, units: false, resources: true },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare: plan,
	};
}
