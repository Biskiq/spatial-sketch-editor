import {
	GeometryCoreError,
	PROFILE_LIMITS,
	evaluatePiercedProfile,
	evaluateProfile,
	extrudeProfile,
	revolveProfile,
} from '@portfolio/geometry-core';
import type {
	SceneFormAnchor,
	SceneFormEntity,
	SceneFormHole,
	SceneFormPlane,
	SceneFormSource,
	SceneRevolveAxis,
} from '../../scene';
import type { SceneDocumentIssue } from '../types';
import type { JsonRecord } from '../readers';
import {
	addIssue,
	assertAllowedKeys,
	isRecord,
	readOptionalString,
	readRequiredBoolean,
	readRequiredNumber,
	readRequiredString,
	readVec3,
	rejectRoomId,
} from '../readers';
import type { EntityParserOptions } from './contracts';
import { parseEntityTransform } from './entities';
import { parseEntityMaterialFrame } from './materials';

function parseFormAnchor(
	input: unknown,
	path: string,
	issues: SceneDocumentIssue[],
): SceneFormAnchor | undefined {
	if (!isRecord(input)) {
		addIssue(issues, path, 'invalid_type', 'Expected an outline anchor object');
		return undefined;
	}
	assertAllowedKeys(input, ['key', 'u', 'v', 'smooth'], path, issues);
	const key = readRequiredNumber(input, 'key', path, issues);
	if (key !== undefined && (!Number.isSafeInteger(key) || key <= 0)) {
		addIssue(
			issues,
			`${path}.key`,
			'invalid_key',
			'An outline anchor key must be a positive safe integer',
		);
	}
	const u = readRequiredNumber(input, 'u', path, issues);
	const v = readRequiredNumber(input, 'v', path, issues);
	const smooth = readRequiredBoolean(input, 'smooth', path, issues);
	if (key === undefined || u === undefined || v === undefined || smooth === undefined) {
		return undefined;
	}
	return { key, u, v, smooth };
}

function parseFormHole(
	input: unknown,
	path: string,
	issues: SceneDocumentIssue[],
): SceneFormHole | undefined {
	if (!isRecord(input)) {
		addIssue(issues, path, 'invalid_type', 'Expected a hole loop object');
		return undefined;
	}
	assertAllowedKeys(input, ['key', 'outline'], path, issues);
	const key = readRequiredNumber(input, 'key', path, issues);
	if (key !== undefined && (!Number.isSafeInteger(key) || key <= 0)) {
		addIssue(
			issues,
			`${path}.key`,
			'invalid_key',
			'A hole loop key must be a positive safe integer',
		);
	}
	const outlinePath = `${path}.outline`;
	let outline: SceneFormAnchor[] | undefined;
	if (!Array.isArray(input.outline)) {
		addIssue(issues, outlinePath, 'invalid_type', 'Expected an array of hole anchors');
	} else {
		const parsed = input.outline.map((anchor: unknown, index: number) =>
			parseFormAnchor(anchor, `${outlinePath}[${index}]`, issues),
		);
		outline = parsed.every((anchor): anchor is SceneFormAnchor => anchor !== undefined)
			? parsed
			: undefined;
	}
	if (key === undefined || outline === undefined) return undefined;
	return { key, outline };
}

function parseRevolveFormSource(
	input: JsonRecord,
	generator: JsonRecord,
	path: string,
	generatorPath: string,
	issues: SceneDocumentIssue[],
): SceneFormSource | undefined {
	assertAllowedKeys(generator, ['kind', 'axis', 'seam', 'outline'], generatorPath, issues);
	const axisRaw = readRequiredString(generator, 'axis', generatorPath, issues);
	const axis: SceneRevolveAxis | undefined =
		axisRaw === 'x' || axisRaw === 'y' || axisRaw === 'z' ? axisRaw : undefined;
	if (axisRaw !== undefined && axis === undefined) {
		addIssue(
			issues,
			`${generatorPath}.axis`,
			'unsupported_axis',
			`Unsupported revolve axis: ${axisRaw}`,
		);
	}
	const seam = readRequiredNumber(generator, 'seam', generatorPath, issues);
	if (seam !== undefined && (!Number.isFinite(seam) || seam < -Math.PI * 2 || seam > Math.PI * 2)) {
		addIssue(
			issues,
			`${generatorPath}.seam`,
			'invalid_seam',
			'Revolve seam must be a finite angle within [-2π, 2π]',
		);
	}
	const outlinePath = `${generatorPath}.outline`;
	let outline: SceneFormAnchor[] | undefined;
	if (!Array.isArray(generator.outline)) {
		addIssue(issues, outlinePath, 'invalid_type', 'Expected an array of meridian anchors');
	} else {
		const parsed = generator.outline.map((anchor, index) =>
			parseFormAnchor(anchor, `${outlinePath}[${index}]`, issues),
		);
		outline = parsed.every((anchor): anchor is SceneFormAnchor => anchor !== undefined)
			? parsed
			: undefined;
	}
	const scale = readVec3(input.scale, `${path}.scale`, issues);
	if (scale !== undefined) {
		for (const [index, factor] of scale.entries()) {
			if (factor < PROFILE_LIMITS.minScale || factor > PROFILE_LIMITS.maxScale) {
				addIssue(
					issues,
					`${path}.scale[${index}]`,
					'invalid_scale',
					`A form scale factor must be within [${PROFILE_LIMITS.minScale}, ${PROFILE_LIMITS.maxScale}]`,
				);
			}
		}
	}
	const nextKey = readRequiredNumber(input, 'nextKey', path, issues);
	if (nextKey !== undefined && (!Number.isSafeInteger(nextKey) || nextKey <= 0)) {
		addIssue(
			issues,
			`${path}.nextKey`,
			'invalid_next_key',
			'nextKey must be a positive safe integer',
		);
	}
	if (
		axis === undefined ||
		seam === undefined ||
		!Number.isFinite(seam) ||
		seam < -Math.PI * 2 ||
		seam > Math.PI * 2 ||
		outline === undefined ||
		scale === undefined ||
		scale.some((f) => f < PROFILE_LIMITS.minScale || f > PROFILE_LIMITS.maxScale) ||
		nextKey === undefined ||
		!Number.isSafeInteger(nextKey) ||
		nextKey <= 0
	) {
		return undefined;
	}
	const issuesBefore = issues.length;
	try {
		revolveProfile({ profile: evaluateProfile(outline), axis, seam, scale });
	} catch (error) {
		if (error instanceof GeometryCoreError && error.issues.length > 0) {
			for (const issue of error.issues) {
				addIssue(
					issues,
					outlinePath,
					issue.code,
					`${issue.code} at meridian controls ${issue.anchorKeys.join(', ')}`,
				);
			}
		} else {
			addIssue(
				issues,
				outlinePath,
				'invalid_form_body',
				error instanceof Error ? error.message : 'The revolved form body cannot evaluate',
			);
		}
		return undefined;
	}
	if (outline.some((anchor) => nextKey <= anchor.key)) {
		addIssue(
			issues,
			`${path}.nextKey`,
			'invalid_next_key',
			'nextKey must be greater than every meridian anchor key',
		);
	}
	return issues.length > issuesBefore
		? undefined
		: { generator: { kind: 'revolve', axis, seam, outline }, scale, nextKey };
}

export function parseFormSource(
	input: unknown,
	path: string,
	issues: SceneDocumentIssue[],
): SceneFormSource | undefined {
	if (!isRecord(input)) {
		addIssue(issues, path, 'invalid_type', 'Expected a form source object');
		return undefined;
	}
	assertAllowedKeys(input, ['generator', 'scale', 'nextKey'], path, issues);
	const generatorPath = `${path}.generator`;
	if (!isRecord(input.generator)) {
		addIssue(issues, generatorPath, 'invalid_type', 'Expected a form generator object');
		return undefined;
	}
	const kind = readRequiredString(input.generator, 'kind', generatorPath, issues);
	if (kind !== undefined && kind !== 'extrude' && kind !== 'revolve') {
		addIssue(
			issues,
			`${generatorPath}.kind`,
			'unsupported_generator',
			`Unsupported form generator kind: ${kind}`,
		);
	}
	if (kind === 'revolve') {
		return parseRevolveFormSource(input, input.generator, path, generatorPath, issues);
	}
	assertAllowedKeys(
		input.generator,
		['kind', 'plane', 'outline', 'extent', 'holes'],
		generatorPath,
		issues,
	);
	const planeRaw = readRequiredString(input.generator, 'plane', generatorPath, issues);
	const plane: SceneFormPlane | undefined =
		planeRaw === 'plan' || planeRaw === 'elevation' ? planeRaw : undefined;
	if (planeRaw !== undefined && plane === undefined) {
		addIssue(
			issues,
			`${generatorPath}.plane`,
			'unsupported_plane',
			`Unsupported form plane: ${planeRaw}`,
		);
	}
	const outlinePath = `${generatorPath}.outline`;
	let outline: SceneFormAnchor[] | undefined;
	if (!Array.isArray(input.generator.outline)) {
		addIssue(issues, outlinePath, 'invalid_type', 'Expected an array of outline anchors');
	} else {
		const parsed = input.generator.outline.map((anchor, index) =>
			parseFormAnchor(anchor, `${outlinePath}[${index}]`, issues),
		);
		outline = parsed.every((anchor): anchor is SceneFormAnchor => anchor !== undefined)
			? parsed
			: undefined;
	}
	const holesPath = `${generatorPath}.holes`;
	let holes: SceneFormHole[] | undefined;
	if (!Array.isArray(input.generator.holes)) {
		addIssue(issues, holesPath, 'invalid_type', 'Expected an array of form hole loops');
	} else {
		const parsed = input.generator.holes.map((hole, index) =>
			parseFormHole(hole, `${holesPath}[${index}]`, issues),
		);
		holes = parsed.every((hole): hole is SceneFormHole => hole !== undefined) ? parsed : undefined;
	}
	const extent = readRequiredNumber(input.generator, 'extent', generatorPath, issues);
	if (
		extent !== undefined &&
		(extent < PROFILE_LIMITS.minExtentMeters || extent > PROFILE_LIMITS.maxExtentMeters)
	) {
		addIssue(
			issues,
			`${generatorPath}.extent`,
			'invalid_extent',
			`Extent must be within [${PROFILE_LIMITS.minExtentMeters}, ${PROFILE_LIMITS.maxExtentMeters}] m`,
		);
	}
	const scale = readVec3(input.scale, `${path}.scale`, issues);
	if (scale !== undefined) {
		for (const [index, factor] of scale.entries()) {
			if (factor < PROFILE_LIMITS.minScale || factor > PROFILE_LIMITS.maxScale) {
				addIssue(
					issues,
					`${path}.scale[${index}]`,
					'invalid_scale',
					`A form scale factor must be within [${PROFILE_LIMITS.minScale}, ${PROFILE_LIMITS.maxScale}]`,
				);
			}
		}
	}
	const nextKey = readRequiredNumber(input, 'nextKey', path, issues);
	if (nextKey !== undefined && (!Number.isSafeInteger(nextKey) || nextKey <= 0)) {
		addIssue(
			issues,
			`${path}.nextKey`,
			'invalid_next_key',
			'nextKey must be a positive safe integer',
		);
	}
	if (
		kind === 'extrude' &&
		plane !== undefined &&
		outline !== undefined &&
		holes !== undefined &&
		extent !== undefined &&
		extent >= PROFILE_LIMITS.minExtentMeters &&
		extent <= PROFILE_LIMITS.maxExtentMeters &&
		scale !== undefined &&
		scale.every(
			(factor) => factor >= PROFILE_LIMITS.minScale && factor <= PROFILE_LIMITS.maxScale,
		) &&
		nextKey !== undefined &&
		Number.isSafeInteger(nextKey) &&
		nextKey > 0
	) {
		const issuesBeforeProfile = issues.length;
		let source: SceneFormSource | undefined;
		try {
			// The one pierced-profile evaluator validates every loop and its cap
			// triangulation. Its typed issues are retained rather than re-validating.
			const profile = evaluatePiercedProfile({ outer: outline, holes });
			extrudeProfile({ profile, extent, scale, plane });
			source = {
				generator: { kind: 'extrude', plane, outline, extent, holes },
				scale,
				nextKey,
			};
		} catch (error) {
			if (error instanceof GeometryCoreError && error.issues.length > 0) {
				for (const issue of error.issues)
					addIssue(
						issues,
						outlinePath,
						issue.code,
						`${issue.code} at profile controls ${issue.anchorKeys.join(', ')}`,
					);
			} else
				addIssue(
					issues,
					outlinePath,
					'invalid_form_body',
					error instanceof Error ? error.message : 'The form body cannot evaluate',
				);
		}
		if (source !== undefined) {
			const keys = [
				...outline.map((anchor) => anchor.key),
				...holes.flatMap((hole) => [hole.key, ...hole.outline.map((anchor) => anchor.key)]),
			];
			if (keys.some((key) => nextKey <= key)) {
				addIssue(
					issues,
					`${path}.nextKey`,
					'invalid_next_key',
					'nextKey must be greater than every outline, hole and hole-anchor key',
				);
			}
		}
		if (issues.length > issuesBeforeProfile) return undefined;
		return source;
	}
	return undefined;
}

export function parseFormEntity(
	input: JsonRecord,
	path: string,
	issues: SceneDocumentIssue[],
	options: EntityParserOptions,
): SceneFormEntity | undefined {
	rejectRoomId(input, 'roomId', path, issues);
	assertAllowedKeys(
		input,
		[
			'kind',
			'id',
			'name',
			'roomId',
			'form',
			'materialId',
			'castShadow',
			'receiveShadow',
			'position',
			'rotation',
			'materialInstanceId',
			...(options.projectSceneLinks ? ['materialFrame'] : []),
		],
		path,
		issues,
	);
	const id = readRequiredString(input, 'id', path, issues);
	const name = readRequiredString(input, 'name', path, issues);
	const form = parseFormSource(input.form, `${path}.form`, issues);
	const materialIdRaw = readRequiredString(input, 'materialId', path, issues);
	const materialId =
		materialIdRaw && options.isKnownMaterialId(materialIdRaw)
			? (materialIdRaw as SceneFormEntity['materialId'])
			: undefined;
	if (materialIdRaw && !materialId) {
		addIssue(
			issues,
			`${path}.materialId`,
			'unknown_material',
			`Unknown material: ${materialIdRaw}`,
		);
	}
	const castShadow = readRequiredBoolean(input, 'castShadow', path, issues);
	const receiveShadow = readRequiredBoolean(input, 'receiveShadow', path, issues);
	// A form is a renderable entity like any other, so the shared material
	// instance override is admitted exactly when the caller's policy allows it.
	const materialInstanceId = options.allowMaterialInstance
		? readOptionalString(input, 'materialInstanceId', path, issues)
		: undefined;
	const materialFrame = parseEntityMaterialFrame(input, path, issues, options);
	const transform = parseEntityTransform(input, path, issues);
	if (
		!id ||
		!name ||
		!form ||
		!materialId ||
		castShadow === undefined ||
		receiveShadow === undefined ||
		!transform ||
		materialFrame === null ||
		(options.allowMaterialInstance && 'materialInstanceId' in input && !materialInstanceId)
	) {
		return undefined;
	}
	return {
		kind: 'form',
		id,
		name,
		form,
		materialId,
		castShadow,
		receiveShadow,
		position: transform.position,
		rotation: transform.rotation,
		...(materialInstanceId === undefined ? {} : { materialInstanceId }),
		...(materialFrame === undefined ? {} : { materialFrame }),
	};
}
