import { type DomainPlanner } from '../f4/types';
import { readCloud, type CloudLayer } from '../units/weather';
import {
	SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO,
	SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE,
	SCENE_GEOGRAPHIC_SKY_KIND,
	type SceneArtisticSky,
	type SceneExposureHold,
	type SceneGeographicAtmosphere,
	type SceneGeographicGround,
	type SceneGeographicInstant,
	type SceneGeographicSite,
	type SceneSkyTriple,
} from '../scene';
import { ShapeReader } from '../strict-shape';
import {
	copyAtmosphere,
	isGeographicSky,
	SCENE_GEOGRAPHIC_ATMOSPHERE_KEYS,
	sameSkySource,
} from '../units/geographic-sky';
import { prepared } from '../units/planning/experience/update';
import { envelopeOf, refuse } from '../units/planning/shared';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import { type ProjectEnvelope } from '../units/types';
import { validateSceneExposureHold, validateSceneGeographicSky } from '../units/validate';
import { sameExposureHold, sceneWithEnvironment, unitSceneCandidate } from './environment';

export const SCENE_GEOGRAPHIC_SKY_SET_KIND = 'scene-geographic-sky-set';
export const SCENE_GEOGRAPHIC_SKY_UPDATE_KIND = 'scene-geographic-sky-update';
export const SCENE_EXPOSURE_HOLD_SET_KIND = 'scene-exposure-hold-set';

const ARTISTIC_KEYS = [
	'sunDirection',
	'sunGain',
	'skyTint',
	'scatteringScale',
	'absorptionScale',
] as const;

/** Complete geographic base state plus optional sparse Artistic pins. */
export type SceneGeographicSkySetPayload = {
	readonly site: SceneGeographicSite;
	readonly instant: SceneGeographicInstant;
	readonly clouds?: CloudLayer;
	readonly atmosphere?: SceneGeographicAtmosphere;
	readonly ground?: SceneGeographicGround;
	readonly artistic?: SceneArtisticSky;
};

/** One Artistic pin; `null` clears exactly that pin. */
export type SceneArtisticSkyPatch = {
	readonly sunDirection?: SceneSkyTriple | null;
	readonly sunGain?: number | null;
	readonly skyTint?: SceneSkyTriple | null;
	readonly scatteringScale?: number | null;
	readonly absorptionScale?: number | null;
};

/** Sparse patches. An `artistic: null` clears every pin and restores Natural. */
export type SceneGeographicSkyUpdatePayload = {
	readonly site?: Partial<SceneGeographicSite>;
	readonly instant?: Partial<SceneGeographicInstant>;
	/** A complete authored layer; `null` clears the layer. */
	readonly clouds?: CloudLayer | null;
	readonly atmosphere?: Partial<SceneGeographicAtmosphere>;
	readonly ground?: Partial<SceneGeographicGround>;
	readonly artistic?: SceneArtisticSkyPatch | null;
};

export type SceneExposureHoldSetPayload =
	| { readonly mode: 'metered' }
	| { readonly mode: 'held'; readonly baselineEV: number };

function defaultAtmosphere(): SceneGeographicAtmosphere {
	return copyAtmosphere(SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE);
}

function defaultGround(): { albedo: readonly [number, number, number] } {
	return {
		albedo: [
			SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[0],
			SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[1],
			SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[2],
		],
	};
}

function nonEmptyObject(
	reader: ShapeReader,
	input: unknown,
	path: string,
	allowed: readonly string[],
): Record<string, unknown> | null {
	const record = reader.object(input, path, allowed);
	if (record === null) return null;
	if (Object.keys(record).length === 0) {
		reader.problem(path, 'invalid-payload', `${path} must name at least one field`);
		return null;
	}
	return record;
}

/**
 * Replace the Sky with one geographic source. Treatment, the display response
 * and the meter hold are siblings and are carried through untouched.
 */
export function createSceneGeographicSkySetPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_GEOGRAPHIC_SKY_SET_KIND}`,
		kind: SCENE_GEOGRAPHIC_SKY_SET_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${SCENE_GEOGRAPHIC_SKY_SET_KIND} takes no targets`);
			}
			const scene = envelopeOf(request).units.scene.data;
			const reader = new ShapeReader();
			const payload = reader.object(request.intent.payload, '$.payload', [
				'site',
				'instant',
				'clouds',
				'atmosphere',
				'ground',
				'artistic',
			]);
			if (payload === null || reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Supply a site and a UTC instant', reader.issues);
			}
			if (!('site' in payload) || !('instant' in payload)) {
				return refuse('invalid-payload', 'A geographic Sky needs a site and a UTC instant');
			}
			if ('artistic' in payload && payload.artistic === null) {
				return refuse('invalid-payload', 'Natural is the absence of artistic pins');
			}
			const candidate = {
				kind: SCENE_GEOGRAPHIC_SKY_KIND,
				site: payload.site,
				instant: payload.instant,
				...(payload.clouds === undefined ? {} : { clouds: payload.clouds }),
				atmosphere: payload.atmosphere === undefined ? defaultAtmosphere() : payload.atmosphere,
				ground: payload.ground === undefined ? defaultGround() : payload.ground,
				...(payload.artistic === undefined ? {} : { artistic: payload.artistic }),
			};
			const valid = validateSceneGeographicSky(candidate, '$.payload');
			if (!valid.success) {
				return refuse('invalid-payload', 'Invalid geographic Sky', valid.issues);
			}
			const previous = scene.environment;
			if (sameSkySource(previous?.sky, valid.value)) {
				return refuse('no-change', 'The World already uses this Sky');
			}
			const data = sceneWithEnvironment(
				scene,
				valid.value,
				previous?.treatment,
				previous?.reproduction,
				previous?.exposureHold,
				previous?.presentation,
			);
			return prepared(
				request,
				unitSceneCandidate(request, data),
				[{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] }],
				[],
			);
		},
	};
}

/**
 * Sparse geographic edits: site, instant, atmosphere, ground and Artistic pins.
 * One accepted change, so one Undo. Clearing the final Artistic pin removes the
 * override object and exactly restores Natural.
 */
export function createSceneGeographicSkyUpdatePlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_GEOGRAPHIC_SKY_UPDATE_KIND}`,
		kind: SCENE_GEOGRAPHIC_SKY_UPDATE_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse(
					'unsupported-operation',
					`${SCENE_GEOGRAPHIC_SKY_UPDATE_KIND} takes no targets`,
				);
			}
			const scene = envelopeOf(request).units.scene.data;
			const previous = scene.environment?.sky;
			if (!isGeographicSky(previous)) {
				return refuse('unsupported-operation', 'The World is not using a geographic Sky');
			}
			const reader = new ShapeReader();
			const payload = reader.object(request.intent.payload, '$.payload', [
				'site',
				'instant',
				'clouds',
				'atmosphere',
				'ground',
				'artistic',
			]);
			if (payload === null || Object.keys(payload).length === 0 || reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Supply a geographic Sky change', reader.issues);
			}

			const site =
				'site' in payload
					? {
							...previous.site,
							...nonEmptyObject(reader, payload.site, '$.payload.site', [
								'latitude',
								'longitude',
								'elevation',
								'northBearing',
							]),
						}
					: previous.site;
			const instant =
				'instant' in payload
					? {
							...previous.instant,
							...nonEmptyObject(reader, payload.instant, '$.payload.instant', [
								'utcSeconds',
								'offsetMinutes',
							]),
						}
					: previous.instant;
			const atmosphere =
				'atmosphere' in payload
					? {
							...previous.atmosphere,
							...nonEmptyObject(
								reader,
								payload.atmosphere,
								'$.payload.atmosphere',
								SCENE_GEOGRAPHIC_ATMOSPHERE_KEYS,
							),
						}
					: previous.atmosphere;
			const ground =
				'ground' in payload
					? {
							...previous.ground,
							...nonEmptyObject(reader, payload.ground, '$.payload.ground', ['albedo']),
						}
					: previous.ground;
			const clouds =
				'clouds' in payload
					? payload.clouds === null
						? undefined
						: readCloud(reader, payload.clouds, '$.payload.clouds')
					: previous.clouds;
			if (reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Invalid geographic Sky change', reader.issues);
			}

			let artistic: SceneArtisticSky | undefined = previous.artistic;
			if ('artistic' in payload) {
				if (payload.artistic === null) {
					artistic = undefined;
				} else {
					const patch = nonEmptyObject(
						reader,
						payload.artistic,
						'$.payload.artistic',
						ARTISTIC_KEYS,
					);
					if (patch === null || reader.issues.length !== 0) {
						return refuse('invalid-payload', 'Invalid Artistic pins', reader.issues);
					}
					const merged: Record<string, unknown> = { ...previous.artistic };
					for (const key of ARTISTIC_KEYS) {
						if (!(key in patch)) continue;
						if (patch[key] === null) delete merged[key];
						else merged[key] = patch[key];
					}
					for (const key of Object.keys(merged)) {
						if (!(ARTISTIC_KEYS as readonly string[]).includes(key)) delete merged[key];
					}
					artistic = Object.keys(merged).length === 0 ? undefined : (merged as SceneArtisticSky);
				}
			}

			const next = {
				kind: SCENE_GEOGRAPHIC_SKY_KIND,
				site,
				instant,
				...(clouds === undefined ? {} : { clouds }),
				atmosphere,
				ground,
				...(artistic === undefined ? {} : { artistic }),
			};
			const valid = validateSceneGeographicSky(next, '$.payload');
			if (!valid.success) {
				return refuse('invalid-payload', 'Invalid geographic Sky', valid.issues);
			}
			if (sameSkySource(previous, valid.value)) {
				return refuse('no-change', 'The World already uses this Sky');
			}
			const environment = scene.environment;
			const data = sceneWithEnvironment(
				scene,
				valid.value,
				environment?.treatment,
				environment?.reproduction,
				environment?.exposureHold,
				environment?.presentation,
			);
			return prepared(
				request,
				unitSceneCandidate(request, data),
				[{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] }],
				[],
			);
		},
	};
}

/**
 * `metered` removes the hold; `held` stores one frozen baseline. This is
 * presentation intent only: it changes no source, transport term or product key.
 */
export function createSceneExposureHoldSetPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: `unit.${SCENE_EXPOSURE_HOLD_SET_KIND}`,
		kind: SCENE_EXPOSURE_HOLD_SET_KIND,
		admission: { domain: 'scene', compound: false, units: true, resources: false },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare(request) {
			if (request.intent.targets.length !== 0) {
				return refuse('unsupported-operation', `${SCENE_EXPOSURE_HOLD_SET_KIND} takes no targets`);
			}
			const scene = envelopeOf(request).units.scene.data;
			const reader = new ShapeReader();
			const payload = reader.object(request.intent.payload, '$.payload', ['mode', 'baselineEV']);
			if (payload === null || reader.issues.length !== 0) {
				return refuse('invalid-payload', 'Choose Metered or a held baseline', reader.issues);
			}
			let next: SceneExposureHold | undefined;
			if (payload.mode === 'metered') {
				if ('baselineEV' in payload) {
					return refuse('invalid-payload', 'Metered carries no baseline');
				}
			} else {
				const valid = validateSceneExposureHold(payload, '$.payload');
				if (!valid.success) {
					return refuse('invalid-payload', 'Invalid held baseline', valid.issues);
				}
				next = valid.value;
			}
			const previous = scene.environment;
			if (sameExposureHold(previous?.exposureHold, next)) {
				return refuse('no-change', 'The World already uses this exposure hold');
			}
			const data = sceneWithEnvironment(
				scene,
				previous?.sky ?? null,
				previous?.treatment,
				previous?.reproduction,
				next,
				previous?.presentation,
			);
			return prepared(
				request,
				unitSceneCandidate(request, data),
				[{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] }],
				[],
			);
		},
	};
}
