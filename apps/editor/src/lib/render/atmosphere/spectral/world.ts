/**
 * The one effective E1 World atmosphere.
 *
 * A geographic World resolves its bounded Earth recipe and two effective
 * bodies into every atmospheric product the renderer reads: direct body light,
 * the disc-free Earth-intersected sky field, open-sky and ground irradiance,
 * the open ground's radiance and the camera-independent aerial-perspective
 * table. Each consumer reads these, never a second sky.
 *
 * Work splits by what invalidates it:
 * - recipe level (`RecipeTables`): columns, Ψ and ground diffuse; reused across
 *   instants, bodies, observers and cameras and cached here;
 * - instant level: field, irradiances and the aerial table for one pair of
 *   body directions and fluxes.
 *
 * Nothing here contains a display exposure or a camera.
 */

import { RUNTIME_BASIS_COUNT, solarSpectrum, stratifiedBasis, type SpectralBasis } from './basis';
import { buildColumnTable, type ColumnTable } from './columns';
import { createSpectralMedium, type EarthRecipe, type SpectralMedium } from './medium';
import { buildRecipeTables, type RecipeTableOptions, type RecipeTables } from './multiple';
import { buildAerialTable, type AerialOptions, type AerialTable } from './aerial';
import { fieldIrradiance, type SkyRadianceMap } from './field';
import {
	buildSkyField,
	directSpectral,
	groundRadianceRgb,
	type ColumnOptics,
	type SpectralDirect,
} from './sky';
import type { SpectralBody, Vec3 } from './transport';
import type { LocalFrame, Rgb } from '../types';

/**
 * Height above the site ground of the World's sky observer. The field, the
 * metered irradiance and direct body light are evaluated here; cameras at other
 * heights see their own aerial perspective through the aerial table.
 */
export const WORLD_OBSERVER_HEIGHT_METERS = 1.6;

export type WorldAtmosphereQuality = 'full' | 'coarse';

type QualitySpec = {
	readonly field: { readonly width: number; readonly height: number };
	readonly recipe: Omit<RecipeTableOptions, 'reuseColumns'>;
	readonly aerial: AerialOptions;
};

export const WORLD_ATMOSPHERE_QUALITY: Record<WorldAtmosphereQuality, QualitySpec> = {
	full: {
		field: { width: 128, height: 64 },
		recipe: {},
		aerial: {},
	},
	coarse: {
		field: { width: 48, height: 24 },
		recipe: {
			multiple: { radiusCount: 16, muCount: 32, directions: 32 },
			ground: { muCount: 48, rings: 8, sectors: 16 },
		},
		aerial: {
			levels: [0, 50, 250, 1000, 2000],
			azimuthCount: 8,
			elevationCount: 16,
			distanceCount: 16,
		},
	},
};

let runtimeBasis: SpectralBasis | null = null;

/** The admitted 12-band runtime basis (stratified 400–700 nm, tails folded). */
export function worldBasis(): SpectralBasis {
	runtimeBasis ??= stratifiedBasis(RUNTIME_BASIS_COUNT);
	return runtimeBasis;
}

const COLUMN_CACHE_MAX = 4;
const columnCache = new Map<string, ColumnTable>();

function columnsFor(medium: SpectralMedium): ColumnTable {
	const cached = columnCache.get(medium.geometryKey);
	if (cached !== undefined) return cached;
	const columns = buildColumnTable(medium);
	if (columnCache.size >= COLUMN_CACHE_MAX) {
		columnCache.delete(columnCache.keys().next().value as string);
	}
	columnCache.set(medium.geometryKey, columns);
	return columns;
}

/**
 * The medium and its column table, cached by geometry: enough for direct body
 * light and transmittance without the recipe's scattering tables.
 */
export function worldColumnOptics(recipe: EarthRecipe): ColumnOptics {
	const medium = createSpectralMedium(recipe, worldBasis());
	return { medium, columns: columnsFor(medium) };
}

const RECIPE_CACHE_MAX = 4;
const recipeCache = new Map<string, RecipeTables>();
let recipeBuilds = 0;

/** Recipe-level builds since load (diagnostic for instant-only edits). */
export function worldRecipeBuilds(): number {
	return recipeBuilds;
}

/** Recipe tables for one recipe and quality, cached; columns reuse by geometry. */
export function worldRecipeTables(
	recipe: EarthRecipe,
	quality: WorldAtmosphereQuality,
): RecipeTables {
	const medium = createSpectralMedium(recipe, worldBasis());
	const key = `${quality}|${medium.recipeKey}`;
	const cached = recipeCache.get(key);
	if (cached !== undefined) {
		recipeCache.delete(key);
		recipeCache.set(key, cached);
		return cached;
	}
	const tables = buildRecipeTables(medium, {
		...WORLD_ATMOSPHERE_QUALITY[quality].recipe,
		reuseColumns: columnsFor(medium),
	});
	recipeBuilds += 1;
	if (recipeCache.size >= RECIPE_CACHE_MAX) {
		recipeCache.delete(recipeCache.keys().next().value as string);
	}
	recipeCache.set(key, tables);
	return tables;
}

/** One effective body: World direction, above-atmosphere lux and visible disc fraction. */
export type WorldBodyInput = {
	readonly direction: Vec3;
	readonly aboveLux: number;
	readonly discFraction: number;
};

export type WorldAtmosphere = {
	readonly tables: RecipeTables;
	readonly observerHeightMeters: number;
	readonly sun: SpectralDirect;
	readonly moon: SpectralDirect;
	/** Disc-free, Earth-intersected field, cd/m² before any view gain. */
	readonly field: SkyRadianceMap;
	/** Diffuse open-sky irradiance on the local up direction (upper hemisphere), lux. */
	readonly skyIrradiance: Rgb;
	/** Diffuse irradiance on a downward receiver from the Earth-intersected lower field, lux. */
	readonly groundIrradiance: Rgb;
	/** Open ground's outgoing radiance at the observer's foot point, cd/m². */
	readonly groundRadiance: Rgb;
	readonly aerial: AerialTable;
};

function spectralBody(basis: SpectralBasis, body: WorldBodyInput): SpectralBody {
	return { direction: body.direction, irradiance: solarSpectrum(basis, body.aboveLux) };
}

/**
 * RGB transmittance toward `direction` from the World observer, under the
 * solar spectrum. LF4 body geometry multiplies it by the above-atmosphere flux.
 */
export function worldTransmittance(
	tables: ColumnOptics,
	direction: Vec3,
): { readonly transmittance: Rgb; readonly blocked: boolean } {
	const unit = { direction, irradiance: solarSpectrum(tables.medium.basis, 1) };
	const direct = directSpectral(tables, WORLD_OBSERVER_HEIGHT_METERS, unit, 1);
	return { transmittance: direct.transmittanceRgb, blocked: direct.blocked };
}

export type WorldAtmosphereOptions = {
	readonly quality: WorldAtmosphereQuality;
	readonly tint?: readonly [number, number, number];
	readonly sourcesKey: string;
};

export function buildWorldAtmosphere(
	tables: RecipeTables,
	frame: LocalFrame,
	sunInput: WorldBodyInput,
	moonInput: WorldBodyInput,
	options: WorldAtmosphereOptions,
): WorldAtmosphere {
	const basis = tables.medium.basis;
	const spec = WORLD_ATMOSPHERE_QUALITY[options.quality];
	const height = WORLD_OBSERVER_HEIGHT_METERS;
	const sunBody = spectralBody(basis, sunInput);
	const moonBody = spectralBody(basis, moonInput);
	// Direct light carries the visible disc fraction; in-scattering does not:
	// the upper atmosphere stays sunlit after sunset, and the planet's shadow
	// is the transport's own visibility test.
	const sources = [sunBody, moonBody];
	const field = buildSkyField(tables, height, frame, sources, {
		...spec.field,
		tint: options.tint,
		sourcesKey: options.sourcesKey,
	});
	const down: Vec3 = [-frame.up[0], -frame.up[1], -frame.up[2]];
	return {
		tables,
		observerHeightMeters: height,
		sun: directSpectral(tables, height, sunBody, sunInput.discFraction),
		moon: directSpectral(tables, height, moonBody, moonInput.discFraction),
		field,
		skyIrradiance: fieldIrradiance(field, frame.up),
		groundIrradiance: fieldIrradiance(field, down),
		groundRadiance: groundRadianceRgb(tables, sources),
		aerial: buildAerialTable(tables, sources[0]!, sources[1]!, {
			...spec.aerial,
			tint: options.tint,
		}),
	};
}
