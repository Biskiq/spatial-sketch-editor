import { readCloud } from '../weather';
import {
	SCENE_EXPOSURE_BASELINE_EV_MAX,
	SCENE_EXPOSURE_BASELINE_EV_MIN,
	SCENE_ARTISTIC_MEDIUM_SCALE_MAX,
	SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS,
	SCENE_GEOGRAPHIC_OFFSET_MINUTES_MAX,
	SCENE_GEOGRAPHIC_OFFSET_MINUTES_MIN,
	SCENE_GEOGRAPHIC_SKY_KIND,
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_UTC_MIN,
	type SceneArtisticSky,
	type SceneExposureHold,
	type SceneGeographicAtmosphere,
	type SceneGeographicInstant,
	type SceneGeographicSite,
	type SceneGeographicSky,
	type SceneSkyTriple,
} from '../../scene';
import { ShapeReader, type ShapeValidation } from '../../strict-shape';

/** A finite number inside an inclusive/exclusive bound; `-0` reads as `0`. */
function readGeographicNumber(
	reader: ShapeReader,
	input: unknown,
	path: string,
	min: number,
	max: number,
	inclusiveMax = true,
): number {
	const value = reader.number(input, path);
	if (value === null) return min;
	if (value < min || (inclusiveMax ? value > max : value >= max)) {
		reader.problem(
			path,
			'invalid_geographic_field',
			`${path} must be within [${min}, ${max}${inclusiveMax ? ']' : ')'}`,
		);
		return min;
	}
	return value + 0;
}

function readGeographicInteger(
	reader: ShapeReader,
	input: unknown,
	path: string,
	min: number,
	max: number,
): number {
	const value = reader.number(input, path);
	if (value === null) return min;
	if (!Number.isInteger(value)) {
		reader.problem(path, 'invalid_geographic_field', `${path} must be an integer`);
		return min;
	}
	if (value < min || value > max) {
		reader.problem(path, 'invalid_geographic_field', `${path} must be within [${min}, ${max}]`);
		return min;
	}
	return value + 0;
}

function readTripleInRange(
	reader: ShapeReader,
	input: unknown,
	path: string,
	min: number,
	max: number,
): SceneSkyTriple {
	const vector = reader.vector3(input, path);
	if (vector === null) return [min, min, min];
	const [x, y, z] = vector;
	if (x < min || x > max || y < min || y > max || z < min || z > max) {
		reader.problem(
			path,
			'invalid_geographic_field',
			`${path} channels must be within [${min}, ${max}]`,
		);
	}
	return [x + 0, y + 0, z + 0];
}

function readUnitDirection(reader: ShapeReader, input: unknown, path: string): SceneSkyTriple {
	const direction = reader.vector3(input, path);
	if (direction === null) return [0, 1, 0];
	const length = Math.hypot(direction[0], direction[1], direction[2]);
	if (Math.abs(length - 1) > 1e-6) {
		reader.problem(path, 'invalid_geographic_field', `${path} must be a unit world vector`);
	}
	return [direction[0] + 0, direction[1] + 0, direction[2] + 0];
}

function readArtisticSky(
	reader: ShapeReader,
	input: unknown,
	path: string,
): SceneArtisticSky | undefined {
	const record = reader.object(input, path, [
		'sunDirection',
		'sunGain',
		'skyTint',
		'scatteringScale',
		'absorptionScale',
	]);
	if (record === null) return undefined;
	const artistic: SceneArtisticSky = {
		...(record.sunDirection === undefined
			? {}
			: { sunDirection: readUnitDirection(reader, record.sunDirection, `${path}.sunDirection`) }),
		...(record.sunGain === undefined
			? {}
			: {
					sunGain: readGeographicNumber(reader, record.sunGain, `${path}.sunGain`, 0, 8),
				}),
		...(record.skyTint === undefined
			? {}
			: { skyTint: readTripleInRange(reader, record.skyTint, `${path}.skyTint`, 0, 4) }),
		...(record.scatteringScale === undefined
			? {}
			: {
					scatteringScale: readGeographicNumber(
						reader,
						record.scatteringScale,
						`${path}.scatteringScale`,
						0,
						SCENE_ARTISTIC_MEDIUM_SCALE_MAX,
					),
				}),
		...(record.absorptionScale === undefined
			? {}
			: {
					absorptionScale: readGeographicNumber(
						reader,
						record.absorptionScale,
						`${path}.absorptionScale`,
						0,
						SCENE_ARTISTIC_MEDIUM_SCALE_MAX,
					),
				}),
	};
	return Object.keys(artistic).length === 0 ? undefined : artistic;
}

/** Strict read of the geographic Sky variant. Nothing evaluated is admitted. */
export function readGeographicSky(
	reader: ShapeReader,
	input: unknown,
	path: string,
): SceneGeographicSky | null {
	const first = reader.issues.length;
	const record = reader.object(input, path, [
		'kind',
		'site',
		'instant',
		'atmosphere',
		'clouds',
		'ground',
		'artistic',
	]);
	if (record === null) return null;
	if (record.kind !== SCENE_GEOGRAPHIC_SKY_KIND) {
		reader.problem(
			`${path}.kind`,
			'unknown-tag',
			`${path}.kind must be ${SCENE_GEOGRAPHIC_SKY_KIND}`,
		);
	}

	const siteRecord = reader.object(record.site, `${path}.site`, [
		'latitude',
		'longitude',
		'elevation',
		'northBearing',
	]);
	const site: SceneGeographicSite = {
		latitude: readGeographicNumber(reader, siteRecord?.latitude, `${path}.site.latitude`, -90, 90),
		longitude: readGeographicNumber(
			reader,
			siteRecord?.longitude,
			`${path}.site.longitude`,
			-180,
			180,
			false,
		),
		elevation: readGeographicNumber(
			reader,
			siteRecord?.elevation,
			`${path}.site.elevation`,
			-400,
			8000,
		),
		northBearing: readGeographicNumber(
			reader,
			siteRecord?.northBearing,
			`${path}.site.northBearing`,
			0,
			360,
			false,
		),
	};

	const instantRecord = reader.object(record.instant, `${path}.instant`, [
		'utcSeconds',
		'offsetMinutes',
	]);
	const instant: SceneGeographicInstant = {
		utcSeconds: readGeographicInteger(
			reader,
			instantRecord?.utcSeconds,
			`${path}.instant.utcSeconds`,
			SCENE_GEOGRAPHIC_UTC_MIN,
			SCENE_GEOGRAPHIC_UTC_MAX,
		),
		offsetMinutes: readGeographicInteger(
			reader,
			instantRecord?.offsetMinutes,
			`${path}.instant.offsetMinutes`,
			SCENE_GEOGRAPHIC_OFFSET_MINUTES_MIN,
			SCENE_GEOGRAPHIC_OFFSET_MINUTES_MAX,
		),
	};

	const atmosphereKeys = Object.keys(
		SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS,
	) as (keyof SceneGeographicAtmosphere)[];
	const atmosphereRecord = reader.object(record.atmosphere, `${path}.atmosphere`, atmosphereKeys);
	const groundRecord = reader.object(record.ground, `${path}.ground`, ['albedo']);
	const artistic =
		record.artistic === undefined
			? undefined
			: readArtisticSky(reader, record.artistic, `${path}.artistic`);

	const sky: SceneGeographicSky = {
		...(record.clouds === undefined
			? {}
			: { clouds: readCloud(reader, record.clouds, path + '.clouds') }),
		kind: SCENE_GEOGRAPHIC_SKY_KIND,
		site,
		instant,
		atmosphere: Object.fromEntries(
			atmosphereKeys.map((key) => [
				key,
				readGeographicNumber(
					reader,
					atmosphereRecord?.[key],
					`${path}.atmosphere.${key}`,
					SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS[key][0],
					SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS[key][1],
				),
			]),
		) as SceneGeographicAtmosphere,
		ground: {
			albedo: readTripleInRange(reader, groundRecord?.albedo, `${path}.ground.albedo`, 0, 1),
		},
		...(artistic === undefined ? {} : { artistic }),
	};
	return reader.issues.length === first ? sky : null;
}

export function validateSceneGeographicSky(
	input: unknown,
	path = '$.environment.sky',
): ShapeValidation<SceneGeographicSky> {
	const reader = new ShapeReader();
	const value = readGeographicSky(reader, input, path);
	return value === null
		? { success: false, issues: reader.issues }
		: { success: true, value, ignoredOptionalExtensions: [] };
}

/**
 * A held meter baseline. The absence of this member is metered, so there is one
 * stored representation of each state.
 */
export function readExposureHold(
	reader: ShapeReader,
	input: unknown,
	path = '$.environment.exposureHold',
): SceneExposureHold | null {
	const first = reader.issues.length;
	const record = reader.object(input, path, ['mode', 'baselineEV']);
	if (record === null) return null;
	if (record.mode !== 'held') {
		reader.problem(`${path}.mode`, 'unknown-tag', `${path}.mode must be held`);
	}
	const baselineEV = readGeographicNumber(
		reader,
		record.baselineEV,
		`${path}.baselineEV`,
		SCENE_EXPOSURE_BASELINE_EV_MIN,
		SCENE_EXPOSURE_BASELINE_EV_MAX,
	);
	if (reader.issues.length !== first) return null;
	return { mode: 'held', baselineEV };
}

export function validateSceneExposureHold(
	input: unknown,
	path = '$.environment.exposureHold',
): ShapeValidation<SceneExposureHold> {
	const reader = new ShapeReader();
	const value = readExposureHold(reader, input, path);
	return value === null
		? { success: false, issues: reader.issues }
		: { success: true, value, ignoredOptionalExtensions: [] };
}
