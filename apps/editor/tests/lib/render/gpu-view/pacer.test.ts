import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPacer, type Pace } from '$lib/render/gpu-view/batches';
import type { GpuDevice } from '$lib/render/gpu-view/device';

const FRAME = 1000 / 60;

/** A device that works for `msOf` a unit, and says so at once or `frames` late. */
function deviceOf(msOf: number, frames: number) {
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
				const told = frames ? (Math.ceil(free / FRAME) + frames) * FRAME : free;
				return new Promise<void>((resolve) => setTimeout(resolve, told - performance.now()));
			},
		},
	} as unknown as GpuDevice;
	return { device, longest };
}
async function paced(msOf: number, frames: number, start: number, pieces = 60) {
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
		expect(await paced(0.001, 1, 256)).toBeGreaterThan(8);
	});
	it('shrink when they hold the page up', async () => {
		expect(await paced(0.05, 1, 16384)).toBeLessThan(3 * FRAME);
	});
	it('keep their size while the page is slow to draw', async () => {
		for (const start of [256, 16384]) {
			const ms = await paced(0.001, 5, start);
			expect(ms).toBeGreaterThan(6);
			expect(ms).toBeLessThan(4 * FRAME);
		}
	});
	it('shrink when they are the reason that the page is slow', async () => {
		expect(await paced(0.05, 5, 16384)).toBeLessThan(4 * FRAME);
	});
	it('keep their size while a hand on the page holds them back', async () => {
		let held = 0;
		const { device } = deviceOf(0.001, 0);
		const answered = device.queue.onSubmittedWorkDone.bind(device.queue);
		const waits = {
			...device,
			heldMs: () => held,
			queue: {
				...device.queue,
				onSubmittedWorkDone: () =>
					answered().then(async () => {
						await new Promise((resolve) => setTimeout(resolve, 150));
						held += 150;
					}),
			},
		} as GpuDevice;
		const pace: Pace = { units: 8192 };
		const pacer = createPacer(waits, pace, () => {});
		const all = (async () => {
			for (let i = 0; i < 20; i++) await pacer.submit([Math.round(pace.units)], Math.round(pace.units));
		})();
		await vi.runAllTimersAsync();
		await all;
		expect(pace.units).toBeGreaterThan(4096);
	});
	it('take about their time where nothing waits for a frame', async () => {
		const ms = await paced(0.001, 0, 256);
		expect(ms).toBeGreaterThan(4);
		expect(ms).toBeLessThan(20);
	});
});
