import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPacer, type Pace } from '$lib/render/gpu-view/batches';
import type { GpuDevice } from '$lib/render/gpu-view/device';

const FRAME = 1000 / 60;

/** A device that works for `msOf` a unit, and says so at once or a frame late. */
function deviceOf(msOf: number, frames: boolean) {
	let free = 0;
	let units = 0;
	const longest = { ms: 0 };
	const device = {
		...(frames ? { submissionMs: 12 } : {}),
		queue: {
			submit: ([own]: number[]) => void (units = own!),
			onSubmittedWorkDone: () => {
				const ms = units * msOf;
				longest.ms = ms;
				free = Math.max(free, performance.now()) + ms;
				const told = frames ? (Math.ceil(free / FRAME) + 1) * FRAME : free;
				return new Promise<void>((resolve) => setTimeout(resolve, told - performance.now()));
			},
		},
	} as unknown as GpuDevice;
	return { device, longest };
}
async function paced(msOf: number, frames: boolean, start: number, pieces = 60) {
	const { device, longest } = deviceOf(msOf, frames);
	const pace: Pace = { units: start };
	const pacer = createPacer(device, pace, () => {});
	const all = (async () => {
		for (let i = 0; i < pieces; i++) await pacer.submit(Math.round(pace.units), Math.round(pace.units));
	})();
	await vi.runAllTimersAsync();
	await all;
	return longest.ms;
}

describe('pieces of GPU work', () => {
	beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] }));
	afterEach(() => void vi.useRealTimers());

	it('grow from the smallest although the Canvas tells of them once a frame', async () => {
		expect(await paced(0.001, true, 256)).toBeGreaterThan(8);
	});
	it('shrink when they hold the page up', async () => {
		expect(await paced(0.05, true, 16384)).toBeLessThan(3 * FRAME);
	});
	it('take about their time where nothing waits for a frame', async () => {
		const ms = await paced(0.001, false, 256);
		expect(ms).toBeGreaterThan(4);
		expect(ms).toBeLessThan(20);
	});
});
