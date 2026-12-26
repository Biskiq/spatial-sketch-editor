/** What a retained solution depends on: everything that decides what its paths met. */
import { describe, expect, it } from 'vitest';
import { captureDependency } from '$lib/render/optics/capture-dependency';
import type { Occurrence } from '$lib/render/optics/types';

const box = (path: string, x: number, more: Partial<Occurrence> = {}) =>
	({
		path,
		identity: { kind: 'scene-entity', id: 'group' },
		mesh: 'box',
		world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1],
		materials: ['paint'],
		localRoles: null,
		...more,
	}) as unknown as Occurrence;
const key = (occurrences: Occurrence[], unqualified: string[] = []) =>
	captureDependency(occurrences, [], [], unqualified);

describe('the identity of a captured structure', () => {
	it('is that of the parts, in any order', async () => {
		const one = await key([box('a', 0), box('b', 1)], ['x', 'y']);
		expect(await key([box('b', 1), box('a', 0)], ['y', 'x', 'x'])).toBe(one);
	});

	it('changes when two equal objects change names', async () => {
		expect(await key([box('a', 0), box('b', 1)])).not.toBe(await key([box('b', 0), box('a', 1)]));
	});

	it('changes when a part cannot be captured any more, and with its repeats', async () => {
		const one = await key([box('a', 0)]);
		expect(await key([box('a', 0)], ['deforming'])).not.toBe(one);
		const repeat = { sourceId: 'row', instanceIndex: 1 } as unknown as Occurrence['repeat'];
		expect(await key([box('a', 0, { repeat })])).not.toBe(one);
	});
});
