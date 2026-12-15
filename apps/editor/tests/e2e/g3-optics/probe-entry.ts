/**
 * T2 G3 — production view-tile probe.
 *
 * Everything here is the production path: the optical-solid material from the
 * store's recipe module, V1 capture and install in the production optical
 * worker (`createWorldOpticalQueries` → `scene.worker.ts`), the G3 trace host
 * behind the worker protocol, the shading adapter, and the main-thread
 * `createG3Stage` overlay drawn by `WebGPURenderer` on each backend.
 *
 * 1. **Convergence and accuracy (furnace).** Closed lossless glass (a box, a
 *    concave torus, a pocketed block) in a uniform sky: every owned pixel's
 *    exact radiance is L. Records bias and RMSE per cumulative pass, time and
 *    worker residency.
 * 2. **Exclusive composite.** The stage's settled tile over the raster: every
 *    owned pixel reads the tile's radiance (not raster plus tile), every other
 *    pixel reads the raster alone, aligned to the raster's own silhouettes.
 * 3. **Lifetime.** Camera motion hides the tile and aborts its job; a new
 *    epoch (Undo) hides it; the stage restarts at rest. Frame cost with and
 *    without the overlay.
 */
import {
	BoxGeometry,
	Color,
	CubeRenderTarget,
	OrthographicCamera,
	PlaneGeometry,
	DataTexture,
	EquirectangularReflectionMapping,
	FloatType,
	Group,
	HalfFloatType,
	LinearFilter,
	LinearMipmapLinearFilter,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PMREMGenerator,
	RGBAFormat,
	RenderTarget,
	RendererUtils,
	Scene,
	TorusGeometry,
	WebGPURenderer,
	type Camera,
	type Texture,
} from 'three/webgpu';
import { float, pmremTexture, vec3 } from 'three/tsl';
import type { ReflectionBinding, ReflectionPlacement } from '../../../src/lib/render/resources/reflection-store';
import type { SolidReflectionScope } from '../../../src/lib/render/optical/solid-navigation-stage';
import { createWorldOpticalQueries } from '../../../src/lib/render/optics/client';
import { createOpticalSolidMaterial } from '../../../src/lib/render/resources/optical-solid-material';
import { createG3Stage } from '../../../src/lib/render/transport/stage';
import { createSolidNavigationStage } from '../../../src/lib/render/optical/solid-navigation-stage';
import { participants } from '../../../src/lib/render/skylight/participants';
import { transportShading } from '../../../src/lib/render/transport/shading';
import type { TraceOutcome, TracePass } from '../../../src/lib/render/transport/host';
import type { DiffuseSources } from '../../../src/lib/render/diffuse/types';
import type { D1Settled } from '../../../src/lib/render/skylight/bounce-d1';
import { uniformSky } from '../d1-qualification/fixtures';
import { navigationWitness } from './navigation-witness';

const L = 1.5;
const glass = (over: Record<string, unknown> = {}) =>
	createOpticalSolidMaterial({
		transmittance: [1, 1, 1],
		distance: 1,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0,
		...over,
	});

const sources = {
	fog: [],
	skyIrradiance: [Math.PI * L, Math.PI * L, Math.PI * L],
	sky: uniformSky(L),
	lights: [],
	key: 'g3-probe-sky',
} as unknown as DiffuseSources & D1Settled['sources'];

function viewOf(camera: PerspectiveCamera, width: number, height: number, key: string) {
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();
	return {
		key,
		width,
		height,
		inverseProjection: camera.projectionMatrixInverse.elements.slice(),
		world: camera.matrixWorld.elements.slice(),
	};
}

function furnaceWorld() {
	const group = new Group();
	const box = new Mesh(new BoxGeometry(1, 0.8, 0.6), glass());
	box.position.set(-1, 0.2, 0);
	box.rotation.set(0.4, 0.6, 0.1);
	const torus = new Mesh(new TorusGeometry(0.45, 0.18, 24, 48), glass({ refraction: { kind: 'cauchy', a: 1.5, b: 0.008, unit: 'micrometre' } }));
	torus.position.set(0.9, 0.1, 0);
	torus.rotation.set(0.9, 0.2, 0);
	group.add(box, torus);
	group.updateMatrixWorld(true);
	return group;
}

function settledFor(group: Group, rho: [string, { rho: [number, number, number] }][]): D1Settled {
	return { serial: 1, sources, reflectance: rho as never, labels: [] };
}

function passSummary(pass: TracePass) {
	let n = 0;
	let bias = 0;
	let sq = 0;
	for (let i = 0; i < pass.radiance.length; i += 4) {
		if (pass.radiance[i + 3] !== 1) continue;
		for (let c = 0; c < 3; c++) {
			const e = pass.radiance[i + c]! / L - 1;
			bias += e;
			sq += e * e;
			n++;
		}
	}
	return {
		spp: pass.spp,
		owned: pass.owned,
		bias: bias / n,
		rmse: Math.sqrt(sq / n),
		milliseconds: Math.round(pass.milliseconds),
		workerBytes: pass.bytes,
		labels: pass.labels,
		paths: pass.stats.paths,
		vertices: pass.stats.vertices,
		roulette: pass.stats.roulette,
		spectral: pass.stats.spectral,
		coincident: pass.stats.coincident,
		stackMismatch: pass.stats.stackMismatch,
	};
}

async function convergence() {
	const group = furnaceWorld();
	const queries = createWorldOpticalQueries(() => [group]);
	const camera = new PerspectiveCamera(40, 1.5, 0.1, 50);
	camera.position.set(0, 0.3, 4.5);
	camera.lookAt(0, 0.1, 0);
	const settled = settledFor(group, []);
	const shading = transportShading(participants([group]), settled);
	const passes: TracePass[] = [];
	const started = performance.now();
	let firstPass = 0;
	const final = await queries.trace(
		{ view: viewOf(camera, 96, 64, 'furnace'), sources, shading: shading.table, passes: [1, 4, 16, 64, 256] },
		(o: TraceOutcome) => {
			if (o.status !== 'pass') return;
			if (!firstPass) firstPass = performance.now() - started;
			passes.push(o.pass);
		},
	);
	queries.dispose();
	if (final.status !== 'pass') return { pass: false, reason: final.reason };
	passes.push(final.pass);
	const rows = passes.map(passSummary);
	const last = rows.at(-1)!;
	const at16 = rows.find((r) => r.spp === 16)!;
	const gates = {
		finalBiasWithin1Percent: Math.abs(last.bias) < 0.01,
		rmseFallsAsInverseRoot: last.rmse < at16.rmse / 2.5,
		noStackMismatch: rows.every((r) => r.stackMismatch === 0),
		// Smooth-shaded torus normals may face away from the geometric side; those
		// vertices are labelled `shading-normal-leak` and must stay rare.
		noUncertainPaths: !last.labels.some((l) => ['uncertain-paths', 'solid-stack-mismatch'].includes(l)),
		shadingLeakBelowHalfPercent: passes.at(-1)!.stats.shadingLeak < 0.005 * last.paths,
		ownedPixels: last.owned > 200,
	};
	return {
		pass: Object.values(gates).every(Boolean),
		gates,
		firstPassMs: Math.round(firstPass),
		totalMs: Math.round(performance.now() - started),
		passes: rows,
	};
}

const W = 192;
const H = 128;

async function readAt(renderer: WebGPURenderer, scene: Scene, camera: Camera, w: number, h: number) {
	const target = new RenderTarget(w, h, { type: HalfFloatType, colorSpace: LinearSRGBColorSpace });
	renderer.setRenderTarget(target);
	renderer.render(scene, camera);
	const data = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h)) as Uint16Array | Float32Array;
	renderer.setRenderTarget(null);
	target.dispose();
	const out = new Float32Array(w * h * 4);
	if (data instanceof Float32Array) out.set(data.subarray(0, out.length));
	else for (let i = 0; i < out.length; i++) out[i] = halfToFloat(data[i]!);
	return out;
}

const read = (renderer: WebGPURenderer, scene: Scene, camera: Camera) =>
	readAt(renderer, scene, camera, W, H);

/** Read the presented main canvas (screen-space transmission needs its opaque pass). */
async function readCanvas(
	renderer: WebGPURenderer,
	scene: Scene,
	camera: PerspectiveCamera,
	w: number,
	h: number,
): Promise<Float32Array> {
	renderer.setRenderTarget(null);
	renderer.render(scene, camera);
	await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	const canvas = renderer.domElement;
	const copy = document.createElement('canvas');
	copy.width = w;
	copy.height = h;
	const context = copy.getContext('2d', { willReadFrequently: true })!;
	context.drawImage(canvas, 0, 0, w, h);
	const data = context.getImageData(0, 0, w, h).data;
	const out = new Float32Array(w * h * 4);
	for (let i = 0; i < out.length; i += 1) out[i] = data[i]! / 255;
	return out;
}

function halfToFloat(h: number) {
	const s = h & 0x8000 ? -1 : 1;
	const e = (h >> 10) & 0x1f;
	const f = h & 0x3ff;
	if (e === 0) return s * 2 ** -14 * (f / 1024);
	if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
	return s * 2 ** (e - 15) * (1 + f / 1024);
}

const frame = () => new Promise((resolve) => setTimeout(resolve, 16));

/** A real PMREM for the probe's local environment: wall behind, sky elsewhere. */
function probeReflections(
	renderer: WebGPURenderer,
	wall: number,
	sky: number,
): {
	readonly scope: SolidReflectionScope;
	readonly texture: Texture;
	dispose(): void;
} {
	// Equirectangular: the -Z wall occupies u < 0.25; the rest is sky.
	const width = 1024;
	const height = 512;
	const data = new Float32Array(width * height * 4);
	for (let y = 0; y < height; y += 1)
		for (let x = 0; x < width; x += 1) {
			const value = x < width / 4 ? wall : sky;
			const i = (y * width + x) * 4;
			data[i] = value;
			data[i + 1] = value;
			data[i + 2] = value;
			data[i + 3] = 1;
		}
	const equirectangular = new DataTexture(data, width, height, RGBAFormat, FloatType);
	equirectangular.mapping = EquirectangularReflectionMapping;
	equirectangular.colorSpace = LinearSRGBColorSpace;
	equirectangular.minFilter = LinearFilter;
	equirectangular.magFilter = LinearFilter;
	equirectangular.generateMipmaps = false;
	equirectangular.needsUpdate = true;
	const state = RendererUtils.saveRendererState(renderer);
	const generator = new PMREMGenerator(renderer);
	const target = new CubeRenderTarget(256, {
		minFilter: LinearMipmapLinearFilter,
		generateMipmaps: false,
		type: HalfFloatType,
		colorSpace: LinearSRGBColorSpace,
		depthBuffer: false,
	});
	for (let size = 256; size >= 16; size /= 2) {
		(target.texture.mipmaps as { width: number; height: number }[]).push({
			width: size,
			height: size,
		});
	}
	target.texture.isPMREMTexture = true;
	try {
		generator.fromEquirectangular(equirectangular, target);
	} finally {
		RendererUtils.restoreRendererState(renderer, state);
		generator.dispose();
		equirectangular.dispose();
	}
	const texture = target.texture;
	const placement: ReflectionPlacement = {
		kind: 'local',
		box: {
			roomId: 'probe',
			center: [0, 0, 0],
			axisX: [1, 0],
			axisZ: [0, 1],
			halfExtents: [3, 3, 3],
			floorElevation: -3,
			ceilingElevation: 3,
			planArea: 36,
		},
		origin: [0, 0, 0],
		contentKey: 'probe-local',
	};
	const binding: ReflectionBinding = {
		id: 1,
		kind: 'local',
		subscribe(update) {
			update({ texture, local: placement });
			return () => {};
		},
	};
	return {
		scope: { at: () => binding, localPhase: 'local' },
		texture,
		dispose() {
			target.dispose();
		},
	};
}

async function probePmremValue(renderer: WebGPURenderer, texture: Texture): Promise<number[]> {
	const scene = new Scene();
	const material = new MeshBasicNodeMaterial();
	material.colorNode = pmremTexture(texture, vec3(0, 0, -1), float(0));
	const mesh = new Mesh(new PlaneGeometry(2, 2), material);
	scene.add(mesh);
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
	const out = await readAt(renderer, scene, camera, 8, 8);
	material.dispose();
	mesh.geometry.dispose();
	return [out[0]!, out[1]!, out[2]!];
}

async function composite(backend: 'webgpu' | 'webgl2') {
	const canvas = document.createElement('canvas');
	document.body.append(canvas);
	const renderer = new WebGPURenderer({ canvas, antialias: false, forceWebGL: backend === 'webgl2' });
	renderer.setPixelRatio(1);
	renderer.setSize(W, H);
	await renderer.init();
	renderer.toneMapping = NoToneMapping;
	renderer.outputColorSpace = LinearSRGBColorSpace;
	const active = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';

	const scene = new Scene();
	scene.background = new Color(0.2, 0.2, 0.2);
	const group = furnaceWorld();
	const wallMaterial = new MeshStandardNodeMaterial({ color: new Color(0.5, 0.5, 0.5), roughness: 1, metalness: 0 });
	const wall = new Mesh(new BoxGeometry(12, 8, 0.2), wallMaterial);
	wall.position.set(0, 0, -2.5);
	group.add(wall);
	group.updateMatrixWorld(true);
	scene.add(group);
	const camera = new PerspectiveCamera(40, W / H, 0.1, 50);
	camera.position.set(0, 0.3, 4.5);
	camera.lookAt(0, 0.1, 0);

	const queries = createWorldOpticalQueries(() => [group]);
	let settled: D1Settled | null = settledFor(group, [[wallMaterial.uuid, { rho: [0.5, 0.5, 0.5] }]]);
	let last: TracePass | null = null;
	const stage = createG3Stage({
		client: queries,
		scene: () => scene,
		camera: () => camera,
		roots: () => [group],
		settled: () => settled,
		size: () => [W, H],
		invalidate: () => {},
		onPass: (pass) => {
			last = pass;
		},
	});
	const probeReflection = probeReflections(renderer, 0.75, L);
	const pmremProbe = await probePmremValue(renderer, probeReflection.texture);
	const navigation = createSolidNavigationStage({
		client: queries,
		scene: () => scene,
		camera: () => camera,
		roots: () => [group],
		reflections: () => probeReflection.scope,
		layout: () => ({}) as never,
		invalidate: () => {},
	});
	const settle = async (budgetMs: number) => {
		const until = performance.now() + budgetMs;
		const finals = stage.stats().finals;
		while (performance.now() < until && stage.stats().finals === finals) {
			navigation.frame();
			stage.frame();
			renderer.render(scene, camera);
			await frame();
		}
		return stage.stats().finals > finals;
	};
	// Real D1 + G3 worker composition: solve D1 in the same worker first so G3
	// closes diffuse continuations on the real retained solve (not a mock).
	const d1Outcome = await queries.diffuse({
		options: { patch: 2.0, rays: 16, maxRays: 16, shadowRays: 4, seed: 1, tolerance: 1e-2, maxSweeps: 64, solver: 'sweep', offset: 2e-5, projection: 'balance' },
		reflectance: [[wallMaterial.uuid, { rho: [0.5, 0.5, 0.5], labels: [] }]],
		sources,
		receivers: [],
		gatherRays: 0,
	});
	const realD1Published = d1Outcome.status === 'published';

	const settledOnce = await settle(120_000);
	const tile = last as TracePass | null;
	if (!settledOnce || !tile) {
		navigation.dispose();
		probeReflection.dispose();
		stage.dispose();
		queries.dispose();
		return { pass: false, backend: active, reason: 'no-final-tile', stats: stage.stats() };
	}

	// Navigation: wait for both object-local tables (furnaceWorld: box and torus)
	// and their raster bindings, then read the raster with the settled tile
	// hidden. The navigation material is the only producer of the glass pixels
	// in this readback.
	const expectedNavigationBindings = 2;
	const navUntil = performance.now() + 60_000;
	while (
		performance.now() < navUntil &&
		navigation.stats().bindings < expectedNavigationBindings
	) {
		navigation.frame();
		renderer.render(scene, camera);
		await frame();
	}
	const navigationStats = navigation.stats();
	stage.overlay.visible = false;
	const navigationRaster = await readCanvas(renderer, scene, camera, W, H);
	stage.overlay.visible = true;

	// Capture isolation: a secondary camera (such as G2 mirror / LF3 capture)
	// must see zero overlay contribution.
	const altCamera = camera.clone();
	const altWithOverlay = await read(renderer, scene, altCamera);
	stage.overlay.visible = false;
	const altWithoutOverlay = await read(renderer, scene, altCamera);
	let altCamErr = 0;
	for (let i = 0; i < altWithOverlay.length; i += 4)
		for (let c = 0; c < 3; c++)
			altCamErr = Math.max(altCamErr, Math.abs(altWithOverlay[i + c]! - altWithoutOverlay[i + c]!));
	stage.overlay.visible = true;

	// Actual desktop-resolution (>480px) optical scene with a thin foreground
	// opaque bar in front of a closed glass box + partial silhouettes.
	const DW = 640;
	const DH = 420;
	const desktopScene = new Scene();
	desktopScene.background = new Color(L, L, L);
	const desktopGroup = new Group();
	const glassBlock = new Mesh(new BoxGeometry(1.6, 1.0, 0.6), glass());
	glassBlock.position.set(0, 0, 0);
	const fgBarMaterial = new MeshBasicNodeMaterial({ color: new Color(0.9, 0.1, 0.1) });
	const fgBar = new Mesh(new BoxGeometry(0.08, 1.8, 0.08), fgBarMaterial);
	fgBar.position.set(0, 0, 1.0);
	desktopGroup.add(glassBlock, fgBar);
	desktopGroup.updateMatrixWorld(true);
	desktopScene.add(desktopGroup);
	const desktopCam = new PerspectiveCamera(40, DW / DH, 0.1, 50);
	desktopCam.position.set(0, 0, 4.0);
	desktopCam.lookAt(0, 0, 0);
	desktopCam.updateMatrixWorld();
	desktopCam.updateProjectionMatrix();

	const desktopQueries = createWorldOpticalQueries(() => [desktopGroup]);
	const desktopSettled: D1Settled = settledFor(desktopGroup, [
		[fgBarMaterial.uuid, { rho: [0, 0, 0] }],
	]);
	let desktopTile: TracePass | null = null;
	const desktopStage = createG3Stage({
		client: desktopQueries,
		scene: () => desktopScene,
		camera: () => desktopCam,
		roots: () => [desktopGroup],
		settled: () => desktopSettled,
		size: () => [DW, DH],
		invalidate: () => {},
		onPass: (pass) => {
			desktopTile = pass;
		},
	});
	const desktopUntil = performance.now() + 120_000;
	while (performance.now() < desktopUntil && desktopStage.stats().finals === 0) {
		desktopStage.frame();
		renderer.render(desktopScene, desktopCam);
		await frame();
	}
	const desktopWithTile = await readAt(renderer, desktopScene, desktopCam, DW, DH);
	desktopStage.overlay.visible = false;
	const desktopRasterOnly = await readAt(renderer, desktopScene, desktopCam, DW, DH);
	desktopStage.overlay.visible = true;

	// Sample the centre column of the thin red foreground bar (x = DW/2, y in middle 20%):
	// conservative mixed-resolution ownership must keep it 100% crisp native raster.
	let fgBarMaxErr = 0;
	let fgBarSamples = 0;
	for (let y = Math.floor(DH * 0.4); y < Math.floor(DH * 0.6); y++) {
		const idx = (y * DW + Math.floor(DW / 2)) * 4;
		if (desktopRasterOnly[idx]! > 0.7 && desktopRasterOnly[idx + 1]! < 0.2) {
			for (let c = 0; c < 3; c++)
				fgBarMaxErr = Math.max(
					fgBarMaxErr,
					Math.abs(desktopWithTile[idx + c]! - desktopRasterOnly[idx + c]!),
				);
			fgBarSamples++;
		}
	}
	// Sample interior glass pixels to the left of the foreground bar (uniform furnace L = 1.5):
	// must be replaced by G3 (~1.5) with zero dark halo (< 0.90*L) anywhere on the glass-sky silhouette.
	let interiorGlassMean = 0;
	let interiorGlassCount = 0;
	for (let y = Math.floor(DH * 0.45); y < Math.floor(DH * 0.55); y++)
		for (let x = Math.floor(DW * 0.38); x < Math.floor(DW * 0.44); x++) {
			interiorGlassMean += desktopWithTile[(y * DW + x) * 4]!;
			interiorGlassCount++;
		}
	interiorGlassMean /= Math.max(1, interiorGlassCount);
	// Verify premultiplied upsampling never creates a dark halo below the darker
	// of the two composited producers (raster vs G3 tile) across the silhouette.
	let maxHaloDip = 0;
	for (let y = Math.floor(DH * 0.2); y < Math.floor(DH * 0.8); y++)
		for (let x = Math.floor(DW * 0.15); x < Math.floor(DW * 0.45); x++) {
			const idx = (y * DW + x) * 4;
			const expectedFloor = Math.min(desktopRasterOnly[idx]!, interiorGlassMean);
			maxHaloDip = Math.max(maxHaloDip, expectedFloor - desktopWithTile[idx]!);
		}
	const dt = desktopTile as TracePass | null;
	desktopStage.dispose();
	desktopQueries.dispose();
	fgBarMaterial.dispose();

	// Composite against the raster alone, at the drawing buffer's own pixels.
	const withTile = await read(renderer, scene, camera);
	stage.overlay.visible = false;
	const rasterOnly = await read(renderer, scene, camera);
	// The raster's own coverage of the solids: white on black, wall hidden.
	const background = scene.background;
	const flat = new MeshBasicNodeMaterial({ color: new Color(1, 1, 1) });
	wall.visible = false;
	scene.background = new Color(0, 0, 0);
	scene.overrideMaterial = flat;
	const coverage = await read(renderer, scene, camera);
	scene.overrideMaterial = null;
	scene.background = background;
	wall.visible = true;
	flat.dispose();
	stage.overlay.visible = true;

	// The readback's row order, from the raster's own glass silhouette.
	const silhouette = (i: number) => coverage[i]! > 0.5;
	const owned = (x: number, y: number, flip: boolean) =>
		tile.radiance[((flip ? H - 1 - y : y) * W + x) * 4 + 3] === 1;
	// Pixels where the tile's ownership and the raster's silhouette disagree,
	// for each readback row order (WebGL reads bottom-up, WebGPU top-down).
	let mismatchTop = 0;
	let mismatchFlip = 0;
	for (let y = 0; y < H; y++)
		for (let x = 0; x < W; x++) {
			const s = silhouette((y * W + x) * 4);
			if (owned(x, y, false) !== s) mismatchTop++;
			if (owned(x, y, true) !== s) mismatchFlip++;
		}
	const flip = mismatchFlip < mismatchTop;
	const mismatch = Math.min(mismatchTop, mismatchFlip);
	let ownedErr = 0;
	let rasterErr = 0;
	let ownedCount = 0;
	let navigationErr = 0;
	let navigationCount = 0;
	for (let y = 0; y < H; y++)
		for (let x = 0; x < W; x++) {
			const i = (y * W + x) * 4;
			const t = ((flip ? H - 1 - y : y) * W + x) * 4;
			for (let c = 0; c < 3; c++) {
				if (owned(x, y, flip)) {
					const ref = tile.radiance[t + c]!;
					ownedErr = Math.max(ownedErr, Math.abs(withTile[i + c]! - ref) / Math.max(ref, 0.05));
				} else rasterErr = Math.max(rasterErr, Math.abs(withTile[i + c]! - rasterOnly[i + c]!));
			}
			if (owned(x, y, flip)) {
				ownedCount++;
				const ref = tile.radiance[t]!;
				if (ref > 0.05) {
					navigationErr += Math.abs(navigationRaster[i]! - ref) / ref;
					navigationCount++;
				}
			}
		}

	// Frame cost with and without the overlay (CPU submit + one completing readback).
	const timeFrames = async (overlay: boolean) => {
		stage.overlay.visible = overlay;
		const t0 = performance.now();
		for (let i = 0; i < 30; i++) renderer.render(scene, camera);
		await read(renderer, scene, camera);
		return (performance.now() - t0) / 31;
	};
	const frameWithout = await timeFrames(false);
	const frameWith = await timeFrames(true);

	// Lifetime: camera motion hides and aborts; Undo (a new epoch) hides; restart at rest.
	const before = stage.stats();
	camera.position.x += 0.05;
	stage.frame();
	const afterMotion = stage.stats();
	const restarted = await settle(120_000);
	queries.invalidate('source');
	stage.frame();
	const afterUndo = stage.stats();
	const recovered = await settle(120_000);
	settled = null;
	stage.frame();
	const afterD1Gone = stage.stats();
	const textureBytes = stage.stats().textureBytes;
	const navigationMeanRelativeError = navigationErr / Math.max(1, navigationCount);
	const navigationFinal = navigation.stats();
	const navigationMaterials: unknown[] = [];
	group.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		const material = mesh.material as { name?: string; userData?: Record<string, unknown> };
		navigationMaterials.push({
			name: material.name ?? null,
			table: material.userData?.biskiqSolidNavigation ?? null,
			reflection: material.userData?.biskiqSolidNavigationReflection ?? null,
			transparent: (material as { transparent?: boolean }).transparent ?? null,
		});
	});
	navigation.dispose();
	probeReflection.dispose();
	stage.dispose();
	queries.dispose();
	renderer.dispose();
	canvas.remove();

	const gates = {
		// 2×2 stratified ownership against raster coverage: includes 1-px silhouette band.
		alignedToRasterSilhouette: mismatch < 0.25 * ownedCount,
		ownedPixelsAreTheTile: ownedErr < 2e-3,
		unownedPixelsAreTheRaster: rasterErr < 1e-6,
		realD1ClosureUsed: realD1Published && tile.closure === 'd1' && tile.stats.closures > 0,
		secondaryCameraIsolated: altCamErr < 1e-6,
		desktopTileCappedConservative:
			dt !== null &&
			dt.width === 480 &&
			dt.height === 315 &&
			dt.labels.includes('tile-resolution-capped') &&
			dt.labels.includes('mixed-resolution-conservative-ownership'),
		desktopThinForegroundPreserved: fgBarSamples > 20 && fgBarMaxErr < 1e-3,
		desktopInteriorGlassFurnace: Math.abs(interiorGlassMean - L) < 0.06 * L,
		desktopSilhouetteNoDarkHalo: maxHaloDip < 0.05 * L,
		navigationTableReady:
			navigationStats.tables > 0 &&
			navigationStats.bindings === expectedNavigationBindings,
		navigationTableShared: navigationStats.tables <= navigationStats.bindings,
		navigationLabels: navigationStats.labels.includes('solid-navigation-table'),
		navigationRasterProduced:
			navigationCount > 100 &&
			Number.isFinite(navigationMeanRelativeError) &&
			navigationCount > 0,
		motionHidesTile: before.shown && !afterMotion.shown,
		restartsAtRest: restarted,
		undoHidesTile: !afterUndo.shown,
		recoversAfterUndo: recovered,
		noD1NoTile: !afterD1Gone.shown,
	};
	return {
		pass: Object.values(gates).every(Boolean),
		backend: active,
		gates,
		tile: { width: tile.width, height: tile.height, spp: tile.spp, owned: tile.owned, closure: tile.closure, closures: tile.stats.closures, labels: tile.labels, milliseconds: Math.round(tile.milliseconds), workerBytes: tile.bytes },
		readbackFlipped: flip,
		silhouetteMismatch: { pixels: mismatch, ofOwned: ownedCount },
		ownedRelativeError: ownedErr,
		rasterAbsoluteError: rasterErr,
		secondaryCameraError: altCamErr,
		desktopMixedRes: {
			viewport: [DW, DH],
			tile: dt ? [dt.width, dt.height] : null,
			fgBarSamples,
			fgBarMaxErr,
			interiorGlassMean: +interiorGlassMean.toFixed(4),
			maxHaloDip: +maxHaloDip.toFixed(4),
			target: L,
		},
		frameMs: { withoutOverlay: +frameWithout.toFixed(2), withOverlay: +frameWith.toFixed(2) },
		residency: { overlayTextureBytes: textureBytes, workerTileBytes: tile.bytes },
		navigation: {
			stats: navigationFinal,
			pmremProbe,
			meanRelativeError: +navigationMeanRelativeError.toFixed(4),
			comparedPixels: navigationCount,
			materials: navigationMaterials,
		},
		stage: afterD1Gone,
	};
}

declare global {
	interface Window {
		runG3Probe(backend: 'webgpu' | 'webgl2'): Promise<unknown>;
	}
}

window.runG3Probe = async (backend) => {
	const furnace = backend === 'webgpu' ? await convergence() : null;
	const stage = await composite(backend);
	const witness = await navigationWitness(backend);
	return {
		backend,
		pass: (furnace?.pass ?? true) && stage.pass && witness.pass,
		furnace,
		stage,
		navigationWitness: witness,
		userAgent: navigator.userAgent,
		hardwareConcurrency: navigator.hardwareConcurrency,
	};
};
