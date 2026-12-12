/**
 * Admission diagnostics come from the complete current retained product: an
 * uncertainty survives a source-only edit (zero rays cast) and clears only when the
 * records that carried it are recast, after which the retained result equals a
 * cold one.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh } from 'three';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { registerOpticalStandIn } from '$lib/render/optics/identity';
import { card, group, lambert } from './fixtures';
import { opticalWorld } from './world';

const lamp = (i: number): DiffuseSources => ({
	sky: null,
	lights: [{ kind: 'point', key: 'lamp', position: [0, 1.5, 0], intensity: [i, i, i] }],
	key: `lamp:${i}`,
});

describe('D1 retained uncertainty', () => {
	it('keeps uncertainty through a source-only edit and clears it on recovery', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.5));
		const ceiling = card([0, 2, 0], [0, -1, 0], 4, lambert(0.5));
		// A stand-in (provisional geometry) is unqualified: V1 answers every query uncertain.
		const standIn = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), lambert(0.5));
		standIn.position.set(5, 0.1, 5);
		registerOpticalStandIn(standIn);
		const root = group(floor, ceiling, standIn);
		const world = opticalWorld([root], { allowUnqualified: true });
		const engine = new DiffuseEngine({ patch: 2, rays: 32, maxRays: 32 });
		const receivers = [{ position: [0, 0.001, 0] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }];
		const step = async (sources: DiffuseSources) => {
			await world.install();
			const request = { reflectance: world.reflectance(), sources, receivers, gatherRays: 32 };
			const retained = (await engine.update(world.scene, { ...request, changes: world.take() })) as DiffuseResult;
			const cold = (await new DiffuseEngine({ patch: 2, rays: 32, maxRays: 32 }).update(world.scene, { ...request, changes: [] })) as DiffuseResult;
			return { retained, cold };
		};

		const first = await step(lamp(10));
		expect(first.retained.labels).toContain('uncertain-rays');
		expect(first.retained.quality).not.toBe('qualified');

		// Source-only: every certain record is retained; the uncertain ones are asked again and stay uncertain.
		const brighter = await step(lamp(20));
		expect(brighter.retained.work.retainedUncertain).toBeGreaterThan(0);
		expect(brighter.retained.labels).toEqual(brighter.cold.labels);
		expect(brighter.retained.quality).toBe(brighter.cold.quality);

		// Recovery: the stand-in leaves, every uncertain record is recast, the label clears.
		root.remove(standIn);
		const recovered = await step(lamp(20));
		expect(recovered.retained.work.retainedUncertain).toBe(0);
		expect(recovered.retained.labels).toEqual([]);
		expect(recovered.retained.quality).toBe('qualified');
		expect(recovered.retained.labels).toEqual(recovered.cold.labels);
		for (const key of ['direct', 'bounceOne'] as const)
			expect(Array.from(recovered.retained.receivers[key])).toEqual(Array.from(recovered.cold.receivers[key]));
	});
});
