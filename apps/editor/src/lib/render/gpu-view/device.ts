/**
 * WS8 · the GPU as the optical scene worker uses it.
 *
 * The worker holds the world that a view reads, so it has a device of its own and nothing large
 * crosses to the page. The few calls it makes are spelled out here; the DOM library of this
 * TypeScript has none.
 */
export type GpuBuffer = {
	readonly size: number;
	readonly label?: string;
	destroy(): void;
	mapAsync(mode: number, offset: number, size: number): Promise<void>;
	getMappedRange(offset: number, size: number): ArrayBuffer;
	unmap(): void;
};
export type GpuTexture = {
	readonly size: readonly [number, number];
	readonly format: string;
	createView(): unknown;
	destroy(): void;
};
export type ResidentPassTextures = {
	readonly color: GpuTexture;
	readonly albedo: GpuTexture;
	readonly normal: GpuTexture;
	readonly display: GpuTexture;
};
/**
 * Textures of a pass, for someone who reads them on the Canvas. Whoever made them may drop them at any
 * time; what is lent is neither written nor destroyed until `release`, and until the GPU is done with
 * the work before it.
 */
export type ResidentPassLoan = Partial<ResidentPassTextures> & { release(): void };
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
	/** How long in all, in milliseconds, work had to wait here while the GPU was free for it. */
	readonly heldMs?: () => number;
	/** True when this handle relays to a Canvas `serveDevice` (already serialized under I1). */
	readonly relayed?: true;
	readonly limits: {
		readonly maxBufferSize: number;
		readonly maxStorageBufferBindingSize: number;
		readonly maxComputeWorkgroupsPerDimension: number;
	};
	readonly lost: Promise<unknown>;
	/**
	 * On a relayed device, settles only once the upstream service has confirmed retirement
	 * or actual physical device loss and destroyed all resources made through this relay.
	 */
	readonly freed?: Promise<void>;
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
	createBuffer(descriptor: { size: number; usage: number; label?: string }): GpuBuffer;
	createTexture?(descriptor: {
		size: readonly [number, number];
		format: string;
		usage: number;
	}): GpuTexture;
	createShaderModule(descriptor: { code: string }): unknown;
	createBindGroupLayout(descriptor: object): unknown;
	createPipelineLayout(descriptor: object): unknown;
	createComputePipelineAsync(descriptor: object): Promise<GpuPipeline>;
	createBindGroup(descriptor: object): unknown;
	/** Exports Canvas-resident pass textures by handle key so display denoiser/overlay read them directly without readback. */
	exportResidentPass?(key: string, textures: ResidentPassTextures): void;
	dropResidentPass?(key: string): void;
	/**
	 * Takes the textures of an exported pass back to write them again: `false`, and no change, while a
	 * reader has one on loan. Otherwise nobody can borrow them by this key any more.
	 */
	reclaimResidentPass?(key: string, textures: ResidentPassTextures): Promise<boolean>;
	/** Releases a non-buffer handle (e.g. a transient bind group) on a relayed device. */
	releaseObject?(object: unknown): void;
	/** On a relayed device: names the buffers whose bytes go along should its World leave this Canvas. */
	takeAlong?(buffers: readonly GpuBuffer[]): void;
	/** After such a device was lost: the bytes of a buffer that went along, or `null`. */
	takenAlong?(buffer: GpuBuffer): Promise<ArrayBuffer | null>;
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

/** `GPUBufferUsage`, `GPUMapMode`, `GPUTextureUsage` and `GPUShaderStage`, as numbers. */
export const USAGE = { read: 0x01, from: 0x04, to: 0x08, uniform: 0x40, storage: 0x80 } as const;
export const TEXTURE_USAGE = {
	copySrc: 0x01,
	copyDst: 0x02,
	sampled: 0x04,
	storage: 0x08,
} as const;
export const MAP_READ = 0x01;
export const COMPUTE = 0x4;

/** Releases a transient non-buffer GPU handle (such as a bind group or layout) when relayed. */
export function releaseGpuObject(device: GpuDevice, object: unknown): void {
	if (object != null) device.releaseObject?.(object);
}

/** What a device that was given up with its Canvas answers to all that is still asked of it. */
export const LEFT = 'left';
const leftDevices = new WeakSet<GpuDevice>();
/** Whether a device was given up: what it did not make then says nothing of memory. */
export const wasLeft = (device: GpuDevice): boolean => leftDevices.has(device);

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
		(error) => {
			if ((error as Error | null)?.message === LEFT) leftDevices.add(device);
			return false;
		},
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
