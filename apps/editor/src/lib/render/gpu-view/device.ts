/**
 * WS8 · the GPU as the optical scene worker uses it.
 *
 * The worker holds the world that a view reads, so it has a device of its own and nothing large
 * crosses to the page. The few calls it makes are spelled out here; the DOM library of this
 * TypeScript has none.
 */
export type GpuBuffer = {
	readonly size: number;
	destroy(): void;
	mapAsync(mode: number, offset: number, size: number): Promise<void>;
	getMappedRange(offset: number, size: number): ArrayBuffer;
	unmap(): void;
};
export type GpuPipeline = { getBindGroupLayout(index: number): unknown };
type GpuPass = {
	setPipeline(pipeline: GpuPipeline): void;
	setBindGroup(index: number, group: unknown, offsets?: number[]): void;
	dispatchWorkgroups(x: number, y?: number): void;
	end(): void;
};
export type GpuEncoder = {
	beginComputePass(): GpuPass;
	clearBuffer(buffer: GpuBuffer, offset: number, size: number): void;
	copyBufferToBuffer(from: GpuBuffer, at: number, to: GpuBuffer, start: number, size: number): void;
	finish(): unknown;
};
export type GpuDevice = {
	/** What one submission should take here, in milliseconds, when it is not the usual. */
	readonly submissionMs?: number;
	readonly limits: {
		readonly maxBufferSize: number;
		readonly maxStorageBufferBindingSize: number;
		readonly maxComputeWorkgroupsPerDimension: number;
	};
	readonly lost: Promise<unknown>;
	readonly queue: {
		writeBuffer(
			buffer: GpuBuffer,
			at: number,
			data: ArrayBuffer | ArrayBufferView,
			from?: number,
			size?: number,
		): void;
		submit(commands: unknown[]): void;
		onSubmittedWorkDone(): Promise<void>;
	};
	createBuffer(descriptor: { size: number; usage: number }): GpuBuffer;
	createShaderModule(descriptor: { code: string }): unknown;
	createBindGroupLayout(descriptor: object): unknown;
	createPipelineLayout(descriptor: object): unknown;
	createComputePipelineAsync(descriptor: object): Promise<GpuPipeline>;
	createBindGroup(descriptor: object): unknown;
	createCommandEncoder(): GpuEncoder;
	pushErrorScope(filter: 'out-of-memory' | 'validation'): void;
	popErrorScope(): Promise<unknown>;
	addEventListener(
		type: 'uncapturederror',
		listener: (event: { readonly error: { readonly message: string } }) => void,
	): void;
	destroy(): void;
};
type Gpu = {
	requestAdapter(options: object): Promise<{
		readonly limits: Record<string, number>;
		requestDevice(descriptor: object): Promise<GpuDevice>;
	} | null>;
};

/** `GPUBufferUsage`, `GPUMapMode` and `GPUShaderStage`, as numbers. */
export const USAGE = { read: 0x01, from: 0x04, to: 0x08, uniform: 0x40, storage: 0x80 } as const;
export const MAP_READ = 0x01;
export const COMPUTE = 0x4;

/**
 * Whether the device had room for what `make` creates. A buffer without memory does not throw: all
 * work with it is skipped, and what is read back are zeros.
 */
export async function hasRoom(device: GpuDevice, make: () => void): Promise<boolean> {
	device.pushErrorScope('validation');
	device.pushErrorScope('out-of-memory');
	let errors: Promise<unknown[]>;
	try {
		make();
	} finally {
		errors = Promise.all([device.popErrorScope(), device.popErrorScope()]);
		errors.catch(() => {});
	}
	return errors.then(
		(found) => found.every((error) => !error),
		() => false,
	);
}

/** A device with as large buffers as there are, or `null` without WebGPU. */
export async function openDevice(): Promise<GpuDevice | null> {
	const gpu = (globalThis.navigator as { gpu?: Gpu } | undefined)?.gpu;
	const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
	if (!adapter) return null;
	const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
	return adapter.requestDevice({ requiredLimits: { maxBufferSize, maxStorageBufferBindingSize } });
}
