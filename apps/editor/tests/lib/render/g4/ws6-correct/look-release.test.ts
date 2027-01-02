/** WS6 · a plan that is stopped has not left before the first look that it began has given back its memory. */
import { expect, it, vi } from 'vitest';

// Without a GPU no plan begins a look, so two are begun here. The second replaces the first, which
// takes longer to end: nobody holds it any more when the plan is stopped.
const looks = vi.hoisted(() => ({ begun: 0, ended: 0, endedAtMs: 0 }));
vi.mock('$lib/render/g4/ws6-caustic-continuation', async (original) => {
	const real = await original<typeof import('$lib/render/g4/ws6-caustic-continuation')>();
	return {
		...real,
		allocateCausticProductionPlan: (input: Parameters<typeof real.allocateCausticProductionPlan>[0]) => {
			input.observers?.beginLook?.({} as never);
			input.observers?.beginLook?.({} as never);
			return real.allocateCausticProductionPlan(input);
		},
		beginCausticLook: ({ epoch }: Parameters<typeof real.beginCausticLook>[0]) => {
			const takesMs = looks.begun++ ? 40 : 2_000;
			return {
				epoch,
				adopt: async () => null,
				async end() {
					await new Promise((done) => setTimeout(done, takesMs));
					looks.ended++;
					looks.endedAtMs = performance.timeOrigin + performance.now();
				},
			};
		},
	};
});
import { setup, until } from '../stage-6a-worker-harness';

it('gives back what the first look holds before the stopped plan is said to have left', async () => {
	const state = setup(
		{ replicates: 8, rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 2048 },
		{ allocationPlanExponent: 1, deterministicMaterials: true, glossyFloor: true } as never,
	);
	try {
		await state.settle();
		state.frame();
		await until(() => looks.begun > 0, 'look', 60_000);
		const { active } = (await state.queries.causticWorkerStatus())!;
		expect(active).not.toBeNull();
		state.mirrorMaterial.roughness = 0.05;
		state.frame();
		let exit;
		const from = performance.now();
		while (!exit && performance.now() - from < 30_000) {
			exit = (await state.queries.causticWorkerStatus())!.recentExits.find((own) => own.tokenId === active!.tokenId);
			await new Promise((done) => setTimeout(done, 1));
		}
		expect(exit).toMatchObject({ aborted: true, jobScratchAtExit: { gpu: 0, cpu: 0 } });
		expect(looks.ended).toBeGreaterThanOrEqual(2);
		expect(exit!.producerExitedAtMs).toBeGreaterThanOrEqual(looks.endedAtMs);
	} finally {
		state.dispose();
	}
}, 120_000);
