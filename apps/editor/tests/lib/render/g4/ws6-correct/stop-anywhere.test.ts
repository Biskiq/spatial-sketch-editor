/**
 * WS6 · a solve that ends, or finds no room, at any point between its opening and its release.
 *
 * Every time the solver asks whether to go on, and every time it asks for room, is one point. A spread
 * of them is tried over the whole solve: nothing may stay charged, traced or held, and light that comes
 * all the same must be the light of a solve that nothing got in the way of.
 */
import { describe, expect, it } from 'vitest';
import { type Behaviour, fieldOf, tryOpen } from './continuation-fixture';

const POINTS = 14;
/** The first ones one by one, as they are those of the opening, and the last; the others spread. */
const spread = (count: number) => {
	const first = Math.min(4, count);
	const rest = Array.from({ length: POINTS - first }, (_, i) =>
		Math.round(first + ((i + 1) * (count - first)) / (POINTS - first)),
	);
	return [...new Set([...Array.from({ length: first }, (_, i) => i + 1), ...rest])];
};

async function run(behaviour: Behaviour, stopAt = Infinity) {
	let asked = 0;
	const own = await tryOpen({ stays: true, ...behaviour }, () => ++asked >= stopAt);
	const ends: string[] = [];
	let field: ReturnType<typeof fieldOf> | null = null;
	if (own.ok) {
		const first = await own.first();
		ends.push(first.status);
		if (first.status === 'published') {
			const final = await own.final();
			ends.push(final.status);
			if (final.status === 'published') field = fieldOf(final);
		}
		own.continuation.release('disposed');
		// Who lets go twice gives nothing back twice.
		own.continuation.release('disposed');
	} else ends.push(`opening:${own.outcome.status}`);
	await new Promise((resolve) => setTimeout(resolve, 20));
	return { own, asked, ends, field, reached: asked >= stopAt };
}

function leavesNothing({ own }: Awaited<ReturnType<typeof run>>) {
	expect(own.capacity.stats().used).toMatchObject({ cpu: 0, gpu: 0 });
	const { ended, tracing, kept } = own.gpu.state;
	expect({ tracing, kept }).toEqual({ tracing: 0, kept: 0 });
	expect(ended).toBeLessThanOrEqual(1);
	if (own.gpu.asked.length) expect(ended).toBe(1);
}

describe('a solve that is stopped', () => {
	it('leaves nothing behind, wherever that was', async () => {
		const whole = await run({});
		expect(whole.ends).toEqual(['published', 'published']);
		leavesNothing(whole);
		const ends = new Set<string>();
		for (const point of spread(whole.asked)) {
			const stopped = await run({}, point);
			// How often it asks depends on the time it takes, so a late point may never come.
			if (stopped.reached) expect(stopped.field, `stopped at ${point} of ${whole.asked}`).toBeNull();
			else expect(stopped.field).toEqual(whole.field);
			leavesNothing(stopped);
			ends.add(stopped.ends.join());
		}
		// It was stopped in its opening, in its first look and in its last.
		for (const end of ['opening:cancelled', 'cancelled', 'published,cancelled']) expect(ends).toContain(end);
	}, 240_000);

	it('leaves nothing behind without room, and never gives other light', async () => {
		const whole = await run({});
		const ends = new Set<string>();
		for (const point of spread(whole.own.calls())) {
			let refused = '';
			const without = await run({
				refuseAt: (call, owner) => {
					if (call === point) refused = owner;
					return call === point;
				},
			});
			leavesNothing(without);
			// Without room for what the GPU traced the host traces it, and the stand-in's light is not physical.
			if (without.field && refused !== 'g4-resident-field')
				expect(without.field, refused).toEqual(whole.field);
			else if (!without.field) expect(without.ends.at(-1), refused).toMatch(/withheld/);
			ends.add(without.ends.join());
		}
		expect(ends.size).toBeGreaterThan(1);
	}, 240_000);
});
