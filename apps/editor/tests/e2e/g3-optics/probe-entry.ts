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
	Group,
	HalfFloatType,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	RenderTarget,
	Scene,
	TorusGeometry,
	WebGPURenderer,
} from 'three/webgpu';
import { createWorldOpticalQueries } from '../../../src/lib/render/optics/client';
import { createOpticalSolidMaterial } from '../../../src/lib/render/resources/optical-solid-material';
import { createG3Stage } from '../../../src/lib/render/transport/stage';
import { participants } from '../../../src/lib/render/skylight/participants';
import { transportShading } from '../../../src/lib/render/transport/shading';
import type { TraceOutcome, TracePass } from '../../../src/lib/render/transport/host';
import type { DiffuseSources } from '../../../src/lib/render/diffuse/types';
import type { D1Settled } from '../../../src/lib/render/skylight/bounce-d1';
import { uniformSky } from '../d1-qualification/fixtures';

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

async function readAt(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, w: number, h: number) {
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

const read = (renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera) =>
	readAt(renderer, scene, camera, W, H);

function halfToFloat(h: number) {
	const s = h & 0x8000 ? -1 : 1;
	const e = (h >> 10) & 0x1f;
	const f = h & 0x3ff;
	if (e === 0) return s * 2 ** -14 * (f / 1024);
	if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
	return s * 2 ** (e - 15) * (1 + f / 1024);
}

const frame = () => new Promise((resolve) => setTimeout(resolve, 16));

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
	const settle = async (budgetMs: number) => {
		const until = performance.now() + budgetMs;
		const finals = stage.stats().finals;
		while (performance.now() < until && stage.stats().finals === finals) {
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
		stage.dispose();
		queries.dispose();
		return { pass: false, backend: active, reason: 'no-final-tile', stats: stage.stats() };
	}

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

	// Capped-resolution (>480px) premultiplied-alpha halo check (CE7):
	// render the tile over a uniform furnace background (L) at 640×420.
	const DW = 640;
	const DH = 420;
	const haloScene = new Scene();
	haloScene.background = new Color(L, L, L);
	const haloTile = {
		...tile,
		radiance: new Float32Array(tile.radiance.length),
	};
	for (let i = 0; i < tile.radiance.length; i += 4) {
		if (tile.radiance[i + 3] === 1) {
			haloTile.radiance[i] = L;
			haloTile.radiance[i + 1] = L;
			haloTile.radiance[i + 2] = L;
			haloTile.radiance[i + 3] = 1;
		}
	}
	const haloStage = createG3Stage({
		client: queries,
		scene: () => haloScene,
		camera: () => camera,
		roots: () => [],
		settled: () => null,
		size: () => [DW, DH],
		invalidate: () => {},
	});
	haloScene.add(haloStage.overlay);
	const haloOverlay = (await import('../../../src/lib/render/transport/overlay')).createTileOverlay(
		(cam) => cam === camera,
	);
	haloOverlay.install(haloTile);
	haloOverlay.mesh.visible = true;
	haloScene.add(haloOverlay.mesh);
	const haloFrame = await readAt(renderer, haloScene, camera, DW, DH);
	let minHalo = Infinity;
	let maxHalo = -Infinity;
	for (let i = 0; i < haloFrame.length; i += 4) {
		minHalo = Math.min(minHalo, haloFrame[i]!);
		maxHalo = Math.max(maxHalo, haloFrame[i]!);
	}
	haloOverlay.dispose();
	haloStage.dispose();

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
			if (owned(x, y, flip)) ownedCount++;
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
		cappedUpsampleNoDarkHalo: minHalo > L * 0.98 && maxHalo < L * 1.02,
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
		cappedUpsampleRange: { min: +minHalo.toFixed(4), max: +maxHalo.toFixed(4), target: L },
		frameMs: { withoutOverlay: +frameWithout.toFixed(2), withOverlay: +frameWith.toFixed(2) },
		residency: { overlayTextureBytes: textureBytes, workerTileBytes: tile.bytes },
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
	return {
		backend,
		pass: (furnace?.pass ?? true) && stage.pass,
		furnace,
		stage,
		userAgent: navigator.userAgent,
		hardwareConcurrency: navigator.hardwareConcurrency,
	};
};
