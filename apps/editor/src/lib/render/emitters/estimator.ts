/**
 * G1 settled direct light from one finite or punctual source at one diffuse
 * receiver point: shared-sampler emitter points, V1 finite shadow segments.
 *
 * **Segments.** Each sample traces one V1 segment from the receiver to the
 * sampled emitter point. Both endpoints are offset first and the direction and
 * finite length are recomputed from the offset endpoints: the receiver end moves
 * along its oriented geometric normal by twice its position error (V1's own
 * restart rule), and the emitter end is pulled back toward the receiver by
 * `emitterOffset` so a surface coplanar with a flush-mounted emitter (a ceiling)
 * never blocks it, while a blocker any farther from either endpoint does.
 * Distant (cone) samples use V1's incident query and its environment escape.
 *
 * **Estimators.** With uniform area samples the per-sample weight is
 * g = L · cos_r · cos_l / (r² pA). Either
 * - `plain`:   E ≈ mean(g T), or
 * - `control`: E ≈ E_open + mean(g (T − 1)),
 * estimates the same irradiance; E_open is the exact horizon-clipped rectangle
 * integral (`polygon.ts`), so `control` removes unblocked quadrature noise on a
 * mostly open receiver. `auto` runs an independent pilot (its own stream) and
 * picks the branch with the lower sample variance for the measured batch, whose
 * samples never reuse the pilot's. The correction stays a signed sum: no ratio
 * of a sampled visibility times an analytic total is ever formed.
 *
 * A punctual or profiled point is one exact segment (its zero-radius limit); a
 * profiled point weights the outgoing direction once by its table.
 *
 * **Quality.** A source whose authored shadow is off (T ≡ 1) or that carries an
 * artistic Reach taper is still evaluated, but its result is tagged `artistic`
 * and never reported as physical.
 */
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import { stream } from '../diffuse/random';
import { polygonFormFactor, rectCorners } from './polygon';
import {
	emitterNormal,
	sampleEmitter,
	type ConeEmitter,
	type DiscEmitter,
	type EmitterSample,
	type RectEmitter,
	type Vec3,
} from './sampling';

export type Rgb = readonly [number, number, number];

/** A settled source: a shared-sampler emitter and its photometric scale (linear RGB). */
export type DirectSource =
	| {
			readonly kind: 'rect';
			readonly id: string;
			readonly emitter: RectEmitter;
			readonly radiance: Rgb;
	  }
	| {
			readonly kind: 'disc';
			readonly id: string;
			readonly emitter: DiscEmitter;
			readonly radiance: Rgb;
	  }
	| {
			readonly kind: 'cone';
			readonly id: string;
			readonly emitter: ConeEmitter;
			readonly radiance: Rgb;
	  }
	| {
			readonly kind: 'point';
			readonly id: string;
			readonly position: Vec3;
			/** Luminous intensity toward a world direction leaving the source, scaled per channel. */
			readonly intensity: Rgb;
			/** Optional direction factor (a Type C table or a Spot cone), ≥ 0. */
			readonly profile?: (outgoing: Vec3) => number;
			/** Artistic Reach in metres: three.js's smooth window, tagged artistic. */
			readonly reach?: number;
	  };

export type DirectReceiver = {
	readonly position: Vec3;
	/** Unit oriented geometric normal on the receiving side. */
	readonly normal: Vec3;
	/** Geometric position error of `position`, metres. */
	readonly positionError: number;
};

export type DirectBranch = 'plain' | 'control' | 'exact';

export type DirectEstimate = {
	readonly irradiance: Rgb;
	/** The exact unblocked irradiance where an analytic form exists (rectangles). */
	readonly open: Rgb | null;
	readonly branch: DirectBranch;
	/** Σ g T / Σ g over accepted samples: the source-weighted lit fraction. */
	readonly litFraction: number;
	/** One-sigma standard error of the first channel, absolute. */
	readonly standardError: number;
	readonly samples: number;
	readonly accepted: number;
	readonly uncertain: number;
	readonly quality: 'physical' | 'artistic';
	readonly labels: readonly string[];
	/** Pilot variances per branch when `auto` chose; absent otherwise. */
	readonly pilot?: { readonly plain: number; readonly control: number };
	readonly work: { rays: number; triangles: number };
};

export type DirectOptions = {
	/** Measured samples (ignored for a point). */
	readonly samples: number;
	readonly seed: number;
	readonly branch?: 'plain' | 'control' | 'auto';
	/** Pilot samples for `auto` (default 32). */
	readonly pilot?: number;
	/** Authored shadow: false evaluates T ≡ 1 and tags the result artistic. */
	readonly shadow?: boolean;
	/** Emitter-end pull-back, metres (default 1e-5). */
	readonly emitterOffset?: number;
	/** LF shadow recipes block the back of a one-sided drawable (default true). */
	readonly blockBackfaces?: boolean;
};

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Transmission of one offset segment, or null when V1 reports uncertainty. */
export function traceSample(
	scene: OpticalScene,
	receiver: DirectReceiver,
	sample: EmitterSample,
	options: { readonly emitterOffset?: number; readonly blockBackfaces?: boolean } = {},
	work: { rays: number; triangles: number } = { rays: 0, triangles: 0 },
): Rgb | null {
	const side = dot(receiver.normal, sample.direction) >= 0 ? 1 : -1;
	const shift = 2 * receiver.positionError * side;
	const start: Vec3 = [
		receiver.position[0] + receiver.normal[0] * shift,
		receiver.position[1] + receiver.normal[1] * shift,
		receiver.position[2] + receiver.normal[2] * shift,
	];
	const blockBackfaces = options.blockBackfaces ?? true;
	work.rays++;
	if (sample.distance === Infinity) {
		const result = queryOpticalScene(scene, {
			kind: 'incident',
			ray: { origin: start, direction: sample.direction, mip: 0, blockBackfaces },
		});
		work.triangles += result.work.triangles;
		if (result.status === 'uncertain') return null;
		return result.status === 'incident' && result.termination === 'environment'
			? result.transmission
			: [0, 0, 0];
	}
	const pull = options.emitterOffset ?? 1e-5;
	// Recompute the direction from the offset start, then pull the far end back along it.
	const dx = sample.point[0] - start[0];
	const dy = sample.point[1] - start[1];
	const dz = sample.point[2] - start[2];
	const length = Math.hypot(dx, dy, dz);
	if (!(length > pull)) return [1, 1, 1];
	const keep = (length - pull) / length;
	const end: Vec3 = [start[0] + dx * keep, start[1] + dy * keep, start[2] + dz * keep];
	const result = queryOpticalScene(scene, {
		kind: 'segment',
		start,
		end,
		mip: 0,
		blockBackfaces,
	});
	work.triangles += result.work.triangles;
	if (result.status === 'uncertain') return null;
	return result.status === 'segment' && result.termination === 'endpoint'
		? result.transmission
		: [0, 0, 0];
}

/** E_open for a rectangle, exact; null for other shapes. */
export function openIrradiance(source: DirectSource, receiver: DirectReceiver): Rgb | null {
	if (source.kind !== 'rect') return null;
	const f = polygonFormFactor(
		receiver.position,
		receiver.normal,
		rectCorners(source.emitter),
		emitterNormal(source.emitter),
	);
	const s = Math.PI * f;
	return [source.radiance[0] * s, source.radiance[1] * s, source.radiance[2] * s];
}

type Row = { g: number; t: Rgb | null };

function sampleRows(
	scene: OpticalScene,
	source: Exclude<DirectSource, { kind: 'point' }>,
	receiver: DirectReceiver,
	count: number,
	key: string,
	seed: number,
	shadow: boolean,
	options: DirectOptions,
	work: { rays: number; triangles: number },
): Row[] {
	const rows: Row[] = [];
	const u = stream(seed, key);
	// A stratified √n × √n jittered lattice when n is square, Halton otherwise.
	const side = Math.round(Math.sqrt(count));
	const lattice = side * side === count;
	for (let k = 0; k < count; k++) {
		const u1 = lattice ? ((k % side) + u(k, 0)) / side : u(k, 0);
		const u2 = lattice ? (Math.floor(k / side) + u(k, 1)) / side : u(k, 1);
		const sample = sampleEmitter(source.emitter, receiver.position, u1, u2);
		if (!sample) {
			rows.push({ g: 0, t: [1, 1, 1] });
			continue;
		}
		const cosR = dot(receiver.normal, sample.direction);
		if (!(cosR > 0)) {
			rows.push({ g: 0, t: [1, 1, 1] });
			continue;
		}
		const g =
			source.kind === 'cone'
				? cosR / sample.pdfSolidAngle
				: (cosR * sample.cosLight) / (sample.distance * sample.distance * sample.pdfArea);
		const t = shadow ? traceSample(scene, receiver, sample, options, work) : ([1, 1, 1] as Rgb);
		rows.push({ g, t });
	}
	return rows;
}

function moments(rows: readonly Row[], open: number | null) {
	let n = 0;
	let plain = 0;
	let plain2 = 0;
	let cv = 0;
	let cv2 = 0;
	let gSum = 0;
	let gtSum = 0;
	for (const { g, t } of rows) {
		if (!t) continue;
		n++;
		const a = g * t[0];
		const b = g * (t[0] - 1);
		plain += a;
		plain2 += a * a;
		cv += b;
		cv2 += b * b;
		gSum += g;
		gtSum += a;
	}
	const variance = (s: number, s2: number) => (n > 1 ? (s2 - (s * s) / n) / (n - 1) : Infinity);
	return {
		n,
		plain: variance(plain, plain2),
		control: open === null ? Infinity : variance(cv, cv2),
		lit: gSum > 0 ? gtSum / gSum : 1,
	};
}

/** Settled direct irradiance at one receiver from one source. */
export function estimateDirect(
	scene: OpticalScene,
	source: DirectSource,
	receiver: DirectReceiver,
	options: DirectOptions,
): DirectEstimate {
	const shadow = options.shadow ?? true;
	const labels: string[] = [];
	if (!shadow) labels.push('artistic-shadow-off');
	const work = { rays: 0, triangles: 0 };
	if (source.kind === 'point') {
		const sample = sampleEmitter(
			{ kind: 'point', position: source.position },
			receiver.position,
			0,
			0,
		);
		const cosR = sample ? dot(receiver.normal, sample.direction) : 0;
		let weight = 0;
		let t: Rgb | null = [1, 1, 1];
		if (sample && cosR > 0) {
			const out: Vec3 = [-sample.direction[0], -sample.direction[1], -sample.direction[2]];
			const d = sample.distance;
			weight = (cosR * (source.profile ? source.profile(out) : 1)) / (d * d);
			if (source.reach !== undefined && source.reach > 0) {
				labels.push('artistic-reach');
				weight *= Math.min(1, Math.max(0, 1 - (d / source.reach) ** 4)) ** 2;
			}
			if (shadow) t = traceSample(scene, receiver, sample, options, work);
		}
		const value = t ?? [0, 0, 0];
		if (!t) labels.push('uncertain-rays');
		return {
			irradiance: [0, 1, 2].map((c) => source.intensity[c]! * weight * value[c]!) as unknown as Rgb,
			open: null,
			branch: 'exact',
			litFraction: t ? value[0] : 0,
			standardError: 0,
			samples: 1,
			accepted: t ? 1 : 0,
			uncertain: t ? 0 : 1,
			quality: labels.some((l) => l.startsWith('artistic')) ? 'artistic' : 'physical',
			labels,
			work,
		};
	}
	const open = openIrradiance(source, receiver);
	let branch: 'plain' | 'control' = options.branch === 'control' && open ? 'control' : 'plain';
	let pilot: DirectEstimate['pilot'];
	if (options.branch === 'auto' && open) {
		const rows = sampleRows(
			scene,
			source,
			receiver,
			options.pilot ?? 32,
			`${source.id}#pilot`,
			options.seed,
			shadow,
			options,
			work,
		);
		const m = moments(rows, open[0]);
		pilot = { plain: m.plain, control: m.control };
		branch = m.control < m.plain ? 'control' : 'plain';
	}
	const rows = sampleRows(
		scene,
		source,
		receiver,
		options.samples,
		`${source.id}#measured`,
		options.seed,
		shadow,
		options,
		work,
	);
	const m = moments(rows, open ? open[0] : null);
	const scaleOf = (c: number) => source.radiance[c]!;
	const sum = [0, 0, 0];
	for (const { g, t } of rows) {
		if (!t) continue;
		for (let c = 0; c < 3; c++) sum[c] += branch === 'control' ? g * (t[c]! - 1) : g * t[c]!;
	}
	const irradiance = [0, 1, 2].map((c) => {
		const mean = m.n ? (sum[c]! / m.n) * scaleOf(c) : 0;
		// `open` already carries the radiance; the correction is in units of g.
		return branch === 'control' ? open![c]! + mean : mean;
	}) as unknown as Rgb;
	const uncertain = rows.filter((r) => !r.t).length;
	if (uncertain) labels.push('uncertain-rays');
	const variance = branch === 'control' ? m.control : m.plain;
	return {
		irradiance,
		open,
		branch,
		litFraction: m.lit,
		standardError: m.n > 1 ? Math.sqrt(variance / m.n) * scaleOf(0) : Infinity,
		samples: rows.length,
		accepted: m.n,
		uncertain,
		quality: shadow ? 'physical' : 'artistic',
		labels,
		...(pilot ? { pilot } : {}),
		work,
	};
}
