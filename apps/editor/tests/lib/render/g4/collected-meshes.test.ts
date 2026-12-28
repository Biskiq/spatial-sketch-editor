import { afterEach, describe, expect, it, vi } from 'vitest';
import { allocateCausticProductionPlan } from '$lib/render/g4/ws6-caustic-continuation';
import { mirrorScene } from './stage-6a-fixtures';

afterEach(() => vi.unstubAllGlobals());

/** Earlier meshes that are gone by the time somebody looks for them, as the collector has it. */
function collect(gone: () => boolean) {
	const Real = WeakRef;
	vi.stubGlobal(
		'WeakRef',
		class<T extends object> {
			readonly #own: WeakRef<T>;
			constructor(target: T) {
				this.#own = new Real(target);
			}
			deref() {
				return gone() ? undefined : this.#own.deref();
			}
		},
	);
}

describe('cells taken over from earlier meshes', () => {
	it('change neither the plan nor what is reported of it, whichever of the meshes are collected', async () => {
		const plan = async () => {
			const fixture = await mirrorScene({ twoSources: true });
			const made = await allocateCausticProductionPlan({
				scene: fixture.world.scene,
				d1: fixture.host,
				id: 1,
				epoch: fixture.epoch(),
				job: fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096 }),
				stopped: () => false,
			});
			if (!made.ok) throw new Error(JSON.stringify(made).slice(0, 300));
			return { ...made, allocation: { ...made.allocation, sliceTelemetry: null } };
		};
		collect(() => true);
		const alone = await plan();
		expect(alone.allocation.receiver.bytes).toBeGreaterThan(0);
		for (const period of [1, 2, 3]) {
			let asked = 0;
			vi.unstubAllGlobals();
			collect(() => ++asked % (period + 1) === 0);
			expect(await plan()).toEqual(alone);
		}
	}, 120_000);
});
