/**
 * C1 · Versioned `solid-wood/v1` material grammar, validation and summary.
 *
 * Represents a coherent three-dimensional solid-wood stock volume with metric
 * lengths, linear end-point colours, ring spacing, latewood fraction, bounded
 * low-frequency distortion, earlywood/latewood roughness pair, invertible
 * stock frame, integer variation seed, per-member variation coefficients and
 * tangent-field binding consumed by C2.
 */
import { MATERIAL_SOLID_WOOD_PROFILE } from './family';
import type { MaterialReader } from './read';
import type { Recipe } from './types';

export type LinearRgb = readonly [number, number, number];
export type Vec3 = readonly [number, number, number];

export type SolidWoodStockFrame = {
	readonly originMeters: Vec3;
	readonly radial: Vec3;
	readonly tangential: Vec3;
	readonly fibre: Vec3;
};

export type SolidWoodDistortion = {
	readonly ringWobbleMeters: number;
	readonly wobbleFrequency: number;
	readonly fibreStretch: number;
	readonly poreStrength: number;
	readonly rayStrength: number;
	readonly grainNormalStrength: number;
	readonly bevelRadiusMeters: number;
};

export type SolidWoodVariation = {
	readonly perMember: boolean;
	readonly phaseJitter: number;
	readonly colorJitter: number;
	readonly roughnessJitter: number;
};

export const SOLID_WOOD_TANGENT_MODES = ['wood-fibre', 'circumferential', 'isotropic'] as const;
export type SolidWoodTangentMode = (typeof SOLID_WOOD_TANGENT_MODES)[number];

export type SolidWoodTangentField = {
	readonly mode: SolidWoodTangentMode;
	readonly anisotropyStrength: number;
};

export type SolidWoodRecipe = {
	readonly profile: typeof MATERIAL_SOLID_WOOD_PROFILE;
	readonly earlywoodColor: LinearRgb;
	readonly latewoodColor: LinearRgb;
	readonly ringSpacingMeters: number;
	readonly latewoodFraction: number;
	readonly distortion: SolidWoodDistortion;
	readonly roughness: readonly [number, number];
	readonly stockFrame: SolidWoodStockFrame;
	readonly seed: number;
	readonly variation: SolidWoodVariation;
	readonly tangentField: SolidWoodTangentField;
};

export const SOLID_WOOD_ORIGIN_LIMIT_METERS = 1000;
export const SOLID_WOOD_BASIS_MIN_NORM = 1e-3;
export const SOLID_WOOD_BASIS_MAX_NORM = 1e3;
export const SOLID_WOOD_RING_SPACING_MIN_METERS = 0.0005;
export const SOLID_WOOD_RING_SPACING_MAX_METERS = 0.5;
export const SOLID_WOOD_WOBBLE_MAX_METERS = 0.1;
export const SOLID_WOOD_WOBBLE_FREQ_MIN = 0.1;
export const SOLID_WOOD_WOBBLE_FREQ_MAX = 40;
export const SOLID_WOOD_FIBRE_STRETCH_MIN = 1;
export const SOLID_WOOD_FIBRE_STRETCH_MAX = 40;
export const SOLID_WOOD_GRAIN_NORMAL_MAX = 2;
export const SOLID_WOOD_BEVEL_MAX_METERS = 0.05;
export const SOLID_WOOD_COLOR_JITTER_MAX = 0.25;
export const SOLID_WOOD_ROUGHNESS_JITTER_MAX = 0.25;
export const SOLID_WOOD_SEED_MAX = 0xffffffff;

export const SOLID_WOOD_RECIPE_KEYS = [
	'profile',
	'earlywoodColor',
	'latewoodColor',
	'ringSpacingMeters',
	'latewoodFraction',
	'distortion',
	'roughness',
	'stockFrame',
	'seed',
	'variation',
	'tangentField',
] as const;

const STOCK_FRAME_KEYS = ['originMeters', 'radial', 'tangential', 'fibre'] as const;
const DISTORTION_KEYS = [
	'ringWobbleMeters',
	'wobbleFrequency',
	'fibreStretch',
	'poreStrength',
	'rayStrength',
	'grainNormalStrength',
	'bevelRadiusMeters',
] as const;
const VARIATION_KEYS = ['perMember', 'phaseJitter', 'colorJitter', 'roughnessJitter'] as const;
const TANGENT_FIELD_KEYS = ['mode', 'anisotropyStrength'] as const;

/** Default straight-grained block with the pith offset outside the plank. */
export const DEFAULT_SOLID_WOOD_RECIPE: SolidWoodRecipe = {
	profile: MATERIAL_SOLID_WOOD_PROFILE,
	earlywoodColor: [0.34, 0.19, 0.09],
	latewoodColor: [0.13, 0.065, 0.03],
	ringSpacingMeters: 0.012,
	latewoodFraction: 0.3,
	distortion: {
		ringWobbleMeters: 0.0045,
		wobbleFrequency: 2.5,
		fibreStretch: 8.0,
		poreStrength: 0.35,
		rayStrength: 0.22,
		grainNormalStrength: 0.25,
		bevelRadiusMeters: 0,
	},
	roughness: [0.58, 0.42],
	stockFrame: {
		originMeters: [0.22, 0, -0.35],
		radial: [1, 0, 0],
		tangential: [0, 0, -1],
		fibre: [0, 1, 0],
	},
	seed: 104729,
	variation: {
		perMember: false,
		phaseJitter: 0.35,
		colorJitter: 0.08,
		roughnessJitter: 0.05,
	},
	tangentField: {
		mode: 'wood-fibre',
		anisotropyStrength: 0.7,
	},
};

export function isSolidWoodRecipe(recipe: Recipe): recipe is SolidWoodRecipe {
	return recipe.profile === MATERIAL_SOLID_WOOD_PROFILE;
}

function clean(value: number): number {
	return value === 0 ? 0 : value;
}

function linearToSrgbByte(c: number): number {
	const clamped = Math.max(0, Math.min(1, c));
	const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
	return Math.round(srgb * 255);
}

/** Representative sRGB `#rrggbb` and roughness summary for flat-colour/legacy readers. */
export function solidWoodRepresentativeSummary(recipe: SolidWoodRecipe): {
	readonly color: string;
	readonly roughness: number;
	readonly metalness: 0;
} {
	const f = recipe.latewoodFraction;
	const r = recipe.earlywoodColor[0] * (1 - f) + recipe.latewoodColor[0] * f;
	const g = recipe.earlywoodColor[1] * (1 - f) + recipe.latewoodColor[1] * f;
	const b = recipe.earlywoodColor[2] * (1 - f) + recipe.latewoodColor[2] * f;
	const hex =
		'#' +
		[r, g, b].map((channel) => linearToSrgbByte(channel).toString(16).padStart(2, '0')).join('');
	const roughness = recipe.roughness[0] * (1 - f) + recipe.roughness[1] * f;
	return { color: hex, roughness, metalness: 0 };
}

export function readBoundedNumber(
	reader: MaterialReader,
	input: unknown,
	path: string,
	min: number,
	max: number,
	minExclusive = false,
	maxExclusive = false,
): number | null {
	const value = reader.number(input, path);
	if (value === null) return null;
	const lowOk = minExclusive ? value > min : value >= min;
	const highOk = maxExclusive ? value < max : value <= max;
	if (!lowOk || !highOk) {
		reader.problem(
			path,
			'out-of-range',
			`Use a value in ${minExclusive ? '(' : '['}${min}, ${max}${maxExclusive ? ')' : ']'}.`,
		);
		return null;
	}
	return clean(value);
}

export function readVec3(
	reader: MaterialReader,
	input: unknown,
	path: string,
	min = -Infinity,
	max = Infinity,
): Vec3 | null {
	if (!Array.isArray(input) || input.length !== 3) {
		reader.problem(path, 'invalid-type', 'Use a three-number array.');
		return null;
	}
	const x = reader.number(input[0], `${path}[0]`);
	const y = reader.number(input[1], `${path}[1]`);
	const z = reader.number(input[2], `${path}[2]`);
	if (x === null || y === null || z === null) return null;
	for (const [index, val] of [x, y, z].entries()) {
		if (val < min || val > max) {
			reader.problem(`${path}[${index}]`, 'out-of-range', `Use a value in [${min}, ${max}].`);
			return null;
		}
	}
	return [clean(x), clean(y), clean(z)];
}

export function basisDeterminant(r: Vec3, t: Vec3, f: Vec3): number {
	return (
		r[0] * (t[1] * f[2] - t[2] * f[1]) -
		t[0] * (r[1] * f[2] - r[2] * f[1]) +
		f[0] * (r[1] * t[2] - r[2] * t[1])
	);
}

export function readStockFrame(
	reader: MaterialReader,
	input: unknown,
	path: string,
): SolidWoodStockFrame | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, STOCK_FRAME_KEYS);
	for (const key of STOCK_FRAME_KEYS) reader.required(record, path, key);
	const originMeters =
		record.originMeters === undefined
			? null
			: readVec3(
					reader,
					record.originMeters,
					`${path}.originMeters`,
					-SOLID_WOOD_ORIGIN_LIMIT_METERS,
					SOLID_WOOD_ORIGIN_LIMIT_METERS,
				);
	const radial =
		record.radial === undefined ? null : readVec3(reader, record.radial, `${path}.radial`);
	const tangential =
		record.tangential === undefined
			? null
			: readVec3(reader, record.tangential, `${path}.tangential`);
	const fibre = record.fibre === undefined ? null : readVec3(reader, record.fibre, `${path}.fibre`);
	if (originMeters === null || radial === null || tangential === null || fibre === null) {
		return null;
	}
	const nr = Math.hypot(radial[0], radial[1], radial[2]);
	const nt = Math.hypot(tangential[0], tangential[1], tangential[2]);
	const nf = Math.hypot(fibre[0], fibre[1], fibre[2]);
	for (const [axis, norm] of [
		['radial', nr],
		['tangential', nt],
		['fibre', nf],
	] as const) {
		if (norm < SOLID_WOOD_BASIS_MIN_NORM || norm > SOLID_WOOD_BASIS_MAX_NORM) {
			reader.problem(
				`${path}.${axis}`,
				'singular-frame',
				`Keep ${axis} basis vector length in [${SOLID_WOOD_BASIS_MIN_NORM}, ${SOLID_WOOD_BASIS_MAX_NORM}].`,
			);
			return null;
		}
	}
	const det = basisDeterminant(radial, tangential, fibre);
	if (!(Math.abs(det) > 1e-6 * nr * nt * nf)) {
		reader.problem(path, 'singular-frame', 'Stock frame axes must be linearly independent.');
		return null;
	}
	return { originMeters, radial, tangential, fibre };
}

function readDistortion(
	reader: MaterialReader,
	input: unknown,
	path: string,
): SolidWoodDistortion | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, DISTORTION_KEYS);
	for (const key of DISTORTION_KEYS) reader.required(record, path, key);
	const ringWobbleMeters =
		record.ringWobbleMeters === undefined
			? null
			: readBoundedNumber(
					reader,
					record.ringWobbleMeters,
					`${path}.ringWobbleMeters`,
					0,
					SOLID_WOOD_WOBBLE_MAX_METERS,
				);
	const wobbleFrequency =
		record.wobbleFrequency === undefined
			? null
			: readBoundedNumber(
					reader,
					record.wobbleFrequency,
					`${path}.wobbleFrequency`,
					SOLID_WOOD_WOBBLE_FREQ_MIN,
					SOLID_WOOD_WOBBLE_FREQ_MAX,
				);
	const fibreStretch =
		record.fibreStretch === undefined
			? null
			: readBoundedNumber(
					reader,
					record.fibreStretch,
					`${path}.fibreStretch`,
					SOLID_WOOD_FIBRE_STRETCH_MIN,
					SOLID_WOOD_FIBRE_STRETCH_MAX,
				);
	const poreStrength =
		record.poreStrength === undefined
			? null
			: reader.unit(record.poreStrength, `${path}.poreStrength`);
	const rayStrength =
		record.rayStrength === undefined
			? null
			: reader.unit(record.rayStrength, `${path}.rayStrength`);
	const grainNormalStrength =
		record.grainNormalStrength === undefined
			? null
			: readBoundedNumber(
					reader,
					record.grainNormalStrength,
					`${path}.grainNormalStrength`,
					0,
					SOLID_WOOD_GRAIN_NORMAL_MAX,
				);
	const bevelRadiusMeters =
		record.bevelRadiusMeters === undefined
			? null
			: readBoundedNumber(
					reader,
					record.bevelRadiusMeters,
					`${path}.bevelRadiusMeters`,
					0,
					SOLID_WOOD_BEVEL_MAX_METERS,
				);
	if (
		ringWobbleMeters === null ||
		wobbleFrequency === null ||
		fibreStretch === null ||
		poreStrength === null ||
		rayStrength === null ||
		grainNormalStrength === null ||
		bevelRadiusMeters === null
	) {
		return null;
	}
	return {
		ringWobbleMeters,
		wobbleFrequency,
		fibreStretch,
		poreStrength,
		rayStrength,
		grainNormalStrength,
		bevelRadiusMeters,
	};
}

function readVariation(
	reader: MaterialReader,
	input: unknown,
	path: string,
): SolidWoodVariation | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, VARIATION_KEYS);
	for (const key of VARIATION_KEYS) reader.required(record, path, key);
	const perMember =
		record.perMember === undefined ? null : reader.boolean(record.perMember, `${path}.perMember`);
	const phaseJitter =
		record.phaseJitter === undefined
			? null
			: reader.unit(record.phaseJitter, `${path}.phaseJitter`);
	const colorJitter =
		record.colorJitter === undefined
			? null
			: readBoundedNumber(
					reader,
					record.colorJitter,
					`${path}.colorJitter`,
					0,
					SOLID_WOOD_COLOR_JITTER_MAX,
				);
	const roughnessJitter =
		record.roughnessJitter === undefined
			? null
			: readBoundedNumber(
					reader,
					record.roughnessJitter,
					`${path}.roughnessJitter`,
					0,
					SOLID_WOOD_ROUGHNESS_JITTER_MAX,
				);
	if (
		perMember === null ||
		phaseJitter === null ||
		colorJitter === null ||
		roughnessJitter === null
	) {
		return null;
	}
	return { perMember, phaseJitter, colorJitter, roughnessJitter };
}

function readTangentField(
	reader: MaterialReader,
	input: unknown,
	path: string,
): SolidWoodTangentField | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, TANGENT_FIELD_KEYS);
	for (const key of TANGENT_FIELD_KEYS) reader.required(record, path, key);
	const mode =
		record.mode === undefined
			? null
			: reader.tag<SolidWoodTangentMode>(record.mode, `${path}.mode`, SOLID_WOOD_TANGENT_MODES);
	const anisotropyStrength =
		record.anisotropyStrength === undefined
			? null
			: reader.unit(record.anisotropyStrength, `${path}.anisotropyStrength`);
	if (mode === null || anisotropyStrength === null) return null;
	return { mode, anisotropyStrength };
}

/** Strict reader for `solid-wood/v1` recipes. */
export function readSolidWoodRecipe(
	reader: MaterialReader,
	record: Record<string, unknown>,
): SolidWoodRecipe | null {
	reader.keys(record, '$', SOLID_WOOD_RECIPE_KEYS);
	for (const key of SOLID_WOOD_RECIPE_KEYS) reader.required(record, '$', key);
	const earlywoodColor =
		record.earlywoodColor === undefined
			? null
			: readVec3(reader, record.earlywoodColor, '$.earlywoodColor', 0, 1);
	const latewoodColor =
		record.latewoodColor === undefined
			? null
			: readVec3(reader, record.latewoodColor, '$.latewoodColor', 0, 1);
	const ringSpacingMeters =
		record.ringSpacingMeters === undefined
			? null
			: readBoundedNumber(
					reader,
					record.ringSpacingMeters,
					'$.ringSpacingMeters',
					SOLID_WOOD_RING_SPACING_MIN_METERS,
					SOLID_WOOD_RING_SPACING_MAX_METERS,
				);
	const latewoodFraction =
		record.latewoodFraction === undefined
			? null
			: readBoundedNumber(reader, record.latewoodFraction, '$.latewoodFraction', 0, 1, true, true);
	const distortion =
		record.distortion === undefined
			? null
			: readDistortion(reader, record.distortion, '$.distortion');
	const roughnessPair =
		record.roughness === undefined ? null : reader.pair(record.roughness, '$.roughness');
	let roughness: readonly [number, number] | null = null;
	if (roughnessPair !== null) {
		const r0 = readBoundedNumber(reader, roughnessPair[0], '$.roughness[0]', 0, 1);
		const r1 = readBoundedNumber(reader, roughnessPair[1], '$.roughness[1]', 0, 1);
		if (r0 !== null && r1 !== null) roughness = [r0, r1];
	}
	const stockFrame =
		record.stockFrame === undefined
			? null
			: readStockFrame(reader, record.stockFrame, '$.stockFrame');
	let seed: number | null = null;
	if (record.seed !== undefined) {
		const rawSeed = reader.number(record.seed, '$.seed');
		if (rawSeed !== null) {
			if (!Number.isInteger(rawSeed) || rawSeed < 0 || rawSeed > SOLID_WOOD_SEED_MAX) {
				reader.problem(
					'$.seed',
					'out-of-range',
					`Use an integer seed in [0, ${SOLID_WOOD_SEED_MAX}].`,
				);
			} else {
				seed = rawSeed;
			}
		}
	}
	const variation =
		record.variation === undefined ? null : readVariation(reader, record.variation, '$.variation');
	const tangentField =
		record.tangentField === undefined
			? null
			: readTangentField(reader, record.tangentField, '$.tangentField');

	if (
		reader.issues.length > 0 ||
		earlywoodColor === null ||
		latewoodColor === null ||
		ringSpacingMeters === null ||
		latewoodFraction === null ||
		distortion === null ||
		roughness === null ||
		stockFrame === null ||
		seed === null ||
		variation === null ||
		tangentField === null
	) {
		return null;
	}
	return {
		profile: MATERIAL_SOLID_WOOD_PROFILE,
		earlywoodColor,
		latewoodColor,
		ringSpacingMeters,
		latewoodFraction,
		distortion,
		roughness,
		stockFrame,
		seed,
		variation,
		tangentField,
	};
}
