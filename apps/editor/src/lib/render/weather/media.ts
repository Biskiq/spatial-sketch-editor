import type { FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { DiffuseLight } from '../diffuse/types';
import { pointAttenuation } from '../diffuse/sources';
import { EMITTER_OFFSET, sampleEmitter } from '../emitters/sampling';
import { interval, ordered, fogDepth } from './bounds';
import { at, dot, hg, shadow, triple, type Weather } from './clouds';

const black: Vec3 = [0, 0, 0];
const white: Vec3 = [1, 1, 1];
export type Segment = { T: Vec3; S: Vec3 };
export const identity: Segment = { T: white, S: black };
export function compose(front: Segment, back: Segment): Segment {
	return {
		T: triple((k) => front.T[k]! * back.T[k]!),
		S: triple((k) => front.S[k]! + front.T[k]! * back.S[k]!),
	};
}
export function integrate(extinction: Vec3, j: Vec3, d: number): Segment {
	return {
		T: triple((k) => Math.exp(-extinction[k]! * d)),
		S: triple(
			(k) => j[k]! * (extinction[k] === 0 ? d : -Math.expm1(-extinction[k]! * d) / extinction[k]!),
		),
	};
}
/**
 * Unoccluded transmission from `o` along `d` (or to `end`). Given `work`, an
 * uncertain query (a grazing coplanar ray) is counted and treated as occluded,
 * as D1's own source and exchange rays are, and the product carries
 * `uncertain-rays`; without it (the CPU reference) uncertainty is refused.
 */
export function visibility(
	scene: OpticalScene,
	o: Vec3,
	d: Vec3,
	end?: Vec3,
	work?: { uncertain: number },
) {
	const result = queryOpticalScene(
		scene,
		end
			? { kind: 'segment', start: o, end, mip: 0, blockBackfaces: true }
			: { kind: 'incident', ray: { origin: o, direction: d, mip: 0, blockBackfaces: true } },
	);
	if (result.status === 'uncertain') {
		if (!work) throw new Error('uncertain medium visibility ' + result.reason);
		work.uncertain++;
		return black;
	}
	if (
		(result.status === 'incident' && result.termination === 'environment') ||
		(result.status === 'segment' && result.termination === 'endpoint')
	)
		return result.transmission;
	return black;
}
export type MediumWorld = {
	scene: OpticalScene;
	volumes: readonly FogVolume[];
	lights: readonly DiffuseLight[];
	weather?: Weather;
	/** Isotropic radiance per band, before local escape. */
	diffuse: Vec3;
	/** E1 interval only, with front transmittance divided out. */
	air?: (start: number, end: number) => Segment;
	/** Counts uncertain visibility as occluded (see `visibility`); absent, it is refused. */
	work?: { uncertain: number };
	/**
	 * Finite-emitter samples per Area for local in-scatter. Uniform area samples
	 * use the shared G1 sampler and one complete grid serves every view direction,
	 * so a finite Area is never replaced by a punctual source here. Default 8; a
	 * CPU reference may raise it.
	 */
	areaSamples?: number;
};
const axes: Vec3[] = [
	[0, 1, 0],
	[1, 0, 0],
	[-1, 0, 0],
	[0, 0, 1],
	[0, 0, -1],
	[0, -1, 0],
];
export function incidentSource(
	world: MediumWorld,
	active: readonly FogVolume[],
	p: Vec3,
	directions: readonly Vec3[],
) {
	const sum = directions.map(() => [0, 0, 0]);
	const add = (
		to: Vec3,
		rgb: Vec3,
		scale: number,
		end?: Vec3,
		isotropic = false,
		shadowed = true,
	) => {
		if (!scale || !rgb.some(Boolean)) return;
		// A finite sample's `end` is its emitter point: the same segment certifies
		// V1 visibility and carries the medium transmittance to that point.
		const t = shadowed ? visibility(world.scene, p, to, end, world.work) : white;
		const far = end ? Math.hypot(end[0] - p[0], end[1] - p[1], end[2] - p[2]) : Infinity;
		const beer = Math.exp(-fogDepth(world.volumes, p, to, far));
		for (const v of active) {
			directions.forEach((d, i) => {
				const factor = v.density * scale * beer * (isotropic ? 1 : hg(v.g, dot(to, d)));
				for (let k = 0; k < 3; k++) sum[i]![k] += factor * v.albedo[k]! * t[k]! * rgb[k]!;
			});
		}
	};
	for (const u of axes) add(u, world.diffuse, 1 / axes.length, undefined, true);
	for (const light of world.lights) {
		if (light.kind === 'distant') {
			add(
				light.direction,
				light.irradiance,
				world.weather ? shadow(world.weather.layer, p, light.direction) : 1,
			);
		} else if (light.kind === 'point') {
			const delta = triple((k) => light.position[k]! - p[k]!),
				len = Math.hypot(...delta);
			if (len === 0) continue;
			const u = triple((k) => delta[k]! / len);
			add(
				u,
				light.intensity,
				pointAttenuation(light, len, u),
				light.position,
				false,
				light.shadow !== false,
			);
		} else if (light.kind === 'rect') {
			// A finite Area contributes its own sampled radiance: uniform by area
			// through the shared G1 sampler, finite V1 visibility to each emitter
			// point, and that segment's medium transmittance. No punctual substitute.
			const count = Math.max(1, Math.min(64, Math.floor(world.areaSamples ?? 8)));
			// A complete divisor grid: every cell is sampled. The nearest square is
			// rounded down to a divisor, so 8 is 2 × 4 rather than an incomplete 3 × 3.
			let columns = Math.max(1, Math.round(Math.sqrt(count)));
			while (columns > 1 && count % columns !== 0) columns--;
			const rows = count / columns;
			for (let i = 0; i < count; i++) {
				const sample = sampleEmitter(
					light.emitter,
					p,
					((i % columns) + 0.5) / columns,
					(Math.floor(i / columns) + 0.5) / rows,
				);
				if (sample === null) continue;
				const scale =
					sample.cosLight / (count * sample.distance * sample.distance * sample.pdfArea);
				// Clamp as the estimator does: a degenerate sample cannot put the
				// finite endpoint behind the receiver.
				const keep = Math.max(0, sample.distance - EMITTER_OFFSET);
				const end: Vec3 = [
					p[0] + sample.direction[0] * keep,
					p[1] + sample.direction[1] * keep,
					p[2] + sample.direction[2] * keep,
				];
				add(sample.direction, light.radiance, scale, end, false, light.shadow);
			}
		} else {
			const exhaustive: never = light;
			void exhaustive;
		}
	}
	return sum;
}
export function march(world: MediumWorld, o: Vec3, d: Vec3, far: number, steps = 8) {
	if (!(far > 0 && Number.isFinite(far) && Number.isInteger(steps) && steps > 0 && steps <= 256))
		throw new RangeError('medium march');
	const volumes = ordered(world.volumes);
	const hits = volumes.flatMap((v) => interval(v, o, d, far) ?? []);
	const bounds = [...new Set([0, far, ...hits.flatMap((h) => [h.start, h.end])])].sort(
		(a, b) => a - b,
	);
	let result = identity;
	for (let i = 1; i < bounds.length; i++) {
		const a = bounds[i - 1]!,
			b = bounds[i]!;
		const active = hits.filter((h) => h.start <= a && h.end >= b).map((h) => h.v);
		if (!active.length) {
			result = compose(result, world.air?.(a, b) ?? identity);
			continue;
		}
		const sigma = active.reduce((s, v) => s + v.density, 0);
		const ds = (b - a) / steps;
		for (let j = 0; j < steps; j++) {
			const start = a + j * ds;
			const air = world.air?.(start, start + ds) ?? identity;
			const ext = triple((k) => -Math.log(Math.max(1e-30, air.T[k]!)) / ds);
			const local = incidentSource({ ...world, volumes }, active, at(o, d, start + 0.5 * ds), [
				d,
			])[0]!;
			const combined = triple(
				(k) =>
					local[k]! + air.S[k]! * (ext[k] === 0 ? 1 / ds : ext[k]! / -Math.expm1(-ds * ext[k]!)),
			);
			result = compose(
				result,
				integrate(
					triple((k) => ext[k]! + sigma),
					combined,
					ds,
				),
			);
		}
	}
	return result;
}

export type Pixel = { depth: number; normal: Vec3; density: number };
export function resolveMedia(
	width: number,
	height: number,
	pixels: readonly Pixel[],
	sample: (index: number) => Segment,
) {
	const output: Segment[] = [];
	const cache = new Map<number, Segment>();
	function read(i: number) {
		if (!cache.has(i)) cache.set(i, sample(i));
		return cache.get(i)!;
	}
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const i = y * width + x,
				p = pixels[i]!;
			let weight = 0;
			const t = [0, 0, 0],
				s = [0, 0, 0];
			let edge = false;
			for (let v = y - (y % 2); v <= Math.min(y + 1, height - 1); v += 2)
				for (let u = x - (x % 2); u <= Math.min(x + 1, width - 1); u += 2) {
					const j = v * width + u,
						q = pixels[j]!;
					if (
						Math.abs(p.depth - q.depth) > 0.01 * Math.max(1, p.depth) ||
						dot(p.normal, q.normal) < 0.98 ||
						Math.abs(p.density - q.density) > 0.01
					) {
						edge = true;
						continue;
					}
					const w = 1 / (1 + Math.abs(x - u) + Math.abs(y - v)),
						r = read(j);
					for (let k = 0; k < 3; k++) {
						t[k] += r.T[k]! * w;
						s[k] += r.S[k]! * w;
					}
					weight += w;
				}
			output.push(
				edge || !weight
					? read(i)
					: { T: triple((k) => t[k]! / weight), S: triple((k) => s[k]! / weight) },
			);
		}
	return output;
}
