/**
 * G4 Stage 6b WS8 · the display denoiser: a traced tile, cleaned for the screen.
 *
 * Intel's Open Image Denoise network, run by `denoiser` in WGSL on the renderer's own device. It
 * sees the pass and the guide images, and the cleaned tile stays on the GPU. It shapes only what is
 * shown: the pass itself, its channels and every qualified number stay as traced. It takes its turn in
 * the GPU slot of the Canvas like all optical work outside a frame.
 *
 * Without WebGPU, half floats in shaders, room in the optical budget or the weights there is no
 * cleaned tile, and the pass is shown as it is.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { gpuDone, type SlotRun } from '../optics/gpu-slot';
import type { ResidentPassLoan } from '../gpu-view/device';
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
	readonly lost: Promise<unknown>;
	readonly queue: {
		onSubmittedWorkDone(): Promise<void>;
		writeBuffer(to: object, at: number, data: Uint8Array, ...part: number[]): void;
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
	/** Hands the device what loading wrote for it. Before the first image. */
	begin(): void;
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
	/** What is on screen now, a tile from here or not. A tile stays as it is while it is shown. */
	shown(tile: object | null): void;
	/** Free the working memory; tiles handed out stay. */
	rest(): void;
	/** After whoever shows the tiles has gone. */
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
	/** Loading waits for the server and for shaders, which must not hold the GPU slot: its writes wait. */
	let waiting: (() => void)[] | null = [];
	const ofQueue = {
		writeBuffer(to: object, at: number, data: Uint8Array, ...part: number[]) {
			if (!waiting) return device.queue.writeBuffer(to, at, data, ...part);
			const kept = data.slice();
			waiting.push(() => device.queue.writeBuffer(to, at, kept, ...part));
		},
	};
	/** The same object, with some of it ours; its own functions want the original as `this`. */
	const over = <T extends object>(whole: T, ours: object): T =>
		new Proxy(whole, {
			get(_, key) {
				if (key in ours) return ours[key as never];
				const value = Reflect.get(whole, key, whole) as unknown;
				return typeof value === 'function' ? value.bind(whole) : value;
			},
		});
	const lent = over(device, { queue: over(device.queue, ofQueue) });
	const runtime = new WgslRuntime({ device: lent as never, tzaUrl: WEIGHTS_URL });
	// `create` would also fetch a network for images without high dynamic range.
	class HdrDenoiser extends Denoiser {
		constructor() {
			super({ runtime, precision: 'fp16', quality: MODEL });
		}
		/** Its first image would do this otherwise. */
		load(): Promise<void> {
			const own = this as unknown as { ensureEngine(images: object): Promise<void> };
			return own.ensureEngine({ hdr: true, albedo: true, normal: true });
		}
		begin(): void {
			const writes = waiting ?? [];
			waiting = null;
			for (const write of writes) write();
		}
	}
	const network = new HdrDenoiser();
	await network.load();
	return network;
}

export function createDisplayDenoiser(options: {
	/** The renderer's current device; null without WebGPU. */
	readonly device: () => object | null;
	readonly capacity: () => OpticalCapacity | null;
	readonly owner: string;
	/** Gives work its turn in the GPU slot of the Canvas; null when that takes no more. */
	readonly group?: (work: () => Promise<void>) => Promise<SlotRun | null>;
	/** Lends the images of a pass that are on this device already. */
	readonly residentTextures?: (key: string) => ResidentPassLoan | null;
}): DisplayDenoiser {
	let device: GpuDevice | null = null;
	let network: Promise<Network> | null = null;
	let finish: { getBindGroupLayout(index: number): unknown } | null = null;
	let working: { size: string; color: GpuTexture; guides: GpuTexture[]; clean: GpuTexture } | null =
		null;
	/** One tile is on screen while the next one is made. */
	let tiles: { size: string; textures: GpuTexture[]; next: number } | null = null;
	let onScreen: object | null = null;
	/** Of another size or no longer wanted, but still on screen. */
	let leaving: GpuTexture | null = null;
	let lease: CapacityLease | null = null;
	let queue: Promise<unknown> = Promise.resolve();
	let disposed = false;
	let status: DisplayDenoiserStatus = { cleaned: 0, skipped: null, milliseconds: 0, bytes: 0 };

	/** Set while the GPU is not known to be done with the last pass. */
	let held: Promise<void> | null = null;
	const whenDone = (free: () => void) => (held ? void held.then(free) : free());

	function dropWorking() {
		const old = working;
		working = null;
		if (old)
			whenDone(() => {
				for (const texture of [old.color, ...old.guides, old.clean]) texture.destroy();
			});
	}

	function release() {
		dropWorking();
		const [old, left] = [network, lease];
		network = null;
		lease = null;
		whenDone(() => {
			// Its `dispose` would keep the memory of the last image size.
			old?.then((it) => it.destroyDevice()).catch(() => {});
			left?.release();
		});
		status = { ...status, bytes: 0 };
	}

	function dropTiles() {
		const old = tiles;
		tiles = null;
		const going = (old?.textures ?? []).filter((texture) => {
			if (texture !== onScreen) return true;
			leaving = texture;
			return false;
		});
		whenDone(() => {
			for (const texture of going) texture.destroy();
		});
	}

	function show(tile: object | null) {
		onScreen = tile;
		const old = leaving;
		if (!old || old === tile) return;
		leaving = null;
		whenDone(() => old.destroy());
	}

	/** A new renderer generation has a new device; nothing of the old one can be used on it. */
	function onDevice(current: GpuDevice) {
		if (current === device) return;
		release();
		tiles = null;
		leaving = null;
		finish = null;
		device = current;
	}

	function skip(reason: string): null {
		status = { ...status, skipped: reason };
		return null;
	}

	async function run(pass: TracePass, lent: ResidentPassLoan | null): Promise<object | null> {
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
			dropWorking();
			const input = () => texture('rgba32float', SAMPLED | COPY_DST);
			const clean = texture('rgba16float', SAMPLED | STORAGE);
			working = { size, color: input(), guides: [input(), input()], clean };
		}
		if (tiles?.size !== size) {
			dropTiles();
			const tile = () => texture('rgba16float', SAMPLED | STORAGE);
			tiles = { size, textures: [tile(), tile()], next: 0 };
		}
		network ??= loadNetwork(current);
		const loaded = await network;
		const images = working!;
		/** The renderer or this stage may go meanwhile, and the textures with it. */
		const gone = () =>
			disposed || device !== current || options.device() !== current || working !== images;
		let tile: GpuTexture | null = null;
		const work = async () => {
			if (!gone()) tile = await draw(current, loaded, pass, lent, images, gone);
		};
		if (options.group) {
			const ran = await options.group(work);
			if (!ran) return skip('no-gpu-slot');
			const reason = await ran.retired;
			if (reason !== null) {
				const done = gpuDone(current, reason).then(() => {
					if (held === done) held = null;
				});
				held = done;
				return skip(reason);
			}
			if (ran.error) throw ran.error;
		} else await work();
		if (!tile) return skip('released');
		status = {
			cleaned: status.cleaned + 1,
			skipped: null,
			milliseconds: performance.now() - started,
			bytes,
		};
		return tile;
	}

	/** All that the queue of the device is given for one pass. */
	async function draw(
		current: GpuDevice,
		loaded: Network,
		pass: TracePass,
		lent: ResidentPassLoan | null,
		{ color, guides, clean }: NonNullable<typeof working>,
		gone: () => boolean,
	): Promise<GpuTexture | null> {
		const { width, height } = pass;
		loaded.begin();
		let colorTex: GpuTexture = color;
		let albedoTex: GpuTexture = guides[0]!;
		let normalTex: GpuTexture = guides[1]!;
		if (lent) {
			colorTex = lent.color as unknown as GpuTexture;
			albedoTex = lent.albedo as unknown as GpuTexture;
			normalTex = lent.normal as unknown as GpuTexture;
		} else {
			if (pass.radiance.length < width * height * 4) return null;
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
		}
		await loaded.denoiseTextures({
			color: colorTex,
			albedo: albedoTex,
			normal: normalTex,
			hdr: true,
			output: clean,
		});
		if (gone() || !tiles) return null;
		finish ??= current.createComputePipeline({
			layout: 'auto',
			compute: { module: current.createShaderModule({ code: FINISH }), entryPoint: 'main' },
		});
		if (tiles.textures[tiles.next] === onScreen) tiles.next = 1 - tiles.next;
		const tile = tiles.textures[tiles.next]!;
		tiles.next = 1 - tiles.next;
		const commands = current.createCommandEncoder();
		const compute = commands.beginComputePass();
		compute.setPipeline(finish);
		compute.setBindGroup(
			0,
			current.createBindGroup({
				layout: finish.getBindGroupLayout(0),
				entries: [clean, colorTex, tile].map((resource, binding) => ({
					binding,
					resource: resource.createView(),
				})),
			}),
		);
		compute.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
		compute.end();
		current.queue.submit([commands.finish()]);
		return tile;
	}

	return {
		clean(pass) {
			// Taken now: whoever traced the pass may drop it while others are cleaned, or this one.
			const lent = pass.residentKey ? (options.residentTextures?.(pass.residentKey) ?? null) : null;
			// One at a time: passes share the working textures.
			const result = queue.then(() =>
				run(pass, lent)
					.catch((error: unknown) => {
						network = null;
						return skip(error instanceof Error ? error.message : 'denoiser-failed');
					})
					// Work that never retired may still read them.
					.finally(() => whenDone(() => lent?.release())),
			);
			queue = result;
			return result;
		},
		shown: show,
		rest() {
			queue = queue.then(release);
		},
		dispose() {
			disposed = true;
			// A running pass still holds what would be freed here.
			queue = queue.then(() => {
				release();
				dropTiles();
				show(null);
			});
		},
		status: () => status,
	};
}
