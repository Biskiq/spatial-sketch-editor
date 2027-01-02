/** WS6 · the job that extends a base can stop it, whatever became of the job that traced the base. */
import { describe, expect, it } from 'vitest';
import { open } from './continuation-fixture';

const resident = { stays: true, solves: true } as const;
const done = async (run: Awaited<ReturnType<typeof open>>) => {
	run.continuation.release('disposed');
	await run.continuation.drain?.();
};

describe('WS6 extension of a base', () => {
	it('takes the whole plan where nothing stops it', async () => {
		const run = await open(resident, undefined, 'base');
		expect(run.adopted).toBe(true);
		expect((await run.base()).status).toBe('published');
		expect(await run.extend(() => false)).toBeNull();
		await done(run);
	}, 60_000);

	it('does not admit the plan of a job that was stopped', async () => {
		const run = await open(resident, undefined, 'base');
		expect((await run.base()).status).toBe('published');
		const asked = run.gpu.asked.length;
		expect(await run.extend(() => true)).toMatchObject({ status: 'cancelled' });
		await done(run);
		expect(run.gpu.asked).toHaveLength(asked);
	}, 60_000);

	it('stops tracing what it appends once its job is stopped', async () => {
		let over = false;
		let appended = 0;
		const run = await open(
			{
				...resident,
				onAsk: ({ firstOrdinal }) => {
					if (firstOrdinal === 0) return;
					appended++;
					over = true;
				},
			},
			undefined,
			'base',
		);
		expect((await run.base()).status).toBe('published');
		const kept = run.gpu.state.kept;
		await run.extend(() => over);
		await run.continuation.drain?.();
		expect(appended).toBe(1);
		// The light of the stopped trace was never kept.
		expect(run.gpu.state.kept).toBe(kept);
		await done(run);
		expect(run.gpu.state.kept).toBe(0);
	}, 60_000);
});
