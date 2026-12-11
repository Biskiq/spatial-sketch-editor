import { describe, expect, it } from 'vitest';
import {
	createDiffuseHost,
	resultTransfers,
	type DiffuseJob,
	type DiffuseOutcome,
} from '$lib/render/diffuse/host';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { card, group, lambert } from './fixtures';
import { opticalWorld } from './world';

describe('D1 worker host', () => {
	it('publishes, stops before an install mutates the scene, and folds pending bounds into the next solve', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.5));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const root = group(floor, wall);
		const world = opticalWorld([root]);
		const first = await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const job = (): DiffuseJob => ({
			options: { rays: 64, maxRays: 64 },
			reflectance: [floor, wall].map((mesh) => {
				const { color } = mesh.material as { color: { r: number; g: number; b: number } };
				return [(mesh.material as { uuid: string }).uuid, { rho: [color.r, color.g, color.b] }];
			}),
			sources: {
				sky: null,
				lights: [{ kind: 'point', key: 'p', position: [0, 1, 0], intensity: [10, 10, 10] }],
				key: 'p',
			},
			receivers: [{ position: [0, 0, 0.5], normal: [0, 1, 0] }],
			gatherRays: 256,
		});
		const published = await host.run(1, first.epoch, job());
		expect(published.status).toBe('published');

		// An install arriving while a solve is paused stops it before the scene changes.
		wall.position.z = -1.5;
		const running = host.run(2, first.epoch, job());
		host.interrupt();
		const second = await world.install();
		host.installed(world.take());
		const stopped = await running;
		expect(stopped.status).not.toBe('published');

		// A stale epoch is refused without work; the current one folds both deltas.
		expect((await host.run(3, first.epoch, job())).status).toBe('superseded');
		const recovered = await host.run(4, second.epoch, job());
		expect(recovered.status).toBe('published');
		if (recovered.status !== 'published') return;
		expect(recovered.result.work.exchange.recast).toBeGreaterThan(0);

		// Cancel by id.
		wall.position.z = -1.0;
		const third = await world.install();
		host.installed(world.take());
		const cancelled = host.run(5, third.epoch, job());
		host.cancel(5);
		expect((await cancelled).status).toBe('cancelled');
	});

	it('keeps retained state intact across transferred publications (cold → warm, repaint, source, geometry, multiple installs, refused install)', async () => {
		const floorMaterial = lambert(0.5);
		const floor = card([0, 0, 0], [0, 1, 0], 4, floorMaterial);
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const root = group(floor, wall);
		const world = opticalWorld([root]);
		const twin = opticalWorld([root]);
		const reference = new DiffuseEngine({ rays: 64, maxRays: 128 });
		const host = createDiffuseHost(world.scene);
		let lamp = 10;
		const job = (): DiffuseJob => ({
			options: { rays: 64, maxRays: 128 },
			reflectance: [floor, wall].map((mesh) => {
				const { color, uuid } = mesh.material as {
					color: { r: number; g: number; b: number };
					uuid: string;
				};
				return [uuid, { rho: [color.r, color.g, color.b] }];
			}),
			sources: {
				sky: null,
				lights: [{ kind: 'point', key: 'p', position: [0, 1, 0], intensity: [lamp, lamp, lamp] }],
				key: `p${lamp}`,
			},
			receivers: [
				{ position: [0, 0, 0.5], normal: [0, 1, 0] },
				{ position: [0, 1.5, -2], normal: [0, 0, 1] },
			],
			gatherRays: 128,
			patches: true,
		});
		let epoch = (await world.install()).epoch;
		host.installed(world.take());
		await twin.install();
		/** Post through a real transfer list, as the worker does, then compare with the untransferred twin. */
		const step = async (id: number) => {
			const outcome: DiffuseOutcome = await host.run(id, epoch, job());
			expect(outcome.status).toBe('published');
			const posted = structuredClone(outcome, {
				transfer: resultTransfers(outcome, host.retained()),
			});
			if (outcome.status === 'published')
				expect(outcome.result.receivers.direct.byteLength).toBe(0); // really transferred
			const j = job();
			const main = (await reference.update(twin.scene, {
				reflectance: twin.reflectance(),
				sources: j.sources,
				receivers: j.receivers,
				changes: twin.take(),
				gatherRays: j.gatherRays,
			})) as DiffuseResult;
			if (posted.status !== 'published') throw new Error('not published');
			for (const key of ['direct', 'sky', 'bounceOne', 'remaining'] as const)
				expect([...posted.result.receivers[key]], key).toEqual([...main.receivers[key]]);
			expect([...posted.result.patches!.b]).toEqual([...main.patches.b]);
			return posted.result;
		};
		const cold = await step(1);
		expect(cold.work.operatorRebuilt).toBe(true);
		// Repaint: operator and every exchange ray retained, warm start from the transferred-away B.
		floorMaterial.color.setRGB(0.2, 0.2, 0.2);
		const repaint = await step(2);
		expect(repaint.work.exchange.rays).toBe(0);
		expect(repaint.work.operatorRebuilt).toBe(false);
		expect(repaint.quality).toBe('qualified');
		// Source change only.
		lamp = 25;
		const source = await step(3);
		expect(source.work.exchange.rays).toBe(0);
		// Two accepted installs before one solve.
		wall.position.z = -1.5;
		epoch = (await world.install()).epoch;
		host.installed(world.take());
		await twin.install();
		wall.position.z = -1.2;
		epoch = (await world.install()).epoch;
		host.installed(world.take());
		await twin.install();
		const moved = await step(4);
		expect(moved.work.exchange.recast).toBeGreaterThan(0);
		// A refused install drops retention; the next accepted install recovers cold.
		host.reset();
		reference.reset();
		wall.position.z = -1.0;
		epoch = (await world.install()).epoch;
		host.installed(world.take());
		await twin.install();
		const recovered = await step(5);
		expect(recovered.work.operatorRebuilt).toBe(true);
		expect(recovered.work.exchange.recast).toBe(0);
	});
});
