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
 * - recipe level (`RecipeTables`): columns, Ψ and ground diffuse (the labelled
 *   preview transport) and the asynchronously prepared directional
 *   multiple-scattering table (the qualified transport); reused across
 *   instants, bodies, observers and cameras and cached here;
 * - instant level: field, irradiances and the aerial table for one pair of
 *   body directions and fluxes.
 *
 * Nothing here contains a display exposure or a camera.
 */

import { RUNTIME_BASIS_COUNT, solarSpectrum, stratifiedBasis, type SpectralBasis } from './basis';
import { buildColumnTable, type ColumnTable } from './columns';
import { createSpectralMedium, type EarthRecipe, type SpectralMedium } from './medium';
import {
	buildRecipeTables,
	recipeTransport,
	directionalRecipeTables,
	type RecipeTableOptions,
	type RecipeTables,
	type RecipeTransport,
} from './multiple';
import type { MsTable } from './ms-field';
import { buildDirectionalTable, directionalTableBytes } from './ms-recipe';
import { buildAerialTable, type AerialOptions, type AerialTable } from './aerial';
import { fieldIrradiance, type SkyRadianceMap } from './field';
import { buildSkyField, directSpectral, groundRadianceRgb, type ColumnOptics } from './sky';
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
			levels: [0, 50, 250, 1000, 2000, 4000, 8000],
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

/** Directional tables resident in this realm (each ~18 MB at the qualified grid). */
export const DIRECTIONAL_CACHE_MAX = 2;
const directionalCache = new Map<string, MsTable>();

/** Install a prepared directional table (from the preparation workers); LRU-bounded. */
export function installWorldDirectional(table: MsTable): void {
	const recipeKey = table.recipeKey;
	directionalCache.delete(recipeKey);
	while (directionalCache.size >= DIRECTIONAL_CACHE_MAX)
		directionalCache.delete(directionalCache.keys().next().value as string);
	directionalCache.set(recipeKey, table);
}

export function worldDirectional(recipe: EarthRecipe): MsTable | null {
	return directionalCache.get(createSpectralMedium(recipe, worldBasis()).recipeKey) ?? null;
}

/** The recipes whose directional table this realm holds, the next to be evicted first. */
export function heldDirectionalKeys(): string[] {
	return [...directionalCache.keys()];
}

/** Resident directional tables and their bytes (residency diagnostics). */
export function worldDirectionalResidency(): { readonly tables: number; readonly bytes: number } {
	let bytes = 0;
	for (const table of directionalCache.values()) bytes += directionalTableBytes(table);
	return { tables: directionalCache.size, bytes };
}

/**
 * Prepare and install the directional table on the calling thread (tests,
 * qualification, and realms without workers). Interactive hosts prepare it in
 * preparation workers instead (`atmosphere-preparation.ts`).
 */
export function prepareWorldDirectional(recipe: EarthRecipe): MsTable {
	const medium = createSpectralMedium(recipe, worldBasis());
	const cached = directionalCache.get(medium.recipeKey);
	if (cached !== undefined) return cached;
	const table = buildDirectionalTable(medium, columnsFor(medium));
	installWorldDirectional(table);
	return table;
}

/**
 * Recipe tables for one recipe and quality, cached; columns reuse by geometry.
 * A resident directional table replaces the preview's.
 */
export function worldRecipeTables(
	recipe: EarthRecipe,
	quality: WorldAtmosphereQuality,
): RecipeTables {
	const medium = createSpectralMedium(recipe, worldBasis());
	const directional = directionalCache.get(medium.recipeKey);
	return directional === undefined
		? previewRecipeTables(medium, quality)
		: directionalRecipeTables(medium, columnsFor(medium), directional);
}

function previewRecipeTables(
	medium: SpectralMedium,
	quality: WorldAtmosphereQuality,
): RecipeTables {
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

/**
 * One effective body as an in-scattering source: World direction and
 * above-atmosphere lux. Its direct light is not part of the World atmosphere:
 * `worldTransmittance` is the one direct-light calculation, read through the
 * resolved bodies by every consumer.
 */
export type WorldBodyInput = {
	readonly direction: Vec3;
	readonly aboveLux: number;
};

export type WorldAtmosphere = {
	readonly tables: RecipeTables;
	/** Multiple-scattering transport evaluated: `preview` is the unqualified isotropic Ψ. */
	readonly transport: RecipeTransport;
	readonly observerHeightMeters: number;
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
 * The one direct-light transmittance: RGB transmittance toward a body from the
 * World observer, under the solar spectrum. With the body's angular radius it
 * is the mean over the disc's visible part (`directSpectral`), so a disc cut by
 * the horizon is lit by its visible limb. LF4 body geometry
 * (`resolveCelestialBody`) multiplies it by the above-atmosphere flux and the
 * geometric visible fraction; full products, body-only readings, the disc
 * sprites, the meter and the lights all read that one result.
 */
export function worldTransmittance(
	tables: ColumnOptics,
	direction: Vec3,
	angularRadiusRadians = 0,
): { readonly transmittance: Rgb; readonly blocked: boolean } {
	const unit = { direction, irradiance: solarSpectrum(tables.medium.basis, 1) };
	const direct = directSpectral(
		tables,
		WORLD_OBSERVER_HEIGHT_METERS,
		unit,
		1,
		angularRadiusRadians,
	);
	return { transmittance: direct.transmittanceRgb, blocked: direct.blocked };
}

export type WorldAtmosphereOptions = {
	readonly quality: WorldAtmosphereQuality;
	readonly tint?: readonly [number, number, number];
	readonly sourcesKey: string;
};

/** All that the aerial table of a World is built from. */
export type AerialWork = {
	readonly tables: RecipeTables;
	readonly sun: SpectralBody;
	readonly moon: SpectralBody;
	readonly options: AerialOptions;
};

/** Has each aerial table that the steps ask for built here. */
export function finishAtmosphere<T>(steps: AtmosphereSteps<T>): T {
	let step = steps.next();
	let work: AerialWork | null = null;
	while (!step.done) {
		if (step.value) {
			work = step.value;
			step = steps.next();
		} else step = steps.next(buildAerialTable(work!.tables, work!.sun, work!.moon, work!.options));
	}
	return step.value;
}

/** First gives the work of the aerial table, which may start at once, and later asks for it. */
export type AtmosphereSteps<T> = Generator<AerialWork | null, T, AerialTable | undefined>;

export const buildWorldAtmosphere = (
	...input: Parameters<typeof worldAtmosphereSteps>
): WorldAtmosphere => finishAtmosphere(worldAtmosphereSteps(...input));

export function* worldAtmosphereSteps(
	tables: RecipeTables,
	frame: LocalFrame,
	sunInput: WorldBodyInput,
	moonInput: WorldBodyInput,
	options: WorldAtmosphereOptions,
): AtmosphereSteps<WorldAtmosphere> {
	const basis = tables.medium.basis;
	const spec = WORLD_ATMOSPHERE_QUALITY[options.quality];
	const height = WORLD_OBSERVER_HEIGHT_METERS;
	const sunBody = spectralBody(basis, sunInput);
	const moonBody = spectralBody(basis, moonInput);
	// In-scattering carries no visible disc fraction: the upper atmosphere stays
	// sunlit after sunset, and the planet's shadow is the transport's own
	// visibility test. Direct light is the resolved bodies' (`worldTransmittance`).
	const sources = [sunBody, moonBody];
	const aerialOptions = { ...spec.aerial, tint: options.tint };
	yield { tables, sun: sunBody, moon: moonBody, options: aerialOptions };
	const field = buildSkyField(tables, height, frame, sources, {
		...spec.field,
		tint: options.tint,
		sourcesKey: options.sourcesKey,
	});
	const down: Vec3 = [-frame.up[0], -frame.up[1], -frame.up[2]];
	const aerial = yield null;
	return {
		tables,
		transport: recipeTransport(tables),
		observerHeightMeters: height,
		field,
		skyIrradiance: fieldIrradiance(field, frame.up),
		groundIrradiance: fieldIrradiance(field, down),
		groundRadiance: groundRadianceRgb(tables, sources),
		aerial: aerial!,
	};
}
