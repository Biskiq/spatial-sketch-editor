/**
 * G1 — shaped fixtures in the resolved look: an Area resolves to its luminance
 * and luminous face, a pinned profile keeps the Point's peak candela, and the
 * one light store realizes both with the face sharing the light's source id and
 * staying out of optics.
 */
import { describe, expect, it } from 'vitest';
import { Group, Mesh, RectAreaLight, Vector3 } from 'three';
import { vec3 } from 'three/tsl';
import type { SceneLightEntity } from '@portfolio/project-model/scene';
import { integrateTable, type PhotometricTable } from '@portfolio/project-model/photometry';
import { describeSceneLights, resolveSceneLight } from '$lib/render/scene-light-description';
import { lightKey } from '$lib/render/resources/light-descriptor';
import {
	createLightStore,
	rasterPointIntensity,
} from '$lib/render/resources/light-store';
import { createSceneLightRepresentation } from '$lib/render/scene-light-representation';
import { AREA_LIGHT_FACE_NAME, createAreaLightFaces } from '$lib/render/area-light-faces';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { panelRadiance } from '$lib/render/materials/glow-emission';
import { participants } from '$lib/render/skylight/participants';
import { runtimeScene } from '../fixtures/light-parity-cases';

const TABLE: PhotometricTable = {
	format: 'lm63-type-c',
	vertical: [0, 30, 60, 90, 120, 180],
	horizontal: [0],
	candela: [[400, 360, 200, 60, 10, 0]],
	multiplier: 1,
	license: 'CC0 synthetic',
};

const AREA: Extract<SceneLightEntity, { light: 'area' }> = {
	kind: 'light',
	light: 'area',
	id: 'panel',
	name: 'Panel',
	color: '#fff4e0',
	width: 1.2,
	height: 0.6,
	flux: { unit: 'lm', value: 3600 },
	castShadow: true,
	position: [0, 2.7, 0],
	rotation: [-Math.PI / 2, 0, 0],
};

const PROFILED: Extract<SceneLightEntity, { light: 'point' }> = {
	kind: 'light',
	light: 'point',
	id: 'pendant',
	name: 'Pendant',
	color: '#ffffff',
	intensity: 800,
	profile: { table: TABLE },
	castShadow: false,
	position: [0, 2.2, 0],
	rotation: [0, 0, 0],
};

describe('G1 shaped fixtures in the resolved look', () => {
	it('resolves an Area to Lᵥ = Φ/(πA), its luminous face and its authored shadow request', () => {
		const light = resolveSceneLight(AREA);
		const luminance = 3600 / (Math.PI * 1.2 * 0.6);
		expect(light).toEqual({
			kind: 'area',
			color: '#fff4e0',
			width: 1.2,
			height: 0.6,
			luminance,
			castShadow: true,
			// The face shows the panel's own scene-linear radiance in nits, the same
			// value its LTC light emits (no 8-bit Glow mapping, no clipping).
			panel: panelRadiance('#fff4e0', luminance),
		});
		// Relative flux is calibrated, never guessed.
		const relative = resolveSceneLight({
			...AREA,
			flux: { unit: 'relative', value: 2, lumensPerUnit: 1800 },
		});
		expect(relative.kind === 'area' && relative.luminance).toBeCloseTo(luminance, 9);
		expect(lightKey(resolveSceneLight({ ...AREA, flux: { unit: 'lm', value: 3601 } }))).not.toBe(
			lightKey(light),
		);
	});

	it('never scales an Area holder: its size is its authored width and height', () => {
		// The codec refuses an Area `scale`; a stray runtime value still never reaches the holder.
		const stray = { ...AREA, scale: 3 } as unknown as SceneLightEntity;
		const item = describeSceneLights(runtimeScene([stray])).items[0]!;
		expect(item.transform.scale).toEqual([1, 1, 1]);
	});

	it('keeps a profiled Point at its peak candela and keys the table', () => {
		const light = resolveSceneLight(PROFILED);
		expect(light.intensity).toBe(800);
		expect(light.profile?.peak).toBe(400);
		expect(light.profile?.integral).toBeCloseTo(integrateTable(TABLE), 12);
		const other = resolveSceneLight({
			...PROFILED,
			profile: { table: { ...TABLE, candela: [[400, 300, 200, 60, 10, 0]] } },
		});
		expect(lightKey(other)).not.toBe(lightKey(light));
		expect(lightKey(resolveSceneLight({ ...PROFILED }))).toBe(lightKey(light));
		// The raster light keeps the authored peak candela; the realized color node
		// carries h/peak, so the shadow map scales the directional term as a whole.
		expect(rasterPointIntensity(light)).toBe(800);
		const { profile: _, ...plain } = PROFILED;
		expect(rasterPointIntensity(resolveSceneLight(plain))).toBe(800);
	});

	it('composes the profile with the local light hook instead of replacing its node', () => {
		// E2 binds its medium transmittance in this hook. The profile multiplies
		// that node after the hook, so the two modulations share one light path.
		const hookNode = vec3(0.5, 0.75, 1);
		let calls = 0;
		const store = createLightStore((light) => {
			calls += 1;
			(light as unknown as { colorNode?: unknown }).colorNode = hookNode;
		});
		const lease = store.acquire(resolveSceneLight(PROFILED));
		expect(calls).toBe(1);
		const node = (lease.light as unknown as { colorNode?: { mul?: unknown } }).colorNode;
		expect(node).toBeDefined();
		expect(node).not.toBe(hookNode);
		expect(typeof node?.mul).toBe('function');
		// Removing the profile restores the hook's node, not a stale profile wrap.
		const { profile: _profile, ...plain } = PROFILED;
		expect(lease.update(resolveSceneLight(plain) as never)).toBe(true);
		expect((lease.light as unknown as { colorNode?: unknown }).colorNode).toBe(hookNode);
		lease.release();
		// A store with no hook leaves an unprofiled Point on Three's own node.
		const bare = createLightStore();
		const bareLease = bare.acquire(resolveSceneLight(plain));
		expect((bareLease.light as unknown as { colorNode?: unknown }).colorNode).toBeUndefined();
		bareLease.release();
	});

	it('realizes an Area as one RectAreaLight, updated in place', () => {
		const store = createLightStore();
		const lease = store.acquire(resolveSceneLight(AREA));
		const light = lease.light as RectAreaLight;
		expect(light).toBeInstanceOf(RectAreaLight);
		expect([light.width, light.height]).toEqual([1.2, 0.6]);
		expect(light.intensity).toBeCloseTo(3600 / (Math.PI * 0.72), 9);
		// Three's power is the authored flux.
		expect(light.power).toBeCloseTo(3600, 6);
		expect(light.userData.castShadowRequest).toBe(true);
		// The store realizes the light only; the face is the representation's.
		expect(light.children).toHaveLength(0);

		expect(lease.update(resolveSceneLight({ ...AREA, width: 2 }) as never)).toBe(true);
		expect(lease.light).toBe(light);
		expect(light.width).toBe(2);
		lease.release();
		expect(store.stats()).toEqual({ live: 0, created: 1, disposed: 1, updated: 1 });
	});

	it('shares the source id between the light and its face, and keeps the face out of optics', () => {
		const store = createLightStore();
		const materials = createMaterialStore();
		const representation = createSceneLightRepresentation({ lights: store });
		const faces = createAreaLightFaces({ materials });
		const update = (entities: SceneLightEntity[]) => {
			const description = describeSceneLights(runtimeScene(entities));
			representation.update(description);
			faces.update(description, (id) => representation.lightOf(id));
		};
		update([AREA, PROFILED]);
		const area = representation.lightOf('panel')!;
		const face = area.getObjectByName(AREA_LIGHT_FACE_NAME) as Mesh;
		expect(area.userData.sourceId).toBe('panel');
		expect(face.userData.sourceId).toBe('panel');
		expect(face.userData.emitterPanel).toBe(true);
		face.updateWorldMatrix(true, false);
		const normal = new Vector3(0, 0, 1).transformDirection(face.matrixWorld);
		expect(normal.toArray().map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([0, -1, 0]);
		expect([face.scale.x, face.scale.y]).toEqual([1.2, 0.6]);
		// The face's scene-linear colour is the panel's radiance, float-exact.
		const descriptor = resolveSceneLight(AREA);
		if (descriptor.kind !== 'area') throw new Error('AREA must resolve to an area light');
		const panel = descriptor.panel;
		const faceMaterial = face.material as unknown as { color: { r: number; g: number; b: number } };
		expect([faceMaterial.color.r, faceMaterial.color.g, faceMaterial.color.b]).toEqual([...panel]);
		expect(panel[0]).toBeCloseTo(3600 / (Math.PI * 0.72), 9);
		const point = representation.lightOf('pendant')!;
		expect(point.userData.photometric).toMatchObject({ table: TABLE, peak: 400, candela: 800 });
		expect((point as unknown as { colorNode?: unknown }).colorNode).toBeDefined();
		const root = new Group();
		root.add(representation.object3d);
		expect(participants([root])).toHaveLength(0);

		// A resize changes the panel's luminance (the same flux over more area), so the
		// face's scene-linear colour is a new material; a move touches nothing, and a
		// colour change swaps the lease again.
		const material = face.material;
		update([{ ...AREA, width: 2 }, PROFILED]);
		expect(representation.lightOf('panel')).toBe(area);
		expect(face.scale.x).toBe(2);
		expect(face.material).not.toBe(material);
		const resized = face.material;
		update([{ ...AREA, width: 2, position: [0, 2.6, 0] }, PROFILED]);
		expect(face.material).toBe(resized);
		update([{ ...AREA, width: 2, color: '#a0c0ff' }, PROFILED]);
		expect(face.material).not.toBe(resized);
		expect(materials.stats().live).toBe(1);
		// A kind change replaces the light, and the face leaves with it.
		const { width: _w, height: _h, flux: _f, ...rest } = AREA;
		update([{ ...rest, light: 'point', intensity: 10 } as SceneLightEntity, PROFILED]);
		expect(faces.faceOf('panel')).toBeNull();
		expect(materials.stats().live).toBe(0);
		update([AREA, PROFILED]);
		expect(faces.faceOf('panel')).not.toBeNull();

		faces.dispose();
		representation.dispose();
		expect(store.stats().live).toBe(0);
		expect(materials.stats().live).toBe(0);
	});
});
