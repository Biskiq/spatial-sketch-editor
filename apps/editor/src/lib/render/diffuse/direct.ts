/**
 * G1 settled direct on display receivers: the correction the raster preview cannot
 * supply, and the reason the installed result counts every photon once.
 *
 * A raster Area light draws its one-sided LTC diffuse with no shadow or medium
 * transmittance at all. It already puts one **open** term on screen. In clear air
 * the settled solve publishes only the occlusion difference; in dense fog it
 * replaces the whole preview term, because the raster has no transmittance node:
 *
 * - clear air: `correction = mean g (T − 1)`, `g = L cos_r cos_l A / r²` — the
 *   control estimator's signed occlusion term (`emitters/estimator.ts`). Adding
 *   it to the preview's LTC open term gives the settled occluded irradiance:
 *   where the receiver is open every sample has `T = 1`, so the correction is
 *   exactly zero and the lit region is never perturbed by sampling noise; where
 *   a blocker covers the emitter it is negative.
 * - dense fog: a per-row independent pilot chooses G1's `plain`
 *   (`mean g T_medium T_V1 − E_open`, which replaces the preview) or `control`
 *   (`mean g (T_medium T_V1 − 1)`, a correction to it) by sample variance.
 *   Control is exactly zero on a clear-path receiver (`T_combined = 1`); plain is
 *   exact under a full blocker. Medium attenuation is applied once. An authored shadow-off
 *   Area is in scope here too: fog is the physical term, not an occlusion policy.
 *
 * The residual is the raster LTC open term against the exact horizon-clipped
 * polygon integral (`polygon.ts`), measured at 0.79 % worst case by the G1
 * browser witness.
 *
 * **Replacement scope.** Only an Area rectangle is replaced: its raster LTC term
 * is open, so D1 can name the difference. A profiled Point is not replaced —
 * its raster color node applies the Type C factor before the shadow map, so its
 * raster direct already carries the profile and the authored shadow. Points,
 * Spots and the celestial distant bodies keep their raster term. Every eligible
 * source carries its entity-scoped `key`, so an installed correction is
 * attributable to the raster source it replaces.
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
import type { FogVolume } from '@portfolio/project-model/units';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import { fogDepth } from '../weather/bounds';
import { polygonFormFactor, rectCorners } from '../emitters/polygon';
import {
	emitterArea,
	emitterNormal,
	EMITTER_OFFSET,
	sampleEmitter,
	type RectEmitter,
	type Vec3,
} from '../emitters/sampling';
import type { CastWork } from './exchange';
import type { DiffuseLight, Rgb } from './types';

/**
 * Per-sample floats: direction to the light (3), distance, |n_L · −ω|, and the
 * RGB transmission. The emitter area is a property of the source, not the sample.
 */
export const DIRECT_STRIDE = 8;

export type SettledRectSource = {
	readonly kind: 'rect';
	/** The realized light's id (the raster source this replaces). */
	readonly key: string;
	readonly preview: 'area-ltc-open';
	readonly emitter: RectEmitter;
	/** Luminance × colour. */
	readonly radiance: Rgb;
	/** Authored shadow; false is an unshadowed policy source, included only in fog. */
	readonly shadow: boolean;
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

export type SettledDirect = {
	readonly sources: readonly SettledRectSource[];
	/** Dense fog owns one replacement mode for both the bank and its consumer. */
	readonly volumetric: boolean;
	/** The volumes the replacement was built for; present when `volumetric`. */
	readonly fog?: readonly FogVolume[];
};

/**
 * Retained-sample identity: emitter frame, the V1 policy that produced T, and
 * the medium the combined transmittance applies. A fog edit therefore re-pilots
 * every row instead of keeping a branch chosen for a different medium.
 */
const fogIdentity = (fog: readonly FogVolume[] | undefined): string =>
	fog
		?.map((volume) =>
			[...volume.center, ...volume.halfSize, volume.density, volume.yaw]
				.map((value) => value.toPrecision(6))
				.join(','),
		)
		.join(';') ?? 'clear';

export const directFrame = (source: SettledRectSource, fog?: readonly FogVolume[]): string =>
	`${source.geometry}|shadow:${source.shadow ? 1 : 0}|fog:${fogIdentity(fog)}`;

/** The emitter frame a retained rectangle sample depends on. */
const rectGeometry = (emitter: RectEmitter): string =>
	[...emitter.center, ...emitter.u, ...emitter.v].map((v) => v.toPrecision(12)).join(',');

/**
 * The raster previews a settled correction replaces. A source whose raster term is
 * already the physical term (a profiled Point's color node, an ordinary Point, a
 * Spot, the Sun/Moon distant body) is absent: its raster term stays the one direct
 * term. In clear air an Area whose authored shadow is off is policy: its open term
 * is the whole term. In fog every Area is in scope, because the preview has no
 * source-transmittance term to stand for the settled result.
 */
export function settledDirect(
	lights: readonly DiffuseLight[],
	fog?: readonly FogVolume[],
): SettledDirect {
	const sources: SettledRectSource[] = [];
	// The raster Area preview has no source-transmittance node. In fog the
	// correction must replace its whole open term, not only the occluded part,
	// so even an authored shadow-off Area is in scope. Clear air keeps the
	// accepted policy: an unshadowed Area's open preview is the whole term.
	const volumetric = fog?.some((volume) => volume.density > 0) ?? false;
	for (const light of lights) {
		if (light.kind !== 'rect') continue;
		if (!light.shadow && !volumetric) continue;
		sources.push({
			kind: 'rect',
			key: light.key,
			preview: 'area-ltc-open',
			emitter: light.emitter,
			radiance: light.radiance,
			shadow: light.shadow,
			area: emitterArea(light.emitter),
			geometry: rectGeometry(light.emitter),
		});
	}
	return {
		sources,
		volumetric,
		fog: volumetric ? fog : undefined,
	};
}

/** The estimator one retained row's correction is summed with. */
export type DirectBranch = 'plain' | 'control';

/** Retained finite-emitter samples of one area source from one display point. */
export type DirectRow = {
	/** The emitter frame and authored shadow policy (`directFrame`). */
	readonly frame: string;
	readonly count: number;
	readonly data: Float32Array;
	/** V1 returned uncertainty: the sample contributes no correction and is recast. */
	readonly uncertain: Uint8Array;
	/** 1 where the sample is a definite G4-owned dielectric block (WS1a). */
	readonly g4Owned?: Uint8Array;
	/** Caster revision per blocked sample (`''` otherwise). */
	readonly caster?: string[];
	/**
	 * Fog only: an independent pilot chose `plain` or `control` for this row.
	 * Clear air keeps the accepted control estimator.
	 */
	readonly branch: DirectBranch;
};

export function emptyDirectRow(
	frame: string,
	count: number,
	branch: DirectBranch = 'control',
): DirectRow {
	const data = new Float32Array(count * DIRECT_STRIDE);
	data.fill(Number.NaN);
	return { frame, count, data, uncertain: new Uint8Array(count), branch };
}

export function cloneDirectRow(row: DirectRow): DirectRow {
	return {
		frame: row.frame,
		count: row.count,
		data: row.data.slice(),
		uncertain: row.uncertain.slice(),
		...(row.g4Owned ? { g4Owned: row.g4Owned.slice() } : {}),
		...(row.caster ? { caster: row.caster.slice() } : {}),
		branch: row.branch,
	};
}

export const directBytes = (row: DirectRow) =>
	row.data.byteLength +
	row.uncertain.byteLength +
	(row.g4Owned?.byteLength ?? 0) +
	(row.caster?.reduce((n, tag) => n + 2 * tag.length + 2, 0) ?? 0);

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
	const clearTag = () => {
		if (!row.g4Owned) return;
		row.g4Owned[k] = 0;
		row.caster![k] = '';
	};
	const tagZero = (caster: string) => {
		if (!row.g4Owned) {
			(row as { g4Owned?: Uint8Array }).g4Owned = new Uint8Array(row.count);
			(row as { caster?: string[] }).caster = Array.from({ length: row.count }, () => '');
		}
		row.g4Owned![k] = 1;
		row.caster![k] = caster;
	};
	clearTag();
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
	data.set(hit.direction, at);
	data[at + 3] = hit.distance;
	data[at + 4] = hit.cosLight;
	// An authored shadow-off Area is open: T = 1, and no segment is traced.
	// It is retained in fog, where the correction replaces the preview's open
	// term with the medium-attenuated settled term.
	if (!source.shadow) {
		row.uncertain[k] = 0;
		data.set([1, 1, 1], at + 5);
		return;
	}
	const result = queryOpticalScene(scene, {
		kind: 'segment',
		start,
		end,
		mip: 0,
		blockBackfaces: true,
		dielectrics: 'g4-owned-zero',
	});
	work.rays++;
	work.triangles += result.work.triangles;
	if (result.status === 'uncertain') {
		// Never read as occlusion: the preview's open term stands and the sample is
		// recast on the next update.
		work.uncertain++;
		row.uncertain[k] = 1;
		data.fill(1, at + 5, at + DIRECT_STRIDE);
		return;
	}
	row.uncertain[k] = 0;
	// A qualified dielectric block is a definite G4-owned zero: T = 0 (not the
	// preview's open T = 1), so the control correction `g(T − 1)` closes the
	// raster's open Area term with no uncertainty. This is the WS1a G1 fix.
	if (result.status === 'segment' && result.dielectric?.g4Owned)
		tagZero(result.dielectric.caster ?? '');
	const open = result.status === 'segment' && result.termination === 'endpoint';
	const t = open ? result.transmission : [0, 0, 0];
	data.set(t, at + 5);
}

/**
 * Pick the estimator with the lower sample variance over an independent pilot,
 * using the same combined `medium × V1` transmittance as the correction.
 *
 * `control` is exactly zero when every sample is on a clear path
 * (`T_combined = 1`), so an open receiver keeps the raster preview untouched;
 * `plain` is exact when every sample is blocked (`T = 0`), so a fully shadowed
 * receiver goes to black. The
 * pilot has its own stream: the measured batch never selects its own branch,
 * which is G1's `auto` rule (`emitters/estimator.ts`). Channel 0 sets the branch
 * because the RGB factors share the geometry and only its scale differs.
 */
export function chooseDirectBranch(
	source: SettledRectSource,
	pilot: DirectRow,
	origin: Vec3,
	normal: Vec3,
	fog: readonly FogVolume[] | undefined,
): DirectBranch {
	let n = 0;
	let plain = 0;
	let plain2 = 0;
	let control = 0;
	let control2 = 0;
	for (let k = 0; k < pilot.count; k++) {
		const at = k * DIRECT_STRIDE;
		const data = pilot.data;
		if (Number.isNaN(data[at]!)) continue;
		const distance = data[at + 3]!;
		if (!(distance > 0)) continue;
		const cos = normal[0] * data[at]! + normal[1] * data[at + 1]! + normal[2] * data[at + 2]!;
		if (!(cos > 0)) continue;
		const g = (cos * data[at + 4]! * source.area) / (distance * distance);
		const to: Vec3 = [data[at]!, data[at + 1]!, data[at + 2]!];
		const medium = fog === undefined ? 1 : Math.exp(-fogDepth(fog, origin, to, distance));
		const t = medium * data[at + 5]!;
		const a = g * t;
		const b = g * (t - 1);
		n++;
		plain += a;
		plain2 += a * a;
		control += b;
		control2 += b * b;
	}
	if (n < 2) return 'control';
	const variance = (s: number, s2: number) => (s2 - (s * s) / n) / (n - 1);
	return variance(control, control2) <= variance(plain, plain2) ? 'control' : 'plain';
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
	const volumetric = settled.volumetric;
	const fog = settled.fog ?? [];
	for (const source of settled.sources) {
		const row = rows.get(source.key);
		if (row === undefined) continue;
		const plain = volumetric && row.branch === 'plain';
		const sum = [0, 0, 0];
		let accepted = 0;
		for (let k = 0; k < row.count; k++) {
			const at = k * DIRECT_STRIDE;
			const data = row.data;
			if (Number.isNaN(data[at]!)) continue;
			accepted++;
			const distance = data[at + 3]!;
			if (!(distance > 0)) continue;
			const to: Vec3 = [data[at]!, data[at + 1]!, data[at + 2]!];
			const cos = normal[0] * to[0] + normal[1] * to[1] + normal[2] * to[2];
			if (!(cos > 0)) continue;
			const g = (cos * data[at + 4]! * source.area) / (distance * distance);
			const medium = volumetric ? Math.exp(-fogDepth(fog, origin, to, distance)) : 1;
			if (!plain) {
				// g (T_combined − 1): the independent pilot chose control. A
				// clear-path sample has T_combined = 1 and contributes exactly zero.
				for (let c = 0; c < 3; c++) sum[c] += g * (medium * data[at + 5 + c]! - 1);
			} else {
				// g T_combined: the independent pilot chose plain, which absorbs
				// the whole fogged term and replaces the preview below.
				for (let c = 0; c < 3; c++) sum[c] += g * medium * data[at + 5 + c]!;
			}
		}
		if (accepted === 0) continue;
		// Plain replaces the whole preview; control corrects it and subtracts nothing.
		const open = plain ? openIrradiance(source, origin, normal) : [0, 0, 0];
		for (let c = 0; c < 3; c++) out[c] += (source.radiance[c]! * sum[c]!) / accepted - open[c]!;
	}
}

/** The raster LTC preview's unblocked irradiance of one source at one point. */
function openIrradiance(source: SettledRectSource, origin: Vec3, normal: Vec3): Rgb {
	const f = polygonFormFactor(
		origin,
		normal,
		rectCorners(source.emitter),
		emitterNormal(source.emitter),
	);
	const e = Math.PI * f;
	return [e * source.radiance[0]!, e * source.radiance[1]!, e * source.radiance[2]!];
}

/**
 * The raster preview's whole unblocked irradiance: what the LTC Areas draw at
 * this point, exactly the horizon-clipped polygon integral. Reported for
 * qualification; never added to the correction.
 */
export function previewIrradiance(settled: SettledDirect, origin: Vec3, normal: Vec3): Rgb {
	const out: Rgb = [0, 0, 0];
	for (const source of settled.sources) {
		const open = openIrradiance(source, origin, normal);
		for (let c = 0; c < 3; c++) out[c] += open[c]!;
	}
	return out;
}
