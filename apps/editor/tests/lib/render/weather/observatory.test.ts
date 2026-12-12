import { it, expect } from 'vitest';
import { Mesh, BoxGeometry, MeshStandardMaterial } from 'three';
import {
	geographicSkyFrom,
	validateCameraFreeScenePayload,
	SCENE_UNIT_FORMAT_VERSION,
	type FogVolume,
} from '@portfolio/project-model/units';
import { saturation, wetDiffuse } from '@portfolio/project-model/materials';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { ordered } from '$lib/render/weather/bounds';
import { column } from '$lib/render/weather/column';
import { march, visibility, resolveMedia, integrate } from '$lib/render/weather/media';
import { cloudDepth, shadow, cloudMiss } from '$lib/render/weather/clouds';
import { resolveGeographicOpticalProduct } from '$lib/render/geographic-environment';
import { worldReflectionSources } from '$lib/render/world-reflection';

const layer = {
	base: 400,
	top: 650,
	originX: 7,
	originZ: 15,
	phaseX: 30,
	phaseZ: -51,
	seed: 14,
	coverage: 0.5,
	opticalDepth: 4,
	precipitation: 0.8,
};
const sky = geographicSkyFrom({
	site: { latitude: 43, longitude: -79, elevation: 70, northBearing: 0 },
	instant: { utcSeconds: Date.UTC(2025, 5, 21, 17) / 1000, offsetMinutes: -240 },
	clouds: layer,
});
const bank: FogVolume = {
	id: 'a',
	center: [0, 0, 3],
	halfSize: [2, 2, 1],
	density: 0.4,
	albedo: [0.9, 0.7, 0.5],
	g: 0.6,
	yaw: 0,
};
const up = [0, 1, 0] as const,
	eye = [0, 0, 0] as const,
	forward = [0, 0, 1] as const;
async function fixture(boxes: number[][] = []) {
	const roots = boxes.map(([x, y, z, w, h, d]) => {
		const mesh = new Mesh(new BoxGeometry(w, h, d), new MeshStandardMaterial());
		mesh.position.set(x!, y!, z!);
		mesh.updateMatrixWorld();
		return mesh;
	});
	const update = await createOpticalCapture()(
		roots,
		{ project: 'e2-observatory', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	expect(scene.install(update.update).status).toBe('installed');
	return scene;
}
it('balances independently integrated absorption, boundary flux and direct beam', () => {
	let error = 0,
		delta = 0;
	for (const depth of [0, 0.001, 0.1, 1, 4, 10, 50])
		for (const omega of [0, 0.75, 0.999, 1]) {
			const c = column(depth, 0.65, 4, 1, 0.3, 16, omega),
				fine = column(depth, 0.65, 4, 1, 0.3, 32, omega);
			error = Math.max(error, Math.abs(c.up + c.down + c.direct + c.absorbed - 5.3));
			delta = Math.max(delta, Math.abs(c.down - fine.down) / 5.3);
			expect(c.direct).toBeCloseTo(4 * Math.exp(-depth / 0.65), 11);
			if (!omega) expect(c.multipleDown).toBe(0);
		}
	console.log({ error, delta });
	expect(error).toBeLessThan(1e-11);
	expect(delta).toBeLessThan(0.05);
});
it('relights the geographic field, receiver and reflection at fixed time', () => {
	const products = [0, 0.5, 1].map((coverage) =>
		resolveGeographicOpticalProduct({ ...sky, clouds: { ...layer, coverage } }, 'coarse'),
	);
	const direct = products.map((p) => p.sun.directNormalIlluminance[1]),
		diffuse = products.map((p) => p.skyIrradiance[1]);
	expect(direct[0]!).toBeGreaterThan(direct[1]!);
	expect(direct[1]!).toBeGreaterThan(direct[2]!);
	expect(new Set(diffuse).size).toBe(3);
	const w = products[1]!.field.weather!;
	const points = Array.from({ length: 65 }, (_, i) => [64 * i, 0, 0] as const);
	const trans = points.map((p) => shadow(layer, p, up));
	const maxError = Math.max(
		...points.map((p, i) => Math.abs(trans[i]! - Math.exp(-cloudDepth(layer, p, up, 512)))),
	);
	const L = cloudMiss(w, eye, up, [100, 100, 100]),
		fine = cloudMiss(w, eye, up, [100, 100, 100], 64);
	console.log({
		direct,
		diffuse,
		shadow: [Math.min(...trans), Math.max(...trans)],
		maxError,
		L,
		fine,
	});
	expect(Math.max(...trans) - Math.min(...trans)).toBeGreaterThan(0.25);
	expect(maxError).toBeLessThan(0.01);
	expect(Math.abs(L[1] / fine[1] - 1)).toBeLessThan(0.1);
	expect(worldReflectionSources(sky)?.exterior.key).not.toBe(
		worldReflectionSources({ ...sky, clouds: { ...layer, phaseX: 175 } })?.exterior.key,
	);
}, 30000);
it('validates and reopens authored weather without derived products', () => {
	const scene = {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		entities: [],
		materials: [],
		environment: { sky },
		fog: [bank],
	};
	const read = validateCameraFreeScenePayload(JSON.parse(JSON.stringify(scene)));
	expect(read.success ? read.value : read.issues).toEqual(scene);
	for (const fog of [
		[bank, bank],
		[{ ...bank, g: 1 }],
		[{ ...bank, density: -1 }],
		Array(33).fill(bank),
	])
		expect(validateCameraFreeScenePayload({ ...scene, fog }).success).toBe(false);
	expect(
		validateCameraFreeScenePayload({
			...scene,
			environment: { sky: { ...sky, clouds: { ...layer, top: 100 } } },
		}).success,
	).toBe(false);
});
it('integrates coincident occurrences and ordered slabs with a local lamp', async () => {
	const scene = await fixture();
	const world = {
		scene,
		volumes: [bank, { ...bank, id: 'b', g: -0.4 }],
		lights: [
			{
				kind: 'point' as const,
				key: 'lamp',
				position: [1, 0, 3] as const,
				intensity: [20, 15, 10] as [number, number, number],
			},
		],
		diffuse: eye,
	};
	const a = march(world, eye, forward, 6),
		b = march({ ...world, volumes: [...world.volumes].reverse() }, eye, forward, 6);
	expect(a).toEqual(b);
	expect(a.T[0]).toBeCloseTo(Math.exp(-1.6), 12);
	expect(a.S[0]).toBeGreaterThan(0);
	const fine = march(world, eye, forward, 6, 128);
	console.log({ lamp: a.S, fine: fine.S });
	expect(Math.abs(a.S[0] / fine.S[0] - 1)).toBeLessThan(0.02);
	const far = { ...bank, id: 'far', center: [0, 0, 5] as const, albedo: eye };
	const near = { ...bank, albedo: eye };
	expect(march({ ...world, volumes: [bank, far] }, eye, forward, 6).S[0]).toBeGreaterThan(
		march({ ...world, volumes: [near, { ...far, albedo: bank.albedo }] }, eye, forward, 6).S[0],
	);
	const combined = march(
		{ ...world, volumes: [bank], air: (a, b) => integrate([0.1, 0.1, 0.1], eye, b - a) },
		eye,
		forward,
		6,
	);
	expect(combined.T[0]).toBeCloseTo(Math.exp(-1.4), 12);
	expect(() => ordered(Array(33).fill(bank))).toThrow();
});
it('shelters stone and suppresses hidden beams through V1', async () => {
	const scene = await fixture([[0, 2, 3, 4, 0.1, 6]]);
	const exposed = visibility(scene, [4, 0, 3], up)[0],
		sheltered = visibility(scene, [0, 0, 2], up)[0];
	const w = { porous: true, uptake: 0.75 };
	expect(saturation(w, 0.8, exposed)).toBeCloseTo(0.6);
	expect(saturation(w, 0.8, sheltered)).toBe(0);
	expect(wetDiffuse(0.2, 0, 0.5)).toBeCloseTo(1 / 9, 14);
	const beam = march(
		{
			scene,
			volumes: [bank],
			lights: [{ kind: 'distant', key: 'sun', direction: up, irradiance: [100, 100, 100] }],
			diffuse: eye,
		},
		eye,
		forward,
		6,
	);
	expect(beam.S).toEqual(eye);
	const pixels = [5, 1, 5].map((depth) => ({ depth, normal: forward, density: 0.4 }));
	expect(resolveMedia(3, 1, pixels, (i) => integrate(up, up, pixels[i]!.depth))[1]).toEqual(
		integrate(up, up, 1),
	);
});
