/**
 * P7 optical-family completion.
 *
 * The shared `pbr-metallic-roughness/v1` surface grammar is read once in
 * `read.ts`; this module supplies only the fields a family adds and the exact
 * family record. Keeping it here keeps the opaque reader's clause order and
 * length unchanged, which is what preserves its canonical bytes and hash.
 */
import { MATERIAL_CUTOUT_PROFILE, MATERIAL_GLOW_PROFILE } from './family';
import type { MaterialReader } from './read';
import type { PbrSurfaceRecipe, Recipe } from './types';
import { readSolidWoodRecipe } from './solid-wood';
import { readCraftSurfaceRecipe } from './craft-surface';

/** The procedural families' whole readers: they share no PBR surface grammar. */
export const PROCEDURAL_READERS = {
	'solid-wood': readSolidWoodRecipe,
	'craft-surface': readCraftSurfaceRecipe,
} as const;

const ALPHA_CUTOFF_MIN_EXCLUSIVE = 0;
const ALPHA_CUTOFF_MAX = 1;

/** A finite coverage threshold in (0, 1]. */
export function readAlphaCutoff(reader: MaterialReader, input: unknown): number | null {
	const value = reader.number(input, '$.alphaCutoff');
	if (value === null) return null;
	if (value <= ALPHA_CUTOFF_MIN_EXCLUSIVE || value > ALPHA_CUTOFF_MAX) {
		reader.problem('$.alphaCutoff', 'out-of-range', 'Use a cutoff in (0, 1].');
		return null;
	}
	return value;
}

/** A finite emission strength in [0, 1]. */
export function readEmissionStrength(reader: MaterialReader, input: unknown): number | null {
	const value = reader.number(input, '$.emissionStrength');
	if (value === null) return null;
	if (value < 0 || value > 1) {
		reader.problem('$.emissionStrength', 'out-of-range', 'Use a strength in [0, 1].');
		return null;
	}
	return value;
}

/**
 * Read the added fields and build the family record.
 *
 * A missing required field is reported at its own path and returns `null`; the
 * caller returns the accumulated reader issues, so a cutout without a cutoff and
 * a Glow without a colour are structural refusals rather than normalized
 * defaults. `surface` has already parsed.
 */
export function completeFamilyRecipe(
	reader: MaterialReader,
	family: 'cutout' | 'glow',
	surface: PbrSurfaceRecipe,
	record: Record<string, unknown>,
): Recipe | null {
	if (family === 'cutout') {
		if (record.alphaCutoff === undefined) {
			reader.problem('$.alphaCutoff', 'missing-field', 'Provide alphaCutoff.');
			return null;
		}
		const alphaCutoff = readAlphaCutoff(reader, record.alphaCutoff);
		if (alphaCutoff === null) return null;
		return { profile: MATERIAL_CUTOUT_PROFILE, ...surface, alphaCutoff };
	}
	if (record.emissionColor === undefined) {
		reader.problem('$.emissionColor', 'missing-field', 'Provide emissionColor.');
		return null;
	}
	const emissionColor = reader.colour(record.emissionColor, '$.emissionColor');
	if (emissionColor === null) return null;
	if (record.emissionStrength === undefined) {
		reader.problem('$.emissionStrength', 'missing-field', 'Provide emissionStrength.');
		return null;
	}
	const emissionStrength = readEmissionStrength(reader, record.emissionStrength);
	if (emissionStrength === null) return null;
	return { profile: MATERIAL_GLOW_PROFILE, ...surface, emissionColor, emissionStrength };
}
