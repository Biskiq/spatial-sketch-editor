/** How photons are shared out and what light is taken along, as the kernels are told it. The kernels run in `tests/e2e/g4-stage-6b/live-light`. */
import { wayBy } from '$lib/render/gpu-view/way';
import { describe, expect, it, vi } from 'vitest';
import type { GpuBuffer, GpuDevice, GpuEncoder } from '$lib/render/gpu-view/device';
import { ENTRY_WORDS } from '$lib/render/gpu-view/scene-pack';
import { MATERIAL_ROWS } from '$lib/render/gpu-view/material-pack';
import { FRAME_WORDS, JOB_WORDS, MOST_JOBS } from '$lib/render/live-light/caustic-wgsl';
import {
	type CausticKernels,
	causticSize,
	createLiveCaustics,
	PIXEL_BYTES,
	type LiveView,
} from '$lib/render/live-light/caustics';
import type { LiveWorld } from '$lib/render/live-light/engine';
import type { LiveKit } from '$lib/render/live-light/kit';
import { liveLamps } from '$lib/render/live-light/lamps';
import type { DiffuseLight, Rgb } from '$lib/render/diffuse/types';

const [SHEET, SPHERE] = [8, 64];
/** A window at x = 3 and a glass ball at the origin. */
function kit(): LiveKit {
	const geometry = new Uint32Array(2 * ENTRY_WORDS);
	const reals = new Float32Array(geometry.buffer);
	geometry.set([0, 0, SHEET], 25);
	geometry.set([1, 1, SPHERE], ENTRY_WORDS + 25);
	reals.set([0, 0, 0, 0.5], ENTRY_WORDS + 12);
	return {
		geometry,
		at: { entries: 0, triangles: 0, normals: 0 },
		sheets: new Float32Array(2 * MATERIAL_ROWS * 4),
		materials: ['pane', 'glass'],
		boxes: Float64Array.from([3, 0, -1, 3, 2, 1, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5]),
		paths: ['window', 'orb'],
		patches: 10,
		areas: new Float32Array(10).fill(1),
	} as unknown as LiveKit;
}
/** A device that does nothing and remembers what it was told. */
function recorder() {
	const told = new Map<object, { at: number; words: Float32Array }[]>();
	const buffer = (size: number) => {
		const own = { size, destroy() {}, unmap() {}, mapAsync: async () => {}, getMappedRange: (_: number, n: number) => new ArrayBuffer(n) };
		told.set(own, []);
		return own as GpuBuffer;
	};
	const encoder = (): GpuEncoder => ({
		beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
		clearBuffer() {},
		copyBufferToBuffer() {},
		finish: () => null,
	});
	const device = {
		limits: { maxStorageBufferBindingSize: 1 << 27 },
		pushErrorScope() {},
		popErrorScope: async () => null,
		queue: {
			writeBuffer(to: GpuBuffer, at: number, data: ArrayBufferView) {
				const words = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
				told.get(to)!.push({ at: at / 4, words });
			},
			submit() {},
		},
		createBuffer: ({ size }: { size: number }) => buffer(size),
		createBindGroup: () => ({}),
		createCommandEncoder: encoder,
	} as unknown as GpuDevice;
	const kernel = { getBindGroupLayout: () => ({}) };
	const kernels = Object.fromEntries(['look', 'carry', 'throw_', 'store', 'pool', 'sum', 'show'].map((k) => [k, kernel]));
	const written = (words: number) =>
		[...told].filter(([own]) => (own as GpuBuffer).size === words * 4).flatMap(([, list]) => list);
	return {
		device,
		encoder,
		buffer,
		sizes: () => [...told.keys()].map((own) => (own as GpuBuffer).size),
		kernels: { ...kernels, spreads: [kernel, kernel, kernel, kernel, kernel] } as unknown as CausticKernels,
		/** Uniforms so far, oldest first. */
		frames: () => written(FRAME_WORDS).map(({ words }) => words),
		/** Rows of the jobs of the last frame. */
		jobs() {
			const list = [...told].flatMap(([own, all]) => ((own as GpuBuffer).size > MOST_JOBS * JOB_WORDS * 4 ? all : []));
			const { words } = list.filter(({ at, words: w }) => at === 0 && w.length % JOB_WORDS === 0 && w.length > 0 && w.length <= MOST_JOBS * JOB_WORDS).at(-1)!;
			const whole = new Uint32Array(words.buffer);
			return Array.from({ length: words.length / JOB_WORDS }, (_, i) => ({
				center: [...words.subarray(i * JOB_WORDS, i * JOB_WORDS + 3)],
				first: whole[i * JOB_WORDS + 20]!,
				caster: whole[i * JOB_WORDS + 21]!,
				pane: whole[i * JOB_WORDS + 22] === 1,
			}));
		},
	};
}
const sun = (strength: number): DiffuseLight =>
	({ kind: 'distant', key: 'sun', direction: [0.8, 0.6, 0], irradiance: [strength, strength, strength] as Rgb }) as DiffuseLight;
function world(at: number, strength = 1): LiveWorld {
	const lamps = liveLamps([sun(strength)]);
	if (typeof lamps === 'string') throw new Error(lamps);
	return {
		lamps,
		sky: null,
		reflectance: new Map(),
		moves: at === 0 ? [] : [{ path: 'orb', way: wayBy([at, 0, 0]) }],
		casters: ['window', 'orb'],
	};
}
const view = (x = 0): LiveView => {
	const projection = [1, 0, 0, 0, 0, 1.6, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0];
	const placed = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1, 5, 1];
	return { projection, full: projection.map((v, i) => v + (i === 12 ? x : 0)), world: placed, eye: [x, 1, 5], width: 960, height: 600 };
};
function stage(lend?: (bytes: number, must?: boolean) => boolean) {
	const told = recorder();
	const parts = { geometry: told.buffer(64), places: told.buffer(64), thrown: told.buffer(64) };
	const live = createLiveCaustics(told.device, told.kernels, kit(), parts, new Map(), lend);
	/** One frame: photons of it, and for how many frames light from panes and from bodies is taken along. */
	const frame = (seen = view()) => {
		const before = told.frames().length;
		live.encode(told.encoder(), seen);
		const all = told.frames().slice(before);
		return {
			anew: all.length === 2,
			taken: all.length === 2 ? [...all[0]!.subarray(28, 30)] : null,
			photons: new Uint32Array(all.at(-1)!.buffer)[10]!,
		};
	};
	return { live, told, frame };
}

describe('light that glass throws, from frame to frame', () => {
	it('is sent at every body, most of all at the one that was moved', () => {
		const { live, told, frame } = stage();
		live.follow(world(0));
		frame();
		live.follow(world(0.3));
		const { photons } = frame();
		const jobs = told.jobs();
		expect(jobs.map(({ caster }) => caster).sort()).toEqual([0, 1]);
		const orb = jobs.findIndex(({ pane }) => !pane);
		expect(jobs[orb]!.center[0]).toBeCloseTo(0.3);
		const ends = [...jobs.slice(1).map(({ first }) => first), photons];
		const counts = jobs.map(({ first }, i) => ends[i]! - first);
		expect(counts.every((n) => n > 0 && n % 64 === 0)).toBe(true);
		expect(photons).toBeLessThanOrEqual(1 << 17);
		expect(counts[orb]! / photons).toBeGreaterThan(0.3);
	});

	it('starts anew for a body that moved, and is taken along for a window that did not', () => {
		const { live, frame } = stage();
		live.follow(world(0));
		expect(frame().taken).toEqual([0, 0]);
		for (let i = 0; i < 20; i++) expect(frame().anew).toBe(false);
		live.follow(world(0.3));
		const { taken } = frame();
		expect(taken![0]).toBeGreaterThan(0);
		expect(taken![0]).toBeLessThanOrEqual(8);
		expect(taken![1]).toBe(0);
	});

	it('is all taken along by a camera that moves', () => {
		const { live, frame } = stage();
		live.follow(world(0));
		for (let i = 0; i < 20; i++) frame();
		expect(frame(view(0.1)).taken).toEqual([20, 20]);
		// Then the World is edited: what is known by then counts for few frames only.
		frame(view(0.1));
		live.follow(world(0.3));
		expect(frame(view(0.1)).taken).toEqual([8, 0]);
	});

	it('leaves what panes threw before a jump of the Sun behind, and keeps most of it while the Sun is dragged', () => {
		vi.useFakeTimers({ toFake: ['performance'] });
		try {
			const at = (angle: number, strength = 1): LiveWorld => {
				const light = { ...sun(strength), direction: [Math.cos(angle), Math.sin(angle), 0] };
				return { ...world(0), lamps: liveLamps([light as DiffuseLight]) as LiveWorld['lamps'] };
			};
			const { live, frame } = stage();
			live.follow(at(0.6));
			for (let i = 0; i < 20; i++) frame();
			const calm = frame().photons;

			vi.advanceTimersByTime(1000);
			live.follow(at(0.61));
			expect(live.jumped()).toBe(false);
			const dragged = frame();
			expect(dragged.taken![0]).toBeGreaterThan(2);
			expect(dragged.photons).toBeLessThanOrEqual(calm);

			vi.advanceTimersByTime(1000);
			live.follow(at(1.1));
			expect(live.jumped()).toBe(true);
			const jump = frame();
			// A tenth of a frame against eight at once: one part in eighty is old.
			expect(jump.taken![0]).toBeLessThanOrEqual(0.2);
			expect(live.frames()).toBe(8);
			expect(jump.photons).toBeGreaterThan(3 * calm);

			// The next one comes at once, so it has to be quick.
			vi.advanceTimersByTime(40);
			live.follow(at(0.6));
			expect(frame().photons).toBeLessThanOrEqual(1 << 18);
			// Light that is suddenly stronger is another light, too.
			vi.advanceTimersByTime(1000);
			live.follow(at(0.6, 3));
			expect(live.jumped()).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('comes to rest, and is shown again as soon as something changes', () => {
		const { live, frame } = stage();
		live.follow(world(0));
		let frames = 0;
		while (live.pending(view()) && frames < 200) {
			frame();
			frames++;
		}
		expect(frames).toBeLessThanOrEqual(64);
		expect(live.pending(view(0.1))).toBe(true);
		live.follow(world(0, 2));
		expect(live.pending(view())).toBe(true);
		live.follow({ ...world(0), casters: [] });
		expect(live.any()).toBe(false);
		expect(live.pending(view())).toBe(false);
	});

	it('goes on as it was when a solve lands for the World that it follows', () => {
		const { live, frame } = stage();
		live.follow(world(0));
		for (let i = 0; i < 20; i++) frame();
		live.follow(world(0));
		expect(frame().anew).toBe(false);
		expect(live.frames()).toBe(21);
		// The same sizes and lights in another place are another World.
		live.follow(world(0.3));
		expect(frame().anew).toBe(true);
		live.follow(world(0.3, 2));
		expect(frame().anew).toBe(true);
	});

	it('hands what pixels know to the next solve, so that light is never gone', () => {
		const [before, after] = [stage(), stage()];
		before.live.follow(world(0));
		for (let i = 0; i < 20; i++) before.frame();
		after.live.follow(world(0));
		after.live.adopt(before.live);
		expect(after.live.frames()).toBe(20);
		expect(after.live.pending(view())).toBe(true);
		expect(after.frame()).toMatchObject({ anew: true, taken: [20, 20] });
		// An edit that nobody has drawn yet has no light to hand on.
		before.live.follow(world(0.3));
		const late = stage();
		late.live.follow(world(0.3));
		late.live.adopt(before.live);
		expect(late.frame().taken).toEqual([0, 0]);
	});

	it('fills a map of half the picture, in rows that a texture takes', () => {
		expect(causticSize({ ...view(), width: 961, height: 601 })).toEqual({ width: 512, height: 301 });
	});

	it('takes a coarser map of a large picture, and none beyond what the device can hold at once', () => {
		const asked: number[] = [];
		const { live, told } = stage((bytes) => asked.push(bytes) > 0);
		live.follow(world(0));
		const large = { ...view(), width: 5120, height: 2880 };
		const size = live.fit(large)!;
		expect(size).toEqual({ width: 1280, height: 720 });
		live.encode(told.encoder(), large);
		expect(Math.max(...told.sizes())).toBeLessThanOrEqual(1 << 27);
		const pixels = size.width * size.height;
		expect(asked).toEqual([pixels * PIXEL_BYTES]);
		// All that is made for the map has been asked for.
		const own = told.sizes().filter((bytes) => bytes % pixels === 0);
		expect(own.reduce((a, b) => a + b, 0)).toBe(pixels * PIXEL_BYTES);
		expect(live.fit(large)).toEqual(size);
		expect(asked).toHaveLength(1);
	});

	it('makes do with a coarser map when there is less room, and without one when there is too little', () => {
		const roomFor = (bytes: number) => stage((wanted) => wanted <= bytes).live;
		expect(roomFor(480 * 300 * PIXEL_BYTES).fit(view())).toEqual({ width: 480, height: 300 });
		expect(roomFor(480 * 300 * PIXEL_BYTES - 1).fit(view())).toEqual({ width: 256, height: 150 });
		expect(roomFor(0).fit(view())).toBeNull();
	});

	it('keeps its history while an hour is dragged, whose sky is coarser', () => {
		const { live, frame, told } = stage();
		const under = (width: number, height: number): LiveWorld => {
			const field = { width, height, data: new Float32Array(3 * width * height).fill(1), frame: { east: [1, 0, 0], up: [0, 1, 0], north: [0, 0, -1] } };
			return { ...world(0), sky: { field } } as unknown as LiveWorld;
		};
		live.follow(under(128, 64));
		for (let i = 0; i < 20; i++) frame();
		const made = told.sizes().length;
		for (const [width, height] of [[48, 24], [128, 64]] as const) {
			live.follow(under(width, height));
			expect(frame().taken![0]).toBeGreaterThan(0);
		}
		expect(told.sizes().length - made).toBeLessThan(8); // Only what is read back, no map and no rows.
		expect(Math.max(...told.sizes().slice(made))).toBeLessThan(1000);
	});
});
