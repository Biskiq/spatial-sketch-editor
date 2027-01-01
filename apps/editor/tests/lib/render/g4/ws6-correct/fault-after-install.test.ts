/** WS6 · a worker that breaks once the final look has replaced the first leaves neither behind. */
import { expect, it, vi } from 'vitest';

const gate = vi.hoisted(() => ({ calls: 0 }));
vi.mock('$lib/render/g4/ws6-delivery', async (original) => {
	const real = await original<typeof import('$lib/render/g4/ws6-delivery')>();
	return {
		...real,
		ws6PublishedReplyFlags: (...args: Parameters<typeof real.ws6PublishedReplyFlags>) => {
			// The second look is the final one. It is installed when its flags are read.
			if (++gate.calls === 2) throw new Error('after install');
			return real.ws6PublishedReplyFlags(...args);
		},
	};
});
import { setup, until } from '../stage-6a-worker-harness';

it('withdraws the first look when the final one breaks after it was installed', async () => {
	const state = setup(
		{ replicates: 8, rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 2048 },
		{ allocationPlanExponent: 1, deterministicMaterials: true, glossyFloor: true } as never,
	);
	try {
		await state.settle();
		state.frame();
		const { controller } = state;
		await until(() => controller.stats().ws6Milestones >= 1 && !controller.stats().running, 'end', 60_000);
		expect(gate.calls).toBe(2);
		state.frame('another-view');
		expect(controller.stats()).toMatchObject({
			lastStatus: 'withheld',
			lastReason: 'worker-delivery-error: resident-install-failed: after install',
			generationId: null,
		});
		expect(controller.read()).toBeNull();
		const { sceneHost } = state.worker() as unknown as {
			sceneHost: { generations: { generationIds(): string[] } };
		};
		expect(sceneHost.generations.generationIds()).toEqual([]);
	} finally {
		state.dispose();
	}
}, 90_000);
