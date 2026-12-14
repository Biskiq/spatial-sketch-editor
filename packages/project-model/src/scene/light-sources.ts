/**
 * G1 shaped fixtures: the rectangular area emitter and a practical's pinned
 * angular profile.
 *
 * An area light is a one-sided Lambert rectangle in the light's local XY plane,
 * emitting along local −Z (the same face a rotated Spot aims along). Its luminance
 * is derived, never stored: Lᵥ = Φᵥ / (π · width · height).
 *
 * A Point light may pin a Type C table as its angular profile. The Point's
 * existing `intensity` keeps its unit — candela — and names the intensity along
 * the table's peak direction, so I(ω) = intensity · h(ω) / h_peak and an
 * unprofiled Point (h ≡ 1) is unchanged. Exact admission sets intensity to the
 * table's peak candela; a flux edit renormalizes it explicitly.
 */
import { validatePhotometricTable, type PhotometricTable } from '../photometry/type-c';

/** Largest admitted area-light edge, in metres. */
export const MAX_AREA_LIGHT_EDGE_METERS = 20;
/** Largest admitted luminous flux, in lumens (also bounds calibrated relative flux). */
export const MAX_LIGHT_FLUX_LUMENS = 1e7;

/** Emitted luminous flux: absolute lumens, or a relative value with its calibration. */
export type SceneLightFlux =
	| { readonly unit: 'lm'; readonly value: number }
	| {
			readonly unit: 'relative';
			readonly value: number;
			/** Lumens per relative unit; the explicit calibration that makes it physical. */
			readonly lumensPerUnit: number;
	  };

/** A practical's pinned Type C table. Local −Z is γ = 0, local +X is C = 0. */
export type SceneLightProfile = {
	readonly table: PhotometricTable;
};

/**
 * The G1 Area light's own fields (the entity adds its id, name and placement).
 * A one-sided Lambert rectangle in local XY, emitting along local −Z. Width and
 * height are metres and the only size writer, so an Area carries no entity scale.
 */
export type SceneAreaLightFields = {
	kind: 'light';
	light: 'area';
	color: string;
	width: number;
	height: number;
	flux: SceneLightFlux;
	castShadow: boolean;
	scale?: never;
};

export function fluxLumens(flux: SceneLightFlux): number {
	return flux.unit === 'lm' ? flux.value : flux.value * flux.lumensPerUnit;
}

/** Uniform one-sided Lambert luminance, cd/m². */
export function areaLuminance(flux: SceneLightFlux, width: number, height: number): number {
	const area = width * height;
	return area > 0 ? fluxLumens(flux) / (Math.PI * area) : 0;
}

export function cloneLightFlux(flux: SceneLightFlux): SceneLightFlux {
	return flux.unit === 'lm'
		? { unit: 'lm', value: flux.value }
		: { unit: 'relative', value: flux.value, lumensPerUnit: flux.lumensPerUnit };
}

export function cloneLightProfile(profile: SceneLightProfile): SceneLightProfile {
	const table = profile.table;
	return {
		table: {
			format: table.format,
			vertical: [...table.vertical],
			horizontal: [...table.horizontal],
			candela: table.candela.map((row) => [...row]),
			multiplier: table.multiplier,
			license: table.license,
		},
	};
}

/** Where a light-field reader reports one refusal: path, typed code, message. */
export type LightFieldReport = (path: string, code: string, message: string) => void;

type Json = Record<string, unknown>;

function isJson(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reports every unknown key; true when there were none. */
function allowKeys(
	value: Json,
	allowed: readonly string[],
	path: string,
	report: LightFieldReport,
): boolean {
	let clean = true;
	for (const key of Object.keys(value)) {
		if (allowed.includes(key)) continue;
		report(`${path}.${key}`, 'unknown_property', `Unknown property: ${key}`);
		clean = false;
	}
	return clean;
}

function boundedLumens(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isFinite(value) &&
		value >= 0 &&
		value <= MAX_LIGHT_FLUX_LUMENS
	);
}

/** Luminous flux in lumens, or a relative value with its explicit lumens-per-unit calibration. */
export function readSceneLightFlux(
	value: unknown,
	path: string,
	report: LightFieldReport,
): SceneLightFlux | undefined {
	if (!isJson(value)) {
		report(path, 'invalid_flux', 'Expected a flux object');
		return undefined;
	}
	if (value.unit === 'lm') {
		const clean = allowKeys(value, ['unit', 'value'], path, report);
		if (!boundedLumens(value.value)) {
			report(`${path}.value`, 'invalid_flux', `Flux must be in [0, ${MAX_LIGHT_FLUX_LUMENS}] lm`);
			return undefined;
		}
		return clean ? { unit: 'lm', value: value.value } : undefined;
	}
	if (value.unit === 'relative') {
		const clean = allowKeys(value, ['unit', 'value', 'lumensPerUnit'], path, report);
		const calibration = value.lumensPerUnit;
		if (!(typeof calibration === 'number' && Number.isFinite(calibration) && calibration > 0)) {
			report(
				`${path}.lumensPerUnit`,
				'missing_flux_calibration',
				'Relative flux needs an explicit positive lumens-per-unit calibration',
			);
			return undefined;
		}
		const raw = value.value;
		if (!(typeof raw === 'number' && raw >= 0 && boundedLumens(raw * calibration))) {
			report(
				`${path}.value`,
				'invalid_flux',
				`Calibrated flux must be in [0, ${MAX_LIGHT_FLUX_LUMENS}] lm`,
			);
			return undefined;
		}
		return clean ? { unit: 'relative', value: raw, lumensPerUnit: calibration } : undefined;
	}
	report(`${path}.unit`, 'invalid_flux', 'Flux unit must be "lm" or "relative"');
	return undefined;
}

function numberArray(value: unknown): value is number[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === 'number');
}

/** A pinned Type C table, admitted under exactly the rules LM-63 import uses. */
export function readSceneLightProfile(
	value: unknown,
	path: string,
	report: LightFieldReport,
): SceneLightProfile | undefined {
	if (!isJson(value)) {
		report(path, 'invalid_photometric_profile', 'Expected a profile object');
		return undefined;
	}
	const clean = allowKeys(value, ['table'], path, report);
	const raw = value.table;
	const tablePath = `${path}.table`;
	if (!isJson(raw)) {
		report(tablePath, 'invalid_photometric_profile', 'Expected a photometric table');
		return undefined;
	}
	const keys = ['format', 'vertical', 'horizontal', 'candela', 'multiplier', 'license'];
	const tableClean = allowKeys(raw, keys, tablePath, report);
	if (
		typeof raw.format !== 'string' ||
		!numberArray(raw.vertical) ||
		!numberArray(raw.horizontal) ||
		!Array.isArray(raw.candela) ||
		!raw.candela.every(numberArray) ||
		typeof raw.multiplier !== 'number' ||
		typeof raw.license !== 'string'
	) {
		report(
			tablePath,
			'invalid_photometric_profile',
			'A photometric table needs format, angles, candela, multiplier and license',
		);
		return undefined;
	}
	const table: PhotometricTable = {
		format: raw.format as PhotometricTable['format'],
		vertical: [...raw.vertical],
		horizontal: [...raw.horizontal],
		candela: raw.candela.map((row) => [...(row as number[])]),
		multiplier: raw.multiplier,
		license: raw.license,
	};
	const issues = validatePhotometricTable(table);
	for (const issue of issues) report(tablePath, issue.code, issue.message);
	return clean && tableClean && issues.length === 0 ? { table } : undefined;
}
