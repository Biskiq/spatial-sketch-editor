import {
	ACESFilmicToneMapping,
	BoxGeometry,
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
import { clamp, cos, dot, float, mix, normalize, positionLocal, sin, smoothstep, sqrt, vec3 } from 'three/tsl';
import {
	DEFAULT_SOLID_WOOD_RECIPE,
	bakeSolidWoodMipChain,
	deriveSolidWoodVariation,
	evaluateSolidWoodPoint,
	resolveMaterialFrame,
	type SolidWoodRecipe,
} from '@portfolio/project-model/materials';
import { buildSolidWoodMaterialPlan } from '$lib/render/materials/solid-wood-plan';
import { compareVertexLayouts } from '$lib/render/materials/query-vertex-layout';
import { createMaterialStore } from '$lib/render/resources/material-store';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { applySolidWoodChannelNodes } from '$lib/render/resources/solid-wood-tsl';

const WIDTH = 800;
const HEIGHT = 520;
const PATCH_SIZE = 96;

function captureCanvasBase64(renderer: WebGPURenderer): string {
	const dataUrl = renderer.domElement.toDataURL('image/png');
	return dataUrl.slice('data:image/png;base64,'.length);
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

function sampleBakedTrilinear(
	volume: Float32Array,
	resolution: number,
	stride: number,
	q: readonly [number, number, number],
	boundsMin: readonly [number, number, number],
	boundsMax: readonly [number, number, number],
): number[] {
	const u = Math.max(0, Math.min(1, (q[0] - boundsMin[0]) / (boundsMax[0] - boundsMin[0]))) * (resolution - 1);
	const v = Math.max(0, Math.min(1, (q[1] - boundsMin[1]) / (boundsMax[1] - boundsMin[1]))) * (resolution - 1);
	const w = Math.max(0, Math.min(1, (q[2] - boundsMin[2]) / (boundsMax[2] - boundsMin[2]))) * (resolution - 1);
	const x0 = Math.floor(u), y0 = Math.floor(v), z0 = Math.floor(w);
	const x1 = Math.min(resolution - 1, x0 + 1);
	const y1 = Math.min(resolution - 1, y0 + 1);
	const z1 = Math.min(resolution - 1, z0 + 1);
	const tx = u - x0, ty = v - y0, tz = w - z0;
	const out = new Array<number>(stride).fill(0);
	const weights = [
		[(1 - tx) * (1 - ty) * (1 - tz), x0, y0, z0],
		[tx * (1 - ty) * (1 - tz), x1, y0, z0],
		[(1 - tx) * ty * (1 - tz), x0, y1, z0],
		[tx * ty * (1 - tz), x1, y1, z0],
		[(1 - tx) * (1 - ty) * tz, x0, y0, z1],
		[tx * (1 - ty) * tz, x1, y0, z1],
		[(1 - tx) * ty * tz, x0, y1, z1],
		[tx * ty * tz, x1, y1, z1],
	] as const;
	for (const [wt, ix, iy, iz] of weights) {
		const idx = ((iz * resolution + iy) * resolution + ix) * stride;
		for (let c = 0; c < stride; c += 1) out[c]! += wt * volume[idx + c]!;
	}
	return out;
}

function buildUnfilteredWoodMaterial(plan: ReturnType<typeof buildSolidWoodMaterialPlan>): MeshStandardNodeMaterial {
	const p = positionLocal;
	const origin = vec3(plan.originMeters[0], plan.originMeters[1], plan.originMeters[2]);
	const rel = p.sub(origin);
	const m = plan.invBasis;
	const q = vec3(
		rel.x.mul(m[0]).add(rel.y.mul(m[3])).add(rel.z.mul(m[6])),
		rel.x.mul(m[1]).add(rel.y.mul(m[4])).add(rel.z.mul(m[7])),
		rel.x.mul(m[2]).add(rel.y.mul(m[5])).add(rel.z.mul(m[8])),
	);
	const r = sqrt(q.x.mul(q.x).add(q.y.mul(q.y)).add(1e-10));
	const phase = r.div(plan.ringSpacingMeters).add(plan.phaseOffset);
	const f = phase.sub(phase.floor());
	const ring = smoothstep(0.0, 0.05, f).sub(smoothstep(plan.latewoodFraction, plan.latewoodFraction + 0.05, f));
	const ew = vec3(plan.earlywoodColor[0], plan.earlywoodColor[1], plan.earlywoodColor[2]);
	const lw = vec3(plan.latewoodColor[0], plan.latewoodColor[1], plan.latewoodColor[2]);
	const mat = new MeshStandardNodeMaterial();
	mat.colorNode = mix(ew, lw, clamp(ring, 0, 1)).mul(1 + plan.colorShift);
	mat.roughnessNode = clamp(mix(float(plan.roughness[0]), float(plan.roughness[1]), clamp(ring, 0, 1)).add(plan.roughnessShift), 0.045, 1.0);
	mat.metalness = 0;
	const nBump = normalize(vec3(sin(phase.mul(6.28318)).mul(0.28), float(1), cos(phase.mul(6.28318)).mul(0.05)));
	mat.normalNode = nBump;
	return mat;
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

	// 1. CPU vs Baked vs GPU linear parity on orthographic radial/tangential/end-grain patch
	renderer.setSize(PATCH_SIZE, PATCH_SIZE);
	renderer.toneMapping = NoToneMapping;
	renderer.outputColorSpace = LinearSRGBColorSpace;
	const ortho = new OrthographicCamera(-0.2, 0.2, 0.2, -0.2, 0.1, 10);
	ortho.position.set(0, 0, 1);
	ortho.lookAt(0, 0, 0);

	const patchPlan = buildSolidWoodMaterialPlan({ recipe: walnutRecipe, memberKey: 'parity-patch' });
	const patchFrame = resolveMaterialFrame(walnutRecipe.stockFrame, undefined);
	const patchVar = deriveSolidWoodVariation(walnutRecipe, 'parity-patch');
	const baked = bakeSolidWoodMipChain({
		sourceHash: 'parity-patch',
		assignedFrameKey: 'default',
		recipe: walnutRecipe,
		frame: patchFrame,
		memberKey: 'parity-patch',
		baseSize: PATCH_SIZE,
		origin: [-0.2, 0.2, 0],
		uAxisMeters: [0.4, 0, 0],
		vAxisMeters: [0, -0.4, 0],
		normal: [0, 0, 1],
	});

	const parityCases: Record<string, Record<string, number>> = {};
	const patchGeo = new PlaneGeometry(0.4, 0.4, 1, 1);
	for (const channel of ['unlit-color', 'roughness', 'normal'] as const) {
		const mat = new MeshBasicNodeMaterial();
		applySolidWoodChannelNodes(mat, patchPlan, channel);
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
					recipe: walnutRecipe,
					frame: patchFrame,
					variation: patchVar,
					position: [x, y, 0],
					normal: [0, 0, 1],
					dPdx: [d, 0, 0],
					dPdy: [0, -d, 0],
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
				if (channel === 'unlit-color') {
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
		parityCases[channel] = {
			rmseCpuVsGpu: Math.sqrt(sumSqGpu / count),
			maxCpuVsGpu: maxGpu,
			...(channel === 'unlit-color'
				? { rmseCpuVsBaked: Math.sqrt(sumSqBake / count), maxCpuVsBaked: maxBake }
				: {}),
		};
	}
	patchGeo.dispose();

	// Restore main beauty viewport & studio lighting
	renderer.setSize(WIDTH, HEIGHT);
	renderer.toneMapping = ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.05;
	renderer.outputColorSpace = SRGBColorSpace;

	const makeLitScene = (): { scene: Scene; cam: PerspectiveCamera } => {
		const scene = new Scene();
		scene.background = new Color(0x1f2227);
		const hemi = new HemisphereLight(0xfff5e8, 0x2c3038, 0.85);
		const key = new DirectionalLight(0xfff1dc, 2.3);
		key.position.set(1.8, 2.5, 2.1);
		const fill = new DirectionalLight(0xd0e2ff, 0.75);
		fill.position.set(-2.0, 1.1, -1.2);
		scene.add(hemi, key, fill);
		const cam = new PerspectiveCamera(36, WIDTH / HEIGHT, 0.05, 30);
		return { scene, cam };
	};

	// 2. Three-plane cuts + chamfered bevel specimen sharing one stock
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
		const bevelGeo = new BoxGeometry(0.36, 0.03, 0.03);
		const bevel = new Mesh(bevelGeo, lease.material);
		bevel.position.set(0, 0.12, 0.14);
		bevel.rotation.x = Math.PI / 4;
		scene.add(block, step, bevel);
		await renderer.render(scene, cam);
		frames['cuts-and-bevel'] = captureCanvasBase64(renderer);
		blockGeo.dispose();
		stepGeo.dispose();
		bevelGeo.dispose();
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

		// Measure CPU linear seam continuity (0.5mm across seam)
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
		cylGeo.deleteAttribute('uv'); // Explicit absent-UV specimen!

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

	// 5. Grazing-angle filtering orbit: filtered vs unfiltered vs 8x supersampled reference
	const denseRecipe: SolidWoodRecipe = {
		...walnutRecipe,
		ringSpacingMeters: 0.0045,
		distortion: { ...walnutRecipe.distortion, grainNormalStrength: 0.38 },
	};
	const filteredRmse: number[] = [];
	const unfilteredRmse: number[] = [];
	{
		const { scene, cam } = makeLitScene();
		const slabGeo = new BoxGeometry(1.4, 0.04, 1.4);
		const filtPlan = buildSolidWoodMaterialPlan({ recipe: denseRecipe, memberKey: 'grazing' });
		const filtLease = store.acquire({ kind: 'standard', color: '#fff', roughness: 0.5, metalness: 0, solidWood: filtPlan });
		const unfiltMat = buildUnfilteredWoodMaterial(filtPlan);

		const slab = new Mesh(slabGeo, filtLease.material);
		scene.add(slab);

		const orbitAngles = [
			[0.0, 0.22, 1.5],
			[0.35, 0.26, 1.7],
			[0.7, 0.30, 1.9],
		] as const;

		for (let idx = 0; idx < orbitAngles.length; idx += 1) {
			const [cx, cy, cz] = orbitAngles[idx]!;
			cam.position.set(cx, cy, cz);
			cam.lookAt(0, 0, 0);

			slab.material = filtLease.material;
			await renderer.render(scene, cam);
			if (idx === 0) frames['grazing-filtered'] = captureCanvasBase64(renderer);
			const filtPixels = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);

			slab.material = unfiltMat;
			await renderer.render(scene, cam);
			if (idx === 0) frames['grazing-unfiltered'] = captureCanvasBase64(renderer);
			const unfiltPixels = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);

			// 8x subpixel jittered supersampled reference using the unfiltered high-res integrand
			const refAccum = new Float32Array(WIDTH * HEIGHT * 3);
			const subOffsets = [
				[-0.375, -0.375], [0.125, -0.375], [-0.125, -0.125], [0.375, -0.125],
				[-0.375, 0.125], [0.125, 0.125], [-0.125, 0.375], [0.375, 0.375],
			] as const;
			for (const [ox, oy] of subOffsets) {
				cam.setViewOffset(WIDTH, HEIGHT, ox, oy, WIDTH, HEIGHT);
				await renderer.render(scene, cam);
				const sub = readCanvasRgbNormalized(renderer.domElement, WIDTH, HEIGHT);
				for (let k = 0; k < refAccum.length; k += 1) refAccum[k]! += sub[k]! / 8;
			}
			cam.clearViewOffset();

			let sqF = 0, sqU = 0;
			for (let k = 0; k < refAccum.length; k += 1) {
				const df = filtPixels[k]! - refAccum[k]!;
				const du = unfiltPixels[k]! - refAccum[k]!;
				sqF += df * df;
				sqU += du * du;
			}
			filteredRmse.push(Math.sqrt(sqF / refAccum.length));
			unfilteredRmse.push(Math.sqrt(sqU / refAccum.length));
		}

		slabGeo.dispose();
		unfiltMat.dispose();
		filtLease.release();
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
		sharedStockSeamContinuous: maxSharedSeamPhaseSlip < 0.08,
		perMemberVariationDistinct: maxPerMemberSeamDiff > 0.15,
		filteredBeatsUnfiltered: meanFilteredRmse <= meanUnfilteredRmse,
	};

	store.dispose();
	renderer.dispose();

	return {
		backend: actualBackend,
		elapsedMs: Math.round(performance.now() - t0),
		checks,
		parity: {
			summary: parityCases,
		},
		seam: {
			maxSharedSeamPhaseSlip,
			maxPerMemberSeamDiff,
		},
		grazing: {
			summary: {
				filteredRmsePerPose: filteredRmse,
				unfilteredRmsePerPose: unfilteredRmse,
				meanFilteredRmse,
				meanUnfilteredRmse,
			},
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
