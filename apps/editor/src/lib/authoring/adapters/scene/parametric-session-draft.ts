import type { Vec3 } from '@portfolio/project-model/scene';
import {
	MAX_REPEAT_COUNT,
	MIN_REPEAT_SPACING_METERS,
	normalizeObjectDefinition,
	type ObjectBinding,
	type ObjectBindingTarget,
	type ObjectDefinition,
	type ObjectLinearRepeat,
	type ObjectParameter,
	type ObjectRepeatAxis,
} from '@portfolio/project-model/scene-planning';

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

export function buildParametricCandidate(
	mode: 'parameters' | 'repeat',
	baseDefinition: ObjectDefinition,
	parameters: readonly ObjectParameter[],
	bindings: readonly ObjectBinding[],
	repeatDraft: RepeatDraft | null,
): { readonly definition: ObjectDefinition | null; readonly refusal: string | null } {
	if (mode === 'parameters') {
		const paramIds = new Set(parameters.map((p) => p.id));
		for (const prev of baseDefinition.parameters ?? []) {
			if (paramIds.has(prev.id)) continue;
			const used = bindings.filter((b) =>
				b.expression.kind === 'integer-parameter'
					? b.expression.parameterId === prev.id
					: b.expression.terms.some((t) => t.parameterId === prev.id),
			);
			if (used.length > 0) {
				return {
					definition: null,
					refusal: `Parameter "${prev.name}" is still used by ${used.length} binding(s); remove or update them before Apply.`,
				};
			}
		}
		const nextRepeats: ObjectLinearRepeat[] = [];
		for (const repeat of baseDefinition.repeats ?? []) {
			const countBinding = bindings.find(
				(b) =>
					b.target.scope === 'repeat' &&
					b.target.repeatId === repeat.id &&
					b.target.port === 'count',
			);
			const countExpr = countBinding?.expression;
			if (countExpr?.kind === 'integer-parameter') {
				const p = parameters.find((param) => param.id === countExpr.parameterId);
				if (p?.type === 'integer') {
					if (!Number.isSafeInteger(p.value) || p.value < 1 || p.value > MAX_REPEAT_COUNT) {
						return {
							definition: null,
							refusal: `Repeat count must be an integer in [1, ${MAX_REPEAT_COUNT}].`,
						};
					}
					const members =
						p.value <= repeat.members.length
							? repeat.members.slice(0, p.value)
							: [
									...repeat.members,
									...Array.from({ length: p.value - repeat.members.length }, (_, idx) => ({
										id: `preview-${repeat.id}-${repeat.members.length + idx}`,
										suppressed: false,
									})),
								];
					nextRepeats.push({ ...repeat, members });
					continue;
				}
			}
			nextRepeats.push(repeat);
		}
		return {
			definition: normalizeObjectDefinition({
				components: baseDefinition.components,
				parameters,
				bindings,
				repeats: nextRepeats,
			}),
			refusal: null,
		};
	}

	if (repeatDraft === null) return { definition: null, refusal: 'No repeat selected.' };
	if (!repeatDraft.name.trim()) return { definition: null, refusal: 'Name the repeat.' };
	if (!Number.isFinite(repeatDraft.spacing) || repeatDraft.spacing < MIN_REPEAT_SPACING_METERS) {
		return {
			definition: null,
			refusal: `Spacing must be at least ${MIN_REPEAT_SPACING_METERS} m.`,
		};
	}
	if (
		!Number.isSafeInteger(repeatDraft.count) ||
		repeatDraft.count < 1 ||
		repeatDraft.count > MAX_REPEAT_COUNT
	) {
		return {
			definition: null,
			refusal: `Count must be an integer in [1, ${MAX_REPEAT_COUNT}].`,
		};
	}
	if (repeatDraft.mode === 'create') {
		const hasBindings = (baseDefinition.bindings ?? []).some(
			(b) =>
				b.target.scope === 'component' && b.target.componentId === repeatDraft.sourceComponentId,
		);
		if (hasBindings) {
			return {
				definition: null,
				refusal: 'Make this part’s bound ports independent before creating a repeat.',
			};
		}
		const members = Array.from({ length: repeatDraft.count }, (_, index) => ({
			id: index === 0 ? repeatDraft.sourceComponentId! : `preview-${repeatDraft.repeatId}-${index}`,
			suppressed: false,
		}));
		const repeat: ObjectLinearRepeat = {
			id: repeatDraft.repeatId,
			name: repeatDraft.name.trim(),
			template: repeatDraft.template,
			origin: repeatDraft.origin,
			axis: repeatDraft.axis,
			spacing: repeatDraft.spacing,
			members,
		};
		return {
			definition: normalizeObjectDefinition({
				...baseDefinition,
				components: baseDefinition.components.filter(
					(c) => c.id !== repeatDraft.sourceComponentId,
				),
				repeats: [...(baseDefinition.repeats ?? []), repeat],
			}),
			refusal: null,
		};
	}

	const members =
		repeatDraft.count <= repeatDraft.members.length
			? repeatDraft.members.slice(0, repeatDraft.count)
			: [
					...repeatDraft.members,
					...Array.from({ length: repeatDraft.count - repeatDraft.members.length }, (_, idx) => ({
						id: `preview-${repeatDraft.repeatId}-${repeatDraft.members.length + idx}`,
						suppressed: false,
					})),
				];
	const updatedRepeat: ObjectLinearRepeat = {
		id: repeatDraft.repeatId,
		name: repeatDraft.name.trim(),
		template: repeatDraft.template,
		origin: repeatDraft.origin,
		axis: repeatDraft.axis,
		spacing: repeatDraft.spacing,
		members,
	};
	return {
		definition: normalizeObjectDefinition({
			...baseDefinition,
			repeats: (baseDefinition.repeats ?? []).map((r) =>
				r.id === repeatDraft.repeatId ? updatedRepeat : r,
			),
		}),
		refusal: null,
	};
}
