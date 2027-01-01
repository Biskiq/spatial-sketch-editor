/** WS6 · the paths of the next look, traced while this one is reconstructed. */
import { describe, expect, it } from 'vitest';
import { fieldOf, open, solve } from './continuation-fixture';

describe('the next look, traced ahead', () => {
	it('is the light of a look traced in its turn, whether it came or was refused', async () => {
		const served = await solve({});
		// Every root once: the first look, and what only the second one adds.
		const later = served.gpu.asked.filter(({ firstOrdinal }) => firstOrdinal > 0);
		expect(later.length).toBeGreaterThan(0);
		expect(new Set(served.gpu.asked.map((own) => JSON.stringify(own))).size).toBe(served.gpu.asked.length);
		expect(served.askedByFirst).toBeGreaterThan(served.gpu.asked.length - later.length);
		expect(served.first).not.toEqual(served.final);
		const seen = new Set<string>();
		const refused = await solve({
			answer: ({ sourceId, firstOrdinal }) => {
				const key = `${sourceId}|${firstOrdinal}`;
				if (firstOrdinal === 0 || seen.has(key)) return 'light';
				seen.add(key);
				return 'nothing';
			},
		});
		expect(refused.gpu.asked.length).toBeGreaterThan(served.gpu.asked.length);
		expect(refused.first).toEqual(served.first);
		expect(refused.final).toEqual(served.final);
		// The session has one set of buffers.
		for (const { gpu, capacity } of [served, refused]) {
			expect(gpu.state).toMatchObject({ ended: 1, tracing: 0, together: 1, kept: 0 });
			expect(capacity.stats().used.cpu).toBe(0);
		}
	}, 120_000);

	it('lets everything go when the solve ends while it runs', async () => {
		let over = false;
		const run = await open({ onAsk: ({ firstOrdinal }) => void (over ||= firstOrdinal > 0) }, () => over);
		const outcome = await run.first();
		expect(over).toBe(true);
		expect(outcome.status).toBe('cancelled');
		run.continuation.release('disposed');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(run.gpu.state).toMatchObject({ ended: 1, tracing: 0 });
		expect(run.gpu.asked.filter(({ firstOrdinal }) => firstOrdinal > 0)).toHaveLength(1);
		expect(run.capacity.stats().used.cpu).toBe(0);
	}, 60_000);

	it('tells of a fault once that look is asked for, and not the one before', async () => {
		const run = await open({ answer: ({ firstOrdinal }) => (firstOrdinal > 0 ? 'fault' : 'light') });
		expect((await run.first()).status).toBe('published');
		const outcome = await run.final().catch((error: Error) => ({ status: 'threw', reason: error.message }));
		expect(outcome.status).not.toBe('published');
		run.continuation.release('disposed');
		expect(run.capacity.stats().used.cpu).toBe(0);
	}, 60_000);
});

describe('the roots that lit each goal', () => {
	const unproven = (outcome: Awaited<ReturnType<Awaited<ReturnType<typeof open>>['final']>>) =>
		JSON.stringify('report' in outcome ? outcome.report.labels : []).includes('scored-roots-capacity-refused');

	it('are charged while they are counted, and given back with the solve', async () => {
		const run = await open({ stays: true });
		await run.first();
		const final = await run.final();
		expect(unproven(final)).toBe(false);
		expect([...run.charged]).toEqual(expect.arrayContaining(['g4-scored-table', 'g4-scored-roots']));
		run.continuation.release('disposed');
		expect(run.capacity.stats().used.cpu).toBe(0);
	}, 60_000);

	it.each([/g4-scored-table/, /g4-scored-roots/])(
		'are not counted without room (%s): the light is the same, and says so',
		async (refuse) => {
			const [full, short] = [await open({ stays: true }), await open({ stays: true, refuse })];
			await full.first();
			await short.first();
			const [own, other] = [await full.final(), await short.final()];
			expect(fieldOf(other)).toEqual(fieldOf(own));
			expect(unproven(other)).toBe(true);
			for (const run of [full, short]) {
				run.continuation.release('disposed');
				expect(run.capacity.stats().used.cpu).toBe(0);
			}
		},
		60_000,
	);
});

describe('the first look, begun before the plan is made', () => {
	it('is the light of a look begun after it, and no root is traced twice', async () => {
		const [after, before] = [await solve({ stays: true }), await solve({ stays: true }, 'fits')];
		expect(before.adopted).toBe(true);
		expect(before.gpu.asked).toEqual(after.gpu.asked);
		expect(before.first).toEqual(after.first);
		expect(before.final).toEqual(after.final);
		expect(before.gpu.state).toMatchObject({ ended: 1, tracing: 0, together: 1, kept: 0 });
		expect(before.capacity.stats().used.cpu).toBe(0);
		// Roots traced under the plan are counted by goal, also where a look was traced without one.
		const planned = after.gpu.asked.filter(({ firstOrdinal }) => firstOrdinal > 0).length;
		expect(planned).toBeGreaterThan(0);
		expect(before.gpu.state.counted).toHaveLength(planned);
	}, 120_000);

	it('makes way for a new solve when the plan aims otherwise', async () => {
		const [after, before] = [await solve({ stays: true }), await solve({ stays: true }, 'other-aims')];
		expect(before.adopted).toBe(false);
		expect(before.first).toEqual(after.first);
		expect(before.final).toEqual(after.final);
		expect(before.gpu.state).toMatchObject({ ended: 2, tracing: 0, kept: 0 });
		expect(before.capacity.stats().used.cpu).toBe(0);
	}, 120_000);
});
