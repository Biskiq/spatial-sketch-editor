import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { card, group, lambert, sealedRoom, uniformSky } from './fixtures';
import { opticalWorld } from './world';

const fromHalf = DataUtils.fromHalfFloat;
const NONE: DiffuseSources = { sky: null, lights: [], key: 'none' };
const point = (position: [number, number, number], i: number): DiffuseSources => ({
	sky: null,
	lights: [{ kind: 'point', key: 'p', position, intensity: [i, i, i] }],
	key: 'point',
});

describe('D1 patch exchange and solve', () => {
	it('estimates the parallel unit-square form factor and keeps exchange reciprocal', async () => {
		const world = opticalWorld([
			group(
				card([0, 0, 0], [0, 1, 0], 1, lambert(0.5)),
				card([0, 1, 0], [0, -1, 0], 1, lambert(0.5)),
			),
		]);
		await world.install();
		const engine = new DiffuseEngine({ patch: 1, rays: 8192, maxRays: 8192 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: NONE,
			receivers: [],
			changes: world.take(),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		expect(result.patches.keys).toHaveLength(2);
		// Analytic F for coaxial unit squares one unit apart.
		const analytic = 0.19982;
		expect(result.operator.nonzeros).toBe(2);
		expect(Math.abs(result.operator.rawMass / 2 - analytic)).toBeLessThan(
			3 * Math.sqrt((analytic * (1 - analytic)) / 8192),
		);
	});

	it('closes the white-furnace energy identity in a sealed room', async () => {
		const rho = 0.82;
		const world = opticalWorld([group(sealedRoom([4, 3, 5], lambert(rho)))]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 256, maxRays: 256, tolerance: 1e-6 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: point([1.3, 1.7, 2.1], 40),
			receivers: [],
			changes: world.take(),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		expect(result.status).toBe('converged');
		const { area, h0, b } = result.patches;
		let injected = 0;
		let reflected = 0;
		for (let i = 0; i < area.length; i++) {
			injected += area[i]! * h0[i * 3]!;
			reflected += area[i]! * b[i * 3]!;
		}
		// Every exchange ray lands on a patch: Σ A B = ρ Σ A H0 / (1 − ρ).
		expect(Math.abs(reflected / ((rho * injected) / (1 - rho)) - 1)).toBeLessThan(1e-4);
	});

	it('withholds a lossless sealed room with a source instead of altering albedo', async () => {
		const world = opticalWorld([group(sealedRoom([3, 3, 3], lambert(1)))]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: point([1.5, 1.5, 1.5], 10),
			receivers: [],
			changes: world.take(),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		expect(result.status).toBe('unsupported-lossless');
		expect(result.labels).toContain('unsupported-lossless');
		expect([...result.patches.rho].every((v) => v === 1)).toBe(true);
		expect(result.patches.withheld.every((v) => v === 1)).toBe(true);
	});

	it('reports open-sky irradiance πL and nonzero incident light on a black receiver', async () => {
		const L = 1000;
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 256, maxRays: 256 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: { sky: uniformSky(L), lights: [], key: 'sky' },
			receivers: [
				{ position: [0, 5, 10], normal: [0, 1, 0] },
				{ position: [0, 0, -1.5], normal: [0, 1, 0] },
			],
			changes: world.take(),
			gatherRays: 4096,
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const { sky, bounceOne, remaining } = result.receivers;
		// Unobstructed upward receiver: exactly πL (uniform sky above and below).
		expect(sky[0]! / (Math.PI * L)).toBeCloseTo(1, 6);
		expect(bounceOne[0]).toBe(0);
		// The black floor near the wall: sky blocked by the wall, bounce from the wall.
		expect(bounceOne[3]!).toBeGreaterThan(0);
		expect(sky[3]! + bounceOne[3]! + remaining[3]!).toBeGreaterThan(0);
		// A black receiver patch reflects nothing.
		const floorPatches = result.patches.keys
			.map((key, i) => [key, i] as const)
			.filter(([, i]) => result.patches.rho[i * 3] === 0);
		expect(floorPatches.length).toBeGreaterThan(0);
		for (const [, i] of floorPatches) expect(result.patches.b[i * 3]).toBe(0);
	});

	it('scales with the source and carries no exposure dependency', async () => {
		// D1 works in scene radiometry: no exposure, tone map or output transfer enters
		// a job, so a source ×1000 scales every component and display texel by 1000.
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const run = async (k: number) => {
			const result = await new DiffuseEngine({ rays: 128, maxRays: 128, tolerance: 1e-9 }).update(
				world.scene,
				{
					reflectance: world.reflectance(),
					sources: {
						sky: uniformSky(k),
						lights: [{ kind: 'point', key: 'p', position: [0.4, 1.2, -1], intensity: [k, k, k] }],
						key: `k${k}`,
					},
					receivers: [{ position: [0, 0.01, -1.5], normal: [0, 1, 0] }],
					changes,
					gatherRays: 512,
					display: { level: 'coarse', sites: [[0.3, 0.6, -1.1]], charts: null, sky: null },
				},
			);
			if (result === 'cancelled') throw new Error('cancelled');
			return result;
		};
		const [a, b] = [await run(1), await run(1000)];
		for (const key of ['direct', 'sky', 'bounceOne', 'remaining'] as const)
			for (let i = 0; i < a.receivers[key].length; i++)
				expect(b.receivers[key][i]!).toBeCloseTo(a.receivers[key][i]! * 1000, 6);
		const decode = (r: typeof a) =>
			Array.from(r.display!.irradiance, (h) => fromHalf(h) * 2 ** -r.display!.exponent);
		const [da, db] = [decode(a), decode(b)];
		for (let i = 0; i < da.length; i++)
			if (da[i]! > 1e-3) expect(Math.abs(db[i]! / (1000 * da[i]!) - 1)).toBeLessThan(2e-3);
	});
});
