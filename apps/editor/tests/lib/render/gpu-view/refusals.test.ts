/** WS8 · what the GPU view leaves to the CPU: things it cannot draw, and a device that fails. */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, MeshStandardMaterial } from 'three';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { GpuDevice } from '$lib/render/gpu-view/device';
import { materialRefusal } from '$lib/render/gpu-view/material-pack';
import { createGpuView } from '$lib/render/gpu-view/tile-gpu';
import { SUM_ROWS } from '$lib/render/gpu-view/wgsl/sums';
import type { OpticalMaterial, SurfaceShading } from '$lib/render/optics/types';
import type { TileBlock } from '$lib/render/transport/tile-block';
import { context, world } from '../transport/fixtures';

const paint: SurfaceShading = {
	rho: [0.5, 0.5, 0.5],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.5,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};
const WIDTH = 160;
const HEIGHT = 120;
const PIXELS = WIDTH * HEIGHT;
const UNIT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe('materials the GPU view cannot draw', () => {
	const refusal = (shading: SurfaceShading | null, kind = 'opaque') =>
		materialRefusal(
			[{ id: 'm', surface: { kind } } as unknown as OpticalMaterial],
			new Map(shading ? [['m', shading]] : []),
		);

	it('draws plain paint, metal and glass', () => {
		expect(refusal(paint)).toBeNull();
		expect(refusal({ ...paint, rho: [0, 0, 0], metalness: 1, f0: [0.9, 0.8, 0.7] })).toBeNull();
		expect(refusal(null, 'dielectric')).toBeNull();
	});

	it.each([
		['a wet film', { ...paint, wetFilm: { coverage: 1 } }, 'wet-material'],
		['a response without a family', { ...paint, metalness: 1 }, 'unsupported-response-family'],
		['a sheen', { ...paint, rho: [0, 0, 0], sheen: [1, 1, 1], sheenRoughness: 0.4 }, 'layered-material'],
		['a surface without shading', null, 'unshaded-material'],
	] as const)('refuses %s', (_, shading, reason) => {
		expect(refusal(shading as SurfaceShading | null)).toBe(reason);
	});
});

type Fault = {
	/** Buffers from this one on get no memory. */
	readonly noRoomFrom?: number;
	/** Whether kernels count their samples; without it they do nothing at all. */
	readonly works?: boolean;
	/** Called at each submission. */
	readonly onSubmit?: (n: number, device: { lose(): void; error(): void }) => void;
	readonly mappedRangeThrows?: boolean;
};

/** A device whose kernels only count: enough to see where every sample goes. */
function deviceWith(fault: Fault) {
	let lose = () => {};
	let gone = false;
	let made = 0;
	let submitted = 0;
	let errors = 0;
	const alive = new Set<object>();
	const listeners: ((event: { error: { message: string } }) => void)[] = [];
	const controls = {
		lose: () => {
			gone = true;
			lose();
		},
		error: () => {
			for (const listener of listeners) listener({ error: { message: 'test' } });
		},
	};
	const refuseWhenGone = () => (gone ? Promise.reject(new Error('lost')) : Promise.resolve());
	const encoder = () => {
		let bound: { sums: { data: ArrayBuffer }; list: { data: ArrayBuffer } } | null = null;
		const work: (() => void)[] = [];
		return {
			beginComputePass: () => ({
				setPipeline() {},
				setBindGroup: (_: number, group: { entries: { resource: { buffer: never } }[] }) => {
					const at = (i: number) => group.entries[i]?.resource.buffer as never;
					bound = { list: at(6), sums: at(7) };
				},
				dispatchWorkgroups: (groups: number) => {
					const { sums } = bound!;
					if (fault.works && sums)
						work.push(() => {
							const rows = new Float32Array(sums.data);
							for (let i = 0; i < groups * 64; i++) rows[i * SUM_ROWS * 4 + 3]! += 1;
						});
				},
				end() {},
			}),
			clearBuffer: (buffer: { data: ArrayBuffer }) =>
				work.push(() => new Uint8Array(buffer.data).fill(0)),
			copyBufferToBuffer: (from: { data: ArrayBuffer }, a: number, to: { data: ArrayBuffer }, b: number, size: number) =>
				work.push(() => new Uint8Array(to.data, b, size).set(new Uint8Array(from.data, a, size))),
			finish: () => work,
		};
	};
	const device = {
		limits: {
			maxBufferSize: 2 ** 30,
			maxStorageBufferBindingSize: 2 ** 30,
			maxComputeWorkgroupsPerDimension: 65_535,
		},
		lost: new Promise<void>((resolve) => (lose = resolve)),
		queue: {
			writeBuffer() {},
			submit(commands: (() => void)[][]) {
				submitted++;
				if (!gone) for (const command of commands) for (const step of command) step();
				fault.onSubmit?.(submitted, controls);
			},
			onSubmittedWorkDone: refuseWhenGone,
		},
		createBuffer: ({ size }: { size: number }) => {
			if (fault.noRoomFrom !== undefined && made >= fault.noRoomFrom) errors++;
			made++;
			const buffer = {
				size,
				data: new ArrayBuffer(size),
				destroy: () => alive.delete(buffer),
				mapAsync: refuseWhenGone,
				getMappedRange(from: number, length: number) {
					if (fault.mappedRangeThrows || !alive.has(buffer)) throw new Error('not mapped');
					return buffer.data.slice(from, from + length);
				},
				unmap() {},
			};
			alive.add(buffer);
			return buffer;
		},
		createShaderModule: () => ({}),
		createBindGroupLayout: () => ({}),
		createPipelineLayout: () => ({}),
		createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
		createBindGroup: (group: object) => group,
		createCommandEncoder: encoder,
		pushErrorScope() {},
		popErrorScope: async () => (errors ? { message: 'out of memory' } : null),
		addEventListener: (_: string, listener: (typeof listeners)[number]) => listeners.push(listener),
		destroy() {},
	};
	return { device: device as unknown as GpuDevice, alive };
}

async function open(fault: Fault, stack: readonly { path: string }[] = []) {
	const { scene } = await world([
		{ geometry: new BoxGeometry(1, 1, 1), material: new MeshStandardMaterial(), at: [0, 0, -3] },
	]);
	const shading = new Map(
		[...scene.occurrences.values()].flatMap(({ materials }) =>
			materials.flatMap((m) => (m ? [[m.drawableId ?? m.id, paint] as const] : [])),
		),
	);
	const { device, alive } = deviceWith(fault);
	const gpu = createGpuView({ device: async () => device });
	const sources = { sky: null, lights: [], key: 'none' } as unknown as DiffuseSources;
	const tile = await gpu.begin(
		{ ctx: context(scene, [], shading), sources, caustic: null },
		{
			view: { key: 'v', width: WIDTH, height: HEIGHT, inverseProjection: UNIT, world: UNIT },
			width: WIDTH,
			height: HEIGHT,
			samples: 4,
			seed: 1,
			eyeSeed: 0,
			stack: stack as never,
		},
		{ due: () => false, pause: async () => true },
	);
	return { gpu, tile, shading, alive };
}

/** Traces every pixel, and says how many samples of each the GPU gave and how many are left. */
async function traced(fault: Fault) {
	const opened = await open(fault);
	const samples = new Float64Array(PIXELS);
	const left = await opened.tile!.trace({
		pixels: Array.from({ length: PIXELS }, (_, i) => i),
		only: new Set(),
		from: 0,
		to: 4,
		stopped: () => false,
		add: ({ pixels, valid }: TileBlock) =>
			pixels.forEach((pixel, i) => {
				samples[pixel]! += valid[i]!;
			}),
	});
	for (const pixel of left!) samples[pixel]! += 4;
	return { ...opened, left: left!, exact: samples.every((n) => n === 4) };
}

describe('a GPU view whose device fails', () => {
	it('traces every sample when nothing fails', async () => {
		const { left, exact, tile } = await traced({ works: true });
		expect(left).toHaveLength(0);
		expect(exact).toBe(true);
		expect(tile!.live()).toBe(true);
	});

	it.each([
		['kernels never ran', {}],
		['its results cannot be read', { works: true, mappedRangeThrows: true }],
		[
			'it is lost halfway',
			{ works: true, onSubmit: (n, device) => void (n === 3 && device.lose()) },
		],
		[
			'it reports an error halfway',
			{ works: true, onSubmit: (n, device) => void (n === 3 && device.error()) },
		],
	] as [string, Fault][])('gives each sample to one of the two when %s', async (_, fault) => {
		const { left, exact } = await traced(fault);
		expect(left.length).toBeGreaterThan(0);
		expect(exact).toBe(true);
	});

	it('is not used again after kernels that never ran', async () => {
		const { tile, gpu } = await traced({});
		expect(tile!.live()).toBe(false);
		expect(gpu.status().bytes).toBe(0);
	});

	it.each([{}, { works: true, onSubmit: (_, device) => device.lose() }] as Fault[])(
		'does not say that a view is empty (%#)',
		async (fault) => {
			const { tile, shading } = await open(fault);
			expect(await tile!.own({ shading, capped: false, stopped: () => false })).toBeNull();
		},
	);

	it.each([0, 5])('refuses a view for which buffer %i has no memory', async (noRoomFrom) => {
		const { tile, gpu, alive } = await open({ works: true, noRoomFrom });
		expect(tile).toBeNull();
		expect(gpu.status().refused).not.toBeNull();
		gpu.release();
		expect(alive.size).toBe(0);
	});

	it('refuses a camera in solids that it does not know, or in too many', async () => {
		expect((await open({ works: true }, [{ path: 'nowhere' }])).gpu.status().refused).toBe(
			'camera-media',
		);
	});
});
