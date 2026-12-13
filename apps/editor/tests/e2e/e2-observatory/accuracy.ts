/**
 * GPU local-media reconstruction against the independent CPU ordered-interval
 * march (`media.march`, 32 steps per segment, exact HG mixture per sample),
 * the refinement coverage of the half-resolution estimate, and measured cost.
 *
 * The comparison isolates local media: the reference composes the CPU segment
 * over the same pixel rendered without fog, so E1 contributes equally to both
 * sides except for its in-scatter inside the banks (well below the reported
 * error at these 2–30 m paths in scene-linear units).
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
import type { DiffuseLight } from '$lib/render/diffuse/types';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { bakeWeather } from '$lib/render/weather/bake';
import { march } from '$lib/render/weather/media';
import { FOG_REFINE, fogView } from '$lib/render/weather/playback';

type Product = ReturnType<typeof resolveGeographicOpticalProduct>;
type Vec3 = readonly [number, number, number];
const SIZE = 64;
const COST_SIZE = 512;
const FLOOR = 30;
const box = (
	id: string,
	center: Vec3,
	halfSize: Vec3,
	density: number,
	g: number,
	albedo: Vec3,
	yaw = 0,
): FogVolume => ({ id, center, halfSize, density, g, albedo, yaw });
export const CASES: Record<string, FogVolume[]> = {
	// Raised above the floor: rays reach the surface behind every bank.
	single: [box('a', [0, 1.4, 2], [2, 1, 2], 0.4, 0.6, [0.9, 0.8, 0.7])],
	unlike: [
		box('a', [0, 1.4, 2], [2, 1, 2], 0.4, 0.6, [0.9, 0.8, 0.7]),
		box('b', [0.5, 1.3, 2.5], [1.5, 0.8, 1.5], 0.8, -0.3, [0.3, 0.5, 0.9], 0.4),
	],
	// Resting on the floor: the surface lies inside the bank.
	grounded: [box('g', [0, 1, 2], [2, 1, 2], 0.4, 0.6, [0.9, 0.8, 0.7])],
	separated: [
		box('t1', [-2, 1, 3], [0.05, 1, 3], 4, 0.5, [0.9, 0.9, 0.9], 0.7),
		box('t2', [2.5, 0.8, 7], [2, 0.6, 0.08], 3, 0.2, [0.8, 0.8, 1], -0.3),
		box('t3', [0, 1.5, 24], [4, 1.5, 0.5], 0.6, 0.85, [1, 0.9, 0.8]),
	],
	dense: [box('d', [0, 1, 2], [1.5, 1, 1.5], 6, 0.8, [0.95, 0.95, 0.95])],
};
const lights: DiffuseLight[] = [
	{ kind: 'point', key: 'lamp', position: [0.5, 3.5, 2], intensity: [3000, 2600, 2200] },
	{
		kind: 'distant',
		key: 'sun',
		direction: [0.3, 0.8, -0.52],
		irradiance: [2000, 1900, 1700],
	},
];
const skyIrradiance: Vec3 = [3000, 3200, 3600];

function stats(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
	return {
		n: values.length,
		mean: values.reduce((s, v) => s + v, 0) / Math.max(1, values.length),
		p95: at(0.95),
		max: sorted.at(-1) ?? 0,
	};
}

export async function fogAccuracy(renderer: WebGPURenderer, backend: string, product: Product) {
	const scene = new Scene();
	const camera = new PerspectiveCamera(50, 1, 0.1, 200);
	camera.position.set(0, 1.6, -6);
	camera.lookAt(0, 0.6, 6);
	camera.updateMatrixWorld();
	const material = new MeshBasicNodeMaterial();
	material.color.setRGB(2000, 1800, 1600);
	const floor = new Mesh(new PlaneGeometry(2 * FLOOR, 2 * FLOOR), material);
	floor.rotation.x = -Math.PI / 2;
	floor.updateMatrixWorld();
	scene.add(floor);
	const optical = new OpticalScene();
	const { update } = await createOpticalCapture()(
		[floor],
		{ project: 'e2-accuracy', acceptance: 1, assets: 0, source: 1 },
		null,
	);
	if (optical.install(update).status !== 'installed') throw Error('capture');

	const views = {
		auto: fogView(),
		always: fogView({ refine: 'always' }),
		// Error against refinement of the chord quadrature alone.
		fixed8: fogView({ refine: 'always', steps: [8, 8] }),
		fixed64: fogView({ refine: 'always', steps: [64, 64] }),
		// The execution WorldEnvironment selects on this backend.
		selected: fogView({ refine: FOG_REFINE[backend as keyof typeof FOG_REFINE] }),
	};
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

	async function render(name: keyof typeof views, size: number, frames = 1) {
		renderer.setSize(size, size);
		Object.assign(scene, { fogNode: aerials[name].fogNode });
		const target = new RenderTarget(size, size, { type: FloatType });
		renderer.setRenderTarget(target);
		const started = performance.now();
		let gpu = 0;
		for (let i = 0; i < frames; i++) {
			renderer.render(scene, camera);
			if (frames > 1) gpu += (await renderer.resolveTimestampsAsync('render')) ?? Number.NaN;
		}
		const raw = (await renderer.readRenderTargetPixelsAsync(
			target,
			0,
			0,
			size,
			size,
		)) as Float32Array;
		const ms = (performance.now() - started) / frames;
		const gpuMs = gpu / frames;
		const pixels = new Float32Array(size * size * 4);
		for (let y = 0; y < size; y++) {
			const row = backend === 'webgl2' ? size - 1 - y : y;
			pixels.set(raw.subarray(row * size * 4, (row + 1) * size * 4), y * size * 4);
		}
		renderer.setRenderTarget(null);
		target.dispose();
		return { pixels, ms, gpuMs };
	}

	const inverse = camera.projectionMatrixInverse.clone().premultiply(camera.matrixWorld);
	function ray(x: number, y: number) {
		const p = new Vector3((2 * (x + 0.5)) / SIZE - 1, 1 - (2 * (y + 0.5)) / SIZE, 0.5)
			.applyMatrix4(inverse)
			.sub(camera.position)
			.normalize();
		const t = p.y < 0 ? -camera.position.y / p.y : Infinity;
		const hit = camera.position.clone().addScaledVector(p, t);
		const onFloor = Number.isFinite(t) && Math.abs(hit.x) < FLOOR && Math.abs(hit.z) < FLOOR;
		return { d: p.toArray() as unknown as Vec3, far: onFloor ? t : null };
	}

	const results: Record<string, unknown> = {};
	let worstAlways = 0;
	let worstAuto = 0;
	for (const [name, volumes] of Object.entries(CASES)) {
		const bank = await bakeWeather(
			optical,
			{ key: 'e2-accuracy', sky: null, lights, fog: volumes, skyIrradiance },
			new Set(),
			true,
			async () => false,
		);
		for (const view of Object.values(views)) view.set(undefined);
		const base = (await render('auto', SIZE)).pixels;
		for (const view of Object.values(views)) view.set(bank?.fog);
		const images = {
			auto: (await render('auto', SIZE)).pixels,
			always: (await render('always', SIZE)).pixels,
			fixed8: (await render('fixed8', SIZE)).pixels,
			fixed64: (await render('fixed64', SIZE)).pixels,
			selected: (await render('selected', SIZE)).pixels,
		};
		const { auto, always } = images;
		const world = {
			scene: optical,
			volumes,
			lights,
			diffuse: skyIrradiance.map((v) => v / Math.PI) as unknown as Vec3,
		};
		const labels = Object.keys(images) as (keyof typeof images)[];
		const error = Object.fromEntries(labels.map((l) => [l, [] as number[]]));
		const relative = Object.fromEntries(labels.map((l) => [l, [] as number[]]));
		const converged: number[] = [];
		let media = 0;
		let refined = 0;
		for (let y = 0; y < SIZE; y++)
			for (let x = 0; x < SIZE; x++) {
				const { d, far } = ray(x, y);
				if (far === null) continue;
				const segment = march(
					world,
					camera.position.toArray() as unknown as Vec3,
					d,
					far,
					32,
				);
				const i = 4 * (y * SIZE + x);
				const ref = [0, 1, 2].map((k) => segment.S[k]! + segment.T[k]! * base[i + k]!);
				const effect = Math.max(...[0, 1, 2].map((k) => Math.abs(ref[k]! - base[i + k]!)));
				if (effect < 1e-3 * Math.max(...ref)) continue;
				media += 1;
				if ([0, 1, 2].every((k) => auto[i + k] === always[i + k])) refined += 1;
				for (const label of labels) {
					const image = images[label];
					const e = Math.max(...[0, 1, 2].map((k) => Math.abs(image[i + k]! - ref[k]!)));
					error[label]!.push(e / effect);
					relative[label]!.push(e / Math.max(...ref));
				}
				// Reference convergence: 32 vs 128 steps per segment, every fourth pixel.
				if ((x + y) % 4 === 0) {
					const fine = march(world, camera.position.toArray() as unknown as Vec3, d, far, 128);
					const finer = [0, 1, 2].map((k) => fine.S[k]! + fine.T[k]! * base[i + k]!);
					converged.push(
						Math.max(...[0, 1, 2].map((k) => Math.abs(finer[k]! - ref[k]!))) / effect,
					);
				}
			}
		const summary = {
			pixels: media,
			refinedFraction: media ? refined / media : 0,
			/** |GPU − reference| over the local media's own change of the pixel. */
			mediaError: Object.fromEntries(labels.map((l) => [l, stats(error[l]!)])),
			/** |GPU − reference| over the pixel radiance. */
			radianceError: Object.fromEntries(labels.map((l) => [l, stats(relative[l]!)])),
			/** |reference(128) − reference(32)| over the media's change. */
			referenceConvergence: stats(converged),
		};
		// Refinement coverage and half-resolution error at presentation size.
		for (const view of Object.values(views)) view.set(undefined);
		const plain = (await render('auto', COST_SIZE)).pixels;
		for (const view of Object.values(views)) view.set(bank?.fog);
		const full = (await render('always', COST_SIZE)).pixels;
		const mixed = (await render('auto', COST_SIZE)).pixels;
		let mediaPixels = 0;
		let fullRate = 0;
		const broadError: number[] = [];
		for (let i = 0; i < plain.length; i += 4) {
			const effect = Math.max(...[0, 1, 2].map((k) => Math.abs(full[i + k]! - plain[i + k]!)));
			if (!(effect > 1e-3 * Math.max(full[i]!, full[i + 1]!, full[i + 2]!))) continue;
			mediaPixels += 1;
			const e = Math.max(...[0, 1, 2].map((k) => Math.abs(mixed[i + k]! - full[i + k]!)));
			if (e === 0) fullRate += 1;
			else broadError.push(e / effect);
		}
		Object.assign(summary, {
			presentation: {
				size: COST_SIZE,
				mediaPixels,
				refinedFraction: mediaPixels ? fullRate / mediaPixels : 0,
				/** Broad pixels: |auto − full rate| over the media's change. */
				broadError: stats(broadError),
			},
		});
		worstAlways = Math.max(worstAlways, stats(error.always!).p95);
		worstAuto = Math.max(worstAuto, stats(error.auto!).p95);
		results[name] = summary;
	}

	// Cost at 512²: GPU render-pass time (timestamp queries; NaN where the
	// backend has none) and wall time per frame, the median of five interleaved
	// 20-frame rounds after warm-up.
	const budget = Array.from({ length: 32 }, (_, i) =>
		box(`b${i}`, [-7 + 2 * (i % 8), 1.2, 1 + 3 * Math.floor(i / 8)], [0.75, 0.8, 1], 0.5, 0.6, [0.9, 0.9, 0.9], 0.1 * i),
	);
	const cost: Record<string, { gpuMs: number; wallMs: number }> = {};
	for (const [label, volumes] of [
		['none', []],
		['separated', CASES.separated!],
		['budget32', budget],
	] as const) {
		const baked = volumes.length
			? await bakeWeather(
					optical,
					{ key: 'e2-accuracy', sky: null, lights, fog: volumes, skyIrradiance },
					new Set(),
					true,
					async () => false,
				)
			: undefined;
		for (const view of Object.values(views)) view.set(baked?.fog);
		// Five interleaved rounds of 20 frames per path; the median of each.
		const paths = ['auto', 'always', 'selected'] as const;
		const rounds = { auto: [], always: [], selected: [] } as Record<
			(typeof paths)[number],
			{ gpuMs: number; ms: number }[]
		>;
		for (const name of paths) await render(name, COST_SIZE, 3);
		for (let round = 0; round < 5; round++)
			for (const name of paths) rounds[name].push(await render(name, COST_SIZE, 20));
		const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;
		for (const name of paths)
			cost[`${label}.${name}`] = {
				gpuMs: +median(rounds[name].map((r) => r.gpuMs)).toFixed(3),
				wallMs: +median(rounds[name].map((r) => r.ms)).toFixed(3),
			};
	}

	for (const view of Object.values(views)) view.dispose();
	for (const aerial of Object.values(aerials)) aerial.dispose();
	floor.geometry.dispose();
	material.dispose();
	// Declared regression bounds (fractions of the media's own change unless noted).
	type Summary = {
		radianceError: Record<string, { p95: number }>;
		referenceConvergence: { p95: number };
		presentation: { refinedFraction: number; broadError: { p95: number; max: number } };
	};
	const read = results as Record<string, Summary>;
	const worstSelected = Math.max(
		...Object.values(results).map(
			(c) => (c as { mediaError: Record<string, { p95: number }> }).mediaError.selected!.p95,
		),
	);
	// The selected execution never costs more than the alternative at the budget.
	const pick = FOG_REFINE[backend as keyof typeof FOG_REFINE];
	const other = pick === 'auto' ? 'always' : 'auto';
	const cheaper = cost['budget32.selected']!.wallMs <= cost[`budget32.${other}`]!.wallMs * 1.05;
	const qualified =
		cheaper &&
		worstSelected <= 0.05 &&
		worstAlways <= 0.05 &&
		worstAuto <= 0.05 &&
		Object.values(read).every(
			(c) =>
				c.referenceConvergence.p95 <= 0.005 &&
				c.presentation.broadError.p95 <= 0.01 &&
				c.presentation.broadError.max <= 0.05,
		) &&
		read.dense!.radianceError.always!.p95 <= 0.1 &&
		read.single!.presentation.refinedFraction < 0.9;
	return {
		cases: results,
		cost,
		worst: { alwaysP95: worstAlways, autoP95: worstAuto, selectedP95: worstSelected },
		selected: { path: pick, cheaper },
		qualified,
	};
}
