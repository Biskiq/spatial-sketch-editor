/**
 * Retention domain: records are Float32 and escapes clip at ENVELOPE, so retention
 * holds only inside RETENTION_EXTENT, with change boxes padded for Float32
 * rounding. Far from the origin an incremental move still equals a full rebuild;
 * beyond the domain the engine rebuilds globally.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh } from 'three';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { RETENTION_EXTENT, retentionDomain, segmentHits } from '$lib/render/diffuse/retention';
import { card, group, lambert, uniformSky } from './fixtures';
import { opticalWorld } from './world';

async function moveAt(offset: number, extra?: number) {
	const floor = card([offset, 0, 0], [0, 1, 0], 4, lambert(0.6));
	const wall = card([offset, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
	const box = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), lambert(0.7));
	box.position.set(offset + 0.6, 0.25, 0.4);
	const parts = [floor, wall, box];
	if (extra !== undefined) parts.push(card([extra, 0, 0], [0, 1, 0], 1, lambert(0.5)));
	const world = opticalWorld([group(...parts)]);
	const request = (changes: ReturnType<typeof world.take>) => ({
		reflectance: world.reflectance(),
		sources: { sky: uniformSky(10), lights: [], key: 'sky' },
		receivers: [{ position: [offset - 0.8, 0.001, 0.8] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }],
		changes,
		gatherRays: 64,
	});
	await world.install();
	const engine = new DiffuseEngine({ patch: 1, rays: 32, maxRays: 32 });
	await engine.update(world.scene, request(world.take()));
	box.position.x += 0.3;
	await world.install();
	const incremental = (await engine.update(world.scene, request(world.take()))) as DiffuseResult;
	const full = (await new DiffuseEngine({ patch: 1, rays: 32, maxRays: 32 }).update(world.scene, request([]))) as DiffuseResult;
	return { incremental, full };
}

describe('D1 retention domain', () => {
	it('an incremental move 3 km from the origin equals a full rebuild', async () => {
		const { incremental, full } = await moveAt(3000);
		expect(incremental.work.retention).toBe('retained');
		expect(incremental.work.exchange.retained).toBeGreaterThan(0);
		// Record-level equality: every retained and recast record is the full rebuild's.
		expect(incremental.operator.rawMass).toBe(full.operator.rawMass);
		expect(Array.from(incremental.patches.h0)).toEqual(Array.from(full.patches.h0));
		expect(Array.from(incremental.receivers.bounceOne)).toEqual(Array.from(full.receivers.bounceOne));
		expect(Array.from(incremental.receivers.sky)).toEqual(Array.from(full.receivers.sky));
	});

	it('rebuilds globally beyond the retention extent', async () => {
		const { incremental, full } = await moveAt(0, RETENTION_EXTENT + 10);
		expect(incremental.work.retention).toBe('outside-domain');
		expect(incremental.work.exchange.retained).toBe(0);
		expect(incremental.operator.rawMass).toBe(full.operator.rawMass);
	});

	it('pads change boxes for Float32 record rounding', () => {
		// A record whose true origin lies inside a thin changed object 4.5 km out:
		// Float32 storage moves the origin 2.3e-4 m, past the fixed 1e-4 m padding.
		const x0 = 4500 + 2.3e-4;
		const stored = Float32Array.from([x0, 0.5, -1]);
		expect(Math.abs(stored[0]! - x0)).toBeGreaterThan(2e-4);
		const box = { min: [x0 - 1.1e-4, 0, 0] as [number, number, number], max: [x0 + 1.1e-4, 1, 1] as [number, number, number] };
		const along = Float32Array.from([0, 0, 1]);
		expect(segmentHits([box], stored, along, 0, 3)).toBe(false);
		const domain = retentionDomain([], [box])!;
		expect(domain.pad).toBeGreaterThan(2.3e-4);
		const padded = {
			min: box.min.map((v) => v - domain.pad) as [number, number, number],
			max: box.max.map((v) => v + domain.pad) as [number, number, number],
		};
		expect(segmentHits([padded], stored, along, 0, 3)).toBe(true);
	});
});
