/**
 * C2 · craft-surface/v1 qualification harness (WebGPU and WebGL2).
 *
 * Every measurement reads FP32 linear render targets (no tone mapping, no MSAA,
 * no environment, one directional light of unit colour). Sections:
 *   1. Raster parity: the production `MaterialStore` craft material against the
 *      CPU mirror of r187 (`raster-mirror.ts`) fed by the CPU craft evaluator,
 *      per pixel, over light/view sweeps that include the mirror direction.
 *      Covers anisotropy sign and frame rotation, the fabrication tangent, the
 *      filtered weave, coat, sheen and the C1 timber field.
 *   2. Approximation boundary: the raster response against the physical CPU
 *      BSDF (`craft-bsdf.ts`), per direction and as hemispherical albedo.
 *   3. Capture probe: the LF6 site and hit capture variants of the admitted
 *      ceramics (isotropic, anisotropic, ior 2.0) against the contract's closed form.
 *   4. Swatches (wood, brushed brass, ceramic, textile, Artwork) under shared
 *      lighting, Artwork preservation, and compile/frame/edit/reuse costs.
 */
import {
	ACESFilmicToneMapping,
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	CanvasTexture,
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
	PMREMGenerator,
	Color,
	PerspectiveCamera,
	PlaneGeometry,
	Points,
	RenderTarget,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	SphereGeometry,
	Vector3,
	WebGPURenderer,
	type Camera,
	type Material,
} from 'three/webgpu';
import {
	CRAFT_SURFACE_SPECIMENS,
	deriveSolidWoodVariation,
	craftPointResponse,
	evaluateCraftPoint,
	resolveMaterialFrame,
	resolveSolidWoodSeedKey,
	type CraftEvalResult,
	type CraftSurfaceRecipe,
} from '@portfolio/project-model/materials';
import { buildCraftSurfaceMaterialPlan } from '$lib/render/materials/craft-surface-plan';
import { solidWoodContextForEntity } from '$lib/render/materials/solid-wood-plan';
import { createMaterialStore } from '$lib/render/resources/material-store';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
	CLEARCOAT_FLUX_FRESNEL,
	GRAZING_POWER,
	GRAZING_SCALE,
	HIT_CHARTS,
	HIT_CLIP,
	HIT_FACING,
	createCaptureVariant,
} from '$lib/render/skylight/bounce-material';
import { sphereComparison } from './sphere-compare';
import { mirrorRadiance, type MirrorPoint, type V3 } from './raster-mirror';

const PATCH = 16;
const store = createMaterialStore();

function descriptorFor(recipe: CraftSurfaceRecipe, context?: Parameters<typeof buildCraftSurfaceMaterialPlan>[1]): StandardMaterialDescriptor {
	const plan = buildCraftSurfaceMaterialPlan(recipe, context);
	return { kind: 'standard', color: '#ffffff', roughness: plan.roughness, metalness: plan.substrate === 'metal' ? 1 : 0, toneMapped: true, craftSurface: plan };
}

function createLinearReader(renderer: WebGPURenderer, flipY: boolean) {
	const targets = new Map<string, RenderTarget>();
	return async (scene: Scene, camera: Camera, w: number, h: number): Promise<Float32Array> => {
		const key = `${w}x${h}`;
		let target = targets.get(key);
		if (target === undefined) {
			target = new RenderTarget(w, h, { type: FloatType, format: RGBAFormat, colorSpace: LinearSRGBColorSpace, depthBuffer: true, samples: 0 });
			targets.set(key, target);
		}
		const tone = renderer.toneMapping;
		renderer.toneMapping = NoToneMapping;
		renderer.setRenderTarget(target);
		await renderer.render(scene, camera);
		const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, w, h)) as Float32Array;
		renderer.setRenderTarget(null);
		renderer.toneMapping = tone;
		if (!flipY) return new Float32Array(raw);
		const out = new Float32Array(w * h * 4);
		for (let y = 0; y < h; y += 1) out.set(raw.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
		return out;
	};
}
type ReadLinear = ReturnType<typeof createLinearReader>;

const dir = (theta: number, phi: number): V3 => [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
const reflectZ = (v: V3): V3 => [-v[0], -v[1], v[2]];

/** Orthographic camera looking along −v at the origin, window ±half; returns pixel-centre rays on z = 0. */
function orthoView(v: V3, half: number) {
	const cam = new OrthographicCamera(-half, half, half, -half, 0.01, 10);
	cam.position.set(v[0] * 2, v[1] * 2, v[2] * 2);
	cam.up.set(0, 1, 0);
	if (Math.abs(v[1]) > 0.95) cam.up.set(0, 0, 1);
	cam.lookAt(0, 0, 0);
	cam.updateMatrixWorld();
	const right = new Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
	const up = new Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
	const at = (px: number, py: number): V3 => {
		const sx = ((px + 0.5) / PATCH) * 2 - 1;
		const sy = 1 - ((py + 0.5) / PATCH) * 2;
		const o = new Vector3(v[0] * 2, v[1] * 2, v[2] * 2).addScaledVector(right, sx * half).addScaledVector(up, sy * half);
		const t = o.z / v[2];
		return [o.x - v[0] * t, o.y - v[1] * t, 0];
	};
	return { cam, at };
}

type Case = { readonly name: string; readonly recipe: CraftSurfaceRecipe; readonly half: number; readonly procedural: boolean };

function rotateFrame(recipe: CraftSurfaceRecipe, angle: number): CraftSurfaceRecipe {
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	const r = (v: readonly number[]): [number, number, number] => [c * v[0]! - s * v[1]!, s * v[0]! + c * v[1]!, v[2]!];
	const f = recipe.frame!;
	return { ...recipe, frame: { originMeters: f.originMeters, radial: r(f.radial), tangential: r(f.tangential), fibre: r(f.fibre) } };
}

const CASES: readonly Case[] = [
	{ name: 'ceramic', recipe: CRAFT_SURFACE_SPECIMENS.ceramic, half: 0.01, procedural: false },
	{ name: 'ceramic-anisotropic', recipe: { ...CRAFT_SURFACE_SPECIMENS.ceramic, anisotropy: 0.55, coat: undefined }, half: 0.01, procedural: false },
	{ name: 'brass', recipe: CRAFT_SURFACE_SPECIMENS.brass, half: 0.01, procedural: false },
	{ name: 'brass-rotated', recipe: rotateFrame(CRAFT_SURFACE_SPECIMENS.brass, 0.7), half: 0.01, procedural: false },
	{ name: 'textile', recipe: CRAFT_SURFACE_SPECIMENS.textile, half: 0.004, procedural: true },
	{ name: 'timber', recipe: CRAFT_SURFACE_SPECIMENS.timber, half: 0.004, procedural: true },
	// 12.5 mm pixels over a 1.6 mm pitch: the weave filters to its area-weighted balance.
	{ name: 'textile-distant', recipe: CRAFT_SURFACE_SPECIMENS.textile, half: 0.1, procedural: true },
];

/** The CPU point the mirror shades, from the same evaluator the physical reference uses. */
/** `craft-surface-tsl.ts` `clothLobeTsl`: the crossed yarn lobes' slope second moments as one lobe. */
function clothLobe(r: number, a: number, balance: number): { roughness: number; anisotropy: number } {
	const alpha = Math.max(r, 0.045) ** 2;
	const wide = alpha + (1 - alpha) * a * a;
	const h = (1 + Math.abs(balance)) / 2;
	const hi = Math.sqrt(h * wide * wide + (1 - h) * alpha * alpha);
	const lo = Math.sqrt((1 - h) * wide * wide + h * alpha * alpha);
	const spread = Math.sqrt(Math.max(0, (hi - lo) / Math.max(1 - lo, 1e-6)));
	return { roughness: Math.sqrt(lo), anisotropy: spread * Math.sign(a) * Math.sign(balance) };
}

function cpuPoint(recipe: CraftSurfaceRecipe, position: V3, dPdx: V3, dPdy: V3, cloth: 'moments' | 'single-lobe' = 'moments'): { mirror: MirrorPoint; point: CraftEvalResult } {
	const stock = recipe.substrate.kind === 'timber' ? recipe.substrate.wood.stockFrame : recipe.frame!;
	const frame = resolveMaterialFrame(stock, undefined);
	const variation = recipe.substrate.kind === 'timber' ? deriveSolidWoodVariation(recipe.substrate.wood, resolveSolidWoodSeedKey(frame, undefined)) : undefined;
	const point = evaluateCraftPoint({ recipe, frame, position, normal: [0, 0, 1], dPdx, dPdy, ...(variation === undefined ? {} : { variation }) });
	const sign = recipe.anisotropy < 0 ? -1 : 1;
	const base = point.bsdf.base;
	const first = base[0]!;
	const common = { normal: point.normal, tangent: point.tangent, ...(recipe.coat ? { coat: recipe.coat } : {}), ...(recipe.sheen ? { sheen: recipe.sheen } : {}) };
	if (first.kind === 'conductor') {
		return { point, mirror: { ...common, anisotropy: sign * point.anisotropy, color: first.f0, roughness: first.lobe.roughness, metalness: 1, ior: 1.5, specularIntensity: 1 } };
	}
	if (point.weave === undefined) {
		const d = first as Extract<typeof first, { kind: 'dielectric' }>;
		return { point, mirror: { ...common, anisotropy: sign * point.anisotropy, color: d.diffuse, roughness: d.lobe.roughness, metalness: 0, ior: d.eta, specularIntensity: 1 } };
	}
	const { warp, weft, gap } = point.weave;
	const yarn = warp + weft;
	const colors = base.map((c) => (c.kind === 'conductor' ? c.f0 : c.diffuse));
	const color = [0, 1, 2].map((c) => warp * colors[0]![c]! + weft * colors[1]![c]! + gap * colors[2]![c]!) as unknown as V3;
	const d = first as Extract<typeof first, { kind: 'dielectric' }>;
	const balance = (warp - weft) / Math.max(yarn, 1e-4);
	// 'single-lobe' is the rejected mapping (balance as signed anisotropy at α), kept to measure it.
	const lobe = cloth === 'moments' ? clothLobe(d.lobe.roughness, sign * point.anisotropy, balance) : { roughness: d.lobe.roughness, anisotropy: sign * point.anisotropy * balance };
	return { point, mirror: { ...common, ...lobe, color, metalness: 0, ior: d.eta, specularIntensity: yarn } };
}

function configs(): { l: V3; v: V3 }[] {
	const out: { l: V3; v: V3 }[] = [];
	for (const v of [dir(0.35, 0.3), dir(0.9, 1.9), dir(1.25, 4.0)]) {
		for (const theta of [0.25, 0.7, 1.1]) for (let k = 0; k < 6; k += 1) out.push({ l: dir(theta, (k / 6) * 2 * Math.PI + 0.2), v });
		const m = reflectZ(v);
		const mt = Math.acos(m[2]);
		const mp = Math.atan2(m[1], m[0]);
		for (const [dt, dp] of [[0, 0], [0, 0.15], [0, -0.15], [0.1, 0], [-0.1, 0]] as const) out.push({ l: dir(mt + dt, mp + dp), v });
	}
	return out;
}

async function rasterParity(readLinear: ReadLinear) {
	const results: Record<string, unknown> = {};
	const approx: Record<string, unknown> = {};
	for (const c of CASES) {
		const lease = store.acquire(descriptorFor(c.recipe));
		const mesh = new Mesh(new PlaneGeometry(4, 4), lease.material);
		const scene = new Scene();
		scene.add(mesh);
		const light = new DirectionalLight(0xffffff, 1);
		scene.add(light, light.target);
		let se = 0;
		let sum = 0;
		const rel: number[] = [];
		let maxErr = 0;
		let n = 0;
		let worst: unknown = null;
		const ratios: number[] = [];
		for (const { l, v } of configs()) {
			light.position.set(l[0], l[1], l[2]);
			light.updateMatrixWorld();
			const { cam, at } = orthoView(v, c.half);
			const gpu = await readLinear(scene, cam, PATCH, PATCH);
			for (let py = 0; py < PATCH; py += 1) {
				for (let px = 0; px < PATCH; px += 1) {
					const p = at(px, py);
					const { mirror, point } = cpuPoint(c.recipe, p, sub(at(px + 1, py), p), sub(at(px, py + 1), p));
					const cpu = mirrorRadiance(mirror, l, v);
					const cpuMax = Math.max(cpu[0], cpu[1], cpu[2]);
					for (let ch = 0; ch < 3; ch += 1) {
						rel.push(Math.abs(gpu[(py * PATCH + px) * 4 + ch]! - cpu[ch]!) / Math.max(cpuMax, 0.02));
						const e = gpu[(py * PATCH + px) * 4 + ch]! - cpu[ch]!;
						se += e * e;
						sum += cpu[ch]!;
						if (Math.abs(e) > maxErr) worst = { l, v, px, py, ch, gpu: gpu[(py * PATCH + px) * 4 + ch], cpu: cpu[ch], mirror };
						maxErr = Math.max(maxErr, Math.abs(e));
						n += 1;
					}
					if (px === PATCH / 2 && py === PATCH / 2 && (!c.procedural || c.name === 'textile-distant')) {
						const phys = craftPointResponse(point, l, v)[1];
						if (phys > 1e-3) ratios.push(cpu[1]! / phys);
					}
				}
			}
		}
		const mean = sum / n;
		rel.sort((a, b) => a - b);
		results[c.name] = { relRmse: Math.sqrt(se / n) / mean, relP50: rel[Math.floor(rel.length / 2)], relP99: rel[Math.floor(rel.length * 0.99)], relMax: rel[rel.length - 1], maxAbs: maxErr, worst, meanRadiance: mean, pixels: n / 3 };
		if (ratios.length > 0) {
			ratios.sort((a, b) => a - b);
			approx[c.name] = { directional: { p05: ratios[Math.floor(ratios.length * 0.05)], median: ratios[Math.floor(ratios.length / 2)], p95: ratios[Math.floor(ratios.length * 0.95)], samples: ratios.length } };
		}
		scene.remove(mesh);
		mesh.geometry.dispose();
		lease.release();
	}
	return { results, approx };
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Hemispherical albedo of the raster mirror and of the physical BSDF at the patch centre. */
function albedoBoundary() {
	const out: Record<string, { theta: number; raster: number; physical: number }[]> = {};
	const far: V3 = [0.0125, 0, 0];
	const rows = [
		...CASES.filter((c) => c.name !== 'timber' && c.name !== 'textile-distant').map((c) => ({ name: c.name, recipe: c.recipe, d: [0, 0, 0] as V3, cloth: 'moments' as const })),
		{ name: 'textile-distant', recipe: CRAFT_SURFACE_SPECIMENS.textile, d: far, cloth: 'moments' as const },
		{ name: 'textile-distant-single-lobe', recipe: CRAFT_SURFACE_SPECIMENS.textile, d: far, cloth: 'single-lobe' as const },
	];
	for (const c of rows) {
		const { mirror, point } = cpuPoint(c.recipe, [0.0003, 0.0005, 0], c.d, [c.d[1], c.d[0], 0], c.cloth);
		const rows: { theta: number; raster: number; physical: number }[] = [];
		for (const theta of [0.1, 0.7, 1.2, 1.45]) {
			const v = dir(theta, 0.4);
			let raster = 0;
			let physical = 0;
			const nt = 96;
			const np = 192;
			for (let a = 0; a < nt; a += 1) {
				const t = ((a + 0.5) / nt) * (Math.PI / 2);
				const dw = Math.sin(t) * (Math.PI / 2 / nt) * ((2 * Math.PI) / np);
				for (let b = 0; b < np; b += 1) {
					const l = dir(t, ((b + 0.5) / np) * 2 * Math.PI);
					raster += mirrorRadiance(mirror, l, v)[1] * dw;
					physical += craftPointResponse(point, l, v)[1] * dw;
				}
			}
			rows.push({ theta, raster, physical });
		}
		out[c.name] = rows;
	}
	return out;
}

/**
 * LF6 capture of the admitted (uniform) ceramics against the contract's closed
 * form, on both capture paths: the site variant on a plane, and the hit
 * variant (`hit = true`) as one Points draw whose clip position is the
 * `lf6HitClip` attribute, as bounce-hits shades it. Covers the coated
 * isotropic specimen, the anisotropic one (the clone keeps `anisotropyNode`
 * and `craftTangentView`) and a coated anisotropic ior 2.0 ceramic.
 */
const CAPTURE_CASES: readonly { name: string; recipe: CraftSurfaceRecipe }[] = [
	{ name: 'ceramic', recipe: CRAFT_SURFACE_SPECIMENS.ceramic },
	{ name: 'ceramic-anisotropic', recipe: { ...CRAFT_SURFACE_SPECIMENS.ceramic, anisotropy: 0.55, coat: undefined } },
	{
		name: 'ceramic-ior2-anisotropic',
		recipe: {
			...CRAFT_SURFACE_SPECIMENS.ceramic,
			substrate: { ...(CRAFT_SURFACE_SPECIMENS.ceramic.substrate as { kind: 'ceramic'; color: [number, number, number]; ior: number }), ior: 2.0 },
			anisotropy: -0.9,
			roughness: 1,
		},
	},
];

function hitPoint(): Points {
	const geometry = new BufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0]), 3));
	geometry.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1]), 3));
	geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0]), 2));
	geometry.setAttribute('tangent', new BufferAttribute(new Float32Array([1, 0, 0, 1]), 4));
	geometry.setAttribute(HIT_CLIP, new BufferAttribute(new Float32Array([((8.5 / PATCH) * 2 - 1), 1 - (8.5 / PATCH) * 2]), 2));
	geometry.setAttribute(HIT_FACING, new BufferAttribute(new Float32Array([0, 0, 1]), 3));
	geometry.setAttribute(HIT_CHARTS, new BufferAttribute(new Float32Array([0, 0, 0]), 3));
	const points = new Points(geometry);
	points.frustumCulled = false;
	return points;
}

async function captureProbe(readLinear: ReadLinear) {
	const rows: Record<string, { site: number; hit: number }> = {};
	let worst = 0;
	for (const c of CAPTURE_CASES) {
		const lease = store.acquire(descriptorFor(c.recipe));
		const material = lease.material as MeshStandardNodeMaterial;
		const ior = (c.recipe.substrate as { ior: number }).ior;
		const f0 = (ior - 1) ** 2 / (ior + 1) ** 2;
		const coat = c.recipe.coat?.weight ?? 0;
		const row = { site: 0, hit: 0 };
		for (const path of ['site', 'hit'] as const) {
			const variant = createCaptureVariant(material, (() => null) as never, path === 'hit');
			if (variant === null) throw new Error(`${c.name} capture withheld`);
			const scene = new Scene();
			const subject = path === 'site' ? new Mesh(new PlaneGeometry(4, 4), variant) : Object.assign(hitPoint(), { material: variant });
			scene.add(subject);
			const light = new DirectionalLight(0xffffff, 1);
			scene.add(light, light.target);
			for (const theta of [0.1, 0.6, 1.0, 1.3]) {
				const l = dir(theta, 0.8);
				light.position.set(l[0], l[1], l[2]);
				light.updateMatrixWorld();
				const { cam } = orthoView(dir(0.5, 2.0), 0.01);
				const px = await readLinear(scene, cam, PATCH, PATCH);
				// The hit point writes one texel; take the brightest so a backend's row order is irrelevant.
				let at = (8 * PATCH + 8) * 4;
				if (path === 'hit') {
					let lit = 0;
					for (let k = 0; k < PATCH * PATCH; k += 1) {
						if (px[k * 4 + 1]! > 0) lit += 1;
						if (px[k * 4 + 1]! > px[at + 1]!) at = k * 4;
					}
					if (lit !== 1) throw new Error(`${c.name} hit capture wrote ${lit} texels, not one`);
				}
				const cos = l[2];
				const grazing = GRAZING_SCALE * (1 - cos) ** GRAZING_POWER;
				const keep = (1 - (f0 + (1 - f0) * grazing)) * (1 - coat * CLEARCOAT_FLUX_FRESNEL);
				const expected = [material.color.r, material.color.g, material.color.b].map((v) => (cos * v * keep) / Math.PI);
				for (let ch = 0; ch < 3; ch += 1) {
					const error = Math.abs(px[at + ch]! / expected[ch]! - 1);
					row[path] = Math.max(row[path], error);
					worst = Math.max(worst, error);
				}
			}
			(subject as Mesh).geometry.dispose();
			variant.dispose();
		}
		rows[c.name] = row;
		lease.release();
	}
	return { maxRelativeError: worst, cases: rows };
}

function artworkTexture(): CanvasTexture {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 64;
	const ctx = canvas.getContext('2d')!;
	const g = ctx.createLinearGradient(0, 0, 64, 64);
	g.addColorStop(0, '#d94f30');
	g.addColorStop(1, '#2a4d8f');
	ctx.fillStyle = g;
	ctx.fillRect(0, 0, 64, 64);
	const tex = new CanvasTexture(canvas);
	tex.colorSpace = SRGBColorSpace;
	return tex;
}

function swatchScene() {
	const scene = new Scene();
	scene.add(new HemisphereLight(0xdfe6ff, 0x3a3128, 0.6));
	const sun = new DirectionalLight(0xfff1dd, 2.6);
	sun.position.set(2, 3, 2.5);
	scene.add(sun, sun.target);
	const meshes: Mesh[] = [];
	const leases: { release: () => void }[] = [];
	const add = (desc: StandardMaterialDescriptor, geometry: Mesh['geometry'], x: number, rotX = 0) => {
		const lease = store.acquire(desc);
		leases.push(lease);
		const mesh = new Mesh(geometry, lease.material);
		mesh.position.set(x, 0, 0);
		mesh.rotation.x = rotX;
		scene.add(mesh);
		meshes.push(mesh);
	};
	add(descriptorFor(CRAFT_SURFACE_SPECIMENS.timber, solidWoodContextForEntity({ id: 'plank', kind: 'primitive', primitive: 'box' }, [0.5, 0.5, 0.12])), new BoxGeometry(0.5, 0.5, 0.12), -1.2, -0.5);
	add(descriptorFor(CRAFT_SURFACE_SPECIMENS.brass), new CylinderGeometry(0.2, 0.2, 0.6, 96), -0.4);
	add(descriptorFor(CRAFT_SURFACE_SPECIMENS.ceramic), new SphereGeometry(0.26, 96, 48), 0.4);
	add(descriptorFor(CRAFT_SURFACE_SPECIMENS.textile), new PlaneGeometry(0.55, 0.55), 1.2, -0.7);
	const artwork = new Mesh(new PlaneGeometry(0.8, 0.5), new MeshStandardNodeMaterial({ map: artworkTexture(), roughness: 0.8 }));
	artwork.position.set(0, 0.75, -0.6);
	scene.add(artwork);
	const camera = new PerspectiveCamera(36, 800 / 420, 0.1, 20);
	camera.position.set(0, 0.6, 3.4);
	camera.lookAt(0, 0.15, 0);
	return { scene, camera, meshes, leases, artwork };
}

async function artworkPreservation(readLinear: ReadLinear) {
	const { scene, camera, meshes, leases, artwork } = swatchScene();
	const alone = new Scene();
	alone.add(...scene.children.filter((o) => !(o instanceof Mesh) || o === artwork).map((o) => o.clone()));
	const view = new PerspectiveCamera(20, 1, 0.1, 20);
	view.position.set(0, 0.75, 1.4);
	view.lookAt(0, 0.75, -0.6);
	const a = await readLinear(alone, view, 64, 64);
	const b = await readLinear(scene, view, 64, 64);
	let maxDelta = 0;
	for (let i = 0; i < a.length; i += 1) maxDelta = Math.max(maxDelta, Math.abs(a[i]! - b[i]!));
	for (const lease of leases) lease.release();
	void camera;
	void meshes;
	return { maxDelta };
}

async function timeFrames(renderer: WebGPURenderer, readLinear: ReadLinear, material: Material, n: number) {
	const scene = new Scene();
	scene.add(new HemisphereLight(0xffffff, 0x222222, 0.6));
	const sun = new DirectionalLight(0xffffff, 2);
	sun.position.set(1, 2, 3);
	scene.add(sun, sun.target);
	const geometry = new SphereGeometry(0.04, 48, 24);
	for (let i = 0; i < n; i += 1) {
		const m = new Mesh(geometry, material);
		m.position.set(((i % 16) - 7.5) * 0.1, (Math.floor(i / 16) - 7.5) * 0.1, 0);
		scene.add(m);
	}
	const cam = new PerspectiveCamera(40, 1, 0.1, 10);
	cam.position.set(0, 0, 2.2);
	const c0 = performance.now();
	await renderer.compileAsync(scene, cam);
	const compileMs = performance.now() - c0;
	await readLinear(scene, cam, 512, 512);
	const t0 = performance.now();
	const frames = 20;
	for (let f = 0; f < frames; f += 1) await readLinear(scene, cam, 512, 512);
	geometry.dispose();
	return { compileMs, frameMs: (performance.now() - t0) / frames };
}

async function costs(renderer: WebGPURenderer, readLinear: ReadLinear) {
	const out: Record<string, unknown> = {};
	out.standardBaseline = await timeFrames(renderer, readLinear, new MeshStandardNodeMaterial({ color: 0xb8ad9c, roughness: 0.3 }), 256);
	for (const name of ['ceramic', 'brass', 'textile', 'timber'] as const) {
		const lease = store.acquire(descriptorFor(CRAFT_SURFACE_SPECIMENS[name]));
		out[name] = await timeFrames(renderer, readLinear, lease.material, 256);
		lease.release();
	}
	// An authoring edit: plan + key + construct for a new anisotropy, then its first compile.
	const e0 = performance.now();
	const editDesc = descriptorFor({ ...CRAFT_SURFACE_SPECIMENS.brass, anisotropy: -0.4 });
	const edited = store.acquire(editDesc);
	const planMs = performance.now() - e0;
	const scene = new Scene();
	scene.add(new Mesh(new SphereGeometry(0.2, 32, 16), edited.material));
	scene.add(new DirectionalLight());
	const c0 = performance.now();
	await renderer.compileAsync(scene, new PerspectiveCamera());
	const r0 = performance.now();
	const again = store.acquire(editDesc);
	const reuseMs = performance.now() - r0;
	out.edit = { planAndConstructMs: planMs, compileMs: r0 - c0, reuseAcquireMs: reuseMs, reusedSameMaterial: again.material === edited.material };
	again.release();
	edited.release();
	return out;
}

async function run(): Promise<Record<string, unknown>> {
	const t0 = performance.now();
	const requested = new URLSearchParams(window.location.search).get('backend') === 'webgl2' ? 'webgl2' : 'webgpu';
	const renderer = new WebGPURenderer({ antialias: false, forceWebGL: requested === 'webgl2' });
	renderer.setSize(800, 420);
	renderer.setPixelRatio(1);
	document.body.appendChild(renderer.domElement);
	await renderer.init();
	const backend = (renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend ? 'webgl2' : 'webgpu';
	const readLinear = createLinearReader(renderer, backend === 'webgl2');
	{
		const scene = new Scene();
		const probe = new Mesh(new PlaneGeometry(0.4, 0.2), new MeshBasicNodeMaterial({ color: 0xffffff }));
		probe.position.set(0, 0.1, 0);
		scene.add(probe);
		const cam = new OrthographicCamera(-0.2, 0.2, 0.2, -0.2, 0.1, 10);
		cam.position.set(0, 0, 1);
		const px = await readLinear(scene, cam, 16, 16);
		if (!(px[(2 * 16 + 8) * 4]! > 0.5 && px[(13 * 16 + 8) * 4]! < 0.5)) throw new Error('readback orientation probe failed');
	}

	const parity = await rasterParity(readLinear);
	const albedo = albedoBoundary();
	const capture = await captureProbe(readLinear);
	const sphereLeases = (['timber', 'brass', 'ceramic', 'textile'] as const).map((name) => ({ name, recipe: CRAFT_SURFACE_SPECIMENS[name], lease: store.acquire(descriptorFor(CRAFT_SURFACE_SPECIMENS[name])) }));
	const spheres = await sphereComparison(
		readLinear,
		sphereLeases.map((s) => ({ name: s.name, recipe: s.recipe, material: s.lease.material })),
	);
	for (const s of sphereLeases) s.lease.release();
	const artwork = await artworkPreservation(readLinear);
	const cost = await costs(renderer, readLinear);

	// Shared lighting: one prefiltered interior environment plus one key light, for every swatch.
	const frames: Record<string, string> = { 'spheres-raster-physical-diff': spheres.png };
	{
		const { scene, camera, leases } = swatchScene();
		const pmrem = new PMREMGenerator(renderer as never);
		const room = new RoomEnvironment();
		const environment = pmrem.fromScene(room as never, 0.04);
		scene.environment = environment.texture;
		scene.environmentIntensity = 0.3;
		for (const o of [...scene.children]) if (o instanceof HemisphereLight) scene.remove(o);
		scene.background = new Color(0x1d1f22);
		renderer.toneMapping = ACESFilmicToneMapping;
		renderer.outputColorSpace = SRGBColorSpace;
		const grab = async (name: string, cam: Camera) => {
			await renderer.render(scene, cam);
			frames[name] = renderer.domElement.toDataURL('image/png').slice('data:image/png;base64,'.length);
		};
		await grab('swatches', camera);
		const brass = new PerspectiveCamera(30, 800 / 420, 0.01, 10);
		brass.position.set(-0.4, 0.1, 0.9);
		brass.lookAt(-0.4, 0, 0);
		await grab('brass-close', brass);
		const textile = new PerspectiveCamera(30, 800 / 420, 0.001, 10);
		textile.position.set(1.2, 0.04, 0.05);
		textile.lookAt(1.2, 0, 0);
		await grab('textile-close', textile);
		const wood = new PerspectiveCamera(30, 800 / 420, 0.01, 10);
		wood.position.set(-1.2, 0.15, 0.45);
		wood.lookAt(-1.2, 0, 0);
		await grab('timber-close', wood);
		for (const lease of leases) lease.release();
		environment.dispose();
		room.dispose();
		pmrem.dispose();
	}

	const p = parity.results as Record<string, { relP50: number; relP99: number; relMax: number }>;
	const checks = {
		// Ceramic's coat peak (α = 0.0036) sits at n·h → 1 where ΔD/D ≈ 4ε/α²: fp32 spacing
		// below 1 (6e-8) bounds it at 1.8 %, so the peak gate is 0.5 % and the rest 0.2 %.
		uniformParity: ['ceramic', 'ceramic-anisotropic', 'brass', 'brass-rotated'].every((k) => p[k]!.relP50 < 0.002 && p[k]!.relMax < 0.005),
		proceduralParity: ['textile', 'textile-distant', 'timber'].every((k) => p[k]!.relP99 < 0.01),
		captureContract: capture.maxRelativeError < 0.01,
		artworkUnchanged: artwork.maxDelta === 0,
		// Uncoated lobes (and the filtered cloth at distance): raster hemispherical albedo within 0.05 of the physical BSDF off grazing.
		uncoatedAlbedoBoundary: (['ceramic-anisotropic', 'brass', 'brass-rotated', 'textile-distant'] as const).every((k) =>
			(albedo[k] as { theta: number; raster: number; physical: number }[]).every((r) => r.theta > 1.3 || Math.abs(r.raster - r.physical) < 0.05),
		),
		editReusesMaterial: (cost.edit as { reusedSameMaterial: boolean }).reusedSameMaterial,
	};
	store.dispose();
	renderer.dispose();
	return { backend, elapsedMs: Math.round(performance.now() - t0), checks, parity: parity.results, approximation: { directional: parity.approx, albedo, spheres: spheres.bands }, capture, artwork, cost, frames };
}

declare global {
	interface Window {
		c2Qual: { run: () => Promise<Record<string, unknown>> };
	}
}

window.c2Qual = { run };
