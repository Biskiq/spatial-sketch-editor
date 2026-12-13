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
	DataUtils,
	DirectionalLight,
	FloatType,
	Group,
	LinearSRGBColorSpace,
	Mesh,
	MeshLambertMaterial,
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
import { bindSkylightMaterial, createSkylightReceiver } from '$lib/render/skylight/receiver';
import { integrateAtlas, tileOffset } from '$lib/render/skylight/atlas';
import {
	ATLAS_COLUMNS,
	DIRECTION_COUNT,
	IRRADIANCE_SIZE,
	sitePosition,
	type SiteGrid,
} from '$lib/render/skylight/sampling';
import { uniformSky } from '../d1-qualification/fixtures';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { punctualSources } from '$lib/render/diffuse/binding';
import { opticalWorld } from '../d1-qualification/world';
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

/**
 * Shading-response probe, on the production receiver binding.
 *
 * `bank` installs a constant irradiance into the display bank; `direct` installs
 * a constant signed correction into the direct-response bank. A directional light
 * of the same irradiance, or the analytic `E·ρ/π`, is the reference. The probe
 * therefore measures the two separate response laws the Stage actually applies:
 * the environment's indirect response and the direct-response channel.
 */
const PROBE_GRID: SiteGrid = {
	origin: [-1, 0, -1],
	dimensions: [3, 2, 3],
	spacing: 1,
	count: 18,
	bounds: { min: [-1, 0, -1], max: [1, 1, 1] },
	far: 5,
};
/** The one active site, one cell above the floor: the lattice rejects a
 * coplanar site, so a receiver reads the active layer above it (as LF5 does). */
const PROBE_SITE = 10;

/** A uniform sky of radiance `E/π` produces irradiance `E` on every normal. */
function probeAtlas(E: number) {
	const depth = new Float32Array(DIRECTION_COUNT).fill(1);
	const hit = new Uint8Array(DIRECTION_COUNT);
	const sites = Array.from({ length: PROBE_GRID.count }, (_, index) => ({
		origin: sitePosition(PROBE_GRID, index),
		active: index === PROBE_SITE,
		depth,
		hit,
	}));
	return integrateAtlas({ grid: PROBE_GRID, sites, sky: uniformSky(E / Math.PI) });
}

/** One constant value in every texel of the probe's one active site. */
function constantTiles(value: number) {
	const stride = IRRADIANCE_SIZE + 2;
	const tiles = new Uint16Array(4 * ATLAS_COLUMNS * stride ** 2);
	const half = DataUtils.toHalfFloat(value);
	for (let texel = 0; texel < stride ** 2; texel++) {
		const offset = 4 * tileOffset(PROBE_SITE, texel, stride);
		tiles[offset] = tiles[offset + 1] = tiles[offset + 2] = half;
		tiles[offset + 3] = DataUtils.toHalfFloat(1);
	}
	return tiles;
}

type ProbeMaterial = 'lambert' | 'matte-physical' | 'c2-dielectric';

function probeScene(material: ProbeMaterial) {
	const base =
		material === 'lambert'
			? new MeshLambertMaterial()
			: new MeshPhysicalMaterial({
					roughness: material === 'c2-dielectric' ? 0.6 : 1,
					metalness: 0,
					specularIntensity: material === 'c2-dielectric' ? 1 : 0,
				});
	base.color.setRGB(0.5, 0.5, 0.5);
	return base;
}

async function responseProbe(
	renderer: WebGPURenderer,
	read: (scene: Scene, camera: Camera) => Promise<Float32Array>,
	top: OrthographicCamera,
) {
	const valueAt = async (scene: Scene) => texel(await read(scene, top), top, 0, 0).value;
	const boundScene = (
		receiver: ReturnType<typeof createSkylightReceiver>,
		kind: ProbeMaterial,
	) => {
		const scene = new Scene();
		const bound = bindSkylightMaterial(probeScene(kind), receiver, 'g1-response-probe');
		const floor = new Mesh(new PlaneGeometry(2, 2), bound);
		floor.rotation.x = -Math.PI / 2;
		scene.add(floor);
		return scene;
	};
	const lightScene = (kind: ProbeMaterial, E: number) => {
		const scene = new Scene();
		const floor = new Mesh(new PlaneGeometry(2, 2), probeScene(kind));
		floor.rotation.x = -Math.PI / 2;
		scene.add(floor);
		const light = new DirectionalLight(0xffffff, E);
		light.position.set(0, 1, 0);
		scene.add(light);
		return scene;
	};
	/** One receiver, one constant environment and/or correction value. */
	const bankValue = async (kind: ProbeMaterial, E: number, D: number) => {
		const receiver = createSkylightReceiver();
		const scene = boundScene(receiver, kind);
		const atlas = probeAtlas(E);
		receiver.install(PROBE_GRID, atlas);
		receiver.installDisplay({
			irradiance: constantTiles(E),
			exponent: 0,
			direct: D === 0 ? undefined : { irradiance: constantTiles(D), exponent: 0 },
		});
		const value = await valueAt(scene);
		receiver.dispose();
		return value;
	};

	const E = 4;
	// A positive correction keeps the isolated probe representable in a float
	// target (the signed bank itself is exercised by the Stage witness, where the
	// raster preview keeps the sum non-negative).
	const D = 1.5;
	const rho = 0.5;
	const diffuse = (value: number) => (value * rho) / Math.PI;
	// A bare, unbound floor and directional light: the read path and light work
	// even if a receiver scene does not.
	const bareScene = new Scene();
	{
		const floor = new Mesh(new PlaneGeometry(6, 4), new MeshLambertMaterial());
		floor.rotation.x = -Math.PI / 2;
		bareScene.add(floor);
		const light = new DirectionalLight(0xffffff, E);
		light.position.set(0, 1, 0);
		bareScene.add(light);
		bareScene.add(light.target);
	}
	const bare = await valueAt(bareScene);
	const environment: Record<string, number> = {};
	const direct: Record<string, number> = {};
	for (const kind of ['lambert', 'matte-physical', 'c2-dielectric'] as const) {
		const measured = await bankValue(kind, E, 0);
		environment[kind] = measured / diffuse(E);
		environment[`${kind}Measured`] = measured;
		if (kind !== 'c2-dielectric') {
			const reference = await valueAt(lightScene(kind, E));
			environment[`${kind}Directional`] = measured / reference;
			environment[`${kind}Reference`] = reference;
		}
		const correction = await bankValue(kind, 0, D);
		direct[kind] = correction / diffuse(D);
	}
	// The two banks add, each with its own response: the environment bank takes
	// the indirect factor, the correction takes the direct ρ/π. (A shared
	// response would be a defect, not additivity.)
	const together = await bankValue('c2-dielectric', E, D);
	const expected = environment['c2-dielectric']! * diffuse(E) + diffuse(D);
	return {
		E,
		D,
		rho,
		bare,
		environment,
		direct,
		combined: { c2Dielectric: together, expected, relative: relative(together, expected) },
	};
}

/**
 * Stage-mounted witnesses: the production display receiver (`bindSkylightMaterial`,
 * the same binding MaterialStore uses) on the production raster light, with the
 * settled direct bank from a real D1 solve. The samples are read back in linear
 * radiance, so `withdrawn` is the raster preview and `installed` is preview plus
 * correction: contact, penumbra, redistribution and the fallback transition are
 * observed where a person sees them.
 */
function witnessGrid(half: number, spacing: number): SiteGrid {
	const side = Math.round((2 * half) / spacing) + 1;
	return {
		origin: [-half, 0.02, -half],
		dimensions: [side, 1, side],
		spacing,
		count: side * side,
		bounds: { min: [-half, 0, -half], max: [half, 0, half] },
		far: Math.hypot(2 * half, 1, 2 * half) + 2,
	};
}

/** LF5's own atlas for the receiver: active sites, open depth, no sky. */
function witnessAtlas(grid: SiteGrid) {
	const depth = new Float32Array(DIRECTION_COUNT).fill(1);
	const hit = new Uint8Array(DIRECTION_COUNT);
	const sites = Array.from({ length: grid.count }, (_, index) => ({
		origin: sitePosition(grid, index),
		active: true,
		depth,
		hit,
	}));
	return integrateAtlas({ grid, sites, sky: uniformSky(0) });
}

type StageKind = 'lambert' | 'matte-physical';

async function stageWitness(
	read: (scene: Scene, camera: Camera) => Promise<Float32Array>,
	kind: StageKind,
	entities: SceneLightEntity[],
	options: {
		half: number;
		spacing: number;
		size: number;
		points: readonly (readonly [number, number])[];
		slat?: boolean;
	},
) {
	const base =
		kind === 'lambert'
			? new MeshLambertMaterial()
			: new MeshPhysicalMaterial({ roughness: 1, metalness: 0, specularIntensity: 0 });
	base.color.setRGB(0.5, 0.5, 0.5);
	const scene = new Scene();
	const floor = new Mesh(new PlaneGeometry(options.size, options.size), base);
	floor.rotation.x = -Math.PI / 2;
	scene.add(floor);
	if (options.slat) {
		const slat = new Mesh(
			new PlaneGeometry(1.4, 1.4),
			new MeshLambertMaterial({ color: 0x000000 }),
		);
		slat.rotation.x = -Math.PI / 2;
		slat.position.set(0.6, 1, 0);
		scene.add(slat);
	}
	const receiver = createSkylightReceiver();
	floor.material = bindSkylightMaterial(
		base,
		receiver,
		'g1-stage-witness',
	) as typeof floor.material;
	const representation = createSceneLightRepresentation({ lights: createLightStore() });
	representation.update(describeSceneLights(runtime(entities)));
	scene.add(representation.object3d);
	// The raster preview's own candela: a profiled Point previews at equal flux,
	// so the expected redistribution at its peak is authored candela / preview.
	const realized = entities[0] ? representation.lightOf(entities[0].id) : null;
	const photometric = realized?.userData.photometric as { candela?: number } | undefined;
	const expectedProfileRatio =
		photometric?.candela !== undefined && realized !== null && 'intensity' in realized
			? photometric.candela / (realized as { intensity: number }).intensity
			: null;

	const opticalFloor = new Mesh(new PlaneGeometry(options.size, options.size), new MeshLambertMaterial());
	(opticalFloor.material as MeshLambertMaterial).color.setRGB(0.5, 0.5, 0.5);
	opticalFloor.rotation.x = -Math.PI / 2;
	const root = new Group();
	root.add(opticalFloor);
	if (options.slat) {
		const opticalSlat = new Mesh(
			new PlaneGeometry(1.4, 1.4),
			new MeshLambertMaterial({ color: 0x000000 }),
		);
		opticalSlat.rotation.x = -Math.PI / 2;
		opticalSlat.position.set(0.6, 1, 0);
		root.add(opticalSlat);
	}
	const world = opticalWorld([root]);
	await world.install();

	const grid = witnessGrid(options.half, options.spacing);
	receiver.install(grid, witnessAtlas(grid));
	const sites = Array.from(
		{ length: grid.count },
		(_, index) => sitePosition(grid, index) as [number, number, number],
	);
	const lights = punctualSources(scene);
	const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 128, offset: 0, seed: 3 });
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources: { sky: null, lights: lights.lights, key: `stage:${lights.key}` },
		receivers: [],
		changes: world.take(),
		gatherRays: 0,
		display: { level: 'fine', sites, charts: null, sky: null },
	});
	if (result === 'cancelled') throw new Error('cancelled');
	const display = result.display!;
	const show = () =>
		receiver.installDisplay({
			irradiance: display.irradiance,
			exponent: display.exponent,
			surface: display.surface ?? undefined,
			direct: display.direct
				? {
						irradiance: display.direct.irradiance,
						exponent: display.direct.exponent,
						surface: display.direct.surface ?? undefined,
					}
				: undefined,
		});
	// A low side view: the slat is overhead, so a top view would read the slat
	// instead of the floor under it. From below the slat edge the contact shadow
	// and the floor beside it are both visible.
	const camera = new PerspectiveCamera(58, W / H, 0.1, options.size * 5);
	camera.position.set(options.size * 0.7, 1.5, options.size * 0.7);
	camera.lookAt(1.2, 0, 0.4);
	camera.updateMatrixWorld(true);
	camera.updateProjectionMatrix();
	const sample = async () => {
		const pixels = await read(scene, camera);
		return options.points.map(([x, z]) => texel(pixels, camera, x, z));
	};

	show();
	const installed = await sample();
	receiver.installDisplay(null);
	const withdrawn = await sample();
	show();
	const reinstalled = await sample();

	const timing = async () => {
		for (let i = 0; i < 5; i++) await read(scene, camera);
		const start = performance.now();
		for (let i = 0; i < 30; i++) await read(scene, camera);
		return (performance.now() - start) / 30;
	};
	const installedMs = await timing();
	receiver.installDisplay(null);
	const withdrawnMs = await timing();
	receiver.detach();
	const bareMs = await timing();

	const report = {
		kind,
		grid: { sites: grid.count, spacing: grid.spacing, half: options.half },
		installed,
		withdrawn,
		reinstalled,
		expectedProfileRatio,
		correction: display.direct
			? {
					bytes: display.direct.irradiance.byteLength,
					exponent: display.direct.exponent,
					rays: display.stats.direct.rays,
					withheld: display.stats.direct.withheld,
				}
			: null,
		costMs: { installed: installedMs, withdrawn: withdrawnMs, bare: bareMs },
	};
	receiver.dispose();
	representation.dispose();
	return report;
}

const CONTACT_POINTS = [
	[3.6, 1.8],
	[0.8, 0.2],
	[2.3, 0.2],
] as const;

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

	// 0. Shading response on the production receiver: the environment bank and
	// the direct-response bank, against a directional light and analytic ρ/π.
	const response = await responseProbe(renderer, read, top);

	// 0b. The same receiver mounted on the Stage path with a real D1 product.
	const contact = await stageWitness(read, 'matte-physical', [PANEL], {
		half: 3.75,
		spacing: 0.5,
		size: 8,
		points: CONTACT_POINTS,
		slat: true,
	});
	const profileSite = await stageWitness(read, 'lambert', [PENDANT], {
		half: 2,
		spacing: 0.5,
		size: 4,
		points: [[0, 0]],
	});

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

	const contactValue = (rows: { value: number }[], index: number) => rows[index]!.value;
	const open = contactValue(contact.installed, 0);
	const shadow = contactValue(contact.installed, 1);
	const penumbra = contactValue(contact.installed, 2);
	const openWithdrawn = contactValue(contact.withdrawn, 0);
	const shadowWithdrawn = contactValue(contact.withdrawn, 1);
	const penumbraWithdrawn = contactValue(contact.withdrawn, 2);
	const profileInstalled = contactValue(profileSite.installed, 0);
	const profileWithdrawn = contactValue(profileSite.withdrawn, 0);
	const profileRatio = profileInstalled / Math.max(profileWithdrawn, 1e-12);
	const openRatio = open / Math.max(openWithdrawn, 1e-12);
	const penumbraRatio = penumbra / Math.max(penumbraWithdrawn, 1e-12);

	const checks = {
		areaMatchesFormFactor: areaWorst < 0.02,
		faceOneSided: relative(centre.raster, centre.exact) < 0.02,
		// The face carries the panel's radiance as a scene-linear colour (no 8-bit
		// sRGB round trip), so under NoToneMapping it reads its luminance exactly.
		faceShowsRadiance: Math.abs(faceValue / Math.max(facePanel, 1e-9) - 1) < 1e-3,
		profilePreviewEqualFlux: pendantWorst < 0.01,
		// The environment bank is the indirect diffuse response on both material
		// classes when no specular lobe can take part (specularIntensity 0).
		lambertEnvironment: Math.abs(response.environment.lambert! - 1) < 0.02,
		mattePhysicalEnvironment: Math.abs(response.environment['matte-physical']! - 1) < 0.02,
		// The direct-response bank is exactly the material's diffuse BRDF, on
		// Lambert and on a C2 dielectric alike: no indirect compensation.
		lambertDirect: Math.abs(response.direct.lambert! - 1) < 0.01,
		mattePhysicalDirect: Math.abs(response.direct['matte-physical']! - 1) < 0.01,
		c2DielectricDirect: Math.abs(response.direct['c2-dielectric']! - 1) < 0.01,
		c2CombinedAdditive: response.combined.relative < 0.01,
		// Stage-mounted: the raster preview is untouched in the open, dark under a
		// blocker and ordered across the penumbra; the withdrawn bank restores the
		// provisional raster exactly, and the profiled Point redistributes its flux.
		stageOpenUnchanged: relative(open, openWithdrawn) < 0.02,
		stageContactShadow:
			shadowWithdrawn > 0 && shadow < 0.15 * shadowWithdrawn,
		stagePenumbraBetween:
			penumbraRatio > 0.05 && penumbraRatio < 0.9 && penumbraRatio < openRatio && penumbra > shadow,
		stageProvisionalRestores:
			Math.abs(contactValue(contact.reinstalled, 1) - shadow) < 1e-6 &&
			Math.abs(contactValue(contact.reinstalled, 2) - penumbra) < 1e-6,
		stageProfileRedistribution:
			profileSite.expectedProfileRatio !== null &&
			Math.abs(profileRatio / profileSite.expectedProfileRatio - 1) < 0.08,
	};
	for (const item of [area, pendant, equalPoint, both]) item.dispose();
	return {
		backend,
		elapsedMs: Math.round(performance.now() - t0),
		checks,
		area: { luminance: descriptor.luminance, worstRelative: areaWorst, rows: areaRows },
		face: { measured: faceValue, panel: facePanel },
		profile: { flux, isotropicCandela: isotropic, worstRelative: pendantWorst, rows: pendantRows },
		response,
		stage: { contact, profile: profileSite, profileRatio },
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
