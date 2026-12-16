/**
 * G1 — the Scene's shaped fixtures: a one-sided area emitter with lumen or
 * calibrated relative flux, and a Point's pinned Type C angular profile.
 */
import { describe, expect, it } from 'vitest';
import {
	SCENE_UNIT_FORMAT_VERSION,
	type CameraFreeSceneDocument,
} from '@portfolio/project-model/units';
import {
	planUpdateLight,
	profiledPointFlux,
	type SceneOperationContext,
} from '@portfolio/project-model/scene-planning';
import { templateMemberOf } from '../src/scene-planning/group-template';
import {
	areaLuminance,
	cloneSceneEntity,
	type SceneEntity,
	type SceneLightEntity,
} from '@portfolio/project-model/scene';
import { integrateTable, tablePeak, type PhotometricTable } from '@portfolio/project-model/photometry';
import { validateCameraFreeScenePayload } from '../src/units';

const table: PhotometricTable = {
	format: 'lm63-type-c',
	vertical: [0, 30, 60, 90],
	horizontal: [0],
	candela: [[800, 600, 200, 0]],
	multiplier: 1,
	license: 'CC0-1.0',
};

const area = (overrides: Record<string, unknown> = {}) => ({
	kind: 'light',
	light: 'area',
	id: 'panel',
	name: 'Panel',
	color: '#ffffff',
	width: 0.6,
	height: 0.3,
	flux: { unit: 'lm', value: 900 },
	castShadow: true,
	position: [0, 2.4, 0],
	rotation: [-Math.PI / 2, 0, 0],
	...overrides,
});

const point = (overrides: Record<string, unknown> = {}) => ({
	kind: 'light',
	light: 'point',
	id: 'practical',
	name: 'Practical',
	color: '#ffd6a5',
	intensity: 800,
	castShadow: false,
	position: [1, 1.5, 0],
	rotation: [0, 0, 0],
	...overrides,
});

const scene = (...entities: unknown[]) =>
	({
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		materials: [],
		entities,
	}) as unknown as CameraFreeSceneDocument;

const codes = (result: ReturnType<typeof validateCameraFreeScenePayload>) =>
	result.success ? [] : result.issues.map((issue) => issue.code);

const context = (...entities: unknown[]) =>
	({
		layout: { rooms: [], walls: [], openings: [], objects: [], levels: [{ id: 'floor', name: 'Floor', elevation: 0 }] },
		scene: scene(...entities),
		sourceContentId: 'source',
	}) as unknown as SceneOperationContext;

describe('admission', () => {
	it('admits an area light in lumens or calibrated relative flux and clones it exactly', () => {
		for (const flux of [
			{ unit: 'lm', value: 900 },
			{ unit: 'relative', value: 3, lumensPerUnit: 300 },
		]) {
			const result = validateCameraFreeScenePayload(scene(area({ flux })));
			expect(result.success).toBe(true);
			if (!result.success) continue;
			const entity = result.value.entities[0] as SceneLightEntity;
			expect(entity).toEqual(area({ flux }));
			expect(cloneSceneEntity(entity as SceneEntity)).toEqual(entity);
		}
		expect(areaLuminance({ unit: 'lm', value: 900 }, 0.6, 0.3)).toBeCloseTo(900 / (Math.PI * 0.18), 12);
	});

	it('refuses an uncalibrated, out-of-range or punctual-shaped area light', () => {
		expect(codes(validateCameraFreeScenePayload(scene(area({ flux: { unit: 'relative', value: 2 } }))))).toContain(
			'missing_flux_calibration',
		);
		expect(codes(validateCameraFreeScenePayload(scene(area({ width: 0 }))))).toContain('invalid_area_size');
		expect(codes(validateCameraFreeScenePayload(scene(area({ height: 21 }))))).toContain('invalid_area_size');
		expect(codes(validateCameraFreeScenePayload(scene(area({ flux: { unit: 'cd', value: 1 } }))))).toContain(
			'invalid_flux',
		);
		expect(codes(validateCameraFreeScenePayload(scene(area({ intensity: 3 }))))).toContain('unknown_property');
		// A light is world-local: roomId refuses as it did before the parser moved.
		expect(codes(validateCameraFreeScenePayload(scene(area({ roomId: 'r1' }))))).not.toEqual([]);
		// Width and height are the only size writer.
		expect(codes(validateCameraFreeScenePayload(scene(area({ scale: 2 }))))).toContain('unknown_property');
		expect(codes(validateCameraFreeScenePayload(scene(area({ flux: { unit: 'lm', value: 1, extra: 1 } }))))).toContain(
			'unknown_property',
		);
	});

	it('pins a Type C profile only on a Point and refuses an invalid table', () => {
		const ok = validateCameraFreeScenePayload(scene(point({ profile: { table } })));
		expect(ok.success).toBe(true);
		if (ok.success) expect((ok.value.entities[0] as SceneLightEntity & { profile?: unknown }).profile).toEqual({ table });
		const spot = point({ light: 'spot', angle: 0.5, profile: { table } });
		expect(codes(validateCameraFreeScenePayload(scene(spot)))).toContain('unknown_property');
		expect(codes(validateCameraFreeScenePayload(scene(point({ profile: { table: { ...table, license: '' } } }))))).toContain(
			'missing_photometric_license',
		);
		expect(
			codes(validateCameraFreeScenePayload(scene(point({ profile: { table: { ...table, vertical: [0, 60, 30, 90] } } })))),
		).toContain('invalid_photometric_angles');
	});

	it('refuses the previous Scene version', () => {
		const result = validateCameraFreeScenePayload({ ...scene(area()), formatVersion: SCENE_UNIT_FORMAT_VERSION - 2 });
		expect(codes(result)).toContain('unsupported_format_version');
	});
});

describe('update-light', () => {
	it('writes area size and flux and refuses punctual fields on an area light', () => {
		const result = planUpdateLight({
			context: context(area()),
			entityId: 'panel',
			update: { width: 1.2, flux: { unit: 'relative', value: 2, lumensPerUnit: 500 } },
		});
		expect(result.kind).toBe('candidate');
		expect(planUpdateLight({ context: context(area()), entityId: 'panel', update: { intensity: 3 } })).toMatchObject({
			kind: 'rejected',
		});
		expect(planUpdateLight({ context: context(area()), entityId: 'panel', update: { width: 40 } })).toMatchObject({
			kind: 'rejected',
		});
		expect(planUpdateLight({ context: context(point()), entityId: 'practical', update: { width: 1 } })).toMatchObject({
			kind: 'rejected',
		});
	});

	it('pins a profile in exact mode and renormalizes only on an explicit flux edit', () => {
		const pinned = planUpdateLight({ context: context(point()), entityId: 'practical', update: { profile: { table } } });
		expect(pinned.kind).toBe('candidate');
		const scaled = { ...table, multiplier: 2 };
		const exact = planUpdateLight({
			context: context(point({ intensity: 1 })),
			entityId: 'practical',
			update: { profile: { table: scaled } },
		});
		const exactEntity = candidateLight(exact);
		expect(exactEntity.intensity).toBe(tablePeak(scaled).value * 2);
		const flux = planUpdateLight({
			context: context(point({ profile: { table } })),
			entityId: 'practical',
			update: { profileFluxLumens: 1000 },
		});
		const fluxEntity = candidateLight(flux);
		expect(profiledPointFlux(fluxEntity.intensity, { table })).toBeCloseTo(1000, 9);
		expect(fluxEntity.intensity).toBeCloseTo((1000 * tablePeak(table).value) / integrateTable(table), 9);
		expect(
			planUpdateLight({ context: context(point()), entityId: 'practical', update: { profileFluxLumens: 10 } }),
		).toMatchObject({ kind: 'rejected' });
	});
});

describe('group templates', () => {
	it('keeps shaped fixtures in their project', () => {
		expect(templateMemberOf(area() as unknown as SceneEntity)).toBeNull();
		expect(templateMemberOf(point({ profile: { table } }) as unknown as SceneEntity)).toBeNull();
		expect(templateMemberOf(point() as unknown as SceneEntity)).not.toBeNull();
	});
});

function candidateLight(result: ReturnType<typeof planUpdateLight>): Extract<SceneLightEntity, { light: 'point' }> {
	if (result.kind !== 'candidate') throw new Error(`expected a candidate: ${JSON.stringify(result)}`);
	const entity = result.scene.entities.find(
		(item) => item.id === 'practical',
	);
	return entity as Extract<SceneLightEntity, { light: 'point' }>;
}
