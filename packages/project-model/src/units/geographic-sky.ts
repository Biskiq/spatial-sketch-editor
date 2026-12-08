import {
	SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO,
	SCENE_GEOGRAPHIC_DEFAULT_HAZE,
	SCENE_GEOGRAPHIC_SKY_KIND,
	type SceneArtisticSky,
	type SceneGeographicAtmosphere,
	type SceneGeographicGround,
	type SceneGeographicInstant,
	type SceneGeographicSite,
	type SceneGeographicSky,
	type SceneSkySource,
	type SceneSkyTriple,
} from '../scene';
import { sameSky } from './sky-presets';

export function isGeographicSky(sky: SceneSkySource | null | undefined): sky is SceneGeographicSky {
	return (
		sky !== null && sky !== undefined && 'kind' in sky && sky.kind === SCENE_GEOGRAPHIC_SKY_KIND
	);
}

/** The source members a caller supplies; atmosphere and ground have pinned defaults. */
export type SceneGeographicSkyStart = {
	readonly site: SceneGeographicSite;
	readonly instant: SceneGeographicInstant;
	readonly atmosphere?: SceneGeographicAtmosphere;
	readonly ground?: SceneGeographicGround;
	readonly artistic?: SceneArtisticSky;
};

/**
 * Build a geographic source from a site and instant. The builder does not
 * validate or clamp: the owning Scene reader is the only admission boundary.
 */
export function geographicSkyFrom(start: SceneGeographicSkyStart): SceneGeographicSky {
	return {
		kind: SCENE_GEOGRAPHIC_SKY_KIND,
		site: {
			latitude: start.site.latitude,
			longitude: start.site.longitude,
			elevation: start.site.elevation,
			northBearing: start.site.northBearing,
		},
		instant: {
			utcSeconds: start.instant.utcSeconds,
			offsetMinutes: start.instant.offsetMinutes,
		},
		atmosphere: { haze: start.atmosphere?.haze ?? SCENE_GEOGRAPHIC_DEFAULT_HAZE },
		ground: {
			albedo: [
				start.ground?.albedo[0] ?? SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[0],
				start.ground?.albedo[1] ?? SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[1],
				start.ground?.albedo[2] ?? SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[2],
			],
		},
		...(start.artistic === undefined || Object.keys(start.artistic).length === 0
			? {}
			: { artistic: copyArtistic(start.artistic) }),
	};
}

export function copyArtistic(artistic: SceneArtisticSky): SceneArtisticSky {
	return {
		...(artistic.sunDirection === undefined ? {} : { sunDirection: triple(artistic.sunDirection) }),
		...(artistic.sunGain === undefined ? {} : { sunGain: artistic.sunGain + 0 }),
		...(artistic.skyTint === undefined ? {} : { skyTint: triple(artistic.skyTint) }),
	};
}

function triple(value: SceneSkyTriple): SceneSkyTriple {
	return [value[0], value[1], value[2]];
}

/** The unit vector for a finite non-zero direction, or `null`. */
export function normalizeSkyDirection(
	direction: readonly [number, number, number],
): SceneSkyTriple | null {
	const [x, y, z] = direction;
	const length = Math.hypot(x, y, z);
	if (!Number.isFinite(length) || length === 0) return null;
	return [x / length + 0, y / length + 0, z / length + 0];
}

function sameTriple(a: SceneSkyTriple, b: SceneSkyTriple): boolean {
	return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

export function sameArtisticSky(
	a: SceneArtisticSky | undefined,
	b: SceneArtisticSky | undefined,
): boolean {
	if (a === undefined || b === undefined) return a === b;
	if (a.sunDirection === undefined || b.sunDirection === undefined) {
		if (a.sunDirection !== b.sunDirection) return false;
	} else if (!sameTriple(a.sunDirection, b.sunDirection)) return false;
	if (a.sunGain !== b.sunGain) return false;
	if (a.skyTint === undefined || b.skyTint === undefined) {
		if (a.skyTint !== b.skyTint) return false;
	} else if (!sameTriple(a.skyTint, b.skyTint)) return false;
	return true;
}

export function sameGeographicSky(a: SceneGeographicSky, b: SceneGeographicSky): boolean {
	return (
		a.site.latitude === b.site.latitude &&
		a.site.longitude === b.site.longitude &&
		a.site.elevation === b.site.elevation &&
		a.site.northBearing === b.site.northBearing &&
		a.instant.utcSeconds === b.instant.utcSeconds &&
		a.instant.offsetMinutes === b.instant.offsetMinutes &&
		a.atmosphere.haze === b.atmosphere.haze &&
		sameTriple(a.ground.albedo, b.ground.albedo) &&
		sameArtisticSky(a.artistic, b.artistic)
	);
}

/** Equality across the whole Sky-source family. */
export function sameSkySource(
	a: SceneSkySource | null | undefined,
	b: SceneSkySource | null | undefined,
): boolean {
	if (a === null || a === undefined || b === null || b === undefined) return a === b;
	const aGeographic = isGeographicSky(a);
	const bGeographic = isGeographicSky(b);
	if (aGeographic || bGeographic) {
		return aGeographic && bGeographic && sameGeographicSky(a, b);
	}
	return sameSky(a, b);
}
