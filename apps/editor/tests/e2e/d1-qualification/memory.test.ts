/**
 * The worker byte ledger accounts for both retained display levels, the patch
 * geometry they index, the previous epoch alive during an update and the moved
 * display product, and its typed-array terms equal the engine's own buffers.
 */
import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DisplayLevel } from '$lib/render/diffuse/display';
import { card, group, lambert, uniformSky } from './fixtures';
import { opticalWorld } from './world';

describe('D1 memory ledger', () => {
	it('counts coarse and fine display state, geometry, coexistence and transfer', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.6));
		const wall = card([0, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
		const solve = async (level: DisplayLevel) =>
			(await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: uniformSky(10), lights: [], key: 'sky' },
				receivers: [],
				changes: world.take(),
				display: { level, sites: [[0, 0.5, 0], [0, 1.5, 0]], charts: null, sky: uniformSky(10) },
			})) as DiffuseResult;

		const coarse = await solve('coarse');
		const a = coarse.work.memory!;
		expect(a.previous).toBe(0);
		expect(a.display.coarse).toBeGreaterThan(0);
		expect(a.display.fine).toBeUndefined();
		expect(a.operator).toBe(coarse.operator.bytes);
		expect(a.transfer).toBe(coarse.display!.irradiance.byteLength + (coarse.display!.surface?.values.byteLength ?? 0));
		expect(a.geometry).toBeGreaterThan(0);

		const fine = await solve('fine');
		const b = fine.work.memory!;
		// Both levels stay retained; the coarse level's rays are still held.
		expect(b.display.coarse).toBe(a.display.coarse);
		expect(b.display.fine).toBeGreaterThan(a.display.coarse!);
		// The previous epoch coexists only where the next does not share it: records,
		// geometry, operator and display rays are carried copy-on-write, so what is
		// alive twice is the replaced solution and the unwalked gather bytes.
		expect(b.previous).toBe(a.solution + a.receivers);
		expect(b.peak).toBe(b.previous + b.retained + b.scratch + b.transfer);
		// Unchanged geometry is shared by both sets and counted once.
		expect(b.geometry).toBe(a.geometry);
		const parts = b.operator + b.solution + b.exchange + b.shadows + b.receivers + b.geometry + b.display.coarse! + b.display.fine!;
		expect(b.retained).toBe(parts);
	});
});
