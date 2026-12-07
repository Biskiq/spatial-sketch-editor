import { describe, expect, it, vi } from 'vitest';
import { createGpuRetirement } from '$lib/render/resources/reflection-retirement';

describe('LF3 queue-ordered retirement', () => {
	it('holds every retired target until submitted work completes, without a timer', async () => {
		const pending = Promise.withResolvers<void>();
		const onSubmittedWorkDone = vi.fn(() => pending.promise);
		const renderer = {
			backend: { device: { queue: { onSubmittedWorkDone } } },
		} as never;
		const retirement = createGpuRetirement(renderer);
		const released: string[] = [];
		retirement.retire(() => released.push('cube'));
		retirement.retire(() => released.push('pmrem'));
		await Promise.resolve();
		expect(released).toEqual([]);
		expect(retirement.pending()).toBe(2);
		expect(onSubmittedWorkDone).toHaveBeenCalledTimes(1);

		pending.resolve();
		await vi.waitFor(() => expect(released).toEqual(['cube', 'pmrem']));
		expect(retirement.pending()).toBe(0);
	});
});
