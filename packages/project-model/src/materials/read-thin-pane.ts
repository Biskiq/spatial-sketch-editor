/**
 * `pbr-thin-pane/v1`: the qualified plane's literal colour and roughness.
 *
 * The family is one surface with no maps, no metalness and no standard
 * construction, so its whole record is read here. The reader keeps the same
 * validation order, the same issue messages and the same frozen recipe as the
 * other families; `read.ts` dispatches to it before the shared opaque surface
 * clause so no opaque path can read a pane as glass with a transmission scalar.
 *
 * The `MaterialReader` import is type-only: the class lives in `read.ts`, which
 * imports this module, so no runtime edge points back.
 */
import { MATERIAL_THIN_PANE_PROFILE } from './family';
import { deepFreeze } from './immutable';
import { dedupeMaterialIssues, type MaterialIssue } from './issues';
import type { MaterialReader } from './read';
import type { Recipe } from './types';

/** `pbr-thin-pane/v1` adds nothing: literal colour and roughness only. */
const THIN_PANE_RECIPE_KEYS = ['profile', 'color', 'roughness'] as const;
const THIN_PANE_MAX_ROUGHNESS = 0.2;

export type ThinPaneReadResult =
	| { readonly success: true; readonly recipe: Recipe }
	| { readonly success: false; readonly issues: readonly MaterialIssue[] };

/** The shared failure payload: every issue the record produced, deduped. */
export function resultIssues(reader: MaterialReader): readonly MaterialIssue[] {
	return dedupeMaterialIssues(reader.issues);
}

/** Read one complete thin-pane recipe, or report every refusal. */
export function readThinPaneRecipe(
	reader: MaterialReader,
	record: Record<string, unknown>,
): ThinPaneReadResult {
	reader.keys(record, '$', THIN_PANE_RECIPE_KEYS);
	const colour = reader.colour(record.color, '$.color');
	const roughness = reader.unit(record.roughness, '$.roughness');
	if (roughness !== null && roughness > THIN_PANE_MAX_ROUGHNESS)
		reader.problem(
			'$.roughness',
			'out-of-range',
			'Use a roughness in [0, 0.2]; a qualified pane is smooth.',
		);
	if (
		colour === null ||
		roughness === null ||
		roughness > THIN_PANE_MAX_ROUGHNESS ||
		reader.issues.length > 0
	)
		return { success: false, issues: resultIssues(reader) };
	return {
		success: true,
		recipe: deepFreeze({
			profile: MATERIAL_THIN_PANE_PROFILE as typeof MATERIAL_THIN_PANE_PROFILE,
			color: colour,
			roughness,
		}),
	};
}
