/**
 * G3 witnesses through the production chain: the evaluated Three meshes are
 * captured by V1, installed (with solid admission) into the `OpticalScene`,
 * and traced by the production path integrator. Every reference is an
 * independent closed form evaluated here in double precision.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, MeshStandardMaterial } from 'three';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import type { SurfaceShading } from '$lib/render/optics/types';
import { mediumStackAt } from '$lib/render/transport/path';
import { context, estimate, fresnel, glass, panel, world, type Vec3 } from './fixtures';

describe('G3 smooth slab', () => {
	it('matches the incoherent multi-bounce slab transmittance with Beer', async () => {
		const d = 0.2;
		const T = 0.5; // over 1 m
		const { scene } = await world([
			{
				geometry: new BoxGeometry(8, 8, d),
				material: createOpticalSolidMaterial(glass({ transmittance: [T, 0.8, 1] })),
				at: [0, 0, 0],
			},
		]);
		const L = 10;
		const ctx = context(scene, [panel(-1, [L, L, L])]);
		const { mean, sigma } = estimate(ctx, [0, 0, 2], [0, 0, -1], 40_000);
		const R = fresnel(1, 1, 1.5);
		[T, 0.8, 1].forEach((t, c) => {
			const tau = t ** d;
			const exact = (L * (1 - R) ** 2 * tau) / (1 - R * R * tau * tau);
			expect(Math.abs(mean[c]! - exact)).toBeLessThan(4 * sigma[c]! + 1e-3 * exact);
		});
		expect(ctx.stats.causticOmitted).toBe(0);
		expect(ctx.stats.stackMismatch).toBe(0);
	});

	it('displaces an oblique ray by the Snell lateral offset', async () => {
		const d = 0.5;
		const theta = (40 * Math.PI) / 180;
		const { scene } = await world([
			{
				geometry: new BoxGeometry(20, 20, d),
				material: createOpticalSolidMaterial(glass()),
				at: [0, 0, 0],
			},
		]);
		const direction: Vec3 = [Math.sin(theta), 0, -Math.cos(theta)];
		const origin: Vec3 = [-Math.tan(theta) * 2, 0, 2];
		// The undeviated line from x = −2·tan θ at z = 2 meets z = −1 at x = tan θ.
		const straight = Math.tan(theta);
		const thetaT = Math.asin(Math.sin(theta) / 1.5);
		const offset = d * (Math.tan(theta) - Math.tan(thetaT));
		const refracted = straight - offset;
		// A narrow emitter strip at the refracted landing point and one at the straight one.
		const strip = (cx: number, key: string): Extract<DiffuseLight, { kind: 'rect' }> => ({
			kind: 'rect',
			key,
			emitter: { kind: 'rect', center: [cx, 0, -1], u: [0.01, 0, 0], v: [0, 1, 0] },
			radiance: [1, 1, 1],
			shadow: true,
		});
		const hit = estimate(context(scene, [strip(refracted, 'r')]), origin, direction, 400);
		const miss = estimate(context(scene, [strip(straight, 's')]), origin, direction, 400);
		expect(hit.mean[0]).toBeGreaterThan(0.8);
		expect(miss.mean[0]).toBe(0);
		expect(offset).toBeGreaterThan(0.05);
	});

	it('totally reflects past the critical angle inside the solid', async () => {
		// Camera inside a large glass block looking up at its top face beyond θc.
		const { scene } = await world([
			{
				geometry: new BoxGeometry(40, 2, 40),
				material: createOpticalSolidMaterial(glass({ refraction: { kind: 'constant', ior: 1.5 } })),
				at: [0, 0, 0],
			},
		]);
		const above: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'above',
			emitter: { kind: 'rect', center: [0, 5, 0], u: [30, 0, 0], v: [0, 0, 30] },
			radiance: [1, 1, 1],
			shadow: true,
		};
		const ctx = context(scene, [above]);
		const stack = mediumStackAt(ctx, [0, 0, 0]);
		expect(stack !== 'uncertain' && stack.length).toBe(1);
		const critical = Math.asin(1 / 1.5);
		const steep = critical - 0.05;
		const grazing = critical + 0.05;
		const up = (a: number): Vec3 => [Math.sin(a), Math.cos(a), 0];
		const inside = estimate(ctx, [0, 0, 0], up(steep), 4000);
		const tir = estimate(context(scene, [above]), [0, 0, 0], up(grazing), 4000);
		// Below θc: the exit fraction (1 − R) reaches the panel.
		const R = fresnel(Math.cos(steep), 1.5, 1);
		expect(inside.mean[0]).toBeGreaterThan(0.5 * (1 - R));
		// Beyond θc no first-exit energy reaches the panel above; any later
		// contribution must leave through a side face (none: the slab is 40 m wide
		// and the chain is truncated well before), so the estimate is zero.
		expect(tir.mean[0]).toBeLessThan(1e-6);
	});
});

describe('G3 specular chains', () => {
	it('follows two mirrors off camera to an emitter behind the viewer', async () => {
		const metal = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		const f0 = 0.9;
		const shading: SurfaceShading = {
			rho: [0, 0, 0],
			f0: [f0, f0, f0],
			roughness: 0,
			metalness: 1,
			emission: [0, 0, 0],
			labels: [],
		};
		const { scene } = await world([
			// Mirror A at x = 2 facing −x, mirror B at x = −2 facing +x, both tilted
			// by placing thin boxes; the ray bounces A → B → emitter at z = +3.
			{ geometry: new BoxGeometry(0.02, 4, 3), material: metal, at: [2.01, 0, 0.5] },
			{ geometry: new BoxGeometry(0.02, 4, 3), material: metal, at: [-2.01, 0, 0.5] },
		]);
		const map = new Map([[metal.uuid, shading]]);
		const behind: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'behind',
			emitter: { kind: 'rect', center: [0, 0, 3.5], u: [0, 1, 0], v: [20, 0, 0] },
			radiance: [2, 2, 2],
			shadow: true,
		};
		const ctx = context(scene, [behind], map);
		// From the origin heading +x and slightly +z: A, then B, then on to z = 3.5.
		const a = Math.atan2(1, 4.0);
		const dir: Vec3 = [Math.cos(a), 0, Math.sin(a)];
		const { mean, sigma } = estimate(ctx, [0, 0, 0], dir, 2000);
		const cos = Math.cos(a);
		const schlick = f0 + (1 - f0) * (1 - cos) ** 5;
		const exact = 2 * schlick * schlick;
		expect(Math.abs(mean[0]! - exact)).toBeLessThan(4 * sigma[0]! + 0.01 * exact);
		expect(ctx.stats.vertices).toBeGreaterThanOrEqual(2 * 2000);
	});
});
