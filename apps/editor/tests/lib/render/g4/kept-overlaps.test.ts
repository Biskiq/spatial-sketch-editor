import { describe, expect, it } from 'vitest';
import { createKeptOverlaps, type Overlap } from '$lib/render/g4/kept-overlaps';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

const outline = [
	[0, 0],
	[1, 0],
	[1, 1],
] as const;
const patches = [{ patchId: 'p', polygon: outline }] as Overlap['patches'];
const overlap = (): Overlap => ({
	patchIds: ['p'],
	fragmentIds: ['f'],
	rowOffsets: [0, 1],
	columnIndices: [0],
	areasM2: [0.5],
	rowError: 0,
	columnError: 0,
	patches,
});

function setup(cpu = 2 ** 20) {
	const capacity = createOpticalCapacity({ gpu: 0, cpu });
	const kept = createKeptOverlaps(capacity);
	const world = (name: string) => {
		const [mesh, bindings] = [{ name }, []];
		return () => kept.open(mesh as never, { patches: [{ key: name }] } as never, bindings);
	};
	/** A build that finds or makes the areas of these entries. */
	const build = (open: ReturnType<typeof world>, entries: readonly object[], whole = true) => {
		const own = open();
		const made = entries.filter((entry) => {
			if (own.overlapOf(entry, patches)) return false;
			own.addOverlap(entry, overlap());
			return true;
		});
		if (whole) own.keep();
		own.close();
		return made.length;
	};
	const used = () => capacity.stats().used.cpu;
	return { capacity, kept, world, build, used };
}

describe('areas that are kept for the next World', () => {
	it('stay charged while a third World reads those of two others', () => {
		const { kept, world, build, used } = setup();
		const [a, b] = [{}, {}];
		build(world('A'), [a]);
		build(world('B'), [b]);
		const both = used();
		const third = world('C')();
		expect(used()).toBe(both);
		expect(third.overlapOf(a, patches)).toBeDefined();
		expect(third.overlapOf(b, patches)).toBeDefined();
		expect(used()).toBe(both);
		third.keep();
		third.close();
		// The first World went, and what the third took from it is still paid for.
		expect(kept.stats().worlds).toBe(2);
		expect(used()).toBe(kept.stats().bytes);
		expect(used()).toBe(both);
		kept.release();
		expect(used()).toBe(0);
	});

	it('are found by nobody while a build goes on, nor after it was given up', () => {
		const { capacity, world, build, used } = setup();
		const [open, entry] = [world('A'), {}];
		const first = open();
		first.addOverlap(entry, overlap());
		expect(used()).toBeGreaterThan(0);
		const other = open();
		expect(other.overlapOf(entry, patches)).toBeUndefined();
		other.close();
		first.close();
		first.keep();
		expect(capacity.stats().leases).toBe(0);
		expect(build(open, [entry])).toBe(1);
		expect(build(open, [entry])).toBe(0);
	});

	it('stay with a build that read them when their World is evicted or let go of', () => {
		for (const release of [false, true]) {
			const { capacity, kept, world, build, used } = setup();
			const entry = {};
			build(world('A'), [entry]);
			const next = world('B')();
			expect(next.overlapOf(entry, patches)).toBeDefined();
			if (release) kept.release();
			else {
				const work = capacity.reserve('work', { gpu: 0, cpu: 2 ** 20 - used() + 1 }, 'job-scratch');
				expect(work).toBeTruthy();
				work!.release();
			}
			expect(kept.stats().worlds).toBe(0);
			expect(kept.stats().bytes).toBeGreaterThan(0);
			next.keep();
			// What was let go of cannot come back.
			expect(kept.stats().worlds).toBe(release ? 0 : 1);
			next.close();
			if (release) expect(used()).toBe(0);
			kept.release();
			expect(kept.stats().bytes).toBe(0);
		}
	});

	it('are charged once for all that hold them, and evicting one World gives back what is its own', () => {
		const { capacity, kept, world, build, used } = setup();
		const [shared, own] = [{}, {}];
		build(world('A'), [shared, own]);
		const first = used();
		build(world('B'), [shared]);
		expect(used() - first).toBeLessThan(first / 2);
		// Asking for all but what the present World needs makes the other go.
		const room = 2 ** 20 - used() + 1;
		expect(capacity.reserve('work', { gpu: 0, cpu: room }, 'job-scratch')).toBeTruthy();
		expect(kept.stats().worlds).toBe(1);
		expect(used()).toBe(kept.stats().bytes + room);
		expect(build(world('B'), [shared])).toBe(0);
	});

	it('are forgotten as a whole when they had no room, and leave the last World as it was', () => {
		const { kept, world, build, used } = setup(1700);
		const entry = {};
		build(world('A'), [entry]);
		const before = used();
		expect(build(world('B'), [{}, {}, {}, {}])).toBe(4);
		expect(kept.stats().worlds).toBe(1);
		expect(used()).toBe(before);
		expect(build(world('A'), [entry])).toBe(0);
	});
});
