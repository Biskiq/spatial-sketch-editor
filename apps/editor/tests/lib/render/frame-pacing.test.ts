import { describe, expect, it } from 'vitest';
import { createFramePacer } from '$lib/render/frame-pacing';

function rig(options: { readonly draws?: boolean; readonly ahead?: number; readonly gpu?: boolean } = {}) {
	const waiting: { land(): void; fail(): void }[] = [];
	const ticks: number[] = [];
	let drawn = 0;
	let clock = 0;
	const pacer = createFramePacer({
		drawn: () => drawn,
		done: () =>
			options.gpu === false
				? null
				: new Promise<void>((resolve, reject) =>
						waiting.push({ land: resolve, fail: () => reject(new Error('lost')) }),
					),
		ahead: options.ahead,
		now: () => clock,
	});
	const loop = pacer.pace((time) => {
		ticks.push(time);
		if (options.draws !== false) drawn += 1;
	})!;
	return { waiting, ticks, pacer, loop, pass: (ms: number) => void (clock += ms) };
}
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('frame pacing', () => {
	it('lets no more frames queue up than it may be ahead, and draws again once one is done', async () => {
		const { waiting, ticks, pacer, loop, pass } = rig();
		for (const time of [1, 2, 3, 4]) loop(time);
		expect(ticks).toEqual([1, 2]);
		expect(pacer.stats()).toEqual({ ahead: 2, waited: 2, oldestMs: 0 });
		pass(10);
		waiting[0]!.land();
		await turn();
		loop(5);
		loop(6);
		// The view is that of the tick that draws, not of the ones left out.
		expect(ticks).toEqual([1, 2, 5]);
	});

	it('makes up for a tick that only missed the news that a frame was done', async () => {
		const { waiting, ticks, loop, pass } = rig();
		for (const time of [1, 2, 3]) loop(time);
		pass(2);
		for (const { land } of waiting) land();
		await turn();
		// Once, however many were done.
		expect(ticks).toEqual([1, 2, 3]);
	});

	it('makes up for none of a loop that was stopped', async () => {
		const { waiting, ticks, pacer, loop } = rig();
		for (const time of [1, 2, 3]) loop(time);
		pacer.pace(null);
		waiting[0]!.land();
		await turn();
		expect(ticks).toEqual([1, 2]);
	});

	it('does not count a tick that draws nothing', () => {
		const { ticks, loop, waiting } = rig({ draws: false });
		for (const time of [1, 2, 3, 4]) loop(time);
		expect(ticks).toEqual([1, 2, 3, 4]);
		expect(waiting).toHaveLength(0);
	});

	it('leaves nothing out where the GPU cannot tell when it is done', () => {
		const { ticks, loop } = rig({ gpu: false });
		for (const time of [1, 2, 3, 4]) loop(time);
		expect(ticks).toEqual([1, 2, 3, 4]);
	});

	it('goes on after a frame that failed', async () => {
		const { waiting, ticks, loop } = rig({ ahead: 1 });
		loop(1);
		waiting[0]!.fail();
		await turn();
		loop(2);
		loop(3);
		expect(ticks).toEqual([1, 2]);
	});

	it('counts a frame as under way for as long as the GPU has not finished it', async () => {
		const { waiting, ticks, pacer, loop, pass } = rig();
		for (const time of [1, 2]) loop(time);
		for (let i = 0; i < 5; i++) {
			pass(1001);
			loop(10 + i);
		}
		expect(ticks).toEqual([1, 2]);
		expect(waiting).toHaveLength(2);
		expect(pacer.stats()).toEqual({ ahead: 2, waited: 5, oldestMs: 5005 });
		pass(10);
		waiting[0]!.land();
		await turn();
		loop(20);
		expect(ticks.at(-1)).toBe(20);
		expect(waiting).toHaveLength(3);
	});
});
