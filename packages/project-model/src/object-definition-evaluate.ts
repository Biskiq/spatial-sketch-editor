import { PROFILE_LIMITS, type FormMesh } from '@portfolio/geometry-core';
import { evaluateSceneForm } from './form';
import type { ObjectComponent, ObjectDefinition } from './object-definition';
import {
	MAX_EXPANDED_DEFINITION_TRIANGLES,
	MAX_LEAF_TRIANGLES,
	MAX_OBJECT_COMPONENTS,
	MAX_REPEAT_COUNT,
	MIN_REPEAT_SPACING_METERS,
	bindingTargetKey,
	type ObjectBinding,
	type ObjectBindingExpression,
	type ObjectLinearRepeat,
	type ObjectParameter,
} from './object-definition-parametric';
import type { SceneFormSource, Vec3 } from './scene';
import { eulerXyzToMatrix } from './scene-rigid';

export type EvaluatedObjectPart = {
	readonly kind: 'literal' | 'repeat-member';
	readonly id: string;
	readonly component: ObjectComponent;
	readonly suppressed: boolean;
	readonly repeatId?: string;
	readonly ordinal?: number;
};

export type EvaluatedObjectDefinition = {
	readonly kind: 'evaluated';
	readonly parts: readonly EvaluatedObjectPart[];
	readonly activeComponents: readonly ObjectComponent[];
	readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
	readonly totalTriangles: number;
	readonly resolvedPorts: ReadonlyMap<string, number>;
};

export type EvaluatedObjectFailure = {
	readonly kind: 'invalid';
	readonly code: string;
	readonly message: string;
	readonly path: string;
};

export type ObjectDefinitionEvaluation = EvaluatedObjectDefinition | EvaluatedObjectFailure;

function fail(code: string, message: string, path: string): EvaluatedObjectFailure {
	return { kind: 'invalid', code, message, path };
}

function compareIds(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function evaluateExpression(
	expression: ObjectBindingExpression,
	parametersById: ReadonlyMap<string, ObjectParameter>,
	path: string,
): { readonly kind: 'ok'; readonly value: number } | EvaluatedObjectFailure {
	if (expression.kind === 'integer-parameter') {
		const parameter = parametersById.get(expression.parameterId);
		if (parameter?.type !== 'integer') {
			return fail(
				'invalid-binding-unit',
				'Count bindings must reference an integer parameter.',
				path,
			);
		}
		if (
			!Number.isSafeInteger(parameter.value) ||
			parameter.value < parameter.min ||
			parameter.value > parameter.max
		) {
			return fail(
				'parameter-out-of-range',
				`Parameter "${parameter.name}" is outside [${parameter.min}, ${parameter.max}].`,
				path,
			);
		}
		return { kind: 'ok', value: parameter.value };
	}

	let sum = expression.constant;
	for (const term of expression.terms) {
		const parameter = parametersById.get(term.parameterId);
		if (parameter?.type !== 'length') {
			return fail(
				'invalid-binding-unit',
				'Length bindings must reference length parameters.',
				path,
			);
		}
		sum += term.coefficient * parameter.value;
	}
	if (!Number.isFinite(sum)) {
		return fail('non-finite-binding', 'Binding evaluation produced a non-finite value.', path);
	}
	return { kind: 'ok', value: sum };
}

function resolveEffectiveForm(
	baseForm: SceneFormSource,
	sizeTargets: readonly [number | undefined, number | undefined, number | undefined],
	path: string,
):
	| { readonly kind: 'ok'; readonly form: SceneFormSource; readonly mesh: FormMesh }
	| EvaluatedObjectFailure {
	const scale: [number, number, number] = [baseForm.scale[0], baseForm.scale[1], baseForm.scale[2]];
	if (sizeTargets.some((target) => target !== undefined)) {
		let unscaledMesh: FormMesh;
		try {
			unscaledMesh = evaluateSceneForm({ ...baseForm, scale: [1, 1, 1] });
		} catch (error) {
			return fail(
				'invalid-form-body',
				error instanceof Error ? error.message : 'The base form cannot evaluate.',
				path,
			);
		}
		for (const axis of [0, 1, 2] as const) {
			const target = sizeTargets[axis];
			if (target === undefined) continue;
			if (
				!Number.isFinite(target) ||
				target < PROFILE_LIMITS.minExtentMeters ||
				target > PROFILE_LIMITS.maxExtentMeters
			) {
				return fail(
					'dimension-out-of-range',
					`Bound dimension must be within [${PROFILE_LIMITS.minExtentMeters}, ${PROFILE_LIMITS.maxExtentMeters}] m.`,
					path,
				);
			}
			const baseDim = unscaledMesh.bounds.max[axis] - unscaledMesh.bounds.min[axis];
			if (!(baseDim > 0)) {
				return fail('zero-base-dimension', 'Cannot size an axis with zero base extent.', path);
			}
			const nextScale = target / baseDim;
			if (
				!Number.isFinite(nextScale) ||
				nextScale < PROFILE_LIMITS.minScale ||
				nextScale > PROFILE_LIMITS.maxScale
			) {
				return fail(
					'scale-out-of-range',
					`Derived form scale ${nextScale.toFixed(4)} is outside [${PROFILE_LIMITS.minScale}, ${PROFILE_LIMITS.maxScale}].`,
					path,
				);
			}
			scale[axis] = nextScale;
		}
	}

	let mesh: FormMesh;
	try {
		mesh = evaluateSceneForm({ ...baseForm, scale });
	} catch (error) {
		return fail(
			'invalid-form-body',
			error instanceof Error ? error.message : 'The form body cannot evaluate.',
			path,
		);
	}
	const triangles = mesh.indices.length / 3;
	if (triangles > MAX_LEAF_TRIANGLES) {
		return fail(
			'triangle-budget-exceeded',
			`Part exceeds the ${MAX_LEAF_TRIANGLES} triangle limit (${triangles}).`,
			path,
		);
	}
	return { kind: 'ok', form: { ...baseForm, scale }, mesh };
}

function accumulateMeshBounds(
	min: Vec3,
	max: Vec3,
	positions: ArrayLike<number>,
	position: Vec3,
	rotation: Vec3,
): void {
	const matrix = eulerXyzToMatrix(rotation);
	for (let i = 0; i < positions.length; i += 3) {
		for (const axis of [0, 1, 2] as const) {
			const row = matrix[axis];
			const coord =
				position[axis] +
				row[0] * positions[i]! +
				row[1] * positions[i + 1]! +
				row[2] * positions[i + 2]!;
			min[axis] = Math.min(min[axis], coord);
			max[axis] = Math.max(max[axis], coord);
		}
	}
}

function repeatMemberPosition(
	origin: Vec3,
	axis: ObjectLinearRepeat['axis'],
	spacing: number,
	ordinal: number,
): Vec3 {
	const delta = ordinal * spacing;
	return [
		origin[0] + (axis === 'x' ? delta : 0),
		origin[1] + (axis === 'y' ? delta : 0),
		origin[2] + (axis === 'z' ? delta : 0),
	];
}

type EvalAccumulator = {
	readonly parts: EvaluatedObjectPart[];
	readonly activeComponents: ObjectComponent[];
	readonly min: Vec3;
	readonly max: Vec3;
	totalTriangles: number;
};

function evaluateLiteralComponents(
	components: readonly ObjectComponent[],
	portValue: (target: ObjectBinding['target']) => number | undefined,
	acc: EvalAccumulator,
): EvaluatedObjectFailure | null {
	for (const [index, component] of components.entries()) {
		const posX =
			portValue({
				scope: 'component',
				componentId: component.id,
				family: 'form',
				port: 'position-x',
			}) ?? component.position[0];
		const posY =
			portValue({
				scope: 'component',
				componentId: component.id,
				family: 'form',
				port: 'position-y',
			}) ?? component.position[1];
		const posZ =
			portValue({
				scope: 'component',
				componentId: component.id,
				family: 'form',
				port: 'position-z',
			}) ?? component.position[2];
		if (!Number.isFinite(posX) || !Number.isFinite(posY) || !Number.isFinite(posZ)) {
			return fail('non-finite-pose', 'Part position must be finite.', `$.components[${index}]`);
		}

		const sizeTargets: readonly [number | undefined, number | undefined, number | undefined] = [
			portValue({ scope: 'component', componentId: component.id, family: 'form', port: 'size-x' }),
			portValue({ scope: 'component', componentId: component.id, family: 'form', port: 'size-y' }),
			portValue({ scope: 'component', componentId: component.id, family: 'form', port: 'size-z' }),
		];
		const resolvedForm = resolveEffectiveForm(
			component.leaf.form,
			sizeTargets,
			`$.components[${index}].leaf.form`,
		);
		if (resolvedForm.kind === 'invalid') return resolvedForm;

		const leafTriangles = resolvedForm.mesh.indices.length / 3;
		if (acc.totalTriangles + leafTriangles > MAX_EXPANDED_DEFINITION_TRIANGLES) {
			return fail(
				'triangle-budget-exceeded',
				`Expanded object exceeds ${MAX_EXPANDED_DEFINITION_TRIANGLES} triangles.`,
				`$.components[${index}]`,
			);
		}
		acc.totalTriangles += leafTriangles;

		const position: Vec3 = [posX, posY, posZ];
		const evaluatedComponent: ObjectComponent = {
			...component,
			position,
			leaf: { ...component.leaf, form: resolvedForm.form },
		};
		accumulateMeshBounds(
			acc.min,
			acc.max,
			resolvedForm.mesh.positions,
			position,
			evaluatedComponent.rotation,
		);
		acc.parts.push({
			kind: 'literal',
			id: component.id,
			component: evaluatedComponent,
			suppressed: false,
		});
		acc.activeComponents.push(evaluatedComponent);
	}
	return null;
}

function evaluateRepeats(
	repeats: readonly ObjectLinearRepeat[],
	portValue: (target: ObjectBinding['target']) => number | undefined,
	acc: EvalAccumulator,
): EvaluatedObjectFailure | null {
	for (const [rIndex, repeat] of repeats.entries()) {
		const path = `$.repeats[${rIndex}]`;
		const originX =
			portValue({ scope: 'repeat', repeatId: repeat.id, port: 'origin-x' }) ?? repeat.origin[0];
		const originY =
			portValue({ scope: 'repeat', repeatId: repeat.id, port: 'origin-y' }) ?? repeat.origin[1];
		const originZ =
			portValue({ scope: 'repeat', repeatId: repeat.id, port: 'origin-z' }) ?? repeat.origin[2];
		const spacing =
			portValue({ scope: 'repeat', repeatId: repeat.id, port: 'spacing' }) ?? repeat.spacing;
		const boundCount = portValue({ scope: 'repeat', repeatId: repeat.id, port: 'count' });

		if (!Number.isFinite(originX) || !Number.isFinite(originY) || !Number.isFinite(originZ)) {
			return fail('non-finite-pose', 'Repeat origin must be finite.', path);
		}
		if (!Number.isFinite(spacing) || spacing < MIN_REPEAT_SPACING_METERS) {
			return fail(
				'invalid-repeat-spacing',
				`Repeat spacing must be at least ${MIN_REPEAT_SPACING_METERS} m.`,
				`${path}.spacing`,
			);
		}
		if (boundCount !== undefined && boundCount !== repeat.members.length) {
			return fail(
				'repeat-count-mismatch',
				`Repeat "${repeat.name}" bound count (${boundCount}) disagrees with member records (${repeat.members.length}).`,
				`${path}.members`,
			);
		}

		const sizeTargets: readonly [number | undefined, number | undefined, number | undefined] = [
			portValue({ scope: 'repeat-template', repeatId: repeat.id, family: 'form', port: 'size-x' }),
			portValue({ scope: 'repeat-template', repeatId: repeat.id, family: 'form', port: 'size-y' }),
			portValue({ scope: 'repeat-template', repeatId: repeat.id, family: 'form', port: 'size-z' }),
		];
		const resolvedForm = resolveEffectiveForm(
			repeat.template.leaf.form,
			sizeTargets,
			`${path}.template.leaf.form`,
		);
		if (resolvedForm.kind === 'invalid') return resolvedForm;

		const templateTriangles = resolvedForm.mesh.indices.length / 3;
		const activeCount = repeat.members.filter((member) => !member.suppressed).length;
		if (acc.totalTriangles + activeCount * templateTriangles > MAX_EXPANDED_DEFINITION_TRIANGLES) {
			return fail(
				'triangle-budget-exceeded',
				`Expanded object exceeds ${MAX_EXPANDED_DEFINITION_TRIANGLES} triangles.`,
				path,
			);
		}
		acc.totalTriangles += activeCount * templateTriangles;

		const origin: Vec3 = [originX, originY, originZ];
		for (const [ordinal, member] of repeat.members.entries()) {
			const position = repeatMemberPosition(origin, repeat.axis, spacing, ordinal);
			const evaluatedComponent: ObjectComponent = {
				id: member.id,
				name: `${repeat.name} ${ordinal + 1}`,
				position,
				rotation: repeat.template.rotation,
				leaf: { ...repeat.template.leaf, form: resolvedForm.form },
			};
			acc.parts.push({
				kind: 'repeat-member',
				id: member.id,
				component: evaluatedComponent,
				suppressed: member.suppressed,
				repeatId: repeat.id,
				ordinal,
			});
			if (!member.suppressed) {
				accumulateMeshBounds(
					acc.min,
					acc.max,
					resolvedForm.mesh.positions,
					position,
					repeat.template.rotation,
				);
				acc.activeComponents.push(evaluatedComponent);
			}
		}
	}
	return null;
}

/**
 * Evaluate a parametric/repeated object definition in deterministic ID order.
 *
 * Parameters -> Bindings -> Literal parts & Repeat templates -> Repeat expansion.
 * A bound port is the sole writer for its value and never falls back to a literal
 * default when evaluation fails.
 */
export function evaluateObjectDefinition(
	definition: ObjectDefinition,
): ObjectDefinitionEvaluation {
	const parameters = [...(definition.parameters ?? [])].sort((a, b) => compareIds(a.id, b.id));
	const parametersById = new Map<string, ObjectParameter>();
	for (const parameter of parameters) {
		parametersById.set(parameter.id, parameter);
	}

	const bindings = [...(definition.bindings ?? [])].sort((a, b) => compareIds(a.id, b.id));
	const resolvedPorts = new Map<string, number>();
	for (const [index, binding] of bindings.entries()) {
		const key = bindingTargetKey(binding.target);
		if (resolvedPorts.has(key)) {
			return fail(
				'duplicate-driver',
				`Port "${key}" has more than one binding driver.`,
				`$.bindings[${index}]`,
			);
		}
		const evaluated = evaluateExpression(
			binding.expression,
			parametersById,
			`$.bindings[${index}]`,
		);
		if (evaluated.kind === 'invalid') return evaluated;
		resolvedPorts.set(key, evaluated.value);
	}

	const repeats = definition.repeats ?? [];
	const totalMembers =
		definition.components.length +
		repeats.reduce((sum, repeat) => sum + repeat.members.length, 0);
	if (totalMembers < 1 || totalMembers > MAX_REPEAT_COUNT) {
		return fail(
			'component-count',
			`An object must have 1–${MAX_REPEAT_COUNT} total parts and repeat members.`,
			'$.components',
		);
	}

	const acc: EvalAccumulator = {
		parts: [],
		activeComponents: [],
		min: [Infinity, Infinity, Infinity],
		max: [-Infinity, -Infinity, -Infinity],
		totalTriangles: 0,
	};
	const portValue = (target: ObjectBinding['target']): number | undefined =>
		resolvedPorts.get(bindingTargetKey(target));

	const literalErr = evaluateLiteralComponents(definition.components, portValue, acc);
	if (literalErr !== null) return literalErr;

	const repeatErr = evaluateRepeats(repeats, portValue, acc);
	if (repeatErr !== null) return repeatErr;

	if (acc.activeComponents.length < 1) {
		return fail(
			'no-active-components',
			'An object must have at least one active (unsuppressed) part.',
			'$.components',
		);
	}

	return {
		kind: 'evaluated',
		parts: acc.parts,
		activeComponents: acc.activeComponents,
		bounds: { min: acc.min, max: acc.max },
		totalTriangles: acc.totalTriangles,
		resolvedPorts,
	};
}

/** Whether `definition` has at least `MAX_OBJECT_COMPONENTS` total literal + repeat members. */
export function totalObjectDefinitionMembers(definition: ObjectDefinition): number {
	return (
		definition.components.length +
		(definition.repeats ?? []).reduce((sum, repeat) => sum + repeat.members.length, 0)
	);
}

export { MAX_OBJECT_COMPONENTS };
