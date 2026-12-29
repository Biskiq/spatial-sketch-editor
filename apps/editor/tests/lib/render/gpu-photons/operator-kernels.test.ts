import { describe, expect, it } from 'vitest';
import type { GpuDevice } from '$lib/render/gpu-view/device';
import { createFaults } from '$lib/render/gpu-view/faults';
import { keepOperatorKernels } from '$lib/render/gpu-photons/resident-operator';

/** A device that does nothing, whose objects say whose they are. */
function fakeDevice(name: string) {
	let lose!: (info: { reason: string }) => void;
	const lost = new Promise<{ reason: string }>((resolve) => (lose = resolve));
	const of = () => ({ of: name });
	const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
	const device = {
		lost,
		limits: { maxComputeWorkgroupsPerDimension: 65535 },
		createShaderModule: of,
		createBindGroupLayout: of,
		createPipelineLayout: of,
		createBindGroup: of,
		createComputePipelineAsync: async () => of(),
		createBuffer: ({ size }: { size: number }) => ({ destroy() {}, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(size) }),
		createCommandEncoder: () => ({ beginComputePass: () => pass, copyBufferToBuffer() {}, finish: of }),
		queue: { writeBuffer() {}, submit() {} },
	};
	return { device: device as unknown as GpuDevice, lose: () => lose({ reason: 'left' }) };
}

describe('kernels of the diffuse exchange', () => {
	it('are built again when the view, and with it the device, has changed', async () => {
		const [stage, preview] = [fakeDevice('stage'), fakeDevice('preview')];
		let now = stage;
		const kept = keepOperatorKernels(createFaults(), async () => now.device);
		const first = await kept.get();
		expect(first!.doubtLinks.layout).toEqual({ of: 'stage' });
		expect(await kept.get()).toBe(first);
		now = preview;
		stage.lose();
		await Promise.resolve();
		const second = await kept.get();
		expect(second!.doubtLinks).toEqual({ pipeline: { of: 'preview' }, layout: { of: 'preview' } });
	});
});
