/**
 * C2 · matched swatch comparison: each specimen on a sphere under one unit
 * directional light, rendered by the production raster material (linear FP32)
 * and by the physical CPU BSDF (`evaluateCraftBsdf`) on the same evaluated
 * point. The image shows raster | physical | signed difference per row, so the
 * coat/sheen and grazing-energy differences are visible, and the numbers split
 * the disc into a centre (n·v ≥ 0.7) and a rim (n·v < 0.3) band.
 */
import { DirectionalLight, Mesh, OrthographicCamera, Scene, SphereGeometry, type Camera } from 'three/webgpu';
import {
	deriveSolidWoodVariation,
	evaluateCraftBsdf,
	evaluateCraftPoint,
	resolveMaterialFrame,
	resolveSolidWoodSeedKey,
	toShadingFrame,
	type CraftSurfaceRecipe,
} from '@portfolio/project-model/materials';
import type { Material } from 'three/webgpu';

type V3 = [number, number, number];
type ReadLinear = (scene: Scene, camera: Camera, w: number, h: number) => Promise<Float32Array>;

const N = 96;
const RADIUS = 0.05;
const LIGHT: V3 = (() => {
	const l: V3 = [0.55, 0.45, 0.7];
	const n = Math.hypot(...l);
	return [l[0] / n, l[1] / n, l[2] / n];
})();

function physicalPixel(recipe: CraftSurfaceRecipe, x: number, y: number, step: number): V3 | null {
	const z2 = RADIUS * RADIUS - x * x - y * y;
	if (z2 <= 0) return null;
	const z = Math.sqrt(z2);
	const normal: V3 = [x / RADIUS, y / RADIUS, z / RADIUS];
	const stock = recipe.substrate.kind === 'timber' ? recipe.substrate.wood.stockFrame : recipe.frame!;
	const frame = resolveMaterialFrame(stock, undefined);
	const variation =
		recipe.substrate.kind === 'timber'
			? deriveSolidWoodVariation(recipe.substrate.wood, resolveSolidWoodSeedKey(frame, undefined))
			: undefined;
	// Screen-space footprint of one pixel on the sphere (ortho view along −z).
	const dPdx: V3 = [step, 0, (-x / z) * step];
	const dPdy: V3 = [0, -step, (y / z) * step];
	const point = evaluateCraftPoint({
		recipe,
		frame,
		position: [x, y, z],
		normal,
		dPdx,
		dPdy,
		...(variation === undefined ? {} : { variation }),
	});
	const wi = toShadingFrame(point, LIGHT);
	const wo = toShadingFrame(point, [0, 0, 1]);
	const f = evaluateCraftBsdf(point.bsdf, wi, wo);
	const cos = Math.max(0, normal[0] * LIGHT[0] + normal[1] * LIGHT[1] + normal[2] * LIGHT[2]);
	return [f[0] * cos, f[1] * cos, f[2] * cos];
}

const display = (v: number) => {
	const t = v / (1 + v);
	return Math.round(255 * (t <= 0.0031308 ? 12.92 * t : 1.055 * t ** (1 / 2.4) - 0.055));
};

export async function sphereComparison(
	readLinear: ReadLinear,
	specimens: readonly { readonly name: string; readonly recipe: CraftSurfaceRecipe; readonly material: Material }[],
): Promise<{ readonly png: string; readonly bands: Record<string, unknown> }> {
	const canvas = document.createElement('canvas');
	canvas.width = N * 3;
	canvas.height = N * specimens.length;
	const ctx = canvas.getContext('2d')!;
	const image = ctx.createImageData(canvas.width, canvas.height);
	const bands: Record<string, unknown> = {};
	const camera = new OrthographicCamera(-RADIUS * 1.05, RADIUS * 1.05, RADIUS * 1.05, -RADIUS * 1.05, 0.01, 1);
	camera.position.set(0, 0, 0.5);
	const step = (2 * RADIUS * 1.05) / N;
	for (const [row, s] of specimens.entries()) {
		const scene = new Scene();
		const geometry = new SphereGeometry(RADIUS, 384, 192);
		scene.add(new Mesh(geometry, s.material));
		const light = new DirectionalLight(0xffffff, 1);
		light.position.set(...LIGHT);
		scene.add(light, light.target);
		const gpu = await readLinear(scene, camera, N, N);
		const acc = { centre: { raster: 0, physical: 0 }, rim: { raster: 0, physical: 0 } };
		for (let py = 0; py < N; py += 1) {
			for (let px = 0; px < N; px += 1) {
				const x = -RADIUS * 1.05 + (px + 0.5) * step;
				const y = RADIUS * 1.05 - (py + 0.5) * step;
				const phys = physicalPixel(s.recipe, x, y, step);
				const g = 4 * (py * N + px);
				const raster: V3 = phys === null ? [0, 0, 0] : [gpu[g]!, gpu[g + 1]!, gpu[g + 2]!];
				const p = phys ?? [0, 0, 0];
				const nz = Math.sqrt(Math.max(0, 1 - (x * x + y * y) / (RADIUS * RADIUS)));
				// Keep a one-pixel margin off the silhouette, where coverage differs.
				if (phys !== null && Math.hypot(x, y) < RADIUS - 1.5 * step) {
					const band = nz >= 0.7 ? acc.centre : nz < 0.3 ? acc.rim : null;
					if (band !== null) {
						band.raster += raster[1];
						band.physical += p[1];
					}
				}
				for (const [col, rgb] of [raster, p].entries()) {
					const o = 4 * ((row * N + py) * canvas.width + col * N + px);
					image.data[o] = display(rgb[0]);
					image.data[o + 1] = display(rgb[1]);
					image.data[o + 2] = display(rgb[2]);
					image.data[o + 3] = 255;
				}
				const d = raster[1] - p[1];
				const o = 4 * ((row * N + py) * canvas.width + 2 * N + px);
				image.data[o] = Math.min(255, Math.round(Math.max(0, d) * 1200));
				image.data[o + 1] = 0;
				image.data[o + 2] = Math.min(255, Math.round(Math.max(0, -d) * 1200));
				image.data[o + 3] = 255;
			}
		}
		bands[s.name] = {
			centreRasterOverPhysical: acc.centre.raster / acc.centre.physical,
			rimRasterOverPhysical: acc.rim.raster / acc.rim.physical,
		};
		geometry.dispose();
	}
	ctx.putImageData(image, 0, 0);
	return { png: canvas.toDataURL('image/png').slice('data:image/png;base64,'.length), bands };
}
