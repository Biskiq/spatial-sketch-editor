import { describe, expect, it } from 'vitest';
import { buildPatchSet } from '$lib/render/diffuse/exchange';
import { exchangePhase } from '$lib/render/diffuse/exchange-phase';
import { newWork } from '$lib/render/diffuse/passes';
import { DEFAULT_OPTIONS } from '$lib/render/diffuse/types';
import { lambert, sealedRoom } from '../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../e2e/d1-qualification/world';

const OPTIONS = { ...DEFAULT_OPTIONS, patch: 1, rays: 16, maxRays: 16 };
// The exchange phase reads only the proposal's key, domain and per-ray proposal.
const guide = (key: string) => ({ key, streamDomain: '', propose: () => null }) as never;

describe('I2 · exchange phase after a cancelled proposal change', () => {
	it('recasts the emptied rows and reports the exchange changed under the previous proposal', async () => {
		const world = opticalWorld([sealedRoom([3, 2.5, 3], lambert([0.5, 0.5, 0.5]))]);
		await world.install();
		const { set } = buildPatchSet(world.scene, OPTIONS.patch, null);
		const run = (previous: unknown, key: string, stopAfter = Infinity) => {
			let checkpoints = 0;
			return exchangePhase({
				scene: world.scene,
				set,
				previous: previous as never,
				reused: new Set(set.patches.map((patch) => patch.path)),
				boxes: [],
				options: OPTIONS,
				work: newWork(),
				guide: guide(key),
				checkpoint: async () => {
					if (++checkpoints > stopAfter) throw new Error('cancelled');
				},
			});
		};
		const first = await run(null, 'P');
		const previous = { set, rows: first.rows };
		// Unchanged proposal, nothing moved: nothing changes.
		expect((await run(previous, 'P')).exchangeChanged).toBe(false);
		// A proposal change cancelled after two rows: those rows are emptied in place.
		await expect(run(previous, 'Q', 2)).rejects.toThrow('cancelled');
		expect(previous.rows.slice(0, 2).every((row) => row.cast === 0 && row.stored === 0)).toBe(true);
		expect(previous.rows[2]!.cast).toBe(16);
		// Back on the previous proposal with no moved boxes: the emptied rows are recast.
		const again = await run(previous, 'P');
		expect(again.exchangeChanged).toBe(true);
		expect(again.rows.every((row) => row.cast === 16 && row.proposal === 'P')).toBe(true);
		const fresh = await run(null, 'P');
		for (const [i, row] of again.rows.entries())
			expect(Array.from(row.target.subarray(0, 16))).toEqual(Array.from(fresh.rows[i]!.target.subarray(0, 16)));
	});
});
