import type { GpuDevice } from '$lib/render/gpu-view/device';

/** Makes the `at`th call of one of a device's makers or writers from here on throw. */
export function throwsAt(device: GpuDevice, what: 'createBuffer' | 'writeBuffer', at: number): void {
	const holder = (what === 'createBuffer' ? device : device.queue) as unknown as Record<
		string,
		(...args: unknown[]) => unknown
	>;
	const real = holder[what]!.bind(holder);
	let calls = 0;
	holder[what] = (...args) => {
		if (++calls === at) throw new Error(`${what} failed`);
		return real(...args);
	};
}
