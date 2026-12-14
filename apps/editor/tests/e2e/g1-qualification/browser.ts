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
 * - a profiled Point draws its Type C distribution before the shadow map, on a
 *   Lambert and a C2 dielectric receiver, with shadows enabled and disabled.
 *
 * Raster RectAreaLight is unshadowed; settled shadows belong to D1 and the G1
 * estimator (`d1-integration.test.ts`, `estimator.test.ts`).
 */
import {
	AgXToneMapping,
	BoxGeometry,
	DataUtils,
	DirectionalLight,
	Euler,
	FloatType,
	Group,
	LinearSRGBColorSpace,
	Matrix4,
	Mesh,
	MeshLambertMaterial,
	MeshPhysicalMaterial,
	NoToneMapping,
	OrthographicCamera,
	PCFShadowMap,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	RenderTarget,
	Scene,
	Vector3,
	type Camera,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { Fn, cameraPosition, output, positionWorld, vec3, vec4 } from 'three/tsl';
import type { SceneLightEntity } from '@portfolio/project-model/scene';
import type { FogVolume } from '@portfolio/project-model/units';
import { type PhotometricTable } from '@portfolio/project-model/photometry';
import { profileFactor } from '$lib/render/emitters/profile';
import { createLightStore } from '$lib/render/resources/light-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { describeSceneLights, resolveSceneLight } from '$lib/render/scene-light-description';
import { createSceneLightRepresentation } from '$lib/render/scene-light-representation';
import { createAreaLightFaces } from '$lib/render/area-light-faces';
import { installAreaLightTables } from '$lib/render/renderer-backend';
import { polygonFormFactor, rectCorners } from '$lib/render/emitters/polygon';
import { emitterArea, rectFromFrame, sampleEmitter, type Vec3 } from '$lib/render/emitters/sampling';
import { bindSkylightMaterial, createSkylightReceiver } from '$lib/render/skylight/receiver';
import { integrateAtlas, tileOffset } from '$lib/render/skylight/atlas';
import {
	ATLAS_COLUMNS,
	DIRECTION_COUNT,
	IRRADIANCE_SIZE,
	paddedOctTile,
	sitePosition,
	type SiteGrid,
} from '$lib/render/skylight/sampling';
import { uniformSky } from '../d1-qualification/fixtures';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { punctualSources } from '$lib/render/diffuse/binding';
import { previewIrradiance, settledDirect } from '$lib/render/diffuse/direct';
import { pointAttenuation } from '$lib/render/diffuse/sources';
import { bakeWeather } from '$lib/render/weather/bake';
import { fogDepth } from '$lib/render/weather/bounds';
import { stream } from '$lib/render/diffuse/random';
import { march, visibility } from '$lib/render/weather/media';
import { fogView, weatherScenes } from '$lib/render/weather/playback';
import { mediumLight } from '$lib/render/weather/punctual';
import { opticalWorld } from '../d1-qualification/world';
import type { RuntimeScene } from '@portfolio/project-model/scene';

const W = 240;
const H = 160;
const HALF_X = 3;
const NORMALS = paddedOctTile(IRRADIANCE_SIZE);
const UP = NORMALS.reduce((best, normal, i) => (normal[1]! > NORMALS[best]![1]! ? i : best), 0);
const UP_NORMAL = NORMALS[UP]!;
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
	// Full Type C: the four quadrants differ, so a C-axis swap cannot pass the
	// profile ratios. C = 360 repeats C = 0 as LM-63 requires.
	horizontal: [0, 90, 180, 270, 360],
	candela: [
		[600, 520, 260, 40, 0],
		[600, 300, 120, 20, 0],
		[600, 420, 180, 30, 0],
		[600, 350, 150, 10, 0],
		[600, 520, 260, 40, 0],
	],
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
	// A yaw about the photometric axis turns C without tilting the axis.
	rotation: [-Math.PI / 2, 0, 0.7],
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

const relative = (a: number, b: number) => Math.abs(a - b) / (Math.abs(b) + 0.02);

type RasterPointMaterial = 'lambert' | 'c2-dielectric';

/** World images of the light's local +X, +Y and +Z from its authored rotation. */
function profileAxes(rotation: readonly [number, number, number]) {
	const m = new Matrix4().makeRotationFromEuler(new Euler(rotation[0], rotation[1], rotation[2]));
	const e = m.elements;
	const axis = (i: number): [number, number, number] => {
		const n = Math.hypot(e[i]!, e[i + 1]!, e[i + 2]!) || 1;
		return [e[i]! / n, e[i + 1]! / n, e[i + 2]! / n];
	};
	return [axis(0), axis(4), axis(8)] as const;
}

/** One profiled or plain Point over a receiver; the slab casts when the light has a map. */
function rasterPointWorld(material: RasterPointMaterial, entity: SceneLightEntity) {
	const base =
		material === 'lambert'
			? new MeshLambertMaterial({ color: 0xffffff })
			: new MeshPhysicalMaterial({
					color: 0xffffff,
					roughness: 0.6,
					metalness: 0,
					specularIntensity: 1,
				});
	const scene = new Scene();
	const floor = new Mesh(new PlaneGeometry(2 * HALF_X + 2, 2 * HALF_Z + 2), base);
	floor.rotation.x = -Math.PI / 2;
	floor.receiveShadow = true;
	scene.add(floor);
	// The slab is always present; the light's authored shadow switch decides
	// whether its map darkens the floor under it.
	const blocker = new Mesh(
		new BoxGeometry(1.4, 0.04, 1.4),
		new MeshLambertMaterial({ color: 0x000000 }),
	);
	blocker.position.set(0.6, 1, 0);
	blocker.castShadow = true;
	blocker.receiveShadow = true;
	scene.add(blocker);
	const representation = createSceneLightRepresentation({ lights: createLightStore() });
	representation.update(describeSceneLights(runtime([entity])));
	scene.add(representation.object3d);
	return { scene, floor, blocker, representation, dispose: () => representation.dispose() };
}

const PROFILE_POINTS = [
	[0, 0],
	[1, 0.5],
	[-2, 1],
] as const;

/**
 * The profiled Point against a plain Point of the same peak candela on one
 * receiver. Their ratio is the table's `h/peak`; the receiver's own diffuse
 * response (Lambert, or a C2 dielectric's `(1 − F)`) divides out. With a shadow
 * map, the blocked site must collapse on both lights and the open site must keep
 * the same ratio: the profile is upstream of visibility.
 */
async function pointProfileWitness(
	read: (scene: Scene, camera: Camera) => Promise<Float32Array>,
	renderer: WebGPURenderer,
	material: RasterPointMaterial,
	castShadow: boolean,
) {
	// The same Reach in both states: only the authored shadow switch differs.
	const shadowOptions = { castShadow, range: 8 } as const;
	const profiledEntity = { ...PENDANT, ...shadowOptions } as SceneLightEntity;
	const { profile: _profile, ...plainPendant } = PENDANT;
	const plainEntity = { ...plainPendant, ...shadowOptions } as SceneLightEntity;
	const profiled = rasterPointWorld(material, profiledEntity);
	const plain = rasterPointWorld(material, plainEntity);
	// Below the slat plane, so the floor under the blocker is not hidden by it.
	const camera = new PerspectiveCamera(58, W / H, 0.05, 30);
	camera.position.set(-2.8, 0.6, 2.8);
	camera.lookAt(0.4, 0, 0.2);
	camera.updateMatrixWorld(true);
	const profiledPixels = await read(profiled.scene, camera);
	const plainPixels = await read(plain.scene, camera);
	const realized = profiled.representation.lightOf(PENDANT.id) as unknown as {
		castShadow?: boolean;
		shadow?: { map: { width: number; height: number } | null };
	} | null;
	const state = {
		shadowMapEnabled: renderer.shadowMap.enabled,
		lightCastShadow: realized?.castShadow ?? false,
		lightShadowMap: realized?.shadow?.map
			? `${realized.shadow.map.width}x${realized.shadow.map.height}`
			: null,
		floorReceives: profiled.floor.receiveShadow,
		blockerCasts: profiled.blocker?.castShadow ?? false,
	};
	const axes = profileAxes(PENDANT.rotation);
	const rows = PROFILE_POINTS.map(([x, z]) => {
		const { at, value } = texel(profiledPixels, camera, x, z);
		const plainValue = texel(plainPixels, camera, x, z).value;
		const v = [at[0] - PENDANT.position[0], at[1] - PENDANT.position[1], at[2] - PENDANT.position[2]];
		const d = Math.hypot(v[0]!, v[1]!, v[2]!);
		const expected = profileFactor(TABLE, 600, axes, [v[0]! / d, v[1]! / d, v[2]! / d]);
		const ratio = value / Math.max(plainValue, 1e-12);
		return {
			at,
			profiled: value,
			plain: plainValue,
			expected,
			ratio,
			relative: Math.abs(ratio / Math.max(expected, 1e-12) - 1),
		};
	});
	profiled.dispose();
	plain.dispose();
	return { material, castShadow, state, rows };
}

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
		correction: display.direct
			? {
					bytes: display.direct.irradiance.byteLength,
					exponent: display.direct.exponent,
					rays: display.stats.direct.rays,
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

/** Two overlapping banks: the direct path crosses both, and their media mix. */
const FOG: FogVolume[] = [
	{
		id: 'near',
		center: [0, 1, 0],
		halfSize: [2.6, 1.1, 2.6],
		density: 0.32,
		albedo: [0.8, 0.7, 0.6],
		g: 0.55,
		yaw: 0,
	},
	{
		id: 'far',
		center: [0.4, 0.9, 0.3],
		halfSize: [1.8, 0.85, 1.8],
		density: 0.18,
		albedo: [0.4, 0.6, 0.9],
		g: -0.2,
		yaw: 0.4,
	},
];

/**
 * Area direct and local media together on the production receiver. The raster
 * Area has no source-transmittance node, so D1's correction replaces its whole
 * open term in fog. A profiled Point shares the medium: E2's transmittance is
 * the light color node's base and the Type C factor multiplies it, so one node
 * carries both modulations. The reference is the independent finite-area
 * integral and point segment for the surface term plus the CPU ordered-interval
 * march for the camera path; the difference between the lit and dark frames
 * removes only the no-light fog. The same witness runs with the Area's authored
 * shadow on and off.
 */
async function fogDirectWitness(
	read: (scene: Scene, camera: Camera) => Promise<Float32Array>,
	shadow: boolean,
	samples: number,
) {
	const entity = { ...PANEL, castShadow: shadow } as SceneLightEntity;
	const base = new MeshPhysicalMaterial({ roughness: 1, metalness: 0, specularIntensity: 0 });
	base.color.setRGB(0.5, 0.5, 0.5);
	const scene = new Scene();
	const floor = new Mesh(new PlaneGeometry(8, 8), base);
	floor.rotation.x = -Math.PI / 2;
	scene.add(floor);
	const blocker = new Mesh(
		new BoxGeometry(0.9, 0.04, 0.9),
		new MeshLambertMaterial({ color: 0x000000 }),
	);
	blocker.position.set(0.6, 1, 0);
	blocker.castShadow = true;
	scene.add(blocker);
	const receiver = createSkylightReceiver();
	floor.material = bindSkylightMaterial(base, receiver, 'g1-fog-witness') as typeof floor.material;
	// The production binding: E2's transmittance is the Point's base color node,
	// and the Type C factor multiplies it in the same light node.
	const representation = createSceneLightRepresentation({ lights: createLightStore(mediumLight) });
	const pendant = { ...PENDANT, castShadow: false } as SceneLightEntity;
	representation.update(describeSceneLights(runtime([entity, pendant])));
	scene.add(representation.object3d);

	const opticalFloor = new Mesh(new PlaneGeometry(8, 8), new MeshLambertMaterial());
	opticalFloor.rotation.x = -Math.PI / 2;
	const opticalBlocker = new Mesh(
		new BoxGeometry(0.9, 0.04, 0.9),
		new MeshLambertMaterial({ color: 0x000000 }),
	);
	opticalBlocker.position.set(0.6, 1, 0);
	const root = new Group();
	root.add(opticalFloor, opticalBlocker);
	const world = opticalWorld([root]);
	await world.install();

	const camera = new PerspectiveCamera(58, W / H, 0.1, 20);
	camera.position.set(2.8, 0.75, 2.8);
	camera.lookAt(0.4, 0, 0.2);
	camera.updateMatrixWorld(true);
	const view = fogView({ refine: 'always', steps: [8, 16] });
	view.updateCamera(camera);
	// The production medium hook reads this render Scene's volumes.
	weatherScenes.set(scene, { volumes: FOG, view });
	// Local media only: identity E1 terms, so `apply` attenuates this surface by
	// its own local optical depth and adds the bank's local in-scatter.
	const fogNode = Fn(() => {
		const offset = positionWorld.sub(cameraPosition);
		const d = offset.length();
		const dir = offset.div(d.max(1e-6));
		const airT = () => vec3(1);
		const airS = () => vec3(0);
		return vec4(view.apply(dir, d, output.rgb, airT, airS), output.a);
	})();
	Object.assign(scene, { fogNode });
	const points = [
		[0.75, 1.75],
		[0.25, 0.25],
		[1.75, 1.75],
	] as const;
	const grid = witnessGrid(3.75, 0.5);
	receiver.install(grid, witnessAtlas(grid));
	const sites = Array.from({ length: grid.count }, (_, index) => sitePosition(grid, index) as [number, number, number]);
	const lightSources = punctualSources(scene);
	const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: samples, offset: 0, seed: 8 });
	const baked = await bakeWeather(
		world.scene,
		{ sky: null, fog: FOG, lights: lightSources.lights, skyIrradiance: [0, 0, 0], key: 'fog-direct' },
		new Set(),
		true,
		async () => false,
	);
	view.set(baked?.fog);
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources: { sky: null, fog: FOG, lights: lightSources.lights, key: `fog-direct:${shadow}` },
		receivers: points.map(([x, z]) => ({
			position: [x, 0.02, z],
			normal: [0, 1, 0] as [number, number, number],
		})),
		changes: world.take(),
		gatherRays: 0,
		display: { level: 'fine', sites, charts: null, sky: null, components: true },
	});
	if (result === 'cancelled') throw new Error('cancelled');
	const display = result.display!;
	const show = (on: boolean) => {
		representation.object3d.visible = on;
		receiver.installDisplay(
			on
				? {
						irradiance: display.irradiance,
						exponent: display.exponent,
						direct: display.direct
							? { irradiance: display.direct.irradiance, exponent: display.direct.exponent }
							: undefined,
					}
				: null,
		);
	};
	show(true);
	// A clear reading separates the surface term from the bank's in-scatter.
	view.set(undefined);
	const clear = await read(scene, camera);
	view.set(baked?.fog);
	const lit = await read(scene, camera);
	// Isolate the Point term: the Area's preview + correction, the surface
	// environment bank and the fog in-scatter are identical in both frames, so
	// the difference is the Point's profile × medium × cosine through the same
	// camera path. The baked local in-scatter does not depend on raster light
	// visibility and so cancels.
	const realizedPendant = representation.lightOf(pendant.id) as unknown as {
		visible: boolean;
	} | null;
	if (realizedPendant) realizedPendant.visible = false;
	const withoutPoint = await read(scene, camera);
	if (realizedPendant) realizedPendant.visible = true;
	show(false);
	const dark = await read(scene, camera);
	const rho = 0.5;
	const source = lightSources.lights.find((light) => light.kind === 'rect')!;
	const area = emitterArea(source.emitter);
	const reference = points.map(([x, z]) => {
		const { value } = texel(lit, camera, x, z);
		const at: Vec3 = [x, 0.02, z];
		const siteIndex = sites.findIndex(
			([sx, , sz]) => Math.abs(sx - x) < 1e-9 && Math.abs(sz - z) < 1e-9,
		);
		if (siteIndex < 0) throw new Error(`no display site at ${x},${z}`);
		const component =
			display.components?.direct?.[(siteIndex * NORMALS.length + UP) * 3] ?? NaN;
		const preview = previewIrradiance(settledDirect(lightSources.lights, FOG), at, UP_NORMAL)[0]!;
		// D1 owns only the Area's settled term; the profiled Point stays in the
		// raster light node, where its profile and medium transmission compose.
		const settled = preview + component;
		const darkValue = texel(dark, camera, x, z).value;
		let direct = 0;
		const samples = 4096;
		// Halton, not a lattice: a 64 x 64 grid can alias the blocker edge at the
		// grazing site. The reference has its own stream, independent of the row.
		const u = stream(0x5eed, `fog-reference:${x},${z}`);
		for (let k = 0; k < samples; k++) {
			const sample = sampleEmitter(source.emitter, at, u(k, 0), u(k, 1));
			if (sample === null) continue;
			const cos = sample.direction[1];
			if (!(cos > 0)) continue;
			const t = shadow
				? visibility(world.scene, at, sample.direction, sample.point)[0]!
				: 1;
			const medium = Math.exp(-fogDepth(FOG, at, sample.direction, sample.distance));
			const g = (cos * sample.cosLight * area) / (sample.distance * sample.distance);
			direct += g * medium * t / samples;
		}
		direct *= source.radiance[0]!;
		const pendantSource = lightSources.lights.find((light) => light.kind === 'point')!;
		const toPendant: Vec3 = [
			pendantSource.position[0] - at[0],
			pendantSource.position[1] - at[1],
			pendantSource.position[2] - at[2],
		];
		const pendantDistance = Math.hypot(...toPendant);
		const pendantDirection: Vec3 = [
			toPendant[0]! / pendantDistance,
			toPendant[1]! / pendantDistance,
			toPendant[2]! / pendantDistance,
		];
		const pendantCos = Math.max(0, pendantDirection[1]);
		// `pointAttenuation` applies the Type C factor once; the authored shadow
		// is off, so the raster light and this reference both omit V1.
		const pendantMedium = Math.exp(-fogDepth(FOG, at, pendantDirection, pendantDistance));
		const pendantDirect =
			pendantSource.intensity[0]! *
			pointAttenuation(pendantSource, pendantDistance, pendantDirection) *
			pendantCos *
			pendantMedium;
		const pointProfile = pendantSource.profile
			? profileFactor(
					pendantSource.profile.table,
					pendantSource.profile.peak,
					profileAxes(PENDANT.rotation),
					[-pendantDirection[0]!, -pendantDirection[1]!, -pendantDirection[2]!],
				)
			: 1;
		const from = camera.position.toArray() as unknown as Vec3;
		const delta: Vec3 = [at[0] - from[0], at[1] - from[1], at[2] - from[2]];
		const distance = Math.hypot(...delta);
		const path = march(
			{
				scene: world.scene,
				volumes: FOG,
				lights: lightSources.lights,
				diffuse: [0, 0, 0],
			},
			from,
			[delta[0]! / distance, delta[1]! / distance, delta[2]! / distance],
			distance,
			32,
		);
		const pointExpectedPixel = path.T[0]! * (rho / Math.PI) * pendantDirect;
		const pointPixel = value - texel(withoutPoint, camera, x, z).value;
		const pixelExpected =
			path.T[0]! * (rho / Math.PI) * (direct + pendantDirect) + path.S[0]!;
		return {
			at,
			value,
			dark: darkValue,
			clear: texel(clear, camera, x, z).value,
			component,
			preview,
			settled,
			expected: direct,
			relative: relative(settled, direct),
			point: pendantDirect,
			pointProfile,
			pointPixel,
			pointExpectedPixel,
			pointRelative: relative(pointPixel, pointExpectedPixel),
			lit: value - darkValue,
			pixelExpected,
			pixelRelative: relative(value, pixelExpected),
		};
	});
	const worst = Math.max(...reference.map((row) => row.relative));
	const report = {
		shadow,
		samples,
		pilotSamples: Math.min(32, samples),
		fog: FOG.length,
		directSources: display.stats.direct.sources,
		directRays: display.stats.direct.rays,
		directPilot: display.stats.direct.pilot,
		directRepilots: display.stats.direct.repilots,
		directPoints: display.stats.direct.points,
		directRetainedBytes: display.stats.direct.bytes,
		branches: display.stats.direct.branches,
		worstRelative: worst,
		rows: reference,
	};
	receiver.dispose();
	representation.dispose();
	weatherScenes.delete(scene);
	view.dispose();
	return report;
}

/**
 * The unaffected row of the fog qualification: a second Area and its receiver
 * sit outside both volumes, so the whole segment has T = 1. The independent
 * pilot must choose control, whose correction is exactly zero; the rendered
 * surface is the open preview, and the camera path is clear.
 */
async function clearFogWitness(
	read: (scene: Scene, camera: Camera) => Promise<Float32Array>,
	samples: number,
) {
	const entity = {
		...PANEL,
		id: 'panel-clear',
		position: [3.25, 2, 3.25],
	} as SceneLightEntity;
	const base = new MeshPhysicalMaterial({ roughness: 1, metalness: 0, specularIntensity: 0 });
	base.color.setRGB(0.5, 0.5, 0.5);
	const scene = new Scene();
	const floor = new Mesh(new PlaneGeometry(8, 8), base);
	floor.rotation.x = -Math.PI / 2;
	scene.add(floor);
	const receiver = createSkylightReceiver();
	floor.material = bindSkylightMaterial(base, receiver, 'g1-clear-fog-witness') as typeof floor.material;
	const representation = createSceneLightRepresentation({ lights: createLightStore() });
	representation.update(describeSceneLights(runtime([entity])));
	scene.add(representation.object3d);
	const opticalFloor = new Mesh(new PlaneGeometry(8, 8), new MeshLambertMaterial());
	opticalFloor.rotation.x = -Math.PI / 2;
	const root = new Group();
	root.add(opticalFloor);
	const world = opticalWorld([root]);
	await world.install();
	const camera = new OrthographicCamera(-0.4, 0.4, 0.4, -0.4, 0.1, 10);
	camera.position.set(3.25, 5 * Math.cos(0.35), 3.25 + 5 * Math.sin(0.35));
	camera.lookAt(3.25, 0, 3.25);
	camera.updateMatrixWorld(true);
	const view = fogView({ refine: 'always', steps: [8, 16] });
	view.updateCamera(camera);
	weatherScenes.set(scene, { volumes: FOG, view });
	const fogNode = Fn(() => {
		const offset = positionWorld.sub(cameraPosition);
		const d = offset.length();
		const dir = offset.div(d.max(1e-6));
		const airT = () => vec3(1);
		const airS = () => vec3(0);
		return vec4(view.apply(dir, d, output.rgb, airT, airS), output.a);
	})();
	Object.assign(scene, { fogNode });
	const grid = witnessGrid(3.75, 0.5);
	receiver.install(grid, witnessAtlas(grid));
	const sites = Array.from({ length: grid.count }, (_, index) => sitePosition(grid, index) as [number, number, number]);
	const lightSources = punctualSources(scene);
	const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: samples, offset: 0, seed: 8 });
	const baked = await bakeWeather(
		world.scene,
		{ sky: null, fog: FOG, lights: lightSources.lights, skyIrradiance: [0, 0, 0], key: 'clear-fog' },
		new Set(),
		true,
		async () => false,
	);
	view.set(baked?.fog);
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources: { sky: null, fog: FOG, lights: lightSources.lights, key: `clear-fog:${samples}` },
		receivers: [],
		changes: world.take(),
		gatherRays: 0,
		display: { level: 'fine', sites, charts: null, sky: null, components: true },
	});
	if (result === 'cancelled') throw new Error('cancelled');
	const display = result.display!;
	const show = (on: boolean) => {
		representation.object3d.visible = on;
		receiver.installDisplay(
			on
				? {
						irradiance: display.irradiance,
						exponent: display.exponent,
						direct: display.direct
							? { irradiance: display.direct.irradiance, exponent: display.direct.exponent }
							: undefined,
					}
				: null,
		);
	};
	show(true);
	view.set(undefined);
	const clear = await read(scene, camera);
	view.set(baked?.fog);
	const lit = await read(scene, camera);
	show(false);
	const dark = await read(scene, camera);
	const rho = 0.5;
	const at: Vec3 = [3.25, 0.02, 3.25];
	const siteIndex = sites.findIndex(
		([sx, , sz]) => Math.abs(sx - at[0]) < 1e-9 && Math.abs(sz - at[2]) < 1e-9,
	);
	if (siteIndex < 0) throw new Error(`no display site at ${at[0]},${at[2]}`);
	const direct = [0, 1, 2].map(
		(c) => display.components?.direct?.[(siteIndex * NORMALS.length + UP) * 3 + c] ?? NaN,
	);
	const preview = previewIrradiance(settledDirect(lightSources.lights, FOG), at, UP_NORMAL)[0]!;
	const { value } = texel(lit, camera, at[0], at[2]);
	const visible = value - texel(dark, camera, at[0], at[2]).value;
	const from = camera.position.toArray() as unknown as Vec3;
	const delta: Vec3 = [at[0] - from[0], at[1] - from[1], at[2] - from[2]];
	const distance = Math.hypot(...delta);
	const path = march(
		{
			scene: world.scene,
			volumes: FOG,
			lights: lightSources.lights,
			diffuse: [0, 0, 0],
		},
		from,
		[delta[0]! / distance, delta[1]! / distance, delta[2]! / distance],
		distance,
		32,
	);
	const expected = path.T[0]! * (rho / Math.PI) * preview + path.S[0]!;
	const report = {
		samples,
		pilotSamples: Math.min(32, samples),
		directSources: display.stats.direct.sources,
		directRays: display.stats.direct.rays,
		directPilot: display.stats.direct.pilot,
		directRepilots: display.stats.direct.repilots,
		directPoints: display.stats.direct.points,
		directRetainedBytes: display.stats.direct.bytes,
		branches: display.stats.direct.branches,
		direct,
		correctionExact: direct.every((v) => v === 0),
		preview,
		pathT: path.T[0]!,
		pathS: path.S[0]!,
		pixel: value,
		visible,
		expected,
		relative: relative(visible, expected),
		clear: texel(clear, camera, at[0], at[2]).value,
	};
	receiver.dispose();
	representation.dispose();
	weatherScenes.delete(scene);
	view.dispose();
	return report;
}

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
	// The product renderer enables shadows; profiled Points are qualified with
	// their authored shadow map on and off.
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = PCFShadowMap;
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
	// Profiled Point: the Type C factor before the raster shadow map, on the
	// two receiver classes the display must shade, with the map on and off.
	const profileOff = {
		lambert: await pointProfileWitness(read, renderer, 'lambert', false),
		c2: await pointProfileWitness(read, renderer, 'c2-dielectric', false),
	};
	const profileOn = {
		lambert: await pointProfileWitness(read, renderer, 'lambert', true),
		c2: await pointProfileWitness(read, renderer, 'c2-dielectric', true),
	};
	// Area direct and local media together, with the authored shadow on and off.
	// Production runs at D1's 32 measured samples plus the 32-sample independent
	// pilot; 4096 is retained only as the high-budget reference.
	const fogProduction = {
		shadow: await fogDirectWitness(read, true, 32),
		open: await fogDirectWitness(read, false, 32),
	};
	const fogReference = {
		shadow: await fogDirectWitness(read, true, 4096),
		open: await fogDirectWitness(read, false, 4096),
	};
	const clearFogProduction = await clearFogWitness(read, 32);
	const clearFogReference = await clearFogWitness(read, 4096);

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
	const openRatio = open / Math.max(openWithdrawn, 1e-12);
	const penumbraRatio = penumbra / Math.max(penumbraWithdrawn, 1e-12);
	const profileWorst = (witness: { rows: { relative: number }[] }) =>
		Math.max(...witness.rows.map((row) => row.relative));
	// Under the slat both lights collapse; the open site keeps the table ratio.
	const shadowGate = (witness: { rows: { profiled: number; plain: number; relative: number }[] }) => {
		const blocked = witness.rows[0]!;
		const openProfile = witness.rows[2]!;
		return (
			blocked.profiled < 0.02 * openProfile.profiled &&
			blocked.plain < 0.02 * openProfile.plain &&
			openProfile.relative < 0.03
		);
	};

	const checks = {
		areaMatchesFormFactor: areaWorst < 0.02,
		faceOneSided: relative(centre.raster, centre.exact) < 0.02,
		// The face carries the panel's radiance as a scene-linear colour (no 8-bit
		// sRGB round trip), so under NoToneMapping it reads its luminance exactly.
		faceShowsRadiance: Math.abs(faceValue / Math.max(facePanel, 1e-9) - 1) < 1e-3,
		// The profiled Point's raster ratio to a plain Point of the same peak is
		// h/peak on both receiver classes; a shadow map scales the whole term.
		profileLambertNoShadow: profileWorst(profileOff.lambert) < 0.02,
		profileC2NoShadow: profileWorst(profileOff.c2) < 0.02,
		profileLambertShadow: shadowGate(profileOn.lambert),
		profileC2Shadow: shadowGate(profileOn.c2),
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
		// The rendered surface carries the raster LTC preview plus the installed
		// correction; the CPU reference is the finite-source direct with medium
		// transmittance. Both frames carry the same Area in-scatter, so the pixel
		// is compared with its full expected radiance.
		// Production is the gate; 4096 is recorded beside it as the reference.
		fogProductionMatchesReference:
			fogProduction.shadow.rows.every((row) => row.pixelRelative < 0.1) &&
			fogProduction.open.rows.every((row) => row.pixelRelative < 0.1),
		fogProductionBudget:
			fogProduction.shadow.samples === 32 &&
			fogProduction.open.samples === 32 &&
			fogProduction.shadow.pilotSamples === 32 &&
			fogProduction.open.pilotSamples === 32 &&
			fogProduction.shadow.directPilot === fogProduction.shadow.directPoints * 32,
		fogReferenceBudget:
			fogReference.shadow.samples === 4096 &&
			fogReference.open.samples === 4096 &&
			fogReference.shadow.pilotSamples === 32 &&
			fogReference.shadow.directPilot === fogReference.shadow.directPoints * 32,
		fogProductionPolicy:
			fogProduction.shadow.rows[1]!.settled < 0.9 * fogProduction.open.rows[1]!.settled &&
			fogProduction.open.rows[1]!.settled > 0.1 * fogProduction.open.rows[0]!.settled,
		// The profiled Point's Type C factor multiplies E2's transmittance in the
		// same light node; the rendered pixel carries both. At least one site is
		// off the profile peak, so an isotropic substitute cannot pass.
		fogProfiledPoint:
			fogProduction.shadow.rows.every(
				(row) =>
					row.point > 0.1 && row.pointPixel > 0.02 && row.pointRelative < 0.05,
			) &&
			fogProduction.shadow.rows.some((row) => Math.abs(row.pointProfile - 1) > 0.05),
		// Unaffected receiver: every sample is T = 1, so control is exactly zero
		// and the camera path is clear. The pixel is the open preview alone.
		fogUnaffectedExact: clearFogProduction.correctionExact &&
			clearFogProduction.direct.every((v) => v === 0) &&
			clearFogProduction.pathT === 1 &&
			clearFogProduction.pathS === 0,
		fogUnaffectedRendered: clearFogProduction.relative < 0.1,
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
	};
	for (const item of [area, equalPoint, both]) item.dispose();
	return {
		backend,
		elapsedMs: Math.round(performance.now() - t0),
		checks,
		area: { luminance: descriptor.luminance, worstRelative: areaWorst, rows: areaRows },
		face: { measured: faceValue, panel: facePanel },
		profile: { noShadow: profileOff, shadow: profileOn },
		fog: {
			production: fogProduction,
			reference: fogReference,
			clear: { production: clearFogProduction, reference: clearFogReference },
		},
		response,
		stage: { contact },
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
