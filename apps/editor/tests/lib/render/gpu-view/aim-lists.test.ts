/** WS8 · how patches share the lists that tell their bounces where to aim. */
import { describe, expect, it } from 'vitest';
import { buildAimTree, NODE_ROWS } from '$lib/render/gpu-view/aim-tree';
import { aimListsOf } from '$lib/render/gpu-view/view-pack';

describe('aim lists', () => {
	it('gives every patch a list, alone or shared, and no list to nobody', () => {
		for (const patches of [1, 15, 16, 17, 3520])
			for (const sharing of [0, 1, 4]) {
				const { count } = aimListsOf(patches, true, sharing);
				expect((patches - 1) >> sharing).toBe(count - 1);
			}
	});

	it('has one leaf that sends nothing where no patch has light', () => {
		const { nodes, leafOf } = buildAimTree({
			count: 2,
			centres: new Float64Array(6),
			normals: Float64Array.of(0, 1, 0, 0, 1, 0),
			areas: Float64Array.of(1, 1),
			powers: new Float64Array(2),
		});
		expect(nodes).toHaveLength(4 * NODE_ROWS);
		// A child below zero ends the way down; zero would lead back to the root for ever.
		expect(nodes[4 * 3 + 3]).toBeLessThan(-1);
		expect(nodes[4 + 3]).toBe(0);
		expect([...leafOf]).toEqual([-1, -1]);
	});

	it('takes half the room when twice as many share', () => {
		const alone = aimListsOf(4096, true, 0);
		expect(aimListsOf(4096, true, 1).bytes).toBe(alone.bytes / 2);
		expect(aimListsOf(4096, false, 0).bytes).toBeLessThan(alone.bytes);
		expect(aimListsOf(0, false, 0).bytes).toBeGreaterThan(0);
	});
});
