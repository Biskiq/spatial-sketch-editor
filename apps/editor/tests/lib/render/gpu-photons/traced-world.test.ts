import { describe, expect, it } from 'vitest';
import { sameTracedWorld, tracedWorldOf } from '$lib/render/gpu-photons/resident-photons';

type Args = Parameters<typeof tracedWorldOf>;
const world = ({ is = 'cube,1', max = 1, leaves = ['a', 'b'], domains = ['d', 'e'], index = [0, 1] } = {}) =>
	tracedWorldOf(
		// The same name throughout, as if two Worlds had come to one hash.
		'world',
		new Map([['one', { is, min: [0, 0, 0], max: [1, 1, max] }]]) as Args[1],
		{
			leafIds: leaves, domainKeys: domains, leafDomainIndex: Uint32Array.from(index), leafCount: leaves.length,
			table: new Uint32Array(1024),
		} as Args[2],
	);

describe('the World that kept light was traced in', () => {
	it('is the same when it is built anew alike', () => {
		expect(sameTracedWorld(world(), world())).toBe(true);
	});
	it.each([
		['an object', { is: 'cube,2' }],
		['a bound', { max: 2 }],
		['a cell', { leaves: ['a', 'c'] }],
		['the number of cells', { leaves: ['a'], index: [0] }],
		['a domain', { domains: ['d', 'f'] }],
		['the domain of a cell', { index: [1, 1] }],
	])('is another with a change of %s, whatever its name', (_, change) => {
		expect(sameTracedWorld(world(), world(change))).toBe(false);
		expect(sameTracedWorld(world(change), world())).toBe(false);
	});
	it('does not keep what only the trace reads', () => {
		expect(world().places).not.toHaveProperty('table');
	});
});
