import { fogFitsGrid, type FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { DiffuseSources } from '../diffuse/types';
import { triple } from './clouds';
import { ordered } from './bounds';
import { incidentSource, visibility } from './media';

export type WeatherBank = {
	fog?: { min: Vec3; size: Vec3; n: number; data: Float32Array };
	rain?: { min: Vec3; size: Vec3; n: number; data: Float32Array; amount: number };
};
export function precipitation(scene: OpticalScene, p: Vec3) {
	const t = visibility(scene, [p[0], p[1] + 1e-5, p[2]], [0, 1, 0]);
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
					if (r.status !== 'incident') throw new Error('uncertain precipitation');
					data[x + n * z] = r.hit?.position[1] ?? min[1] - 1;
				}
			}
			bank.rain = { min, size, n, data, amount };
		}
	}
	if (volumes.length) {
		if (!fogFitsGrid(volumes)) throw new RangeError('Fog spatial sampling budget exceeded');
		const { min, size } = domain(
			volumes.map((v) => {
				const [x, y, z] = v.halfSize,
					c = Math.abs(Math.cos(v.yaw)),
					s = Math.abs(Math.sin(v.yaw));
				return { center: v.center, halfSize: [x * c + z * s, y, x * s + z * c] as Vec3 };
			}),
		);
		const n = fine ? 24 : 10,
			data = new Float32Array(n * n * n * 4 * 6);
		const diffuse = triple((i) => (sources.skyIrradiance?.[i] ?? 0) / Math.PI);
		const world = { scene, volumes, weather, diffuse, lights: sources.lights };
		for (let z = 0; z < n; z++) {
			if (await checkpoint()) return;
			for (let y = 0; y < n; y++)
				for (let x = 0; x < n; x++) {
					const p = triple((i) => min[i]! + (size[i]! * ([x, y, z][i]! + 0.5)) / n);
					const active = volumes.filter((v) => contains(v, p));
					if (!active.length) continue;
					const j = incidentSource(world, active, p, [
						[1, 0, 0],
						[-1, 0, 0],
						[0, 1, 0],
						[0, -1, 0],
						[0, 0, 1],
						[0, 0, -1],
					]);
					const extinction = active.reduce((s, v) => s + v.density, 0);
					j.forEach((rgb, face) => {
						data.set([...rgb, extinction], 4 * (x + n * (y + n * (z + n * face))));
					});
				}
		}
		bank.fog = { min, size, n, data };
	}
	return bank;
}
function contains(v: FogVolume, p: Vec3) {
	const x = p[0] - v.center[0],
		z = p[2] - v.center[2],
		c = Math.cos(v.yaw),
		s = Math.sin(v.yaw);
	return (
		Math.abs(c * x - s * z) <= v.halfSize[0] &&
		Math.abs(p[1] - v.center[1]) <= v.halfSize[1] &&
		Math.abs(s * x + c * z) <= v.halfSize[2]
	);
}
