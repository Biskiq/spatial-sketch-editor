import type { AuthoringIntent } from '@portfolio/project-model/f4';
import type { Vec3 } from '@portfolio/project-model/scene';
import {
	EDIT_OBJECT_PARAMETRIC,
	type ObjectBinding,
	type ObjectLinearRepeat,
	type ObjectParameter,
	type ObjectRepeatAxis,
} from '@portfolio/project-model/scene-planning';
import type {
	StageAdapterServices,
	StageReadSnapshot,
} from '$lib/authoring/stage/stage-adapter-host';
import { assemblyOf, objectPartReference, selectObjectPart } from './assembly-commands';

function allocate(kind: string, id: string = crypto.randomUUID()) {
	return { kind, id };
}

export function parametricIntent(
	snapshot: StageReadSnapshot,
	rootId: string,
	payload: AuthoringIntent['payload'],
	allocations: AuthoringIntent['allocatedIds'] = [],
): AuthoringIntent {
	return {
		version: 1,
		kind: EDIT_OBJECT_PARAMETRIC,
		operationId: crypto.randomUUID(),
		expectedRevision: snapshot.acceptedRevision,
		targets: [objectPartReference(snapshot, rootId, null)],
		payload,
		capturedInputs: [],
		allocatedIds: [allocate('object-definition-revision'), ...allocations],
	};
}

export async function updateAssemblyParametric(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	parameters: readonly ObjectParameter[],
	bindings: readonly ObjectBinding[],
) {
	const assembly = assemblyOf(snapshot, rootId);
	if (assembly === null) return { kind: 'refused' as const, message: 'The object is unavailable.' };
	const prevParamIds = new Set((assembly.definition.parameters ?? []).map((p) => p.id));
	const prevBindingIds = new Set((assembly.definition.bindings ?? []).map((b) => b.id));
	const allocations: AuthoringIntent['allocatedIds'][number][] = [];
	for (const p of parameters) {
		if (!prevParamIds.has(p.id)) allocations.push(allocate('object-parameter', p.id));
	}
	for (const b of bindings) {
		if (!prevBindingIds.has(b.id)) allocations.push(allocate('object-binding', b.id));
	}
	for (const repeat of assembly.definition.repeats ?? []) {
		const countBinding = bindings.find(
			(b) =>
				b.target.scope === 'repeat' && b.target.repeatId === repeat.id && b.target.port === 'count',
		);
		const expr = countBinding?.expression;
		if (expr?.kind === 'integer-parameter') {
			const param = parameters.find((p) => p.id === expr.parameterId);
			if (param?.type === 'integer' && param.value > repeat.members.length) {
				for (let i = repeat.members.length; i < param.value; i += 1) {
					allocations.push(allocate('object-component'));
				}
			}
		}
	}
	return services.authoring.accept(
		parametricIntent(
			snapshot,
			rootId,
			{ action: 'update-parametric', parameters, bindings },
			allocations,
		),
	);
}

export async function makeBindingIndependent(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	bindingId: string,
) {
	return services.authoring.accept(
		parametricIntent(snapshot, rootId, { action: 'make-binding-independent', bindingId }),
	);
}

export async function createAssemblyRepeat(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	input: {
		readonly componentId: string;
		readonly name: string;
		readonly axis: ObjectRepeatAxis;
		readonly spacing: number;
		readonly count: number;
	},
) {
	const repeatId = allocate('object-repeat');
	const newMembers = Array.from({ length: Math.max(0, input.count - 1) }, () =>
		allocate('object-component'),
	);
	return services.authoring.accept(
		parametricIntent(snapshot, rootId, { action: 'create-repeat', ...input }, [
			repeatId,
			...newMembers,
		]),
	);
}

export async function updateAssemblyRepeat(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	input: {
		readonly repeatId: string;
		readonly name: string;
		readonly origin: Vec3;
		readonly axis: ObjectRepeatAxis;
		readonly spacing: number;
		readonly count: number;
		readonly template: ObjectLinearRepeat['template'];
	},
) {
	const assembly = assemblyOf(snapshot, rootId);
	const previous = assembly?.definition.repeats?.find((r) => r.id === input.repeatId);
	const extra = previous === undefined ? 0 : Math.max(0, input.count - previous.members.length);
	const newMembers = Array.from({ length: extra }, () => allocate('object-component'));
	return services.authoring.accept(
		parametricIntent(snapshot, rootId, { action: 'update-repeat', ...input }, newMembers),
	);
}

export async function setRepeatMemberSuppressed(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	repeatId: string,
	memberId: string,
	suppressed: boolean,
) {
	return services.authoring.accept(
		parametricIntent(snapshot, rootId, {
			action: 'set-repeat-member-suppressed',
			repeatId,
			memberId,
			suppressed,
		}),
	);
}

export async function makeRepeatMemberIndependent(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	repeatId: string,
	memberId: string,
) {
	const newComponent = allocate('object-component');
	const outcome = await services.authoring.accept(
		parametricIntent(
			snapshot,
			rootId,
			{ action: 'make-repeat-member-independent', repeatId, memberId },
			[newComponent],
		),
	);
	if (outcome.kind === 'installed') {
		selectObjectPart(services, rootId, newComponent.id);
	}
	return outcome;
}

export async function removeAssemblyRepeat(
	services: StageAdapterServices,
	snapshot: StageReadSnapshot,
	rootId: string,
	repeatId: string,
) {
	const outcome = await services.authoring.accept(
		parametricIntent(snapshot, rootId, { action: 'remove-repeat', repeatId }),
	);
	if (outcome.kind === 'installed') {
		selectObjectPart(services, rootId, null);
	}
	return outcome;
}
