import type { CorrespondenceEntry } from '../f4/types';
import {
	MAX_OBJECT_COMPONENTS,
	MAX_REPEAT_COUNT,
	bindingTargetKey,
	evaluateObjectDefinition,
	normalizeObjectDefinition,
	type ObjectComponent,
	type ObjectDefinition,
	type ObjectLinearRepeat,
	type ObjectRepeatAxis,
	type ObjectRepeatMember,
} from '../object-definition';
import type { ShapeReader } from '../strict-shape';
import { reference, refuse } from '../units/planning/shared';
import {
	readObjectBindings,
	readObjectLeaf,
	readObjectParameters,
} from '../units/validate/object-definition-parametric';
import { sameSceneValues } from './record-scope';

export type ParametricOpContext = {
	readonly previous: ObjectDefinition;
	readonly existingMemberIds: Set<string>;
	readonly rootRef: ReturnType<typeof reference>;
	readonly correspondence: CorrespondenceEntry[];
	readonly take: (kind: string) => string | null;
	readonly capturedRemaining: () => number;
};

type OpResult =
	| { readonly kind: 'ok'; readonly definition: ObjectDefinition }
	| ReturnType<typeof refuse>;

function reconcileRepeatMembers(
	repeat: ObjectLinearRepeat,
	nextCount: number,
	usedMemberIds: Set<string>,
	take: (kind: string) => string | null,
	rootRef: ReturnType<typeof reference>,
	correspondence: CorrespondenceEntry[],
):
	| { readonly kind: 'ok'; readonly members: readonly ObjectRepeatMember[] }
	| ReturnType<typeof refuse> {
	if (!Number.isSafeInteger(nextCount) || nextCount < 1 || nextCount > MAX_REPEAT_COUNT) {
		return refuse(
			'repeat-member-count',
			`Repeat count must be an integer in [1, ${MAX_REPEAT_COUNT}].`,
		);
	}
	if (nextCount === repeat.members.length) {
		return { kind: 'ok', members: repeat.members };
	}
	if (nextCount < repeat.members.length) {
		for (const member of repeat.members.slice(nextCount)) {
			if (!member.suppressed) {
				correspondence.push({
					relation: 'retired',
					before: { ...rootRef, componentId: member.id },
					after: null,
				});
			}
		}
		return { kind: 'ok', members: repeat.members.slice(0, nextCount) };
	}
	const members = [...repeat.members];
	for (let i = repeat.members.length; i < nextCount; i += 1) {
		const id = take('object-component');
		if (!id || usedMemberIds.has(id)) {
			return refuse(
				'invalid-allocation',
				'Capture a fresh, unused member ID when increasing repeat count.',
			);
		}
		usedMemberIds.add(id);
		members.push({ id, suppressed: false });
		correspondence.push({
			relation: 'created',
			before: null,
			after: { ...rootRef, componentId: id },
		});
	}
	return { kind: 'ok', members };
}

export function applyUpdateParametric(
	reader: ShapeReader,
	payload: Record<string, unknown>,
	ctx: ParametricOpContext,
): OpResult {
	const { previous, existingMemberIds, rootRef, correspondence, take, capturedRemaining } = ctx;
	const parameters = readObjectParameters(reader, payload.parameters, '$.payload.parameters');
	if (parameters === null || reader.issues.length > 0) {
		return refuse('invalid-parameters', 'Check the parameter definitions.', reader.issues);
	}
	const prevParamIds = new Set((previous.parameters ?? []).map((p) => p.id));
	for (const param of parameters) {
		if (!prevParamIds.has(param.id) && take('object-parameter') !== param.id) {
			return refuse('invalid-allocation', 'Capture a fresh parameter ID for each new parameter.');
		}
	}
	const nextParamIds = new Set(parameters.map((p) => p.id));
	const rawBindings = Array.isArray(payload.bindings) ? payload.bindings : null;
	if (rawBindings === null) return refuse('invalid-bindings', 'Bindings must be an array.');

	for (const prevParam of previous.parameters ?? []) {
		if (nextParamIds.has(prevParam.id)) continue;
		const uses = rawBindings.filter((entry) => {
			if (typeof entry !== 'object' || entry === null) return false;
			const expr = (entry as Record<string, unknown>).expression;
			if (typeof expr !== 'object' || expr === null) return false;
			const e = expr as Record<string, unknown>;
			if (e.kind === 'integer-parameter') return e.parameterId === prevParam.id;
			return (
				e.kind === 'affine-length' &&
				Array.isArray(e.terms) &&
				e.terms.some(
					(t) =>
						typeof t === 'object' &&
						t !== null &&
						(t as Record<string, unknown>).parameterId === prevParam.id,
				)
			);
		});
		if (uses.length > 0) {
			return refuse(
				'parameter-in-use',
				`Parameter "${prevParam.name}" is still used by ${uses.length} binding(s); remove or replace those bindings first.`,
			);
		}
	}

	const bindings = readObjectBindings(
		reader,
		payload.bindings,
		'$.payload.bindings',
		parameters,
		new Set(previous.components.map((c) => c.id)),
		new Set((previous.repeats ?? []).map((r) => r.id)),
	);
	if (bindings === null || reader.issues.length > 0) {
		return refuse('invalid-bindings', 'Check the parameter bindings.', reader.issues);
	}
	const prevBindingIds = new Set((previous.bindings ?? []).map((b) => b.id));
	for (const binding of bindings) {
		if (!prevBindingIds.has(binding.id) && take('object-binding') !== binding.id) {
			return refuse('invalid-allocation', 'Capture a fresh binding ID for each new binding.');
		}
	}
	const nextRepeats: ObjectLinearRepeat[] = [];
	for (const repeat of previous.repeats ?? []) {
		const countBinding = bindings.find(
			(b) =>
				b.target.scope === 'repeat' && b.target.repeatId === repeat.id && b.target.port === 'count',
		);
		if (countBinding === undefined) {
			nextRepeats.push(repeat);
			continue;
		}
		const paramId =
			countBinding.expression.kind === 'integer-parameter'
				? countBinding.expression.parameterId
				: '';
		const param = parameters.find((p) => p.id === paramId);
		if (param?.type !== 'integer') {
			return refuse(
				'invalid-binding-unit',
				'Repeat count binding must reference an integer parameter.',
			);
		}
		const reconciled = reconcileRepeatMembers(
			repeat,
			param.value,
			existingMemberIds,
			take,
			rootRef,
			correspondence,
		);
		if ('kind' in reconciled && reconciled.kind === 'rejected') return reconciled;
		nextRepeats.push({ ...repeat, members: reconciled.members });
	}
	const definition = normalizeObjectDefinition({
		components: previous.components,
		parameters,
		bindings,
		repeats: nextRepeats,
	});
	if (capturedRemaining() === 0 && sameSceneValues(previous, definition)) {
		return refuse('no_op', 'Parameters and bindings are unchanged.');
	}
	return { kind: 'ok', definition };
}

export function applyMakeBindingIndependent(
	reader: ShapeReader,
	payload: Record<string, unknown>,
	ctx: ParametricOpContext,
): OpResult {
	const { previous } = ctx;
	const bindingId = reader.opaqueId(payload.bindingId, '$.payload.bindingId');
	if (!bindingId) return refuse('invalid-payload', 'Choose a binding to detach.', reader.issues);
	const binding = (previous.bindings ?? []).find((b) => b.id === bindingId);
	if (binding === undefined) return refuse('missing-binding', 'That binding no longer exists.');
	const evaluated = evaluateObjectDefinition(previous);
	if (evaluated.kind === 'invalid') return refuse(evaluated.code, evaluated.message);
	const resolvedValue = evaluated.resolvedPorts.get(bindingTargetKey(binding.target));
	if (resolvedValue === undefined)
		return refuse('missing-binding', 'The bound port value is unavailable.');

	let components = [...previous.components];
	let repeats = [...(previous.repeats ?? [])];
	if (binding.target.scope === 'component') {
		const targetId = binding.target.componentId;
		const port = binding.target.port;
		const evaluatedPart = evaluated.parts.find((p) => p.id === targetId)?.component;
		if (evaluatedPart === undefined)
			return refuse('missing-component', 'The target part is missing.');
		components = components.map((c) => {
			if (c.id !== targetId) return c;
			if (port === 'position-x')
				return { ...c, position: [resolvedValue, c.position[1], c.position[2]] };
			if (port === 'position-y')
				return { ...c, position: [c.position[0], resolvedValue, c.position[2]] };
			if (port === 'position-z')
				return { ...c, position: [c.position[0], c.position[1], resolvedValue] };
			const axis = port === 'size-x' ? 0 : port === 'size-y' ? 1 : 2;
			const nextScale: [number, number, number] = [...c.leaf.form.scale];
			nextScale[axis] = evaluatedPart.leaf.form.scale[axis];
			return { ...c, leaf: { ...c.leaf, form: { ...c.leaf.form, scale: nextScale } } };
		});
	} else if (binding.target.scope === 'repeat-template') {
		const repeatId = binding.target.repeatId;
		const port = binding.target.port;
		const evaluatedPart = evaluated.parts.find((p) => p.repeatId === repeatId)?.component;
		if (evaluatedPart === undefined)
			return refuse('missing-repeat', 'The target repeat is missing.');
		const axis = port === 'size-x' ? 0 : port === 'size-y' ? 1 : 2;
		repeats = repeats.map((r) => {
			if (r.id !== repeatId) return r;
			const nextScale: [number, number, number] = [...r.template.leaf.form.scale];
			nextScale[axis] = evaluatedPart.leaf.form.scale[axis];
			return {
				...r,
				template: {
					...r.template,
					leaf: { ...r.template.leaf, form: { ...r.template.leaf.form, scale: nextScale } },
				},
			};
		});
	} else {
		const repeatId = binding.target.repeatId;
		const port = binding.target.port;
		repeats = repeats.map((r) => {
			if (r.id !== repeatId) return r;
			if (port === 'origin-x') return { ...r, origin: [resolvedValue, r.origin[1], r.origin[2]] };
			if (port === 'origin-y') return { ...r, origin: [r.origin[0], resolvedValue, r.origin[2]] };
			if (port === 'origin-z') return { ...r, origin: [r.origin[0], r.origin[1], resolvedValue] };
			if (port === 'spacing') return { ...r, spacing: resolvedValue };
			return r;
		});
	}
	return {
		kind: 'ok',
		definition: normalizeObjectDefinition({
			...previous,
			components,
			repeats,
			bindings: (previous.bindings ?? []).filter((b) => b.id !== bindingId),
		}),
	};
}

export function applyCreateRepeat(
	reader: ShapeReader,
	payload: Record<string, unknown>,
	ctx: ParametricOpContext,
): OpResult {
	const { previous, existingMemberIds, rootRef, correspondence, take } = ctx;
	const componentId = reader.opaqueId(payload.componentId, '$.payload.componentId');
	const name = reader.string(payload.name, '$.payload.name');
	const axis = reader.tag(payload.axis, '$.payload.axis', ['x', 'y', 'z'] as const);
	const spacing = reader.number(payload.spacing, '$.payload.spacing');
	const count = reader.integerAtLeast(payload.count, '$.payload.count', 1);
	if (!componentId || !name?.trim() || !axis || spacing === null || count === null) {
		return refuse('invalid-payload', 'Check the repeat settings.', reader.issues);
	}
	const sourcePart = previous.components.find((c) => c.id === componentId);
	if (sourcePart === undefined)
		return refuse('missing-component', 'Choose an existing part to repeat.');
	if (
		(previous.bindings ?? []).some(
			(b) => b.target.scope === 'component' && b.target.componentId === componentId,
		)
	) {
		return refuse(
			'part-has-bindings',
			'Make this part’s bound ports independent before creating a repeat.',
		);
	}
	if (existingMemberIds.size - 1 + count > MAX_OBJECT_COMPONENTS) {
		return refuse('component-count', `An object can contain up to ${MAX_OBJECT_COMPONENTS} parts.`);
	}
	const repeatId = take('object-repeat');
	if (!repeatId || (previous.repeats ?? []).some((r) => r.id === repeatId)) {
		return refuse('invalid-allocation', 'Capture a fresh repeat ID.');
	}
	const members: ObjectRepeatMember[] = [{ id: sourcePart.id, suppressed: false }];
	correspondence.push({
		relation: 'preserved',
		before: { ...rootRef, componentId: sourcePart.id },
		after: { ...rootRef, componentId: sourcePart.id },
	});
	for (let i = 1; i < count; i += 1) {
		const memberId = take('object-component');
		if (!memberId || existingMemberIds.has(memberId)) {
			return refuse('invalid-allocation', 'Capture fresh IDs for all new repeat members.');
		}
		existingMemberIds.add(memberId);
		members.push({ id: memberId, suppressed: false });
		correspondence.push({
			relation: 'created',
			before: null,
			after: { ...rootRef, componentId: memberId },
		});
	}
	const repeat: ObjectLinearRepeat = {
		id: repeatId,
		name: name.trim(),
		template: { rotation: sourcePart.rotation, leaf: sourcePart.leaf },
		origin: sourcePart.position,
		axis: axis as ObjectRepeatAxis,
		spacing,
		members,
	};
	return {
		kind: 'ok',
		definition: normalizeObjectDefinition({
			...previous,
			components: previous.components.filter((c) => c.id !== componentId),
			repeats: [...(previous.repeats ?? []), repeat],
		}),
	};
}

export function applyUpdateRepeat(
	reader: ShapeReader,
	payload: Record<string, unknown>,
	ctx: ParametricOpContext,
): OpResult {
	const { previous, existingMemberIds, rootRef, correspondence, take, capturedRemaining } = ctx;
	const repeatId = reader.opaqueId(payload.repeatId, '$.payload.repeatId');
	const name = reader.string(payload.name, '$.payload.name');
	const origin = reader.vector3(payload.origin, '$.payload.origin');
	const axis = reader.tag(payload.axis, '$.payload.axis', ['x', 'y', 'z'] as const);
	const spacing = reader.number(payload.spacing, '$.payload.spacing');
	const count = reader.integerAtLeast(payload.count, '$.payload.count', 1);
	const templateObj = reader.object(payload.template, '$.payload.template', ['rotation', 'leaf']);
	if (
		!repeatId ||
		!name?.trim() ||
		!origin ||
		!axis ||
		spacing === null ||
		count === null ||
		templateObj === null
	) {
		return refuse('invalid-payload', 'Check the repeat settings.', reader.issues);
	}
	const rotation = reader.vector3(templateObj.rotation, '$.payload.template.rotation');
	const leaf = readObjectLeaf(reader, templateObj.leaf, '$.payload.template.leaf');
	if (!rotation || !leaf || reader.issues.length > 0) {
		return refuse('invalid-payload', 'Check the repeat template.', reader.issues);
	}
	const previousRepeat = (previous.repeats ?? []).find((r) => r.id === repeatId);
	if (previousRepeat === undefined)
		return refuse('missing-repeat', 'That repeat no longer exists.');
	for (const binding of previous.bindings ?? []) {
		if (binding.target.scope === 'repeat' && binding.target.repeatId === repeatId) {
			const port = binding.target.port;
			if (
				(port === 'origin-x' && origin[0] !== previousRepeat.origin[0]) ||
				(port === 'origin-y' && origin[1] !== previousRepeat.origin[1]) ||
				(port === 'origin-z' && origin[2] !== previousRepeat.origin[2]) ||
				(port === 'spacing' && spacing !== previousRepeat.spacing) ||
				(port === 'count' && count !== previousRepeat.members.length)
			) {
				return refuse(
					'port-bound',
					`Repeat port "${port}" is driven by a binding. Edit the parameter or make the port independent.`,
				);
			}
		}
		if (binding.target.scope === 'repeat-template' && binding.target.repeatId === repeatId) {
			const port = binding.target.port;
			if (
				(port === 'size-x' && leaf.form.scale[0] !== previousRepeat.template.leaf.form.scale[0]) ||
				(port === 'size-y' && leaf.form.scale[1] !== previousRepeat.template.leaf.form.scale[1]) ||
				(port === 'size-z' && leaf.form.scale[2] !== previousRepeat.template.leaf.form.scale[2])
			) {
				return refuse(
					'port-bound',
					`Template port "${port}" is driven by a binding. Edit the parameter or make the port independent.`,
				);
			}
		}
	}
	const reconciled = reconcileRepeatMembers(
		previousRepeat,
		count,
		existingMemberIds,
		take,
		rootRef,
		correspondence,
	);
	if ('kind' in reconciled && reconciled.kind === 'rejected') return reconciled;
	const nextRepeat: ObjectLinearRepeat = {
		id: repeatId,
		name: name.trim(),
		template: { rotation, leaf },
		origin,
		axis: axis as ObjectRepeatAxis,
		spacing,
		members: reconciled.members,
	};
	if (capturedRemaining() === 0 && sameSceneValues(previousRepeat, nextRepeat)) {
		return refuse('no_op', 'The repeat is unchanged.');
	}
	return {
		kind: 'ok',
		definition: normalizeObjectDefinition({
			...previous,
			repeats: (previous.repeats ?? []).map((r) => (r.id === repeatId ? nextRepeat : r)),
		}),
	};
}

export function applySetRepeatMemberSuppressed(
	reader: ShapeReader,
	payload: Record<string, unknown>,
	ctx: ParametricOpContext,
): OpResult {
	const { previous, rootRef, correspondence } = ctx;
	const repeatId = reader.opaqueId(payload.repeatId, '$.payload.repeatId');
	const memberId = reader.opaqueId(payload.memberId, '$.payload.memberId');
	const suppressed = reader.boolean(payload.suppressed, '$.payload.suppressed');
	if (!repeatId || !memberId || suppressed === null) {
		return refuse('invalid-payload', 'Choose a repeat member.', reader.issues);
	}
	const repeat = (previous.repeats ?? []).find((r) => r.id === repeatId);
	const member = repeat?.members.find((m) => m.id === memberId);
	if (repeat === undefined || member === undefined) {
		return refuse('missing-component', 'That repeat member no longer exists.');
	}
	if (member.suppressed === suppressed)
		return refuse('no_op', 'Member suppression state is unchanged.');
	const definition = normalizeObjectDefinition({
		...previous,
		repeats: (previous.repeats ?? []).map((r) =>
			r.id !== repeatId
				? r
				: {
						...r,
						members: r.members.map((m) => (m.id === memberId ? { ...m, suppressed } : m)),
					},
		),
	});
	const evaluated = evaluateObjectDefinition(definition);
	if (evaluated.kind === 'invalid' && evaluated.code === 'no-active-components') {
		return refuse(
			'last-component',
			'The object needs one active part. Use Delete object to remove it.',
		);
	}
	correspondence.push(
		suppressed
			? { relation: 'retired', before: { ...rootRef, componentId: memberId }, after: null }
			: { relation: 'created', before: null, after: { ...rootRef, componentId: memberId } },
	);
	return { kind: 'ok', definition };
}

export function applyMakeRepeatMemberIndependent(
	reader: ShapeReader,
	payload: Record<string, unknown>,
	ctx: ParametricOpContext,
): OpResult {
	const { previous, existingMemberIds, rootRef, correspondence, take } = ctx;
	const repeatId = reader.opaqueId(payload.repeatId, '$.payload.repeatId');
	const memberId = reader.opaqueId(payload.memberId, '$.payload.memberId');
	if (!repeatId || !memberId) {
		return refuse('invalid-payload', 'Choose a repeat member to detach.', reader.issues);
	}
	const repeat = (previous.repeats ?? []).find((r) => r.id === repeatId);
	const ordinal = repeat?.members.findIndex((m) => m.id === memberId) ?? -1;
	const member = ordinal >= 0 ? repeat?.members[ordinal] : undefined;
	if (repeat === undefined || member === undefined || member.suppressed) {
		return refuse('missing-component', 'Choose an active repeat member to make independent.');
	}
	if (existingMemberIds.size >= MAX_OBJECT_COMPONENTS) {
		return refuse('component-count', `An object can contain up to ${MAX_OBJECT_COMPONENTS} parts.`);
	}
	const newId = take('object-component');
	if (!newId || existingMemberIds.has(newId)) {
		return refuse('invalid-allocation', 'Capture a fresh part ID for the independent member.');
	}
	const evaluated = evaluateObjectDefinition(previous);
	if (evaluated.kind === 'invalid') return refuse(evaluated.code, evaluated.message);
	const part = evaluated.parts.find((p) => p.id === memberId);
	if (part === undefined)
		return refuse('missing-component', 'The evaluated member is unavailable.');
	const independentPart: ObjectComponent = {
		...part.component,
		id: newId,
		name: `${repeat.name} ${ordinal + 1}`,
	};
	const definition = normalizeObjectDefinition({
		...previous,
		components: [...previous.components, independentPart],
		repeats: (previous.repeats ?? []).map((r) =>
			r.id !== repeatId
				? r
				: {
						...r,
						members: r.members.map((m) => (m.id === memberId ? { ...m, suppressed: true } : m)),
					},
		),
	});
	correspondence.push({
		relation: 'replaced',
		before: { ...rootRef, componentId: memberId },
		after: { ...rootRef, componentId: newId },
	});
	return { kind: 'ok', definition };
}

export function applyRemoveRepeat(
	reader: ShapeReader,
	payload: Record<string, unknown>,
	ctx: ParametricOpContext,
): OpResult {
	const { previous, rootRef, correspondence } = ctx;
	const repeatId = reader.opaqueId(payload.repeatId, '$.payload.repeatId');
	if (!repeatId) return refuse('invalid-payload', 'Choose a repeat to remove.', reader.issues);
	const repeat = (previous.repeats ?? []).find((r) => r.id === repeatId);
	if (repeat === undefined) return refuse('missing-repeat', 'That repeat no longer exists.');
	const definition = normalizeObjectDefinition({
		...previous,
		repeats: (previous.repeats ?? []).filter((r) => r.id !== repeatId),
		bindings: (previous.bindings ?? []).filter(
			(b) =>
				!(
					(b.target.scope === 'repeat' || b.target.scope === 'repeat-template') &&
					b.target.repeatId === repeatId
				),
		),
	});
	const evaluated = evaluateObjectDefinition(definition);
	if (evaluated.kind === 'invalid' && evaluated.code === 'no-active-components') {
		return refuse(
			'last-component',
			'The object needs one active part. Use Delete object to remove it.',
		);
	}
	for (const member of repeat.members) {
		if (!member.suppressed) {
			correspondence.push({
				relation: 'retired',
				before: { ...rootRef, componentId: member.id },
				after: null,
			});
		}
	}
	return { kind: 'ok', definition };
}
