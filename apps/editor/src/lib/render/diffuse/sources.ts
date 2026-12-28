/**
 * H0: direct, transmitted and unreflected sky irradiance on patches and receivers.
 *
 * Sky arrives through the retained exchange (or gather) escapes as the cosine
 * estimator π · mean(T · L(ω)), with L the disc-free, Earth-intersected E1 World
 * field in every direction (its lower half is the viewed ground). Distant and point sources use their own shadow rays
 * (separate dependencies from exchange), with admitted sheet transmission applied
 * once. Point sources fall off as I cos θ / max(d², 0.01 m²), matching LF and Three;
 * a G1 profiled Point weights its outgoing direction by its pinned table. A G1
 * rectangle draws one shared-sampler emitter point per shadow sample (uniform
 * area, g = cos_r cos_l A / r²) and traces the finite segment to it, pulled back
 * from the emitter so a flush ceiling never blocks it (the G1 estimator's plain
 * branch). Emissive surfaces are not admitted; they are reported, never fabricated.
 */
import { fogDepth } from '../weather/bounds';
import type { DiffuseSources } from './types';
import { localSky } from '../weather/field';
import { shadow, dot } from '../weather/clouds';
import type { Vec3 } from '../atmosphere/types';
import { rehydrateSkyRadianceMap } from '../atmosphere/spectral/field';
import type { SkyInput } from '../skylight/atlas';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit } from '../optics/types';
import { queryOpticalScene } from '../optics/query';
import type { CastWork, RayRow } from './exchange';
import { vec3 } from './random';
import { ESCAPE, type DiffuseLight, type Rgb } from './types';
import { EMITTER_OFFSET, sampleEmitter } from '../emitters/sampling';
import { profileFactor } from '../emitters/profile';

const digits = (values: readonly number[]) => values.map((v) => v.toPrecision(12)).join(',');

/** Distance at which distant-source shadow segments are clipped for invalidation, m. */
export const ENVELOPE = 1e4;

export function skyRadiance(
	sky: SkyInput | null,
	fog?: DiffuseSources['fog'],
): (d: Vec3, o?: Vec3) => Rgb {
	if (!sky) return () => [0, 0, 0];
	const field = rehydrateSkyRadianceMap(sky.field);
	return (d, o) => {
		const L = (o && field.weather ? localSky(field, d, o) : field.sample(d)) as Rgb;
		if (!o || !fog?.length) return L;
		const T = Math.exp(-fogDepth(fog, o, d));
		return vec3((i) => L[i]! * T) as Rgb;
	};
}

/** π · mean over accepted rays of T · L(ω) · weight for escaping rays (weight 1 for cosine). */
export function skyIrradiance(
	row: RayRow,
	radiance: (d: Vec3, o?: Vec3) => Rgb,
	out: Float64Array,
	at: number,
) {
	let r = 0;
	let g = 0;
	let b = 0;
	for (let k = 0; k < row.cast; k++) {
		if (row.target[k] !== ESCAPE) continue;
		const d = row.direction;
		const l = radiance(
			[d[k * 3]!, d[k * 3 + 1]!, d[k * 3 + 2]!],
			vec3((i) => row.origin[k * 3 + i]!),
		);
		const t = row.transmission;
		const w = row.weight[k]!;
		r += w * t[k * 3]! * l[0];
		g += w * t[k * 3 + 1]! * l[1];
		b += w * t[k * 3 + 2]! * l[2];
	}
	const scale = row.accepted ? Math.PI / row.accepted : 0;
	out[at] = r * scale;
	out[at + 1] = g * scale;
	out[at + 2] = b * scale;
}

/** Geometric identity of a source (what its shadow rays depend on). */
export const shadowKey = (light: DiffuseLight) =>
	light.kind === 'distant'
		? `distant:${light.direction.map((v) => v.toPrecision(12)).join(',')}`
		: light.kind === 'rect'
			? `rect:${digits(light.emitter.center)}:${digits(light.emitter.u)}:${digits(light.emitter.v)}:${light.shadow}`
			: `point:${light.position.map((v) => v.toPrecision(12)).join(',')}:${light.decay ?? 2}:${light.range ?? 0}:${light.shadow === false ? 0 : 1}:${
					light.cone
						? [...light.cone.axis, light.cone.cosOuter, light.cone.cosInner]
								.map((v) => v.toPrecision(12))
								.join(',')
						: ''
				}${light.profile ? `:profile:${light.profile.digest}:${digits(light.profile.axes.flat())}` : ''}`;

const smoothstep = (a: number, b: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

/**
 * three.js punctual attenuation: getDistanceAttenuation × spot cone, before any
 * pinned photometric profile. The raster profiled Point applies the same falloff
 * at its authored peak candela and carries h/peak in its color node, so raster
 * playback and D1 name the same intensity.
 */
export function pointFalloff(
	light: Pick<Extract<DiffuseLight, { kind: 'point' }>, 'decay' | 'range' | 'cone'>,
	d: number,
	toLight: Vec3,
) {
	let value = 1 / Math.max(d ** (light.decay ?? 2), 0.01);
	if (light.range && light.range > 0)
		value *= Math.min(1, Math.max(0, 1 - (d / light.range) ** 4)) ** 2;
	if (light.cone) {
		const { axis, cosOuter, cosInner } = light.cone;
		const cos = -(toLight[0] * axis[0] + toLight[1] * axis[1] + toLight[2] * axis[2]);
		value *= cosInner > cosOuter ? smoothstep(cosOuter, cosInner, cos) : cos >= cosOuter ? 1 : 0;
	}
	return value;
}

/** three.js punctual attenuation with the pinned Type C profile applied once. */
export function pointAttenuation(
	light: Extract<DiffuseLight, { kind: 'point' }>,
	d: number,
	toLight: Vec3,
) {
	let value = pointFalloff(light, d, toLight);
	if (light.profile) {
		const { table, peak, axes } = light.profile;
		value *= profileFactor(table, peak, axes, [-toLight[0], -toLight[1], -toLight[2]]);
	}
	return value;
}

/** Radiometric scale of a source per unit geometric weight. */
export const radiometry = (light: DiffuseLight): Rgb =>
	light.kind === 'distant'
		? light.irradiance
		: light.kind === 'rect'
			? light.radiance
			: light.intensity;

/** Retained shadow rays from sample points to one source. */
export type ShadowRow = {
	count: number;
	/** Segment start. */
	start: Float32Array;
	/**
	 * Segment end of a rectangle's sampled emitter point; null for a distant or
	 * punctual source, whose end follows from the start and the source (`shadowEnd`).
	 */
	end: Float32Array | null;
	/**
	 * Geometric weight (cos θ, or cos θ × three.js punctual attenuation) ×
	 * transmission: one value per sample while every sample's channels agree,
	 * promoted to RGB triples on the first tinted one (`shadowValue`).
	 */
	value: Float32Array;
	rgb: boolean;
	/** 1 where V1 returned uncertainty for the sample (its value is 0, not occlusion). */
	uncertain: Uint8Array;
	/**
	 * 1 where the sample's zero is a definite G4-owned dielectric block (WS1a):
	 * the straight path stopped at an admitted caster boundary and the block is
	 * tagged with its caster revision. Allocated only for rows that see one, so
	 * glass-free rows keep their previous bytes and behaviour.
	 */
	g4Owned?: Uint8Array;
	/** Caster revision per sample (`''` when the sample is not a G4-owned block). */
	caster?: string[];
};

export const emptyShadow = (count: number, light: DiffuseLight): ShadowRow =>
	emptyShadows(1, count, light)[0]!;

/**
 * Rows that share their storage. A World has hundreds of thousands of them, and a small array costs
 * more than what is in it. The starts have a buffer of their own: rows of other lights let go of theirs.
 */
export function emptyShadows(rows: number, count: number, light: DiffuseLight): ShadowRow[] {
	const samples = rows * count;
	const column = (length: number) => {
		const all = new Float32Array(samples * length);
		return (row: number) => all.subarray(row * count * length, (row + 1) * count * length);
	};
	const start = column(3);
	const end = light.kind === 'rect' ? column(3) : null;
	const value = column(1);
	const uncertain = new Uint8Array(samples);
	return Array.from({ length: rows }, (_, row) => ({
		count,
		start: start(row),
		end: end && end(row),
		value: value(row),
		rgb: false,
		uncertain: uncertain.subarray(row * count, (row + 1) * count),
	}));
}

/** What a shadow sample looks along, and how much light an open way brings. */
type ShadowAim = {
	readonly to: Vec3;
	/** Where it ends, for a light that is not distant. */
	readonly end: Vec3;
	readonly weight: number;
};

/**
 * Aim shadow sample `k` from `origin` with oriented `normal`, and store its segment. `null` when
 * nothing has to be cast: the sample then has its value.
 */
export function aimShadow(
	light: DiffuseLight,
	origin: Vec3,
	normal: Vec3,
	row: ShadowRow,
	k: number,
	/** The sample's two emitter uniforms (a G1 rectangle only). */
	uv: readonly [number, number] = [0.5, 0.5],
): ShadowAim | null {
	if (row.g4Owned) {
		row.g4Owned[k] = 0;
		row.caster![k] = '';
	}
	let to: Vec3;
	let weight: number;
	let end: Vec3;
	if (light.kind === 'rect') {
		row.start.set(origin, k * 3);
		const sample = sampleEmitter(light.emitter, origin, uv[0], uv[1]);
		if (sample === null) {
			// Behind or on the face: no light, and nothing a blocker could change.
			row.end!.set(origin, k * 3);
			row.uncertain[k] = 0;
			setShadowValue(row, k, 0, 0, 0);
			return null;
		}
		to = sample.direction;
		weight =
			((to[0] * normal[0] + to[1] * normal[1] + to[2] * normal[2]) * sample.cosLight) /
			(sample.distance * sample.distance * sample.pdfArea);
		const keep = Math.max(0, sample.distance - EMITTER_OFFSET);
		end = vec3((j) => origin[j]! + to[j]! * keep);
		row.end!.set(end, k * 3);
		if (!(weight > 0)) {
			setShadowValue(row, k, 0, 0, 0);
			return null;
		}
		if (!light.shadow) {
			row.uncertain[k] = 0;
			setShadowValue(row, k, weight, weight, weight);
			return null;
		}
	} else if (light.kind === 'distant') {
		to = light.direction;
		weight = to[0] * normal[0] + to[1] * normal[1] + to[2] * normal[2];
		end = vec3((j) => origin[j]! + to[j]! * ENVELOPE);
	} else {
		const v: Vec3 = vec3((j) => light.position[j]! - origin[j]!);
		const d2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
		const d = Math.sqrt(d2);
		to = [v[0] / d, v[1] / d, v[2] / d];
		weight =
			(to[0] * normal[0] + to[1] * normal[1] + to[2] * normal[2]) * pointAttenuation(light, d, to);
		end = light.position;
	}
	row.start.set(origin, k * 3);
	if (!(weight > 0)) {
		setShadowValue(row, k, 0, 0, 0);
		return null;
	}
	// An authored shadow-off Point is open: T = 1, and no segment is traced or
	// retained as a blocker dependency. The raster light draws the same source
	// without a shadow map, so settled transport and playback agree.
	if (light.kind === 'point' && light.shadow === false) {
		row.uncertain[k] = 0;
		setShadowValue(row, k, weight, weight, weight);
		return null;
	}
	return { to, end, weight };
}

/**
 * Cast shadow sample `k` from `origin` with oriented `normal`. When `buried` says the
 * first hit shows the origin inside a closed solid, the sample is marked buried
 * (value NaN, segment kept so a change can revive it) and is not averaged.
 */
export function castShadow(
	scene: OpticalScene,
	light: DiffuseLight,
	origin: Vec3,
	normal: Vec3,
	row: ShadowRow,
	k: number,
	work: CastWork,
	buried?: (hit: OpticalHit) => boolean,
	uv: readonly [number, number] = [0.5, 0.5],
) {
	const aim = aimShadow(light, origin, normal, row, k, uv);
	if (!aim) return;
	const { weight } = aim;
	const way = shadowWay(scene, light, origin, aim, work);
	row.uncertain[k] = way.uncertain ? 1 : 0;
	// A qualified boundary stop is a definite G4-owned zero, not uncertainty:
	// its value stays 0 and it is counted in the estimator denominator.
	if (way.g4Owned) {
		row.g4Owned ??= new Uint8Array(row.count);
		row.caster ??= Array.from({ length: row.count }, () => '');
		row.g4Owned[k] = 1;
		row.caster[k] = way.caster;
	}
	if (way.hit && !way.hit.receives && buried?.(way.hit)) {
		setShadowValue(row, k, NaN, NaN, NaN);
		return;
	}
	const t = way.transmission;
	setShadowValue(row, k, weight * t[0]!, weight * t[1]!, weight * t[2]!);
}

/** What stands between a point and a light that it is aimed at. */
export function shadowWay(
	scene: OpticalScene,
	light: DiffuseLight,
	origin: Vec3,
	{ to, end }: Pick<ShadowAim, 'to' | 'end'>,
	work: CastWork,
): {
	readonly open: boolean;
	readonly uncertain: boolean;
	readonly g4Owned: boolean;
	readonly caster: string;
	readonly hit: OpticalHit | null;
	/** What is left of light; nothing where the way is not open. */
	readonly transmission: Vec3;
} {
	const result =
		light.kind === 'distant'
			? queryOpticalScene(scene, {
					kind: 'incident',
					ray: { origin, direction: to, mip: 0, blockBackfaces: true },
					dielectrics: 'g4-owned-zero',
				})
			: queryOpticalScene(scene, {
					kind: 'segment',
					start: origin,
					end,
					mip: 0,
					blockBackfaces: true,
					dielectrics: 'g4-owned-zero',
				});
	work.rays++;
	work.triangles += result.work.triangles;
	const open =
		(result.status === 'incident' && result.termination === 'environment') ||
		(result.status === 'segment' && result.termination === 'endpoint');
	if (result.status === 'uncertain') work.uncertain++;
	const settled = result.status === 'incident' || result.status === 'segment';
	return {
		open,
		uncertain: result.status === 'uncertain',
		g4Owned: settled && !!result.dielectric?.g4Owned,
		caster: (settled && result.dielectric?.caster) || '',
		hit: (settled && result.hit) || null,
		transmission: open && settled ? result.transmission : [0, 0, 0],
	};
}

/** Channel `c` of sample `k`'s value. */
export const shadowValue = (row: ShadowRow, k: number, c: number) =>
	row.rgb ? row.value[k * 3 + c]! : row.value[k]!;

/** Store sample `k`'s value, promoting the row to RGB on its first tinted sample. */
export function setShadowValue(row: ShadowRow, k: number, r: number, g: number, b: number) {
	const [x, y, z] = [Math.fround(r), Math.fround(g), Math.fround(b)];
	const grey = (x === y && y === z) || (Number.isNaN(x) && Number.isNaN(y) && Number.isNaN(z));
	if (!row.rgb && grey) {
		row.value[k] = x;
		return;
	}
	if (!row.rgb) {
		const rgb = new Float32Array(row.count * 3);
		for (let j = 0; j < row.count; j++) rgb.fill(row.value[j]!, j * 3, j * 3 + 3);
		row.value = rgb;
		row.rgb = true;
	}
	row.value[k * 3] = x;
	row.value[k * 3 + 1] = y;
	row.value[k * 3 + 2] = z;
}

/**
 * Coordinate `i` of sample `k`'s segment end, as stored for a rectangle: a
 * distant source's end lies ENVELOPE along its direction, a punctual source's at
 * its (Float32) position.
 */
export function shadowEnd(row: ShadowRow, light: DiffuseLight, k: number, i: number): number {
	if (row.end) return row.end[k * 3 + i]!;
	if (light.kind === 'distant') return row.start[k * 3 + i]! + light.direction[i]! * ENVELOPE;
	return Math.fround((light as { position: Vec3 }).position[i]!);
}

/** Mark sample `k` as rejected by coverage: it casts nothing and is not averaged. */
export function rejectShadow(row: ShadowRow, k: number) {
	row.uncertain[k] = 0;
	if (row.g4Owned) {
		row.g4Owned[k] = 0;
		row.caster![k] = '';
	}
	row.start.fill(NaN, k * 3, k * 3 + 3);
	setShadowValue(row, k, 0, 0, 0);
}

/** Take over sample `k` of another row of the same patch and light. */
export function copyShadow(row: ShadowRow, from: ShadowRow, k: number) {
	row.start.set(from.start.subarray(k * 3, k * 3 + 3), k * 3);
	if (from.end) row.end!.set(from.end.subarray(k * 3, k * 3 + 3), k * 3);
	row.uncertain[k] = from.uncertain[k]!;
	const [r, g, b] = vec3((c) => shadowValue(from, k, c));
	setShadowValue(row, k, r, g, b);
	if (from.g4Owned && !row.g4Owned) {
		row.g4Owned = new Uint8Array(row.count);
		row.caster = Array.from({ length: row.count }, () => '');
	}
	if (!row.g4Owned) return;
	row.g4Owned[k] = from.g4Owned?.[k] ?? 0;
	row.caster![k] = from.caster?.[k] ?? '';
}

/** Mean over accepted samples of a shadow row times the source's radiometry, added into `out[at..]`. */
export function addDirect(
	row: ShadowRow,
	light: DiffuseLight,
	out: Float64Array,
	at: number,
	sources?: DiffuseSources,
) {
	const scale = radiometry(light);
	const weather = sources?.sky?.field.weather;
	let accepted = 0;
	const sum = [0, 0, 0];
	for (let k = 0; k < row.count; k++) {
		if (Number.isNaN(row.start[k * 3]!) || Number.isNaN(shadowValue(row, k, 0))) continue;
		accepted++;
		let t =
			weather &&
			light.kind === 'distant' &&
			weather.bodies.some((b) => dot(b.direction, light.direction) > 0.999999)
				? shadow(
						weather.layer,
						vec3((i) => row.start[k * 3 + i]!),
						light.direction,
					)
				: 1;
		if (sources?.fog?.length) {
			const o = vec3((i) => row.start[k * 3 + i]!);
			const delta = vec3((i) => shadowEnd(row, light, k, i) - o[i]!);
			const dist = Math.hypot(...delta);
			if (dist > 0)
				t *= Math.exp(
					-fogDepth(
						sources.fog,
						o,
						light.kind === 'distant' ? light.direction : vec3((i) => delta[i]! / dist),
						light.kind === 'distant' ? Infinity : dist,
					),
				);
		}
		for (let c = 0; c < 3; c++) sum[c] += t * shadowValue(row, k, c);
	}
	if (accepted) for (let c = 0; c < 3; c++) out[at + c] += (scale[c]! * sum[c]!) / accepted;
}
