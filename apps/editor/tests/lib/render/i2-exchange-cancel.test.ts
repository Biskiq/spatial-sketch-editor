import { describe, expect, it } from 'vitest';
import { buildPatchSet } from '$lib/render/diffuse/exchange';
import { exchangePhase } from '$lib/render/diffuse/exchange-phase';
import { newWork } from '$lib/render/diffuse/passes';
import { DEFAULT_OPTIONS } from '$lib/render/diffuse/types';
import { lambert, sealedRoom } from './diffuse/fixtures';
import { opticalWorld } from './diffuse/world';

const OPTIONS = { ...DEFAULT_OPTIONS, patch: 1, rays: 16, maxRays: 16 };
// The exchange phase reads only the proposal's key, domain and per-ray proposal.
const guide = (key: string) => ({ key, streamDomain: '', propose: () => null }) as never;

describe('I2 · exchange phase after a cancelled proposal change', () => {
	it('leaves a published solve as it was, whether the update is stopped or not', async () => {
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
		const was = structuredClone(first.rows);
		// Stopped after two rows, stopped as the last are cast, and not stopped at all.
		await expect(run(previous, 'Q', 2)).rejects.toThrow('cancelled');
		await expect(run(previous, 'Q', 2 * set.patches.length + 1)).rejects.toThrow('cancelled');
		const other = await run(previous, 'Q');
		expect(other.exchangeChanged).toBe(true);
		expect(other.rows.every((row) => row.cast === 16 && row.proposal === 'Q')).toBe(true);
		expect(previous.rows).toEqual(was);
		// Back under the first proposal nothing is cast again.
		const again = await run(previous, 'P');
		expect(again.exchangeChanged).toBe(false);
		expect(again.rows).toEqual((await run(null, 'P')).rows);
	});
});
