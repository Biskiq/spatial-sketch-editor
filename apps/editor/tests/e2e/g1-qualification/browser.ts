/**
 * G1 production witness, per backend (WebGPU and the WebGL2 compatibility
 * backend of the same WebGPURenderer).
 *
 * Authored Scene lights go through the production path — `describeSceneLights`
 * → the Canvas light store → the light representation — and the floor's linear
 * radiance is read back and compared with exact references:
 *
 * - an Area panel lights a Lambert floor (F0 = 0) with Lᵒ = ρ · Lᵥ · F, F the
 *   exact form factor of the rectangle (`polygonFormFactor`);
 * - the luminous face is invisible from behind (one-sided) and shows its own
 *   scene-linear radiance from below, the same value the LTC source emits;
 * - a profiled Point previews as the isotropic Point of equal flux, I = Φ/4π.
 *
 * Raster RectAreaLight is unshadowed; settled shadows belong to D1 and the G1
 * estimator (`d1-integration.test.ts`, `estimator.test.ts`).
 */
import {
	AgXToneMapping,
	FloatType,
	LinearSRGBColorSpace,
	Mesh,
	MeshPhysicalMaterial,
	NoToneMapping,
	OrthographicCamera,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	RenderTarget,
	Scene,
	Vector3,
	type Camera,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { SceneLightEntity } from '@portfolio/project-model/scene';
import { integrateTable, type PhotometricTable } from '@portfolio/project-model/photometry';
import { createLightStore } from '$lib/render/resources/light-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { describeSceneLights, resolveSceneLight } from '$lib/render/scene-light-description';
import { createSceneLightRepresentation } from '$lib/render/scene-light-representation';
import { createAreaLightFaces } from '$lib/render/area-light-faces';
import { installAreaLightTables } from '$lib/render/renderer-backend';
import { polygonFormFactor, rectCorners } from '$lib/render/emitters/polygon';
import { rectFromFrame, type Vec3 } from '$lib/render/emitters/sampling';
import type { RuntimeScene } from '@portfolio/project-model/scene';

const W = 240;
const H = 160;
const HALF_X = 3;
const HALF_Z = 2;

const PANEL: Extract<SceneLightEntity, { light: 'area' }> = {
	kind: 'light',
	light: 'area',
	id: 'panel',
	name: 'Panel',
	color: '#ffffff',
	width: 1.2,
	height: 0.6,
	flux: { unit: 'lm', value: 2000 },
	castShadow: true,
	position: [0, 2, 0],
	rotation: [-Math.PI / 2, 0, 0],
};

const TABLE: PhotometricTable = {
	format: 'lm63-type-c',
	vertical: [0, 30, 60, 90, 180],
	horizontal: [0],
	candela: [[600, 520, 260, 40, 0]],
	multiplier: 1,
	license: 'CC0 synthetic',
};

const PENDANT: Extract<SceneLightEntity, { light: 'point' }> = {
	kind: 'light',
	light: 'point',
	id: 'pendant',
	name: 'Pendant',
	color: '#ffffff',
	intensity: 300,
	profile: { table: TABLE },
	castShadow: false,
	position: [0, 2, 0],
	rotation: [-Math.PI / 2, 0, 0],
};

const runtime = (entities: SceneLightEntity[]) =>
	({ textures: [], materials: [], entities, objects: [] }) as unknown as RuntimeScene;

function readerFor(renderer: WebGPURenderer, flipY: boolean) {
	const target = new RenderTarget(W, H, {
		type: FloatType,
		format: RGBAFormat,
		colorSpace: LinearSRGBColorSpace,
		depthBuffer: true,
		samples: 0,
	});
	return async (scene: Scene, camera: Camera): Promise<Float32Array> => {
		renderer.setRenderTarget(target);
		await renderer.render(scene, camera);
		const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, H)) as Float32Array;
		renderer.setRenderTarget(null);
		if (!flipY) return new Float32Array(raw);
		const out = new Float32Array(W * H * 4);
		for (let y = 0; y < H; y += 1) out.set(raw.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
		return out;
	};
}

/** The floor point seen at the centre of the texel nearest (x, z) by `camera`, and that texel's red value. */
function texel(pixels: Float32Array, camera: Camera, x: number, z: number) {
	const ndc = new Vector3(x, 0, z).project(camera);
	const col = Math.min(W - 1, Math.max(0, Math.floor(((ndc.x + 1) / 2) * W)));
	const row = Math.min(H - 1, Math.max(0, Math.floor(((1 - ndc.y) / 2) * H)));
	const u = ((col + 0.5) / W) * 2 - 1;
	const v = 1 - ((row + 0.5) / H) * 2;
	const near = new Vector3(u, v, -1).unproject(camera);
	const far = new Vector3(u, v, 1).unproject(camera);
	const t = near.y / (near.y - far.y);
	const at: Vec3 = [near.x + t * (far.x - near.x), 0, near.z + t * (far.z - near.z)];
	return { at, value: pixels[(row * W + col) * 4]! };
}

function world(entities: SceneLightEntity[]) {
	const scene = new Scene();
	const floor = new Mesh(
		new PlaneGeometry(2 * HALF_X + 2, 2 * HALF_Z + 2),
		new MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0, specularIntensity: 0 }),
	);
	floor.rotation.x = -Math.PI / 2;
	scene.add(floor);
	const representation = createSceneLightRepresentation({ lights: createLightStore() });
	const faces = createAreaLightFaces({ materials: createMaterialStore() });
	const description = describeSceneLights(runtime(entities));
	representation.update(description);
	faces.update(description, (id) => representation.lightOf(id));
	scene.add(representation.object3d);
	return {
		scene,
		dispose() {
			faces.dispose();
			representation.dispose();
		},
	};
}

const relative = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-12);

async function run(): Promise<Record<string, unknown>> {
	const t0 = performance.now();
	const requested = new URLSearchParams(window.location.search).get('backend') === 'webgl2' ? 'webgl2' : 'webgpu';
	const renderer = new WebGPURenderer({ antialias: false, forceWebGL: requested === 'webgl2' });
	renderer.setSize(640, 400);
	renderer.setPixelRatio(1);
	renderer.toneMapping = NoToneMapping;
	// The product renderer installs these; this harness builds its own renderer.
	installAreaLightTables();
	document.body.appendChild(renderer.domElement);
	await renderer.init();
	const backend = (renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend ? 'webgl2' : 'webgpu';
	const read = readerFor(renderer, backend === 'webgl2');

	// Orthographic view of the floor, tilted 20° off the normal: r187's orthographic
	// view direction is the constant +Z, so a view straight down the floor normal
	// collapses the LTC tangent frame (V ∥ N) to zero. The diffuse form factor is
	// independent of V, so the tilt changes only which floor point a texel sees.
	const top = new OrthographicCamera(-HALF_X, HALF_X, HALF_Z, -HALF_Z, 0.1, 20);
	top.position.set(0, 5 * Math.cos(0.35), 5 * Math.sin(0.35));
	top.lookAt(0, 0, 0);
	top.updateMatrixWorld(true);
	top.updateProjectionMatrix();

	// 1. Area: floor radiance against ρ L F.
	const area = world([PANEL]);
	const descriptor = resolveSceneLight(PANEL);
	if (descriptor.kind !== 'area') throw new Error('panel');
	const rect = rectFromFrame([0, 2, 0], [1, 0, 0], [0, 0, -1], PANEL.width, PANEL.height);
	const corners = rectCorners(rect);
	const pixels = await read(area.scene, top);
	const areaRows = [
		[0, 0],
		[0.4, 0.2],
		[1, 0],
		[1.8, -0.6],
		[2.6, 1.2],
		[-2.2, -1.4],
	].map(([x, z]) => {
		const { at, value } = texel(pixels, top, x!, z!);
		const exact = descriptor.luminance * polygonFormFactor(at, [0, 1, 0], corners, [0, -1, 0]);
		return { at, raster: value, exact, relative: relative(value, exact) };
	});
	const areaWorst = Math.max(...areaRows.map((row) => row.relative));

	// 2. The luminous face: hidden from above (one-sided), its emission from below.
	const below = new OrthographicCamera(-0.2, 0.2, 0.2, -0.2, 0.01, 5);
	below.position.set(0, 0.5, 0);
	below.up.set(0, 0, -1);
	below.lookAt(0, 3, 0);
	below.updateMatrixWorld(true);
	const face = await read(area.scene, below);
	const faceValue = face[(Math.floor(H / 2) * W + Math.floor(W / 2)) * 4]!;
	const facePanel = descriptor.panel[0];
	// Directly under the panel the floor itself is the exact value: no face occludes it from above.
	const centre = areaRows[0]!;

	// 3. Profiled Point preview: the equal-flux isotropic Point.
	const pendant = world([PENDANT]);
	const flux = (PENDANT.intensity * integrateTable(TABLE)) / 600;
	const isotropic = flux / (4 * Math.PI);
	const pendantPixels = await read(pendant.scene, top);
	const pendantRows = [
		[0, 0],
		[1, 0.5],
		[-2, 1],
	].map(([x, z]) => {
		const { at, value } = texel(pendantPixels, top, x!, z!);
		const d2 = at[0] ** 2 + 4 + at[2] ** 2;
		const exact = ((isotropic / Math.max(d2, 0.01)) * (2 / Math.sqrt(d2))) / Math.PI;
		return { at, raster: value, exact, relative: relative(value, exact) };
	});
	const pendantWorst = Math.max(...pendantRows.map((row) => row.relative));

	// 4. Cost: the Area against an equal-flux Point on the same floor, per frame.
	const timing = async (scene: Scene) => {
		for (let i = 0; i < 5; i++) await read(scene, top);
		const start = performance.now();
		for (let i = 0; i < 30; i++) await read(scene, top);
		return (performance.now() - start) / 30;
	};
	const { profile: _profile, ...plainPendant } = PENDANT;
	const equalPoint = world([{ ...plainPendant, intensity: PANEL.flux.value / (4 * Math.PI) }]);
	const areaMs = await timing(area.scene);
	const pointMs = await timing(equalPoint.scene);

	// A perspective frame for the record.
	const frames: Record<string, string> = {};
	const eye = new PerspectiveCamera(50, 640 / 400, 0.1, 40);
	eye.position.set(3.2, 1.4, 3.6);
	eye.lookAt(0, 0.8, 0);
	const both = world([PANEL, { ...PENDANT, position: [-1.8, 2.2, 0.4] }]);
	renderer.setRenderTarget(null);
	renderer.toneMapping = AgXToneMapping;
	renderer.toneMappingExposure = 0.04;
	await renderer.render(both.scene, eye);
	renderer.toneMapping = NoToneMapping;
	frames.area = renderer.domElement.toDataURL('image/png').slice('data:image/png;base64,'.length);

	const checks = {
		areaMatchesFormFactor: areaWorst < 0.02,
		faceOneSided: relative(centre.raster, centre.exact) < 0.02,
		// The face carries the panel's radiance as a scene-linear colour (no 8-bit
		// sRGB round trip), so under NoToneMapping it reads its luminance exactly.
		faceShowsRadiance: Math.abs(faceValue / Math.max(facePanel, 1e-9) - 1) < 1e-3,
		profilePreviewEqualFlux: pendantWorst < 0.01,
	};
	for (const item of [area, pendant, equalPoint, both]) item.dispose();
	return {
		backend,
		elapsedMs: Math.round(performance.now() - t0),
		checks,
		area: { luminance: descriptor.luminance, worstRelative: areaWorst, rows: areaRows },
		face: { measured: faceValue, panel: facePanel },
		profile: { flux, isotropicCandela: isotropic, worstRelative: pendantWorst, rows: pendantRows },
		costMs: { area: areaMs, equalFluxPoint: pointMs, ratio: areaMs / pointMs },
		frames,
	};
}

declare global {
	interface Window {
		g1Qual: { run: () => Promise<Record<string, unknown>> };
	}
}
window.g1Qual = { run };
