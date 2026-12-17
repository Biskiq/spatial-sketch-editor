import {
	BoxGeometry,
	CubeReflectionMapping,
	FloatType,
	Group,
	HalfFloatType,
	LinearFilter,
	LinearSRGBColorSpace,
	Mesh,
	MeshStandardMaterial,
	NoToneMapping,
	OrthographicCamera,
	PlaneGeometry,
	RGBAFormat,
	RenderTarget,
	Scene,
	Vector3,
} from 'three';
import {
	CubeRenderTarget,
	MeshBasicNodeMaterial,
	PMREMGenerator,
	WebGPURenderer,
} from 'three/webgpu';
import { pmremTexture, uniform } from 'three/tsl';
import { createOpticalCoordinator, type OpticalCoordinator } from '$lib/render/optics/coordinator';
import { createWorldOpticalQueries } from '$lib/render/optics/client';
import type { Query } from '$lib/render/optics/types';
import { waitForGpuSubmission } from '$lib/render/optics/gpu-completion';
import { createBoundedWorkerClient, type BoundedWorkerLike } from '$lib/render/optics/bounded-worker';
import type {
	BoundedHandle,
	BoundedWorkerRequest,
	RequestProduct,
} from '$lib/render/optics/bounded-protocol';
import { encodePackedPayload } from '$lib/render/optics/payload';
import { createLocalReflectionCapture } from '$lib/render/resources/local-reflection-capture';
import { captureLocalFaces } from '$lib/render/resources/local-reflection-capture-faces';
import {
	createLocalPmremFilter,
	type FilteredPmrem,
} from '$lib/render/resources/local-reflection-pmrem';
import { cubeBytes } from '$lib/render/resources/local-reflection-product';
import { createReflectionResourceLedger } from '$lib/render/resources/reflection-resource-ledger';
import { createGpuRetirement } from '$lib/render/resources/reflection-retirement';
import {
	analyticEnergy,
	analyticRadiance,
	createSpecimen,
	referencePrefilter,
	type Vec3,
} from './scene';

const FACE_SIZE = 128;
const PMREM_MAX_LOD = 5;
const LODS = [0, 1, 2, 3, 4, 5] as const;

type GpuReadbackDevice = {
	createBuffer(descriptor: { size: number; usage: number }): {
		mapAsync(mode: number): Promise<void>;
		getMappedRange(): ArrayBuffer;
		unmap(): void;
		destroy(): void;
	};
	createCommandEncoder(): {
		copyTextureToBuffer(source: unknown, destination: unknown, size: unknown): void;
		finish(): unknown;
	};
	queue: { submit(buffers: unknown[]): void };
};
type CubeLevels = { lod: number; size: number; faces: Float32Array[] }[];
type FilterTiming = {
	submitMs: number;
	queueWaitMs: number;
	totalMs: number;
	perSliceCpuMs?: number[];
	slices?: number;
};
type CaptureHarness = {
	readonly coordinator: OpticalCoordinator;
	readonly capture: ReturnType<typeof createLocalReflectionCapture>;
	invalidate(kind: 'repaint' | 'undo' | 'redo' | 'device'): void;
};

function halfToFloat(value: number): number {
	const sign = (value & 0x8000) === 0 ? 1 : -1;
	const exponent = (value >> 10) & 0x1f;
	const fraction = value & 0x3ff;
	if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
	if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : Number.NaN;
	return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

function round(value: number, digits = 6): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

function roundRgb(rgb: Vec3 | number[], digits = 6): number[] {
	return [round(rgb[0] ?? 0, digits), round(rgb[1] ?? 0, digits), round(rgb[2] ?? 0, digits)];
}

function normalize(v: Vec3): Vec3 {
	const length = Math.hypot(v[0], v[1], v[2]) || 1;
	return [v[0] / length, v[1] / length, v[2] / length];
}

function rotateAround(direction: Vec3, tangent: Vec3, angle: number): Vec3 {
	const cosine = Math.cos(angle);
	const sine = Math.sin(angle);
	return normalize([
		direction[0] * cosine + tangent[0] * sine,
		direction[1] * cosine + tangent[1] * sine,
		direction[2] * cosine + tangent[2] * sine,
	]);
}

async function gpuDone(renderer: WebGPURenderer): Promise<void> {
	const device = (
		renderer as unknown as {
			backend?: { device?: { queue?: { onSubmittedWorkDone(): Promise<void> } } };
		}
	).backend?.device;
	await device?.queue?.onSubmittedWorkDone();
}

function createCaptureCube(size = FACE_SIZE): CubeRenderTarget {
	const cube = new CubeRenderTarget(size, {
		minFilter: LinearFilter,
		magFilter: LinearFilter,
		generateMipmaps: false,
		type: HalfFloatType,
		colorSpace: LinearSRGBColorSpace,
		depthBuffer: true,
		samples: 0,
	});
	cube.texture.mapping = CubeReflectionMapping;
	cube.texture.name = 'I1QualificationSourceCube';
	return cube;
}

function planFor(contentKey: string) {
	return {
		key: `i1-qualification:${contentKey}`,
		contentKey,
		box: {
			roomId: 'i1-qualification-room',
			center: [0, 0, 0] as const,
			axisX: [1, 0] as const,
			axisZ: [0, 1] as const,
			halfExtents: [2, 2, 2] as const,
			floorElevation: -2,
			ceilingElevation: 2,
			planArea: 16,
		},
		origin: [0, 0, 0] as Vec3,
		far: 10,
		originChoice: 'i1-qualification-center',
	};
}

function createHarness(
	renderer: WebGPURenderer,
	scene: Scene,
	root: Scene['children'][number],
	options: { yieldUnit?: () => Promise<void> } = {},
): CaptureHarness {
	let epoch = 0;
	let optical = { project: 'i1', source: 1, assets: 1, acceptance: 1 };
	let acceptedRevision = '1:1:1';
	let dependencySignature = 'i1-scene-1';
	const coordinator = createOpticalCoordinator({
		interactionTargetMs: 1000,
		idleResumeMs: 100,
		gpuCompletion: () => waitForGpuSubmission(renderer),
	});
	coordinator.setDeviceGeneration(1);
	const admitted = () => {
		coordinator.bindAccepted({ project: 'i1', epoch: optical, acceptedRevision });
		coordinator.setDependency('local-reflection', dependencySignature);
		return {
			project: 'i1',
			epoch: optical,
			acceptedRevision,
			dependencySignature,
			deviceGeneration: coordinator.stats().deviceGeneration,
		};
	};
	admitted();
	const capture = createLocalReflectionCapture({
		renderer: () => renderer,
		backend: () => 'webgpu',
		scene: () => scene,
		captureRoots: () => [root],
		epoch: () => epoch,
		captureScope: () => null,
		coordinator,
		admission: admitted,
		yieldUnit: options.yieldUnit ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0))),
	});
	return {
		coordinator,
		capture,
		invalidate(kind) {
			epoch += 1;
			if (kind === 'device') {
				coordinator.setDeviceGeneration(coordinator.stats().deviceGeneration + 1);
				return;
			}
			optical = { ...optical, source: optical.source + 1 };
			acceptedRevision = `1:${optical.source}:1`;
			dependencySignature = `i1-scene-${optical.source}`;
			admitted();
		},
	};
}

async function waitForRetirement(capture: ReturnType<typeof createLocalReflectionCapture>) {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		if (capture.stats().pendingRetirements === 0) return;
		await new Promise<void>((resolve) => setTimeout(resolve, 10));
	}
}

async function runMonolithic(
	renderer: WebGPURenderer,
	filter: ReturnType<typeof createLocalPmremFilter>,
	cube: CubeRenderTarget,
): Promise<{ filtered: FilteredPmrem; timing: FilterTiming }> {
	const started = performance.now();
	const filtered = filter.filter(cube);
	const submitMs = performance.now() - started;
	await gpuDone(renderer);
	const totalMs = performance.now() - started;
	return {
		filtered,
		timing: { submitMs, queueWaitMs: totalMs - submitMs, totalMs },
	};
}

async function runSliced(
	renderer: WebGPURenderer,
	filter: ReturnType<typeof createLocalPmremFilter>,
	cube: CubeRenderTarget,
): Promise<{ filtered: FilteredPmrem; timing: FilterTiming }> {
	const started = performance.now();
	const perSliceCpuMs: number[] = [];
	let submitMs = 0;
	let slices = 0;
	const job = filter.beginFilter(cube, { isCurrent: () => true });
	let filtered: FilteredPmrem | null = null;
	while (!job.done && !job.cancelled) {
		const stepStarted = performance.now();
		const step = job.step();
		const stepMs = performance.now() - stepStarted;
		perSliceCpuMs.push(stepMs);
		submitMs += stepMs;
		slices += 1;
		if (step.status === 'cancelled') throw new Error(`sliced filter cancelled: ${step.reason}`);
		if (step.status === 'complete') {
			if (!job.verify()) throw new Error('sliced filter failed final verification');
			filtered = step.filtered;
			break;
		}
	}
	if (filtered === null) throw new Error('sliced filter finished without a result');
	await gpuDone(renderer);
	const totalMs = performance.now() - started;
	return {
		filtered,
		timing: { submitMs, queueWaitMs: totalMs - submitMs, totalMs, perSliceCpuMs, slices },
	};
}

async function readTargetLevels(
	renderer: WebGPURenderer,
	target: CubeRenderTarget,
): Promise<CubeLevels> {
	const backend = (
		renderer as unknown as {
			backend: {
				get: (texture: unknown) => {
					texture?: unknown;
					textureDescriptorGPU?: { format?: string };
				};
				device: GpuReadbackDevice;
			};
		}
	).backend;
	const data = backend.get(target.texture);
	if (data.texture === undefined) throw new Error('PMREM target has no WebGPU texture');
	const format = data.textureDescriptorGPU?.format ?? '';
	const half = format.includes('16float');
	const bytesPerTexel = half ? 8 : format.includes('32float') ? 16 : 0;
	if (bytesPerTexel === 0) throw new Error(`unsupported PMREM readback format ${format}`);
	const device = backend.device;
	const mipmapHeights = (
		target.texture as unknown as { mipmaps: { width: number; height: number }[] }
	).mipmaps;
	const levels: CubeLevels = [];
	for (let lod = 0; lod <= PMREM_MAX_LOD; lod += 1) {
		const size = mipmapHeights[lod]?.width ?? 256 >> lod;
		const bytesPerRow = Math.ceil((size * bytesPerTexel) / 256) * 256;
		const faces: Float32Array[] = [];
		for (let face = 0; face < 6; face += 1) {
			const buffer = device.createBuffer({
				size: bytesPerRow * size,
				// GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
				usage: 0x0008 | 0x0001,
			});
			const encoder = device.createCommandEncoder();
			encoder.copyTextureToBuffer(
				{
					texture: data.texture,
					mipLevel: lod,
					origin: { x: 0, y: 0, z: face },
				},
				{ buffer, bytesPerRow, rowsPerImage: size },
				{ width: size, height: size, depthOrArrayLayers: 1 },
			);
			device.queue.submit([encoder.finish()]);
			// GPUMapMode.READ
			await buffer.mapAsync(0x0001);
			const range = buffer.getMappedRange();
			const rgba = new Float32Array(size * size * 4);
			if (half) {
				const view = new Uint16Array(range);
				const stride = bytesPerRow / 2;
				for (let y = 0; y < size; y += 1) {
					for (let x = 0; x < size; x += 1) {
						const source = y * stride + x * 4;
						const destination = (y * size + x) * 4;
						rgba[destination] = halfToFloat(view[source] ?? 0);
						rgba[destination + 1] = halfToFloat(view[source + 1] ?? 0);
						rgba[destination + 2] = halfToFloat(view[source + 2] ?? 0);
						rgba[destination + 3] = halfToFloat(view[source + 3] ?? 0);
					}
				}
			} else {
				const view = new Float32Array(range);
				const stride = bytesPerRow / 4;
				for (let y = 0; y < size; y += 1) {
					for (let x = 0; x < size; x += 1) {
						const source = y * stride + x * 4;
						const destination = (y * size + x) * 4;
						rgba[destination] = view[source] ?? 0;
						rgba[destination + 1] = view[source + 1] ?? 0;
						rgba[destination + 2] = view[source + 2] ?? 0;
						rgba[destination + 3] = view[source + 3] ?? 0;
					}
				}
			}
			buffer.unmap();
			buffer.destroy();
			faces.push(rgba);
		}
		levels.push({ lod, size, faces });
	}
	return levels;
}

function compareLevels(a: CubeLevels, b: CubeLevels) {
	let worst = 0;
	let worstRms = 0;
	let texels = 0;
	const perLod: { lod: number; size: number; texels: number; maxAbs: number; rms: number }[] = [];
	for (let lod = 0; lod < a.length; lod += 1) {
		const left = a[lod]!;
		const right = b[lod]!;
		if (left.size !== right.size) throw new Error('compared targets have different mip sizes');
		let lodMax = 0;
		let lodSquares = 0;
		let count = 0;
		for (let face = 0; face < 6; face += 1) {
			const lf = left.faces[face]!;
			const rf = right.faces[face]!;
			for (let index = 0; index < lf.length; index += 4) {
				for (let channel = 0; channel < 3; channel += 1) {
					const delta = Math.abs((lf[index + channel] ?? 0) - (rf[index + channel] ?? 0));
					if (delta > lodMax) lodMax = delta;
					lodSquares += delta * delta;
					count += 1;
				}
			}
		}
		const rms = Math.sqrt(lodSquares / Math.max(1, count));
		perLod.push({
			lod: left.lod,
			size: left.size,
			texels: left.faces.length * left.size * left.size,
			maxAbs: round(lodMax, 8),
			rms: round(rms, 8),
		});
		worst = Math.max(worst, lodMax);
		worstRms = Math.max(worstRms, rms);
		texels += left.faces.length * left.size * left.size;
	}
	return { texels, maxAbs: round(worst, 8), maxRms: round(worstRms, 8), perLod };
}

function readbackEnergy(levels: CubeLevels): { lod: number; energy: Vec3; peak: Vec3 }[] {
	return levels.map((level) => {
		const size = level.size;
		const step = 2 / size;
		let r = 0;
		let g = 0;
		let b = 0;
		const peak: Vec3 = [0, 0, 0];
		for (const face of level.faces) {
			for (let y = 0; y < size; y += 1) {
				const v = (y + 0.5) * step - 1;
				for (let x = 0; x < size; x += 1) {
					const u = (x + 0.5) * step - 1;
					// True cube-map solid angle per texel: dΩ = dx dy / (1 + u² + v²)^(3/2).
					const weight = (step * step) / (1 + u * u + v * v) ** 1.5;
					const index = (y * size + x) * 4;
					const pr = face[index] ?? 0;
					const pg = face[index + 1] ?? 0;
					const pb = face[index + 2] ?? 0;
					r += pr * weight;
					g += pg * weight;
					b += pb * weight;
					if (pr > peak[0]) peak[0] = pr;
					if (pg > peak[1]) peak[1] = pg;
					if (pb > peak[2]) peak[2] = pb;
				}
			}
		}
		return { lod: level.lod, energy: [r, g, b], peak };
	});
}

function createPmremSampler(renderer: WebGPURenderer, initial: FilteredPmrem) {
	const direction = new Vector3(1, 0, 0);
	const directionNode = uniform(direction);
	const roughnessNode = uniform(0);
	const material = new MeshBasicNodeMaterial();
	material.colorNode = pmremTexture(initial.target.texture, directionNode, roughnessNode);
	material.toneMapped = false;
	material.depthTest = false;
	material.depthWrite = false;
	const mesh = new Mesh(new PlaneGeometry(2, 2), material);
	mesh.frustumCulled = false;
	const scene = new Scene();
	scene.add(mesh);
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
	camera.position.z = 1;
	camera.updateProjectionMatrix();
	const target = new RenderTarget(1, 1, {
		type: FloatType,
		format: RGBAFormat,
		colorSpace: LinearSRGBColorSpace,
		depthBuffer: false,
		stencilBuffer: false,
		generateMipmaps: false,
	});
	const colorNode = material.colorNode as unknown as { value: unknown };
	return async function sample(
		filtered: FilteredPmrem,
		directionValue: Vec3,
		roughness: number,
	): Promise<Vec3> {
		colorNode.value = filtered.target.texture;
		direction.set(directionValue[0], directionValue[1], directionValue[2]).normalize();
		roughnessNode.value = roughness;
		renderer.setRenderTarget(target);
		renderer.render(scene, camera);
		const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
		renderer.setRenderTarget(null);
		if (pixels instanceof Float32Array) {
			return [pixels[0] ?? 0, pixels[1] ?? 0, pixels[2] ?? 0];
		}
		if (pixels instanceof Uint16Array) {
			return [
				halfToFloat(pixels[0] ?? 0),
				halfToFloat(pixels[1] ?? 0),
				halfToFloat(pixels[2] ?? 0),
			];
		}
		const generic = pixels as unknown as ArrayLike<number>;
		return [Number(generic[0] ?? 0), Number(generic[1] ?? 0), Number(generic[2] ?? 0)];
	};
}

function metricsForCurve(
	curve: { angle: number; rgb: Vec3 }[],
	channel: number,
): { peak: number; peakAngleDeg: number; fwhmRad: number | null; scanEnergy: number } {
	let peak = -Infinity;
	let peakIndex = 0;
	for (let index = 0; index < curve.length; index += 1) {
		const value = curve[index]!.rgb[channel] ?? 0;
		if (value > peak) {
			peak = value;
			peakIndex = index;
		}
	}
	const half = peak / 2;
	let firstCross: number | null = null;
	let lastCross: number | null = null;
	for (let index = 0; index < curve.length; index += 1) {
		const value = curve[index]!.rgb[channel] ?? 0;
		if (value >= half) {
			if (firstCross === null) firstCross = curve[index]!.angle;
			lastCross = curve[index]!.angle;
		}
	}
	const energy = curve.reduce((sum, point) => {
		const neighbors = curve.length > 1 ? (curve[1]!.angle - curve[0]!.angle) : 0;
		return sum + (point.rgb[channel] ?? 0) * Math.abs(neighbors);
	}, 0);
	return {
		peak: round(peak, 6),
		peakAngleDeg: round((curve[peakIndex]?.angle ?? 0) * (180 / Math.PI), 3),
		fwhmRad:
			firstCross === null || lastCross === null ? null : round(Math.max(0, lastCross - firstCross), 6),
		scanEnergy: round(energy, 6),
	};
}

async function runQualification() {
	const status = document.getElementById('status');
	const report: Record<string, unknown> = {};
	const lifecycle: Record<string, unknown> = {};
	let renderer: WebGPURenderer | null = null;
	try {
		const canvas = document.getElementById('gpu') as HTMLCanvasElement | null;
		if (canvas === null) throw new Error('GPU canvas missing');
		renderer = new WebGPURenderer({ canvas, antialias: false, alpha: false, forceWebGL: false });
		renderer.toneMapping = NoToneMapping;
		renderer.outputColorSpace = LinearSRGBColorSpace;
		await renderer.init();
		const backend = renderer.backend as unknown as {
			isWebGPUBackend?: boolean;
		};
		if (backend.isWebGPUBackend !== true) throw new Error('I1 qualification requires the WebGPU backend');
		let adapterInfo: unknown = null;
		try {
			const adapter = await navigator.gpu?.requestAdapter();
			adapterInfo = adapter ? ((adapter as unknown as { info?: unknown }).info ?? null) : null;
		} catch {
			adapterInfo = null;
		}
		report.environment = {
			userAgent: navigator.userAgent,
			backend: 'webgpu',
			adapter: adapterInfo,
			faceSize: FACE_SIZE,
			pmremMaxLod: PMREM_MAX_LOD,
			specimenPanels: 7,
			background: [0.04, 0.06, 0.08],
		};
		if (status !== null) status.textContent = 'capturing analytic specimen cube…';
		const { scene, root } = createSpecimen();
		const sourceCube = createCaptureCube();
		const sourceLedger = createReflectionResourceLedger();
		const sourceResource = sourceLedger.track(cubeBytes(FACE_SIZE), 'staging', 'i1 source cube');
		await captureLocalFaces({
			renderer,
			scene,
			plan: planFor('source'),
			cube: sourceCube,
			signal: new AbortController().signal,
			expectedEpoch: 0,
			epoch: () => 0,
			captureRoots: () => [root],
			captureScope: () => null,
			ledger: sourceLedger,
			onFace: () => {},
			onCancelledFace: () => {},
			yieldUnit: () => Promise.resolve(),
		});
		await gpuDone(renderer);
		const sourceFaceMeans: number[][] = [];
		const sourceEnergy: Vec3 = [0, 0, 0];
		const sourceStep = 2 / FACE_SIZE;
		for (let face = 0; face < 6; face += 1) {
			const pixels = (await renderer.readRenderTargetPixelsAsync(
				sourceCube,
				0,
				0,
				FACE_SIZE,
				FACE_SIZE,
				0,
				face,
			)) as Uint16Array | Float32Array;
			const sum = [0, 0, 0];
			const count = FACE_SIZE * FACE_SIZE;
			for (let y = 0; y < FACE_SIZE; y += 1) {
				const v = (y + 0.5) * sourceStep - 1;
				for (let x = 0; x < FACE_SIZE; x += 1) {
					const u = (x + 0.5) * sourceStep - 1;
					const weight = (sourceStep * sourceStep) / (1 + u * u + v * v) ** 1.5;
					const index = y * FACE_SIZE + x;
					const offset = index * 4;
					for (let channel = 0; channel < 3; channel += 1) {
						const value = pixels[offset + channel] ?? 0;
						const decoded = pixels instanceof Uint16Array ? halfToFloat(value) : value;
						sum[channel] += decoded;
						sourceEnergy[channel] += decoded * weight;
					}
				}
			}
			sourceFaceMeans.push(sum.map((value) => round(value / count, 5)));
		}
		report.sourceCube = {
			size: FACE_SIZE,
			faceMeanRgb: sourceFaceMeans,
			integratedEnergy: roundRgb(sourceEnergy, 5),
		};
		report.referenceEnergy = roundRgb(analyticEnergy(256, 512), 5);

		if (status !== null) status.textContent = 'running monolithic and sliced filters…';
		const monoLedger = createReflectionResourceLedger();
		const monoRetirement = createGpuRetirement(renderer);
		const monoFilter = createLocalPmremFilter(
			renderer,
			monoLedger,
			() => () => {},
			monoRetirement,
			{ sliced: false },
		);
		const slicedLedger = createReflectionResourceLedger();
		const slicedRetirement = createGpuRetirement(renderer);
		const slicedFilter = createLocalPmremFilter(
			renderer,
			slicedLedger,
			() => () => {},
			slicedRetirement,
			{ sliced: true, lodsPerSlice: 1 },
		);
		const slicedCapable = slicedFilter.slicedCapable();
		const monoCold = await runMonolithic(renderer, monoFilter, sourceCube);
		const monoWarm = await runMonolithic(renderer, monoFilter, sourceCube);
		const slicedCold = await runSliced(renderer, slicedFilter, sourceCube);
		const slicedWarm = await runSliced(renderer, slicedFilter, sourceCube);
		const readbackStarted = performance.now();
		const monoColdLevels = await readTargetLevels(renderer, monoCold.filtered.target);
		const monoWarmLevels = await readTargetLevels(renderer, monoWarm.filtered.target);
		const slicedColdLevels = await readTargetLevels(renderer, slicedCold.filtered.target);
		const slicedWarmLevels = await readTargetLevels(renderer, slicedWarm.filtered.target);
		const readbackMs = performance.now() - readbackStarted;
		report.differential = {
			slicedCapable,
			mipCount: monoColdLevels.length,
			faces: 6,
			monolithicVsSliced: compareLevels(monoColdLevels, slicedColdLevels),
			monolithicColdVsWarm: compareLevels(monoColdLevels, monoWarmLevels),
			slicedColdVsWarm: compareLevels(slicedColdLevels, slicedWarmLevels),
		};
		report.timing = {
			directFilters: {
				monolithicCold: monoCold.timing,
				monolithicWarm: monoWarm.timing,
				slicedCold: slicedCold.timing,
				slicedWarm: slicedWarm.timing,
				readbackMs: round(readbackMs, 3),
				note:
					'Times are CPU wall time from call start to handover; queueWaitMs is time after submission waiting for queue.onSubmittedWorkDone. Monolithic cold is the first filter on this page; sliced cold here follows the monolithic run and is therefore shader-warmed. The separate fresh-browser cold-sliced run in isolatedColdSliced measures sliced first on a new page/device. Cross-process GPU driver shader caches cannot be reset by the page, so cold compile magnitudes are indicative; warm costs and per-slice CPU bounds are deterministic observations of this environment.',
			},
		};

		if (status !== null) status.textContent = 'comparing PMREM samples against independent angular reference…';
		const sampler = createPmremSampler(renderer, monoCold.filtered);
		const lodToRoughness = (
			PMREMGenerator as unknown as { lodToRoughness(lod: number, maxLod: number): number }
		).lodToRoughness;
		const roughnessForLod = (lod: number) => lodToRoughness(lod, PMREM_MAX_LOD);
		const samplePoints: { label: string; direction: Vec3 }[] = [
			{ label: 'hdr-red-center', direction: normalize([1, 0, 0]) },
			{ label: 'seam-approach-x', direction: normalize([1, 0, 0.9]) },
			{ label: 'seam-approach-z', direction: normalize([0.9, 0, 1]) },
			{ label: 'seam-cross', direction: normalize([1, 0, 1]) },
			{ label: 'rough-white-center', direction: normalize([0, 1, 0]) },
			{ label: 'panel-green-center', direction: normalize([2, 0, 1.55]) },
			{ label: 'panel-blue-center', direction: normalize([1.55, 0, 2]) },
		];
		const referenceSamples: Record<string, unknown>[] = [];
		let worstMonoRel = 0;
		let worstSlicedRel = 0;
		let worstSampleParity = 0;
		for (const point of samplePoints) {
			for (const lod of LODS) {
				const roughness = roughnessForLod(lod);
				const pmremMono = await sampler(monoCold.filtered, point.direction, roughness);
				const pmremSliced = await sampler(slicedCold.filtered, point.direction, roughness);
				const reference = referencePrefilter(point.direction, roughness, 4096);
				let monoRel = 0;
				let slicedRel = 0;
				let parity = 0;
				for (let channel = 0; channel < 3; channel += 1) {
					const denom = Math.max(1, Math.abs(reference[channel] ?? 0));
					monoRel = Math.max(monoRel, Math.abs((pmremMono[channel] ?? 0) - (reference[channel] ?? 0)) / denom);
					slicedRel = Math.max(
						slicedRel,
						Math.abs((pmremSliced[channel] ?? 0) - (reference[channel] ?? 0)) / denom,
					);
					parity = Math.max(parity, Math.abs((pmremMono[channel] ?? 0) - (pmremSliced[channel] ?? 0)));
				}
				worstMonoRel = Math.max(worstMonoRel, monoRel);
				worstSlicedRel = Math.max(worstSlicedRel, slicedRel);
				worstSampleParity = Math.max(worstSampleParity, parity);
				referenceSamples.push({
					label: point.label,
					direction: point.direction.map((v) => round(v, 6)),
					lod,
					roughness: round(roughness, 6),
					monolithic: roundRgb(pmremMono, 5),
					sliced: roundRgb(pmremSliced, 5),
					reference: roundRgb(reference, 5),
					monolithicRelError: round(monoRel, 5),
					slicedRelError: round(slicedRel, 5),
				});
			}
		}
		report.samples = {
			count: referenceSamples.length,
			worstMonolithicRelError: round(worstMonoRel, 6),
			worstSlicedRelError: round(worstSlicedRel, 6),
			worstMonoSlicedParitySample: round(worstSampleParity, 8),
			rows: referenceSamples,
		};

		if (status !== null) status.textContent = 'measuring lobe widths, seam continuity and energy…';
		const lobeLods = [1, 2, 3];
		const lobeAngles = Array.from({ length: 25 }, (_, index) => (-30 + (60 * index) / 24) * (Math.PI / 180));
		const lobeRows: Record<string, unknown>[] = [];
		for (const lod of lobeLods) {
			const roughness = roughnessForLod(lod);
			const monoCurve: { angle: number; rgb: Vec3 }[] = [];
			const slicedCurve: { angle: number; rgb: Vec3 }[] = [];
			const refCurve: { angle: number; rgb: Vec3 }[] = [];
			for (const angle of lobeAngles) {
				const direction = rotateAround([1, 0, 0], [0, 0, 1], angle);
				monoCurve.push({ angle, rgb: await sampler(monoCold.filtered, direction, roughness) });
				slicedCurve.push({ angle, rgb: await sampler(slicedCold.filtered, direction, roughness) });
				refCurve.push({ angle, rgb: referencePrefilter(direction, roughness, 4096) });
			}
			const monoMetrics = metricsForCurve(monoCurve, 0);
			const slicedMetrics = metricsForCurve(slicedCurve, 0);
			const refMetrics = metricsForCurve(refCurve, 0);
			let worstRel = 0;
			for (let index = 0; index < monoCurve.length; index += 1) {
				const ref = refCurve[index]!.rgb[0] ?? 0;
				const denom = Math.max(1, Math.abs(ref));
				worstRel = Math.max(
					worstRel,
					Math.abs((monoCurve[index]!.rgb[0] ?? 0) - ref) / denom,
					Math.abs((slicedCurve[index]!.rgb[0] ?? 0) - ref) / denom,
				);
			}
			lobeRows.push({
				lod,
				roughness: round(roughness, 6),
				monolithic: monoMetrics,
				sliced: slicedMetrics,
				reference: refMetrics,
				worstRedRelError: round(worstRel, 5),
			});
		}
		const seamBase = normalize([1, 0, 1]);
		const seamTangent = normalize([1, 0, -1]);
		const seamOffsets = [-0.12, -0.06, 0, 0.06, 0.12];
		const seamRows: Record<string, unknown>[] = [];
		for (const lod of [0, 2, 4]) {
			const roughness = roughnessForLod(lod);
			const rows: Record<string, unknown>[] = [];
			let worstRel = 0;
			let lastMono: Vec3 | null = null;
			let lastRef: Vec3 | null = null;
			let monoStep = 0;
			let refStep = 0;
			for (const offset of seamOffsets) {
				const direction = rotateAround(seamBase, seamTangent, offset);
				const pmremMono = await sampler(monoCold.filtered, direction, roughness);
				const pmremSliced = await sampler(slicedCold.filtered, direction, roughness);
				const reference = referencePrefilter(direction, roughness, 4096);
				let rel = 0;
				for (let channel = 0; channel < 3; channel += 1) {
					const denom = Math.max(1, Math.abs(reference[channel] ?? 0));
					rel = Math.max(
						rel,
						Math.abs((pmremMono[channel] ?? 0) - (reference[channel] ?? 0)) / denom,
						Math.abs((pmremSliced[channel] ?? 0) - (reference[channel] ?? 0)) / denom,
					);
				}
				worstRel = Math.max(worstRel, rel);
				if (lastMono !== null && lastRef !== null) {
					for (let channel = 0; channel < 3; channel += 1) {
						monoStep = Math.max(monoStep, Math.abs((pmremMono[channel] ?? 0) - (lastMono[channel] ?? 0)));
						refStep = Math.max(refStep, Math.abs((reference[channel] ?? 0) - (lastRef[channel] ?? 0)));
					}
				}
				lastMono = pmremMono;
				lastRef = reference;
				rows.push({
					offsetRad: offset,
					direction: direction.map((v) => round(v, 6)),
					monolithic: roundRgb(pmremMono, 5),
					sliced: roundRgb(pmremSliced, 5),
					reference: roundRgb(reference, 5),
				});
			}
			seamRows.push({
				lod,
				roughness: round(roughness, 6),
				worstRelError: round(worstRel, 5),
				monoAdjacentStep: round(monoStep, 5),
				referenceAdjacentStep: round(refStep, 5),
				rows,
			});
		}
		const monoEnergy = readbackEnergy(monoColdLevels);
		const slicedEnergy = readbackEnergy(slicedColdLevels);
		const analyticSourceEnergy = analyticEnergy(256, 512);
		const energyRows = monoEnergy.map((entry, index) => {
			const slicedEntry = slicedEnergy[index]!;
			return {
				lod: entry.lod,
				monolithic: roundRgb(entry.energy, 5),
				sliced: roundRgb(slicedEntry.energy, 5),
				monolithicPeak: roundRgb(entry.peak, 5),
				slicedPeak: roundRgb(slicedEntry.peak, 5),
				relErrorVsCapturedSource: [0, 1, 2].map((channel) =>
					round(
						Math.abs((entry.energy[channel] ?? 0) - (sourceEnergy[channel] ?? 0)) /
							Math.max(1e-6, Math.abs(sourceEnergy[channel] ?? 0)),
						6,
					),
				),
				relErrorVsAnalyticSource: [0, 1, 2].map((channel) =>
					round(
						Math.abs((entry.energy[channel] ?? 0) - (analyticSourceEnergy[channel] ?? 0)) /
							Math.max(1e-6, Math.abs(analyticSourceEnergy[channel] ?? 0)),
						6,
					),
				),
			};
		});
		report.numerical = {
			lobe: {
				definition: 'Red-channel FWHM along a 60° scan across +X; angular step 2.5°.',
				lods: lobeRows,
			},
			seam: {
				definition: 'Five directions straddling the +X/+Z seam (±6.9°), maximum channel relative error where denominator ≥1.',
				lods: seamRows,
			},
			energy: {
				sourceEnergy: roundRgb(analyticSourceEnergy, 5),
				note: 'Readback energy is integrated filtered radiance × true cube-map texel solid angle over all six faces, compared with the captured source cube energy and independent uniform spherical quadrature of the analytic scene.',
				lods: energyRows,
			},
		};

		// Release and dispose direct filter targets/generators after readback and sampling.
		for (const target of [monoCold, monoWarm].map((entry) => entry.filtered)) monoFilter.release(target);
		for (const target of [slicedCold, slicedWarm].map((entry) => entry.filtered)) {
			slicedFilter.release(target);
		}
		await monoFilter.dispose();
		await slicedFilter.dispose();
		report.directFilterCleanup = {
			monoLedger: monoLedger.stats(),
			slicedLedger: slicedLedger.stats(),
		};

		if (status !== null) status.textContent = 'running production capture cold/warm and lifecycle witnesses…';
		// 1. Production capture cold vs warm, real WebGPU, sliced filter through the coordinator.
		const production = createHarness(renderer, scene, root, { yieldUnit: () => Promise.resolve() });
		const coldStarted = performance.now();
		const coldProduct = await production.capture
			.request(planFor('production-cold'))
			.realize(new AbortController().signal);
		const coldHandoverMs = performance.now() - coldStarted;
		await gpuDone(renderer);
		const coldDoneMs = performance.now() - coldStarted;
		const coldStats = structuredClone(production.capture.stats());
		const coldCoordinator = production.coordinator.stats();
		const coldProductKey = coldProduct.local?.contentKey ?? null;
		coldProduct.dispose();
		await gpuDone(renderer);
		await waitForRetirement(production.capture);
		const warmStarted = performance.now();
		const warmProduct = await production.capture
			.request(planFor('production-warm'))
			.realize(new AbortController().signal);
		const warmHandoverMs = performance.now() - warmStarted;
		await gpuDone(renderer);
		const warmDoneMs = performance.now() - warmStarted;
		const warmStats = structuredClone(production.capture.stats());
		const warmCoordinator = production.coordinator.stats();
		const warmProductKey = warmProduct.local?.contentKey ?? null;
		const idleBefore = production.coordinator.stats();
		const idleLocalBefore = structuredClone(production.capture.stats());
		await new Promise<void>((resolve) => setTimeout(resolve, 400));
		const idleAfter = production.coordinator.stats();
		const idleLocalAfter = structuredClone(production.capture.stats());
		const idleQuiet =
			idleAfter.requested === idleBefore.requested &&
			idleAfter.started === idleBefore.started &&
			idleAfter.gpuGroups === idleBefore.gpuGroups &&
			idleAfter.activeTokens === 0 &&
			idleLocalAfter.faces === idleLocalBefore.faces &&
			idleLocalAfter.filterRuns === idleLocalBefore.filterRuns;
		warmProduct.dispose();
		await production.capture.dispose();
		const productionDisposed = production.capture.stats();
		production.coordinator.dispose();
		report.productionCapture = {
			cold: {
				productKey: coldProductKey,
				handoverMs: round(coldHandoverMs, 3),
				gpuDoneMs: round(coldDoneMs, 3),
				local: coldStats,
				coordinator: coldCoordinator,
			},
			warm: {
				productKey: warmProductKey,
				handoverMs: round(warmHandoverMs, 3),
				gpuDoneMs: round(warmDoneMs, 3),
				local: warmStats,
				coordinator: warmCoordinator,
			},
			idle: {
				quiet: idleQuiet,
				before: { coordinator: idleBefore, local: idleLocalBefore },
				after: { coordinator: idleAfter, local: idleLocalAfter },
			},
			disposed: {
				local: productionDisposed,
				ledgerZero:
					productionDisposed.resources.totalTargets === 0 &&
					productionDisposed.resources.totalBytes === 0,
			},
		};

		// 2. Repaint between faces 2 and 3 cancels before filtering and drains the cube.
		let repaintFired = false;
		let repaintHarness: CaptureHarness | null = null;
		repaintHarness = createHarness(renderer, scene, root, {
			yieldUnit: () => {
				if (
					repaintHarness !== null &&
					!repaintFired &&
					repaintHarness.capture.stats().faces >= 2
				) {
					repaintFired = true;
					repaintHarness.invalidate('repaint');
				}
				return Promise.resolve();
			},
		});
		let repaintError: string | null = null;
		try {
			await repaintHarness.capture.request(planFor('repaint')).realize(new AbortController().signal);
		} catch (error) {
			repaintError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		}
		await gpuDone(renderer);
		await waitForRetirement(repaintHarness.capture);
		const repaintStats = structuredClone(repaintHarness.capture.stats());
		const repaintCoordinator = repaintHarness.coordinator.stats();
		await repaintHarness.capture.dispose();
		const repaintDisposed = repaintHarness.capture.stats();
		repaintHarness.coordinator.dispose();
		lifecycle.repaintBetweenFaces = {
			error: repaintError,
			local: repaintStats,
			coordinator: repaintCoordinator,
			disposedZero:
				repaintDisposed.resources.totalTargets === 0 &&
				repaintDisposed.resources.totalBytes === 0,
		};

		// 3. Undo arriving before the final mip slice: production capture drops staged target.
		let undoFired = false;
		let yieldsSeen = 0;
		let undoHarness: CaptureHarness | null = null;
		undoHarness = createHarness(renderer, scene, root, {
			yieldUnit: () => {
				yieldsSeen += 1;
				// 6 face yields + filter-start yield + yields after source and levels 0..4
				// (13 total) means the next bounded slice is the final mip level 5.
				if (undoHarness !== null && !undoFired && yieldsSeen === 13) {
					undoFired = true;
					undoHarness.invalidate('undo');
				}
				return Promise.resolve();
			},
		});
		let undoError: string | null = null;
		try {
			await undoHarness.capture.request(planFor('undo-last-mip')).realize(new AbortController().signal);
		} catch (error) {
			undoError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		}
		await gpuDone(renderer);
		await waitForRetirement(undoHarness.capture);
		const undoStats = structuredClone(undoHarness.capture.stats());
		const undoCoordinator = undoHarness.coordinator.stats();
		await undoHarness.capture.dispose();
		const undoDisposed = undoHarness.capture.stats();
		undoHarness.coordinator.dispose();
		lifecycle.undoBeforeFinalMip = {
			yieldsSeen,
			error: undoError,
			local: undoStats,
			coordinator: undoCoordinator,
			disposedZero:
				undoDisposed.resources.totalTargets === 0 && undoDisposed.resources.totalBytes === 0,
		};

		// 4. Stale verify after the final mip (Undo arrives after last slice, before handover):
		// the complete staged target is dropped through retirement and never handed over.
		const staleLedger = createReflectionResourceLedger();
		const staleRetirement = createGpuRetirement(renderer);
		const staleFilter = createLocalPmremFilter(
			renderer,
			staleLedger,
			() => () => {},
			staleRetirement,
			{ sliced: true, lodsPerSlice: 1 },
		);
		let staleCurrent = true;
		const beforeFinalJob = staleFilter.beginFilter(sourceCube, {
			isCurrent: () => staleCurrent,
			reason: () => 'accepted-epoch-changed',
		});
		const beforeFinalSteps: string[] = [];
		while (beforeFinalJob.nextSlice < 6) {
			const step = beforeFinalJob.step();
			beforeFinalSteps.push(step.status);
		}
		staleCurrent = false;
		const beforeFinalStep = beforeFinalJob.step();
		const beforeFinalSlices = beforeFinalJob.nextSlice;
		await staleRetirement.settled();
		staleCurrent = true;
		const afterFinalJob = staleFilter.beginFilter(sourceCube, {
			isCurrent: () => staleCurrent,
			reason: () => 'accepted-epoch-changed',
		});
		const afterFinalSteps: string[] = [];
		let completeStep: { filtered: FilteredPmrem | null } = { filtered: null };
		for (;;) {
			const step = afterFinalJob.step();
			afterFinalSteps.push(step.status);
			if (step.status === 'complete') {
				completeStep = { filtered: step.filtered };
				break;
			}
			if (step.status === 'cancelled') break;
		}
		staleCurrent = false;
		const verifiedAfterFinal = afterFinalJob.verify();
		afterFinalJob.cancel('stale-before-install');
		if (completeStep.filtered !== null) staleFilter.drop(completeStep.filtered);
		await staleRetirement.settled();
		await staleFilter.dispose();
		lifecycle.undoLastMip = {
			beforeFinalSlice: {
				slicesSubmitted: beforeFinalSteps.length,
				nextSlice: beforeFinalSlices,
				status: beforeFinalStep.status,
				reason: beforeFinalStep.status === 'cancelled' ? beforeFinalStep.reason : null,
				handedOff: beforeFinalJob.handedOff,
			},
			afterFinalMip: {
				steps: afterFinalSteps.length,
				verified: verifiedAfterFinal,
				handedOff: afterFinalJob.handedOff,
				droppedAfterStaleVerify: completeStep.filtered !== null,
				installed: false,
			},
			ledger: staleLedger.stats(),
		};

		// 5. Device generation loss mid-filter cancels and drains without publication.
		let deviceFired = false;
		let deviceYields = 0;
		let deviceHarness: CaptureHarness | null = null;
		deviceHarness = createHarness(renderer, scene, root, {
			yieldUnit: () => {
				deviceYields += 1;
				if (deviceHarness !== null && !deviceFired && deviceYields === 9) {
					deviceFired = true;
					deviceHarness.invalidate('device');
				}
				return Promise.resolve();
			},
		});
		let deviceError: string | null = null;
		try {
			await deviceHarness.capture.request(planFor('device-loss')).realize(new AbortController().signal);
		} catch (error) {
			deviceError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		}
		await gpuDone(renderer);
		await waitForRetirement(deviceHarness.capture);
		const deviceStats = structuredClone(deviceHarness.capture.stats());
		const deviceCoordinator = deviceHarness.coordinator.stats();
		await deviceHarness.capture.dispose();
		const deviceDisposed = deviceHarness.capture.stats();
		deviceHarness.coordinator.dispose();
		lifecycle.deviceLoss = {
			yieldsSeen: deviceYields,
			error: deviceError,
			local: deviceStats,
			coordinator: deviceCoordinator,
			deviceGeneration: deviceCoordinator.deviceGeneration,
			disposedZero:
				deviceDisposed.resources.totalTargets === 0 && deviceDisposed.resources.totalBytes === 0,
		};

		// 6. Rapid reversal (Undo then Redo during a run) then recovery: only final accepted state installs.
		let reversalFired = false;
		let reversalYields = 0;
		let reversalHarness: CaptureHarness | null = null;
		reversalHarness = createHarness(renderer, scene, root, {
			yieldUnit: () => {
				reversalYields += 1;
				if (reversalHarness !== null && !reversalFired && reversalYields === 9) {
					reversalFired = true;
					reversalHarness.invalidate('undo');
					reversalHarness.invalidate('redo');
				}
				return Promise.resolve();
			},
		});
		let reversalError: string | null = null;
		try {
			await reversalHarness.capture
				.request(planFor('reversal-stale'))
				.realize(new AbortController().signal);
		} catch (error) {
			reversalError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		}
		await gpuDone(renderer);
		await waitForRetirement(reversalHarness.capture);
		const reversalStaleStats = structuredClone(reversalHarness.capture.stats());
		// Accepted final state is a fresh revision; the replacement run installs the
		// only product. This models an accepted Redo completing after cancelled Undo work.
		reversalHarness.invalidate('redo');
		const replacementProduct = await reversalHarness.capture
			.request(planFor('reversal-final'))
			.realize(new AbortController().signal);
		await gpuDone(renderer);
		const reversalFinalStats = structuredClone(reversalHarness.capture.stats());
		const reversalCoordinator = reversalHarness.coordinator.stats();
		const replacementKey = replacementProduct.local?.contentKey ?? null;
		replacementProduct.dispose();
		await reversalHarness.capture.dispose();
		const reversalDisposed = reversalHarness.capture.stats();
		reversalHarness.coordinator.dispose();
		lifecycle.rapidReversal = {
			staleError: reversalError,
			staleLocal: reversalStaleStats,
			finalProductKey: replacementKey,
			finalLocal: reversalFinalStats,
			coordinator: reversalCoordinator,
			disposedZero:
				reversalDisposed.resources.totalTargets === 0 &&
				reversalDisposed.resources.totalBytes === 0,
		};

		// 7. Concurrent producers: a held GPU group from another producer queues the
		//    production capture with no face drawn until the group releases; one group
		//    per Canvas throughout.
		const concurrentHarness = createHarness(renderer, scene, root, {
			yieldUnit: () => Promise.resolve(),
		});
		const probeToken = concurrentHarness.coordinator.open({
			project: 'i1',
			epoch: { project: 'i1', source: 1, assets: 1, acceptance: 1 },
			acceptedRevision: '1:1:1',
			dependencySignature: 'i1-scene-1',
			producer: 'qualification-probe',
			producerVersion: '1',
			purpose: 'presentation',
			deviceGeneration: 1,
		});
		let releaseGate: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			releaseGate = resolve;
		});
		let probeStarted = false;
		let probeEnded = false;
		const probePromise = concurrentHarness.coordinator.submit(probeToken, {
			kind: 'gpu',
			producer: 'qualification-probe',
			run: async () => {
				probeStarted = true;
				await gate;
				probeEnded = true;
				return 'probe-complete';
			},
		});
		await Promise.resolve();
		const concurrentStarted = performance.now();
		const capturePromise = concurrentHarness.capture
			.request(planFor('concurrent-producer'))
			.realize(new AbortController().signal);
		await new Promise<void>((resolve) => setTimeout(resolve, 40));
		const whileProbeHeld = {
			probeStarted,
			probeEnded,
			captureFaces: concurrentHarness.capture.stats().faces,
			coordinator: concurrentHarness.coordinator.stats(),
		};
		releaseGate();
		const [probeOutcome, concurrentProduct] = await Promise.all([probePromise, capturePromise]);
		await gpuDone(renderer);
		const concurrentElapsedMs = performance.now() - concurrentStarted;
		const concurrentStats = structuredClone(concurrentHarness.capture.stats());
		const concurrentCoordinator = concurrentHarness.coordinator.stats();
		const concurrentProductKey = concurrentProduct.local?.contentKey ?? null;
		concurrentProduct.dispose();
		await concurrentHarness.capture.dispose();
		const concurrentDisposed = concurrentHarness.capture.stats();
		concurrentHarness.coordinator.dispose();
		lifecycle.concurrentProducers = {
			whileProbeHeld,
			probeOutcome,
			probeStarted,
			probeEnded,
			productKey: concurrentProductKey,
			elapsedMs: round(concurrentElapsedMs, 3),
			local: concurrentStats,
			coordinator: concurrentCoordinator,
			disposedZero:
				concurrentDisposed.resources.totalTargets === 0 &&
				concurrentDisposed.resources.totalBytes === 0,
		};

		// Real scene-worker cancellation/replacement concurrency witness.
		report.sceneCancellation = await runSceneCancelWitness();

		// Executable four-family bounded worker boundary in a real browser Worker.
		report.boundedWorker = await runBoundedWorkerProbe();

		// Clean the direct source cube ledger after all filters/captures are done.
		await gpuDone(renderer);
		sourceCube.dispose();
		sourceResource.release();
		report.lifecycle = lifecycle;
		report.sourceLedger = sourceLedger.stats();

		report.ok = true;
		if (status !== null) status.textContent = 'qualification complete';
		return report;
	} catch (error) {
		report.ok = false;
		report.error = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
		if (status !== null) status.textContent = `qualification failed: ${String(error)}`;
		return report;
	} finally {
		try {
			renderer?.dispose();
		} catch {
			// Qualification teardown is best-effort; resource ledgers are recorded above.
		}
	}
}

/**
 * Fresh-browser cold sliced timing: the full qualification page warms r187's
 * PMREM shaders with the monolithic filter first, so this small mode runs the
 * sliced filter first on a fresh WebGPU device to measure true cold compile
 * and queue-wait cost without that warm-up bias.
 */
async function runIsolatedSlicedCold() {
	const status = document.getElementById('status');
	const report: Record<string, unknown> = {};
	let renderer: WebGPURenderer | null = null;
	try {
		const canvas = document.getElementById('gpu') as HTMLCanvasElement | null;
		if (canvas === null) throw new Error('GPU canvas missing');
		renderer = new WebGPURenderer({ canvas, antialias: false, alpha: false, forceWebGL: false });
		renderer.toneMapping = NoToneMapping;
		renderer.outputColorSpace = LinearSRGBColorSpace;
		await renderer.init();
		const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean };
		if (backend.isWebGPUBackend !== true) throw new Error('isolated sliced timing requires WebGPU');
		report.environment = { userAgent: navigator.userAgent, backend: 'webgpu' };
		if (status !== null) status.textContent = 'isolated cold sliced timing…';
		const { scene, root } = createSpecimen();
		const sourceCube = createCaptureCube();
		const sourceLedger = createReflectionResourceLedger();
		const sourceResource = sourceLedger.track(cubeBytes(FACE_SIZE), 'staging', 'i1 cold source cube');
		await captureLocalFaces({
			renderer,
			scene,
			plan: planFor('cold-source'),
			cube: sourceCube,
			signal: new AbortController().signal,
			expectedEpoch: 0,
			epoch: () => 0,
			captureRoots: () => [root],
			captureScope: () => null,
			ledger: sourceLedger,
			onFace: () => {},
			onCancelledFace: () => {},
			yieldUnit: () => Promise.resolve(),
		});
		await gpuDone(renderer);
		const ledger = createReflectionResourceLedger();
		const retirement = createGpuRetirement(renderer);
		const filter = createLocalPmremFilter(
			renderer,
			ledger,
			() => () => {},
			retirement,
			{ sliced: true, lodsPerSlice: 1 },
		);
		const slicedCapable = filter.slicedCapable();
		const cold = await runSliced(renderer, filter, sourceCube);
		const warm = await runSliced(renderer, filter, sourceCube);
		filter.release(cold.filtered);
		filter.release(warm.filtered);
		await filter.dispose();
		await gpuDone(renderer);
		sourceCube.dispose();
		sourceResource.release();
		report.slicedCapable = slicedCapable;
		report.timing = { cold: cold.timing, warm: warm.timing };
		report.ledger = ledger.stats();
		report.ok = true;
		if (status !== null) status.textContent = 'isolated cold sliced timing complete';
		return report;
	} catch (error) {
		report.ok = false;
		report.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		return report;
	} finally {
		try {
			renderer?.dispose();
		} catch {
			// Best-effort teardown.
		}
	}
}

type SceneCancelTimelineEvent = {
	seq: number;
	at: number;
	event: string;
	id: number;
	kind?: string | null;
	active?: boolean | number;
	activeCount?: number;
	cancelled?: boolean;
};
type SceneCancelStats = {
	kind: 'scene-cancel-stats';
	trigger: string;
	jobId: number | null;
	active: number;
	maxActive: number;
	started: number;
	settled: number;
	timeline: SceneCancelTimelineEvent[];
};
/** `kind` is the bounded family, or `cancel-ack` for the terminal cancelled reply. */
type SceneCancelReceived = { at: number; kind: string; id: number | null };
type SceneCancelPosted = { at: number; kind: string; id: number | null; message: BoundedWorkerRequest };

type ObservedSceneWorker = {
	worker: Worker;
	stats: SceneCancelStats[];
	received: SceneCancelReceived[];
	posted: SceneCancelPosted[];
	latest: () => SceneCancelStats | null;
};

function postedId(message: BoundedWorkerRequest): number | null {
	if (message.family === 'request-product') return message.token.id;
	if (message.family === 'cancel' && 'tokenId' in message) return message.tokenId;
	return null;
}

function createObservedSceneWorker(): ObservedSceneWorker {
	const worker = new Worker(new URL('./scene-cancel.worker.ts', import.meta.url), {
		type: 'module',
	});
	const stats: SceneCancelStats[] = [];
	const received: SceneCancelReceived[] = [];
	const posted: SceneCancelPosted[] = [];
	worker.addEventListener('message', (event: MessageEvent<unknown>) => {
		const data = event.data as {
			kind?: unknown;
			family?: unknown;
			tokenId?: unknown;
			cancelled?: unknown;
		} | null;
		if (data === null) return;
		if (data.kind === 'scene-cancel-stats') {
			stats.push(data as SceneCancelStats);
			return;
		}
		if (typeof data.family !== 'string') return;
		received.push({
			at: performance.now(),
			kind: data.family === 'product' && data.cancelled === true ? 'cancel-ack' : data.family,
			id: typeof data.tokenId === 'number' ? data.tokenId : null,
		});
	});
	// Instrumentation status messages share the port; the bounded client must
	// only see its own families (anything else is a protocol violation).
	let clientHandler: ((event: MessageEvent<unknown>) => void) | null = null;
	Object.defineProperty(worker, 'onmessage', {
		configurable: true,
		get: () => clientHandler,
		set: (handler: ((event: MessageEvent<unknown>) => void) | null) => {
			clientHandler = handler;
		},
	});
	worker.addEventListener('message', (event: MessageEvent<unknown>) => {
		if ((event.data as { kind?: unknown } | null)?.kind === 'scene-cancel-stats') return;
		clientHandler?.(event);
	});
	const original = worker.postMessage.bind(worker);
	(worker as unknown as {
		postMessage: (message: BoundedWorkerRequest, transfer?: Transferable[]) => void;
	}).postMessage = (message, transfer) => {
		posted.push({ at: performance.now(), kind: message.family, id: postedId(message), message });
		if (transfer === undefined) original(message);
		else original(message, transfer);
	};
	return { worker, stats, received, posted, latest: () => stats.at(-1) ?? null };
}

function sceneCancelQueries(count: number): Query[] {
	return Array.from({ length: count }, (_, index) => ({
		kind: 'nearest' as const,
		ray: {
			origin: [((index % 17) - 8) * 0.6, ((index % 5) - 2) * 0.3, 4 + (index % 3) * 0.1] as [
				number,
				number,
				number,
			],
			direction: [0, 0, -1] as [number, number, number],
			mip: 0 as const,
		},
	}));
}

function sceneCancelScene(): { root: Group; material: MeshStandardMaterial; geometries: BoxGeometry[] } {
	const root = new Group();
	const material = new MeshStandardMaterial({ color: 0xcccccc });
	const geometries: BoxGeometry[] = [];
	for (let index = 0; index < 12; index += 1) {
		const geometry = new BoxGeometry(1, 1, 1);
		geometries.push(geometry);
		const mesh = new Mesh(geometry, material);
		mesh.position.set((index % 4) * 1.4 - 2.1, Math.floor(index / 4) * 1.2 - 1.2, 0);
		mesh.uuid = `i1-scene-cancel-${index}`;
		mesh.updateMatrixWorld();
		root.add(mesh);
	}
	return { root, material, geometries };
}

async function waitSceneCancel(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
	const started = performance.now();
	while (!predicate()) {
		if (performance.now() - started > timeoutMs) {
			throw new Error(`scene cancellation witness timed out: ${label}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 4));
	}
}

function timelineHas(
	observer: ObservedSceneWorker,
	event: string,
	id: number,
	kind?: string,
): boolean {
	return observer.stats.some((snapshot) =>
		snapshot.timeline.some(
			(entry) =>
				entry.event === event &&
				entry.id === id &&
				(kind === undefined || entry.kind === kind),
		),
	);
}

/** A raw query product addressed like `template`, as an early-dispatch client would post it. */
function rawQueryProduct(template: RequestProduct, id: number, queries: Query[]): RequestProduct {
	const encoded = encodePackedPayload({ epoch: template.token.epoch, queries }, 8 << 20);
	return {
		...template,
		token: { ...template.token, id },
		input: encoded.schema,
		inputBuffers: encoded.buffers,
	};
}

async function runSceneCancelWitness() {
	const { root, material, geometries } = sceneCancelScene();
	const largeQueries = sceneCancelQueries(4096);
	const smallQueries = sceneCancelQueries(128);

	// Baseline: a dispatch that posts cancellation and replacement immediately
	// (an early-release client) lets the worker execute the replacement while
	// the cancelled async job is still settling.
	const baselineWorker = createObservedSceneWorker();
	const baselineClient = createWorldOpticalQueries(
		() => [root],
		() => false,
		() => null,
		undefined,
		() => baselineWorker.worker,
	);
	let baseline: Record<string, unknown>;
	try {
		const installed = await baselineClient.accept();
		if (installed.status !== 'installed') throw new Error('scene-cancel baseline install failed');
		// One production query supplies the exact realm/snapshot/token identity.
		await baselineClient.query(smallQueries.slice(0, 1));
		const template = baselineWorker.posted.find((entry) => entry.message.family === 'request-product')
			?.message as RequestProduct | undefined;
		if (template === undefined) throw new Error('scene-cancel baseline template missing');
		const post = (message: BoundedWorkerRequest, transfer: Transferable[] = []) =>
			baselineWorker.worker.postMessage(message, transfer);
		const first = rawQueryProduct(template, 900001, largeQueries);
		post(first, [...(first.inputBuffers ?? [])]);
		await waitSceneCancel(() => timelineHas(baselineWorker, 'start', 900001, 'v1-query'), 'baseline start');
		post({ family: 'cancel', realm: template.realm, tokenId: 900001 });
		const replacement = rawQueryProduct(template, 900002, smallQueries);
		post(replacement, [...(replacement.inputBuffers ?? [])]);
		await waitSceneCancel(
			() =>
				timelineHas(baselineWorker, 'start', 900002, 'v1-query') &&
				timelineHas(baselineWorker, 'settled', 900001) &&
				timelineHas(baselineWorker, 'settled', 900002),
			'baseline settle',
		);
		const latest = baselineWorker.latest();
		const timeline = latest?.timeline ?? [];
		const cancelAck900001 = baselineWorker.received.find(
			(entry) => entry.kind === 'cancel-ack' && entry.id === 900001,
		);
		const postedReplacement = baselineWorker.posted.find(
			(entry) => entry.kind === 'request-product' && entry.id === 900002,
		);
		const startB = timeline.find((entry) => entry.event === 'start' && entry.id === 900002);
		const settledA = timeline.find((entry) => entry.event === 'settled' && entry.id === 900001);
		baseline = {
			kind: 'baseline-early-dispatch',
			maxActive: latest?.maxActive ?? 0,
			started: latest?.started ?? 0,
			settled: latest?.settled ?? 0,
			overlap: startB !== undefined && settledA !== undefined && startB.seq < settledA.seq,
			replacementPostedBeforeCancelAck:
				postedReplacement !== undefined &&
				cancelAck900001 !== undefined &&
				postedReplacement.at < cancelAck900001.at,
			timeline,
		};
	} finally {
		baselineClient.dispose();
		baselineWorker.worker.terminate();
	}

	// Fixed: the production client and coordinator keep the admitted worker
	// slot until the worker's terminal reply proves the cancelled job settled.
	const fixedWorker = createObservedSceneWorker();
	const coordinator = createOpticalCoordinator({ workerPoolLimit: 1 });
	coordinator.setDeviceGeneration(1);
	const fixedClient = createWorldOpticalQueries(
		() => [root],
		() => false,
		() => null,
		coordinator,
		() => fixedWorker.worker,
	);
	let fixed: Record<string, unknown>;
	try {
		const installed = await fixedClient.accept();
		if (installed.status !== 'installed') throw new Error('scene-cancel fixed install failed');
		const isQueryStart = (entry: SceneCancelTimelineEvent) => entry.event === 'start' && entry.kind === 'v1-query';
		const cancelFirst = new AbortController();
		const first = fixedClient.query(largeQueries, cancelFirst.signal);
		await waitSceneCancel(
			() => fixedWorker.stats.some((snapshot) => snapshot.timeline.some(isQueryStart)),
			'fixed first start',
		);
		const firstId = fixedWorker.latest()?.timeline.find(isQueryStart)?.id ?? -1;
		cancelFirst.abort('scene-cancel-witness');
		const second = fixedClient.query(smallQueries);
		await waitSceneCancel(
			() =>
				timelineHas(fixedWorker, 'settled', firstId) &&
				fixedWorker.stats.some((snapshot) =>
					snapshot.timeline.some((entry) => isQueryStart(entry) && entry.id !== firstId),
				),
			'fixed replacement',
		);
		const [firstResults, secondResults] = await Promise.all([first, second]);
		await waitSceneCancel(
			() =>
				fixedWorker.latest()?.active === 0 &&
				fixedWorker.stats.some((snapshot) =>
					snapshot.timeline.some((entry) => entry.event === 'settled' && entry.id !== firstId),
				),
			'fixed idle',
		);
		const latest = fixedWorker.latest();
		const timeline = latest?.timeline ?? [];
		const replacementStart = timeline.find((entry) => isQueryStart(entry) && entry.id !== firstId);
		const replacementId = replacementStart?.id ?? -1;
		const ackFirst = timeline.find((entry) => entry.event === 'cancel-ack' && entry.id === firstId);
		const settledFirst = timeline.find((entry) => entry.event === 'settled' && entry.id === firstId);
		const cancelFirstEvent = timeline.find((entry) => entry.event === 'cancel' && entry.id === firstId);
		const cancelAckReceived = fixedWorker.received.find(
			(entry) => entry.kind === 'cancel-ack' && entry.id === firstId,
		);
		const postedReplacement = fixedWorker.posted.find(
			(entry) => entry.kind === 'request-product' && entry.id === replacementId,
		);
		const postedCancel = fixedWorker.posted.find(
			(entry) => entry.kind === 'cancel' && entry.id === firstId,
		);
		fixed = {
			kind: 'production-client',
			maxActive: latest?.maxActive ?? 0,
			started: latest?.started ?? 0,
			settled: latest?.settled ?? 0,
			firstId,
			replacementId,
			firstResultStatus: firstResults[0]?.status ?? null,
			secondResultStatus: secondResults[0]?.status ?? null,
			cancelledBeforeSettled:
				cancelFirstEvent !== undefined && settledFirst !== undefined && cancelFirstEvent.seq < settledFirst.seq,
			settledBeforeCancelAck:
				settledFirst !== undefined && ackFirst !== undefined && settledFirst.seq < ackFirst.seq,
			replacementAfterCancelAck:
				replacementStart !== undefined &&
				ackFirst !== undefined &&
				replacementStart.seq > ackFirst.seq,
			replacementPostedAfterCancelAckReceived:
				postedReplacement !== undefined &&
				cancelAckReceived !== undefined &&
				postedReplacement.at >= cancelAckReceived.at,
			cancelPostedBeforeReplacement:
				postedCancel !== undefined &&
				postedReplacement !== undefined &&
				postedCancel.at <= postedReplacement.at,
			timeline,
			coordinator: coordinator.stats(),
			client: fixedClient.stats(),
		};
	} finally {
		fixedClient.dispose();
		coordinator.dispose();
		fixedWorker.worker.terminate();
		for (const geometry of geometries) geometry.dispose();
		material.dispose();
	}
	return { baseline, fixed };
}

async function runBoundedWorkerProbe() {
	const worker = new Worker(new URL('./bounded-host.worker.ts', import.meta.url), { type: 'module' });
	const client = createBoundedWorkerClient({
		createWorker: () => worker as unknown as BoundedWorkerLike,
		deviceGeneration: () => 1,
	});
	try {
		const epoch = { project: 'i1-probe', source: 1, assets: 1, acceptance: 1 } as const;
		const geometry = new ArrayBuffer(16);
		new Uint8Array(geometry).set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
		const ack = await client.installSnapshot({
			family: 'install-snapshot',
			requestId: 1,
			epoch,
			acceptedRevision: 'probe-rev-1',
			dependencySignature: 'probe-dep',
			snapshotId: 'probe-snapshot',
			manifest: {
				version: 'v1',
				hash: 'probe-manifest',
				geometryHash: 'probe-geometry',
				coverageHash: 'probe-coverage',
				textureHash: 'probe-texture',
				byteLength: 16,
			},
			changed: [{ name: 'geometry', bytes: geometry, byteLength: 16 }],
			released: [],
		});
		if (!ack.ok) throw new Error('bounded snapshot ack failed: ' + String(ack.reason));
		const token = {
			id: 1,
			project: epoch.project,
			epoch,
			acceptedRevision: 'probe-rev-1',
			dependencySignature: 'probe-dep',
			producer: 'i1-bounded-probe',
			producerVersion: '1',
			purpose: 'coarse' as const,
			deviceGeneration: 1,
		};
		const recipe = {
			name: 'probe',
			version: 'v1',
			sourceMask: ['sky'],
			pathMask: ['direct'],
			pageRange: [0, 1] as readonly [number, number],
			resolution: 32,
			seedRange: [0, 16] as readonly [number, number],
		};
		let header = false;
		let page = false;
		let pageBytes: number[] = [];
		const handles: BoundedHandle[] = [];
		await client.requestProduct(
			{ family: 'request-product', token, snapshotId: 'probe-snapshot', recipe },
			{
				onHeader: (value) => {
					header = true;
					handles.push(value.lease);
				},
				onPage: (value) => {
					page = true;
					handles.push(value.lease);
					pageBytes = Array.from(new Uint8Array(value.bytes));
				},
			},
		).promise;
		const liveAfterProduct = client.stats().liveHandles;
		client.release(handles, token.id);
		const liveAfterRelease = client.stats().liveHandles;

		let delayedPages = 0;
		const delayed = client.requestProduct(
			{
				family: 'request-product',
				token: { ...token, id: 2 },
				snapshotId: 'probe-snapshot',
				recipe: { ...recipe, name: 'delayed', pageRange: [0, 2] },
			},
			{ onPage: () => delayedPages += 1 },
		);
		setTimeout(() => delayed.cancel(), 10);
		let delayedError: string | null = null;
		try {
			await delayed.promise;
		} catch (error) {
			delayedError = error instanceof Error ? error.message : String(error);
		}
		await new Promise((resolve) => setTimeout(resolve, 120));
		return {
			ack: { ok: ack.ok, realm: ack.realm, deviceGeneration: ack.deviceGeneration },
			header,
			page,
			pageBytes,
			liveAfterProduct,
			liveAfterRelease,
			delayedPages,
			delayedError,
			stats: client.stats(),
		};
	} finally {
		client.dispose();
		worker.terminate();
	}
}

const target = window as unknown as Window & {
	__i1Qualification?: { result: Promise<Record<string, unknown>> };
};
const mode = new URLSearchParams(location.search).get('mode');
target.__i1Qualification = {
	result: mode === 'cold-sliced' ? runIsolatedSlicedCold() : runQualification(),
};
