/**
 * G1 settled direct on display receivers: the correction the raster preview cannot
 * supply, and the reason the installed result counts every photon once.
 *
 * A raster Area light draws its one-sided LTC diffuse with no shadow at all; a
 * profiled Point previews as the isotropic Point of equal flux. Both already put
 * one **open** term on screen. The settled solve therefore publishes only the
 * difference to the finite-source result, per display point and normal:
 *
 * - `rect`: `correction = mean g (T − 1)`, `g = L cos_r cos_l A / r²` — the control
 *   estimator's signed occlusion term (`emitters/estimator.ts`). Adding it to the
 *   preview's LTC open term gives the settled occluded irradiance: where the
 *   receiver is open every sample has `T = 1`, so the correction is exactly zero
 *   and the lit region is never perturbed by sampling noise; where a blocker
 *   covers the emitter it is negative. The residual is the raster LTC open term
 *   against the exact horizon-clipped polygon integral (`polygon.ts`), measured at
 *   0.79 % worst case by the G1 browser witness.
 * - `point`: `correction = preview(n) · (4π h(ω) / ∫h dω − 1)`, the exact
 *   directional redistribution of the preview's same flux. No sampling and no
 *   shadow: a profiled Point that draws a raster shadow map is withheld instead
 *   (below), because its preview's visibility belongs to that map and D1 cannot
 *   separate it from the open term.
 *
 * **Replacement scope.** A source is eligible only when its raster term is an open
 * preview D1 can name: an Area rectangle, or a profiled Point with no raster
 * shadow (`castShadow: false`) and no Spot cone. Points, Spots and the celestial
 * distant bodies keep their raster term and get no correction, so their
 * shadow-mapped direct is never added twice. Every eligible source carries its
 * entity-scoped `key`, so an installed correction is attributable to the raster
 * source it replaces.
 *
 * **Provisional raster.** The correction travels in its own signed direct bank,
 * which the Stage installs beside the display bank. While interaction suspends
 * or invalidates the display publication, the raster preview alone lights the
 * World — the same fallback LF5 already uses — so no frame loses its direct light.
 *
 * Segments follow the G1 estimator: both endpoints are offset before the direction
 * and finite length are taken, and the emitter end is pulled back by
 * `EMITTER_OFFSET`, so a flush-mounted panel never blocks its own light.
 */
import type { PhotometricTable } from '@portfolio/project-model/photometry';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { ProfileFrame } from '../emitters/profile';
import { profileFactor } from '../emitters/profile';
import { polygonFormFactor, rectCorners } from '../emitters/polygon';
import {
	emitterArea,
	emitterNormal,
	sampleEmitter,
	type RectEmitter,
	type Vec3,
} from '../emitters/sampling';
import type { CastWork } from './exchange';
import { pointFalloff } from './sources';
import type { DiffuseLight, Rgb } from './types';

/** The emitter-end pull-back, metres (`estimator.ts` `traceSample`). */
export const EMITTER_OFFSET = 1e-5;

/**
 * Per-sample floats: direction to the light (3), distance, |n_L · −ω|, and the
 * RGB transmission. The emitter area is a property of the source, not the sample.
 */
export const DIRECT_STRIDE = 8;

/** A raster preview this correction replaces, named so a consumer can say which. */
export type DirectPreview = 'area-ltc-open' | 'point-equal-flux';

export type SettledRectSource = {
	readonly kind: 'rect';
	/** The realized light's id (the raster source this replaces). */
	readonly key: string;
	readonly preview: 'area-ltc-open';
	readonly emitter: RectEmitter;
	/** Luminance × colour. */
	readonly radiance: Rgb;
	/** Emitting area, m². */
	readonly area: number;
	/**
	 * Geometric identity: the emitter frame the retained samples were drawn in.
	 * A different centre, orientation or size invalidates every sample; radiance
	 * and profile edits do not, because those are applied when the correction is
	 * summed.
	 */
	readonly geometry: string;
};

export type SettledProfileSource = {
	readonly kind: 'profile';
	readonly key: string;
	readonly preview: 'point-equal-flux';
	readonly position: Vec3;
	/** The preview's isotropic candela of equal flux, per channel. */
	readonly equalFlux: Rgb;
	readonly profile: {
		readonly table: PhotometricTable;
		readonly peak: number;
		readonly axes: ProfileFrame;
	};
	/** ∫h dω over the sphere, table scale × sr. */
	readonly integral: number;
	/** three.js decay and distance cutoff of the realized Point. */
	readonly falloff: { readonly decay: number; readonly range: number };
};

export type SettledSource = SettledRectSource | SettledProfileSource;

export type SettledDirect = {
	readonly sources: readonly SettledSource[];
	/** Stable identity of the replaced set (sources and their previews). */
	readonly key: string;
	/**
	 * Preview labels for a raster source whose visibility D1 cannot separate. A
	 * consumer must surface them; nothing is installed for that source.
	 */
	readonly withheld: readonly string[];
};

/** The preview label of a profiled Point that draws its own raster shadow. */
export const WITHHELD_SHADOWED_PROFILE = 'settled-direct-withheld:raster-shadow';

/** The emitter frame a retained rectangle sample depends on. */
const rectGeometry = (emitter: RectEmitter): string =>
	[...emitter.center, ...emitter.u, ...emitter.v].map((v) => v.toPrecision(12)).join(',');

/**
 * The raster previews a settled correction replaces. A source whose raster term is
 * already the exact physical term (an ordinary Point, a Spot, the Sun/Moon distant
 * body) is absent: its raster shadow map stays the one direct term.
 */
export function settledDirect(lights: readonly DiffuseLight[]): SettledDirect {
	const sources: SettledSource[] = [];
	const withheld: string[] = [];
	for (const light of lights) {
		if (light.kind === 'rect') {
			// An authored `castShadow: false` is a policy, not an optimisation: the
			// raster open term is the whole term, so nothing may darken it.
			if (!light.shadow) continue;
			sources.push({
				kind: 'rect',
				key: light.key,
				preview: 'area-ltc-open',
				emitter: light.emitter,
				radiance: light.radiance,
				area: emitterArea(light.emitter),
				geometry: rectGeometry(light.emitter),
			});
			continue;
		}
		if (light.kind !== 'point' || light.profile === undefined) continue;
		// A Spot cone is out of scope for its own reason; only a raster shadow map
		// makes the preview's visibility unnameable, and only that is withheld.
		if (light.cone !== undefined) continue;
		if (light.rasterShadow === true) {
			if (!withheld.includes(WITHHELD_SHADOWED_PROFILE)) withheld.push(WITHHELD_SHADOWED_PROFILE);
			continue;
		}
		const { table, peak, axes, integral } = light.profile;
		const equal = integral > 0 && peak > 0 ? integral / (peak * 4 * Math.PI) : 0;
		sources.push({
			kind: 'profile',
			key: light.key,
			preview: 'point-equal-flux',
			position: light.position,
			equalFlux: [
				light.intensity[0] * equal,
				light.intensity[1] * equal,
				light.intensity[2] * equal,
			],
			profile: { table, peak, axes },
			integral,
			falloff: { decay: light.decay ?? 2, range: light.range ?? 0 },
		});
	}
	return {
		sources,
		key: JSON.stringify(sources.map((source) => [source.key, source.preview])),
		withheld,
	};
}

/** Retained finite-emitter samples of one area source from one display point. */
export type DirectRow = {
	/** The emitter frame the samples were drawn in (`SettledRectSource.geometry`). */
	readonly frame: string;
	readonly count: number;
	readonly data: Float32Array;
	/** V1 returned uncertainty: the sample contributes no correction and is recast. */
	readonly uncertain: Uint8Array;
};

export function emptyDirectRow(frame: string, count: number): DirectRow {
	const data = new Float32Array(count * DIRECT_STRIDE);
	data.fill(Number.NaN);
	return { frame, count, data, uncertain: new Uint8Array(count) };
}

export function cloneDirectRow(row: DirectRow): DirectRow {
	return {
		frame: row.frame,
		count: row.count,
		data: row.data.slice(),
		uncertain: row.uncertain.slice(),
	};
}

export const directBytes = (row: DirectRow) => row.data.byteLength + row.uncertain.byteLength;

/**
 * Draw and trace one uniform-area sample of `source` from `start` (the display
 * point already offset off its surface). `sample(dimension)` is the point's own
 * stream, so a retained record recasts bit for bit.
 */
export function castDirectSample(
	scene: OpticalScene,
	source: SettledRectSource,
	start: Vec3,
	row: DirectRow,
	k: number,
	/** The point's stream: `(index, dimension) → [0, 1)`. */
	uv: (index: number, dimension: number) => number,
	work: CastWork,
): void {
	const at = k * DIRECT_STRIDE;
	const data = row.data;
	const hit = sampleEmitter(source.emitter, start, uv(k, 0), uv(k, 1));
	if (hit === null) {
		// Behind or on the emitting face: no light and nothing a blocker can change.
		data.fill(Number.NaN, at, at + 3);
		data.fill(1, at + 5, at + DIRECT_STRIDE);
		row.uncertain[k] = 0;
		return;
	}
	const keep = Math.max(0, hit.distance - EMITTER_OFFSET);
	const end: Vec3 = [
		start[0] + hit.direction[0] * keep,
		start[1] + hit.direction[1] * keep,
		start[2] + hit.direction[2] * keep,
	];
	const result = queryOpticalScene(scene, {
		kind: 'segment',
		start,
		end,
		mip: 0,
		blockBackfaces: true,
	});
	work.rays++;
	work.triangles += result.work.triangles;
	data.set(hit.direction, at);
	data[at + 3] = hit.distance;
	data[at + 4] = hit.cosLight;
	if (result.status === 'uncertain') {
		// Never read as occlusion: the preview's open term stands and the sample is
		// recast on the next update.
		work.uncertain++;
		row.uncertain[k] = 1;
		data.fill(1, at + 5, at + DIRECT_STRIDE);
		return;
	}
	row.uncertain[k] = 0;
	const open = result.status === 'segment' && result.termination === 'endpoint';
	const t = open ? result.transmission : [0, 0, 0];
	data.set(t, at + 5);
}

/**
 * Add the settled correction of every eligible source at `origin` with unit
 * `normal` into `out`. `rows` are the retained samples of this display point.
 */
export function directCorrection(
	settled: SettledDirect,
	rows: ReadonlyMap<string, DirectRow>,
	origin: Vec3,
	normal: Vec3,
	out: Rgb,
): void {
	for (const source of settled.sources) {
		if (source.kind === 'rect') {
			const row = rows.get(source.key);
			if (row === undefined) continue;
			const sum = [0, 0, 0];
			let accepted = 0;
			for (let k = 0; k < row.count; k++) {
				const at = k * DIRECT_STRIDE;
				const data = row.data;
				if (Number.isNaN(data[at]!)) continue;
				accepted++;
				const distance = data[at + 3]!;
				if (!(distance > 0)) continue;
				const cos = normal[0] * data[at]! + normal[1] * data[at + 1]! + normal[2] * data[at + 2]!;
				if (!(cos > 0)) continue;
				const g = (cos * data[at + 4]! * source.area) / (distance * distance);
				// g (T − 1): the control estimator's signed occlusion term. An open
				// sample has T = 1 and contributes exactly zero.
				for (let c = 0; c < 3; c++) sum[c] += g * (data[at + 5 + c]! - 1);
			}
			if (accepted === 0) continue;
			for (let c = 0; c < 3; c++) out[c] += (source.radiance[c]! * sum[c]!) / accepted;
			continue;
		}
		const v: Vec3 = [
			source.position[0] - origin[0],
			source.position[1] - origin[1],
			source.position[2] - origin[2],
		];
		const distance = Math.hypot(v[0], v[1], v[2]);
		if (!(distance > 0)) continue;
		const to: Vec3 = [v[0] / distance, v[1] / distance, v[2] / distance];
		const cos = normal[0] * to[0] + normal[1] * to[1] + normal[2] * to[2];
		if (!(cos > 0)) continue;
		const falloff = pointFalloff(source.falloff, distance, to);
		const h = profileFactor(source.profile.table, source.profile.peak, source.profile.axes, [
			-to[0],
			-to[1],
			-to[2],
		]);
		// `integral` is ∫h dω in the table's own scale; ∫φ dω of the normalized
		// factor φ = h / peak is integral / peak. The factor is then the exact ratio
		// of the profiled candela to the preview's equal-flux candela, minus one.
		const normalized = source.profile.peak > 0 ? source.integral / source.profile.peak : 0;
		const factor = normalized > 0 ? (4 * Math.PI * h) / normalized - 1 : 0;
		const scale = cos * falloff * factor;
		for (let c = 0; c < 3; c++) out[c] += source.equalFlux[c]! * scale;
	}
}

/**
 * The raster preview's own unblocked irradiance at this point and normal: what the
 * LTC Area draws (exactly the horizon-clipped polygon integral), or the isotropic
 * Point of equal flux. Reported for qualification; never added to the correction.
 */
export function previewIrradiance(settled: SettledDirect, origin: Vec3, normal: Vec3): Rgb {
	const out: Rgb = [0, 0, 0];
	for (const source of settled.sources) {
		if (source.kind === 'rect') {
			const f = polygonFormFactor(
				origin,
				normal,
				rectCorners(source.emitter),
				emitterNormal(source.emitter),
			);
			const e = Math.PI * f;
			for (let c = 0; c < 3; c++) out[c] += e * source.radiance[c]!;
			continue;
		}
		const v: Vec3 = [
			source.position[0] - origin[0],
			source.position[1] - origin[1],
			source.position[2] - origin[2],
		];
		const distance = Math.hypot(v[0], v[1], v[2]);
		if (!(distance > 0)) continue;
		const to: Vec3 = [v[0] / distance, v[1] / distance, v[2] / distance];
		const cos = normal[0] * to[0] + normal[1] * to[1] + normal[2] * to[2];
		if (!(cos > 0)) continue;
		const scale = cos * pointFalloff(source.falloff, distance, to);
		for (let c = 0; c < 3; c++) out[c] += source.equalFlux[c]! * scale;
	}
	return out;
}
