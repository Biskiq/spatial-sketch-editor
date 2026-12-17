/**
 * X2 · browser qualification harness for miniature optics and the Living Maquette.
 *
 * Every frame goes through the production renderer factory, FramePresenter,
 * mixed-pass DoF path, thin-lens resolver and C1 miniature material variant.
 * The scene owns only test geometry: a focus plane with off-centre markers,
 * near/far edge bars, focused and defocused railings, a bright HDR print and a
 * movable/relightable lit model. Measurements are taken from the real canvas.
 */
import {
	AmbientLight,
	BoxGeometry,
	Color,
	DirectionalLight,
	Group,
	Mesh,
	PerspectiveCamera,
	PlaneGeometry,
	Scene,
	Vector3,
} from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { vec3 } from 'three/tsl';
import { DEFAULT_SOLID_WOOD_RECIPE } from '@portfolio/project-model/materials';
import type { ScenePresentation } from '@portfolio/project-model/scene';
import {
	createProductRenderer,
	initProductRenderer,
	rawRenderOf,
	rendererBackendOf,
} from '$lib/render/renderer-backend';
import { createFramePresenter } from '$lib/render/presentation/frame-presenter';
import {
	lensBlurAtDepth,
	type LensCameraSample,
	type PresentationLensQualified,
} from '$lib/render/presentation/optics/thin-lens';
import { buildSolidWoodMaterialPlan } from '$lib/render/materials/solid-wood-plan';
import { miniatureSolidWoodPlan } from '$lib/render/presentation/miniature';
import { createMaterialStore } from '$lib/render/resources/material-store';

const WIDTH = 960;
const HEIGHT = 600;
const FOV = 50;
const CAMERA_Z = 6;
const CAMERA_Y = 1.4;
const FOCUS_METERS = 6;
const K = 0.05;
const N = 2;
const MAX_RADIUS_PX = 12;

const query = new URLSearchParams(location.search);
const forceWebGL = query.get('forceWebgl') === '1';

const canvas = document.createElement('canvas');
canvas.width = WIDTH;
canvas.height = HEIGHT;
document.body.appendChild(canvas);

const renderer = createProductRenderer(canvas, forceWebGL ? 'webgl2' : 'auto', 'stage');
await initProductRenderer(renderer);
renderer.setPixelRatio(1);
renderer.setSize(WIDTH, HEIGHT, false);
const backend = rendererBackendOf(renderer);
const raw = rawRenderOf(renderer);
const presenter = createFramePresenter({ renderer, rawRender: raw });

const scene = new Scene();
scene.background = new Color().setRGB(0.02, 0.022, 0.03);
const camera = new PerspectiveCamera(FOV, WIDTH / HEIGHT, 0.1, 60);
camera.position.set(0, CAMERA_Y, CAMERA_Z);
camera.up.set(0, 1, 0);
camera.lookAt(0, CAMERA_Y, 0);
camera.updateMatrixWorld(true);
camera.updateProjectionMatrix();
camera.layers.enable(1);

scene.add(new AmbientLight('#ffffff', 1.1));
const sun = new DirectionalLight('#fff1dc', 3.2);
sun.position.set(5, 7, 6);
scene.add(sun);
const fill = new DirectionalLight('#cfe0ff', 0.9);
fill.position.set(-6, 3, 4);
scene.add(fill);

function basic(r: number, g: number, b: number): MeshBasicNodeMaterial {
	const material = new MeshBasicNodeMaterial();
	material.colorNode = vec3(r, g, b);
	return material;
}
const DARK = basic(0.015, 0.015, 0.018);
const LIGHT = basic(0.82, 0.82, 0.82);
const BACKING = basic(0.78, 0.78, 0.78);
const WALL = basic(0.42, 0.45, 0.5);
const PRINT = basic(2.2, 2.2, 2.2);
const INK = basic(0.9, 0.05, 0.75);

function quad(
	parent: Group,
	x: number,
	y: number,
	z: number,
	w: number,
	h: number,
	material: MeshBasicNodeMaterial,
	renderOrder = 0,
): Mesh {
	const mesh = new Mesh(new PlaneGeometry(w, h), material);
	mesh.position.set(x, y, z);
	mesh.renderOrder = renderOrder;
	parent.add(mesh);
	return mesh;
}

function checker(parent: Group, cx: number, cy: number, z: number, size: number): void {
	const half = size / 2;
	quad(parent, cx - size / 4, cy + size / 4, z, half, half, LIGHT, 2);
	quad(parent, cx + size / 4, cy + size / 4, z, half, half, DARK, 2);
	quad(parent, cx - size / 4, cy - size / 4, z, half, half, DARK, 2);
	quad(parent, cx + size / 4, cy - size / 4, z, half, half, LIGHT, 2);
}

const dofGroup = new Group();
scene.add(dofGroup);

// Distant wall, mid-bright, so foreground railings and bright print read.
quad(dofGroup, 0, 1.4, -8.6, 30, 18, WALL);

// Focus plane z = 0 (depth 6 m): centre and off-centre checker markers.
const CENTRE_MARKER = { x: -1.678, y: 1.4, z: 0, size: 0.41 };
const CORNER_MARKER = { x: 1.959, y: 2.333, z: 0, size: 0.42 };
checker(dofGroup, CENTRE_MARKER.x, CENTRE_MARKER.y, CENTRE_MARKER.z, CENTRE_MARKER.size);
checker(dofGroup, CORNER_MARKER.x, CORNER_MARKER.y, CORNER_MARKER.z, CORNER_MARKER.size);

// Near edge bar plane z = 1.5 (depth 4.5 m): white panel, black vertical bar.
const NEAR = { x: -2.518, y: 1.4, z: 1.5, panel: 0.8, bar: 0.126 };
quad(dofGroup, NEAR.x, NEAR.y, NEAR.z + 0.01, NEAR.panel, 1.2, BACKING, 1);
quad(dofGroup, NEAR.x, NEAR.y, NEAR.z + 0.02, NEAR.bar, 0.95, DARK, 3);

// Far edge bar plane z = -8 (depth 14 m): larger in world metres for the same
// screen panel and bar.
const FAR = { x: -0.435, y: 1.4, z: -8, panel: 2.3, bar: 0.48 };
quad(dofGroup, FAR.x, FAR.y, FAR.z + 0.01, FAR.panel, 1.2, BACKING, 1);
quad(dofGroup, FAR.x, FAR.y, FAR.z + 0.02, FAR.bar, 0.95, DARK, 3);

// Bright HDR print on the distant wall (depth ~13.9 m) for halo measurement.
const PRINT_BOX = { x: 2.786, y: 1.4, z: -7.9, w: 1.29, h: 0.86 };
quad(dofGroup, PRINT_BOX.x, PRINT_BOX.y, PRINT_BOX.z, PRINT_BOX.w, PRINT_BOX.h, PRINT, 2);

// Sharp foreground railing at the focus plane: thin dark bars against wall.
const SHARP_RAILING = [2.15, 2.48, 2.81].map((x) => {
	const bar = quad(dofGroup, x, 1.4, 0, 0.04, 1.8, DARK, 4);
	return { x, topology: bar };
});

// Defocused foreground railing closer than focus: depth 3 m, clamped near CoC.
const FOREGROUND = { x: 1.771, y: 1.4, z: 3, w: 0.12, h: 0.9 };
quad(dofGroup, FOREGROUND.x, FOREGROUND.y, FOREGROUND.z + 0.01, FOREGROUND.w, FOREGROUND.h, DARK, 5);

// Authoring-ink proxy on layer 1 (protected overlay): never blurred.
const inkMesh = new Mesh(new PlaneGeometry(0.3, 0.16), INK);
inkMesh.position.set(0.75, 0.45, 0);
inkMesh.layers.set(1);
inkMesh.renderOrder = 100;
inkMesh.visible = false;
scene.add(inkMesh);

// Movable, relightable lit model (standard material, real lighting).
const modelGroup = new Group();
const model = new Mesh(
	new BoxGeometry(0.55, 0.3, 0.3),
	new MeshStandardNodeMaterial({ color: '#c58b5a', roughness: 0.62, metalness: 0 }),
);
modelGroup.add(model);
modelGroup.position.set(1.45, 0.12, -1.2);
scene.add(modelGroup);

// C1 solid-wood comparison boards for the material variant plate.
const materialGroup = new Group();
materialGroup.visible = false;
scene.add(materialGroup);
const materialStore = createMaterialStore();
const basePlan = buildSolidWoodMaterialPlan({ recipe: DEFAULT_SOLID_WOOD_RECIPE, memberKey: 'x2-board' });
const variantPlan = miniatureSolidWoodPlan(basePlan, 0.1);
const baseLease = materialStore.acquire({
	kind: 'standard',
	color: '#ffffff',
	roughness: 0.6,
	metalness: 0,
	solidWood: basePlan,
});
const variantLease = materialStore.acquire({
	kind: 'standard',
	color: '#ffffff',
	roughness: 0.6,
	metalness: 0,
	solidWood: variantPlan,
});
const boardGeometry = new BoxGeometry(1.25, 0.8, 0.14);
const baseBoard = new Mesh(boardGeometry, baseLease.material);
baseBoard.position.set(0, 1.4, 0);
materialGroup.add(baseBoard);
const variantBoard = new Mesh(boardGeometry.clone(), variantLease.material);
variantBoard.position.set(0, 1.4, 0);
materialGroup.add(variantBoard);

let mode: 'dof' | 'material' = 'dof';
let presentation: ScenePresentation | null = null;
let response: { kind: 'calibrated' } | { kind: 'spatial-v1'; exposureEV: number } = {
	kind: 'calibrated',
};
let inkEnabled = false;
let modelDx = 0;
let sunIntensity = 3.2;

function cameraSample(): LensCameraSample {
	return {
		projection: 'perspective',
		verticalFovDegrees: FOV,
		focusDistanceMeters: Math.hypot(
			0 - camera.position.x,
			CAMERA_Y - camera.position.y,
			0 - camera.position.z,
		),
		nearMeters: camera.near,
		farMeters: camera.far,
	};
}

function preset(name: string): ScenePresentation | null {
	switch (name) {
		case 'physical':
			return null;
		case 'architectural':
			return { kind: 'miniature', lookScale: 1, aperture: 0, halo: 0 };
		case 'illustrated':
			return {
				kind: 'illustrated',
				seed: 7,
				markMeters: 0.5,
				edge: 0.6,
				tone: 0.5,
				palette: 'warm-cool',
			};
		case 'miniature':
			return {
				kind: 'miniature',
				lookScale: K,
				focusMeters: FOCUS_METERS,
				aperture: N,
				halo: 0.7,
				sourceAngularScale: { kind: 'artistic', scale: 1.8 },
			};
		case 'miniatureAuto':
			return { kind: 'miniature', lookScale: K, aperture: N, halo: 0.7 };
		case 'miniatureHalo0':
			return { kind: 'miniature', lookScale: K, focusMeters: FOCUS_METERS, aperture: N, halo: 0 };
		case 'miniatureZeroAperture':
			return { kind: 'miniature', lookScale: K, focusMeters: FOCUS_METERS, aperture: 0, halo: 1 };
		case 'miniatureClamped':
			return { kind: 'miniature', lookScale: K, focusMeters: FOCUS_METERS, aperture: 0.8, halo: 0.7 };
		case 'miniatureMaterial':
			return { kind: 'miniature', lookScale: 0.1, aperture: 0, halo: 0 };
		default:
			throw new Error(`unknown preset ${name}`);
	}
}

function applyState(): void {
	presenter.setInkLayer(inkEnabled ? 1 : null);
	presenter.setResponse(response);
	presenter.setPresentation(presentation);
	presenter.setLens(cameraSample());
	inkMesh.visible = inkEnabled;
	dofGroup.visible = mode === 'dof';
	materialGroup.visible = mode === 'material';
	modelGroup.visible = mode === 'dof';
	modelGroup.position.x = 1.45 + modelDx;
	sun.intensity = sunIntensity;
	scene.updateMatrixWorld(true);
}

function drawNow(): void {
	applyState();
	presenter.draw(scene, camera, () => raw(scene, camera));
}

function frame(): Promise<void> {
	drawNow();
	return new Promise((resolveFrame) => {
		requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolveFrame, 20)));
	});
}

function project(x: number, y: number, z: number): { x: number; y: number } {
	const v = new Vector3(x, y, z).project(camera);
	return { x: (v.x * 0.5 + 0.5) * WIDTH, y: (0.5 - v.y * 0.5) * HEIGHT };
}

function projectedBox(cx: number, cy: number, z: number, w: number, h: number) {
	return {
		centre: project(cx, cy, z),
		topLeft: project(cx - w / 2, cy + h / 2, z),
		bottomRight: project(cx + w / 2, cy - h / 2, z),
	};
}

function predictions() {
	const lens = presenter.stats().lensResolution;
	const qualified = lens?.status === 'qualified' ? (lens as PresentationLensQualified) : null;
	const depths = [4.5, 6, 9, 14, 13.9].map((z) => ({
		zMeters: z,
		sample: qualified === null ? null : lensBlurAtDepth(qualified, z, HEIGHT),
	}));
	return { lens, depths };
}

const x2 = {
	ready: () => true,
	backend: () => backend,
	stats: () => presenter.stats(),
	predictions,
	markers: () => ({
		centre: projectedBox(CENTRE_MARKER.x, CENTRE_MARKER.y, CENTRE_MARKER.z, CENTRE_MARKER.size, CENTRE_MARKER.size),
		corner: projectedBox(CORNER_MARKER.x, CORNER_MARKER.y, CORNER_MARKER.z, CORNER_MARKER.size, CORNER_MARKER.size),
		near: projectedBox(NEAR.x, NEAR.y, NEAR.z, NEAR.panel, 1.2),
		far: projectedBox(FAR.x, FAR.y, FAR.z, FAR.panel, 1.2),
		print: projectedBox(PRINT_BOX.x, PRINT_BOX.y, PRINT_BOX.z, PRINT_BOX.w, PRINT_BOX.h),
		sharpRailing: SHARP_RAILING.map((bar) => projectedBox(bar.x, 1.4, 0, 0.04, 1.8)),
		foreground: projectedBox(FOREGROUND.x, FOREGROUND.y, FOREGROUND.z, FOREGROUND.w, FOREGROUND.h),
		ink: projectedBox(0.75, 0.45, 0, 0.3, 0.16),
		model: project(1.45 + modelDx, 0.12, -1.2),
	}),
	camera: () => ({
		fov: FOV,
		position: camera.position.toArray(),
		near: camera.near,
		far: camera.far,
		width: WIDTH,
		height: HEIGHT,
		focusMeters: FOCUS_METERS,
	}),
	set: async (name: string) => {
		mode = 'dof';
		presentation = preset(name);
		await frame();
		return presenter.stats();
	},
	setMaterialMode: async (variant: 'base' | 'variant' | 'physical') => {
		mode = 'material';
		// One board at a time: the base plan at architectural scale, or the
		// C1 miniature plan. Both compare at zero aperture.
		presentation =
			variant === 'base'
				? { kind: 'miniature', lookScale: 1, aperture: 0, halo: 0 }
				: variant === 'variant'
					? preset('miniatureMaterial')
					: null;
		baseBoard.visible = variant !== 'variant';
		variantBoard.visible = variant === 'variant';
		await frame();
		return presenter.stats();
	},
	setInk: async (enabled: boolean) => {
		inkEnabled = enabled;
		await frame();
		return presenter.stats();
	},
	setResponse: async (kind: 'calibrated' | 'spatial') => {
		response = kind === 'calibrated' ? { kind: 'calibrated' } : { kind: 'spatial-v1', exposureEV: 0 };
		await frame();
		return presenter.stats();
	},
	moveModel: async (dx: number) => {
		modelDx = dx;
		await frame();
		return { model: project(1.45 + modelDx, 0.12, -1.2), presentation: presentation?.kind ?? null };
	},
	relight: async (intensity: number) => {
		sunIntensity = intensity;
		await frame();
		return { sunIntensity };
	},
	saveWorld: (slot: string) => {
		const state = { presentation, response, modelDx, sunIntensity };
		localStorage.setItem(`x2-qualification-world:${slot}`, JSON.stringify(state));
		return state;
	},
	restoreWorld: async (slot: string) => {
		const rawState = localStorage.getItem(`x2-qualification-world:${slot}`);
		if (rawState === null) throw new Error(`no saved World in slot ${slot}`);
		const state = JSON.parse(rawState) as {
			presentation: ScenePresentation | null;
			response: typeof response;
			modelDx: number;
			sunIntensity: number;
		};
		mode = 'dof';
		inkEnabled = false;
		presentation = state.presentation;
		response = state.response;
		modelDx = state.modelDx;
		sunIntensity = state.sunIntensity;
		await frame();
		return { state, stats: presenter.stats() };
	},
	orbit: async (degrees: number) => {
		const radians = (degrees * Math.PI) / 180;
		camera.position.set(Math.sin(radians) * FOCUS_METERS, CAMERA_Y, Math.cos(radians) * FOCUS_METERS);
		camera.up.set(0, 1, 0);
		camera.lookAt(0, CAMERA_Y, 0);
		camera.updateMatrixWorld(true);
		await frame();
		return presenter.stats();
	},
	resetPose: async () => {
		camera.position.set(0, CAMERA_Y, CAMERA_Z);
		camera.up.set(0, 1, 0);
		camera.lookAt(0, CAMERA_Y, 0);
		camera.updateMatrixWorld(true);
		await frame();
		return presenter.stats();
	},
	resize: async (width: number, height: number) => {
		renderer.setPixelRatio(1);
		renderer.setSize(width, height, false);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		await frame();
		return presenter.stats();
	},
	clearSaved: () => {
		for (const slot of ['architectural', 'miniature', 'illustrated']) {
			localStorage.removeItem(`x2-qualification-world:${slot}`);
		}
	},
	render: async () => {
		await frame();
		return presenter.stats();
	},
};

declare global {
	interface Window {
		x2: typeof x2;
	}
}
window.x2 = x2;
