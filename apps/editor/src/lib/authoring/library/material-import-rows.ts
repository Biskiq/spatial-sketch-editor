/**
 * The import sheet's per-file wording (approved D11 clean set): the PBR names a
 * creator expects, never raw role keys. A packed file reads as all three of its
 * channels whichever role the proposal listed first.
 */
import type { RoleChoice } from '@portfolio/project-model/material-authoring';

const ROLE_NAMES: Readonly<Record<RoleChoice['role'], string>> = {
	color: 'Colour',
	normal: 'Normal',
	roughness: 'Roughness',
	metalness: 'Metal',
	occlusion: 'Occlusion',
};

export function importRowReadsAs(choice: RoleChoice): string {
	if (choice.source === 'packed-orm') return 'Occlusion · Roughness · Metal';
	if (choice.source === 'packed-rma') return 'Roughness · Metal · Occlusion';
	return ROLE_NAMES[choice.role];
}

export function importRowNote(choice: RoleChoice): string {
	if (choice.source === 'packed-orm' || choice.source === 'packed-rma') return 'packed R · G · B';
	if (choice.invert) return 'gloss, inverted to roughness';
	if (choice.role === 'color') return 'sRGB base colour';
	if (choice.role === 'normal') {
		if (choice.acknowledge === 'normal-convention') return 'generic name — Y direction not stated';
		return choice.convention === '-Y'
			? 'DirectX (−Y) — from the name'
			: 'OpenGL (+Y) — from the name';
	}
	return `reads ${(choice.component ?? 'r').toUpperCase()}`;
}
