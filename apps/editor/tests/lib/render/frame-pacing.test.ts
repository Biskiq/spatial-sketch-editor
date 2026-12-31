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
	});
	return { waiting, ticks, pacer, loop, pass: (ms: number) => void (clock += ms) };
}
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('frame pacing', () => {
	it('lets no more frames queue up than it may be ahead, and draws again once one is done', async () => {
		const { waiting, ticks, pacer, loop } = rig();
		for (const time of [1, 2, 3, 4]) loop(time);
		expect(ticks).toEqual([1, 2]);
		expect(pacer.stats()).toEqual({ ahead: 2, waited: 2 });
		waiting[0]!.land();
		await turn();
		loop(5);
		loop(6);
		// The view is that of the tick that draws, not of the ones left out.
		expect(ticks).toEqual([1, 2, 5]);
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

	it('goes on after a frame that failed or was never heard of again', async () => {
		const { waiting, ticks, loop, pass } = rig({ ahead: 1 });
		loop(1);
		waiting[0]!.fail();
		await turn();
		loop(2);
		loop(3);
		expect(ticks).toEqual([1, 2]);
		pass(1001);
		loop(4);
		expect(ticks).toEqual([1, 2, 4]);
	});
});
