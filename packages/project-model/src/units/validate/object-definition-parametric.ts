import { PROFILE_LIMITS } from '@portfolio/geometry-core';
import {
	MAX_OBJECT_BINDINGS,
	MAX_OBJECT_COMPONENTS,
	MAX_OBJECT_PARAMETERS,
	MAX_OBJECT_REPEATS,
	MAX_REPEAT_COUNT,
	MIN_REPEAT_SPACING_METERS,
	bindingTargetKey,
	type ObjectAffineTerm,
	type ObjectBinding,
	type ObjectBindingExpression,
	type ObjectBindingTarget,
	type ObjectComponentPort,
	type ObjectLinearRepeat,
	type ObjectParameter,
	type ObjectRepeatAxis,
	type ObjectRepeatMember,
	type ObjectRepeatPort,
	type ObjectRepeatTemplatePort,
} from '../../object-definition-parametric';
import { parseFormSource } from '../../scene-codec/parse-entities/forms';
import type { SceneDocumentIssue } from '../../scene-codec/types';
import { withSceneValidationOptions } from '../../scene-validation';
import type { ShapeReader } from '../../strict-shape';
import type { ObjectComponent } from '../../object-definition';

const COMPONENT_PORTS: readonly ObjectComponentPort[] = [
	'size-x',
	'size-y',
	'size-z',
	'position-x',
	'position-y',
	'position-z',
];
const REPEAT_TEMPLATE_PORTS: readonly ObjectRepeatTemplatePort[] = ['size-x', 'size-y', 'size-z'];
const REPEAT_PORTS: readonly ObjectRepeatPort[] = [
	'origin-x',
	'origin-y',
	'origin-z',
	'spacing',
	'count',
];
const REPEAT_AXES: readonly ObjectRepeatAxis[] = ['x', 'y', 'z'];

export function readObjectLeaf(
	reader: ShapeReader,
	input: unknown,
	leafPath: string,
): ObjectComponent['leaf'] | null {
	const leaf = reader.object(input, leafPath, [
		'kind',
		'form',
		'materialId',
		'castShadow',
		'receiveShadow',
	]);
	if (leaf === null || reader.tag(leaf.kind, `${leafPath}.kind`, ['form']) === null) return null;
	const material = reader.opaqueId(leaf.materialId, `${leafPath}.materialId`);
	const catalogue = withSceneValidationOptions();
	const materialId =
		material !== null && catalogue.isKnownMaterialId(material)
			? (material as ObjectComponent['leaf']['materialId'])
			: null;
	if (materialId === null)
		reader.problem(`${leafPath}.materialId`, 'unknown-material', 'Choose a catalogue Finish');
	const castShadow = reader.boolean(leaf.castShadow, `${leafPath}.castShadow`);
	const receiveShadow = reader.boolean(leaf.receiveShadow, `${leafPath}.receiveShadow`);
	const issues: SceneDocumentIssue[] = [];
	const form = parseFormSource(leaf.form, `${leafPath}.form`, issues);
	for (const issue of issues) reader.problem(issue.path, issue.code, issue.message);
	if (!form || !materialId || castShadow === null || receiveShadow === null) return null;
	return { kind: 'form', form, materialId, castShadow, receiveShadow };
}

export function readObjectParameters(
	reader: ShapeReader,
	input: unknown,
	path: string,
): readonly ObjectParameter[] | null {
	if (!Array.isArray(input)) {
		reader.problem(path, 'not-an-array', `${path} must be an array`);
		return null;
	}
	if (input.length > MAX_OBJECT_PARAMETERS) {
		reader.problem(
			path,
			'parameter-count',
			`An object can define at most ${MAX_OBJECT_PARAMETERS} parameters`,
		);
		return null;
	}
	const parameters: ObjectParameter[] = [];
	const ids = new Set<string>();
	for (const [index, entry] of input.entries()) {
		const entryPath = `${path}[${index}]`;
		const data = reader.object(entry, entryPath, ['id', 'name', 'type', 'value', 'min', 'max']);
		if (data === null) return null;
		const id = reader.opaqueId(data.id, `${entryPath}.id`);
		const name = reader.string(data.name, `${entryPath}.name`);
		const type = reader.tag(data.type, `${entryPath}.type`, ['length', 'integer']);
		const value = reader.number(data.value, `${entryPath}.value`);
		const min = reader.number(data.min, `${entryPath}.min`);
		const max = reader.number(data.max, `${entryPath}.max`);
		if (!id || !name?.trim() || !type || value === null || min === null || max === null) {
			if (!name?.trim()) reader.problem(`${entryPath}.name`, 'invalid-name', 'Name the parameter');
			return null;
		}
		if (ids.has(id)) {
			reader.problem(
				`${entryPath}.id`,
				'duplicate-identity',
				'Parameter IDs must be unique within the definition',
			);
			return null;
		}
		if (min > max) {
			reader.problem(
				`${entryPath}.min`,
				'invalid-bounds',
				'Parameter minimum must not exceed maximum',
			);
			return null;
		}
		if (value < min || value > max) {
			reader.problem(
				`${entryPath}.value`,
				'out-of-range',
				'Parameter value must lie within its bounds',
			);
			return null;
		}
		if (type === 'integer') {
			if (
				!Number.isSafeInteger(min) ||
				!Number.isSafeInteger(max) ||
				!Number.isSafeInteger(value) ||
				min < 1 ||
				max > MAX_REPEAT_COUNT
			) {
				reader.problem(
					entryPath,
					'invalid-integer-parameter',
					`Integer parameters must be integers within [1, ${MAX_REPEAT_COUNT}]`,
				);
				return null;
			}
		} else {
			if (min < -PROFILE_LIMITS.maxExtentMeters || max > PROFILE_LIMITS.maxExtentMeters) {
				reader.problem(
					entryPath,
					'invalid-length-parameter',
					`Length parameters must lie within [-${PROFILE_LIMITS.maxExtentMeters}, ${PROFILE_LIMITS.maxExtentMeters}] m`,
				);
				return null;
			}
		}
		ids.add(id);
		parameters.push({ id, name, type, value, min, max } as ObjectParameter);
	}
	return parameters;
}

export function readObjectRepeats(
	reader: ShapeReader,
	input: unknown,
	path: string,
	componentIds: ReadonlySet<string>,
): readonly ObjectLinearRepeat[] | null {
	if (!Array.isArray(input)) {
		reader.problem(path, 'not-an-array', `${path} must be an array`);
		return null;
	}
	if (input.length > MAX_OBJECT_REPEATS) {
		reader.problem(
			path,
			'repeat-count',
			`An object can define at most ${MAX_OBJECT_REPEATS} repeats`,
		);
		return null;
	}
	const repeats: ObjectLinearRepeat[] = [];
	const repeatIds = new Set<string>();
	const memberIds = new Set<string>(componentIds);
	for (const [index, entry] of input.entries()) {
		const entryPath = `${path}[${index}]`;
		const data = reader.object(entry, entryPath, [
			'id',
			'name',
			'template',
			'origin',
			'axis',
			'spacing',
			'members',
		]);
		if (data === null) return null;
		const id = reader.opaqueId(data.id, `${entryPath}.id`);
		const name = reader.string(data.name, `${entryPath}.name`);
		const templateData = reader.object(data.template, `${entryPath}.template`, [
			'rotation',
			'leaf',
		]);
		if (templateData === null) return null;
		const rotation = reader.vector3(templateData.rotation, `${entryPath}.template.rotation`);
		const leaf = readObjectLeaf(reader, templateData.leaf, `${entryPath}.template.leaf`);
		const origin = reader.vector3(data.origin, `${entryPath}.origin`);
		const axis = reader.tag(data.axis, `${entryPath}.axis`, REPEAT_AXES);
		const spacing = reader.number(data.spacing, `${entryPath}.spacing`);
		if (!id || !name?.trim() || !rotation || !leaf || !origin || !axis || spacing === null) {
			if (!name?.trim()) reader.problem(`${entryPath}.name`, 'invalid-name', 'Name the repeat');
			return null;
		}
		if (spacing < MIN_REPEAT_SPACING_METERS) {
			reader.problem(
				`${entryPath}.spacing`,
				'invalid-repeat-spacing',
				`Repeat spacing must be at least ${MIN_REPEAT_SPACING_METERS} m`,
			);
			return null;
		}
		if (repeatIds.has(id)) {
			reader.problem(
				`${entryPath}.id`,
				'duplicate-identity',
				'Repeat IDs must be unique within the definition',
			);
			return null;
		}
		if (
			!Array.isArray(data.members) ||
			data.members.length < 1 ||
			data.members.length > MAX_REPEAT_COUNT
		) {
			reader.problem(
				`${entryPath}.members`,
				'repeat-member-count',
				`A repeat must have 1–${MAX_REPEAT_COUNT} members`,
			);
			return null;
		}
		const members: ObjectRepeatMember[] = [];
		for (const [mIndex, mEntry] of data.members.entries()) {
			const mPath = `${entryPath}.members[${mIndex}]`;
			const mData = reader.object(mEntry, mPath, ['id', 'suppressed']);
			if (mData === null) return null;
			const mId = reader.opaqueId(mData.id, `${mPath}.id`);
			const suppressed = reader.boolean(mData.suppressed, `${mPath}.suppressed`);
			if (!mId || suppressed === null) return null;
			if (memberIds.has(mId)) {
				reader.problem(
					`${mPath}.id`,
					'duplicate-identity',
					'Part and repeat member IDs must be unique within the definition',
				);
				return null;
			}
			memberIds.add(mId);
			members.push({ id: mId, suppressed });
		}
		repeatIds.add(id);
		repeats.push({
			id,
			name,
			template: { rotation, leaf },
			origin,
			axis: axis as ObjectRepeatAxis,
			spacing,
			members,
		});
	}
	return repeats;
}

export function readObjectBindings(
	reader: ShapeReader,
	input: unknown,
	path: string,
	parameters: readonly ObjectParameter[],
	componentIds: ReadonlySet<string>,
	repeatIds: ReadonlySet<string>,
): readonly ObjectBinding[] | null {
	if (!Array.isArray(input)) {
		reader.problem(path, 'not-an-array', `${path} must be an array`);
		return null;
	}
	if (input.length > MAX_OBJECT_BINDINGS) {
		reader.problem(
			path,
			'binding-count',
			`An object can define at most ${MAX_OBJECT_BINDINGS} bindings`,
		);
		return null;
	}
	const paramMap = new Map(parameters.map((p) => [p.id, p]));
	const bindings: ObjectBinding[] = [];
	const bindingIds = new Set<string>();
	const targetKeys = new Set<string>();

	for (const [index, entry] of input.entries()) {
		const entryPath = `${path}[${index}]`;
		const data = reader.object(entry, entryPath, ['id', 'target', 'expression']);
		if (data === null) return null;
		const id = reader.opaqueId(data.id, `${entryPath}.id`);
		if (!id) return null;
		if (bindingIds.has(id)) {
			reader.problem(
				`${entryPath}.id`,
				'duplicate-identity',
				'Binding IDs must be unique within the definition',
			);
			return null;
		}
		bindingIds.add(id);

		const target = readTarget(reader, data.target, `${entryPath}.target`, componentIds, repeatIds);
		if (target === null) return null;
		const targetKey = bindingTargetKey(target);
		if (targetKeys.has(targetKey)) {
			reader.problem(
				`${entryPath}.target`,
				'duplicate-driver',
				'A port can be driven by at most one binding',
			);
			return null;
		}
		targetKeys.add(targetKey);

		const isCountTarget = target.scope === 'repeat' && target.port === 'count';
		const expression = readExpression(
			reader,
			data.expression,
			`${entryPath}.expression`,
			paramMap,
			isCountTarget,
		);
		if (expression === null) return null;

		bindings.push({ id, target, expression });
	}
	return bindings;
}

function readTarget(
	reader: ShapeReader,
	input: unknown,
	path: string,
	componentIds: ReadonlySet<string>,
	repeatIds: ReadonlySet<string>,
): ObjectBindingTarget | null {
	const raw = reader.object(input, path, ['scope', 'componentId', 'repeatId', 'family', 'port']);
	if (raw === null) return null;
	const scope = reader.tag(raw.scope, `${path}.scope`, ['component', 'repeat-template', 'repeat']);
	if (scope === null) return null;
	if (scope === 'component') {
		const strict = reader.object(input, path, ['scope', 'componentId', 'family', 'port']);
		if (strict === null) return null;
		const componentId = reader.opaqueId(strict.componentId, `${path}.componentId`);
		const family = reader.tag(strict.family, `${path}.family`, ['form']);
		const port = reader.tag(strict.port, `${path}.port`, COMPONENT_PORTS);
		if (!componentId || !family || !port) return null;
		if (!componentIds.has(componentId)) {
			reader.problem(`${path}.componentId`, 'missing-component', 'Binding names an unknown part');
			return null;
		}
		return {
			scope: 'component',
			componentId,
			family: family as 'form',
			port: port as ObjectComponentPort,
		};
	}
	if (scope === 'repeat-template') {
		const strict = reader.object(input, path, ['scope', 'repeatId', 'family', 'port']);
		if (strict === null) return null;
		const repeatId = reader.opaqueId(strict.repeatId, `${path}.repeatId`);
		const family = reader.tag(strict.family, `${path}.family`, ['form']);
		const port = reader.tag(strict.port, `${path}.port`, REPEAT_TEMPLATE_PORTS);
		if (!repeatId || !family || !port) return null;
		if (!repeatIds.has(repeatId)) {
			reader.problem(`${path}.repeatId`, 'missing-repeat', 'Binding names an unknown repeat');
			return null;
		}
		return {
			scope: 'repeat-template',
			repeatId,
			family: family as 'form',
			port: port as ObjectRepeatTemplatePort,
		};
	}
	const strict = reader.object(input, path, ['scope', 'repeatId', 'port']);
	if (strict === null) return null;
	const repeatId = reader.opaqueId(strict.repeatId, `${path}.repeatId`);
	const port = reader.tag(strict.port, `${path}.port`, REPEAT_PORTS);
	if (!repeatId || !port) return null;
	if (!repeatIds.has(repeatId)) {
		reader.problem(`${path}.repeatId`, 'missing-repeat', 'Binding names an unknown repeat');
		return null;
	}
	return { scope: 'repeat', repeatId, port: port as ObjectRepeatPort };
}

function readExpression(
	reader: ShapeReader,
	input: unknown,
	path: string,
	paramMap: ReadonlyMap<string, ObjectParameter>,
	expectInteger: boolean,
): ObjectBindingExpression | null {
	const raw = reader.object(input, path, ['kind', 'constant', 'terms', 'parameterId']);
	if (raw === null) return null;
	const kind = reader.tag(raw.kind, `${path}.kind`, ['affine-length', 'integer-parameter']);
	if (kind === null) return null;
	if (expectInteger && kind !== 'integer-parameter') {
		reader.problem(
			`${path}.kind`,
			'invalid-binding-unit',
			'Repeat count requires an integer parameter binding',
		);
		return null;
	}
	if (!expectInteger && kind !== 'affine-length') {
		reader.problem(
			`${path}.kind`,
			'invalid-binding-unit',
			'Length port requires an affine-length binding',
		);
		return null;
	}
	if (kind === 'integer-parameter') {
		const strict = reader.object(input, path, ['kind', 'parameterId']);
		if (strict === null) return null;
		const parameterId = reader.opaqueId(strict.parameterId, `${path}.parameterId`);
		if (!parameterId) return null;
		const param = paramMap.get(parameterId);
		if (param === undefined) {
			reader.problem(
				`${path}.parameterId`,
				'missing-parameter',
				'Binding references an unknown parameter',
			);
			return null;
		}
		if (param.type !== 'integer') {
			reader.problem(
				`${path}.parameterId`,
				'invalid-binding-unit',
				'Repeat count binding must reference an integer parameter',
			);
			return null;
		}
		return { kind: 'integer-parameter', parameterId };
	}
	const strict = reader.object(input, path, ['kind', 'constant', 'terms']);
	if (strict === null) return null;
	const constant = reader.number(strict.constant, `${path}.constant`);
	if (constant === null) return null;
	if (!Array.isArray(strict.terms)) {
		reader.problem(`${path}.terms`, 'not-an-array', `${path}.terms must be an array`);
		return null;
	}
	const terms: ObjectAffineTerm[] = [];
	let previousParamId: string | null = null;
	for (const [tIndex, tEntry] of strict.terms.entries()) {
		const tPath = `${path}.terms[${tIndex}]`;
		const tData = reader.object(tEntry, tPath, ['parameterId', 'coefficient']);
		if (tData === null) return null;
		const parameterId = reader.opaqueId(tData.parameterId, `${tPath}.parameterId`);
		const coefficient = reader.number(tData.coefficient, `${tPath}.coefficient`);
		if (!parameterId || coefficient === null) return null;
		const param = paramMap.get(parameterId);
		if (param === undefined) {
			reader.problem(
				`${tPath}.parameterId`,
				'missing-parameter',
				'Binding references an unknown parameter',
			);
			return null;
		}
		if (param.type !== 'length') {
			reader.problem(
				`${tPath}.parameterId`,
				'invalid-binding-unit',
				'Length binding terms must reference length parameters',
			);
			return null;
		}
		if (previousParamId !== null && parameterId <= previousParamId) {
			reader.problem(
				`${tPath}.parameterId`,
				'non-canonical-terms',
				'Binding terms must be unique and ordered by parameterId',
			);
			return null;
		}
		previousParamId = parameterId;
		terms.push({ parameterId, coefficient });
	}
	return { kind: 'affine-length', constant, terms };
}

export { MAX_OBJECT_COMPONENTS };
