/**
 * A-S1 — the rendered Section-sheet fixture.
 *
 * Mounts the production sheet scene (`createSectionSheetScene`) on a known cut,
 * using the product's own renderer factory (`createProductRenderer`, WebGL2
 * attempt for determinism):
 *
 * - a vertical vellum face with one projected ink line and one cut fill;
 * - a red slab cube **behind** the sheet;
 * - a blue cube **nearer** than the sheet.
 *
 * It renders once and reads the probes' pixels in the same task, so the spec
 * asserts the real framebuffer rather than a scene graph.
 */
import {
	AmbientLight,
	BoxGeometry,
	Color,
	DirectionalLight,
	Mesh,
	MeshBasicMaterial,
	PerspectiveCamera,
	Scene,
	Vector3,
} from 'three';
import {
	createProductRenderer,
	initProductRenderer,
} from '../../src/lib/render/renderer-backend';
import { PAPER_LAYER, type PaperPlanDrawing } from '../../src/lib/authoring/stage/paper-plan';
import {
	createSectionSheetScene,
	type SectionSheetSceneResources,
} from '../../src/lib/authoring/stage/section/section-sheet-scene';
import type {
	SectionFaceRect,
	SectionFrame,
} from '../../src/lib/authoring/stage/section/section-frame';

const WIDTH = 800;
const HEIGHT = 600;
const BEHIND_INK = '#ff2d2d';
const NEARER_INK = '#1c54ff';

const FRAME: SectionFrame = {
	origin: [0, 0],
	datumMeters: 0,
	along: [1, 0],
	normal: [0, 1],
};
const FACE: SectionFaceRect = { uMin: -2, uMax: 2, vMin: 0, vMax: 2.5 };

/** One projected line above a cut band: both treatments the Sheet must depth-test. */
function drawing(): PaperPlanDrawing {
	return {
		lines: [
			{
				key: 'fixture:line',
				sourceId: 'wall:w1',
				stream: 'projected',
				layer: PAPER_LAYER.projected,
				treatment: 'projected',
				elevationMeters: 0,
				// Paper's local frame is `[u, -v]`; this is world v = 0.5.
				segments: [
					[
						[-1.5, -0.5],
						[1.5, -0.5],
					],
				],
			},
		],
		fills: [
			{
				key: 'fixture:cut',
				sourceId: 'wall:w1',
				layer: PAPER_LAYER.cut,
				treatment: 'cut',
				elevationMeters: 0,
				polygons: [
					[
						[-0.4, -0.05],
						[0.4, -0.05],
						[0.4, -0.4],
						[-0.4, -0.4],
					],
				],
			},
		],
		footprints: [],
	};
}

const EMPTY_MARKS = {
	selection: { fills: [], contours: [] },
	hover: { fills: [], contours: [] },
	erase: { fills: [], contours: [] },
	paint: { fills: [], contours: [] },
};

type Probe = { readonly x: number; readonly y: number };
type Pixel = [number, number, number, number];

function pixelOf(camera: PerspectiveCamera, point: Vector3): Probe {
	const projected = point.clone().project(camera);
	return {
		x: Math.round(((projected.x + 1) / 2) * WIDTH),
		y: Math.round(((1 - projected.y) / 2) * HEIGHT),
	};
}

async function capture(): Promise<{
	size: { width: number; height: number };
	probes: Record<'ink' | 'cut' | 'vellum' | 'behind' | 'nearer', Probe>;
	pixels: Record<'ink' | 'cut' | 'vellum' | 'behind' | 'nearer', Pixel>;
	inkNeighborhood: Pixel;
}> {
	document.body.style.margin = '0';
	const canvas = document.createElement('canvas');
	document.body.appendChild(canvas);
	const renderer = createProductRenderer(canvas, 'webgl2', 'stage');
	await initProductRenderer(renderer);
	renderer.setPixelRatio(1);
	renderer.setSize(WIDTH, HEIGHT, false);
	renderer.setClearColor(new Color('#ffffff'), 1);

	const scene = new Scene();
	const camera = new PerspectiveCamera(45, WIDTH / HEIGHT, 0.1, 100);
	camera.position.set(0, 1.25, 6);
	camera.lookAt(new Vector3(0, 1.25, 0));
	camera.updateMatrixWorld(true);
	scene.add(new AmbientLight(0xffffff, 2.4));
	const light = new DirectionalLight(0xffffff, 1.6);
	light.position.set(2, 4, 5);
	scene.add(light);

	const sheet: SectionSheetSceneResources = createSectionSheetScene({
		drawing: drawing(),
		marks: EMPTY_MARKS,
		frame: FRAME,
		face: FACE,
		width: WIDTH,
		height: HEIGHT,
	});
	scene.add(sheet.group);

	const cube = (
		position: readonly [number, number, number],
		size: number,
		ink: string,
		name: string,
	): Mesh => {
		const mesh = new Mesh(
			new BoxGeometry(size, size, size),
			new MeshBasicMaterial({ color: new Color(ink) }),
		);
		mesh.name = name;
		mesh.position.set(position[0], position[1], position[2]);
		mesh.updateMatrixWorld(true);
		scene.add(mesh);
		return mesh;
	};
	// Behind the sheet (z < 0): the opaque vellum must hide it entirely.
	cube([0, 1.6, -1], 0.6, BEHIND_INK, 'fixture-behind');
	// Nearer than the sheet (z > 0), over its upper-right: it must stay in front.
	cube([1.1, 1.9, 1.2], 0.5, NEARER_INK, 'fixture-nearer');

	await renderer.renderAsync(scene, camera);

	const probes = {
		ink: pixelOf(camera, new Vector3(0, 0.5, 0)),
		cut: pixelOf(camera, new Vector3(0, 0.22, 0)),
		vellum: pixelOf(camera, new Vector3(-1.5, 1.2, 0)),
		behind: pixelOf(camera, new Vector3(0, 1.6, -1)),
		nearer: pixelOf(camera, new Vector3(1.1, 1.9, 1.2)),
	};
	const gl = (renderer.getContext() as WebGL2RenderingContext);
	const read = (probe: Probe): Pixel => {
		const buffer = new Uint8Array(4);
		gl.readPixels(probe.x, HEIGHT - 1 - probe.y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
		return [buffer[0]!, buffer[1]!, buffer[2]!, buffer[3]!];
	};
	const darkestAround = (probe: Probe): Pixel => {
		let best: Pixel = [255, 255, 255, 255];
		for (let dx = -3; dx <= 3; dx += 1) {
			for (let dy = -3; dy <= 3; dy += 1) {
				const pixel = read({ x: probe.x + dx, y: probe.y + dy });
				if (pixel[0] + pixel[1] + pixel[2] < best[0] + best[1] + best[2]) best = pixel;
			}
		}
		return best;
	};
	const pixels = {
		ink: read(probes.ink),
		cut: read(probes.cut),
		vellum: read(probes.vellum),
		behind: read(probes.behind),
		nearer: read(probes.nearer),
	};

	renderer.setAnimationLoop(null);
	sheet.dispose();
	await renderer.dispose();
	canvas.remove();
	return { size: { width: WIDTH, height: HEIGHT }, probes, pixels, inkNeighborhood: darkestAround(probes.ink) };
}

const api = { capture, behindInk: BEHIND_INK, nearerInk: NEARER_INK };

declare global {
	interface Window {
		SectionSheetFixture: typeof api;
	}
}

window.SectionSheetFixture = api;
