/**
 * T2 G2 — production planar mirror and qualified thin pane probe.
 *
 * The probe builds the **production** bindings: `createThinPaneMaterial`, the
 * production `createFrameOptics` stage and the production V1 capture. It runs
 * them on the packaged Chromium's WebGPU backend and its forced WebGL2 backend,
 * then compares the pixels with independent optical references:
 *
 * - the sheet's `T_sheet` at the fragment's own incidence (normal 12/13);
 * - the plan's P7 gates: behind-pane patch ΔE00, the outside-specular p99 and
 *   the extra background pass count, at three pan positions;
 * - the planar mirror's reflected-ray pixel and its parallax within the plan's
 *   larger-of-2-pixels-or-one-texel bound;
 * - V1's straight-segment attenuation from the actual pane material;
 * - residency bytes and the no-pane recovery.
 *
 * A pane drawn without its resolve is visibly wrong (black), never plausible:
 * the probe therefore also checks that a removed pane stops adding passes.
 */
import {
	AmbientLight,
	BoxGeometry,
	CanvasTexture,
	Color,
	CylinderGeometry,
	DoubleSide,
	FrontSide,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicMaterial,
	MeshStandardNodeMaterial,
	NearestFilter,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	Quaternion,
	RenderTarget,
	Scene,
	SRGBColorSpace,
	UnsignedByteType,
	Vector3,
	WebGPURenderer,
} from 'three/webgpu';
import { createFrameOptics } from '../../../src/lib/render/optical/frame-optics';
import { createThinPaneMaterial } from '../../../src/lib/render/resources/thin-pane-material';
import {
	planeThrough,
	reflectCamera,
	reflectPoint,
	type Plane,
} from '../../../src/lib/render/optical/mirror-geometry';
import { sheetTransmittance } from '../../../src/lib/render/optical/sheet-optics';
import { createOpticalCapture } from '../../../src/lib/render/optics/capture';
import { OpticalScene } from '../../../src/lib/render/optics/scene';
import { queryOpticalScene } from '../../../src/lib/render/optics/query';
import {
	brightCentroid,
	brightestPixel,
	deltaE00,
	linearToSrgb,
	meanPatch,
	outsideSpecularPercentile,
	srgbChannelToLinear,
} from './measure';
import { runProductionFixture } from './fixture';
import {
	createFramePresenter,
	type FramePresenter,
} from '../../../src/lib/render/presentation/frame-presenter';
import { drawStageSnapshotScene } from '../../../src/lib/authoring/stage/shell/stage-snapshot-scene';

/** IEEE 754 half to float, for the half-float source targets. */
function halfToFloat(bits: number): number {
	const sign = (bits & 0x8000) === 0 ? 1 : -1;
	const exponent = (bits >> 10) & 0x1f;
	const fraction = bits & 0x3ff;
	if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
	if (exponent === 31) return fraction === 0 ? sign * Infinity : Number.NaN;
	return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

function pngHalf(pixels: Uint16Array): string {
	const canvas = document.createElement('canvas');
	canvas.width = SIZE;
	canvas.height = SIZE;
	const context = canvas.getContext('2d')!;
	const image = context.createImageData(SIZE, SIZE);
	for (let i = 0; i < SIZE * SIZE; i += 1) {
		for (let channel = 0; channel < 3; channel += 1) {
			const value = halfToFloat(pixels[i * 4 + channel]!);
			image.data[i * 4 + channel] = Math.round(
				255 * Math.min(1, Math.max(0, linearToSrgb(Number.isFinite(value) ? value : 0))),
			);
		}
		image.data[i * 4 + 3] = 255;
	}
	context.putImageData(image, 0, 0);
	return canvas.toDataURL('image/png').split(',')[1]!;
}

function png(pixels: Uint8Array): string {
	const canvas = document.createElement('canvas');
	canvas.width = SIZE;
	canvas.height = SIZE;
	const context = canvas.getContext('2d')!;
	const image = context.createImageData(SIZE, SIZE);
	for (let i = 0; i < SIZE * SIZE; i += 1) {
		for (let channel = 0; channel < 3; channel += 1)
			image.data[i * 4 + channel] = Math.round(
				255 * linearToSrgb(pixels[i * 4 + channel]! / 255),
			);
		image.data[i * 4 + 3] = 255;
	}
	context.putImageData(image, 0, 0);
	return canvas.toDataURL('image/png').split(',')[1]!;
}

const SIZE = 256;
const PATCHES = [
	{ name: 'left', x: 92, y: 160 },
	{ name: 'right', x: 164, y: 160 },
];

type Frame = {
	pixels: Uint8Array;
	passes: number;
	backgroundBytes: number;
	reflectionBytes: number;
	unsupported: readonly string[];
	receivers: number;
};

function artworkTexture(): CanvasTexture {
	const canvas = document.createElement('canvas');
	canvas.width = 2;
	canvas.height = 1;
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#808080';
	context.fillRect(0, 0, 1, 1);
	context.fillStyle = '#b05020';
	context.fillRect(1, 0, 1, 1);
	const texture = new CanvasTexture(canvas);
	texture.magFilter = NearestFilter;
	texture.minFilter = NearestFilter;
	texture.colorSpace = SRGBColorSpace;
	return texture;
}

function card(colour: string, width: number, height: number): Mesh {
	const material = new MeshBasicMaterial({
		color: colour,
		side: DoubleSide,
		toneMapped: false,
	});
	const mesh = new Mesh(new PlaneGeometry(width, height), material);
	mesh.name = `card:${colour}`;
	return mesh;
}

/** NDC to top-left pixel of the readback. */
function pixelOf(ndc: readonly [number, number], size: number) {
	return {
		x: Math.min(size - 1, Math.max(0, Math.round((ndc[0] * 0.5 + 0.5) * size))),
		y: Math.min(size - 1, Math.max(0, Math.round((0.5 - ndc[1] * 0.5) * size))),
	};
}

function projectNdc(point: Vector3, camera: PerspectiveCamera): [number, number] {
	const projected = point.clone().project(camera);
	return [projected.x, projected.y];
}

/** The production's reflected-camera construction, reused as the probe's witness. */
function virtualCamera(camera: PerspectiveCamera, plane: Plane): PerspectiveCamera {
	const forward = camera.getWorldDirection(new Vector3());
	const up = camera.up.clone().applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
	const pose = {
		position: camera.position.toArray() as [number, number, number],
		forward: [forward.x, forward.y, forward.z] as [number, number, number],
		up: [up.x, up.y, up.z] as [number, number, number],
	};
	const reflected = reflectCamera(plane, pose)!;
	const clone = camera.clone();
	clone.position.set(...reflected.position);
	clone.up.set(...reflected.up);
	clone.lookAt(
		reflected.position[0] + reflected.forward[0],
		reflected.position[1] + reflected.forward[1],
		reflected.position[2] + reflected.forward[2],
	);
	clone.projectionMatrix.copy(camera.projectionMatrix);
	clone.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
	clone.updateMatrixWorld(true);
	return clone;
}

export async function runProbe(backend: 'webgpu' | 'webgl2'): Promise<unknown> {
	const canvas = document.createElement('canvas');
	canvas.width = SIZE;
	canvas.height = SIZE;
	document.body.append(canvas);
	const renderer = new WebGPURenderer({
		canvas,
		antialias: false,
		forceWebGL: backend === 'webgl2',
	});
	renderer.setSize(SIZE, SIZE, false);
	renderer.toneMapping = NoToneMapping;
	renderer.outputColorSpace = SRGBColorSpace;
	// The raster direct witness needs the shadow path the Stage enables. Set it
	// before any material compiles, so no light node is built without shadows.
	renderer.shadowMap.enabled = true;
	await renderer.init();
	const rawRender = renderer.render.bind(renderer);
	const optics = createFrameOptics({ renderer, rawRender });
	/** Draw and discover with the backend's actual clip and reversed-depth convention. */
	function adoptCameraConvention(camera: PerspectiveCamera): void {
		camera.coordinateSystem = renderer.coordinateSystem;
		(camera as unknown as { _reversedDepth: boolean })._reversedDepth =
			renderer.reversedDepthBuffer;
		camera.updateProjectionMatrix();
	}
	// A linear readback target: the probe compares physical ratios and sRGB
	// differences, so the encode must happen exactly once, in `measure.ts`.
	const target = new RenderTarget(SIZE, SIZE, { type: UnsignedByteType });
	target.texture.colorSpace = LinearSRGBColorSpace;
	const pixels = new Uint8Array(SIZE * SIZE * 4);

	/** Reads a target in top-left row order on both backends. */
	async function readRows(readTarget: RenderTarget): Promise<Uint8Array> {
		const data = (await renderer.readRenderTargetPixelsAsync(
			readTarget,
			0,
			0,
			SIZE,
			SIZE,
		)) as Uint8Array;
		if (backend !== 'webgl2') return data;
		// WebGL returns the framebuffer bottom row first; the probe's measurements
		// and images are in top-left pixel coordinates on both backends.
		const flipped = new Uint8Array(data.length);
		const stride = SIZE * 4;
		for (let row = 0; row < SIZE; row += 1)
			flipped.set(data.subarray((SIZE - 1 - row) * stride, (SIZE - row) * stride), row * stride);
		return flipped;
	}

	/** Half-float targets need the row flip in elements, not bytes. */
	async function readHalf(readTarget: RenderTarget): Promise<Uint16Array> {
		const data = (await renderer.readRenderTargetPixelsAsync(
			readTarget,
			0,
			0,
			SIZE,
			SIZE,
		)) as Uint16Array;
		if (backend !== 'webgl2') return data;
		const flipped = new Uint16Array(data.length);
		const stride = SIZE * 4;
		for (let row = 0; row < SIZE; row += 1)
			flipped.set(data.subarray((SIZE - 1 - row) * stride, (SIZE - row) * stride), row * stride);
		return flipped;
	}

	async function draw(scene: Scene, camera: PerspectiveCamera): Promise<Frame> {
		scene.updateMatrixWorld(true);
		adoptCameraConvention(camera);
		camera.updateMatrixWorld(true);
		optics.prepare(scene, camera, null);
		renderer.setRenderTarget(target);
		renderer.render(scene, camera);
		pixels.set(await readRows(target));
		const stats = optics.stats();
		const receivers = optics.receivers();
		return {
			pixels: pixels.slice(),
			passes: stats.passes,
			backgroundBytes: stats.backgroundBytes,
			reflectionBytes: stats.reflectionBytes,
			unsupported: stats.unsupported,
			receivers: (receivers?.panes.length ?? 0) + (receivers?.mirror ? 1 : 0),
		};
	}

	/** Present through the real FramePresenter, then read its single output. */
	async function drawWith(
		presenter: FramePresenter,
		scene: Scene,
		camera: PerspectiveCamera,
		inkLayer: number | null = null,
	): Promise<Uint8Array> {
		presenter.setInkLayer(inkLayer);
		scene.updateMatrixWorld(true);
		adoptCameraConvention(camera);
		camera.updateMatrixWorld(true);
		renderer.setRenderTarget(target);
		presenter.draw(scene, camera, () => renderer.render(scene, camera));
		// A one-pixel read forces the draw to complete before the full readback;
		// the WebGPU backend otherwise hands back the previous map's shading.
		await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
		pixels.set(await readRows(target));
		return pixels.slice();
	}

	// The production fixture runs on the renderer before the optical probes. Its
	// raster witness needs a shadow map the renderer has not already consumed on
	// this canvas, and the probes' own many-scene history leaves one that the
	// WebGPU backend will not refresh.
	const production = await runProductionFixture({
		renderer,
		rawRender,
		draw: drawWith,
		raw: async (scene, camera) => {
			scene.updateMatrixWorld(true);
			adoptCameraConvention(camera);
			camera.updateMatrixWorld(true);
			renderer.setRenderTarget(target);
			rawRender(scene, camera);
			return readRows(target);
		},
		snapshot: async (scene, camera, snapshotPresenter, inspect) => {
			scene.updateMatrixWorld(true);
			adoptCameraConvention(camera);
			camera.updateMatrixWorld(true);
			renderer.setRenderTarget(target);
			let inspected = false;
			// The production route: the facade calls the presenter's ordinary draw;
			// the owner's explicit snapshot purpose makes that draw forward without
			// optics. Headless, `presenter.draw` is the same entry the facade uses,
			// so `inspected` sees exactly what the snapshot would draw.
			drawStageSnapshotScene(
				scene,
				camera,
				(drawScene, drawCamera) => {
					snapshotPresenter.drawSnapshot(() =>
						snapshotPresenter.draw(drawScene, drawCamera, () => {
							inspected = inspect?.() ?? true;
							rawRender(drawScene, drawCamera);
						}),
					);
				},
				null,
			);
			await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
			pixels.set(await readRows(target));
			return {
				pixels: pixels.slice(),
				inspected,
				snapshotDraws: snapshotPresenter.stats().snapshotDraws,
			};
		},
		read: readHalf,
		half: halfToFloat,
	});

	// ------------------ M6 · populated Collector's Cabinet at the admitted cap
	// A representative populated cabinet: carcase, shelves and props, a dominant
	// mirror, and three glazed panes (two door sheets and one top sheet). The cap
	// admits the two largest panes and labels the third. This is the architecture's
	// maximum admitted receiver count: one mirror plus two panes. The measurement
	// is bounded evidence for I1 (frame cost) and I2 (target residency), not a
	// trigger for optimisation.
	function populatedCabinet() {
		const scene = new Scene();
		scene.background = new Color(0x000000);
		const wall = new Mesh(
			new PlaneGeometry(14, 9),
			new MeshStandardNodeMaterial({ color: 0x2a2c30, roughness: 1, metalness: 0 }),
		);
		wall.position.set(0, 1.5, -2.5);
		const wood = new MeshStandardNodeMaterial({ color: 0x4a3524, roughness: 0.62, metalness: 0 });
		const carcase = new Mesh(new BoxGeometry(2.8, 1.3, 0.5), wood);
		carcase.position.set(0, 0.85, -1.7);
		const plinth = new Mesh(
			new BoxGeometry(2.9, 0.09, 0.55),
			new MeshStandardNodeMaterial({ color: 0x1d1a17, roughness: 0.9, metalness: 0 }),
		);
		plinth.position.set(0, 0.16, -1.7);
		const shelfA = new Mesh(new BoxGeometry(2.6, 0.04, 0.46), wood);
		shelfA.position.set(0, 0.62, -1.7);
		const shelfB = new Mesh(new BoxGeometry(2.6, 0.04, 0.46), wood);
		shelfB.position.set(0, 1.08, -1.7);
		const mirror = new Mesh(
			new PlaneGeometry(1.05, 0.72),
			new MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.02, metalness: 1 }),
		);
		mirror.position.set(0, 1.02, -1.44);
		const paneRecipe = createThinPaneMaterial({ colour: '#ffffff', roughness: 0.03 });
		const door = (x: number) => {
			const mesh = new Mesh(new PlaneGeometry(0.74, 0.9), paneRecipe.material);
			mesh.position.set(x, 0.78, -1.06);
			scene.add(mesh);
			return mesh;
		};
		const left = door(-0.88);
		const right = door(0.88);
		const top = new Mesh(new PlaneGeometry(0.54, 0.4), paneRecipe.material);
		top.position.set(0, 1.5, -1.12);
		const vase = new Mesh(
			new CylinderGeometry(0.1, 0.14, 0.34, 16),
			new MeshStandardNodeMaterial({ color: 0x9fb7b2, roughness: 0.32, metalness: 0 }),
		);
		vase.position.set(-0.72, 0.81, -1.6);
		const books = new Mesh(
			new BoxGeometry(0.3, 0.22, 0.2),
			new MeshStandardNodeMaterial({ color: 0x7a3b2e, roughness: 0.8, metalness: 0 }),
		);
		books.position.set(0.72, 0.75, -1.6);
		const bowl = new Mesh(
			new CylinderGeometry(0.16, 0.08, 0.12, 18),
			new MeshStandardNodeMaterial({ color: 0xc9c2b4, roughness: 0.4, metalness: 0 }),
		);
		bowl.position.set(0.2, 0.66, -1.58);
		// The red card is behind the viewer, so only the mirror can show it.
		const red = card('#ff2000', 1.2, 1.2);
		red.position.set(-0.91, 0.2, 5);
		// The green card sits behind the left door, so its pixel is transmission.
		const greenThrough = card('#00ff40', 0.5, 0.5);
		greenThrough.position.set(-0.88, 0.78, -1.22);
		scene.add(wall, carcase, plinth, shelfA, shelfB, mirror, top, vase, books, bowl, red, greenThrough);
		return { scene, mirror, panes: [left, right, top], paneRecipe };
	}
	const cabinet = populatedCabinet();
	const cabinetCamera = new PerspectiveCamera(42, 1, 0.1, 30);
	cabinetCamera.position.set(0.7, 1.65, 3.5);
	cabinetCamera.lookAt(0, 0.9, -1.2);
	cabinetCamera.updateMatrixWorld(true);
	const cabinetPresenter = createFramePresenter({ renderer, rawRender });
	const cabinetFrame = await drawWith(cabinetPresenter, cabinet.scene, cabinetCamera);
	const cabinetStats = cabinetPresenter.stats().optics;
	// The independent pixel: project the green card itself through the primary camera.
	const greenNdc = new Vector3(-0.88, 0.78, -1.22).project(cabinetCamera);
	const greenPixelAt = pixelOf([greenNdc.x, greenNdc.y], SIZE);
	const cabinetThrough = meanPatch(cabinetFrame, SIZE, greenPixelAt.x, greenPixelAt.y, 3);
	let cabinetRed = 0;
	for (let offset = 0; offset < cabinetFrame.length; offset += 4)
		if (cabinetFrame[offset]! > 120 && cabinetFrame[offset + 1]! < 40) cabinetRed += 1;
	const residencyOf = (stats: typeof cabinetStats) => {
		const [width, height] = stats.size ?? [SIZE, SIZE];
		const views = stats.reflectedPanes + (stats.mirror ? 1 : 0);
		const depthBytes = (views + (stats.backgroundBytes > 0 ? 1 : 0)) * width * height * 4;
		return {
			at: [width, height] as [number, number],
			targets: views + (stats.backgroundBytes > 0 ? 1 : 0),
			backgroundBytes: stats.backgroundBytes,
			reflectionBytes: stats.reflectionBytes,
			depthBytes,
			totalBytes: stats.backgroundBytes + stats.reflectionBytes + depthBytes,
		};
	};
	const cabinetResidency = residencyOf(cabinetStats);
	// Resize recovery: the stage reallocates every target at the drawing buffer's
	// size, keeps the same pane sample, and returns to the exact previous bytes.
	renderer.setSize(512, 512, false);
	const resizedFrame = await drawWith(cabinetPresenter, cabinet.scene, cabinetCamera);
	const resizedStats = cabinetPresenter.stats().optics;
	const resizedResidency = residencyOf(resizedStats);
	const resizedThrough = meanPatch(resizedFrame, SIZE, greenPixelAt.x, greenPixelAt.y, 3);
	renderer.setSize(SIZE, SIZE, false);
	const restoredFrame = await drawWith(cabinetPresenter, cabinet.scene, cabinetCamera);
	const restoredStats = cabinetPresenter.stats().optics;
	const restoredResidency = residencyOf(restoredStats);
	const restoredThrough = meanPatch(restoredFrame, SIZE, greenPixelAt.x, greenPixelAt.y, 3);
	// Frame cost at product resolution: the full World plus the cap's four optical
	// passes. The bare control hides the mirror and every pane, so the difference
	// also includes their primary receiver draws, not only the optical passes.
	const cabinetWidth = 1280;
	const cabinetHeight = 720;
	const cabinetCostTarget = new RenderTarget(cabinetWidth, cabinetHeight, {
		type: UnsignedByteType,
	});
	cabinetCostTarget.texture.colorSpace = LinearSRGBColorSpace;
	renderer.setSize(cabinetWidth, cabinetHeight, false);
	cabinetCamera.aspect = cabinetWidth / cabinetHeight;
	cabinetCamera.updateProjectionMatrix();
	async function cabinetCost(visible: boolean): Promise<number> {
		for (const mesh of [cabinet.mirror, ...cabinet.panes]) mesh.visible = visible;
		const frame = () => {
			cabinet.scene.updateMatrixWorld(true);
			cabinetCamera.updateMatrixWorld(true);
			renderer.setRenderTarget(cabinetCostTarget);
			cabinetPresenter.draw(cabinet.scene, cabinetCamera, () =>
				renderer.render(cabinet.scene, cabinetCamera),
			);
		};
		for (let warm = 0; warm < 4; warm += 1) frame();
		await renderer.readRenderTargetPixelsAsync(cabinetCostTarget, 0, 0, 1, 1);
		const start = performance.now();
		for (let timed = 0; timed < 30; timed += 1) frame();
		await renderer.readRenderTargetPixelsAsync(cabinetCostTarget, 0, 0, 1, 1);
		return (performance.now() - start) / 30;
	}
	const cabinetMs = await cabinetCost(true);
	// The targets resident at the product resolution, before the bare control
	// hides the optical receivers.
	const cabinetCostResidency = residencyOf(cabinetPresenter.stats().optics);
	const cabinetBareMs = await cabinetCost(false);
	for (const mesh of [cabinet.mirror, ...cabinet.panes]) mesh.visible = true;
	renderer.setSize(SIZE, SIZE, false);
	cabinetCamera.aspect = 1;
	cabinetCamera.updateProjectionMatrix();
	cabinetCostTarget.dispose();
	const cabinetCapped = cabinetStats.unsupported.filter((reason) =>
		reason.startsWith('pane-reflection-cap:'),
	);
	const cabinetDetail = {
		admitted: cabinetStats.admittedPanes + (cabinetStats.mirror ? 1 : 0),
		panes: cabinetStats.panes,
		fallbackPanes: cabinetStats.fallbackPanes,
		passes: cabinetStats.passes,
		capped: cabinetCapped,
		residency: cabinetResidency,
		atCost: cabinetCostResidency,
		resized: resizedResidency,
		restored: restoredResidency,
		resize: {
			size: resizedStats.size,
			restoredSize: restoredStats.size,
			pane: cabinetThrough,
			resizedPane: resizedThrough,
			restoredPane: restoredThrough,
		},
		cost: {
			ms: cabinetMs,
			bareMs: cabinetBareMs,
			differenceMs: cabinetMs - cabinetBareMs,
			differenceIncludes:
				'optical passes and the primary mirror/pane draws the bare control hides',
			resolution: [cabinetWidth, cabinetHeight] as [number, number],
		},
		pixels: { greenThrough: cabinetThrough, redInFrame: cabinetRed },
	};
	cabinetPresenter.dispose();
	cabinet.paneRecipe.material.dispose();

	function patchMeans(frame: Frame) {
		const means: Record<string, number[]> = {};
		for (const patch of PATCHES)
			means[patch.name] = meanPatch(frame.pixels, SIZE, patch.x, patch.y);
		return means;
	}

	// ---------------------------------------------------------------- pane scene
	const paneScene = new Scene();
	paneScene.background = new Color(0x101418);
	const camera = new PerspectiveCamera(50, 1, 0.1, 20);
	const pane = createThinPaneMaterial({ colour: '#ffffff', roughness: 0.02 });
	const paneMesh = new Mesh(new PlaneGeometry(8, 8), pane.material);
	paneMesh.name = 'pane';
	paneScene.add(paneMesh);
	const artwork = new Mesh(
		new PlaneGeometry(6, 6),
		new MeshBasicMaterial({ map: artworkTexture(), toneMapped: false }),
	);
	artwork.position.set(0, 0, -1);
	paneScene.add(artwork);
	// A small, bright, off-camera card behind the viewer: the pane's coherent
	// reflection. Its footprint is under 1% of the frame, so the P7 p99 measures
	// the behind-pane field, not this highlight.
	const reflector = card('#fff2c0', 0.25, 0.25);
	reflector.position.set(1.6, 1.5, 2.4);
	paneScene.add(reflector);
	paneScene.add(new AmbientLight(0xffffff, 1));

	async function paneFrame(visible: boolean, pan: number): Promise<Frame> {
		paneMesh.visible = visible;
		camera.position.set(pan, 0, 4);
		camera.lookAt(pan, 0, 0);
		return draw(paneScene, camera);
	}

	async function paneFrameFrom(visible: boolean, position: Vector3): Promise<Frame> {
		paneMesh.visible = visible;
		camera.position.copy(position);
		camera.lookAt(0, 0, 0);
		return draw(paneScene, camera);
	}

	const paneRows: unknown[] = [];
	let worstPatch = 0;
	let worstOutside = 0;
	let maxBackgroundPasses = 0;
	let lastCovered: Frame | null = null;
	for (const pan of [-0.2, 0, 0.2]) {
		const bare = await paneFrame(false, pan);
		const covered = await paneFrame(true, pan);
		lastCovered = covered;
		const bareMeans = patchMeans(bare);
		const coveredMeans = patchMeans(covered);
		const deltas: Record<string, number> = {};
		for (const { name } of PATCHES)
			deltas[name] = deltaE00(bareMeans[name]!, coveredMeans[name]!);
		const outside = outsideSpecularPercentile(bare.pixels, covered.pixels, SIZE);
		worstPatch = Math.max(worstPatch, ...Object.values(deltas));
		worstOutside = Math.max(worstOutside, outside.value);
		// The pane's own resolve is exactly one background pass; the reflected
		// secondary view is a separate reflected-world pass.
		const backgroundPasses = covered.passes - bare.passes - 1;
		maxBackgroundPasses = Math.max(maxBackgroundPasses, backgroundPasses);
		paneRows.push({
			pan,
			deltas,
			outsideSpecularP99: outside.value,
			changedFraction: outside.changed,
			coveredPasses: covered.passes,
			barePasses: bare.passes,
			backgroundPasses,
			reflectionPasses: 1,
			barePatches: bareMeans,
			coveredPatches: coveredMeans,
		});
	}

	// Oblique incidence: the measured linear transmission ratio against the
	// reference `T(cos)/T(1)`. The pane lies at z = 0 and the target is the origin.
	const obliquePosition = new Vector3(
		Math.sin((40 * Math.PI) / 180) * 4,
		0,
		Math.cos((40 * Math.PI) / 180) * 4,
	);
	const bareOblique = await paneFrameFrom(false, obliquePosition);
	const coveredOblique = await paneFrameFrom(true, obliquePosition);
	// The sampled pixel's incidence comes from the primary camera ray through
	// that pixel and the pane plane — not from the camera's centre angle.
	const sampleX = 96;
	const sampleY = 128;
	const ndc: [number, number] = [(sampleX + 0.5) / SIZE * 2 - 1, 1 - (sampleY + 0.5) / SIZE * 2];
	const unprojected = new Vector3(ndc[0], ndc[1], 0.5).unproject(camera);
	const ray = unprojected.sub(camera.position).normalize();
	const t = (0 - camera.position.z) / ray.z;
	const hit = camera.position.clone().addScaledVector(ray, t);
	const toCamera = camera.position.clone().sub(hit);
	const cosine = Math.abs(toCamera.normalize().z);
	// Sample the grey field away from the reflected highlight and the artwork seam.
	const measuredOblique = meanPatch(coveredOblique.pixels, SIZE, sampleX, sampleY, 10).map(
		(value) => srgbChannelToLinear(value),
	);
	const bareCentre = meanPatch(bareOblique.pixels, SIZE, sampleX, sampleY, 10).map((value) =>
		srgbChannelToLinear(value),
	);
	const obliqueRatio = measuredOblique.map((value, i) => value / Math.max(1e-9, bareCentre[i]!));
	// The bare field is the same radiance, so the covered/bare ratio is T(cos)
	// itself; no normal-incidence division enters the reference.
	const referenceOblique = sheetTransmittance(cosine);
	const obliqueError = Math.max(
		...obliqueRatio.map((value) => Math.abs(value - referenceOblique)),
	);

	// An occluder behind the pane must stay behind it.
	// A black card between the pane and the artwork must stay behind the sheet:
	// it is imaged through the transmission, never drawn over the pane.
	const occluder = card('#000000', 1.2, 1.2);
	occluder.position.set(0, 0, -0.5);
	paneScene.add(occluder);
	const occluded = await paneFrame(true, 0);
	const occludedPixel = meanPatch(occluded.pixels, SIZE, 128, 128);
	const occludedDark = Math.max(...occludedPixel) < 0.02;
	const bareOccluded = await paneFrame(false, 0);
	// Prove the pane samples the actual resolved background: read the stage's own
	// target for the frame with the occluder.
	const resolvedBackground = optics.sources().background;
	const backgroundPixels = new Uint16Array(SIZE * SIZE * 4);
	if (resolvedBackground) {
		await paneFrame(true, 0);
		const target = optics.sources().background!;
		backgroundPixels.set(
			(await readRows(target)) as unknown as Uint16Array,
		);
	}
	const backgroundBytes = new Uint8Array(SIZE * SIZE * 4);
	for (let i = 0; i < backgroundBytes.length; i += 1)
		backgroundBytes[i] = Math.round(
			255 * Math.min(1, Math.max(0, halfToFloat(backgroundPixels[i]!))),
		);
	const resolvedPixel = meanPatch(backgroundBytes, SIZE, 128, 128);
	const debugImages: Record<string, string> = {
		covered: png(lastCovered!.pixels),
		occluded: png(occluded.pixels),
		bareOccluded: png(bareOccluded.pixels),
		resolved: pngHalf(backgroundPixels),
	};
	paneScene.remove(occluder);

	// Recovery: no receivers, no extra pass, and the same result returns.
	paneMesh.visible = false;
	const recoveredOff = await draw(paneScene, camera);
	paneMesh.visible = true;
	const recoveredOn = await paneFrame(true, 0);

	// -------------------------------------------------------------- mirror scene
	const mirrorScene = new Scene();
	mirrorScene.background = new Color(0x000000);
	const mirrorCamera = new PerspectiveCamera(50, 1, 0.1, 20);
	mirrorCamera.position.set(0.3, 0, 4);
	mirrorCamera.lookAt(0, 0, -1.2);
	const mirrorMaterial = new MeshStandardNodeMaterial({
		color: 0xffffff,
		metalness: 1,
		roughness: 0.02,
	});
	const mirrorMesh = new Mesh(new PlaneGeometry(4, 4), mirrorMaterial);
	mirrorMesh.position.set(0, 0, -1.2);
	mirrorScene.add(mirrorMesh);
	// Both stay behind the viewer: the mirror shows them, the primary camera
	// never does, so the reflection cannot come from the primary frame.
	const redCard = card('#ff2000', 3, 3);
	redCard.position.set(0, 0, 6);
	mirrorScene.add(redCard);
	const marker = card('#ffffff', 0.2, 0.2);
	marker.position.set(0.5, 0.25, 4.6);
	mirrorScene.add(marker);
	mirrorScene.add(new AmbientLight(0xffffff, 0.2));

	const mirrorPlane = planeThrough([0, 0, -1.2], [0, 0, 1])!;
	const virtual = virtualCamera(mirrorCamera, mirrorPlane);
	// The independent expected pixel: a mirror shows the world **mirrored**, so the
	// marker's reflection about the plane must project through the primary camera
	// to the same pixel the virtual camera gives for the marker itself.
	// The right-handed reflected camera's image is the physical mirror image with
	// screen x negated, so the marker's pixel is the flipped projection. The
	// mirrored-point projection through the primary camera is the independent
	// twin of the same statement.
	const virtualNdc = projectNdc(marker.position, virtual);
	const flippedExpected = pixelOf([-virtualNdc[0], virtualNdc[1]], SIZE);
	const mirroredMarker = new Vector3(
		...reflectPoint(mirrorPlane, marker.position.toArray() as [number, number, number]),
	);
	const mirroredNdc = projectNdc(mirroredMarker, mirrorCamera);
	const mirroredExpected = pixelOf(mirroredNdc, SIZE);
	const markerExpected = mirroredExpected;
	const markerConstruction = Math.hypot(
		mirroredNdc[0] - -virtualNdc[0],
		mirroredNdc[1] - virtualNdc[1],
	);
	// The independent physical witness: the primary camera's ray through the
	// expected pixel meets the mirror, and that point's reflected ray must pass
	// through the marker. No second camera construction enters this check.
	mirrorCamera.updateMatrixWorld(true);
	const expectedNdc: [number, number] = [
		(markerExpected.x + 0.5) / SIZE * 2 - 1,
		1 - (markerExpected.y + 0.5) / SIZE * 2,
	];
	const expectedRay = new Vector3(expectedNdc[0], expectedNdc[1], 0.5)
		.unproject(mirrorCamera)
		.sub(mirrorCamera.position)
		.normalize();
	const planeHitT = (-1.2 - mirrorCamera.position.z) / expectedRay.z;
	const planeHit = mirrorCamera.position.clone().addScaledVector(expectedRay, planeHitT);
	const physicalDirection = expectedRay.clone().reflect(new Vector3(0, 0, 1));
	const offset = marker.position.clone().sub(planeHit);
	const along = offset.dot(physicalDirection);
	const physicalMiss = along > 0 ? offset.clone().addScaledVector(physicalDirection, -along).length() : Infinity;
	const physicalNdcDistance = markerConstruction;
	mirrorCamera.updateMatrixWorld(true);
	const mirrorFrame = await draw(mirrorScene, mirrorCamera);
	const mirrorPlaneSeen = optics.receivers()?.mirror?.plane ?? null;
	const mirrorReflection = optics.sources().reflections[0];
	const mirrorReflectionPixels = new Uint16Array(SIZE * SIZE * 4);
	if (mirrorReflection)
		mirrorReflectionPixels.set(
			(await readRows(mirrorReflection)) as unknown as Uint16Array,
		);
	debugImages.mirror = png(mirrorFrame.pixels);
	debugImages.mirrorReflection = pngHalf(mirrorReflectionPixels);
	// The marker's own centre, measured in a window around the expected pixel.
	const markerMeasured = brightCentroid(mirrorFrame.pixels, SIZE, {
		x0: Math.max(0, markerExpected.x - 10),
		y0: Math.max(0, markerExpected.y - 10),
		x1: Math.min(SIZE, markerExpected.x + 11),
		y1: Math.min(SIZE, markerExpected.y + 11),
	});
	const markerDisplacement = Math.hypot(
		markerMeasured.x - markerExpected.x,
		markerMeasured.y - markerExpected.y,
	);
	const redCentre = pixelOf(projectNdc(redCard.position, virtual), SIZE);
	const redPixel = meanPatch(mirrorFrame.pixels, SIZE, redCentre.x, redCentre.y);
	const offCameraReflected = redPixel[0] > 0.5 && redPixel[1] < 0.25 && redPixel[2] < 0.25;

	// Parallax: the mirrored marker moves with the reflected camera, not the pane
	// camera's screen position.
	mirrorCamera.position.set(0.5, 0, 4);
	mirrorCamera.lookAt(0, 0, -1.2);
	mirrorCamera.updateMatrixWorld(true);
	const virtualMoved = virtualCamera(mirrorCamera, mirrorPlane);
	const movedNdc = projectNdc(marker.position, virtualMoved);
	const movedExpected = pixelOf([-movedNdc[0], movedNdc[1]], SIZE);
	const movedFrame = await draw(mirrorScene, mirrorCamera);
	const movedMeasured = brightCentroid(movedFrame.pixels, SIZE, {
		x0: Math.max(0, movedExpected.x - 10),
		y0: Math.max(0, movedExpected.y - 10),
		x1: Math.min(SIZE, movedExpected.x + 11),
		y1: Math.min(SIZE, movedExpected.y + 11),
	});
	debugImages.mirrorMoved = png(movedFrame.pixels);
	const parallaxDisplacement = Math.hypot(
		movedMeasured.x - movedExpected.x,
		movedMeasured.y - movedExpected.y,
	);
	const markerMoved = Math.hypot(
		movedExpected.x - markerExpected.x,
		movedExpected.y - markerExpected.y,
	);

	// Depth: an occluder between the viewer and the mirror hides the mirror.
	const frontOccluder = card('#00ff40', 0.6, 0.6);
	frontOccluder.position.set(-0.8, 0.8, -0.6);
	mirrorScene.add(frontOccluder);
	const depthFrame = await draw(mirrorScene, mirrorCamera);
	const frontCentre = pixelOf(projectNdc(new Vector3(-0.8, 0.8, -0.6), mirrorCamera), SIZE);
	const frontPixel = meanPatch(depthFrame.pixels, SIZE, frontCentre.x, frontCentre.y);
	const occluderInFront = frontPixel[1] > 0.5 && frontPixel[0] < 0.25;
	mirrorScene.remove(frontOccluder);

	// ------------------------------------------------------------------ V1 + D1
	const v1Root = new Scene();
	const v1PaneMaterial = createThinPaneMaterial({ colour: '#ffffff', roughness: 0.02 });
	const v1Pane = new Mesh(new PlaneGeometry(8, 8), v1PaneMaterial.material);
	v1Root.add(v1Pane);
	v1Root.updateMatrixWorld(true);
	const capture = createOpticalCapture();
	const captured = await capture([v1Root], {
		project: 'g2',
		source: 1,
		assets: 1,
		acceptance: 1,
	}, null);
	const optical = new OpticalScene();
	const install = optical.install(captured.update);
	const paneMaterial = captured.update.materials.find(
		(entry) => entry.surface.kind === 'thin-sheet',
	);
	const normalQuery = queryOpticalScene(optical, {
		kind: 'segment',
		start: [0, 0, 1],
		end: [0, 0, -2],
		mip: 0,
	});
	const obliqueQuery = queryOpticalScene(optical, {
		kind: 'segment',
		start: [0, 0, 1],
		end: [2, 0, -2],
		mip: 0,
	});
	const v1Normal = normalQuery.status === 'segment' ? normalQuery.transmission[0] : null;
	const v1Oblique = obliqueQuery.status === 'segment' ? obliqueQuery.transmission[0] : null;
	const obliqueDirection = new Vector3(2, 0, -3).normalize();
	const v1Reference = sheetTransmittance(Math.abs(obliqueDirection.z));
	const producerSheet =
		paneMaterial?.surface.kind === 'thin-sheet' &&
		Math.abs(paneMaterial.surface.transmission[0]! - 12 / 13) < 1e-9 &&
		paneMaterial.surface.sheetColour !== undefined;

	// Residency of the qualification frame, before the cost frames resize the
	// drawing buffer and therefore every resolve target.
	const smallStats = optics.stats();
	const smallWidth = smallStats.size?.[0] ?? SIZE;
	const smallHeight = smallStats.size?.[1] ?? SIZE;
	const residency = {
		at: [smallWidth, smallHeight] as [number, number],
		backgroundBytes: smallStats.backgroundBytes,
		reflectionBytes: smallStats.reflectionBytes,
		// Each resolve target also owns a depth buffer.
		depthBytes:
			smallWidth *
			smallHeight *
			4 *
			(1 + smallStats.reflectedPanes + (smallStats.mirror ? 1 : 0)),
		reflectedViews: smallStats.reflectedPanes + (smallStats.mirror ? 1 : 0),
	};

	// ------------------------------------------------------------------- timing
	async function frameCostOf(visible: boolean): Promise<number> {
		paneMesh.visible = visible;
		camera.position.set(0, 0, 4);
		camera.lookAt(0, 0, 0);
		const frame = () => {
			sceneUpdate(paneScene, camera);
			optics.prepare(paneScene, camera, null);
			renderer.setRenderTarget(target);
			renderer.render(paneScene, camera);
		};
		// Warm the pipelines, then wait for the GPU before timing a batch.
		for (let warm = 0; warm < 4; warm += 1) frame();
		await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
		const start = performance.now();
		for (let timed = 0; timed < 20; timed += 1) frame();
		// A one-pixel read waits for the last frame, so the batch includes the GPU.
		await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
		return (performance.now() - start) / 20;
	}
	// A 256² frame is too small to time the passes; measure the same scene at a
	// product-size 1280×720 as well (fill-bound, so the extra passes show up).
	const costWidth = 1280;
	const costHeight = 720;
	const costTarget = new RenderTarget(costWidth, costHeight, { type: UnsignedByteType });
	costTarget.texture.colorSpace = LinearSRGBColorSpace;
	renderer.setSize(costWidth, costHeight, false);
	camera.aspect = costWidth / costHeight;
	camera.updateProjectionMatrix();
	async function costFrame(visible: boolean): Promise<number> {
		paneMesh.visible = visible;
		camera.position.set(0, 0, 4);
		camera.lookAt(0, 0, 0);
		const frame = () => {
			sceneUpdate(paneScene, camera);
			optics.prepare(paneScene, camera, null);
			renderer.setRenderTarget(costTarget);
			renderer.render(paneScene, camera);
		};
		for (let warm = 0; warm < 4; warm += 1) frame();
		await renderer.readRenderTargetPixelsAsync(costTarget, 0, 0, 1, 1);
		const start = performance.now();
		// A longer batch amortises the one readback that forces GPU completion.
		for (let timed = 0; timed < 50; timed += 1) frame();
		await renderer.readRenderTargetPixelsAsync(costTarget, 0, 0, 1, 1);
		return (performance.now() - start) / 50;
	}
	const coveredCost = await costFrame(true);
	const bareCost = await costFrame(false);
	const paneMs = await frameCostOf(true);
	const bareMs = await frameCostOf(false);
	renderer.setSize(SIZE, SIZE, false);
	camera.aspect = 1;
	camera.updateProjectionMatrix();
	costTarget.dispose();
	const frameCost = {
		paneMs,
		bareMs,
		extraMs: paneMs - bareMs,
		costResolution: [costWidth, costHeight] as [number, number],
		costPaneMs: coveredCost,
		costBareMs: bareCost,
		costExtraMs: coveredCost - bareCost,
	};

	const stats = smallStats;
	const gates = {
		patchDelta: worstPatch <= 3,
		outsideSpecular: worstOutside <= 3,
		backgroundPasses: maxBackgroundPasses <= 1,
		oblique: obliqueError <= 0.01,
		occluderBehindPane: occludedDark,
		mirrorOffCameraColour: offCameraReflected,
		mirrorPixel:
			markerDisplacement <= 2 && physicalMiss <= 0.05 && physicalNdcDistance <= 0.02,
		mirrorParallax: parallaxDisplacement <= 2 && markerMoved > 2,
		mirrorOccluderDepth: occluderInFront,
		v1Producer: producerSheet && install.status === 'installed',
		v1Normal: v1Normal !== null && Math.abs(v1Normal - 12 / 13) < 1e-9,
		v1Oblique: v1Oblique !== null && Math.abs(v1Oblique - v1Reference) < 1e-9,
		recovery: recoveredOff.passes === 0 && recoveredOn.passes >= 2,
		m6MaxAdmitted:
			cabinetStats.admittedPanes === 2 &&
			cabinetStats.mirror &&
			cabinetStats.panes === 3 &&
			cabinetStats.fallbackPanes === 1 &&
			cabinetStats.passes === 4 &&
			cabinetCapped.length === 1,
		m6PopulatedPixels:
			cabinetThrough[1]! > 0.4 &&
			cabinetThrough[0]! < cabinetThrough[1]! &&
			cabinetRed > 30,
		m6Resize:
			resizedStats.size?.[0] === 512 &&
			resizedStats.size?.[1] === 512 &&
			restoredStats.size?.[0] === SIZE &&
			restoredStats.size?.[1] === SIZE &&
			restoredStats.reflectionBytes === cabinetStats.reflectionBytes &&
			restoredStats.backgroundBytes === cabinetStats.backgroundBytes &&
			Math.abs(restoredThrough[1]! - cabinetThrough[1]!) <= 6,
		m6FrameCost:
			Number.isFinite(cabinetMs) &&
			cabinetMs > 0 &&
			Number.isFinite(cabinetBareMs) &&
			cabinetBareMs > 0,
		production: Object.values(production.gates).every(Boolean),
	};
	const pass = Object.values(gates).every(Boolean);
	optics.dispose();
	renderer.dispose();
	return {
		backend,
		pass,
		userAgent: navigator.userAgent,
		gates,
		pane: {
			rows: paneRows,
			worstPatch,
			worstOutside,
			maxBackgroundPasses,
			oblique: {
				cosine,
				referenceRatio: referenceOblique,
				measuredRatio: obliqueRatio,
				worstError: obliqueError,
			},
			occluderBehindPane: {
				pixel: occludedPixel,
				dark: occludedDark,
				resolvedPixel,
				resolvedDark: Math.max(...resolvedPixel) < 0.02,
			},
			recovery: { offPasses: recoveredOff.passes, onPasses: recoveredOn.passes },
		},
		mirror: {
			plane: mirrorPlaneSeen,
			markerExpected,
			flippedExpected,
			markerMeasured,
			markerDisplacement,
			physicalMiss,
			physicalNdcDistance,
			redPixel,
			offCameraReflected,
			movedExpected,
			movedMeasured,
			parallaxDisplacement,
			markerMoved,
			occluderInFront,
			screenTexels: 1,
		},
		v1: {
			installStatus: install.status,
			installReason: install.status === 'refused' ? install.reason : null,
			paneMaterialKind: paneMaterial?.surface.kind ?? null,
			paneNormalIncidence: paneMaterial?.surface.kind === 'thin-sheet' ? paneMaterial.surface.transmission : null,
			v1Normal,
			v1Oblique,
			v1Reference,
			expectedNormal: 12 / 13,
		},
		residency,
		frameCost,
		cabinet: cabinetDetail,
		production: { gates: production.gates, detail: production.detail },
		unsupported: [...stats.unsupported, ...paneRows.flatMap(() => [])],
		debug: { images: debugImages },
	};
}

function sceneUpdate(scene: Scene, camera: PerspectiveCamera) {
	scene.updateMatrixWorld(true);
	camera.updateMatrixWorld(true);
}

declare global {
	interface Window {
		runProbe: typeof runProbe;
	}
}

window.runProbe = runProbe;
