/**
 * C2 · Closed `craft-surface/v1` recipe grammar, validation and summary.
 *
 * One craft surface is a fixed family of lobes over one discriminated substrate:
 *
 * - `timber` — the C1 `solid-wood/v1` source, carried by value so its canonical
 *   bytes pin the wood definition inside the craft recipe's own identity. Its
 *   tangent field, roughness pair and stock frame stay owned by the wood source.
 * - `ceramic` — opaque dielectric: Lambert body under a dielectric interface (IOR).
 * - `metal` — conductor: Schlick F0 (linear RGB), no diffuse.
 * - `cloth` — plain-woven yarn: two orthogonal yarn directions and a periodic
 *   warp/weft coverage mask in metric coordinates, with Charlie sheen.
 *
 * Optional thin clear dielectric `coat` (timber, ceramic, metal) and `sheen`
 * (cloth only) bound the layer count; there is no general layer graph.
 *
 * Every non-timber substrate names its own material `frame` (the same invertible
 * origin/radial/tangential/fibre stock frame as C1). The fabrication tangent is
 * the frame's fibre axis projected onto the surface (`fibre`) or the direction
 * around it (`circumferential`, a turned part). A signed `anisotropy` widens the
 * microfacet slopes along that tangent; a negative sign rotates it by π/2.
 */
import { MATERIAL_CRAFT_SURFACE_PROFILE, MATERIAL_SOLID_WOOD_PROFILE } from './family';
import { MaterialReader, readRecipe } from './read';
import type { MaterialIssue } from './issues';
import {
	DEFAULT_SOLID_WOOD_RECIPE,
	readBoundedNumber,
	readStockFrame,
	readVec3,
	solidWoodRepresentativeSummary,
	type LinearRgb,
	type SolidWoodRecipe,
	type SolidWoodStockFrame,
} from './solid-wood';
import { applySolidWoodOverrides, srgbHexToLinearRgb } from './solid-wood-noise';
import type { Recipe } from './types';

export const CRAFT_SUBSTRATE_KINDS = ['timber', 'ceramic', 'metal', 'cloth'] as const;
export type CraftSubstrateKind = (typeof CRAFT_SUBSTRATE_KINDS)[number];

export const CRAFT_TANGENT_SOURCES = ['fibre', 'circumferential'] as const;
export type CraftTangentSource = (typeof CRAFT_TANGENT_SOURCES)[number];

export type CraftTimberSubstrate = {
	readonly kind: 'timber';
	readonly wood: SolidWoodRecipe;
};

export type CraftCeramicSubstrate = {
	readonly kind: 'ceramic';
	/** Linear diffuse body albedo. */
	readonly color: LinearRgb;
	/** Interface index of refraction. */
	readonly ior: number;
};

export type CraftMetalSubstrate = {
	readonly kind: 'metal';
	/** Linear conductor normal-incidence reflectance. */
	readonly f0: LinearRgb;
};

export type CraftClothSubstrate = {
	readonly kind: 'cloth';
	readonly warpColor: LinearRgb;
	readonly weftColor: LinearRgb;
	/** Yarn centre spacing in metres: [warp yarns across the weft axis, weft yarns along the warp]. */
	readonly pitchMeters: readonly [number, number];
	/** Yarn width over pitch: [warp, weft]. */
	readonly coverage: readonly [number, number];
};

export type CraftSubstrate =
	| CraftTimberSubstrate
	| CraftCeramicSubstrate
	| CraftMetalSubstrate
	| CraftClothSubstrate;

export type CraftCoat = {
	/** Coverage of the thin clear dielectric interface. */
	readonly weight: number;
	readonly roughness: number;
};

export type CraftSheen = {
	readonly color: LinearRgb;
	readonly roughness: number;
};

export type CraftSurfaceRecipe = {
	readonly profile: typeof MATERIAL_CRAFT_SURFACE_PROFILE;
	readonly substrate: CraftSubstrate;
	/** Non-timber only; timber uses its wood stock frame. */
	readonly frame?: SolidWoodStockFrame;
	/** Non-timber only; timber uses its wood tangent field. */
	readonly tangent?: CraftTangentSource;
	/** Non-timber only; timber uses its wood roughness field. */
	readonly roughness?: number;
	readonly anisotropy: number;
	readonly wettable?: import('./wet').Wettable;
	readonly coat?: CraftCoat;
	readonly sheen?: CraftSheen;
};

export const CRAFT_ANISOTROPY_LIMIT = 0.9;
export const CRAFT_IOR_MIN = 1.3;
export const CRAFT_IOR_MAX = 2.0;
/** The r187 clearcoat interface: F0 0.04, IOR 1.5. Fixed by the family. */
export const CRAFT_COAT_IOR = 1.5;
export const CRAFT_SHEEN_ROUGHNESS_MIN = 0.1;
export const CRAFT_PITCH_MIN_METERS = 0.0002;
export const CRAFT_PITCH_MAX_METERS = 0.02;
export const CRAFT_COVERAGE_MIN = 0.2;
/** Albedo of the shadowed backing seen through a weave gap, relative to the mean yarn colour. */
export const CRAFT_CLOTH_GAP_SHADE = 0.35;
/** Dielectric index of a cloth fibre's specular interface. */
export const CRAFT_CLOTH_IOR = 1.5;

export const CRAFT_SURFACE_RECIPE_KEYS = [
	'profile',
	'substrate',
	'frame',
	'tangent',
	'roughness',
	'anisotropy',
	'wettable',
	'coat',
	'sheen',
] as const;

const SUBSTRATE_KEYS: Record<CraftSubstrateKind, readonly string[]> = {
	timber: ['kind', 'wood'],
	ceramic: ['kind', 'color', 'ior'],
	metal: ['kind', 'f0'],
	cloth: ['kind', 'warpColor', 'weftColor', 'pitchMeters', 'coverage'],
};
const COAT_KEYS = ['weight', 'roughness'] as const;
const SHEEN_KEYS = ['color', 'roughness'] as const;

const IDENTITY_FRAME: SolidWoodStockFrame = {
	originMeters: [0, 0, 0],
	radial: [1, 0, 0],
	tangential: [0, 0, -1],
	fibre: [0, 1, 0],
};

/** The four C2 witnesses (wood, ceramic, brushed brass, textile), read through the same grammar as any source. */
export const CRAFT_SURFACE_SPECIMENS = {
	timber: {
		profile: MATERIAL_CRAFT_SURFACE_PROFILE,
		// The C1 walnut witness under an oiled-and-waxed coat: the wood source
		// owns colour, roughness, stock frame and fibre tangent.
		substrate: { kind: 'timber', wood: DEFAULT_SOLID_WOOD_RECIPE },
		anisotropy: 0.6,
		coat: { weight: 0.6, roughness: 0.12 },
	},
	ceramic: {
		profile: MATERIAL_CRAFT_SURFACE_PROFILE,
		substrate: { kind: 'ceramic', color: [0.72, 0.68, 0.6], ior: 1.5 },
		frame: IDENTITY_FRAME,
		tangent: 'fibre',
		roughness: 0.3,
		anisotropy: 0,
		coat: { weight: 0.85, roughness: 0.06 },
	},
	brass: {
		profile: MATERIAL_CRAFT_SURFACE_PROFILE,
		// Brass at normal incidence (linear sRGB primaries).
		substrate: { kind: 'metal', f0: [0.91, 0.78, 0.42] },
		frame: IDENTITY_FRAME,
		tangent: 'fibre',
		roughness: 0.32,
		// Brushing grooves run along the fibre axis; slopes widen across them.
		anisotropy: -0.75,
	},
	textile: {
		profile: MATERIAL_CRAFT_SURFACE_PROFILE,
		substrate: {
			kind: 'cloth',
			warpColor: [0.32, 0.07, 0.05],
			weftColor: [0.16, 0.12, 0.3],
			pitchMeters: [0.0016, 0.0016],
			coverage: [0.9, 0.85],
		},
		frame: IDENTITY_FRAME,
		tangent: 'fibre',
		roughness: 0.6,
		// A yarn is a cylinder along its axis: slopes widen across it, as brushing.
		anisotropy: -0.6,
		sheen: { color: [0.4, 0.34, 0.34], roughness: 0.45 },
	},
} as const satisfies Record<string, CraftSurfaceRecipe>;

/** The family default: an uncoated satin ceramic in the identity frame. */
export const DEFAULT_CRAFT_SURFACE_RECIPE: CraftSurfaceRecipe = {
	profile: MATERIAL_CRAFT_SURFACE_PROFILE,
	substrate: { kind: 'ceramic', color: [0.72, 0.68, 0.6], ior: 1.5 },
	frame: IDENTITY_FRAME,
	tangent: 'fibre',
	roughness: 0.4,
	anisotropy: 0,
};

export function isCraftSurfaceRecipe(recipe: Recipe): recipe is CraftSurfaceRecipe {
	return recipe.profile === MATERIAL_CRAFT_SURFACE_PROFILE;
}

function clean(value: number): number {
	return value === 0 ? 0 : value;
}

function readLinearColour(reader: MaterialReader, input: unknown, path: string): LinearRgb | null {
	return readVec3(reader, input, path, 0, 1);
}

function readBoundedPair(
	reader: MaterialReader,
	input: unknown,
	path: string,
	min: number,
	max: number,
): readonly [number, number] | null {
	const pair = reader.pair(input, path);
	if (pair === null) return null;
	const a = readBoundedNumber(reader, pair[0], `${path}[0]`, min, max);
	const b = readBoundedNumber(reader, pair[1], `${path}[1]`, min, max);
	return a === null || b === null ? null : [a, b];
}

/**
 * Read the nested wood source through the C1 reader itself, so the timber
 * substrate admits exactly the bytes a standalone `solid-wood/v1` definition
 * would, and re-root its issue paths under `$.substrate.wood`.
 */
function readTimberWood(
	reader: MaterialReader,
	input: unknown,
	path: string,
): SolidWoodRecipe | null {
	const read = readRecipe(input);
	if (!read.success) {
		for (const issue of read.issues) {
			reader.issues.push({
				...issue,
				path: `${path}${issue.path.slice(1)}`,
			} as MaterialIssue);
		}
		return null;
	}
	if (read.recipe.profile !== MATERIAL_SOLID_WOOD_PROFILE) {
		reader.problem(`${path}.profile`, 'unknown-profile', `Use ${MATERIAL_SOLID_WOOD_PROFILE}.`);
		return null;
	}
	return read.recipe;
}

function readSubstrate(
	reader: MaterialReader,
	input: unknown,
	path: string,
): CraftSubstrate | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	const kind = reader.tag(record.kind, `${path}.kind`, CRAFT_SUBSTRATE_KINDS);
	if (kind === null) return null;
	const keys = SUBSTRATE_KEYS[kind];
	reader.keys(record, path, keys);
	for (const key of keys) reader.required(record, path, key);
	switch (kind) {
		case 'timber': {
			if (record.wood === undefined) return null;
			const wood = readTimberWood(reader, record.wood, `${path}.wood`);
			return wood === null ? null : { kind, wood };
		}
		case 'ceramic': {
			const color =
				record.color === undefined ? null : readLinearColour(reader, record.color, `${path}.color`);
			const ior =
				record.ior === undefined
					? null
					: readBoundedNumber(reader, record.ior, `${path}.ior`, CRAFT_IOR_MIN, CRAFT_IOR_MAX);
			return color === null || ior === null ? null : { kind, color, ior };
		}
		case 'metal': {
			const f0 = record.f0 === undefined ? null : readLinearColour(reader, record.f0, `${path}.f0`);
			return f0 === null ? null : { kind, f0 };
		}
		case 'cloth': {
			const warpColor =
				record.warpColor === undefined
					? null
					: readLinearColour(reader, record.warpColor, `${path}.warpColor`);
			const weftColor =
				record.weftColor === undefined
					? null
					: readLinearColour(reader, record.weftColor, `${path}.weftColor`);
			const pitchMeters =
				record.pitchMeters === undefined
					? null
					: readBoundedPair(
							reader,
							record.pitchMeters,
							`${path}.pitchMeters`,
							CRAFT_PITCH_MIN_METERS,
							CRAFT_PITCH_MAX_METERS,
						);
			const coverage =
				record.coverage === undefined
					? null
					: readBoundedPair(reader, record.coverage, `${path}.coverage`, CRAFT_COVERAGE_MIN, 1);
			return warpColor === null || weftColor === null || pitchMeters === null || coverage === null
				? null
				: { kind, warpColor, weftColor, pitchMeters, coverage };
		}
	}
}

function readCoat(reader: MaterialReader, input: unknown, path: string): CraftCoat | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, COAT_KEYS);
	for (const key of COAT_KEYS) reader.required(record, path, key);
	const weight =
		record.weight === undefined
			? null
			: readBoundedNumber(reader, record.weight, `${path}.weight`, 0, 1, true);
	const roughness =
		record.roughness === undefined ? null : reader.unit(record.roughness, `${path}.roughness`);
	return weight === null || roughness === null ? null : { weight, roughness };
}

function readSheen(reader: MaterialReader, input: unknown, path: string): CraftSheen | null {
	const record = reader.object(input, path);
	if (record === null) return null;
	reader.keys(record, path, SHEEN_KEYS);
	for (const key of SHEEN_KEYS) reader.required(record, path, key);
	const color =
		record.color === undefined ? null : readLinearColour(reader, record.color, `${path}.color`);
	const roughness =
		record.roughness === undefined
			? null
			: readBoundedNumber(
					reader,
					record.roughness,
					`${path}.roughness`,
					CRAFT_SHEEN_ROUGHNESS_MIN,
					1,
				);
	return color === null || roughness === null ? null : { color, roughness };
}

/**
 * Read one `craft-surface/v1` recipe. Keys that belong to another substrate's
 * authority are refused at their own path rather than silently ignored: a
 * timber recipe cannot carry a second frame, tangent or roughness beside its
 * wood source, a coat never covers cloth and sheen belongs to cloth alone.
 */
export function readCraftSurfaceRecipe(
	reader: MaterialReader,
	record: Record<string, unknown>,
): CraftSurfaceRecipe | null {
	reader.keys(record, '$', CRAFT_SURFACE_RECIPE_KEYS);
	reader.required(record, '$', 'substrate');
	reader.required(record, '$', 'anisotropy');
	const substrate =
		record.substrate === undefined ? null : readSubstrate(reader, record.substrate, '$.substrate');
	const anisotropy =
		record.anisotropy === undefined
			? null
			: readBoundedNumber(
					reader,
					record.anisotropy,
					'$.anisotropy',
					-CRAFT_ANISOTROPY_LIMIT,
					CRAFT_ANISOTROPY_LIMIT,
				);
	if (substrate === null || anisotropy === null) return null;
	const timber = substrate.kind === 'timber';
	const owned = (key: 'frame' | 'tangent' | 'roughness', owner: string): void => {
		if (timber && record[key] !== undefined) {
			reader.problem(`$.${key}`, 'unknown-key', `Timber takes its ${key} from ${owner}.`);
		} else if (!timber) {
			reader.required(record, '$', key);
		}
	};
	owned('frame', '$.substrate.wood.stockFrame');
	owned('tangent', '$.substrate.wood.tangentField');
	owned('roughness', '$.substrate.wood.roughness');
	let frame: SolidWoodStockFrame | null | undefined;
	let tangent: CraftTangentSource | null | undefined;
	let roughness: number | null | undefined;
	if (!timber) {
		frame = record.frame === undefined ? null : readStockFrame(reader, record.frame, '$.frame');
		tangent =
			record.tangent === undefined
				? null
				: reader.tag(record.tangent, '$.tangent', CRAFT_TANGENT_SOURCES);
		roughness =
			record.roughness === undefined ? null : reader.unit(record.roughness, '$.roughness');
		if (substrate.kind === 'cloth' && tangent === 'circumferential') {
			reader.problem('$.tangent', 'out-of-range', 'Cloth warp follows the frame fibre axis.');
			tangent = null;
		}
	}
	let wettable: CraftSurfaceRecipe['wettable'];
	if (record.wettable !== undefined) {
		const w = reader.object(record.wettable, '$.wettable');
		if (w) {
			reader.keys(w, '$.wettable', ['uptake', 'porous', 'saturation']);
			const uptake = reader.unit(w.uptake, '$.wettable.uptake');
			const saturation =
				w.saturation === undefined ? undefined : reader.unit(w.saturation, '$.wettable.saturation');
			if (typeof w.porous !== 'boolean' || (substrate.kind === 'metal' && w.porous))
				reader.problem(
					'$.wettable.porous',
					'out-of-range',
					'Expected porosity flag, false for metals.',
				);
			else if (uptake !== null && saturation !== null)
				wettable = {
					uptake,
					porous: w.porous,
					...(saturation === undefined ? {} : { saturation }),
				};
		}
	}
	let coat: CraftCoat | null | undefined;
	if (record.coat !== undefined) {
		if (substrate.kind === 'cloth') {
			reader.problem('$.coat', 'unknown-key', 'A clear coat is not admitted over cloth.');
			coat = null;
		} else {
			coat = readCoat(reader, record.coat, '$.coat');
		}
	}
	let sheen: CraftSheen | null | undefined;
	if (record.sheen !== undefined) {
		if (substrate.kind !== 'cloth') {
			reader.problem('$.sheen', 'unknown-key', 'Sheen is admitted on cloth only.');
			sheen = null;
		} else {
			sheen = readSheen(reader, record.sheen, '$.sheen');
		}
	}
	if (
		reader.issues.length > 0 ||
		frame === null ||
		tangent === null ||
		roughness === null ||
		coat === null ||
		sheen === null
	) {
		return null;
	}
	return {
		profile: MATERIAL_CRAFT_SURFACE_PROFILE,
		substrate,
		...(frame === undefined ? {} : { frame }),
		...(tangent === undefined ? {} : { tangent }),
		...(roughness === undefined ? {} : { roughness }),
		anisotropy: clean(anisotropy),
		...(wettable ? { wettable } : {}),
		...(coat === undefined ? {} : { coat }),
		...(sheen === undefined ? {} : { sheen }),
	};
}

function linearToSrgbByte(c: number): number {
	const clamped = Math.max(0, Math.min(1, c));
	const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
	return Math.round(srgb * 255);
}

function hexOf(rgb: LinearRgb): string {
	return `#${rgb.map((c) => linearToSrgbByte(c).toString(16).padStart(2, '0')).join('')}`;
}

/** Area-weighted mean of the visible weave: warp, weft and shaded gap. */
export function clothAreaFractions(coverage: readonly [number, number]): {
	readonly warp: number;
	readonly weft: number;
	readonly gap: number;
} {
	const [cw, cf] = coverage;
	return {
		warp: cw * (1 - cf / 2),
		weft: cf * (1 - cw / 2),
		gap: (1 - cw) * (1 - cf),
	};
}

export function clothMeanColor(substrate: CraftClothSubstrate): LinearRgb {
	const a = clothAreaFractions(substrate.coverage);
	const out: number[] = [];
	for (let c = 0; c < 3; c += 1) {
		const mean = 0.5 * (substrate.warpColor[c]! + substrate.weftColor[c]!);
		out.push(
			a.warp * substrate.warpColor[c]! +
				a.weft * substrate.weftColor[c]! +
				a.gap * CRAFT_CLOTH_GAP_SHADE * mean,
		);
	}
	return [out[0]!, out[1]!, out[2]!];
}

/** The base colour a flat, clay or legacy reader shows for this recipe. */
export function craftSurfaceRepresentativeSummary(recipe: CraftSurfaceRecipe): {
	readonly color: string;
	readonly roughness: number;
	readonly metalness: 0 | 1;
} {
	const s = recipe.substrate;
	switch (s.kind) {
		case 'timber': {
			const wood = solidWoodRepresentativeSummary(s.wood);
			return { color: wood.color, roughness: wood.roughness, metalness: 0 };
		}
		case 'ceramic':
			return {
				color: hexOf(s.color),
				roughness: recipe.roughness ?? 0.5,
				metalness: 0,
			};
		case 'metal':
			return {
				color: hexOf(s.f0),
				roughness: recipe.roughness ?? 0.5,
				metalness: 1,
			};
		case 'cloth':
			return {
				color: hexOf(clothMeanColor(s)),
				roughness: recipe.roughness ?? 0.5,
				metalness: 0,
			};
	}
}

function scaleToward(rgb: LinearRgb, from: LinearRgb, to: LinearRgb): LinearRgb {
	const out: number[] = [];
	for (let c = 0; c < 3; c += 1) {
		const k = from[c]! > 1e-4 ? to[c]! / from[c]! : 0;
		out.push(clean(Math.max(0, Math.min(1, rgb[c]! * k))));
	}
	return [out[0]!, out[1]!, out[2]!];
}

/**
 * Apply the admitted Finish overrides (colour, roughness) to the substrate that
 * owns them, so the CPU evaluator, the raster plan and a Library capture all
 * read one effective recipe. Colour retints the body (ceramic), the conductor
 * F0 (metal), both yarns by the ratio of their area mean (cloth) or the wood
 * through the C1 stain rule (timber).
 */
export function applyCraftSurfaceOverrides(
	recipe: CraftSurfaceRecipe,
	overrides: { readonly colorHex?: string; readonly roughness?: number },
): CraftSurfaceRecipe {
	if (overrides.colorHex === undefined && overrides.roughness === undefined) return recipe;
	const s = recipe.substrate;
	if (s.kind === 'timber') {
		const wood = applySolidWoodOverrides(s.wood, overrides);
		return wood === s.wood ? recipe : { ...recipe, substrate: { kind: 'timber', wood } };
	}
	let substrate: CraftSubstrate = s;
	if (overrides.colorHex !== undefined) {
		const target = srgbHexToLinearRgb(overrides.colorHex);
		if (s.kind === 'ceramic') substrate = { ...s, color: target };
		else if (s.kind === 'metal') substrate = { ...s, f0: target };
		else {
			const mean = clothMeanColor(s);
			substrate = {
				...s,
				warpColor: scaleToward(s.warpColor, mean, target),
				weftColor: scaleToward(s.weftColor, mean, target),
			};
		}
	}
	return {
		...recipe,
		substrate,
		...(overrides.roughness === undefined
			? {}
			: { roughness: clean(Math.max(0, Math.min(1, overrides.roughness))) }),
	};
}

/** Representative summary for either procedural 3D family. */
export function proceduralRecipeSummary(recipe: SolidWoodRecipe | CraftSurfaceRecipe): {
	readonly color: string;
	readonly roughness: number;
	readonly metalness: 0 | 1;
} {
	return recipe.profile === MATERIAL_SOLID_WOOD_PROFILE
		? solidWoodRepresentativeSummary(recipe)
		: craftSurfaceRepresentativeSummary(recipe);
}
