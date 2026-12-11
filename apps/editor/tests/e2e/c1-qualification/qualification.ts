import {
	ACESFilmicToneMapping,
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	Color,
	CylinderGeometry,
	DirectionalLight,
	HemisphereLight,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	OrthographicCamera,
	PerspectiveCamera,
	PlaneGeometry,
	SRGBColorSpace,
	Scene,
	WebGPURenderer,
} from 'three/webgpu';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	wallCubicChain,
	type LayoutDocumentFields,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import {
	compileWallFirstLayoutGeometry,
	deriveChainSpans,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	applySolidWoodOverrides,
	bakeSolidWoodMipChain,
	DEFAULT_SOLID_WOOD_RECIPE,
	deriveSolidWoodVariation,
	evaluateSolidWoodPoint,
	resolveMaterialFrame,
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
import { buildSolidWoodMaterialPlan } from '$lib/render/materials/solid-wood-plan';
import { compareVertexLayouts } from '$lib/render/materials/query-vertex-layout';
import { createMaterialStore } from '$lib/render/resources/material-store';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { applySolidWoodChannelNodes, applySolidWoodNodes } from '$lib/render/resources/solid-wood-tsl';

const WIDTH = 800;
const HEIGHT = 520;
const PATCH_SIZE = 96;

function captureCanvasBase64(renderer: WebGPURenderer): string {
	const dataUrl = renderer.domElement.toDataURL('image/png');
	return dataUrl.slice('data:image/png;base64,'.length);
}

function pixelsToBase64Png(pixels: Float32Array, w: number, h: number): string {
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext('2d')!;
	const img = ctx.createImageData(w, h);
	for (let i = 0; i < w * h; i += 1) {
		img.data[i * 4] = Math.max(0, Math.min(255, Math.round(pixels[i * 3]! * 255)));
		img.data[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(pixels[i * 3 + 1]! * 255)));
		img.data[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(pixels[i * 3 + 2]! * 255)));
		img.data[i * 4 + 3] = 255;
	}
	ctx.putImageData(img, 0, 0);
	return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
}

function readCanvasRgbNormalized(canvas: HTMLCanvasElement, w: number, h: number): Float32Array {
	const off = document.createElement('canvas');
	off.width = w;
	off.height = h;
	const ctx = off.getContext('2d')!;
	ctx.drawImage(canvas, 0, 0, w, h);
	const data = ctx.getImageData(0, 0, w, h).data;
	const out = new Float32Array(w * h * 3);
	for (let i = 0; i < w * h; i += 1) {
		out[i * 3] = data[i * 4]! / 255;
		out[i * 3 + 1] = data[i * 4 + 1]! / 255;
		out[i * 3 + 2] = data[i * 4 + 2]! / 255;
	}
	return out;
}

function buildWallBufferGeometry(
	mesh: {
		readonly positions: Float32Array;
		readonly normals: Float32Array;
		readonly uvs: Float32Array;
		readonly indices: Uint32Array;
	},
): BufferGeometry {
	const geo = new BufferGeometry();
	geo.setAttribute('position', new BufferAttribute(new Float32Array(mesh.positions), 3));
	geo.setAttribute('normal', new BufferAttribute(new Float32Array(mesh.normals), 3));
	geo.setAttribute('uv', new BufferAttribute(new Float32Array(mesh.uvs), 2));
	geo.setIndex(Array.from(mesh.indices));
	geo.computeBoundingBox();
	return geo;
}

async function measureLinearPatchParity(
	renderer: WebGPURenderer,
	recipe: SolidWoodRecipe,
	memberKey: string,
	bevelShape: SolidWoodBevelShape | undefined,
	zPlane: number,
	channels: readonly ('unlit-color' | 'roughness' | 'normal')[],
	withBake = false,
): Promise<Record<string, Record<string, number>>> {
	renderer.setSize(PATCH_SIZE, PATCH_SIZE);
	renderer.toneMapping = NoToneMapping;
	renderer.outputColorSpace = LinearSRGBColorSpace;
	const ortho = new OrthographicCamera(-0.2, 0.2, 0.2, -0.2, 0.1, 10);
	ortho.position.set(0, 0, 1);
	ortho.lookAt(0, 0, 0);

	const plan = buildSolidWoodMaterialPlan({
		recipe,
		memberKey,
		...(bevelShape === undefined ? {} : { bevelShape }),
	});
	const frame = resolveMaterialFrame(recipe.stockFrame, undefined);
	const variation = deriveSolidWoodVariation(recipe, memberKey);
	const baked = withBake
		? bakeSolidWoodMipChain({
				sourceHash: memberKey,
				assignedFrameKey: 'default',
				recipe,
				frame,
				memberKey,
				baseSize: PATCH_SIZE,
				origin: [-0.2, 0.2, zPlane],
				uAxisMeters: [0.4, 0, 0],
				vAxisMeters: [0, -0.4, 0],
				normal: [0, 0, 1],
			})
		: null;

	const patchGeo = new PlaneGeometry(0.4, 0.4, 1, 1);
	if (zPlane !== 0) patchGeo.translate(0, 0, zPlane);

	const out: Record<string, Record<string, number>> = {};
	for (const channel of channels) {
		const mat = new MeshBasicNodeMaterial();
		applySolidWoodChannelNodes(mat, plan, channel);
		const scene = new Scene();
		scene.add(new Mesh(patchGeo, mat));
		await renderer.render(scene, ortho);
		const gpu = readCanvasRgbNormalized(renderer.domElement, PATCH_SIZE, PATCH_SIZE);
		mat.dispose();

		let sumSqGpu = 0;
		let maxGpu = 0;
		let sumSqBake = 0;
		let maxBake = 0;
		const d = 0.4 / PATCH_SIZE;
		let count = 0;
		for (let py = 2; py < PATCH_SIZE - 2; py += 2) {
			for (let px = 2; px < PATCH_SIZE - 2; px += 2) {
				const x = -0.2 + (px + 0.5) * d;
				const y = 0.2 - (py + 0.5) * d;
				const cpu = evaluateSolidWoodPoint({
					recipe,
					frame,
					variation,
					position: [x, y, zPlane],
					normal: [0, 0, 1],
					dPdx: [d, 0, 0],
					dPdy: [0, -d, 0],
					...(bevelShape === undefined ? {} : { bevelShape, localPosition: [x, y, zPlane] }),
				});
				const idx = (py * PATCH_SIZE + px) * 3;
				const cpuVal =
					channel === 'unlit-color'
						? cpu.colorLinear
						: channel === 'roughness'
							? [cpu.roughness, cpu.roughness, cpu.roughness]
							: [cpu.normal[0] * 0.5 + 0.5, cpu.normal[1] * 0.5 + 0.5, cpu.normal[2] * 0.5 + 0.5];
				const gpuVal = [gpu[idx]!, gpu[idx + 1]!, gpu[idx + 2]!];
				for (let c = 0; c < 3; c += 1) {
					const err = Math.abs(cpuVal[c]! - gpuVal[c]!);
					sumSqGpu += err * err;
					if (err > maxGpu) maxGpu = err;
				}
				if (baked !== null && channel === 'unlit-color') {
					const bIdx = (py * PATCH_SIZE + px) * 4;
					const bColor = baked.levels[0]!.colorRoughness;
					for (let c = 0; c < 3; c += 1) {
						const err = Math.abs(cpuVal[c]! - bColor[bIdx + c]!);
						sumSqBake += err * err;
						if (err > maxBake) maxBake = err;
					}
				}
				count += 3;
			}
		}
		out[channel] = {
			rmseCpuVsGpu: Math.sqrt(sumSqGpu / count),
			maxCpuVsGpu: maxGpu,
			...(baked !== null && channel === 'unlit-color'
				? { rmseCpuVsBaked: Math.sqrt(sumSqBake / count), maxCpuVsBaked: maxBake }
				: {}),
		};
	}
	patchGeo.dispose();
	return out;
}

async function run(): Promise<Record<string, unknown>> {
	const t0 = performance.now();
	const params = new URLSearchParams(window.location.search);
	const requestedBackend = params.get('backend') === 'webgl2' ? 'webgl2' : 'webgpu';

	const renderer = new WebGPURenderer({
		antialias: true,
		forceWebGL: requestedBackend === 'webgl2',
	});
	renderer.setSize(WIDTH, HEIGHT);
	renderer.setPixelRatio(1);
	document.body.appendChild(renderer.domElement);
	await renderer.init();

	const actualBackend = (renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend ? 'webgl2' : 'webgpu';
	const store = createMaterialStore();
	const frames: Record<string, string> = {};

	const walnutRecipe: SolidWoodRecipe = {
		...DEFAULT_SOLID_WOOD_RECIPE,
		ringSpacingMeters: 0.011,
		latewoodFraction: 0.32,
		distortion: {
			...DEFAULT_SOLID_WOOD_RECIPE.distortion,
			bevelRadiusMeters: 0.008,
		},
	};

	// 1. Linear CPU vs GPU vs Baked parity suites
	// 1a. Standard patch
	const parityCases = await measureLinearPatchParity(
		renderer,
		walnutRecipe,
		'parity-patch',
		undefined,
		0,
		['unlit-color', 'roughness', 'normal'],
		true,
	);

	// 1b. Nonorthogonal sheared circumferential frame
	const nonOrthoRecipe: SolidWoodRecipe = {
		...walnutRecipe,
		stockFrame: {
			originMeters: [0.02, -0.01, 0.03],
			radial: [0.9, 0.35, 0.1],
			tangential: [0.15, 0.85, -0.2],
			fibre: [-0.25, 0.4, 0.88],
		},
		tangentField: { ...walnutRecipe.tangentField, mode: 'circumferential' },
	};
	const nonOrthoParity = await measureLinearPatchParity(
		renderer,
		nonOrthoRecipe,
		'parity-nonortho',
		undefined,
		0,
		['unlit-color', 'normal'],
	);

	// 1c. F5 beveled front face linear normal parity
	const bevelParityRecipe: SolidWoodRecipe = {
		...walnutRecipe,
		distortion: { ...walnutRecipe.distortion, bevelRadiusMeters: 0.025, grainNormalStrength: 0 },
	};
	const bevelFaceParity = await measureLinearPatchParity(
		renderer,
		bevelParityRecipe,
		'parity-bevel',
		{ kind: 'box', halfExtents: [0.2, 0.2, 0.2] },
		0.2,
		['normal'],
	);

	// 1d. F2 override linear parity
	const overrideRecipe = applySolidWoodOverrides(walnutRecipe, {
		colorLinear: [0.045, 0.102, 0.156],
		roughnessScalar: 0.18,
	});
	const overrideParity = await measureLinearPatchParity(
		renderer,
		overrideRecipe,
		'parity-override',
		undefined,
		0,
		['unlit-color', 'roughness'],
	);

	// Restore main beauty viewport & studio lighting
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
		const cam = new PerspectiveCamera(36, WIDTH / HEIGHT, 0.05, 30);
		return { scene, cam };
	};

	// 2. Three-plane cuts + bevel specimen
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0.68, 0.56, 0.72);
		cam.lookAt(0, 0.04, 0);
		const plan = buildSolidWoodMaterialPlan({
			recipe: walnutRecipe,
			materialFrame: {
				mode: 'rigid-local',
				originMeters: [0, 0, 0],
				rotation: [0, 0, 0],
				sharedStockId: 'cuts-block',
			},
			bevelShape: { kind: 'box', halfExtents: [0.18, 0.12, 0.14] },
		});
		const desc: StandardMaterialDescriptor = {
			kind: 'standard',
			color: '#ffffff',
			roughness: 0.5,
			metalness: 0,
			solidWood: plan,
		};
		const lease = store.acquire(desc);
		const blockGeo = new BoxGeometry(0.36, 0.24, 0.28);
		const block = new Mesh(blockGeo, lease.material);
		const stepGeo = new BoxGeometry(0.18, 0.14, 0.18);
		const step = new Mesh(stepGeo, lease.material);
		step.position.set(0.12, 0.08, 0.08);
		scene.add(block, step);
		await renderer.render(scene, cam);
		frames['cuts-and-bevel'] = captureCanvasBase64(renderer);
		blockGeo.dispose();
		stepGeo.dispose();
		lease.release();
	}

	// 3. Shared stock seam continuity vs per-member variation
	const sharedSeamMaxDiff: number[] = [];
	const perMemberSeamDiff: number[] = [];
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 0.55, 0.78);
		cam.lookAt(0, 0, 0);
		const perMemberRecipe: SolidWoodRecipe = {
			...walnutRecipe,
			variation: { perMember: true, phaseJitter: 0.42, colorJitter: 0.12, roughnessJitter: 0.06 },
		};
		const sharedPlanA = buildSolidWoodMaterialPlan({
			recipe: perMemberRecipe,
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'bench-top' },
			memberKey: 'shared-a',
		});
		const sharedPlanB = buildSolidWoodMaterialPlan({
			recipe: perMemberRecipe,
			materialFrame: { mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'bench-top' },
			memberKey: 'shared-b',
		});
		const indPlanA = buildSolidWoodMaterialPlan({ recipe: perMemberRecipe, memberKey: 'member-alpha' });
		const indPlanB = buildSolidWoodMaterialPlan({ recipe: perMemberRecipe, memberKey: 'member-beta' });

		const geo = new BoxGeometry(0.24, 0.04, 0.16);
		const leases = [
			store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: sharedPlanA }),
			store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: sharedPlanB }),
			store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: indPlanA }),
			store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: indPlanB }),
		] as const;

		const meshes = [
			new Mesh(geo, leases[0].material),
			new Mesh(geo, leases[1].material),
			new Mesh(geo, leases[2].material),
			new Mesh(geo, leases[3].material),
		] as const;
		meshes[0].position.set(-0.125, 0.06, -0.1);
		meshes[1].position.set(0.125, 0.06, -0.1);
		meshes[2].position.set(-0.125, 0.06, 0.1);
		meshes[3].position.set(0.125, 0.06, 0.1);
		scene.add(...meshes);
		await renderer.render(scene, cam);
		frames['stock-and-variation'] = captureCanvasBase64(renderer);

		const fShared = resolveMaterialFrame(perMemberRecipe.stockFrame, {
			mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0, 0], sharedStockId: 'bench-top',
		});
		const vSharedA = deriveSolidWoodVariation(perMemberRecipe, 'bench-top');
		const vSharedB = deriveSolidWoodVariation(perMemberRecipe, 'bench-top');
		const vIndA = deriveSolidWoodVariation(perMemberRecipe, 'member-alpha');
		const vIndB = deriveSolidWoodVariation(perMemberRecipe, 'member-beta');
		for (let i = 0; i < 16; i += 1) {
			const z = -0.07 + i * 0.009;
			const sL = evaluateSolidWoodPoint({ recipe: perMemberRecipe, frame: fShared, variation: vSharedA, position: [-0.0004, 0.02, z], normal: [0, 1, 0], dPdx: [0.001, 0, 0], dPdy: [0, 0, 0.001] });
			const sR = evaluateSolidWoodPoint({ recipe: perMemberRecipe, frame: fShared, variation: vSharedB, position: [0.0004, 0.02, z], normal: [0, 1, 0], dPdx: [0.001, 0, 0], dPdy: [0, 0, 0.001] });
			sharedSeamMaxDiff.push(Math.abs(sL.phase - sR.phase));
			const iL = evaluateSolidWoodPoint({ recipe: perMemberRecipe, frame: fShared, variation: vIndA, position: [-0.0004, 0.02, z], normal: [0, 1, 0], dPdx: [0.001, 0, 0], dPdy: [0, 0, 0.001] });
			const iR = evaluateSolidWoodPoint({ recipe: perMemberRecipe, frame: fShared, variation: vIndB, position: [0.0004, 0.02, z], normal: [0, 1, 0], dPdx: [0.001, 0, 0], dPdy: [0, 0, 0.001] });
			perMemberSeamDiff.push(Math.abs(iL.phase - iR.phase));
		}
		geo.dispose();
		for (const l of leases) l.release();
	}

	// 4. Transforms (rotated, mirrored parity -1, non-uniform scale), absent-UV & polar end-grain
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 0.55, 0.95);
		cam.lookAt(0, 0, 0);
		const planStd = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, memberKey: 'tr-rot' });
		const planMirror = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, memberKey: 'tr-mir', transformParity: -1 });
		const planScaled = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, memberKey: 'tr-scale', metricScale: [1.8, 0.7, 1.0] });
		const leaseStd = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: planStd });
		const leaseMir = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: planMirror });
		const leaseSca = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: planScaled });

		const boxGeo = new BoxGeometry(0.18, 0.08, 0.18);
		const cylGeo = new CylinderGeometry(0.09, 0.09, 0.22, 36, 1);
		cylGeo.deleteAttribute('uv');

		const mRot = new Mesh(boxGeo, leaseStd.material);
		mRot.position.set(-0.34, 0, 0);
		mRot.rotation.set(0, 0.62, 0);
		const mMir = new Mesh(boxGeo, leaseMir.material);
		mMir.position.set(-0.11, 0, 0);
		mMir.scale.set(-1, 1, 1);
		const mSca = new Mesh(boxGeo, leaseSca.material);
		mSca.position.set(0.12, 0, 0);
		mSca.scale.set(1.3, 0.7, 1.0);
		const mCyl = new Mesh(cylGeo, leaseStd.material);
		mCyl.position.set(0.36, 0, 0);
		scene.add(mRot, mMir, mSca, mCyl);
		await renderer.render(scene, cam);
		frames['transforms-and-poles'] = captureCanvasBase64(renderer);
		boxGeo.dispose();
		cylGeo.dispose();
		leaseStd.release();
		leaseMir.release();
		leaseSca.release();
	}

	// 5. F1 · Real S1 constructions specimen (45-deg Wall, Curved arc Wall, Extruded Form, Edited Form)
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 1.15, 2.55);
		cam.lookAt(0, 0.15, 0);

		const straightLayout: LayoutDocumentFields = createEmptyWallFirstLayoutDocument();
		straightLayout.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
		straightLayout.junctions = [
			{ id: 's-a', point: [0, 0] },
			{ id: 's-b', point: [0.55, 0.55] },
		];
		straightLayout.walls = [
			{
				id: 'wall-rot',
				levelId: 'floor',
				startJunctionId: 's-a',
				endJunctionId: 's-b',
				thickness: 0.12,
				height: 0.5,
				top: { kind: 'level' },
				centerline: { kind: 'line' },
			} as LayoutWall,
		];
		const straightGeom = compileWallFirstLayoutGeometry(straightLayout).geometry;
		const straightChart = layoutWallChart(straightGeom, 'wall-rot');
		if ('kind' in straightChart) throw new Error(straightChart.message);
		const straightGeo = buildWallBufferGeometry(straightChart.mesh);
		const straightCtx = solidWoodContextFromLayoutSurface({
			geometry: straightGeom,
			surface: { kind: 'wall-side', wallId: 'wall-rot', side: 'left' },
			materialFrame: { mode: 'construction-axis', axis: 'chainage' },
		});
		const straightPlan = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, ...straightCtx });
		const straightLease = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: straightPlan });
		const straightMesh = new Mesh(straightGeo, straightLease.material);
		straightMesh.position.set(-1.15, -0.1, -0.2);

		const curvedLayout: LayoutDocumentFields = createEmptyWallFirstLayoutDocument();
		curvedLayout.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
		curvedLayout.junctions = [
			{ id: 'c-a', point: [0, 0] },
			{ id: 'c-b', point: [0.9, 0] },
		];
		const knot: LayoutVec2 = [0.45, 0.36];
		curvedLayout.walls = [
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
		const curvedGeom = compileWallFirstLayoutGeometry(curvedLayout).geometry;
		const curvedChart = layoutWallChart(curvedGeom, 'wall-arc');
		if ('kind' in curvedChart) throw new Error(curvedChart.message);
		const curvedGeo = buildWallBufferGeometry(curvedChart.mesh);
		const curvedCtx = solidWoodContextFromLayoutSurface({
			geometry: curvedGeom,
			surface: { kind: 'wall-side', wallId: 'wall-arc', side: 'left' },
			materialFrame: { mode: 'construction-axis', axis: 'chainage' },
		});
		const curvedPlan = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, ...curvedCtx });
		const curvedLease = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: curvedPlan });
		const curvedMesh = new Mesh(curvedGeo, curvedLease.material);
		curvedMesh.position.set(-0.55, -0.1, 0.15);

		const formSourceBase = {
			generator: {
				kind: 'extrude' as const,
				plane: 'plan' as const,
				extent: 0.32,
				outline: [
					{ key: 1, u: -0.16, v: -0.1, smooth: false },
					{ key: 2, u: 0.16, v: -0.1, smooth: false },
					{ key: 3, u: 0.16, v: 0.1, smooth: false },
					{ key: 4, u: -0.16, v: 0.1, smooth: false },
				],
				holes: [],
			},
			scale: [1, 1, 1] as const,
			nextKey: 5,
		};
		const formMeshA = evaluateFormMesh(formSourceBase)!;
		const formGeoA = buildFormGeometry(formMeshA, 'plan');
		const formCtxA = solidWoodContextFromFormMesh({
			entityId: 'form-a',
			materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
			mesh: formMeshA,
			frame: { plane: 'plan', extent: 0.32, scale: [1, 1, 1] },
		});
		const formPlanA = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, ...formCtxA });
		const formLeaseA = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: formPlanA });
		const meshFormA = new Mesh(formGeoA, formLeaseA.material);
		meshFormA.position.set(0.32, -0.05, 0);

		const formSourceEdited = {
			...formSourceBase,
			generator: { ...formSourceBase.generator, extent: 0.58 },
			scale: [1.3, 1.0, 0.85] as const,
		};
		const formMeshB = evaluateFormMesh(formSourceEdited)!;
		const formGeoB = buildFormGeometry(formMeshB, 'plan');
		const formCtxB = solidWoodContextFromFormMesh({
			entityId: 'form-b',
			materialFrame: { mode: 'construction-axis', axis: 'extrusion' },
			mesh: formMeshB,
			frame: { plane: 'plan', extent: 0.58, scale: [1.3, 1.0, 0.85] },
		});
		const formPlanB = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, ...formCtxB });
		const formLeaseB = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: formPlanB });
		const meshFormB = new Mesh(formGeoB, formLeaseB.material);
		meshFormB.position.set(0.82, -0.1, 0);

		scene.add(straightMesh, curvedMesh, meshFormA, meshFormB);
		await renderer.render(scene, cam);
		frames['s1-constructions'] = captureCanvasBase64(renderer);
		straightGeo.dispose();
		curvedGeo.dispose();
		formGeoA.dispose();
		formGeoB.dispose();
		straightLease.release();
		curvedLease.release();
		formLeaseA.release();
		formLeaseB.release();
	}

	// 6. F2 · Finish overrides specimen
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 0.42, 0.92);
		cam.lookAt(0, 0, 0);
		const geo = new BoxGeometry(0.18, 0.24, 0.14);
		const variants: SolidWoodRecipe[] = [
			walnutRecipe,
			applySolidWoodOverrides(walnutRecipe, { colorLinear: [0.045, 0.102, 0.156] }),
			applySolidWoodOverrides(walnutRecipe, { colorLinear: [0.56, 0.20, 0.032] }),
			applySolidWoodOverrides(walnutRecipe, { roughnessScalar: 0.15 }),
		];
		const leases = variants.map((r, i) =>
			store.acquire({
				kind: 'standard',
				color: '#fff',
				roughness: 0.5,
				metalness: 0,
				solidWood: buildSolidWoodMaterialPlan({
					recipe: r,
					memberKey: `ov-${i}`,
					bevelShape: { kind: 'box', halfExtents: [0.09, 0.12, 0.07] },
				}),
			}),
		);
		leases.forEach((lease, i) => {
			const m = new Mesh(geo, lease.material);
			m.position.set(-0.36 + i * 0.24, 0, 0);
			m.rotation.set(0, 0.25, 0);
			scene.add(m);
		});
		await renderer.render(scene, cam);
		frames['overrides'] = captureCanvasBase64(renderer);
		geo.dispose();
		for (const l of leases) l.release();
	}

	// 7. F5 · Metric bevel comparison (0mm, 10mm, 24mm) + zero-silhouette & interior edge shading check
	let bevelSilhouetteDiff = -1;
	let bevelEdgeShadingRmse = 0;
	{
		const { scene, cam } = makeLitScene();
		cam.position.set(0, 0.45, 0.95);
		cam.lookAt(0, 0, 0);
		const geo = new BoxGeometry(0.24, 0.24, 0.24);
		const radii = [0, 0.01, 0.024] as const;
		const leases = radii.map((radius, idx) =>
			store.acquire({
				kind: 'standard',
				color: '#fff',
				roughness: 0.35,
				metalness: 0,
				solidWood: buildSolidWoodMaterialPlan({
					recipe: {
						...walnutRecipe,
						roughness: [0.28, 0.42],
						distortion: { ...walnutRecipe.distortion, bevelRadiusMeters: radius },
					},
					memberKey: `bev-${idx}`,
					bevelShape: { kind: 'box', halfExtents: [0.12, 0.12, 0.12] },
				}),
			}),
		);
		leases.forEach((lease, idx) => {
			const m = new Mesh(geo, lease.material);
			m.position.set(-0.31 + idx * 0.31, 0, 0);
			m.rotation.set(0.18, 0.55, 0);
			scene.add(m);
		});
		await renderer.render(scene, cam);
		frames['bevel-comparison'] = captureCanvasBase64(renderer);
		for (const l of leases) l.release();

		// Isolated zero-silhouette & shading test on identical mesh and pose against black background
		const iso = makeLitScene(0x000000);
		iso.cam.position.set(0.32, 0.28, 0.48);
		iso.cam.lookAt(0, 0, 0);
		const lZero = store.acquire({
			kind: 'standard',
			color: '#fff',
			roughness: 0.3,
			metalness: 0,
			solidWood: buildSolidWoodMaterialPlan({
				recipe: { ...walnutRecipe, roughness: [0.26, 0.38], distortion: { ...walnutRecipe.distortion, bevelRadiusMeters: 0 } },
				memberKey: 'iso-bev',
				bevelShape: { kind: 'box', halfExtents: [0.12, 0.12, 0.12] },
			}),
		});
		const lBevel = store.acquire({
			kind: 'standard',
			color: '#fff',
			roughness: 0.3,
			metalness: 0,
			solidWood: buildSolidWoodMaterialPlan({
				recipe: { ...walnutRecipe, roughness: [0.26, 0.38], distortion: { ...walnutRecipe.distortion, bevelRadiusMeters: 0.02 } },
				memberKey: 'iso-bev',
				bevelShape: { kind: 'box', halfExtents: [0.12, 0.12, 0.12] },
			}),
		});
		const isoMesh = new Mesh(geo, lZero.material);
		iso.scene.add(isoMesh);
		await renderer.render(iso.scene, iso.cam);
		const px0 = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);

		isoMesh.material = lBevel.material;
		await renderer.render(iso.scene, iso.cam);
		const px1 = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);

		let maskDiff = 0;
		let sqShading = 0;
		let fgChannels = 0;
		for (let i = 0; i < WIDTH * HEIGHT; i += 1) {
			const s0 = px0[i * 3]! + px0[i * 3 + 1]! + px0[i * 3 + 2]!;
			const s1 = px1[i * 3]! + px1[i * 3 + 1]! + px1[i * 3 + 2]!;
			const f0 = s0 > 0.025;
			const f1 = s1 > 0.025;
			if (f0 !== f1) maskDiff += 1;
			if (f0 && f1) {
				for (let c = 0; c < 3; c += 1) {
					const d = px0[i * 3 + c]! - px1[i * 3 + c]!;
					sqShading += d * d;
				}
				fgChannels += 3;
			}
		}
		bevelSilhouetteDiff = maskDiff;
		bevelEdgeShadingRmse = fgChannels > 0 ? Math.sqrt(sqShading / fgChannels) : 0;

		geo.dispose();
		lZero.release();
		lBevel.release();
	}

	// 8. F3 · Matched production integrand grazing orbit (spatial + temporal highlight error)
	const denseRecipe: SolidWoodRecipe = {
		...walnutRecipe,
		ringSpacingMeters: 0.004,
		roughness: [0.22, 0.34],
		distortion: {
			...walnutRecipe.distortion,
			grainNormalStrength: 0.45,
			poreStrength: 0.35,
			bevelRadiusMeters: 0,
		},
	};
	const filteredRmse: number[] = [];
	const unfilteredRmse: number[] = [];
	let filteredTemporalErr = 0;
	let unfilteredTemporalErr = 0;
	let filteredTemporalHighlightErr = 0;
	let unfilteredTemporalHighlightErr = 0;
	{
		const scene = new Scene();
		scene.background = new Color(0x000000);
		const hemi = new HemisphereLight(0xfff5e8, 0x1a1e24, 0.55);
		const specKey = new DirectionalLight(0xfff6ea, 3.2);
		specKey.position.set(-0.2, 0.65, -2.4);
		scene.add(hemi, specKey);
		const cam = new PerspectiveCamera(34, WIDTH / HEIGHT, 0.05, 30);

		const slabGeo = new BoxGeometry(1.5, 0.04, 1.5);
		const filtPlan = buildSolidWoodMaterialPlan({ recipe: denseRecipe, memberKey: 'grazing-matched' });

		const filtMat = new MeshStandardNodeMaterial();
		applySolidWoodNodes(filtMat, filtPlan, { filterMode: 'filtered' });
		const unfiltMat = new MeshStandardNodeMaterial();
		applySolidWoodNodes(unfiltMat, filtPlan, { filterMode: 'unfiltered' });

		const slab = new Mesh(slabGeo, filtMat);
		scene.add(slab);

		const subOffsets = [
			[-0.375, -0.375], [0.125, -0.375], [-0.125, -0.125], [0.375, -0.125],
			[-0.375, 0.125], [0.125, 0.125], [-0.125, 0.375], [0.375, 0.375],
		] as const;

		const numPoses = 10;
		const filtFrames: Float32Array[] = [];
		const unfiltFrames: Float32Array[] = [];
		const refFrames: Float32Array[] = [];

		for (let idx = 0; idx < numPoses; idx += 1) {
			const t = idx / (numPoses - 1);
			const az = -0.18 + t * 0.36;
			const rad = 1.48;
			cam.position.set(Math.sin(az) * rad, 0.22 + t * 0.04, Math.cos(az) * rad);
			cam.lookAt(0, 0.01, -0.08);

			slab.material = filtMat;
			await renderer.render(scene, cam);
			if (idx === 0) frames['grazing-filtered'] = captureCanvasBase64(renderer);
			const filtPixels = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);

			slab.material = unfiltMat;
			await renderer.render(scene, cam);
			if (idx === 0) frames['grazing-unfiltered'] = captureCanvasBase64(renderer);
			const unfiltPixels = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);

			const refAccum = new Float32Array(WIDTH * HEIGHT * 3);
			for (const [ox, oy] of subOffsets) {
				cam.setViewOffset(WIDTH, HEIGHT, ox, oy, WIDTH, HEIGHT);
				await renderer.render(scene, cam);
				const sub = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);
				for (let k = 0; k < refAccum.length; k += 1) refAccum[k]! += sub[k]! / 8;
			}
			cam.clearViewOffset();
			if (idx === 0) frames['grazing-ref-8x'] = pixelsToBase64Png(refAccum, WIDTH, HEIGHT);

			let sqF = 0;
			let sqU = 0;
			let slabCount = 0;
			for (let p = 0; p < WIDTH * HEIGHT; p += 1) {
				const rSum = refAccum[p * 3]! + refAccum[p * 3 + 1]! + refAccum[p * 3 + 2]!;
				if (rSum <= 0.04) continue;
				for (let c = 0; c < 3; c += 1) {
					const df = filtPixels[p * 3 + c]! - refAccum[p * 3 + c]!;
					const du = unfiltPixels[p * 3 + c]! - refAccum[p * 3 + c]!;
					sqF += df * df;
					sqU += du * du;
				}
				slabCount += 3;
			}
			filteredRmse.push(slabCount > 0 ? Math.sqrt(sqF / slabCount) : 0);
			unfilteredRmse.push(slabCount > 0 ? Math.sqrt(sqU / slabCount) : 0);

			filtFrames.push(filtPixels);
			unfiltFrames.push(unfiltPixels);
			refFrames.push(refAccum);
		}

		// Temporal error & highlight temporal error across consecutive pairs
		let tSqF = 0;
		let tSqU = 0;
		let tCount = 0;
		let hSqF = 0;
		let hSqU = 0;
		let hCount = 0;
		for (let idx = 0; idx < numPoses - 1; idx += 1) {
			const f0 = filtFrames[idx]!;
			const f1 = filtFrames[idx + 1]!;
			const u0 = unfiltFrames[idx]!;
			const u1 = unfiltFrames[idx + 1]!;
			const r0 = refFrames[idx]!;
			const r1 = refFrames[idx + 1]!;
			for (let p = 0; p < WIDTH * HEIGHT; p += 1) {
				const l0 = 0.2126 * r0[p * 3]! + 0.7152 * r0[p * 3 + 1]! + 0.0722 * r0[p * 3 + 2]!;
				const l1 = 0.2126 * r1[p * 3]! + 0.7152 * r1[p * 3 + 1]! + 0.0722 * r1[p * 3 + 2]!;
				if (l0 <= 0.015 && l1 <= 0.015) continue;
				const isHighlight = l0 > 0.22 || l1 > 0.22;
				for (let c = 0; c < 3; c += 1) {
					const k = p * 3 + c;
					const dRef = r1[k]! - r0[k]!;
					const eF = (f1[k]! - f0[k]!) - dRef;
					const eU = (u1[k]! - u0[k]!) - dRef;
					tSqF += eF * eF;
					tSqU += eU * eU;
					tCount += 1;
					if (isHighlight) {
						hSqF += eF * eF;
						hSqU += eU * eU;
						hCount += 1;
					}
				}
			}
		}
		filteredTemporalErr = tCount > 0 ? Math.sqrt(tSqF / tCount) : 0;
		unfilteredTemporalErr = tCount > 0 ? Math.sqrt(tSqU / tCount) : 0;
		filteredTemporalHighlightErr = hCount > 0 ? Math.sqrt(hSqF / hCount) : 0;
		unfilteredTemporalHighlightErr = hCount > 0 ? Math.sqrt(hSqU / hCount) : 0;

		slabGeo.dispose();
		filtMat.dispose();
		unfiltMat.dispose();
	}

	// 9. Cold-reopened Detached Preview & Graded Snapshot (Solid Wood + PBR + Calibrated Artwork)
	let coldReopenMaxDiff = 0;
	let artworkMaxChannelErr = 0;
	{
		const renderPreviewSnapshot = async (reopen: boolean) => {
			const recipeSrc = reopen ? (JSON.parse(JSON.stringify(walnutRecipe)) as SolidWoodRecipe) : walnutRecipe;
			const frameSrc = reopen
				? (JSON.parse(JSON.stringify({ mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0.3, 0] })) as const)
				: ({ mode: 'rigid-local', originMeters: [0, 0, 0], rotation: [0, 0.3, 0] } as const);

			const { scene, cam } = makeLitScene();
			cam.position.set(0, 0.35, 1.05);
			cam.lookAt(0, 0, 0);

			const woodPlan = buildSolidWoodMaterialPlan({
				recipe: recipeSrc,
				materialFrame: frameSrc,
				memberKey: 'preview-block',
				bevelShape: { kind: 'box', halfExtents: [0.14, 0.14, 0.14] },
			});
			const woodLease = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: woodPlan });
			const pbrLease = store.acquire({ kind: 'standard', color: '#c4b4a0', roughness: 0.92, metalness: 0.02 });
			const artworkLease = store.acquire({ kind: 'basic', color: '#3b7a57', toneMapped: false });

			const woodGeo = new BoxGeometry(0.28, 0.28, 0.28);
			const pbrGeo = new BoxGeometry(0.24, 0.24, 0.24);
			const artGeo = new PlaneGeometry(0.28, 0.22);

			const mWood = new Mesh(woodGeo, woodLease.material);
			mWood.position.set(-0.34, 0, 0);
			const mPbr = new Mesh(pbrGeo, pbrLease.material);
			mPbr.position.set(0.0, -0.02, -0.05);
			const mArt = new Mesh(artGeo, artworkLease.material);
			mArt.position.set(0.36, 0.04, 0);
			scene.add(mWood, mPbr, mArt);

			await renderer.render(scene, cam);
			const px = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);
			const png = captureCanvasBase64(renderer);

			woodGeo.dispose();
			pbrGeo.dispose();
			artGeo.dispose();
			woodLease.release();
			pbrLease.release();
			artworkLease.release();
			return { px, png };
		};

		const pre = await renderPreviewSnapshot(false);
		const post = await renderPreviewSnapshot(true);
		frames['preview-graded-snapshot'] = post.png;

		for (let i = 0; i < pre.px.length; i += 1) {
			const diff = Math.abs(pre.px[i]! - post.px[i]!);
			if (diff > coldReopenMaxDiff) coldReopenMaxDiff = diff;
		}
		const expectedArt = [0x3b / 255, 0x7a / 255, 0x57 / 255];
		const sampleX = Math.round(WIDTH * 0.72);
		const sampleY = Math.round(HEIGHT * 0.46);
		const aIdx = (sampleY * WIDTH + sampleX) * 3;
		for (let c = 0; c < 3; c += 1) {
			const err = Math.abs(post.px[aIdx + c]! - expectedArt[c]!);
			if (err > artworkMaxChannelErr) artworkMaxChannelErr = err;
		}
	}

	const meanFilteredRmse = filteredRmse.reduce((a, b) => a + b, 0) / filteredRmse.length;
	const meanUnfilteredRmse = unfilteredRmse.reduce((a, b) => a + b, 0) / unfilteredRmse.length;
	const maxSharedSeamPhaseSlip = Math.max(...sharedSeamMaxDiff);
	const maxPerMemberSeamDiff = Math.max(...perMemberSeamDiff);

	const checks = {
		cpuVsGpuBaseColor: parityCases['unlit-color']!.rmseCpuVsGpu! < 0.025,
		cpuVsGpuRoughness: parityCases.roughness!.rmseCpuVsGpu! < 0.02,
		cpuVsGpuNormal: parityCases.normal!.rmseCpuVsGpu! < 0.04,
		cpuVsBakedBaseColor: parityCases['unlit-color']!.rmseCpuVsBaked! < 0.035,
		nonOrthoCpuVsGpuBaseColor: nonOrthoParity['unlit-color']!.rmseCpuVsGpu! < 0.03,
		nonOrthoCpuVsGpuNormal: nonOrthoParity.normal!.rmseCpuVsGpu! < 0.045,
		bevelCpuVsGpuNormalParity: bevelFaceParity.normal!.rmseCpuVsGpu! < 0.04,
		overridesParity:
			overrideParity['unlit-color']!.rmseCpuVsGpu! < 0.025 &&
			overrideParity.roughness!.rmseCpuVsGpu! < 0.025,
		sharedStockSeamContinuous: maxSharedSeamPhaseSlip < 0.08,
		perMemberVariationDistinct: maxPerMemberSeamDiff > 0.15,
		bevelZeroSilhouetteChange: bevelSilhouetteDiff === 0,
		bevelAffectsEdgeShading: bevelEdgeShadingRmse > 0.012,
		filteredBeatsUnfilteredSpatial: meanFilteredRmse < meanUnfilteredRmse,
		filteredBeatsUnfilteredTemporal: filteredTemporalErr < unfilteredTemporalErr,
		filteredBeatsUnfilteredHighlightTemporal:
			filteredTemporalHighlightErr < unfilteredTemporalHighlightErr,
		coldReopenRenderIdentical: coldReopenMaxDiff <= 1 / 255 + 1e-6,
		artworkCalibrationPreserved: artworkMaxChannelErr <= 3 / 255 + 1e-6,
	};

	store.dispose();
	renderer.dispose();

	return {
		backend: actualBackend,
		elapsedMs: Math.round(performance.now() - t0),
		checks,
		parity: {
			summary: parityCases,
			nonOrtho: nonOrthoParity,
			bevelFace: bevelFaceParity,
			overrides: overrideParity,
		},
		seam: {
			maxSharedSeamPhaseSlip,
			maxPerMemberSeamDiff,
		},
		bevel: {
			silhouetteDiffPixels: bevelSilhouetteDiff,
			interiorEdgeShadingRmse: bevelEdgeShadingRmse,
		},
		grazing: {
			summary: {
				numPoses: 10,
				filteredRmsePerPose: filteredRmse,
				unfilteredRmsePerPose: unfilteredRmse,
				meanFilteredSpatialRmse: meanFilteredRmse,
				meanUnfilteredSpatialRmse: meanUnfilteredRmse,
				filteredTemporalErr,
				unfilteredTemporalErr,
				filteredTemporalHighlightErr,
				unfilteredTemporalHighlightErr,
			},
		},
		coldReopen: {
			maxDiff: coldReopenMaxDiff,
			artworkMaxChannelErr,
		},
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
