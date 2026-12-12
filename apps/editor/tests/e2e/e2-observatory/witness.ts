import {
	Scene,
	Mesh,
	PlaneGeometry,
	PerspectiveCamera,
	FloatType,
	RenderTarget,
	WebGPURenderer,
} from 'three/webgpu';
import { CRAFT_SURFACE_SPECIMENS } from '@portfolio/project-model/materials';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createLightStore } from '$lib/render/resources/light-store';
import { buildCraftSurfaceMaterialPlan } from '$lib/render/materials/craft-surface-plan';
import { resolveGeographicOpticalProduct } from '$lib/render/geographic-environment';
import { createAerialPerspective } from '$lib/render/aerial-perspective';
import { films } from '$lib/render/resources/craft-surface-tsl';
import { bindCloud } from '$lib/render/weather/light';
import { fogView } from '$lib/render/weather/playback';
import { bakeWeather } from '$lib/render/weather/bake';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
async function run() {
	const renderer = new WebGPURenderer({ forceWebGL: location.search === '?webgl2' });
	await renderer.init();
	const backend = (renderer.backend as unknown as { isWebGPUBackend: boolean }).isWebGPUBackend
		? 'webgpu'
		: 'webgl2';
	const scene = new Scene(),
		camera = new PerspectiveCamera(45, 1, 0.1, 100);
	camera.position.set(0, 4, 0.1);
	camera.lookAt(0, 0, 0);
	const store = createMaterialStore(),
		lights = createLightStore();
	const plan = buildCraftSurfaceMaterialPlan({
		...CRAFT_SURFACE_SPECIMENS.ceramic,
		wettable: { uptake: 1, porous: true },
	});
	const lease = store.acquire({
		kind: 'standard',
		color: '#ffffff',
		roughness: plan.roughness,
		metalness: 0,
		craftSurface: plan,
	});
	const floor = new Mesh(new PlaneGeometry(6, 6), lease.material);
	floor.rotation.x = -Math.PI / 2;
	scene.add(floor);
	// Two pixels wide at this depth. A foreground rail must not inherit the
	// lamp bank sampled immediately beside it.
	const rail = new Mesh(new PlaneGeometry(0.07, 2), lease.material);
	rail.rotation.x = -Math.PI / 2;
	rail.position.y = 2.5;
	scene.add(rail);
	const layer = {
		base: 400,
		top: 600,
		originX: 0,
		originZ: 0,
		phaseX: 0,
		phaseZ: 0,
		coverage: 0.5,
		opticalDepth: 3,
		seed: 7,
		precipitation: 1,
	};
	const product = resolveGeographicOpticalProduct(
		geographicSkyFrom({
			site: { latitude: 43, longitude: -79, elevation: 70, northBearing: 0 },
			instant: { utcSeconds: Date.UTC(2025, 5, 21, 17) / 1000, offsetMinutes: 0 },
			clouds: layer,
		}),
		'coarse',
	);
	const light = lights.acquire({
		kind: 'sun',
		color: '#ffffff',
		intensity: 10,
		castShadow: false,
		position: [0, 1, 1],
		target: [0, 0, 0],
		shadow: {
			mapSize: 512,
			bias: 0,
			normalBias: 0,
			radius: 1,
			camera: { left: -4, right: 4, top: 4, bottom: -4, near: 0.1, far: 10 },
		},
	});
	bindCloud(light.light, layer, [0, Math.SQRT1_2, Math.SQRT1_2]);
	scene.add(light.light);
	const bank = fogView();
	const aerial = createAerialPerspective({
		table: product.aerial,
		groundRadiance: product.groundRadiance,
		siteElevationMeters: 70,
		storageExponent: 0,
		bank,
	});
	Object.assign(scene, { fogNode: aerial.fogNode });
	const target = new RenderTarget(32, 32, { type: FloatType });
	renderer.setRenderTarget(target);
	async function read() {
		renderer.render(scene, camera);
		const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, 32, 32)) as Float32Array;
		return [8, 24, 16, 17].map((x) => raw[(16 * 32 + x) * 4]!);
	}
	const dry = await read();
	const roof = new Mesh(new PlaneGeometry(3, 6));
	roof.rotation.x = -Math.PI / 2;
	roof.position.set(-1.5, 2, 0);
	roof.updateMatrixWorld();
	floor.updateMatrixWorld();
	const optical = new OpticalScene();
	const { update } = await createOpticalCapture()(
		[floor, roof],
		{ project: 'e2', acceptance: 1, assets: 0, source: 1 },
		null,
	);
	if (optical.install(update).status !== 'installed') throw Error('capture');
	const { sample: _, ...field } = product.field;
	const baked = await bakeWeather(
		optical,
		{
			sky: { field },
			lights: [{ kind: 'point', position: [1, 1, 0], intensity: [10, 8, 6], key: 'lamp' }],
			key: 'e2',
			fog: [
				{
					id: 'bank',
					center: [0, 1, 0],
					halfSize: [2, 0.75, 2],
					yaw: 0,
					density: 0.5,
					albedo: [1, 1, 1],
					g: 0,
				},
			],
		},
		new Set(update.materials.map((m) => m.id)),
		false,
		async () => false,
	);
	films.get(lease.material)?.set(baked?.rain);
	const wet = await read();
	bank.set(baked?.fog);
	const fog = await read();
	const idle = await read();
	bank.set(undefined);
	const restored = await read();
	const ok =
		fog.every((v, i) => v === idle[i]) &&
		Math.abs(wet[2]! - fog[2]!) < 1e-5 &&
		Math.abs(wet[3]! - fog[3]!) > 1e-4 &&
		Math.abs(wet[0]! - dry[0]!) < 1e-5 &&
		Math.abs(wet[1]! - dry[1]!) > 1e-4 &&
		Math.abs(wet[1]! - fog[1]!) > 1e-4 &&
		Math.abs(restored[1]! - wet[1]!) < 1e-5;
	bank.dispose();
	aerial.dispose();
	rail.geometry.dispose();
	target.dispose();
	lease.release();
	store.dispose();
	lights.dispose();
	renderer.dispose();
	return { backend, dry, wet, fog, restored, ok };
}
Object.assign(window, { witness: run() });
