/**
 * G4 Stage 6b WS8 · the display denoiser: a traced tile, cleaned for the screen.
 *
 * Intel's Open Image Denoise network, run by `denoiser` in WGSL on the renderer's own device. It
 * sees the pass and the guide images, and the cleaned tile stays on the GPU. It shapes only what is
 * shown: the pass itself, its channels and every qualified number stay as traced.
 *
 * Without WebGPU, half floats in shaders, room in the optical budget or the weights there is no
 * cleaned tile, and the pass is shown as it is.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { GUIDE_CHANNELS } from './guide-images';
import type { TracePass } from './host';

/** Served by the app itself; the package would fetch from a public host otherwise. */
const WEIGHTS_URL = '/denoiser';
const MODEL = 'fast';
/** Weights on the GPU, exposure and uniforms. */
const FIXED_BYTES = 3 * 2 ** 20;
/** Network tensors, image sums and guide textures; 42 MB were measured at 480 x 300. */
const BYTES_PER_PIXEL = 300;

/** The few WebGPU calls made here; the DOM library of this TypeScript has none. */
type GpuTexture = { createView(): unknown; destroy(): void };
type GpuDevice = {
	readonly features: ReadonlySet<string>;
	readonly queue: {
		writeTexture(to: object, data: Float32Array, layout: object, size: number[]): void;
		submit(commands: unknown[]): void;
	};
	createTexture(descriptor: object): GpuTexture;
	createShaderModule(descriptor: { code: string }): unknown;
	createComputePipeline(descriptor: object): { getBindGroupLayout(index: number): unknown };
	createBindGroup(descriptor: object): unknown;
	createCommandEncoder(): {
		beginComputePass(): {
			setPipeline(pipeline: unknown): void;
			setBindGroup(index: number, group: unknown): void;
			dispatchWorkgroups(x: number, y: number): void;
			end(): void;
		};
		finish(): unknown;
	};
};
type Network = {
	denoiseTextures(options: object): Promise<unknown>;
	/** Frees everything it made. A device it was given stays, whatever the name says. */
	destroyDevice(): void;
};
/** `GPUTextureUsage`, spelled out for the same reason. */
const [COPY_DST, SAMPLED, STORAGE] = [0x02, 0x04, 0x08];

/** Ownership goes back in: the tile is blended with premultiplied alpha. */
const FINISH = /* wgsl */ `
@group(0) @binding(0) var clean: texture_2d<f32>;
@group(0) @binding(1) var traced: texture_2d<f32>;
@group(0) @binding(2) var tile: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
	if (any(id.xy >= textureDimensions(traced))) { return; }
	let a = textureLoad(traced, id.xy, 0).a;
	textureStore(tile, id.xy, vec4f(max(textureLoad(clean, id.xy, 0).rgb, vec3f(0)) * a, a));
}`;

export type DisplayDenoiser = {
	/** The cleaned tile on the renderer's device, or null when the pass has to do. */
	clean(pass: TracePass): Promise<object | null>;
	/** Free the working memory; tiles handed out stay. */
	rest(): void;
	dispose(): void;
	status(): DisplayDenoiserStatus;
};

export type DisplayDenoiserStatus = {
	readonly cleaned: number;
	/** Why the last pass was shown as traced. */
	readonly skipped: string | null;
	readonly milliseconds: number;
	readonly bytes: number;
};

export function denoiserBytes(width: number, height: number): number {
	// The network works on sides that are multiples of 16.
	const side = (n: number) => Math.ceil(n / 16) * 16;
	return FIXED_BYTES + side(width) * side(height) * BYTES_PER_PIXEL;
}

async function loadNetwork(device: GpuDevice): Promise<Network> {
	const [{ Denoiser }, { WgslRuntime }] = await Promise.all([
		import('denoiser/core'),
		import('denoiser/wgsl'),
	]);
	const runtime = new WgslRuntime({ device: device as never, tzaUrl: WEIGHTS_URL });
	// `create` would also fetch a network for images without high dynamic range.
	class HdrDenoiser extends Denoiser {
		constructor() {
			super({ runtime, precision: 'fp16', quality: MODEL });
		}
	}
	return new HdrDenoiser();
}

export function createDisplayDenoiser(options: {
	/** The renderer's current device; null without WebGPU. */
	readonly device: () => object | null;
	readonly capacity: () => OpticalCapacity | null;
	readonly owner: string;
}): DisplayDenoiser {
	let device: GpuDevice | null = null;
	let network: Promise<Network> | null = null;
	let finish: { getBindGroupLayout(index: number): unknown } | null = null;
	let working: { size: string; color: GpuTexture; guides: GpuTexture[]; clean: GpuTexture } | null =
		null;
	/** One tile is on screen while the next one is made. */
	let tiles: { size: string; textures: GpuTexture[]; next: number } | null = null;
	let lease: CapacityLease | null = null;
	let queue: Promise<unknown> = Promise.resolve();
	let disposed = false;
	let status: DisplayDenoiserStatus = { cleaned: 0, skipped: null, milliseconds: 0, bytes: 0 };

	function release() {
		for (const texture of working ? [working.color, ...working.guides, working.clean] : [])
			texture.destroy();
		working = null;
		// Its `dispose` would keep the memory of the last image size.
		network?.then((held) => held.destroyDevice()).catch(() => {});
		network = null;
		lease?.release();
		lease = null;
		status = { ...status, bytes: 0 };
	}

	function dropTiles() {
		for (const texture of tiles?.textures ?? []) texture.destroy();
		tiles = null;
	}

	/** A new renderer generation has a new device; nothing of the old one can be used on it. */
	function onDevice(current: GpuDevice) {
		if (current === device) return;
		release();
		tiles = null;
		finish = null;
		device = current;
	}

	function skip(reason: string): null {
		status = { ...status, skipped: reason };
		return null;
	}

	async function run(pass: TracePass): Promise<object | null> {
		const current = options.device() as GpuDevice | null;
		if (disposed || !current) return skip('no-webgpu');
		if (!current.features.has('shader-f16')) return skip('no-shader-f16');
		onDevice(current);
		const { width, height } = pass;
		const bytes = denoiserBytes(width, height);
		if (lease && lease.bytes().gpu !== bytes && !lease.resize({ gpu: bytes, cpu: 0 }))
			return skip('optical-budget');
		const capacity = options.capacity();
		if (!lease && capacity) {
			lease = capacity.reserve(options.owner, { gpu: bytes, cpu: 0 }, 'job-scratch');
			if (!lease) return skip('optical-budget');
		}
		const started = performance.now();
		const size = `${width}x${height}`;
		const texture = (format: string, usage: number) =>
			current.createTexture({ size: [width, height], format, usage });
		if (working?.size !== size) {
			for (const old of working ? [working.color, ...working.guides, working.clean] : [])
				old.destroy();
			const input = () => texture('rgba32float', SAMPLED | COPY_DST);
			const clean = texture('rgba16float', SAMPLED | STORAGE);
			working = { size, color: input(), guides: [input(), input()], clean };
		}
		if (tiles?.size !== size) {
			dropTiles();
			const tile = () => texture('rgba16float', SAMPLED | STORAGE);
			tiles = { size, textures: [tile(), tile()], next: 0 };
		}
		const { color, guides, clean } = working;
		const upload = (to: GpuTexture, data: Float32Array) =>
			current.queue.writeTexture({ texture: to }, data, { bytesPerRow: width * 16 }, [
				width,
				height,
			]);
		upload(color, pass.radiance);
		guides.forEach((guide, image) => {
			const texels = new Float32Array(width * height * 4);
			for (let pixel = 0; pixel < width * height; pixel++)
				for (let c = 0; c < 3; c++)
					texels[pixel * 4 + c] = pass.guides[pixel * GUIDE_CHANNELS + image * 3 + c]!;
			upload(guide, texels);
		});
		network ??= loadNetwork(current);
		await (await network).denoiseTextures({
			color,
			albedo: guides[0],
			normal: guides[1],
			hdr: true,
			output: clean,
		});
		// The renderer or this stage may have gone meanwhile, and the textures with it.
		if (disposed || device !== current || working?.clean !== clean) return skip('released');
		finish ??= current.createComputePipeline({
			layout: 'auto',
			compute: { module: current.createShaderModule({ code: FINISH }), entryPoint: 'main' },
		});
		const tile = tiles.textures[tiles.next]!;
		tiles.next = 1 - tiles.next;
		const commands = current.createCommandEncoder();
		const compute = commands.beginComputePass();
		compute.setPipeline(finish);
		compute.setBindGroup(
			0,
			current.createBindGroup({
				layout: finish.getBindGroupLayout(0),
				entries: [clean, color, tile].map((resource, binding) => ({
					binding,
					resource: resource.createView(),
				})),
			}),
		);
		compute.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
		compute.end();
		current.queue.submit([commands.finish()]);
		status = {
			cleaned: status.cleaned + 1,
			skipped: null,
			milliseconds: performance.now() - started,
			bytes,
		};
		return tile;
	}

	return {
		clean(pass) {
			// One at a time: passes share the working textures.
			const result = queue.then(() =>
				run(pass).catch((error: unknown) => {
					network = null;
					return skip(error instanceof Error ? error.message : 'denoiser-failed');
				}),
			);
			queue = result;
			return result;
		},
		rest() {
			queue = queue.then(release);
		},
		dispose() {
			disposed = true;
			// A running pass still holds what would be freed here.
			queue = queue.then(() => {
				release();
				dropTiles();
			});
		},
		status: () => status,
	};
}
