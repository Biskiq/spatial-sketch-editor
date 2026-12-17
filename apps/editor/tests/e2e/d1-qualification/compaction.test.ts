/**
 * I2 compaction of D1's retained transport is lossless and its layout is the
 * one the ledger charges: grey shadow samples hold one scalar, every source's
 * samples of a patch share one start array, distant and point sources keep no
 * segment end, and an unchanged update shares every record with the previous
 * epoch. The Grand Hall bit-exact differential is in i2-qualification.md.
 */
import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import {
	emptyShadow,
	setShadowValue,
	shadowEnd,
	shadowValue,
} from '$lib/render/diffuse/sources';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import { card, group, lambert, uniformSky } from './fixtures';
import { opticalWorld } from './world';

const sun: DiffuseLight = {
	kind: 'distant',
	key: 'sun',
	direction: [0.4, 0.8, 0.3],
	irradiance: [5, 5, 5],
};
const lamp: DiffuseLight = {
	kind: 'point',
	key: 'lamp',
	position: [0.5, 2, 0.5],
	intensity: [20, 18, 15],
};

describe('D1 retained transport compaction', () => {
	it('stores grey samples as scalars and promotes a row to RGB on its first tinted sample', () => {
		const row = emptyShadow(3, sun);
		setShadowValue(row, 0, 0.25, 0.25, 0.25);
		setShadowValue(row, 1, Number.NaN, Number.NaN, Number.NaN);
		expect(row.rgb).toBe(false);
		expect(row.value).toHaveLength(3);
		expect(row.end).toBeNull();
		setShadowValue(row, 2, 0.1, 0.2, 0.3);
		expect(row.rgb).toBe(true);
		expect(row.value).toHaveLength(9);
		// Earlier samples keep their exact value in every channel.
		for (let c = 0; c < 3; c++) {
			expect(shadowValue(row, 0, c)).toBe(0.25);
			expect(shadowValue(row, 1, c)).toBeNaN();
		}
		expect([0, 1, 2].map((c) => shadowValue(row, 2, c))).toEqual(
			[0.1, 0.2, 0.3].map(Math.fround),
		);
	});

	it('derives distant and point segment ends instead of storing them', () => {
		const row = emptyShadow(1, lamp);
		row.start.set([1, 2, 3]);
		expect(row.end).toBeNull();
		expect([0, 1, 2].map((i) => shadowEnd(row, lamp, 0, i))).toEqual([0.5, 2, 0.5]);
		const far = emptyShadow(1, sun);
		far.start.set([1, 2, 3]);
		const end = [0, 1, 2].map((i) => shadowEnd(far, sun, 0, i));
		const along = end.map((e, i) => (e - far.start[i]!) / sun.direction[i]!);
		expect(along[0]).toBeGreaterThan(1e3);
		expect(along[1]).toBeCloseTo(along[0]!, 6);
		expect(along[2]).toBeCloseTo(along[0]!, 6);
	});

	it('charges one start per patch, one scalar per sample and source, and shares an idle update', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.6));
		const wall = card([0, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32 });
		const solve = async () =>
			(await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: uniformSky(10), lights: [sun, lamp], key: 'sun+lamp' },
				receivers: [],
				changes: world.take(),
				display: { level: 'coarse', sites: [[0, 0.5, 0]], charts: null, sky: uniformSky(10) },
			})) as DiffuseResult;

		const first = await solve();
		const a = first.work.memory!;
		const patches = first.patches.keys.length;
		expect(patches).toBeGreaterThan(0);
		// start (3 × f32) once per patch; value (f32) and uncertain (u8) per source; no ends.
		expect(a.shadows).toBe(patches * 32 * (12 + 2 * (4 + 1)));

		const idle = await solve();
		const b = idle.work.memory!;
		expect(Array.from(idle.patches.h0)).toEqual(Array.from(first.patches.h0));
		expect(Array.from(idle.display!.irradiance)).toEqual(Array.from(first.display!.irradiance));
		expect(b.shadows).toBe(a.shadows);
		expect(b.exchange).toBe(a.exchange);
		// Records, geometry, operator and display rays are shared: only the
		// replaced solution and the unwalked gather bytes are alive twice.
		expect(b.previous).toBe(a.solution + a.receivers);
	});
});
