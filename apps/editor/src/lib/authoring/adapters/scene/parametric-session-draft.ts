import type { AuthoringIntent, F4JsonValue } from '@portfolio/project-model/f4';
import type { Vec3 } from '@portfolio/project-model/scene';
import {
	MAX_REPEAT_COUNT,
	createObjectDefinitionParametricPlanner,
	evaluateObjectDefinition,
	objectDefinitionOf,
	type EvaluatedObjectDefinition,
	type ObjectBinding,
	type ObjectBindingTarget,
	type ObjectDefinition,
	type ObjectLinearRepeat,
	type ObjectParameter,
	type ObjectRepeatAxis,
} from '@portfolio/project-model/scene-planning';
import { stageEnvelope, type StageReadSnapshot } from '$lib/authoring/stage/stage-adapter-host';
import { parametricIntent } from './assembly-parametric-commands';

export type ParametricTaskFocus =
	| { readonly kind: 'parameters'; readonly target?: ObjectBindingTarget }
	| { readonly kind: 'repeat'; readonly repeatId?: string; readonly componentId?: string };

export type RepeatDraft = {
	readonly mode: 'create' | 'edit';
	readonly repeatId: string;
	readonly sourceComponentId?: string;
	readonly name: string;
	readonly origin: Vec3;
	readonly axis: ObjectRepeatAxis;
	readonly spacing: number;
	readonly count: number;
	readonly template: ObjectLinearRepeat['template'];
	readonly members: ObjectLinearRepeat['members'];
};

export function buildInitialRepeatDraft(
	definition: ObjectDefinition,
	componentId: string | null,
	focus: ParametricTaskFocus | null,
): RepeatDraft | null {
	const repeats = definition.repeats ?? [];
	const targetRepeatId = focus?.kind === 'repeat' ? focus.repeatId : undefined;
	const targetComponentId =
		focus?.kind === 'repeat' ? (focus.componentId ?? componentId) : componentId;

	const existingRepeat =
		(targetRepeatId !== undefined ? repeats.find((r) => r.id === targetRepeatId) : undefined) ??
		(targetComponentId !== null
			? repeats.find((r) => r.members.some((m) => m.id === targetComponentId))
			: undefined) ??
		(targetComponentId === null ? repeats[0] : undefined);

	if (existingRepeat !== undefined) {
		return {
			mode: 'edit',
			repeatId: existingRepeat.id,
			name: existingRepeat.name,
			origin: [...existingRepeat.origin],
			axis: existingRepeat.axis,
			spacing: existingRepeat.spacing,
			count: existingRepeat.members.length,
			template: existingRepeat.template,
			members: existingRepeat.members.map((m) => ({ ...m })),
		};
	}

	const sourcePart =
		(targetComponentId !== null
			? definition.components.find((c) => c.id === targetComponentId)
			: undefined) ?? definition.components[0];
	if (sourcePart === undefined) return null;
	return {
		mode: 'create',
		repeatId: crypto.randomUUID(),
		sourceComponentId: sourcePart.id,
		name: `${sourcePart.name} repeat`,
		origin: [...sourcePart.position],
		axis: 'x',
		spacing: 0.25,
		count: 3,
		template: { rotation: [...sourcePart.rotation], leaf: sourcePart.leaf },
		members: [{ id: sourcePart.id, suppressed: false }],
	};
}

export function buildParametricIntent(input: {
	readonly snapshot: StageReadSnapshot;
	readonly rootId: string;
	readonly mode: 'parameters' | 'repeat';
	readonly baseDefinition: ObjectDefinition;
	readonly parameters: readonly ObjectParameter[];
	readonly bindings: readonly ObjectBinding[];
	readonly repeatDraft: RepeatDraft | null;
	readonly nextId: () => string;
}): AuthoringIntent | null {
	const { snapshot, rootId, mode, baseDefinition, parameters, bindings, repeatDraft, nextId } =
		input;
	if (mode === 'parameters') {
		const prevParamIds = new Set((baseDefinition.parameters ?? []).map((p) => p.id));
		const prevBindingIds = new Set((baseDefinition.bindings ?? []).map((b) => b.id));
		const allocations: AuthoringIntent['allocatedIds'][number][] = [];
		for (const p of parameters) {
			if (!prevParamIds.has(p.id)) allocations.push({ kind: 'object-parameter', id: p.id });
		}
		for (const b of bindings) {
			if (!prevBindingIds.has(b.id)) allocations.push({ kind: 'object-binding', id: b.id });
		}
		for (const repeat of baseDefinition.repeats ?? []) {
			const countBinding = bindings.find(
				(b) =>
					b.target.scope === 'repeat' &&
					b.target.repeatId === repeat.id &&
					b.target.port === 'count',
			);
			const countExpr = countBinding?.expression;
			if (countExpr?.kind === 'integer-parameter') {
				const param = parameters.find((p) => p.id === countExpr.parameterId);
				if (
					param?.type === 'integer' &&
					Number.isSafeInteger(param.value) &&
					param.value > repeat.members.length &&
					param.value <= MAX_REPEAT_COUNT
				) {
					for (let i = repeat.members.length; i < param.value; i += 1) {
						allocations.push({ kind: 'object-component', id: nextId() });
					}
				}
			}
		}
		return parametricIntent(
			snapshot,
			rootId,
			{ action: 'update-parametric', parameters, bindings } as unknown as F4JsonValue,
			allocations,
		);
	}

	if (repeatDraft === null) return null;
	if (repeatDraft.mode === 'create') {
		const safeCount = Number.isSafeInteger(repeatDraft.count)
			? Math.min(MAX_REPEAT_COUNT, Math.max(1, repeatDraft.count))
			: 1;
		const allocations = [
			{ kind: 'object-repeat', id: repeatDraft.repeatId },
			...Array.from({ length: Math.max(0, safeCount - 1) }, () => ({
				kind: 'object-component',
				id: nextId(),
			})),
		];
		return parametricIntent(
			snapshot,
			rootId,
			{
				action: 'create-repeat',
				componentId: repeatDraft.sourceComponentId ?? '',
				name: repeatDraft.name.trim(),
				axis: repeatDraft.axis,
				spacing: repeatDraft.spacing,
				count: repeatDraft.count,
			} as unknown as F4JsonValue,
			allocations,
		);
	}

	const safeCount = Number.isSafeInteger(repeatDraft.count)
		? Math.min(MAX_REPEAT_COUNT, Math.max(1, repeatDraft.count))
		: repeatDraft.members.length;
	const allocations = Array.from(
		{ length: Math.max(0, safeCount - repeatDraft.members.length) },
		() => ({ kind: 'object-component', id: nextId() }),
	);
	return parametricIntent(
		snapshot,
		rootId,
		{
			action: 'update-repeat',
			repeatId: repeatDraft.repeatId,
			name: repeatDraft.name.trim(),
			origin: repeatDraft.origin,
			axis: repeatDraft.axis,
			spacing: repeatDraft.spacing,
			count: repeatDraft.count,
			template: repeatDraft.template,
		} as unknown as F4JsonValue,
		allocations,
	);
}

export function prepareParametricPreview(input: {
	readonly snapshot: StageReadSnapshot;
	readonly rootId: string;
	readonly mode: 'parameters' | 'repeat';
	readonly baseDefinition: ObjectDefinition;
	readonly parameters: readonly ObjectParameter[];
	readonly bindings: readonly ObjectBinding[];
	readonly repeatDraft: RepeatDraft | null;
}): { readonly evaluated: EvaluatedObjectDefinition | null; readonly refusal: string | null } {
	let seq = 0;
	const previewId = () => `preview-${seq++}-${crypto.randomUUID()}`;
	const rawIntent = buildParametricIntent({ ...input, nextId: previewId });
	if (rawIntent === null) return { evaluated: null, refusal: 'No repeat selected.' };
	const intent: AuthoringIntent = {
		...rawIntent,
		allocatedIds: rawIntent.allocatedIds.map((entry, idx) =>
			idx === 0 && entry.kind === 'object-definition-revision'
				? { kind: 'object-definition-revision', id: previewId() }
				: entry,
		),
	};
	const outcome = createObjectDefinitionParametricPlanner().prepare({
		snapshot: {
			acceptedRevision: input.snapshot.acceptedRevision,
			sourceContentId: input.snapshot.sourceContentId,
			sourceKind: input.snapshot.sourceKind,
			sourceVersion: input.snapshot.sourceVersion,
			domain: {
				identity: {
					acceptedRevision: input.snapshot.acceptedRevision,
					sourceContentId: input.snapshot.sourceContentId,
				},
				source: stageEnvelope(input.snapshot),
			},
		},
		intent,
		capturedInputs: intent.capturedInputs,
		allocatedIds: intent.allocatedIds,
	});
	if (outcome.kind === 'rejected') {
		if (outcome.code === 'no_op') {
			const baseline = evaluateObjectDefinition(input.baseDefinition);
			return baseline.kind === 'evaluated'
				? { evaluated: baseline, refusal: null }
				: { evaluated: null, refusal: baseline.message };
		}
		return { evaluated: null, refusal: outcome.message };
	}
	const nextRoot = outcome.candidate.source.units.scene.data.entities.find(
		(entity) => entity.id === input.rootId,
	);
	const nextDef =
		nextRoot?.kind === 'assembly'
			? objectDefinitionOf(outcome.candidate.source, nextRoot)?.objectDefinition
			: undefined;
	if (nextDef === undefined) {
		return { evaluated: null, refusal: 'Check the parametric object definition.' };
	}
	const evaluated = evaluateObjectDefinition(nextDef);
	return evaluated.kind === 'evaluated'
		? { evaluated, refusal: null }
		: { evaluated: null, refusal: evaluated.message };
}
