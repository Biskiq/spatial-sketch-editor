import { expect, it } from 'vitest';
import { letGo } from '$lib/render/gpu-view/let-go';
import type { GpuDevice } from '$lib/render/gpu-view/device';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

it.each([
	[false, 30],
	[true, 0],
])('keeps the charge until the GPU is done; what this side held goes at once if asked: %s', async (hostGone, cpu) => {
	let done!: () => void;
	const device = {
		lost: new Promise(() => {}),
		queue: { onSubmittedWorkDone: () => new Promise<void>((resolve) => (done = resolve)) },
	} as unknown as GpuDevice;
	const capacity = createOpticalCapacity({ gpu: 100, cpu: 100 });
	const lease = capacity.reserve('own', { gpu: 20, cpu: 30 }, 'job-scratch')!;
	const gone = letGo(device, { leases: [lease], hostGone });
	expect(capacity.held()).toEqual({ gpu: 20, cpu });
	done();
	await gone;
	expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
});
