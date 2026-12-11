/**
 * C1 · solid-wood/v1 qualification harness (WebGPU and WebGL2).
 *
 * Every measurement reads FP32 linear render targets (no tone mapping, no
 * output transform, no MSAA); display-referred metrics apply the sRGB transfer
 * after integration. Visual specimens are presented through the canvas with the
 * product's filmic tone mapping for inspection only.
 *
 * Sections:
 *   1. CPU ↔ GPU linear parity (orthographic patches): standard, nonorthogonal
 *      circumferential, end-grain pole, mirrored + non-uniformly scaled, shared
 *      world stock under rotation, box-bevel face and Finish overrides; CPU ↔ baked mip 0.
 *   2. Footprint filtering vs a converged 8×8 stratified supersampled reference of
 *      the point-sampled integrand, on an independent coverage mask (interior vs
 *      geometric-AA edge pixels), in linear and display space, spatial and temporal.
 *   3. Bevel witness: coverage (alpha) and face-centre shading invariance; shading
 *      change only near edges; Wall surfaces get no shape bevel.
 *   4. Specimens for inspection (cuts, shared stock vs per-member, transforms, S1
 *      constructions, overrides).
 */
import {
	ACESFilmicToneMapping,
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	Color,
	CylinderGeometry,
	DirectionalLight,
	FloatType,
	HemisphereLight,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	OrthographicCamera,
	PerspectiveCamera,
	PlaneGeometry,
	RenderTarget,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	Vector3,
	WebGPURenderer,
	type Camera,
	type Object3D,
} from 'three/webgpu';
import { vec3 } from 'three/tsl';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	wallCubicChain,
	type LayoutDocumentFields,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry, deriveChainSpans, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	applySolidWoodOverrides,
	bakeSolidWoodMipChain,
	DEFAULT_SOLID_WOOD_RECIPE,
	deriveSolidWoodVariation,
	evaluateSolidWoodPoint,
	resolveMaterialFrame,
	resolveSolidWoodSeedKey,
	type MaterialFrameBinding,
	type SolidWoodBevelShape,
	type SolidWoodRecipe,
} from '@portfolio/project-model/materials';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { layoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import {
	solidWoodContextFromFormMesh,
	solidWoodContextFromLayoutSurface,
} from '$lib/render/correspondence/material-frame';
import { buildSolidWoodMaterialPlan, solidWoodContextForEntity } from '$lib/render/materials/solid-wood-plan';
import { compareVertexLayouts } from '$lib/render/materials/query-vertex-layout';
import { createMaterialStore } from '$lib/render/resources/material-store';
import type { SolidWoodMaterialPlan, StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { applySolidWoodChannelNodes, applySolidWoodNodes } from '$lib/render/resources/solid-wood-tsl';

type V3 = readonly [number, number, number];

const WIDTH = 800;
const HEIGHT = 520;
const PATCH_SIZE = 96;
const FILTER_W = 400;
const FILTER_H = 260;
const STRATA = 8;

/** sRGB transfer (IEC 61966-2-1), identical to the LF2 reference's `srgbEncode`. */
const srgbEncode = (l: number): number => {
	const c = Math.max(0, Math.min(1, l));
	return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
};

function captureCanvasBase64(renderer: WebGPURenderer): string {
	return renderer.domElement.toDataURL('image/png').slice('data:image/png;base64,'.length);
}

/** Top-down RGB [0, 1] (already display-encoded) → PNG. */
function rgbToPng(pixels: Float32Array, w: number, h: number): string {
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d')!;
	const img = ctx.createImageData(w, h);
	for (let i = 0; i < w * h; i += 1) {
		for (let c = 0; c < 3; c += 1) img.data[i * 4 + c] = Math.max(0, Math.min(255, Math.round(pixels[i * 3 + c]! * 255)));
		img.data[i * 4 + 3] = 255;
	}
	ctx.putImageData(img, 0, 0);
	return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
}

/** A float linear readback channel: top-down RGBA FP32, independent of backend row order. */
function createLinearReader(renderer: WebGPURenderer, flipY: boolean) {
	const targets = new Map<string, RenderTarget>();
	return async function readLinear(scene: Scene, camera: Camera, w: number, h: number): Promise<Float32Array> {
		const key = `${w}x${h}`;
		let target = targets.get(key);
		if (target === undefined) {
			target = new RenderTarget(w, h, { type: FloatType, format: RGBAFormat, colorSpace: LinearSRGBColorSpace, depthBuffer: true, samples: 0 });
			targets.set(key, target);
		}
		const previousTone = renderer.toneMapping;
		renderer.toneMapping = NoToneMapping;
		renderer.setRenderTarget(target);
		await renderer.render(scene, camera);
		const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h)) as Float32Array;
		renderer.setRenderTarget(null);
		renderer.toneMapping = previousTone;
		if (!flipY) return new Float32Array(raw);
		const out = new Float32Array(w * h * 4);
		for (let y = 0; y < h; y += 1) out.set(raw.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
		return out;
	};
}

type ReadLinear = ReturnType<typeof createLinearReader>;

type ParityCase = {
	readonly name: string;
	readonly recipe: SolidWoodRecipe;
	readonly memberKey: string;
	readonly materialFrame?: MaterialFrameBinding;
	readonly bevelShape?: SolidWoodBevelShape;
	/** Mesh transform: signed scale (local mode carries it in `metricScale`), rotation about Z, translation. */
	readonly scale?: V3;
	readonly rotationZ?: number;
	readonly translate?: V3;
	/** Patch plane z in local coordinates (bevel face). */
	readonly zPlane?: number;
	readonly channels: readonly ('unlit-color' | 'roughness' | 'normal' | 'tangent')[];
	readonly bake?: boolean;
};

type ChannelStats = {
	rmse: number;
	max: number;
	p999: number;
	rmseCpuVsBaked?: number;
	maxCpuVsBaked?: number;
	worst: readonly { px: number; py: number; err: number; phaseFrac: number; cpu: number[]; gpu: number[] }[];
};

async function measureParity(readLinear: ReadLinear, c: ParityCase): Promise<Record<string, ChannelStats>> {
	const ortho = new OrthographicCamera(-0.2, 0.2, 0.2, -0.2, 0.1, 10);
	ortho.position.set(0, 0, 1);
	ortho.lookAt(0, 0, 0);
	ortho.updateMatrixWorld();
	const scale = c.scale ?? [1, 1, 1];
	const rotZ = c.rotationZ ?? 0;
	const t = c.translate ?? [0, 0, 0];
	const zPlane = c.zPlane ?? 0;

	const plan = buildSolidWoodMaterialPlan({
		recipe: c.recipe,
		memberKey: c.memberKey,
		...(c.materialFrame === undefined ? {} : { materialFrame: c.materialFrame }),
		...(c.bevelShape === undefined ? {} : { bevelShape: c.bevelShape }),
		metricScale: scale,
		transformParity: scale[0] * scale[1] * scale[2] < 0 ? -1 : 1,
	});
	// The CPU side mirrors the plan builder: same frame and seed derivation.
	const frame = resolveMaterialFrame(c.recipe.stockFrame, c.materialFrame);
	const variation = deriveSolidWoodVariation(c.recipe, resolveSolidWoodSeedKey(frame, c.memberKey));
	const parity: 1 | -1 = scale[0] * scale[1] * scale[2] < 0 ? -1 : 1;

	// Oversized patch so rotation/scale still covers the orthographic view.
	const span = rotZ === 0 ? 0.4 : 0.9;
	const geo = new PlaneGeometry(span / Math.abs(scale[0]), span / Math.abs(scale[1]), 1, 1);
	if (zPlane !== 0) geo.translate(0, 0, zPlane);

	const d = 0.4 / PATCH_SIZE;
	const baked = c.bake
		? bakeSolidWoodMipChain({
				recipe: c.recipe,
				frame,
				memberKey: c.memberKey,
				baseSize: PATCH_SIZE,
				origin: [-0.2, 0.2, zPlane],
				uAxisMeters: [0.4, 0, 0],
				vAxisMeters: [0, -0.4, 0],
				normal: [0, 0, 1],
			})
		: null;

	const out: Record<string, ChannelStats> = {};
	for (const channel of c.channels) {
		const mat = new MeshBasicNodeMaterial();
		applySolidWoodChannelNodes(mat, plan, channel);
		const mesh = new Mesh(geo, mat);
		mesh.scale.set(scale[0], scale[1], scale[2]);
		mesh.rotation.set(0, 0, rotZ);
		mesh.position.set(t[0], t[1], t[2]);
		const scene = new Scene();
		scene.add(mesh);
		const gpu = await readLinear(scene, ortho, PATCH_SIZE, PATCH_SIZE);
		mat.dispose();

		const cosR = Math.cos(rotZ);
		const sinR = Math.sin(rotZ);
		const errs: number[] = [];
		let sumSq = 0;
		let sumSqBake = 0;
		let maxBake = 0;
		let n = 0;
		const worst: ChannelStats['worst'][number][] = [];
		for (let py = 2; py < PATCH_SIZE - 2; py += 1) {
			for (let px = 2; px < PATCH_SIZE - 2; px += 1) {
				const wx = -0.2 + (px + 0.5) * d;
				const wy = 0.2 - (py + 0.5) * d;
				// Evaluation position: world for shared stock; local metric (= local × signed scale) otherwise.
				const world: V3 = [wx, wy, zPlane];
				const lx = (wx - t[0]) * cosR + (wy - t[1]) * sinR;
				const ly = -(wx - t[0]) * sinR + (wy - t[1]) * cosR;
				const position: V3 = frame.space === 'world' ? world : [lx, ly, zPlane];
				const dx: V3 = frame.space === 'world' ? [d, 0, 0] : [d * cosR, -d * sinR, 0];
				const dy: V3 = frame.space === 'world' ? [0, -d, 0] : [-d * sinR, -d * cosR, 0];
				const cpu = evaluateSolidWoodPoint({
					recipe: c.recipe,
					frame,
					variation,
					position,
					normal: [0, 0, 1],
					dPdx: dx,
					dPdy: dy,
					transformParity: parity,
					...(c.bevelShape === undefined ? {} : { bevelShape: c.bevelShape }),
				});
				// Output normals/tangents are view space; the view is world-aligned and
				// local mode's eval space differs from world only by the Z rotation.
				const toView = (v: V3): V3 =>
					frame.space === 'world' ? v : [v[0] * cosR - v[1] * sinR, v[0] * sinR + v[1] * cosR, v[2]];
				const cpuVal =
					channel === 'unlit-color'
						? [...cpu.colorLinear]
						: channel === 'roughness'
							? [cpu.roughness, cpu.roughness, cpu.roughness]
							: channel === 'normal'
								? toView(cpu.normal).map((v) => v * 0.5 + 0.5)
								: toView(cpu.tangent).map((v) => v * 0.5 + 0.5);
				const idx = (py * PATCH_SIZE + px) * 4;
				const gpuVal = [gpu[idx]!, gpu[idx + 1]!, gpu[idx + 2]!];
				let pxErr = 0;
				for (let k = 0; k < 3; k += 1) {
					const e = Math.abs(cpuVal[k]! - gpuVal[k]!);
					sumSq += e * e;
					pxErr = Math.max(pxErr, e);
					n += 1;
				}
				errs.push(pxErr);
				worst.push({ px, py, err: pxErr, phaseFrac: cpu.phase - Math.floor(cpu.phase), cpu: cpuVal, gpu: gpuVal });
				if (worst.length > 64) {
					worst.sort((a, b) => b.err - a.err);
					worst.length = 8;
				}
				if (baked !== null && channel === 'unlit-color') {
					const b = baked.levels[0]!.colorRoughness;
					const bIdx = (py * PATCH_SIZE + px) * 4;
					for (let k = 0; k < 3; k += 1) {
						const e = Math.abs(cpuVal[k]! - b[bIdx + k]!);
						sumSqBake += e * e;
						maxBake = Math.max(maxBake, e);
					}
				}
			}
		}
		errs.sort((a, b) => a - b);
		worst.sort((a, b) => b.err - a.err);
		out[channel] = {
			rmse: Math.sqrt(sumSq / n),
			max: errs[errs.length - 1]!,
			p999: errs[Math.floor(errs.length * 0.999)]!,
			...(baked !== null && channel === 'unlit-color'
				? { rmseCpuVsBaked: Math.sqrt(sumSqBake / n), maxCpuVsBaked: maxBake }
				: {}),
			worst: worst.slice(0, 5),
		};
	}
	geo.dispose();
	return out;
}

function projectToPixel(p: V3, camera: Camera, w: number, h: number): [number, number] {
	const v = new Vector3(p[0], p[1], p[2]).project(camera);
	return [Math.round((v.x * 0.5 + 0.5) * w - 0.5), Math.round((-v.y * 0.5 + 0.5) * h - 0.5)];
}

function buildWallBufferGeometry(mesh: {
	readonly positions: Float32Array;
	readonly normals: Float32Array;
	readonly uvs: Float32Array;
	readonly indices: Uint32Array;
}): BufferGeometry {
	const geo = new BufferGeometry();
	geo.setAttribute('position', new BufferAttribute(new Float32Array(mesh.positions), 3));
	geo.setAttribute('normal', new BufferAttribute(new Float32Array(mesh.normals), 3));
	geo.setAttribute('uv', new BufferAttribute(new Float32Array(mesh.uvs), 2));
	geo.setIndex(Array.from(mesh.indices));
	geo.computeBoundingBox();
	return geo;
}

function straightWallGeometry(id: string, a: LayoutVec2, b: LayoutVec2, height: number) {
	const doc: LayoutDocumentFields = createEmptyWallFirstLayoutDocument();
	doc.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
	doc.junctions = [
		{ id: `${id}-a`, point: a },
		{ id: `${id}-b`, point: b },
	];
	doc.walls = [
		{
			id,
			levelId: 'floor',
			startJunctionId: `${id}-a`,
			endJunctionId: `${id}-b`,
			thickness: 0.12,
			height,
			top: { kind: 'level' },
			centerline: { kind: 'line' },
		} as LayoutWall,
	];
	return compileWallFirstLayoutGeometry(doc).geometry;
}

async function run(): Promise<Record<string, unknown>> {
	const t0 = performance.now();
	const params = new URLSearchParams(window.location.search);
	const requestedBackend = params.get('backend') === 'webgl2' ? 'webgl2' : 'webgpu';

	// MSAA off: measurements own their sampling; presented specimens are inspection only.
	const renderer = new WebGPURenderer({ antialias: false, forceWebGL: requestedBackend === 'webgl2' });
	renderer.setSize(WIDTH, HEIGHT);
	renderer.setPixelRatio(1);
	document.body.appendChild(renderer.domElement);
	await renderer.init();
	const actualBackend = (renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend ? 'webgl2' : 'webgpu';
	const readLinear = createLinearReader(renderer, actualBackend === 'webgl2');
	const store = createMaterialStore();
	const frames: Record<string, string> = {};

	// Orientation probe: a quad in the top half must read in the top rows.
	{
		const scene = new Scene();
		const probe = new Mesh(new PlaneGeometry(0.4, 0.2), new MeshBasicNodeMaterial({ color: 0xffffff }));
		probe.position.set(0, 0.1, 0);
		scene.add(probe);
		const cam = new OrthographicCamera(-0.2, 0.2, 0.2, -0.2, 0.1, 10);
		cam.position.set(0, 0, 1);
		const px = await readLinear(scene, cam, 16, 16);
		if (!(px[(2 * 16 + 8) * 4]! > 0.5 && px[(13 * 16 + 8) * 4]! < 0.5)) throw new Error('linear readback orientation probe failed');
	}

	const walnut: SolidWoodRecipe = {
		...DEFAULT_SOLID_WOOD_RECIPE,
		ringSpacingMeters: 0.011,
		latewoodFraction: 0.32,
		distortion: { ...DEFAULT_SOLID_WOOD_RECIPE.distortion, bevelRadiusMeters: 0.008 },
	};

	// ── 1. Linear CPU ↔ GPU parity ───────────────────────────────────────────
	const parityCases: ParityCase[] = [
		{ name: 'standard', recipe: walnut, memberKey: 'parity-patch', channels: ['unlit-color', 'roughness', 'normal', 'tangent'], bake: true },
		{
			name: 'nonorthogonal-circumferential',
			recipe: {
				...walnut,
				stockFrame: { originMeters: [0.02, -0.01, 0.03], radial: [0.9, 0.35, 0.1], tangential: [0.15, 0.85, -0.2], fibre: [-0.25, 0.4, 0.88] },
				tangentField: { ...walnut.tangentField, mode: 'circumferential' },
			},
			memberKey: 'parity-nonortho',
			channels: ['unlit-color', 'roughness', 'normal', 'tangent'],
		},
		{
			name: 'end-grain-pole',
			recipe: {
				...walnut,
				stockFrame: { originMeters: [0.013, -0.007, 0], radial: [1, 0, 0], tangential: [0, 1, 0], fibre: [0, 0, 1] },
				tangentField: { ...walnut.tangentField, mode: 'circumferential' },
			},
			memberKey: 'parity-pole',
			channels: ['unlit-color', 'roughness', 'normal', 'tangent'],
		},
		{ name: 'mirrored-scaled', recipe: walnut, memberKey: 'parity-mirror', scale: [-1.6, 0.7, 1], channels: ['unlit-color', 'roughness', 'normal', 'tangent'] },
		{
			name: 'shared-world-rotated',
			recipe: walnut,
			memberKey: 'parity-shared',
			materialFrame: { mode: 'rigid-local', originMeters: [0.05, -0.02, 0], rotation: [0.3, 0.2, 0.1], sharedStockId: 'parity-stock' },
			rotationZ: 0.7,
			translate: [0.03, -0.02, 0],
			channels: ['unlit-color', 'roughness', 'normal', 'tangent'],
		},
		{
			name: 'bevel-face',
			recipe: { ...walnut, distortion: { ...walnut.distortion, bevelRadiusMeters: 0.025, grainNormalStrength: 0 } },
			memberKey: 'parity-bevel',
			bevelShape: { kind: 'box', halfExtents: [0.2, 0.2, 0.2] },
			zPlane: 0.2,
			channels: ['normal'],
		},
		{
			name: 'overrides',
			recipe: applySolidWoodOverrides(walnut, { colorHex: '#3a5a78', roughness: 0.18 }),
			memberKey: 'parity-override',
			channels: ['unlit-color', 'roughness'],
		},
	];
	const parity: Record<string, Record<string, ChannelStats>> = {};
	for (const c of parityCases) parity[c.name] = await measureParity(readLinear, c);

	// ── 2. Footprint filtering vs converged supersampled reference ─────────
	const dense: SolidWoodRecipe = {
		...walnut,
		ringSpacingMeters: 0.004,
		roughness: [0.22, 0.34],
		distortion: { ...walnut.distortion, grainNormalStrength: 0.45, poreStrength: 0.35, bevelRadiusMeters: 0 },
	};
	const filtering = await (async () => {
		const scene = new Scene();
		scene.background = new Color(0x000000);
		const hemi = new HemisphereLight(0xfff5e8, 0x1a1e24, 0.55);
		const specKey = new DirectionalLight(0xfff6ea, 3.2);
		specKey.position.set(-0.2, 0.65, -2.4);
		scene.add(hemi, specKey);
		const cam = new PerspectiveCamera(34, FILTER_W / FILTER_H, 0.05, 30);
		const slabGeo = new BoxGeometry(1.5, 0.04, 1.5);
		const plan = buildSolidWoodMaterialPlan({ recipe: dense, memberKey: 'grazing-matched' });
		const filtMat = new MeshStandardNodeMaterial();
		applySolidWoodNodes(filtMat, plan, { filterMode: 'filtered' });
		const unfiltMat = new MeshStandardNodeMaterial();
		applySolidWoodNodes(unfiltMat, plan, { filterMode: 'unfiltered' });
		const coverageMat = new MeshBasicNodeMaterial();
		coverageMat.colorNode = vec3(1, 1, 1);
		const slab = new Mesh<BoxGeometry, MeshStandardNodeMaterial | MeshBasicNodeMaterial>(slabGeo, filtMat);
		scene.add(slab);

		// Stratified 8×8 offsets (pixel units) centred on the pixel centre: mean offset is 0.
		const strata: [number, number, 0 | 1][] = [];
		for (let j = 0; j < STRATA; j += 1) {
			for (let i = 0; i < STRATA; i += 1) {
				strata.push([(i + 0.5) / STRATA - 0.5, (j + 0.5) / STRATA - 0.5, ((i + j) % 2) as 0 | 1]);
			}
		}
		const N = FILTER_W * FILTER_H;
		const numPoses = 10;
		const poses: {
			filtered: Float32Array;
			unfiltered: Float32Array;
			reference: Float32Array;
			interior: Uint8Array;
		}[] = [];
		const perPose: Record<string, number>[] = [];
		let interiorCount = 0;
		let edgeCount = 0;
		for (let idx = 0; idx < numPoses; idx += 1) {
			const t = idx / (numPoses - 1);
			const az = -0.18 + t * 0.36;
			cam.position.set(Math.sin(az) * 1.48, 0.22 + t * 0.04, Math.cos(az) * 1.48);
			cam.lookAt(0, 0.01, -0.08);
			cam.updateMatrixWorld();

			slab.material = filtMat;
			const filtered = await readLinear(scene, cam, FILTER_W, FILTER_H);
			slab.material = unfiltMat;
			const unfiltered = await readLinear(scene, cam, FILTER_W, FILTER_H);

			const refA = new Float32Array(N * 3);
			const refB = new Float32Array(N * 3);
			const coverage = new Float32Array(N);
			const lights = [hemi, specKey];
			for (const [ox, oy, half] of strata) {
				cam.setViewOffset(FILTER_W, FILTER_H, ox, oy, FILTER_W, FILTER_H);
				slab.material = unfiltMat;
				const sub = await readLinear(scene, cam, FILTER_W, FILTER_H);
				const acc = half === 0 ? refA : refB;
				for (let p = 0; p < N; p += 1) for (let c = 0; c < 3; c += 1) acc[p * 3 + c]! += sub[p * 4 + c]! / (strata.length / 2);
				// Independent coverage: flat white, lights irrelevant.
				slab.material = coverageMat;
				for (const l of lights) l.visible = false;
				const cov = await readLinear(scene, cam, FILTER_W, FILTER_H);
				for (const l of lights) l.visible = true;
				for (let p = 0; p < N; p += 1) coverage[p]! += cov[p * 4]! > 0.5 ? 1 / strata.length : 0;
			}
			cam.clearViewOffset();
			const reference = new Float32Array(N * 3);
			for (let k = 0; k < reference.length; k += 1) reference[k] = 0.5 * (refA[k]! + refB[k]!);
			const interior = new Uint8Array(N);
			for (let p = 0; p < N; p += 1) {
				if (coverage[p]! >= 1 - 1e-6) {
					interior[p] = 1;
					interiorCount += 1;
				} else if (coverage[p]! > 0) edgeCount += 1;
			}

			// Metrics on interior pixels only (material filtering); edges are geometric AA.
			let sF = 0;
			let sU = 0;
			let sHalf = 0;
			let sFd = 0;
			let sUd = 0;
			let n = 0;
			for (let p = 0; p < N; p += 1) {
				if (interior[p] === 0) continue;
				for (let c = 0; c < 3; c += 1) {
					const r = reference[p * 3 + c]!;
					const f = filtered[p * 4 + c]!;
					const u = unfiltered[p * 4 + c]!;
					sF += (f - r) ** 2;
					sU += (u - r) ** 2;
					sHalf += (refA[p * 3 + c]! - refB[p * 3 + c]!) ** 2;
					sFd += (srgbEncode(f) - srgbEncode(r)) ** 2;
					sUd += (srgbEncode(u) - srgbEncode(r)) ** 2;
					n += 1;
				}
			}
			perPose.push({
				filteredLinearRmse: Math.sqrt(sF / n),
				unfilteredLinearRmse: Math.sqrt(sU / n),
				// Independent halves: RMS(A − B)/2 estimates the 64-sample reference's own error.
				referenceNoiseLinearRmse: Math.sqrt(sHalf / n) / 2,
				filteredDisplayRmse: Math.sqrt(sFd / n),
				unfilteredDisplayRmse: Math.sqrt(sUd / n),
			});
			poses.push({ filtered, unfiltered, reference, interior });
			if (idx === 0) {
				const enc = (src: Float32Array, stride: number) => {
					const o = new Float32Array(N * 3);
					for (let p = 0; p < N; p += 1) for (let c = 0; c < 3; c += 1) o[p * 3 + c] = srgbEncode(src[p * stride + c]!);
					return o;
				};
				frames['grazing-filtered'] = rgbToPng(enc(filtered, 4), FILTER_W, FILTER_H);
				frames['grazing-unfiltered'] = rgbToPng(enc(unfiltered, 4), FILTER_W, FILTER_H);
				frames['grazing-reference-64spp'] = rgbToPng(enc(reference, 3), FILTER_W, FILTER_H);
				const mask = new Float32Array(N * 3);
				for (let p = 0; p < N; p += 1) mask.fill(interior[p] === 1 ? 1 : coverage[p]! > 0 ? 0.4 : 0, p * 3, p * 3 + 3);
				frames['grazing-coverage-mask'] = rgbToPng(mask, FILTER_W, FILTER_H);
			}
		}

		// Temporal: frame-to-frame change against the reference's change, on pixels interior in both.
		const temporal = { filteredLinear: 0, unfilteredLinear: 0, filteredHighlight: 0, unfilteredHighlight: 0, filteredDisplay: 0, unfilteredDisplay: 0 };
		{
			let n = 0;
			let nh = 0;
			const acc = { f: 0, u: 0, fh: 0, uh: 0, fd: 0, ud: 0 };
			for (let i = 0; i < poses.length - 1; i += 1) {
				const a = poses[i]!;
				const b = poses[i + 1]!;
				for (let p = 0; p < N; p += 1) {
					if (a.interior[p] === 0 || b.interior[p] === 0) continue;
					const lum = (r: Float32Array) => 0.2126 * r[p * 3]! + 0.7152 * r[p * 3 + 1]! + 0.0722 * r[p * 3 + 2]!;
					const highlight = lum(a.reference) > 0.22 || lum(b.reference) > 0.22;
					for (let c = 0; c < 3; c += 1) {
						const dRef = b.reference[p * 3 + c]! - a.reference[p * 3 + c]!;
						const eF = b.filtered[p * 4 + c]! - a.filtered[p * 4 + c]! - dRef;
						const eU = b.unfiltered[p * 4 + c]! - a.unfiltered[p * 4 + c]! - dRef;
						const dRefD = srgbEncode(b.reference[p * 3 + c]!) - srgbEncode(a.reference[p * 3 + c]!);
						const eFd = srgbEncode(b.filtered[p * 4 + c]!) - srgbEncode(a.filtered[p * 4 + c]!) - dRefD;
						const eUd = srgbEncode(b.unfiltered[p * 4 + c]!) - srgbEncode(a.unfiltered[p * 4 + c]!) - dRefD;
						acc.f += eF * eF;
						acc.u += eU * eU;
						acc.fd += eFd * eFd;
						acc.ud += eUd * eUd;
						n += 1;
						if (highlight) {
							acc.fh += eF * eF;
							acc.uh += eU * eU;
							nh += 1;
						}
					}
				}
			}
			temporal.filteredLinear = Math.sqrt(acc.f / n);
			temporal.unfilteredLinear = Math.sqrt(acc.u / n);
			temporal.filteredDisplay = Math.sqrt(acc.fd / n);
			temporal.unfilteredDisplay = Math.sqrt(acc.ud / n);
			temporal.filteredHighlight = nh > 0 ? Math.sqrt(acc.fh / nh) : 0;
			temporal.unfilteredHighlight = nh > 0 ? Math.sqrt(acc.uh / nh) : 0;
		}
		slabGeo.dispose();
		filtMat.dispose();
		unfiltMat.dispose();
		coverageMat.dispose();
		const mean = (k: string) => perPose.reduce((a, p) => a + p[k]!, 0) / perPose.length;
		return {
			resolution: [FILTER_W, FILTER_H],
			referenceSamplesPerPixel: strata.length,
			numPoses,
			interiorPixelsPerPose: Math.round(interiorCount / numPoses),
			edgePixelsPerPose: Math.round(edgeCount / numPoses),
			perPose,
			mean: {
				filteredLinearRmse: mean('filteredLinearRmse'),
				unfilteredLinearRmse: mean('unfilteredLinearRmse'),
				referenceNoiseLinearRmse: mean('referenceNoiseLinearRmse'),
				filteredDisplayRmse: mean('filteredDisplayRmse'),
				unfilteredDisplayRmse: mean('unfilteredDisplayRmse'),
			},
			temporal,
		};
	})();

	// ── 3. Bevel witness: coverage, face centres, edge-only shading ─────────
	const bevel = await (async () => {
		const scene = new Scene();
		const hemi = new HemisphereLight(0xfff5e8, 0x2c3038, 0.85);
		const key = new DirectionalLight(0xfff1dc, 2.3);
		key.position.set(1.8, 2.5, 2.1);
		scene.add(hemi, key);
		const cam = new PerspectiveCamera(36, WIDTH / HEIGHT, 0.05, 30);
		cam.position.set(0.42, 0.36, 0.62);
		cam.lookAt(0, 0, 0);
		cam.updateMatrixWorld();
		const results: Record<string, unknown> = {};

		const measure = async (
			name: string,
			object: Object3D,
			setRadius: (radius: number) => () => void,
			faceCentres: readonly V3[],
		) => {
			scene.add(object);
			const releaseA = setRadius(0);
			const a = await readLinear(scene, cam, WIDTH, HEIGHT);
			releaseA();
			const releaseB = setRadius(0.02);
			const b = await readLinear(scene, cam, WIDTH, HEIGHT);
			releaseB();
			scene.remove(object);
			let coverageDiff = 0;
			let covered = 0;
			let changed = 0;
			let sq = 0;
			for (let p = 0; p < WIDTH * HEIGHT; p += 1) {
				const ca = a[p * 4 + 3]! > 0.5;
				const cb = b[p * 4 + 3]! > 0.5;
				if (ca !== cb) coverageDiff += 1;
				if (!(ca && cb)) continue;
				covered += 1;
				let m = 0;
				for (let c = 0; c < 3; c += 1) {
					const dlt = b[p * 4 + c]! - a[p * 4 + c]!;
					sq += dlt * dlt;
					m = Math.max(m, Math.abs(dlt));
				}
				if (m > 1e-3) changed += 1;
			}
			let faceCentreMax = 0;
			for (const centre of faceCentres) {
				const [x, y] = projectToPixel(centre, cam, WIDTH, HEIGHT);
				for (let yy = y - 2; yy <= y + 2; yy += 1) {
					for (let xx = x - 2; xx <= x + 2; xx += 1) {
						const p = yy * WIDTH + xx;
						if (a[p * 4 + 3]! <= 0.5) continue;
						for (let c = 0; c < 3; c += 1) faceCentreMax = Math.max(faceCentreMax, Math.abs(b[p * 4 + c]! - a[p * 4 + c]!));
					}
				}
			}
			results[name] = {
				coverageDiffPixels: coverageDiff,
				coveredPixels: covered,
				shadingChangedPixels: changed,
				shadingChangedFraction: covered > 0 ? changed / covered : 0,
				shadingRmse: covered > 0 ? Math.sqrt(sq / (covered * 3)) : 0,
				faceCentreMaxDelta: faceCentreMax,
			};
		};

		// Production contexts: box and right circular cylinder primitives.
		const recipeAt = (radius: number): SolidWoodRecipe => ({
			...walnut,
			roughness: [0.26, 0.38],
			distortion: { ...walnut.distortion, bevelRadiusMeters: radius },
		});
		const boxScale: V3 = [0.24, 0.2, 0.28];
		const boxMesh = new Mesh(new BoxGeometry(1, 1, 1));
		boxMesh.scale.set(...boxScale);
		const boxCtx = solidWoodContextForEntity({ id: 'bevel-box', kind: 'primitive', primitive: 'box' }, boxScale);
		const positionNodes: unknown[] = [];
		await measure(
			'box',
			boxMesh,
			(radius) => {
				const lease = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: buildSolidWoodMaterialPlan({ recipe: recipeAt(radius), ...boxCtx }) });
				positionNodes.push((lease.material as { positionNode?: unknown }).positionNode ?? null);
				boxMesh.material = lease.material;
				return () => lease.release();
			},
			[
				[boxScale[0] / 2, 0, 0],
				[0, boxScale[1] / 2, 0],
				[0, 0, boxScale[2] / 2],
			],
		);
		const cylScale: V3 = [0.22, 0.3, 0.22];
		const cylMesh = new Mesh(new CylinderGeometry(0.5, 0.5, 1, 48, 1));
		cylMesh.scale.set(...cylScale);
		const cylCtx = solidWoodContextForEntity({ id: 'bevel-cyl', kind: 'primitive', primitive: 'cylinder' }, cylScale);
		await measure(
			'cylinder',
			cylMesh,
			(radius) => {
				const lease = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: buildSolidWoodMaterialPlan({ recipe: recipeAt(radius), ...cylCtx }) });
				positionNodes.push((lease.material as { positionNode?: unknown }).positionNode ?? null);
				cylMesh.material = lease.material;
				return () => lease.release();
			},
			[
				[0, cylScale[1] / 2, 0],
				[0, 0, cylScale[2] / 2],
			],
		);
		// A production Wall surface: no shape bevel, so the radius changes nothing at all.
		const wallGeom = straightWallGeometry('bevel-wall', [-0.3, -0.1], [0.3, -0.1], 0.4);
		const wallChart = layoutWallChart(wallGeom, 'bevel-wall');
		if ('kind' in wallChart) throw new Error(wallChart.message);
		const wallMesh = new Mesh(buildWallBufferGeometry(wallChart.mesh));
		wallMesh.position.set(0, -0.2, 0);
		const wallCtx = solidWoodContextFromLayoutSurface({
			geometry: wallGeom,
			surface: { kind: 'wall-side', wallId: 'bevel-wall', side: 'left' },
			materialFrame: { mode: 'construction-axis', axis: 'chainage' },
		}).resolve();
		results.wallBevelShape = wallCtx.bevelShape ?? null;
		await measure(
			'wall',
			wallMesh,
			(radius) => {
				const lease = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: buildSolidWoodMaterialPlan({ recipe: recipeAt(radius), ...wallCtx }) });
				wallMesh.material = lease.material;
				return () => lease.release();
			},
			[],
		);
		results.materialPositionNodes = positionNodes.every((n) => n === null) ? 'none' : 'present';
		boxMesh.geometry.dispose();
		cylMesh.geometry.dispose();
		wallMesh.geometry.dispose();
		return results as {
			box: { coverageDiffPixels: number; shadingChangedFraction: number; shadingRmse: number; faceCentreMaxDelta: number };
			cylinder: { coverageDiffPixels: number; shadingChangedFraction: number; shadingRmse: number; faceCentreMaxDelta: number };
			wall: { coverageDiffPixels: number; shadingChangedPixels: number; shadingRmse: number };
			wallBevelShape: unknown;
			materialPositionNodes: string;
		};
	})();

	// ── 4. Presented specimens (inspection) ──────────────────────────────────
	renderer.setSize(WIDTH, HEIGHT);
	renderer.toneMapping = ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.05;
	renderer.outputColorSpace = SRGBColorSpace;
	const makeLitScene = (bg = 0x1f2227): { scene: Scene; cam: PerspectiveCamera } => {
		const scene = new Scene();
		scene.background = new Color(bg);
		const hemi = new HemisphereLight(0xfff5e8, 0x2c3038, 0.85);
		const key = new DirectionalLight(0xfff1dc, 2.3);
		key.position.set(1.8, 2.5, 2.1);
		const fill = new DirectionalLight(0xd0e2ff, 0.75);
		fill.position.set(-2.0, 1.1, -1.2);
		scene.add(hemi, key, fill);
		return { scene, cam: new PerspectiveCamera(36, WIDTH / HEIGHT, 0.05, 30) };
	};
	const lease = (plan: SolidWoodMaterialPlan) =>
		store.acquire({ kind: 'standard', color: '#ffffff', roughness: 0.5, metalness: 0, solidWood: plan } satisfies StandardMaterialDescriptor);

	// Three-plane cuts of one shared stock block.
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0.68, 0.56, 0.72);
		cam.lookAt(0, 0.04, 0);
		const l = lease(
			buildSolidWoodMaterialPlan({
				recipe: walnut,
				materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'cuts-block' },
				bevelShape: { kind: 'box', halfExtents: [0.18, 0.12, 0.14] },
			}),
		);
		const block = new Mesh(new BoxGeometry(0.36, 0.24, 0.28), l.material);
		const step = new Mesh(new BoxGeometry(0.18, 0.14, 0.18), l.material);
		step.position.set(0.12, 0.08, 0.08);
		scene.add(block, step);
		await renderer.render(scene, cam);
		frames['cuts'] = captureCanvasBase64(renderer);
		block.geometry.dispose();
		step.geometry.dispose();
		l.release();
	}

	// Shared stock across a seam vs per-member variation.
	const seam = await (async () => {
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 0.55, 0.78);
		cam.lookAt(0, 0, 0);
		const perMember: SolidWoodRecipe = { ...walnut, variation: { perMember: true, phaseJitter: 0.42, colorJitter: 0.12, roughnessJitter: 0.06 } };
		const shared: MaterialFrameBinding = { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'bench-top' };
		const plans = [
			buildSolidWoodMaterialPlan({ recipe: perMember, materialFrame: shared, memberKey: 'shared-a' }),
			buildSolidWoodMaterialPlan({ recipe: perMember, materialFrame: shared, memberKey: 'shared-b' }),
			buildSolidWoodMaterialPlan({ recipe: perMember, memberKey: 'member-alpha' }),
			buildSolidWoodMaterialPlan({ recipe: perMember, memberKey: 'member-beta' }),
		];
		const geo = new BoxGeometry(0.24, 0.04, 0.16);
		const leases = plans.map(lease);
		const at: V3[] = [
			[-0.125, 0.06, -0.1],
			[0.125, 0.06, -0.1],
			[-0.125, 0.06, 0.1],
			[0.125, 0.06, 0.1],
		];
		leases.forEach((l, i) => {
			const m = new Mesh(geo, l.material);
			m.position.set(...at[i]!);
			scene.add(m);
		});
		await renderer.render(scene, cam);
		frames['stock-and-variation'] = captureCanvasBase64(renderer);
		geo.dispose();
		for (const l of leases) l.release();
		// Phase across the 0.8 mm seam: shared stock evaluates both sides in one world field.
		const fShared = resolveMaterialFrame(perMember.stockFrame, shared);
		const fLocal = resolveMaterialFrame(perMember.stockFrame, undefined);
		const vShared = deriveSolidWoodVariation(perMember, resolveSolidWoodSeedKey(fShared, 'shared-a'));
		const vA = deriveSolidWoodVariation(perMember, 'member-alpha');
		const vB = deriveSolidWoodVariation(perMember, 'member-beta');
		let sharedSlip = 0;
		let memberDiff = 0;
		const ev = (frame: typeof fShared, variation: typeof vA, p: V3) =>
			evaluateSolidWoodPoint({ recipe: perMember, frame, variation, position: p, normal: [0, 1, 0], dPdx: [0.001, 0, 0], dPdy: [0, 0, 0.001] }).phase;
		for (let i = 0; i < 16; i += 1) {
			const z = -0.07 + i * 0.009;
			sharedSlip = Math.max(sharedSlip, Math.abs(ev(fShared, vShared, [-0.0004, 0.02, z]) - ev(fShared, vShared, [0.0004, 0.02, z])));
			const d = Math.abs(ev(fLocal, vA, [0.1196, 0.02, z]) - ev(fLocal, vB, [-0.1196, 0.02, z]));
			memberDiff = Math.max(memberDiff, Math.min(d % 1, 1 - (d % 1)));
		}
		return { maxSharedSeamPhaseSlip: sharedSlip, maxPerMemberPhaseDistance: memberDiff };
	})();

	// Transforms (rotated, mirrored, non-uniformly scaled) and absent-UV cylinder through production contexts.
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 0.55, 0.95);
		cam.lookAt(0, 0, 0);
		const specimens: { scale: V3; primitive: 'box' | 'cylinder'; x: number; rotY: number }[] = [
			{ scale: [0.18, 0.08, 0.18], primitive: 'box', x: -0.34, rotY: 0.62 },
			{ scale: [-0.18, 0.08, 0.18], primitive: 'box', x: -0.11, rotY: 0 },
			{ scale: [0.23, 0.056, 0.18], primitive: 'box', x: 0.12, rotY: 0 },
			{ scale: [0.18, 0.22, 0.18], primitive: 'cylinder', x: 0.36, rotY: 0 },
		];
		const leases = specimens.map((s, i) =>
			lease(buildSolidWoodMaterialPlan({ recipe: walnut, ...solidWoodContextForEntity({ id: `tr-${i}`, kind: 'primitive', primitive: s.primitive }, s.scale) })),
		);
		const geos = specimens.map((s) => {
			if (s.primitive === 'box') return new BoxGeometry(1, 1, 1);
			const g = new CylinderGeometry(0.5, 0.5, 1, 36, 1);
			g.deleteAttribute('uv');
			return g;
		});
		specimens.forEach((s, i) => {
			const m = new Mesh(geos[i]!, leases[i]!.material);
			m.scale.set(...s.scale);
			m.position.set(s.x, 0, 0);
			m.rotation.set(0, s.rotY, 0);
			scene.add(m);
		});
		await renderer.render(scene, cam);
		frames['transforms-and-poles'] = captureCanvasBase64(renderer);
		for (const g of geos) g.dispose();
		for (const l of leases) l.release();
	}

	// S1 constructions through the production adapters: 45° Wall, curved Wall (developed), Form, revised Form.
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 1.15, 2.55);
		cam.lookAt(0, 0.15, 0);
		const objects: Mesh[] = [];
		const leases: ReturnType<typeof lease>[] = [];
		const add = (geo: BufferGeometry, plan: SolidWoodMaterialPlan, p: V3) => {
			const l = lease(plan);
			leases.push(l);
			const m = new Mesh(geo, l.material);
			m.position.set(...p);
			objects.push(m);
			scene.add(m);
		};
		const straight = straightWallGeometry('wall-rot', [0, 0], [0.55, 0.55], 0.5);
		const straightChart = layoutWallChart(straight, 'wall-rot');
		if ('kind' in straightChart) throw new Error(straightChart.message);
		add(
			buildWallBufferGeometry(straightChart.mesh),
			buildSolidWoodMaterialPlan({
				recipe: walnut,
				...solidWoodContextFromLayoutSurface({ geometry: straight, surface: { kind: 'wall-side', wallId: 'wall-rot', side: 'left' }, materialFrame: { mode: 'construction-axis', axis: 'chainage' } }).resolve(),
			}),
			[-1.15, -0.1, -0.2],
		);
		const curvedDoc: LayoutDocumentFields = createEmptyWallFirstLayoutDocument();
		curvedDoc.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
		curvedDoc.junctions = [
			{ id: 'c-a', point: [0, 0] },
			{ id: 'c-b', point: [0.9, 0] },
		];
		const knot: LayoutVec2 = [0.45, 0.36];
		curvedDoc.walls = [
			{
				id: 'wall-arc',
				levelId: 'floor',
				startJunctionId: 'c-a',
				endJunctionId: 'c-b',
				thickness: 0.12,
				height: 0.5,
				top: { kind: 'level' },
				centerline: wallCubicChain([{ id: 'k1', point: knot }], deriveChainSpans([[0, 0], knot, [0.9, 0]])),
			} as LayoutWall,
		];
		const curved = compileWallFirstLayoutGeometry(curvedDoc).geometry;
		const curvedChart = layoutWallChart(curved, 'wall-arc');
		if ('kind' in curvedChart) throw new Error(curvedChart.message);
		add(
			buildWallBufferGeometry(curvedChart.mesh),
			buildSolidWoodMaterialPlan({
				recipe: walnut,
				...solidWoodContextFromLayoutSurface({ geometry: curved, surface: { kind: 'wall-side', wallId: 'wall-arc', side: 'left' }, materialFrame: { mode: 'construction-axis', axis: 'chainage' } }).resolve(),
			}),
			[-0.55, -0.1, 0.15],
		);
		const outline = [
			{ key: 1, u: -0.16, v: -0.1, smooth: false },
			{ key: 2, u: 0.16, v: -0.1, smooth: false },
			{ key: 3, u: 0.16, v: 0.1, smooth: false },
			{ key: 4, u: -0.16, v: 0.1, smooth: false },
		];
		for (const [i, revision] of [
			{ extent: 0.32, scale: [1, 1, 1] as V3, x: 0.32 },
			{ extent: 0.58, scale: [1.3, 1.0, 0.85] as V3, x: 0.82 },
		].entries()) {
			const source = { generator: { kind: 'extrude' as const, plane: 'plan' as const, extent: revision.extent, outline, holes: [] }, scale: revision.scale, nextKey: 5 };
			const formMesh = evaluateFormMesh(source as never)!;
			const ctx = solidWoodContextFromFormMesh({
				entityId: `form-${i}`,
				materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
				mesh: formMesh,
				frame: { plane: 'plan', extent: revision.extent, scale: revision.scale },
			});
			add(buildFormGeometry(formMesh, 'plan'), buildSolidWoodMaterialPlan({ recipe: walnut, ...ctx }), [revision.x, -0.05, 0]);
		}
		await renderer.render(scene, cam);
		frames['s1-constructions'] = captureCanvasBase64(renderer);
		for (const m of objects) m.geometry.dispose();
		for (const l of leases) l.release();
	}

	// Finish overrides: literal colour, palette colour, roughness.
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 0.42, 0.92);
		cam.lookAt(0, 0, 0);
		const geo = new BoxGeometry(1, 1, 1);
		const scale: V3 = [0.18, 0.24, 0.14];
		const variants = [
			walnut,
			applySolidWoodOverrides(walnut, { colorHex: '#3a5a78' }),
			applySolidWoodOverrides(walnut, { colorHex: '#c2772e' }),
			applySolidWoodOverrides(walnut, { roughness: 0.15 }),
		];
		const leases = variants.map((r, i) => lease(buildSolidWoodMaterialPlan({ recipe: r, ...solidWoodContextForEntity({ id: `ov-${i}`, kind: 'primitive', primitive: 'box' }, scale) })));
		leases.forEach((l, i) => {
			const m = new Mesh(geo, l.material);
			m.scale.set(...scale);
			m.position.set(-0.36 + i * 0.24, 0, 0);
			m.rotation.set(0, 0.25, 0);
			scene.add(m);
		});
		await renderer.render(scene, cam);
		frames['overrides'] = captureCanvasBase64(renderer);
		geo.dispose();
		for (const l of leases) l.release();
	}

	// ── Gates (thresholds unchanged from the accepted harness) ───────────────
	const p = (name: string, channel: string) => parity[name]![channel]!;
	const gates = {
		cpuVsGpuBaseColor: p('standard', 'unlit-color').rmse < 0.025,
		cpuVsGpuRoughness: p('standard', 'roughness').rmse < 0.02,
		cpuVsGpuNormal: p('standard', 'normal').rmse < 0.04,
		cpuVsBakedBaseColor: p('standard', 'unlit-color').rmseCpuVsBaked! < 0.035,
		nonOrthoCpuVsGpuBaseColor: p('nonorthogonal-circumferential', 'unlit-color').rmse < 0.03,
		nonOrthoCpuVsGpuNormal: p('nonorthogonal-circumferential', 'normal').rmse < 0.045,
		poleCpuVsGpuBaseColor: p('end-grain-pole', 'unlit-color').rmse < 0.025,
		poleCpuVsGpuNormal: p('end-grain-pole', 'normal').rmse < 0.04,
		mirroredScaledCpuVsGpuBaseColor: p('mirrored-scaled', 'unlit-color').rmse < 0.025,
		mirroredScaledCpuVsGpuNormal: p('mirrored-scaled', 'normal').rmse < 0.04,
		sharedWorldCpuVsGpuBaseColor: p('shared-world-rotated', 'unlit-color').rmse < 0.025,
		sharedWorldCpuVsGpuNormal: p('shared-world-rotated', 'normal').rmse < 0.04,
		bevelCpuVsGpuNormalParity: p('bevel-face', 'normal').rmse < 0.04,
		overridesParity: p('overrides', 'unlit-color').rmse < 0.025 && p('overrides', 'roughness').rmse < 0.025,
		sharedStockSeamContinuous: seam.maxSharedSeamPhaseSlip < 0.08,
		perMemberVariationDistinct: seam.maxPerMemberPhaseDistance > 0.15,
		referenceConverged: filtering.mean.referenceNoiseLinearRmse < filtering.mean.filteredLinearRmse / 3,
		filteredBeatsUnfilteredSpatialLinear: filtering.mean.filteredLinearRmse < filtering.mean.unfilteredLinearRmse,
		bevelBoxCoverageUnchanged: bevel.box.coverageDiffPixels === 0,
		bevelCylinderCoverageUnchanged: bevel.cylinder.coverageDiffPixels === 0,
		bevelBoxFaceCentresUnchanged: bevel.box.faceCentreMaxDelta < 1e-4,
		bevelCylinderFaceCentresUnchanged: bevel.cylinder.faceCentreMaxDelta < 1e-4,
		bevelBoxChangesEdgeShading: bevel.box.shadingChangedFraction > 0.005,
		bevelCylinderChangesEdgeShading: bevel.cylinder.shadingChangedFraction > 0.005,
		bevelMaterialHasNoPositionNode: bevel.materialPositionNodes === 'none',
		wallHasNoShapeBevel: bevel.wallBevelShape === null && bevel.wall.shadingChangedPixels === 0 && bevel.wall.coverageDiffPixels === 0,
	};
	// Findings are research outcomes, recorded and interpreted, not tuned to pass.
	const findings = {
		filteredBeatsUnfilteredSpatialDisplay: filtering.mean.filteredDisplayRmse < filtering.mean.unfilteredDisplayRmse,
		filteredBeatsUnfilteredTemporalLinear: filtering.temporal.filteredLinear < filtering.temporal.unfilteredLinear,
		filteredBeatsUnfilteredTemporalDisplay: filtering.temporal.filteredDisplay < filtering.temporal.unfilteredDisplay,
		filteredBeatsUnfilteredTemporalHighlight: filtering.temporal.filteredHighlight < filtering.temporal.unfilteredHighlight,
	};

	store.dispose();
	renderer.dispose();
	return {
		backend: actualBackend,
		elapsedMs: Math.round(performance.now() - t0),
		checks: gates,
		findings,
		parity,
		seam,
		bevel,
		filtering,
		vertexLayoutComparison: compareVertexLayouts(),
		frames,
	};
}

declare global {
	interface Window {
		c1Qual: { run: () => Promise<Record<string, unknown>> };
	}
}

window.c1Qual = { run };
