/**
 * G3 · the next-event source set, built from the same `DiffuseSources` D1
 * solved (so both producers name one set of lights, one sky and one fog).
 *
 * - A **distant** source (the Sky's Sun, or Moon) is a G1 cone of the solar
 *   angular radius with uniform radiance `E/Ω`: next-event and a mirror's
 *   BSDF ray both see the disc, and its irradiance at normal incidence is
 *   exactly `E`. The sky field is disc-free, so there is no second disc.
 * - A **point/spot** (optionally profiled) is a delta source through D1's own
 *   `pointAttenuation`, so G3 and D1 apply one falloff and one profile.
 * - A **rect** (G1 Area) is the shared emitter sampler: uniform area points
 *   with their solid-angle density, and explicit ray intersection, because
 *   V1 excludes the emitter's own panel.
 * - The **sky** is the lat-long proposal of `sky-sampler.ts`.
 *
 * One source is selected per next-event estimate in proportion to a power
 * proxy; the discrete probability is part of every MIS density.
 */
import type { Vec3 } from '../atmosphere/types';
import type { DiffuseLight, DiffuseSources, Rgb } from '../diffuse/types';
import { pointAttenuation, skyRadiance } from '../diffuse/sources';
import {
	coneSolidAngle,
	emitterArea,
	emitterPdf,
	intersectEmitter,
	sampleEmitter,
	type ConeEmitter,
	type RectEmitter,
} from '../emitters/sampling';
import { shadow as cloudShadow } from '../weather/clouds';
import { createSkySampler, type SkySampler } from './sky-sampler';

/** The Sun's angular radius (photosphere radius over one astronomical unit). */
export const DISTANT_ANGULAR_RADIUS = 695_700 / 149_597_870.7;

const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export type TransportLight =
	| {
			kind: 'distant';
			key: string;
			cone: ConeEmitter;
			/** Disc radiance E/Ω. */
			radiance: Rgb;
			/** The authored irradiance (cloud shadow is applied per segment). */
			irradiance: Rgb;
			/** The weather layer's body: its segments take the cloud shadow. */
			cloud: boolean;
	  }
	| { kind: 'point'; key: string; light: Extract<DiffuseLight, { kind: 'point' }> }
	| { kind: 'rect'; key: string; emitter: RectEmitter; radiance: Rgb; shadow: boolean }
	| { kind: 'sky'; key: 'sky'; sampler: SkySampler; radiance: (d: Vec3) => Rgb };

export type LightSample = {
	light: number;
	direction: Vec3;
	/** Infinity for distant and sky. */
	distance: number;
	/** Radiance arriving along `direction`, or radiant intensity × falloff for a point. */
	value: Rgb;
	/** Solid-angle density including the selection probability; Infinity for delta. */
	pdf: number;
	delta: boolean;
	/** The authored shadow switch (false: T ≡ 1, labelled artistic). */
	shadow: boolean;
	/** The segment's finite end (emitter point), or null for an infinite source. */
	end: Vec3 | null;
	/** A distant body the cloud layer shadows (as D1's `addDirect`). */
	cloud: boolean;
};

export type LightSet = {
	lights: readonly TransportLight[];
	weights: readonly number[];
	/** Selection probability of each light. */
	probability: readonly number[];
	sample(receiver: Vec3, u0: number, u1: number, u2: number): LightSample | null;
	/** Emitted radiance seen along a ray that escapes (sky + distant discs). */
	escape(
		direction: Vec3,
		origin: Vec3,
	): { value: Rgb; pdf: number; distant: Rgb; distantPdf: number };
	/**
	 * The nearest rect emitter a ray meets before `far`: its radiance and the
	 * next-event density (with selection) for MIS.
	 */
	rectHit(
		origin: Vec3,
		direction: Vec3,
		far: number,
		neeOrigin?: Vec3,
	): { distance: number; value: Rgb; pdf: number } | null;
	readonly bytes: number;
};

/**
 * The source set. `sceneRadius` scales the power proxy of infinite sources
 * against finite ones (a variance choice only: selection never biases).
 */
export function createLightSet(sources: DiffuseSources, sceneRadius: number): LightSet {
	const lights: TransportLight[] = [];
	const weights: number[] = [];
	const area = Math.PI * Math.max(sceneRadius, 1) ** 2;
	const omega = coneSolidAngle(DISTANT_ANGULAR_RADIUS);
	for (const light of sources.lights) {
		if (light.kind === 'distant') {
			lights.push({
				kind: 'distant',
				key: light.key,
				cone: { kind: 'cone', direction: light.direction, angularRadius: DISTANT_ANGULAR_RADIUS },
				radiance: light.irradiance.map((e) => e / omega) as Rgb,
				irradiance: light.irradiance,
				cloud: Boolean(
					sources.sky?.field.weather?.bodies.some(
						(b) =>
							b.direction[0] * light.direction[0] +
								b.direction[1] * light.direction[1] +
								b.direction[2] * light.direction[2] >
							0.999999,
					),
				),
			});
			weights.push(luminance(light.irradiance) * area);
		} else if (light.kind === 'point') {
			lights.push({ kind: 'point', key: light.key, light });
			const solid = light.cone ? 2 * Math.PI * (1 - light.cone.cosOuter) : 4 * Math.PI;
			weights.push(luminance(light.intensity) * solid);
		} else {
			lights.push({
				kind: 'rect',
				key: light.key,
				emitter: light.emitter,
				radiance: light.radiance,
				shadow: light.shadow,
			});
			weights.push(luminance(light.radiance) * emitterArea(light.emitter) * Math.PI);
		}
	}
	let skyBytes = 0;
	if (sources.sky) {
		// Fog is applied per path segment by the integrator, never inside the sky.
		const radiance = skyRadiance(sources.sky);
		const sampler = createSkySampler((d) => radiance(d));
		skyBytes = sampler.bytes;
		lights.push({ kind: 'sky', key: 'sky', sampler, radiance });
		weights.push(sampler.power * area);
	}
	let total = 0;
	for (const w of weights) total += Number.isFinite(w) && w > 0 ? w : 0;
	// No measurable power anywhere: select uniformly, so every source keeps support.
	const probability = weights.map((w) =>
		total > 0 ? (Number.isFinite(w) && w > 0 ? w / total : 0) : 1 / Math.max(1, weights.length),
	);
	const cdf: number[] = [];
	let running = 0;
	for (const p of probability) cdf.push((running += p));
	const distantIndex = lights.flatMap((l, i) => (l.kind === 'distant' ? [i] : []));
	const skyIndex = lights.findIndex((l) => l.kind === 'sky');
	const weather = sources.sky?.field.weather;
	const rectIndex = lights.flatMap((l, i) => (l.kind === 'rect' ? [i] : []));

	return {
		lights,
		weights,
		probability,
		bytes: skyBytes,
		sample(receiver, u0, u1, u2) {
			if (!lights.length) return null;
			let index = cdf.findIndex((c) => u0 < c);
			if (index < 0) index = lights.length - 1;
			const p = probability[index]!;
			if (!(p > 0)) return null;
			const light = lights[index]!;
			if (light.kind === 'sky') {
				const s = light.sampler.sample(u1, u2, (u0 - (cdf[index - 1] ?? 0)) / p);
				return {
					light: index,
					direction: s.direction,
					distance: Infinity,
					value: light.radiance(s.direction),
					pdf: s.pdf * p,
					delta: false,
					shadow: true,
					end: null,
					cloud: false,
				};
			}
			if (light.kind === 'point') {
				const v: Vec3 = [
					light.light.position[0] - receiver[0],
					light.light.position[1] - receiver[1],
					light.light.position[2] - receiver[2],
				];
				const d = Math.hypot(v[0], v[1], v[2]);
				if (!(d > 0)) return null;
				const to: Vec3 = [v[0] / d, v[1] / d, v[2] / d];
				const a = pointAttenuation(light.light, d, to);
				return {
					light: index,
					direction: to,
					distance: d,
					value: light.light.intensity.map((i) => i * a) as Rgb,
					pdf: Infinity,
					delta: true,
					shadow: light.light.shadow !== false,
					end: light.light.position,
					cloud: false,
				};
			}
			const emitter = light.kind === 'distant' ? light.cone : light.emitter;
			const s = sampleEmitter(emitter, receiver, u1, u2);
			if (!s || !(s.pdfSolidAngle > 0)) return null;
			return {
				light: index,
				direction: s.direction,
				distance: s.distance,
				value: light.radiance,
				pdf: s.pdfSolidAngle * p,
				delta: false,
				shadow: light.kind === 'rect' ? light.shadow : true,
				end: Number.isFinite(s.distance) ? s.point : null,
				cloud: light.kind === 'distant' && light.cloud,
			};
		},
		escape(direction, origin) {
			const value: Rgb = [0, 0, 0];
			let pdf = 0;
			const distant: Rgb = [0, 0, 0];
			let distantPdf = 0;
			if (skyIndex >= 0) {
				const sky = lights[skyIndex] as Extract<TransportLight, { kind: 'sky' }>;
				const l = sky.radiance(direction);
				value[0] += l[0];
				value[1] += l[1];
				value[2] += l[2];
				pdf = sky.sampler.pdf(direction) * probability[skyIndex]!;
			}
			for (const i of distantIndex) {
				const light = lights[i] as Extract<TransportLight, { kind: 'distant' }>;
				const p = emitterPdf(light.cone, [0, 0, 0], direction);
				if (!(p > 0)) continue;
				const t = light.cloud && weather ? cloudShadow(weather.layer, origin, direction) : 1;
				distant[0] += light.radiance[0] * t;
				distant[1] += light.radiance[1] * t;
				distant[2] += light.radiance[2] * t;
				distantPdf += p * probability[i]!;
			}
			return { value, pdf, distant, distantPdf };
		},
		rectHit(origin, direction, far, neeOrigin) {
			let best: { distance: number; value: Rgb; pdf: number } | null = null;
			for (const i of rectIndex) {
				const light = lights[i] as Extract<TransportLight, { kind: 'rect' }>;
				const hit = intersectEmitter(light.emitter, origin, direction);
				if (!hit || !(hit.distance < far) || (best && hit.distance >= best.distance)) continue;
				// For MIS after straight-through thin-sheet transmission, the competing
				// NEE solid-angle density is measured from the originating NEE vertex.
				let d = hit.distance;
				if (neeOrigin) {
					const hx = origin[0] + hit.distance * direction[0];
					const hy = origin[1] + hit.distance * direction[1];
					const hz = origin[2] + hit.distance * direction[2];
					d = Math.hypot(hx - neeOrigin[0], hy - neeOrigin[1], hz - neeOrigin[2]);
				}
				best = {
					distance: hit.distance,
					value: light.radiance,
					pdf: ((d * d) / (emitterArea(light.emitter) * hit.cosLight)) * probability[i]!,
				};
			}
			return best;
		},
	};
}
