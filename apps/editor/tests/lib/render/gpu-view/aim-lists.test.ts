/** WS8 · how patches share the lists that tell their bounces where to aim. */
import { describe, expect, it } from 'vitest';
import { aimListsOf } from '$lib/render/gpu-view/view-pack';

describe('aim lists', () => {
	it('gives every patch a list, alone or shared, and no list to nobody', () => {
		for (const patches of [1, 15, 16, 17, 3520])
			for (const sharing of [0, 1, 4]) {
				const { count } = aimListsOf(patches, true, sharing);
				expect((patches - 1) >> sharing).toBe(count - 1);
			}
	});

	it('takes half the room when twice as many share', () => {
		const alone = aimListsOf(4096, true, 0);
		expect(aimListsOf(4096, true, 1).bytes).toBe(alone.bytes / 2);
		expect(aimListsOf(4096, false, 0).bytes).toBeLessThan(alone.bytes);
		expect(aimListsOf(0, false, 0).bytes).toBeGreaterThan(0);
	});
});
