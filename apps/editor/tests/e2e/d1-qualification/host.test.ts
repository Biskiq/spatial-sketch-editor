import { describe, expect, it } from 'vitest';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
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
			sources: { sky: null, lights: [{ kind: 'point', key: 'p', position: [0, 1, 0], intensity: [10, 10, 10] }], key: 'p' },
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
});
