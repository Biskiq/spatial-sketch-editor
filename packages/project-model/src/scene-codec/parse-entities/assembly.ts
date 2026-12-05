import type { SceneAssemblyEntity } from '../../object-definition';
import type { SceneDocumentIssue } from '../types';
import {
	addIssue,
	assertAllowedKeys,
	readRequiredString,
	readVec3,
	type JsonRecord,
} from '../readers';

export function parseAssemblyEntity(
	input: JsonRecord,
	path: string,
	issues: SceneDocumentIssue[],
): SceneAssemblyEntity | undefined {
	assertAllowedKeys(
		input,
		['kind', 'id', 'name', 'position', 'rotation', 'definitionId', 'definitionRevision'],
		path,
		issues,
	);
	const id = readRequiredString(input, 'id', path, issues);
	const name = readRequiredString(input, 'name', path, issues);
	const definitionId = readRequiredString(input, 'definitionId', path, issues);
	const definitionRevision = readRequiredString(input, 'definitionRevision', path, issues);
	const position = readVec3(input.position, `${path}.position`, issues);
	const rotation = readVec3(input.rotation, `${path}.rotation`, issues);
	if (!id || !name || !definitionId || !definitionRevision || !position || !rotation) return;
	if (rotation[0] !== 0 || rotation[2] !== 0) {
		addIssue(
			issues,
			`${path}.rotation`,
			'invalid_rotation',
			'An assembly root can turn about world Y only',
		);
		return;
	}
	return { kind: 'assembly', id, name, definitionId, definitionRevision, position, rotation };
}
