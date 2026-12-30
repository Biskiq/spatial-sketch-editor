import type { GpuDevice } from '$lib/render/gpu-view/device';

/** A device that writes down what it was told; a buffer holds what was written to it. */
export function fakeDevice() {
	const log: string[] = [];
	let names = 0;
	let scopeError: { message: string } | null = null;
	let lose!: (info: { reason: string }) => void;
	const lost = new Promise<{ reason: string }>((resolve) => (lose = resolve));
	const alive = new Set<string>();
	const listeners: ((event: { error: { message: string } }) => void)[] = [];
	const named = (kind: string) => ({ name: `${kind}${++names}` });
	const nameOf = (object: unknown) => (object as { name: string }).name;
	const device = {
		limits: {
			maxBufferSize: 1024,
			maxStorageBufferBindingSize: 512,
			maxComputeWorkgroupsPerDimension: 64,
		},
		lost,
		queue: {
			writeBuffer(buffer: { bytes: Uint8Array }, at: number, data: ArrayBuffer) {
				buffer.bytes.set(new Uint8Array(data), at);
				log.push(`write ${nameOf(buffer)} ${at}+${data.byteLength}`);
			},
			submit(commands: { steps: string[] }[]) {
				log.push(`submit ${commands.map(({ steps }) => steps.join(' ')).join('|')}`);
			},
			onSubmittedWorkDone: async () => void log.push('settled'),
		},
		createBuffer({ size }: { size: number }) {
			const own = named('buffer');
			alive.add(own.name);
			const bytes = new Uint8Array(size);
			return {
				...own,
				size,
				bytes,
				mapAsync: async () => {},
				getMappedRange: (offset: number, count: number) =>
					bytes.buffer.slice(offset, offset + count),
				unmap() {},
				destroy: () => void alive.delete(own.name),
			};
		},
		createTexture({ size, format }: { size: readonly [number, number]; format: string }) {
			const own = named('texture');
			alive.add(own.name);
			return {
				...own,
				size,
				format,
				createView: () => named('view'),
				destroy: () => void alive.delete(own.name),
			};
		},
		createShaderModule: () => named('module'),
		createBindGroupLayout: () => named('layout'),
		createPipelineLayout: ({ bindGroupLayouts }: { bindGroupLayouts: unknown[] }) => {
			log.push(`pipeline-layout ${bindGroupLayouts.map(nameOf)}`);
			return named('pipelineLayout');
		},
		createBindGroup: ({ entries }: { entries: { resource: { buffer?: unknown; name?: string } }[] }) => {
			log.push(
				`group ${entries.map(({ resource }) => nameOf(resource.buffer ?? resource))}`,
			);
			return named('group');
		},
		createComputePipelineAsync: async ({ compute }: { compute: { entryPoint: string } }) => {
			if (compute.entryPoint === 'bad') throw new Error('does not compile');
			return { ...named('pipeline'), getBindGroupLayout: (i: number) => named(`own${i}-`) };
		},
		createCommandEncoder() {
			const steps: string[] = [];
			return {
				beginComputePass: () => ({
					setPipeline: (p: unknown) => void steps.push(nameOf(p)),
					setBindGroup: (i: number, g: unknown, offsets: number[]) =>
						void steps.push(`${i}:${nameOf(g)}@${offsets}`),
					dispatchWorkgroups: (x: number, y: number) => void steps.push(`${x}x${y}`),
					end: () => void steps.push('end'),
				}),
				clearBuffer: (b: unknown, at: number, size: number) =>
					void steps.push(`clear ${nameOf(b)} ${at}+${size}`),
				copyBufferToBuffer: (a: unknown, at: number, b: unknown, to: number, size: number) =>
					void steps.push(`copy ${nameOf(a)}@${at} ${nameOf(b)}@${to} ${size}`),
				finish: () => ({ steps }),
			};
		},
		pushErrorScope() {},
		popErrorScope: async () => {
			const found = scopeError;
			scopeError = null;
			return found;
		},
		addEventListener: (_: string, tell: (event: { error: { message: string } }) => void) =>
			void listeners.push(tell),
		destroy: () => void log.push('destroyed'),
	};
	return {
		device: device as unknown as GpuDevice,
		log,
		alive,
		lose,
		failNext: (message: string) => (scopeError = { message }),
		/** An error that no scope caught. */
		fault: (message: string) => {
			for (const tell of listeners) tell({ error: { message } });
		},
	};
}
