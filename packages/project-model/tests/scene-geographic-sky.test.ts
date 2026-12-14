/**
 * LF4 — the geographic Scene Sky source and its presentation hold.
 *
 * A geographic Sky is authored source only: a site, one canonical UTC instant,
 * a fixed display offset and bounded atmosphere/ground intent. The family keeps
 * the stylized presets' exact stored shape, so this suite proves the new variant
 * is strict, bounded, canonically one representation and never silently rewrites
 * a sibling environment member.
 */
import { describe, expect, it } from 'vitest';
import type { AcceptedSnapshot, AuthoringIntent } from '@portfolio/project-model/f4';
import {
	SCENE_GEOGRAPHIC_SKY_KIND,
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_UTC_MIN,
	SCENE_UNIT_FORMAT_VERSION,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	aerosolOpticalDepthOfHaze,
	geographicSkyFrom,
	hazeOfAerosolOpticalDepth,
	isGeographicSky,
	normalizeSkyDirection,
	skyFromPreset,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
	type SceneEnvironment,
	type SceneGeographicSky,
} from '@portfolio/project-model/units';
import {
	SCENE_EXPOSURE_HOLD_SET_KIND,
	SCENE_GEOGRAPHIC_SKY_SET_KIND,
	SCENE_GEOGRAPHIC_SKY_UPDATE_KIND,
	SCENE_REPRODUCTION_SET_KIND,
	SCENE_SKY_UPDATE_KIND,
	SCENE_TREATMENT_SET_KIND,
	createSceneExposureHoldSetPlanner,
	createSceneGeographicSkySetPlanner,
	createSceneGeographicSkyUpdatePlanner,
	createSceneReproductionSetPlanner,
	createSceneSkyUpdatePlanner,
	createSceneTreatmentSetPlanner,
} from '@portfolio/project-model/units/planning';
import {
	validateCameraFreeScenePayload,
	validateSceneGeographicSky,
} from '@portfolio/project-model/units/validate';
import { createUnitProject } from './__fixtures__/unit-envelope';

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const INSTANT = { utcSeconds: 1742472000, offsetMinutes: -240 };

function geographic(overrides: Partial<SceneGeographicSky> = {}): SceneGeographicSky {
	return {
		...geographicSkyFrom({ site: SITE, instant: INSTANT }),
		...overrides,
	};
}

function sceneWith(environment?: SceneEnvironment): CameraFreeSceneDocument {
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		materials: [],
		entities: [],
		...(environment === undefined ? {} : { environment }),
	};
}

function issues(input: unknown) {
	const result = validateCameraFreeScenePayload(input);
	if (result.success) return [];
	return result.issues.map((issue) => ({ code: issue.code, path: issue.path }));
}

function skyIssues(sky: Record<string, unknown>) {
	const result = validateSceneGeographicSky(sky, '$');
	if (result.success) return [];
	return result.issues.map((issue) => ({ code: issue.code, path: issue.path }));
}

function snapshotOf(project: ProjectEnvelope): AcceptedSnapshot<ProjectEnvelope> {
	return {
		domain: { source: project },
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
	} as unknown as AcceptedSnapshot<ProjectEnvelope>;
}

async function run(
	planner: unknown,
	kind: string,
	payload: unknown,
	environment?: SceneEnvironment,
) {
	const project = await createUnitProject({
		id: 'p-lf4',
		name: 'LF4',
		scene: sceneWith(environment),
	});
	const intent: AuthoringIntent = {
		version: 1,
		kind,
		operationId: `${kind}-1`,
		expectedRevision: { projectId: project.id, revisionId: 'r1' },
		targets: [],
		payload: payload as AuthoringIntent['payload'],
		capturedInputs: [],
		allocatedIds: [],
	};
	return (
		planner as {
			prepare(r: unknown): {
				kind: string;
				code?: string;
				candidate?: { source: ProjectEnvelope; changes: unknown[] };
			};
		}
	).prepare({ snapshot: snapshotOf(project), intent, capturedInputs: [], allocatedIds: [] });
}

describe('geographic Sky codec', () => {
	it('admits the geographic source without disturbing the stylized grammar', () => {
		const stored = geographic();
		const result = validateCameraFreeScenePayload(sceneWith({ sky: stored }));
		expect(result.success).toBe(true);
		if (!result.success) return;
		expect(result.value.environment?.sky).toEqual(stored);
		expect(isGeographicSky(result.value.environment?.sky)).toBe(true);

		const preset = skyFromPreset('daylight', 40);
		const styled = validateCameraFreeScenePayload(sceneWith({ sky: preset }));
		expect(styled.success).toBe(true);
		if (styled.success) expect(styled.value.environment?.sky).toEqual(preset);
	});

	it('refuses every out-of-range site and instant field', () => {
		const start = geographic();
		const cases: Array<[string, Record<string, unknown>]> = [
			['site.latitude', { latitude: 90.1 }],
			['site.latitude', { latitude: -90.1 }],
			['site.longitude', { longitude: 180 }],
			['site.elevation', { elevation: -401 }],
			['site.elevation', { elevation: 8001 }],
			['site.northBearing', { northBearing: 360 }],
			['site.northBearing', { northBearing: -1 }],
			['instant.utcSeconds', { utcSeconds: SCENE_GEOGRAPHIC_UTC_MIN - 1 }],
			['instant.utcSeconds', { utcSeconds: SCENE_GEOGRAPHIC_UTC_MAX + 1 }],
			['instant.utcSeconds', { utcSeconds: 1742472000.5 }],
			['instant.offsetMinutes', { offsetMinutes: -721 }],
			['instant.offsetMinutes', { offsetMinutes: 841 }],
			['instant.offsetMinutes', { offsetMinutes: 90.5 }],
		];
		for (const [field, patch] of cases) {
			const [group, key] = field.split('.') as ['site' | 'instant', string];
			const before = issues(sceneWith({ sky: start }));
			expect(before).toEqual([]);
			const broken = {
				...start,
				[group]: { ...start[group], [key]: (patch as Record<string, unknown>)[key] },
			};
			expect(skyIssues(broken as unknown as Record<string, unknown>)).toContainEqual(
				expect.objectContaining({ code: 'invalid_geographic_field', path: `$.${field}` }),
			);
		}
	});

	it('spans Gregorian 1900–2100 exactly at the admitted UTC bounds', () => {
		expect(new Date(SCENE_GEOGRAPHIC_UTC_MIN * 1000).toISOString()).toBe(
			'1900-01-01T00:00:00.000Z',
		);
		expect(new Date(SCENE_GEOGRAPHIC_UTC_MAX * 1000).toISOString()).toBe(
			'2100-12-31T23:59:59.000Z',
		);
	});

	it('admits the exact bounds and canonicalizes negative zero', () => {
		const bounds = geographic({
			site: {
				latitude: -90,
				longitude: -180,
				elevation: -400,
				northBearing: 0,
			},
			instant: { utcSeconds: SCENE_GEOGRAPHIC_UTC_MIN, offsetMinutes: -720 },
			atmosphere: {
				aerosolOpticalDepth: 0,
				angstromExponent: -0.5,
				aerosolAlbedo: 0,
				aerosolAsymmetry: -0.95,
				aerosolScaleHeight: 200,
				molecularScaleHeight: 6000,
				ozoneColumn: 0,
			},
			ground: { albedo: [0, 0, 0] },
			artistic: {
				sunGain: 0,
				skyTint: [0, 0, 0],
				sunDirection: [0, 1, 0],
				scatteringScale: 0,
				absorptionScale: 0,
			},
		});
		const result = validateSceneGeographicSky(bounds);
		expect(result.success).toBe(true);

		const north = geographic({
			site: { latitude: 90, longitude: -179.999, elevation: 8000, northBearing: 359.999 },
			instant: { utcSeconds: SCENE_GEOGRAPHIC_UTC_MAX, offsetMinutes: 840 },
			atmosphere: {
				aerosolOpticalDepth: 3,
				angstromExponent: 3,
				aerosolAlbedo: 1,
				aerosolAsymmetry: 0.95,
				aerosolScaleHeight: 8000,
				molecularScaleHeight: 10000,
				ozoneColumn: 600,
			},
			ground: { albedo: [1, 1, 1] },
			artistic: { sunGain: 8, skyTint: [4, 4, 4], scatteringScale: 8, absorptionScale: 8 },
		});
		expect(validateSceneGeographicSky(north).success).toBe(true);

		const zero = validateSceneGeographicSky({
			...geographic(),
			instant: { utcSeconds: 0, offsetMinutes: -0 },
			site: { ...SITE, latitude: -0 },
		});
		expect(zero.success).toBe(true);
		if (zero.success) {
			expect(Object.is(zero.value.instant.offsetMinutes, -0)).toBe(false);
			expect(Object.is(zero.value.site.latitude, -0)).toBe(false);
		}
	});

	it('refuses unknown keys, missing members and a non-unit Artistic direction', () => {
		const start = geographic();
		expect(
			issues(sceneWith({ sky: { ...start, celestial: true } as unknown as SceneGeographicSky })),
		).toContainEqual(expect.objectContaining({ code: 'unknown-key' }));
		expect(
			issues(
				sceneWith({
					sky: { ...start, artistic: { sunGain: 1, tint: [1, 1, 1] } } as unknown as SceneGeographicSky,
				}),
			),
		).toContainEqual(expect.objectContaining({ code: 'unknown-key' }));
		const { atmosphere: _atmosphere, ...withoutAtmosphere } = start;
		expect(
			issues(sceneWith({ sky: withoutAtmosphere as unknown as SceneGeographicSky })),
		).not.toEqual([]);
		expect(
			skyIssues({
				...start,
				artistic: { sunDirection: [0, 0.5, 0] },
			} as unknown as Record<string, unknown>),
		).toContainEqual(
			expect.objectContaining({
				code: 'invalid_geographic_field',
				path: '$.artistic.sunDirection',
			}),
		);
		expect(
			skyIssues({
				...start,
				artistic: { sunGain: 8.01 },
			} as unknown as Record<string, unknown>),
		).toContainEqual(
			expect.objectContaining({ code: 'invalid_geographic_field', path: '$.artistic.sunGain' }),
		);
		expect(
			skyIssues({
				...start,
				artistic: { skyTint: [1, 4.01, 1] },
			} as unknown as Record<string, unknown>),
		).toContainEqual(
			expect.objectContaining({ code: 'invalid_geographic_field', path: '$.artistic.skyTint' }),
		);
	});

	it('E1: refuses every out-of-range or missing physical atmosphere member and the retired haze', () => {
		const start = geographic();
		const bad: Record<string, number> = {
			aerosolOpticalDepth: 3.01,
			angstromExponent: -0.51,
			aerosolAlbedo: 1.01,
			aerosolAsymmetry: 0.96,
			aerosolScaleHeight: 199,
			molecularScaleHeight: 10001,
			ozoneColumn: -1,
		};
		for (const [key, value] of Object.entries(bad)) {
			expect(
				skyIssues({ ...start, atmosphere: { ...start.atmosphere, [key]: value } } as unknown as Record<string, unknown>),
			).toContainEqual(
				expect.objectContaining({ code: 'invalid_geographic_field', path: `$.atmosphere.${key}` }),
			);
			const { [key as keyof typeof start.atmosphere]: _dropped, ...missing } = start.atmosphere;
			expect(skyIssues({ ...start, atmosphere: missing } as unknown as Record<string, unknown>)).not.toEqual([]);
		}
		expect(
			skyIssues({ ...start, atmosphere: { ...start.atmosphere, haze: 0.15 } } as unknown as Record<string, unknown>),
		).toContainEqual(expect.objectContaining({ code: 'unknown-key' }));
		for (const key of ['scatteringScale', 'absorptionScale']) {
			expect(
				skyIssues({ ...start, artistic: { [key]: 8.01 } } as unknown as Record<string, unknown>),
			).toContainEqual(expect.objectContaining({ code: 'invalid_geographic_field', path: `$.artistic.${key}` }));
		}
	});

	it('E1: the Haze control is a logarithmic view of aerosol optical depth', () => {
		expect(aerosolOpticalDepthOfHaze(0)).toBe(0.005);
		expect(aerosolOpticalDepthOfHaze(1)).toBe(3);
		for (const aod of [0.0077, 0.05, 0.3, 1.2]) {
			expect(aerosolOpticalDepthOfHaze(hazeOfAerosolOpticalDepth(aod))).toBeCloseTo(aod, 3);
		}
		expect(hazeOfAerosolOpticalDepth(0)).toBe(0);
	});

	it('offers one deterministic unit-direction normalizer for authoring callers', () => {
		expect(normalizeSkyDirection([0, 2, 0])).toEqual([0, 1, 0]);
		const diagonal = normalizeSkyDirection([1, 1, 1])!;
		expect(Math.hypot(...diagonal)).toBeCloseTo(1, 12);
		expect(diagonal[0]).toBeCloseTo(diagonal[1], 12);
		expect(diagonal[1]).toBeCloseTo(diagonal[2], 12);
		expect(normalizeSkyDirection([0, 0, 0])).toBeNull();
	});

	it('drops an empty Artistic object and rejects a literal null source', () => {
		const result = validateSceneGeographicSky({ ...geographic(), artistic: {} });
		expect(result.success).toBe(true);
		if (result.success) expect('artistic' in result.value).toBe(false);
		expect(issues(sceneWith({ sky: null as unknown as SceneGeographicSky }))).not.toEqual([]);
	});

	it('keeps repeated local hours as distinct stored instants', async () => {
		const first = await createUnitProject({
			id: 'p-lf4-dst-a',
			name: 'A',
			scene: sceneWith({
				sky: geographic({ instant: { utcSeconds: 1742472000, offsetMinutes: -240 } }),
			}),
		});
		const second = await createUnitProject({
			id: 'p-lf4-dst-b',
			name: 'B',
			scene: sceneWith({
				sky: geographic({ instant: { utcSeconds: 1742475600, offsetMinutes: -300 } }),
			}),
		});
		expect(first.units.scene.header.contentRevision).not.toBe(
			second.units.scene.header.contentRevision,
		);
	});

	it('hashes the same geographic source regardless of key order', async () => {
		const a = geographic({ artistic: { sunGain: 1.25 } });
		const b: SceneGeographicSky = {
			artistic: { sunGain: 1.25 },
			ground: { albedo: [0.2, 0.2, 0.2] },
			atmosphere: {
				ozoneColumn: 300,
				molecularScaleHeight: 8000,
				aerosolScaleHeight: 1200,
				aerosolAsymmetry: 0.8,
				aerosolAlbedo: 0.9,
				angstromExponent: 0,
				aerosolOpticalDepth: 0.0077,
			},
			instant: { offsetMinutes: -240, utcSeconds: 1742472000 },
			site: { northBearing: 0, elevation: 76, longitude: -79.3832, latitude: 43.6532 },
			kind: SCENE_GEOGRAPHIC_SKY_KIND,
		};
		const first = await createUnitProject({ id: 'p-order-a', name: 'A', scene: sceneWith({ sky: a }) });
		const second = await createUnitProject({ id: 'p-order-b', name: 'B', scene: sceneWith({ sky: b }) });
		expect(first.units.scene.header.contentRevision).toBe(second.units.scene.header.contentRevision);
	});
});

describe('scene-geographic-sky-set', () => {
	it('writes a full geographic source with pinned defaults and keeps siblings', async () => {
		const base: SceneEnvironment = {
			treatment: 'clay',
			reproduction: { kind: 'spatial-v1', exposureEV: 0.5 },
			exposureHold: { mode: 'held', baselineEV: -9 },
			sky: skyFromPreset('dusk', 40),
		};
		const out = await run(createSceneGeographicSkySetPlanner(), SCENE_GEOGRAPHIC_SKY_SET_KIND, {
			site: SITE,
			instant: INSTANT,
		}, base);
		expect(out.kind).toBe('prepared');
		const environment = out.candidate!.source.units.scene.data.environment!;
		expect(environment.sky).toEqual(geographic());
		expect(environment.treatment).toBe('clay');
		expect(environment.reproduction).toEqual(base.reproduction);
		expect(environment.exposureHold).toEqual(base.exposureHold);
		expect(out.candidate!.changes).toEqual([
			{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] },
		]);
	});

	it('refuses a missing site, unknown keys, bad bounds, null Artistic and no-change', async () => {
		const set = createSceneGeographicSkySetPlanner();
		expect((await run(set, SCENE_GEOGRAPHIC_SKY_SET_KIND, { instant: INSTANT })).code).toBe(
			'invalid-payload',
		);
		expect(
			(await run(set, SCENE_GEOGRAPHIC_SKY_SET_KIND, {
				site: { ...SITE, latitude: 91 },
				instant: INSTANT,
			})).code,
		).toBe('invalid-payload');
		expect(
			(await run(set, SCENE_GEOGRAPHIC_SKY_SET_KIND, {
				site: SITE,
				instant: INSTANT,
				artistic: null,
			})).code,
		).toBe('invalid-payload');
		expect(
			(await run(set, SCENE_GEOGRAPHIC_SKY_SET_KIND, {
				site: SITE,
				instant: INSTANT,
				siteName: 'Toronto',
			})).code,
		).toBe('invalid-payload');
		expect(
			(await run(set, SCENE_GEOGRAPHIC_SKY_SET_KIND, { site: SITE, instant: INSTANT }, {
				sky: geographic(),
			})).code,
		).toBe('no-change');
	});
});

describe('scene-geographic-sky-update', () => {
	const base: SceneEnvironment = { sky: geographic() };

	it('merges site and instant patches over the accepted source', async () => {
		const out = await run(createSceneGeographicSkyUpdatePlanner(), SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, {
			site: { latitude: 51.5072, longitude: -0.1276 },
			instant: { utcSeconds: 1742475600 },
		}, base);
		expect(out.kind).toBe('prepared');
		const sky = out.candidate!.source.units.scene.data.environment!.sky as SceneGeographicSky;
		expect(sky.site).toEqual({ ...SITE, latitude: 51.5072, longitude: -0.1276 });
		expect(sky.instant).toEqual({ utcSeconds: 1742475600, offsetMinutes: -240 });
	});

	it('accepts and clears a weather layer as one sparse edit', async () => {
		const update = createSceneGeographicSkyUpdatePlanner();
		const layer = {
			base: 300,
			top: 900,
			originX: 0,
			originZ: 0,
			phaseX: 0,
			phaseZ: 0,
			coverage: 0.8,
			opticalDepth: 12,
			seed: 7,
			precipitation: 0,
		};
		const cloudy = await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { clouds: layer }, base);
		expect(cloudy.kind).toBe('prepared');
		const sky = cloudy.candidate!.source.units.scene.data.environment!.sky as SceneGeographicSky;
		expect(sky.clouds).toEqual(layer);

		const cleared = await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { clouds: null }, { sky });
		expect(cleared.kind).toBe('prepared');
		const clearSky = cleared.candidate!.source.units.scene.data.environment!
			.sky as SceneGeographicSky;
		expect(clearSky.clouds).toBeUndefined();

		expect(
			(await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { clouds: layer }, { sky })).code,
		).toBe('no-change');
		expect(
			(await run(
				update,
				SCENE_GEOGRAPHIC_SKY_UPDATE_KIND,
				{ clouds: { ...layer, coverage: 2 } },
				base,
			)).code,
		).toBe('invalid-payload');
	});

	it('accepts one E3 second as one sparse, reversible edit', async () => {
		const base: SceneEnvironment = { sky: geographic(), treatment: 'clay' };
		const chosen = INSTANT.utcSeconds + 1234;
		const out = await run(createSceneGeographicSkyUpdatePlanner(), SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, {
			instant: { utcSeconds: chosen },
		}, base);
		expect(out.kind).toBe('prepared');
		const sky = out.candidate!.source.units.scene.data.environment!.sky as SceneGeographicSky;
		expect(sky.instant).toEqual({ utcSeconds: chosen, offsetMinutes: INSTANT.offsetMinutes });
		expect(sky.site).toEqual((base.sky as SceneGeographicSky).site);
		expect(sky.atmosphere).toEqual((base.sky as SceneGeographicSky).atmosphere);
		expect(sky.ground).toEqual((base.sky as SceneGeographicSky).ground);
		expect(out.candidate!.source.units.scene.data.environment!.treatment).toBe('clay');
		expect(out.candidate!.changes).toEqual([
			{ kind: 'scene.environment.updated', subjectIds: [], fields: ['environment'] },
		]);

		// Cold reopen: the candidate scene is canonical and validates.
		const reopened = validateCameraFreeScenePayload(out.candidate!.source.units.scene.data);
		expect(reopened.success).toBe(true);
		if (reopened.success) expect(reopened.value.environment?.sky).toEqual(sky);

		// The reverse patch restores the exact source, with no stored inverse constraint.
		const back = await run(
			createSceneGeographicSkyUpdatePlanner(),
			SCENE_GEOGRAPHIC_SKY_UPDATE_KIND,
			{ instant: { utcSeconds: INSTANT.utcSeconds } },
			out.candidate!.source.units.scene.data.environment,
		);
		expect(back.kind).toBe('prepared');
		expect(back.candidate!.source.units.scene.data.environment!.sky).toEqual(base.sky);
	});

	it('adds and clears Artistic pins one at a time and restores Natural exactly', async () => {
		const update = createSceneGeographicSkyUpdatePlanner();
		const pinned = await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, {
			artistic: { sunGain: 1.5, skyTint: [1.1, 0.9, 0.8] },
		}, base);
		expect(pinned.kind).toBe('prepared');
		const sky = pinned.candidate!.source.units.scene.data.environment!.sky as SceneGeographicSky;
		expect(sky.artistic).toEqual({ sunGain: 1.5, skyTint: [1.1, 0.9, 0.8] });

		const cleared = await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, {
			artistic: { sunGain: null },
		}, { sky });
		expect(cleared.kind).toBe('prepared');
		const once = cleared.candidate!.source.units.scene.data.environment!.sky as SceneGeographicSky;
		expect(once.artistic).toEqual({ skyTint: [1.1, 0.9, 0.8] });

		const natural = await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, {
			artistic: { skyTint: null },
		}, { sky: once });
		expect(natural.kind).toBe('prepared');
		expect(natural.candidate!.source.units.scene.data.environment!.sky).toEqual(geographic());
		expect('artistic' in (natural.candidate!.source.units.scene.data.environment!.sky as object)).toBe(false);

		expect(
			(await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { artistic: null }, { sky: once })).kind,
		).toBe('prepared');
	});

	it('refuses an empty patch, a no-op, a non-geographic World and an unknown pin', async () => {
		const update = createSceneGeographicSkyUpdatePlanner();
		expect((await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, {}, base)).code).toBe(
			'invalid-payload',
		);
		expect(
			(await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { site: {} }, base)).code,
		).toBe('invalid-payload');
		expect(
			(await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { site: SITE }, base)).code,
		).toBe('no-change');
		expect(
			(await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { artistic: { moonGain: 2 } }, base)).code,
		).toBe('invalid-payload');
		expect(
			(await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { site: SITE }, {
				sky: skyFromPreset('daylight', 0),
			})).code,
		).toBe('unsupported-operation');
		expect(
			(await run(update, SCENE_GEOGRAPHIC_SKY_UPDATE_KIND, { artistic: { sunGain: 1 } }, base)).kind,
		).toBe('prepared');
	});

	it('keeps the existing stylized Sky update authoritative on its own route', async () => {
		expect(
			(await run(createSceneSkyUpdatePlanner(), SCENE_SKY_UPDATE_KIND, { haze: 50 }, base)).code,
		).toBe('unsupported-operation');
	});
});

describe('scene-exposure-hold-set', () => {
	const base: SceneEnvironment = { sky: geographic() };

	it('stores one held baseline and Metered removes it byte-identically', async () => {
		const set = createSceneExposureHoldSetPlanner();
		const held = await run(set, SCENE_EXPOSURE_HOLD_SET_KIND, {
			mode: 'held',
			baselineEV: -15.25,
		}, base);
		expect(held.kind).toBe('prepared');
		const environment = held.candidate!.source.units.scene.data.environment!;
		expect(environment.exposureHold).toEqual({ mode: 'held', baselineEV: -15.25 });

		const metered = await run(set, SCENE_EXPOSURE_HOLD_SET_KIND, { mode: 'metered' }, environment);
		expect(metered.kind).toBe('prepared');
		const restored = metered.candidate!.source.units.scene.data.environment!;
		expect('exposureHold' in restored).toBe(false);
		expect(JSON.stringify(restored)).toBe(JSON.stringify(base));
	});

	it('refuses a baseline outside [−40, 0], a non-finite value, and a metered value', async () => {
		const set = createSceneExposureHoldSetPlanner();
		expect(
			(await run(set, SCENE_EXPOSURE_HOLD_SET_KIND, { mode: 'held', baselineEV: 0.01 }, base)).code,
		).toBe('invalid-payload');
		expect(
			(await run(set, SCENE_EXPOSURE_HOLD_SET_KIND, { mode: 'held', baselineEV: -40.01 }, base)).code,
		).toBe('invalid-payload');
		expect(
			(await run(set, SCENE_EXPOSURE_HOLD_SET_KIND, { mode: 'held', baselineEV: Number.NaN }, base)).code,
		).toBe('invalid-payload');
		expect(
			(await run(set, SCENE_EXPOSURE_HOLD_SET_KIND, { mode: 'metered', baselineEV: -9 }, base)).code,
		).toBe('invalid-payload');
		expect((await run(set, SCENE_EXPOSURE_HOLD_SET_KIND, { mode: 'metered' }, base)).code).toBe(
			'no-change',
		);
	});
});

describe('sibling owners preserve the geographic source', () => {
	it('Treatment, reproduction and the stylized Sky writer carry site, hour and hold through', async () => {
		const environment: SceneEnvironment = {
			sky: geographic({ artistic: { sunGain: 1.2 } }),
			exposureHold: { mode: 'held', baselineEV: -11 },
		};
		const treated = await run(createSceneTreatmentSetPlanner(), SCENE_TREATMENT_SET_KIND, {
			treatment: 'clay',
		}, environment);
		expect(treated.candidate!.source.units.scene.data.environment!.sky).toEqual(environment.sky);
		expect(treated.candidate!.source.units.scene.data.environment!.exposureHold).toEqual(
			environment.exposureHold,
		);

		const reproduction = await run(createSceneReproductionSetPlanner(), SCENE_REPRODUCTION_SET_KIND, {
			kind: 'spatial-v1',
			exposureEV: 1,
		}, environment);
		expect(reproduction.candidate!.source.units.scene.data.environment!.sky).toEqual(environment.sky);
		expect(reproduction.candidate!.source.units.scene.data.environment!.exposureHold).toEqual(
			environment.exposureHold,
		);

		const preset = await run(createSceneSkyUpdatePlanner(), SCENE_SKY_UPDATE_KIND, {
			haze: 30,
		}, { sky: skyFromPreset('daylight', 90), exposureHold: environment.exposureHold });
		expect(preset.kind).toBe('prepared');
		expect(preset.candidate!.source.units.scene.data.environment!.exposureHold).toEqual(
			environment.exposureHold,
		);
	});
});
