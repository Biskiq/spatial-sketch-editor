import {
	BoxGeometry, FloatType, Group, Mesh, NoToneMapping, OrthographicCamera,
	PlaneGeometry, RenderTarget, type Scene, type Object3D, Vector3,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import { cachedGeographicOpticalProduct } from '$lib/render/geographic-environment';
import { saveRenderer, restoreRenderer } from '$lib/render/resources/local-reflection-capture-basis';
import type { RenderResources } from '$lib/render/resources/render-resources';
import { meshesOf } from '$lib/render/models/model-realization';
import { createForm, importScreen, SCREEN_CENTER, SCREEN_WIDTH, SCREEN_HEIGHT } from './participants';
import type { Vec3 } from '$lib/render/atmosphere/types';

const PATCH_LAYER = 4;
const PATCH_SIZE = 0.6;
const PIXELS = 16;

export type Patch = { name: string; point: Vec3; level: number; normal?: Vec3; built?: boolean };

export function createSpecimen(resources: RenderResources, penetrating = false) {
	const root = new Group();
	const finish = resources.materials.acquire({ kind: 'lambert', color: 0xffffff });
	const blockers: { part: Object3D; min: Vec3; max: Vec3 }[] = [];
	const owned: (BoxGeometry | PlaneGeometry)[] = [];
	const box = (position: Vec3, sizes: Vec3) => {
		const shape = new BoxGeometry(...sizes);
		owned.push(shape);
		const part = new Mesh(shape, finish.material);
		part.position.set(...position);
		root.add(part);
		const min = position.map((value, i) => value - sizes[i]! / 2) as unknown as Vec3;
		const max = position.map((value, i) => value + sizes[i]! / 2) as unknown as Vec3;
		blockers.push({ part, min, max });
		return part;
	};
	// Thin exterior envelope and middle plate. The off-camera north window
	// has a removable panel on the same surface as the three opening strips.
	if (penetrating) {
		const slab = box([4.25, -0.05, 2], [8.5, 0.1, 4]);
		slab.layers.enable(PATCH_LAYER);
	} else {
		box([2.5, -0.05, 2], [5, 0.1, 4]);
		box([7, -0.05, 2], [3, 0.1, 4]);
	}
	const form = createForm(resources);
	root.add(form.mesh);
	blockers.push({ part: form.mesh, min: [0, 2.47, 0], max: [5, 2.53, 4] });
	box([2.5, 5, 2], [5, 0.06, 4]);
	box([0, 2.5, 2], [0.06, 5, 4]);
	box([5, 2.5, 2], [0.06, 5, 4]);
	const rear = box(penetrating ? [4.45, 2.5, 4] : [2.5, 2.5, 4], penetrating ? [8.9, 5, 0.06] : [5, 5, 0.06]);
	rear.layers.enable(PATCH_LAYER);
	const cabinet = createForm(resources, [0.64, 0.66, 0.24], [3.48, 0.43, 1.35]);
	root.add(cabinet.mesh);
	cabinet.mesh.layers.enable(PATCH_LAYER);
	blockers.push({ part: cabinet.mesh, min: [3.48, 0.43, 1.35], max: [4.12, 1.09, 1.59] });
	const witness: Vec3 = [1.37, 1.42, 1.05];
	let importedWitness: Awaited<ReturnType<typeof importScreen>> | undefined;
	box([2.5, 0.35, 0], [5, 0.7, 0.06]);
	box([2.5, 3.5, 0], [5, 3, 0.06]);
	box([0.55, 1.35, 0], [1.1, 1.3, 0.06]);
	box([4.45, 1.35, 0], [1.1, 1.3, 0.06]);
	const temporary = box([2.5, 1.35, 0], [3.9, 1.3, 0.06]);
	let mode: 'sealed' | 'cutout' | 'open' = 'sealed';
	let screens: Awaited<ReturnType<typeof importScreen>>[] = [];
	let disposed = false;
	function setMode(next: typeof mode) {
		mode = next;
		temporary.visible = screens.length === 0 && mode === 'sealed';
		if (screens[0]) screens[0].root.visible = mode === 'sealed';
		if (screens[1]) screens[1].root.visible = mode === 'cutout';
	}
	async function load() {
		const opaque = await importScreen(resources, false);
		if (disposed) { opaque.release(); return; }
		const cutout = await importScreen(resources, true);
		if (disposed) { opaque.release(); cutout.release(); return; }
		const furnishing = await importScreen(resources, false, witness, 0.64, 0.64, true);
		if (disposed) { opaque.release(); cutout.release(); furnishing.release(); return; }
		importedWitness = furnishing;
		for (const mesh of meshesOf(furnishing.root)) mesh.layers.enable(PATCH_LAYER);
		root.add(furnishing.root);
		blockers.push({
			part: furnishing.root,
			min: [witness[0] - 0.32, witness[1] - 0.32, witness[2] - 1e-6],
			max: [witness[0] + 0.32, witness[1] + 0.32, witness[2] + 1e-6],
		});
		screens = [opaque, cutout];
		for (const screen of screens) root.add(screen.root);
		const [x, y, z] = SCREEN_CENTER;
		const min: Vec3 = [x - SCREEN_WIDTH / 2, y - SCREEN_HEIGHT / 2, z - 1e-6];
		const max: Vec3 = [x + SCREEN_WIDTH / 2, y + SCREEN_HEIGHT / 2, z + 1e-6];
		blockers.push({ part: opaque.root, min, max });
		blockers.push({ part: cutout.root, min: [x, min[1], min[2]], max });
		setMode(mode);
	}

	const patches: Patch[] = [
		{ name: 'exposed', point: [7, 0.005, 2], level: 0 },
		{ name: 'near', point: [2.5, 0.005, 0.7], level: 0 },
		{ name: 'recess', point: [2.5, 0.005, 3.2], level: 0 },
		{ name: 'upper', point: [2.5, 2.535, 2], level: 1 },
		{ name: 'ceiling-seam', point: [4.57, 2.535, 2.3], level: 1 },
		{ name: 'to-window', point: [2.5, 0.8, 0.85], level: 0, normal: [0, 0, -1] },
		{ name: 'away-from-window', point: [2.5, 0.8, 0.851], level: 0, normal: [0, 0, 1] },
		{ name: 'native-shell', point: [2.45, 1.15, 3.97], level: 0, normal: [0, 0, -1], built: true },
		{ name: 'native-furnishing', point: [3.8, 0.76, 1.35], level: 0, normal: [0, 0, -1], built: true },
		{ name: 'imported-furnishing', point: witness, level: 0, normal: [0, 0, -1], built: true },
	];
	if (penetrating) {
		patches.push(
			{ name: 'continuous-floor-seam', point: [4.65, 0, 2.1], level: 0, built: true },
			{ name: 'continuous-wall-seam', point: [4.65, 1.65, 3.97], level: 0, normal: [0, 0, -1], built: true },
			{ name: 'continuous-wall-outside', point: [5.38, 1.65, 3.97], level: 0, normal: [0, 0, -1], built: true },
		);
	}
	for (const patch of patches) {
		if (patch.built) continue;
		const shape = new PlaneGeometry(PATCH_SIZE, PATCH_SIZE);
		owned.push(shape);
		const mesh = new Mesh(shape, finish.material);
		if (patch.normal) mesh.rotation.y = patch.normal[2] < 0 ? Math.PI : 0;
		else mesh.rotation.x = -Math.PI / 2;
		mesh.position.set(...patch.point);
		mesh.layers.enable(PATCH_LAYER);
		root.add(mesh);
	}
	return {
		root, patches, blockers, load, setMode,
		dispose() {
			disposed = true;
			form.release();
			cabinet.release();
			importedWitness?.release();
			for (const screen of screens) screen.release();
			for (const item of owned) item.dispose();
			finish.release();
		},
	};
}

export async function readPatches(
	renderer: WebGPURenderer,
	scene: Scene,
	patches: readonly Patch[],
	sky: SceneGeographicSky,
) {
	const product = cachedGeographicOpticalProduct(sky);
	const result: Record<string, { mean: number; median: number; p95: number; }> = {};
	const target = new RenderTarget(PIXELS, PIXELS, { type: FloatType });
	const camera = new OrthographicCamera(-PATCH_SIZE / 2, PATCH_SIZE / 2, PATCH_SIZE / 2, -PATCH_SIZE / 2, 0.001, 0.9);
	camera.layers.set(PATCH_LAYER);
	camera.up.set(0, 0, -1);
	camera.coordinateSystem = renderer.coordinateSystem;
	camera.updateProjectionMatrix();
	const look = new Vector3();
	const normal = new Vector3();
	try {
		for (const patch of patches) {
			camera.position.set(...patch.point);
			normal.set(...(patch.normal ?? [0, 1, 0]));
			camera.up.set(0, patch.normal ? 1 : 0, patch.normal ? 0 : -1);
			camera.position.addScaledVector(normal, 0.5);
			camera.lookAt(look.set(...patch.point));
			camera.updateMatrixWorld(true);
			const saved = saveRenderer(renderer);
			const background = scene.background;
			const fog = scene.fog;
			try {
				scene.background = null;
				scene.fog = null;
				renderer.toneMapping = NoToneMapping;
				renderer.setClearColor(0, 0);
				renderer.setRenderTarget(target);
				renderer.render(scene, camera);
			} finally {
				restoreRenderer(renderer, saved);
				scene.background = background;
				scene.fog = fog;
			}
			const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, PIXELS, PIXELS);
			const values: number[] = [];
			for (let p = 0; p < pixels.length; p += 4) {
				values.push(Math.PI * (0.2126 * pixels[p]! + 0.7152 * pixels[p+1]! + 0.0722 * pixels[p+2]!));
			}
			values.sort((a, b) => a - b);
			result[patch.name] = {
				mean: values.reduce((a, b) => a + b, 0) / values.length,
				median: values[Math.floor(0.5 * values.length)]!,
				p95: values[Math.floor(0.95 * values.length)]!,
			};
		}
	} finally {
		target.dispose();
	}
	return { result, openSky: product?.skyIrradiance };
}
