import type { FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import { triple } from './clouds';
export type Fog = readonly FogVolume[] | undefined;
export function rayBeer(fog: Fog, row: import('../diffuse/exchange').RayRow, k: number) {
	if (!fog?.length) return 1;
	return Math.exp(
		-fogDepth(
			fog,
			triple((i) => row.origin[k * 3 + i]!),
			triple((i) => row.direction[k * 3 + i]!),
			row.distance[k]!,
		),
	);
}
export function interval(v: FogVolume, origin: Vec3, d: Vec3, far: number) {
	const c = Math.cos(v.yaw),
		s = Math.sin(v.yaw);
	const rotate = ([x, y, z]: Vec3) => [x * c - z * s, y, x * s + z * c];
	const o = rotate(triple((k) => origin[k]! - v.center[k]!)),
		dir = rotate(d);
	let start = 0,
		end = far;
	for (let k = 0; k < 3; k++) {
		const h = v.halfSize[k]!,
			p = o[k]!,
			u = dir[k]!;
		if (!u) {
			if (Math.abs(p) >= h) return null;
			continue;
		}
		const a = (-h - p) / u,
			b = (h - p) / u;
		start = Math.max(start, Math.min(a, b));
		end = Math.min(end, Math.max(a, b));
		if (start >= end) return null;
	}
	return { start, end, v };
}
export function ordered(volumes: readonly FogVolume[]) {
	if (volumes.length > 32 || new Set(volumes.map((v) => v.id)).size !== volumes.length)
		throw new RangeError('fog occurrence budget or duplicate ID');
	return [...volumes].sort((a, b) => (a.id < b.id ? -1 : 1));
}
export function fogDepth(volumes: readonly FogVolume[], o: Vec3, d: Vec3, far = Infinity) {
	let tau = 0;
	for (const v of volumes) {
		const hit = interval(v, o, d, far);
		if (hit) tau += (hit.end - hit.start) * v.density;
	}
	return tau;
}
