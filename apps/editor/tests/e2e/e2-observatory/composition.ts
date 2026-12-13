/**
 * Local media composed with E1 over separated banks, where E1's own
 * in-scatter between and behind the banks is not negligible.
 *
 * The reference is the independent CPU ordered-interval march with E1 as its
 * `air` segments, read from the same aerial table on the CPU
 * (`sampleAerialTable`), over the known unlit floor radiance. It differs from
 * `accuracy.ts`, which composes over the fog-free pixel and so cancels E1.
 *
 * - `absorbing`: albedo 0. The pixel is E1 attenuated by the banks, so any
 *   error is composition alone: E1 in-scatter in the clear air between the
 *   banks must carry the near bank's extinction.
 * - `scattering`: the same banks scattering the Sun and sky as well. The
 *   difference from `absorbing` isolates the banks' own in-scatter
 *   (`ownInScatterError`), whose error belongs to the accepted shared-budget
 *   grid (19³ per occurrence here), not to composition.
 * - `e1`: the fog-free pixel against the CPU E1 composite, bounding what the
 *   table's half-float realization contributes to the two cases above.
 */
import {
	FloatType,
	Mesh,
	MeshBasicNodeMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	RenderTarget,
	Scene,
	Vector3,
	type WebGPURenderer,
} from 'three/webgpu';
import type { FogVolume } from '@portfolio/project-model/units';
import type { resolveGeographicOpticalProduct } from '$lib/render/geographic-environment';
import { createAerialPerspective } from '$lib/render/aerial-perspective';
import { sampleAerialTable } from '$lib/render/atmosphere/spectral/aerial';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { bakeWeather } from '$lib/render/weather/bake';
import { march, type Segment } from '$lib/render/weather/media';
import { fogView } from '$lib/render/weather/playback';

type Product = ReturnType<typeof resolveGeographicOpticalProduct>;
type Vec3 = readonly [number, number, number];
const SIZE = 64;
const HEIGHT = 30;
const FLOOR = 3000;
const SURFACE: Vec3 = [2000, 1800, 1600];

// A near slab every floor ray crosses, 380 m of clear air, then a ground bank.
const banks = (albedo: Vec3): FogVolume[] => [
	{ id: 'near', center: [0, 20, 80], halfSize: [400, 20, 10], density: 0.12, g: 0.6, albedo, yaw: 0 },
	{ id: 'far', center: [0, 10, 500], halfSize: [900, 10, 30], density: 0.03, g: 0.3, albedo, yaw: 0 },
];
// Sun and sky, which a 24³ grid over these banks resolves; a point lamp inside
// an 800 m bank is the declared undersampling limit, qualified in `accuracy.ts`.
const lights: DiffuseLight[] = [
	{ kind: 'distant', key: 'sun', direction: [0.3, 0.8, -0.52], irradiance: [2000, 1900, 1700] },
];
const skyIrradiance: Vec3 = [3000, 3200, 3600];

function stats(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
	return { n: values.length, p95: at(0.95), max: sorted.at(-1) ?? 0 };
}

export async function fogComposition(renderer: WebGPURenderer, backend: string, product: Product) {
	const scene = new Scene();
	const camera = new PerspectiveCamera(50, 1, 0.1, 2 * FLOOR);
	camera.position.set(0, HEIGHT, 0);
	camera.lookAt(0, 0, 600);
	camera.updateMatrixWorld();
	const material = new MeshBasicNodeMaterial();
	material.color.setRGB(...SURFACE);
	const floor = new Mesh(new PlaneGeometry(2 * FLOOR, 2 * FLOOR), material);
	floor.rotation.x = -Math.PI / 2;
	floor.updateMatrixWorld();
	scene.add(floor);
	const optical = new OpticalScene();
	const { update } = await createOpticalCapture()(
		[floor],
		{ project: 'e2-composition', acceptance: 1, assets: 0, source: 1 },
		null,
	);
	if (optical.install(update).status !== 'installed') throw Error('capture');
	const views = { auto: fogView(), always: fogView({ refine: 'always' }) };
	const aerials = Object.fromEntries(
		Object.entries(views).map(([name, bank]) => [
			name,
			createAerialPerspective({
				table: product.aerial,
				groundRadiance: product.groundRadiance,
				siteElevationMeters: 70,
				storageExponent: 0,
				bank,
			}),
		]),
	) as Record<keyof typeof views, ReturnType<typeof createAerialPerspective>>;
	for (const bank of Object.values(views)) bank.updateCamera(camera);

	async function render(name: keyof typeof views) {
		renderer.setSize(SIZE, SIZE);
		Object.assign(scene, { fogNode: aerials[name].fogNode });
		const target = new RenderTarget(SIZE, SIZE, { type: FloatType });
		renderer.setRenderTarget(target);
		renderer.render(scene, camera);
		const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, SIZE, SIZE)) as Float32Array;
		const pixels = new Float32Array(SIZE * SIZE * 4);
		for (let y = 0; y < SIZE; y++) {
			const row = backend === 'webgl2' ? SIZE - 1 - y : y;
			pixels.set(raw.subarray(row * SIZE * 4, (row + 1) * SIZE * 4), y * SIZE * 4);
		}
		renderer.setRenderTarget(null);
		target.dispose();
		return pixels;
	}

	const inverse = camera.projectionMatrixInverse.clone().premultiply(camera.matrixWorld);
	const o = camera.position.toArray() as unknown as Vec3;
	// E1 from the camera, as the GPU reads it: height above the site ground.
	const e1 = (d: Vec3, t: number) => sampleAerialTable(product.aerial, HEIGHT, d, t);
	function air(d: Vec3) {
		return (a: number, b: number): Segment => {
			const front = e1(d, a),
				back = e1(d, b);
			const T = [0, 1, 2].map((k) => back.transmittance[k]! / Math.max(1e-30, front.transmittance[k]!));
			const S = [0, 1, 2].map(
				(k) => (back.inScatter[k]! - front.inScatter[k]!) / Math.max(1e-30, front.transmittance[k]!),
			);
			return { T: T as unknown as Vec3, S: S as unknown as Vec3 };
		};
	}

	const base = await render('auto');
	const e1Error: number[] = [];
	const rays: { i: number; d: Vec3; far: number }[] = [];
	for (let y = 0; y < SIZE; y++)
		for (let x = 0; x < SIZE; x++) {
			const v = new Vector3((2 * (x + 0.5)) / SIZE - 1, 1 - (2 * (y + 0.5)) / SIZE, 0.5)
				.applyMatrix4(inverse)
				.sub(camera.position)
				.normalize();
			if (!(v.y < 0)) continue;
			const far = -HEIGHT / v.y;
			const hit = camera.position.clone().addScaledVector(v, far);
			if (Math.abs(hit.x) > FLOOR || Math.abs(hit.z) > FLOOR) continue;
			const d = v.toArray() as unknown as Vec3;
			const i = 4 * (y * SIZE + x);
			rays.push({ i, d, far });
			const { transmittance: T, inScatter: S } = e1(d, far);
			const ref = [0, 1, 2].map((k) => T[k]! * SURFACE[k]! + S[k]!);
			e1Error.push(
				Math.max(...[0, 1, 2].map((k) => Math.abs(base[i + k]! - ref[k]!))) / Math.max(...ref),
			);
		}

	const cases: Record<string, unknown> = {};
	// Absorbing pixels, GPU and reference: the scattering case minus these is the
	// banks' own in-scatter, since both share every E1 and extinction term.
	const absorbed = new Map<string, Float32Array | number[][]>();
	for (const [name, albedo] of [
		['absorbing', [0, 0, 0]],
		['scattering', [0.9, 0.85, 0.8]],
	] as const) {
		const volumes = banks(albedo);
		const baked = await bakeWeather(
			optical,
			{ key: 'e2-composition', sky: null, lights, fog: volumes, skyIrradiance },
			new Set(),
			true,
			async () => false,
		);
		for (const view of Object.values(views)) view.set(baked?.fog);
		const images = { auto: await render('auto'), always: await render('always') };
		for (const view of Object.values(views)) view.set(undefined);
		const world = {
			scene: optical,
			volumes,
			lights,
			diffuse: skyIrradiance.map((v) => v / Math.PI) as unknown as Vec3,
		};
		const error = { auto: [] as number[], always: [] as number[] };
		// E1 in-scatter in the clear gap, after the near bank, over the pixel.
		const gapShare: number[] = [];
		const local: number[] = [];
		const refs: number[][] = [];
		for (const [r, { i, d, far }] of rays.entries()) {
			const segment = march({ ...world, air: air(d) }, o, d, far, 32);
			const ref = [0, 1, 2].map((k) => segment.S[k]! + segment.T[k]! * SURFACE[k]!);
			refs.push(ref);
			const gpu0 = absorbed.get('always') as Float32Array | undefined;
			const ref0 = (absorbed.get('refs') as number[][] | undefined)?.[r];
			if (gpu0 && ref0) {
				const own = [0, 1, 2].map((k) => ref[k]! - ref0[k]!);
				const e = [0, 1, 2].map((k) => Math.abs(images.always[i + k]! - gpu0[i + k]! - own[k]!));
				// Rays that end before the near bank carry none.
				if (Math.max(...own) > 1e-3 * Math.max(...ref)) local.push(Math.max(...e) / Math.max(...own));
			}
			const scale = Math.max(...ref);
			for (const label of ['auto', 'always'] as const) {
				const image = images[label];
				error[label].push(
					Math.max(...[0, 1, 2].map((k) => Math.abs(image[i + k]! - ref[k]!))) / scale,
				);
			}
			if (far > 470) {
				const gap = air(d)(90, 470);
				gapShare.push(gap.S[1]! * e1(d, 90).transmittance[1]! / ref[1]!);
			}
		}
		if (!absorbed.size) absorbed.set('always', images.always).set('refs', refs);
		cases[name] = {
			radianceError: { auto: stats(error.auto), always: stats(error.always) },
			gapInScatterOverPixel: stats(gapShare),
			...(local.length ? { ownInScatterError: stats(local) } : {}),
		};
	}
	for (const view of Object.values(views)) view.dispose();
	for (const aerial of Object.values(aerials)) aerial.dispose();
	floor.geometry.dispose();
	material.dispose();
	type Case = { radianceError: Record<string, { p95: number; max: number }> };
	const read = cases as Record<'absorbing' | 'scattering', Case>;
	const e1Stats = stats(e1Error);
	// Composition alone (absorbing) is held tight; the scattering case adds the
	// shared 24³ grid's own in-scatter error (the bake's declared resolution).
	const within = (c: Case, p95: number, max: number) =>
		Object.values(c.radianceError).every((s) => s.p95 <= p95 && s.max <= max);
	const qualified =
		e1Stats.p95 <= 0.01 && within(read.absorbing, 0.01, 0.02) && within(read.scattering, 0.05, 0.08);
	return { pixels: rays.length, e1: e1Stats, cases, qualified };
}
