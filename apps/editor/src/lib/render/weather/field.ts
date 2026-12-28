import type { CloudLayer } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import {
	fieldDirection,
	fieldRowCenterElevation,
	fieldIrradiance,
	rehydrateSkyRadianceMap,
	sampleSkyField,
	type SkyRadianceMapData,
} from '../atmosphere/spectral/field';
import type { WorldAtmosphere } from '../atmosphere/spectral/world';
import type { GeographicBodyReading } from '../geographic-environment';
import { cloudMiss, shadow, triple, type Weather } from './clouds';

/** Points of one cell see the same sky through clouds. */
export const skyCell = (o: Vec3) => o.map((v, i) => Math.round(v / (i === 1 ? 4 : 32)));

// One bounded cache per field, 32 m horizontal and 4 m vertical footprints.
const footprints = new WeakMap<SkyRadianceMapData, Map<string, Vec3>>();
export function localSky(field: SkyRadianceMapData, d: Vec3, o: Vec3) {
	const w = field.weather;
	if (!w || d[1] <= 0) return sampleSkyField(field, d);
	const cell = skyCell(o);
	const az = (Math.round((Math.atan2(d[0], d[2]) * 64) / Math.PI) * Math.PI) / 64;
	const el =
		(Math.max(1, Math.round((Math.asin(Math.min(1, d[1])) * 64) / Math.PI)) * Math.PI) / 64;
	const key = [...cell, az, el].join(',');
	let map = footprints.get(field);
	if (!map) {
		map = new Map();
		footprints.set(field, map);
	}
	const hit = map.get(key);
	if (hit) return hit;
	const ray: Vec3 = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
	const value = cloudMiss(
		w,
		[cell[0]! * 32, cell[1]! * 4, cell[2]! * 32],
		ray,
		sampleSkyField({ ...field, data: w.clear }, ray),
	);
	if (map.size >= 16384) map.clear();
	map.set(key, value);
	return value;
}

export function bodyAt(body: GeographicBodyReading, c?: CloudLayer, o: Vec3 = [0, 1.6, 0]) {
	if (!c) return body;
	const t = shadow(c, o, body.direction);
	const dim = (rgb: Vec3) => triple((i) => rgb[i]! * t);
	const directNormalIlluminance = dim(body.directNormalIlluminance);
	return {
		...body,
		directNormalIlluminance,
		horizontalIlluminance: dim(body.horizontalIlluminance),
		resolved: {
			...body.resolved,
			directNormalIlluminance,
			observedDiscRadiance: dim(body.resolved.observedDiscRadiance),
			litDiscRadiance: dim(body.resolved.litDiscRadiance),
		},
	};
}

export function cloudyWorld(
	world: WorldAtmosphere,
	layer: CloudLayer | undefined,
	bodies: readonly GeographicBodyReading[],
): WorldAtmosphere {
	if (!layer || (!layer.precipitation && (!layer.coverage || !layer.opticalDepth))) return world;
	const { data: clear, width, height, frame } = world.field;
	const weather: Weather & { clear: Float32Array } = {
		layer,
		clear,
		sky: world.skyIrradiance,
		ground: world.groundIrradiance,
		bodies: bodies.map(({ direction, directNormalIlluminance }) => ({
			direction,
			directNormalIlluminance,
		})),
	};
	const data = clear.slice();
	const field = rehydrateSkyRadianceMap({
		...world.field,
		weather,
		data,
		sourcesKey: world.field.sourcesKey + '|' + JSON.stringify(layer),
	});
	const o: Vec3 = [0, world.observerHeightMeters, 0];
	for (let y = height / 2; y < height; y++) {
		const elevation = fieldRowCenterElevation(y, height);
		for (let x = 0; x < width; x++) {
			const d = fieldDirection(frame, ((x + 0.5) * 2 * Math.PI) / width, elevation);
			const j = 3 * (y * width + x);
			data.set(
				cloudMiss(
					weather,
					o,
					d,
					triple((i) => clear[j + i]!),
				),
				j,
			);
		}
	}
	const skyIrradiance = fieldIrradiance(field, frame.up);
	const shaded = bodies.map((b) => bodyAt(b, layer, o));
	const ratio = triple((i) => {
		const total = (rgb: Vec3, lights: readonly GeographicBodyReading[]) =>
			lights.reduce((s, b) => s + b.horizontalIlluminance[i]!, rgb[i]!);
		return total(skyIrradiance, shaded) / Math.max(1e-12, total(world.skyIrradiance, bodies));
	});
	for (let i = 0; i < data.length / 2; i++) data[i] *= ratio[i % 3]!;
	return {
		...world,
		field,
		skyIrradiance,
		groundIrradiance: fieldIrradiance(field, [0, -1, 0]),
		groundRadiance: triple((i) => world.groundRadiance[i]! * ratio[i]!),
	};
}
