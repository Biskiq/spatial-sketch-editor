/**
 * D1 · full direct irradiance for presentation illumination consumers.
 *
 * The G1 settled-direct bank carries only the signed correction for an Area's
 * raster preview; it is not a complete direct term. This module evaluates the
 * complete direct irradiance of every admitted emitter family (distant, point,
 * spot and G1 rectangle) from the same V1 visibility and the same three.js
 * radiometry the transport solve uses. It never classifies an emitter family
 * as a bounce order: all emitter families land in `direct`; only paths that
 * leave a receiver and reflect off another diffuse surface become first or
 * higher diffuse.
 *
 * Visibility is traced once per source sample per display point and shared
 * across every display normal at that point.
 */
import { EMITTER_OFFSET, sampleEmitter } from '../emitters/sampling';
import { fogDepth } from '../weather/bounds';
import { shadow, dot as cloudDot } from '../weather/clouds';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { SkyInput } from '../skylight/atlas';
import { stream } from './random';
import { dot } from '../skylight/sampling';
import { ENVELOPE, pointAttenuation, radiometry } from './sources';
import type { DiffuseLight, Rgb } from './types';
import type { CastWork } from './exchange';
import type { Vec3 } from '../atmosphere/types';

type DirectOptions = {
	readonly offset: number;
	readonly samples: number;
	readonly seed: number;
	/** Stable point key for deterministic emitter samples. */
	readonly key: string;
	readonly fog?: import('../weather/bounds').Fog;
	readonly weather?: SkyInput['field']['weather'];
	readonly work?: CastWork;
};

const EMPTY: Rgb = [0, 0, 0];

/** V1 transmittance along a segment/incident ray (geometry only). */
function trace(
	scene: OpticalScene,
	start: Vec3,
	end: Vec3 | null,
	direction: Vec3,
	blockBackfaces: boolean,
	work?: CastWork,
): Rgb | null {
	const result =
		end === null
			? queryOpticalScene(scene, {
					kind: 'incident',
					ray: { origin: start, direction, mip: 0, blockBackfaces },
					dielectrics: 'g4-owned-zero',
				})
			: queryOpticalScene(scene, {
					kind: 'segment',
					start,
					end,
					mip: 0,
					blockBackfaces,
					dielectrics: 'g4-owned-zero',
				});
	if (work) {
		work.triangles += result.work.triangles;
		if (result.status === 'uncertain') work.uncertain++;
	}
	const open =
		end === null
			? result.status === 'incident' && result.termination === 'environment'
			: result.status === 'segment' && result.termination === 'endpoint';
	return open && (result.status === 'incident' || result.status === 'segment')
		? [result.transmission[0], result.transmission[1], result.transmission[2]]
		: null;
}

function cloudTransmission(
	weather: SkyInput['field']['weather'],
	origin: Vec3,
	direction: Vec3,
): number {
	if (!weather || !weather.bodies.some((body) => cloudDot(body.direction, direction) > 0.999999))
		return 1;
	return shadow(weather.layer, origin, direction);
}

/**
 * Complete direct irradiance for every normal at one display point.
 * Returns normals.length × RGB irradiance, normal-major.
 */
export function directTotalAt(
	scene: OpticalScene,
	lights: readonly DiffuseLight[],
	origin: Vec3,
	normals: readonly Vec3[],
	options: DirectOptions,
): Float64Array {
	const out = new Float64Array(3 * normals.length);
	if (normals.length === 0) return out;
	for (const light of lights) {
		const radiance = radiometry(light);
		if (light.kind === 'rect') {
			const count = Math.max(1, options.samples);
			const random = stream(options.seed, `${options.key}#directTotal:${light.key}`);
			const average = 1 / count;
			for (let s = 0; s < count; s++) {
				const sample = sampleEmitter(light.emitter, origin, random(s, 0), random(s, 1));
				if (sample === null) continue;
				let transmission: Rgb | null = [1, 1, 1];
				if (light.shadow !== false) {
					const keep = Math.max(0, sample.distance - EMITTER_OFFSET);
					const end: Vec3 = [
						origin[0] + sample.direction[0] * keep,
						origin[1] + sample.direction[1] * keep,
						origin[2] + sample.direction[2] * keep,
					];
					transmission = trace(scene, origin, end, sample.direction, true, options.work);
					if (options.work) options.work.rays++;
				}
				if (transmission === null) continue;
				const weight =
					(sample.cosLight / (sample.distance * sample.distance * sample.pdfArea)) *
					average *
					(options.fog?.length
						? Math.exp(-fogDepth(options.fog, origin, sample.direction, sample.distance))
						: 1);
				for (let i = 0; i < normals.length; i++) {
					const facing = Math.max(0, dot(normals[i]!, sample.direction));
					if (facing === 0) continue;
					const scale = weight * facing;
					for (let c = 0; c < 3; c++) out[i * 3 + c] += scale * radiance[c]! * transmission[c]!;
				}
			}
			continue;
		}
		let toLight: Vec3;
		let attenuation = 1;
		let end: Vec3 | null;
		let distance = Infinity;
		if (light.kind === 'distant') {
			toLight = light.direction;
			end = null;
		} else {
			const dx = light.position[0] - origin[0];
			const dy = light.position[1] - origin[1];
			const dz = light.position[2] - origin[2];
			distance = Math.hypot(dx, dy, dz);
			if (!(distance > 1e-6)) continue;
			toLight = [dx / distance, dy / distance, dz / distance];
			attenuation = pointAttenuation(light, distance, toLight);
			if (!(attenuation > 0)) continue;
			end = light.position;
		}
		let transmission: Rgb | null = [1, 1, 1];
		if (light.kind === 'distant' || light.shadow !== false) {
			transmission = trace(scene, origin, end, toLight, true, options.work);
			if (options.work) options.work.rays++;
		}
		if (transmission === null) continue;
		const cloud =
			light.kind === 'distant' ? cloudTransmission(options.weather, origin, light.direction) : 1;
		const medium = options.fog?.length
			? Math.exp(-fogDepth(options.fog, origin, toLight, distance))
			: 1;
		const scale = attenuation * cloud * medium;
		for (let i = 0; i < normals.length; i++) {
			const facing = Math.max(0, dot(normals[i]!, toLight));
			if (facing === 0) continue;
			const weight = scale * facing;
			for (let c = 0; c < 3; c++) out[i * 3 + c] += weight * radiance[c]! * transmission[c]!;
		}
	}
	return out;
}

export const DIRECT_TOTAL_ENVELOPE = ENVELOPE;
export const EMPTY_DIRECT: Rgb = EMPTY;
