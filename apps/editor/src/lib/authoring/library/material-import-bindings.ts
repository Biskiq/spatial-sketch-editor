/** One candidate's typed role bindings, after the creator's conflict choices. */
import {
	draftRoleEditOf,
	type DraftRoleEdit,
	type SetCandidate,
} from '@portfolio/project-model/material-authoring';
import type { MapRole } from '@portfolio/project-model/materials';

export function roleBindingsForCandidate(input: {
	readonly candidate: SetCandidate;
	readonly conflictChoices: Readonly<Partial<Record<MapRole, string>>>;
	readonly normalConvention: '+Y' | '-Y';
}): Partial<Record<MapRole, DraftRoleEdit>> | null {
	const { candidate, conflictChoices, normalConvention } = input;
	const roles: Partial<Record<MapRole, DraftRoleEdit>> = {};

	for (const choice of candidate.roleChoices) {
		roles[choice.role] =
			choice.role === 'normal'
				? { role: 'normal', file: choice.file, convention: normalConvention }
				: draftRoleEditOf(choice);
	}

	for (const conflict of candidate.conflicts) {
		const pickedFile = conflictChoices[conflict.role];
		if (!pickedFile) return null;
		const choice = conflict.alternatives.find((entry) => entry.file === pickedFile);
		if (choice === undefined) return null;
		roles[conflict.role] =
			conflict.role === 'normal'
				? { role: 'normal', file: choice.file, convention: normalConvention }
				: draftRoleEditOf(choice);
	}

	return Object.keys(roles).length === 0 ? null : roles;
}
