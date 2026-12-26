/** What a frame draws again for its windows: once for each wall that holds some, and no more. */
import { PerspectiveCamera, type RenderTarget, Mesh, PlaneGeometry, Scene, Vector2, Vector4 } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFrameOptics } from '$lib/render/optical/frame-optics';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';

const SIZE = new Vector2(960, 600);

/** Notes the target of every draw and the part of it that is written. */
function frame(viewport = new Vector4(0, 0, SIZE.x, SIZE.y)) {
	const drawn: { target: RenderTarget; viewport: Vector4; scissor: Vector4 | null }[] = [];
	let target: RenderTarget | null = null;
	const renderer = {
		getDrawingBufferSize: (into: Vector2) => into.copy(SIZE),
		getViewport: (into: Vector4) => into.copy(viewport),
		getPixelRatio: () => 1,
		getRenderTarget: () => target,
		setRenderTarget: (next: RenderTarget | null) => {
			target = next;
		},
		coordinateSystem: 2001,
		reversedDepthBuffer: false,
		autoClear: true,
		toneMapping: 0,
	};
	const optics = createFrameOptics({
		renderer: renderer as unknown as WebGPURenderer,
		rawRender: () => {
			drawn.push({
				target: target!,
				viewport: target!.viewport.clone(),
				scissor: target!.scissorTest ? target!.scissor.clone() : null,
			});
		},
	});
	return { optics, drawn };
}

function room(panes: readonly (readonly [x: number, z: number, turn: number])[]) {
	const { material } = createThinPaneMaterial({ colour: '#a9d6ea', roughness: 0.04 });
	const scene = new Scene();
	const meshes = panes.map(([x, z, turn]) => {
		const mesh = new Mesh(new PlaneGeometry(1, 1), material);
		mesh.position.set(x, 1.7, z);
		mesh.rotation.y = turn;
		scene.add(mesh);
		return mesh;
	});
	scene.updateMatrixWorld(true);
	const camera = new PerspectiveCamera(60, SIZE.x / SIZE.y, 0.05, 100);
	camera.position.set(0, 1.7, 5);
	camera.lookAt(0, 1.7, 0);
	camera.updateMatrixWorld(true);
	return { scene, camera, meshes };
}

describe('the passes a frame adds for its panes', () => {
	it('draws one reflection for all windows of a wall, and only where they are', () => {
		const { scene, camera, meshes } = room([
			[-2, 0, 0],
			[0, 0, 0],
			[1.5, 0, 0],
		]);
		const { optics, drawn } = frame();
		optics.prepare(scene, camera, null);
		expect(optics.stats()).toMatchObject({ admittedPanes: 3, fallbackPanes: 0, passes: 2 });
		const views = optics.sources().panes.map(({ reflection }) => reflection);
		expect(new Set(views).size).toBe(1);
		expect(views[0]).toBe(drawn[0]!.target);

		const [reflection, background] = drawn.map(({ scissor }) => scissor!);
		// The windows span from -2.5 to 2 m across and 1 m up, five metres away.
		const metre = SIZE.y / 2 / Math.tan(Math.PI / 6) / 5;
		expect(Math.abs(background!.x - (480 - 2.5 * metre))).toBeLessThan(10);
		expect(Math.abs(background!.x + background!.z - (480 + 2 * metre))).toBeLessThan(10);
		expect(Math.abs(background!.w - metre)).toBeLessThan(20);
		// The mirrored picture of the same part.
		expect(reflection!.x).toBe(SIZE.x - background!.x - background!.z);
		expect(reflection!.toArray().slice(1)).toEqual(background!.toArray().slice(1));
		expect(meshes.length).toBe(3);
	});

	it('draws one for each wall when they differ', () => {
		const { scene, camera } = room([
			[-1.5, 0, 0],
			[2.4, 2, Math.PI / 2],
		]);
		const { optics } = frame();
		optics.prepare(scene, camera, null);
		expect(optics.stats()).toMatchObject({ admittedPanes: 2, passes: 3 });
	});

	it('follows the picture into a frame that is smaller than the canvas', () => {
		const { scene, camera } = room([[0.4, 0, 0]]);
		const { optics, drawn } = frame(new Vector4(100, 40, 640, 400));
		optics.prepare(scene, camera, null);
		const [reflection, background] = drawn;
		expect(background!.viewport.toArray()).toEqual([100, 40, 640, 400]);
		expect(reflection!.viewport.toArray()).toEqual([220, 40, 640, 400]);
		const part = background!.scissor!;
		expect(reflection!.scissor!.x).toBe(SIZE.x - part.x - part.z);
		expect(part.x).toBeGreaterThan(420 - 40);
		expect(part.y).toBeGreaterThan(40);
	});
});
