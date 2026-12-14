/**
 * `optical-solid/v1` (T2 G3): one homogeneous dielectric volume.
 *
 * The record is literal: a linear transmittance over a declared reference
 * distance (Beer absorption σa = −ln(T) / d per channel; a zero channel is an
 * opaque band), one index of refraction or a bounded Cauchy dispersion law,
 * and one perceptual microfacet roughness. No maps, no metalness, no surface
 * grammar: the reader keeps the shared validation order and issue messages and
 * `read.ts` dispatches here before any opaque clause.
 *
 * The `MaterialReader` import is type-only (see `read-thin-pane.ts`).
 */
import { MATERIAL_OPTICAL_SOLID_PROFILE } from './family';
import { deepFreeze } from './immutable';
import type { MaterialReader } from './read';
import { readThinPaneRecipe, resultIssues } from './read-thin-pane';

export { resultIssues };
import type { OpticalSolidRefraction, Recipe } from './types';
import type { MaterialIssue } from './issues';

export const OPTICAL_SOLID_RECIPE_KEYS = [
	'profile',
	'transmittance',
	'distance',
	'refraction',
	'roughness',
] as const;
/** The admitted index range of `optical-solid/v1`, at every visible wavelength. */
export const OPTICAL_SOLID_IOR_MIN = 1;
export const OPTICAL_SOLID_IOR_MAX = 2.5;
/** The admitted reference distance, metres. */
export const OPTICAL_SOLID_DISTANCE_MAX = 1000;
/** The admitted Cauchy B bound, µm² (flint glass is ~0.01). */
export const OPTICAL_SOLID_CAUCHY_B_MAX = 0.1;
/** The visible interval every dispersive index must stay admitted over, micrometres. */
export const OPTICAL_SOLID_VISIBLE_UM = [0.38, 0.78] as const;

export type OpticalSolidReadResult =
	| { readonly success: true; readonly recipe: Recipe }
	| { readonly success: false; readonly issues: readonly MaterialIssue[] };

function readRefraction(reader: MaterialReader, input: unknown): OpticalSolidRefraction | null {
	const record = reader.object(input, '$.refraction');
	if (record === null) return null;
	if (record.kind === 'constant') {
		reader.keys(record, '$.refraction', ['kind', 'ior']);
		const ior = reader.number(record.ior, '$.refraction.ior');
		if (ior === null) return null;
		if (ior < OPTICAL_SOLID_IOR_MIN || ior > OPTICAL_SOLID_IOR_MAX) {
			reader.problem('$.refraction.ior', 'out-of-range', 'Use an index in [1, 2.5].');
			return null;
		}
		return { kind: 'constant', ior };
	}
	if (record.kind === 'cauchy') {
		reader.keys(record, '$.refraction', ['kind', 'a', 'b', 'unit']);
		if (record.unit !== 'micrometre')
			reader.problem('$.refraction.unit', 'unknown-key', 'Use micrometre.');
		const a = reader.number(record.a, '$.refraction.a');
		const b = reader.number(record.b, '$.refraction.b');
		if (a === null || b === null || record.unit !== 'micrometre') return null;
		if (b < 0 || b > OPTICAL_SOLID_CAUCHY_B_MAX) {
			reader.problem('$.refraction.b', 'out-of-range', 'Use a Cauchy B in [0, 0.1] µm².');
			return null;
		}
		const [lo, hi] = OPTICAL_SOLID_VISIBLE_UM;
		const nRed = a + b / (hi * hi);
		const nBlue = a + b / (lo * lo);
		if (nRed < OPTICAL_SOLID_IOR_MIN || nBlue > OPTICAL_SOLID_IOR_MAX) {
			reader.problem(
				'$.refraction.a',
				'out-of-range',
				'Keep the index in [1, 2.5] from 380 to 780 nm.',
			);
			return null;
		}
		return { kind: 'cauchy', a, b, unit: 'micrometre' };
	}
	reader.problem('$.refraction.kind', 'unknown-key', 'Use constant | cauchy.');
	return null;
}

/** Read one complete optical-solid recipe, or report every refusal. */
export function readOpticalSolidRecipe(
	reader: MaterialReader,
	record: Record<string, unknown>,
): OpticalSolidReadResult {
	reader.keys(record, '$', OPTICAL_SOLID_RECIPE_KEYS);
	let transmittance: [number, number, number] | null = null;
	if (!Array.isArray(record.transmittance) || record.transmittance.length !== 3) {
		reader.problem('$.transmittance', 'invalid-type', 'Use three linear values in [0, 1].');
	} else {
		const values = record.transmittance.map((value, index) =>
			reader.unit(value, `$.transmittance[${index}]`),
		);
		if (values.every((value) => value !== null)) transmittance = values as [number, number, number];
	}
	const distance = reader.number(record.distance, '$.distance');
	if (distance !== null && !(distance > 0 && distance <= OPTICAL_SOLID_DISTANCE_MAX))
		reader.problem('$.distance', 'out-of-range', 'Use a reference distance in (0, 1000] metres.');
	const refraction = readRefraction(reader, record.refraction);
	const roughness = reader.unit(record.roughness, '$.roughness');
	if (
		transmittance === null ||
		distance === null ||
		refraction === null ||
		roughness === null ||
		reader.issues.length > 0
	)
		return { success: false, issues: resultIssues(reader) };
	return {
		success: true,
		recipe: deepFreeze({
			profile: MATERIAL_OPTICAL_SOLID_PROFILE as typeof MATERIAL_OPTICAL_SOLID_PROFILE,
			transmittance,
			distance,
			refraction,
			roughness,
		}),
	};
}

/** The families with a dedicated grammar module (no shared PBR surface). */
export function isDedicatedFamily(family: string): family is 'thin-pane' | 'optical-solid' {
	return family === 'thin-pane' || family === 'optical-solid';
}

/** Read a dedicated-grammar recipe (G2 pane or G3 optical solid). */
export function readDedicatedRecipe(
	family: 'thin-pane' | 'optical-solid',
	reader: MaterialReader,
	record: Record<string, unknown>,
) {
	return family === 'thin-pane'
		? readThinPaneRecipe(reader, record)
		: readOpticalSolidRecipe(reader, record);
}
