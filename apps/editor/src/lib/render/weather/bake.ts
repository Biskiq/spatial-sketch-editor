import type { FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { DiffuseSources } from '../diffuse/types';
import { triple } from './clouds';
import { ordered } from './bounds';
import { incidentSource, visibility } from './media';

export type WeatherBank = {
	/** Per occurrence, in `volumes` order: n³ cells × 6 axial view samples, RGBA. */
	fog?: { n: number; data: Float32Array; volumes: readonly FogVolume[] };
	rain?: { min: Vec3; size: Vec3; n: number; data: Float32Array; amount: number };
	/** Uncertain (grazing coplanar) rays counted as occluded: a dry or shadowed sample. */
	uncertain?: number;
};
const AXES: Vec3[] = [
	[1, 0, 0],
	[-1, 0, 0],
	[0, 1, 0],
	[0, -1, 0],
	[0, 0, 1],
	[0, 0, -1],
];
/** Cells per axis: one shared voxel budget (24³ full, 10³ coarse) across occurrences. */
export function fogResolution(count: number, fine: boolean) {
	const [budget, most, least] = fine ? [24 ** 3, 24, 6] : [10 ** 3, 10, 4];
	return Math.max(least, Math.min(most, Math.floor(Math.cbrt(budget / Math.max(1, count)))));
}
export function precipitation(scene: OpticalScene, p: Vec3, work?: { uncertain: number }) {
	const t = visibility(scene, [p[0], p[1] + 1e-5, p[2]], [0, 1, 0], undefined, work);
	return (t[0] + t[1] + t[2]) / 3;
}
function domain(boxes: { center: Vec3; halfSize: Vec3 }[]) {
	const min = triple((i) => Math.min(...boxes.map((b) => b.center[i]! - b.halfSize[i]!)));
	const size = triple((i) =>
		Math.max(0.01, Math.max(...boxes.map((b) => b.center[i]! + b.halfSize[i]!)) - min[i]!),
	);
	return { min, size };
}
/** V1-only worker products. Rain stores the top exposed height, independently
 * of precipitation amount and material uptake. Fog stores the six axial samples
 * of the HG mixture and the extinction coefficient. */
export async function bakeWeather(
	scene: OpticalScene,
	sources: DiffuseSources,
	wet: Set<string>,
	fine: boolean,
	checkpoint: () => Promise<boolean>,
) {
	const bank: WeatherBank = {};
	const work = { uncertain: 0 };
	const volumes = ordered(sources.fog ?? []);
	const weather = sources.sky?.field.weather;
	const amount = weather?.layer.precipitation ?? 0;
	if (wet.size && amount) {
		const targets = [...scene.occurrences.values()].filter((o) =>
			o.materials.some((m) => m && wet.has(m.id)),
		);
		if (targets.length) {
			const { min, size } = domain(
				targets.map(({ bounds: b }) => ({
					center: triple((i) => (b.max.getComponent(i) + b.min.getComponent(i)) / 2),
					halfSize: triple((i) => (b.max.getComponent(i) - b.min.getComponent(i)) / 2),
				})),
			);
			let top = min[1] + size[1] + 1;
			for (const o of scene.occurrences.values()) top = Math.max(top, o.bounds.max.y + 1);
			const n = fine ? 128 : 32,
				data = new Float32Array(n * n);
			for (let z = 0; z < n; z++) {
				if (z % 8 === 0 && (await checkpoint())) return;
				for (let x = 0; x < n; x++) {
					const origin: Vec3 = [
						min[0] + ((x + 0.5) * size[0]) / n,
						top,
						min[2] + ((z + 0.5) * size[2]) / n,
					];
					const r = queryOpticalScene(scene, {
						kind: 'incident',
						ray: { origin, direction: [0, -1, 0], mip: 0, blockBackfaces: true },
					});
					// Uncertain is sheltered (dry) from the top down, as an occluded V1 ray.
					if (r.status !== 'incident') work.uncertain++;
					data[x + n * z] = r.status !== 'incident' ? top : (r.hit?.position[1] ?? min[1] - 1);
				}
			}
			bank.rain = { min, size, n, data, amount };
		}
	}
	if (volumes.length) {
		// One oriented grid per occurrence, in that occurrence's own box frame,
		// so every valid source is represented whatever its size, rotation or
		// distance from another bank. Each grid holds only its own medium's
		// scattering; the GPU sums coincident grids, which is the scattering-
		// weighted phase mixture, and integrates extinction analytically.
		const n = fogResolution(volumes.length, fine),
			block = n * n * n * 6,
			data = new Float32Array(block * 4 * volumes.length);
		const diffuse = triple((i) => (sources.skyIrradiance?.[i] ?? 0) / Math.PI);
		const world = { scene, volumes, weather, diffuse, lights: sources.lights, work };
		for (const [o, v] of volumes.entries()) {
			const c = Math.cos(v.yaw),
				s = Math.sin(v.yaw);
			for (let z = 0; z < n; z++) {
				if (await checkpoint()) return;
				for (let y = 0; y < n; y++)
					for (let x = 0; x < n; x++) {
						const l = triple((i) => v.halfSize[i]! * ((2 * ([x, y, z][i]! + 0.5)) / n - 1));
						// Inverse of the local rotation used by `interval`.
						const p: Vec3 = [
							v.center[0] + c * l[0] + s * l[2],
							v.center[1] + l[1],
							v.center[2] - s * l[0] + c * l[2],
						];
						const j = incidentSource(world, [v], p, AXES);
						j.forEach((rgb, face) => {
							data.set([...rgb, v.density], 4 * (x + n * (y + n * (z + n * face))) + 4 * block * o);
						});
					}
			}
		}
		bank.fog = { n, data, volumes };
	}
	if (work.uncertain) bank.uncertain = work.uncertain;
	return bank;
}
