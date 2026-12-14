/**
 * Whether a Finish's enabled mapped roles can all share one metric chart.
 *
 * Align changes the sampling of every enabled metric map. A role that reads an
 * explicit native UV set cannot share that chart, so an operation that would
 * silently align only the other roles is refused here, in the shared planner.
 */
import { isSolidWoodRecipe } from './solid-wood';
import { isCraftSurfaceRecipe } from './craft-surface';
import {
	MATERIAL_MAP_ROLES,
	isOpticalSolidRecipe,
	isThinPaneRecipe,
	type FinishOverrides,
	type MapRole,
	type Mapping,
	type Recipe,
} from './types';

export type FinishAlignmentEligibility =
	| {
			readonly kind: 'eligible';
			readonly roles: readonly { readonly role: MapRole; readonly mapping: Mapping }[];
	  }
	| {
			readonly kind: 'refused';
			readonly code: 'no-mapped-role' | 'uv-mapping';
			readonly message: string;
	  };

export function finishAlignmentEligibility(
	base: Recipe | null,
	overrides: FinishOverrides | undefined,
): FinishAlignmentEligibility {
	if (base === null) {
		return {
			kind: 'refused',
			code: 'no-mapped-role',
			message: 'That Finish has no available material definition to align.',
		};
	}
	if (isSolidWoodRecipe(base) || isCraftSurfaceRecipe(base)) {
		return {
			kind: 'refused',
			code: 'no-mapped-role',
			message: `P4 Align applies to admitted 2D maps only; ${base.profile} uses a 3D material frame.`,
		};
	}
	if (isThinPaneRecipe(base)) {
		return {
			kind: 'refused',
			code: 'no-mapped-role',
			message: 'A qualified thin pane reads no map; its colour is an optical filter.',
		};
	}
	if (isOpticalSolidRecipe(base)) {
		return {
			kind: 'refused',
			code: 'no-mapped-role',
			message: 'An optical solid reads no map; its colour is volume absorption.',
		};
	}
	const setMapping = overrides?.mapping ?? base.mapping;
	const roles: { role: MapRole; mapping: Mapping }[] = [];
	for (const role of MATERIAL_MAP_ROLES) {
		const override = overrides?.maps?.[role];
		if (override === null) continue;
		const binding = override ?? base.maps[role];
		if (binding === undefined) continue;
		const mapping = binding.mapping ?? setMapping;
		if (mapping.kind === 'uv') {
			return {
				kind: 'refused',
				code: 'uv-mapping',
				message: `The Finish's ${role} role uses an explicit UV set; Align cannot share its metric chart.`,
			};
		}
		roles.push({ role, mapping });
	}
	if (roles.length === 0) {
		return {
			kind: 'refused',
			code: 'no-mapped-role',
			message: 'That Finish has no enabled mapped role for Align to move.',
		};
	}
	return { kind: 'eligible', roles };
}
