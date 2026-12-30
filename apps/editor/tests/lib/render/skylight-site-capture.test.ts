import { describe, expect, it, vi } from 'vitest';
import type { PerspectiveCamera, RenderTarget } from 'three';
import { Color } from 'three';
import { WebGLCoordinateSystem } from 'three';
import { WebGPUCoordinateSystem, type WebGPURenderer } from 'three/webgpu';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { DIRECTION_COUNT, FACE_COUNT, FACE_SIZE, siteGrid } from '$lib/render/skylight/sampling';
import { captureSites } from '$lib/render/skylight/site-capture';
import {
	createVisibilityCapture,
	type DirectionalVisibility,
	SITES_AT_ONCE,
} from '$lib/render/skylight/visibility-capture';
import type { createVisibilityScene } from '$lib/render/skylight/visibility-scene';

const FAR = 10;
const WIDTH = FACE_COUNT * FACE_SIZE;

/**
 * Draws a depth that names the place, the face and the row, where the viewport puts it. WebGL
 * counts the rows of a target from below, also when they are read, and Three turns the viewport over.
 */
function fakeRenderer(drawMs = 0, native = true) {
	const pixels = new Float32Array(4 * WIDTH * FACE_SIZE * SITES_AT_ONCE);
	let target: RenderTarget | null = null;
	let clock = 0;
	vi.spyOn(performance, 'now').mockImplementation(() => clock);
	const renderer = {
		coordinateSystem: native ? WebGPUCoordinateSystem : WebGLCoordinateSystem,
		autoClear: true,
		toneMapping: 0,
		toneMappingExposure: 1,
		xr: { enabled: false },
		getRenderTarget: () => null,
		getActiveCubeFace: () => 0,
		getActiveMipmapLevel: () => 0,
		getClearColor: (color: Color) => color,
		getClearAlpha: () => 0,
		setClearColor() {},
		setRenderTarget: (next: RenderTarget | null) => void (target = next),
		render(_: unknown, camera: PerspectiveCamera) {
			clock += drawMs;
			if (renderer.autoClear) pixels.fill(0);
			const { x, y: top } = target!.viewport;
			const y = native ? top : target!.height - FACE_SIZE - top;
			for (let row = 0; row < FACE_SIZE; row++)
				for (let column = 0; column < FACE_SIZE; column++) {
					// The first row of the attachment is the bottom of what is asked for, or the top in WebGL.
					const at = 4 * ((y + (native ? FACE_SIZE - 1 - row : row)) * WIDTH + x + column);
					pixels[at] = camera.position.x + x / 1000 + row / 100_000;
					pixels[at + 1] = 1;
					pixels[at + 2] = 1;
				}
		},
		readRenderTargetPixelsAsync: async (
			_: RenderTarget,
			__: number,
			___: number,
			width: number,
			height: number,
		) => pixels.slice(0, 4 * width * height),
	};
	return renderer as unknown as WebGPURenderer;
}

function captureWith(renderer: WebGPURenderer) {
	const schedule = vi.fn(async (run: () => unknown) => run());
	const capture = createVisibilityCapture(renderer);
	const options = {
		owner: null,
		visibility: { world: {}, setRange() {} } as unknown as ReturnType<typeof createVisibilityScene>,
		yieldChunk: async () => {},
		signal: new AbortController().signal,
		onFace: vi.fn(),
		schedule: schedule as <T>(run: () => T | Promise<T>) => Promise<T>,
	};
	return {
		schedule,
		options,
		capture: (origins: readonly Vec3[]) => capture.capture(origins, FAR, options),
	};
}

describe('sky lattice capture', () => {
	it.each([
		['WebGPU', true],
		['WebGL', false],
	])('sees from many places what it sees from each alone, with one wait for all, on %s', async (_, native) => {
		const { capture, schedule } = captureWith(fakeRenderer(0, native));
		const origins = Array.from({ length: SITES_AT_ONCE }, (_, i): Vec3 => [(i + 1) / 32, 0, 0]);
		const together = await capture(origins);
		expect(schedule).toHaveBeenCalledTimes(2);
		for (const [i, origin] of origins.entries()) {
			const [alone] = await capture([origin]);
			expect(together[i]).toEqual(alone);
			for (const [face, row] of [
				[0, 0],
				[3, 5],
				[5, 15],
			] as const)
				expect(together[i]!.depth[(face * FACE_SIZE + row) * FACE_SIZE]).toBeCloseTo(
					origin[0] + (face * FACE_SIZE) / 1000 + row / 100_000,
					6,
				);
		}
	});

	it('gives the display its turn between slow draws', async () => {
		const { capture, schedule, options } = captureWith(fakeRenderer(3));
		await capture([
			[0.1, 0, 0],
			[0.2, 0, 0],
		]);
		// Twelve faces of 3 ms, two for each turn of 4 ms, and the transfer.
		expect(schedule).toHaveBeenCalledTimes(7);
		expect(options.onFace).toHaveBeenCalledTimes(12);
	});

	it('moves only the sites that lie in a solid, each to its own place', async () => {
		const grid = siteGrid({ min: [0, 0, 0], max: [4, 1, 1] }, 12);
		const seen = (back: boolean, depth: number): DirectionalVisibility => ({
			depth: new Float32Array(DIRECTION_COUNT).fill(depth),
			hit: new Uint8Array(DIRECTION_COUNT).fill(back ? 2 : 1),
		});
		const asked: (readonly Vec3[])[] = [];
		const sites = await captureSites(
			grid,
			[0, 1, 2, 3],
			async (origins) => {
				asked.push(origins);
				return asked.length === 1
					? origins.map((_, i) => seen(i === 1 || i === 3, 0.5 + i / 100))
					: origins.map((_, i) => seen(i === 1, 0.9));
			},
			true,
		);
		expect(asked.map((origins) => origins.length)).toEqual([4, 2]);
		expect(sites.map((site) => site.active)).toEqual([true, true, true, false]);
		expect(sites[0]!.origin).toEqual(asked[0]![0]);
		expect(sites[1]!.origin).toEqual(asked[1]![0]);
		expect(sites[3]!.origin).toEqual(asked[1]![1]);
		expect(sites[1]!.depth[0]).toBeCloseTo(0.9);
		expect(sites[2]!.depth[0]).toBeCloseTo(0.52);
	});
});
