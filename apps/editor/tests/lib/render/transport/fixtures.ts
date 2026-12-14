/**
 * G3 witness fixtures: ordinary Three meshes through V1 capture and
 * `OpticalScene.install` (solid admission included), and the production path
 * integrator. References are evaluated by each test in double precision.
 */
import { expect } from 'vitest';
import { type BufferGeometry, Mesh, type Material } from 'three';
import type { OpticalSolidRecipe } from '@portfolio/project-model/materials';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import type { DiffuseSources, DiffuseLight } from '$lib/render/diffuse/types';
import type { DiffuseClosure } from '$lib/render/diffuse/engine';
import type { SkyInput } from '$lib/render/skylight/atlas';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createLightSet } from '$lib/render/transport/lights';
import { mediumStackAt, newStats, tracePath, type TraceContext } from '$lib/render/transport/path';
import { sampler } from '$lib/render/transport/random';

export type Vec3 = readonly [number, number, number];

export const glass = (over: Partial<OpticalSolidRecipe> = {}): OpticalSolidRecipe => ({
	profile: 'optical-solid/v1',
	transmittance: [1, 1, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
	...over,
});

export type Part = { geometry: BufferGeometry; material: Material; at: Vec3; uuid?: string };

export async function world(parts: Part[]) {
	const roots = parts.map((part, i) => {
		const mesh = new Mesh(part.geometry, part.material);
		mesh.uuid = part.uuid ?? `g3-${i}`;
		mesh.position.set(...part.at);
		mesh.updateMatrixWorld();
		return mesh;
	});
	const update = await createOpticalCapture()(
		roots,
		{ project: 'g3', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const installed = scene.install(update.update);
	expect(installed.status).toBe('installed');
	return { scene, installed, roots };
}

/** A large one-sided panel facing +z at depth `z`. */
export function panel(z: number, radiance: Vec3, cx = 0, half = 3): Extract<DiffuseLight, { kind: 'rect' }> {
	return {
		kind: 'rect',
		key: `panel-${z}-${cx}`,
		emitter: { kind: 'rect', center: [cx, 0, z], u: [half, 0, 0], v: [0, half, 0] },
		radiance: [...radiance] as [number, number, number],
		shadow: true,
	};
}

export function context(
	scene: OpticalScene,
	lights: DiffuseLight[],
	shading: Map<string, SurfaceShading> = new Map(),
	extra: { sky?: SkyInput; closure?: DiffuseClosure } = {},
): TraceContext {
	const sources: DiffuseSources = {
		fog: [],
		skyIrradiance: [0, 0, 0],
		sky: extra.sky ?? null,
		lights,
		key: 'g3-test',
	} as unknown as DiffuseSources;
	return {
		scene,
		lights: createLightSet(sources, 5),
		shading,
		closure: extra.closure ?? null,
		fog: [],
		medium: null,
		stats: newStats(),
	};
}

export function estimate(ctx: TraceContext, origin: Vec3, direction: Vec3, n: number, seed = 7) {
	const stack = mediumStackAt(ctx, origin);
	if (stack === 'uncertain') throw new Error('uncertain stack');
	const rotation = sampler(seed, 0, 0x7fffffff).next();
	const sum = [0, 0, 0];
	const sq = [0, 0, 0];
	for (let i = 0; i < n; i++) {
		const v = tracePath(
			ctx,
			{ origin, direction, stack, stratum: i, rotation },
			sampler(seed, 0, i),
		);
		for (let c = 0; c < 3; c++) {
			sum[c]! += v[c]!;
			sq[c]! += v[c]! * v[c]!;
		}
	}
	const mean = sum.map((s) => s / n);
	const sigma = sq.map((s, c) => Math.sqrt(Math.max(0, s / n - mean[c]! ** 2) / n));
	return { mean, sigma };
}

export const fresnel = (cosI: number, n1: number, n2: number) => {
	const sinT2 = (n1 / n2) ** 2 * (1 - cosI * cosI);
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
	const rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
	return (rs * rs + rp * rp) / 2;
};

