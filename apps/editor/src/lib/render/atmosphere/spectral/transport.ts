/**
 * Spectral transport along one straight ray in the E1 atmosphere.
 *
 * For each sample wavelength the ray accumulates transmittance and in-scattered
 * radiance with the analytic step
 *
 *   L += T_front · J · (1 − e^{−σ_t Δ}) / σ_t,   T_front ·= e^{−σ_t Δ},
 *
 * where `J` is the source at the step midpoint: body single scattering
 * `Σ_b E_b (σ_R ρ_R p_R(ν_b) + σ_a ρ_a p_HG(ν_b)) T_b`, plus the multiple
 * scattering `(σ_R ρ_R + σ_a ρ_a) Ψ(r, μ_b) E_b` when a multiple-scattering
 * table is supplied. `T_b` comes from the column table and is zero when the
 * body is below the local horizon of the sample (planetary shadow). Steps are
 * placed on the altitude-level breakpoints of the path so thin layers are
 * resolved on long grazing rays. A ray that meets the ground ends there and
 * adds the transmitted Lambertian ground radiance.
 *
 * Positions are planet-centred in the World frame: the observer sits at
 * `(0, r0, 0)` and World +Y is its radial. Directions are unit World vectors.
 * The visible body discs are never part of this field.
 */

import type { SpectralBasis } from './basis';
import {
	groundDistance,
	pathBreakpoints,
	sampleColumnTable,
	topDistance,
	transmittanceOf,
	type ColumnTable,
	type Columns,
} from './columns';
import { densitiesAt, type Densities, type SpectralMedium } from './medium';
import { MsLookup, sampleMsSource, type MsTable } from './ms-field';
import { meridianCosine } from './ms-grid';

export type Vec3 = readonly [number, number, number];

export function rayleighPhase(nu: number): number {
	return (3 * (1 + nu * nu)) / (16 * Math.PI);
}

export function henyeyGreensteinPhase(nu: number, g: number): number {
	const denominator = 1 + g * g - 2 * g * nu;
	return (1 - g * g) / (4 * Math.PI * denominator * Math.sqrt(denominator));
}

/** A directional body above the atmosphere: unit direction and TOA spectral irradiance. */
export type SpectralBody = {
	readonly direction: Vec3;
	readonly irradiance: Float64Array;
};

/** A spectral table over (radius, body cosine), bilinear. Shared by Ψ and ground irradiance. */
export type RadialTable = {
	readonly key: string;
	readonly radiusCount: number;
	readonly muCount: number;
	readonly groundRadius: number;
	readonly topRadius: number;
	readonly samples: number;
	readonly data: Float64Array;
};

/** Fractional index of the table's radius axis (square-root height mapping). */
function radialAxis(table: RadialTable, r: number): number {
	const h = Math.min(
		1,
		Math.max(0, (r - table.groundRadius) / (table.topRadius - table.groundRadius)),
	);
	return Math.sqrt(h) * (table.radiusCount - 1);
}

export function radialTableRadius(
	table: Pick<RadialTable, 'groundRadius' | 'topRadius' | 'radiusCount'>,
	index: number,
): number {
	const x = index / (table.radiusCount - 1);
	return table.groundRadius + x * x * (table.topRadius - table.groundRadius);
}

/**
 * Cosine of row `index`: `μ = s·|s|`, `s` uniform in [−1, 1], so rows crowd the
 * horizon and terminator where Ψ and the ground diffuse fall by orders of
 * magnitude over a few degrees.
 */
export function radialTableMu(table: Pick<RadialTable, 'muCount'>, index: number): number {
	const s = -1 + (2 * index) / (table.muCount - 1);
	return s * Math.abs(s);
}

function radialMuAxis(table: Pick<RadialTable, 'muCount'>, mu: number): number {
	const m = Math.min(1, Math.max(-1, mu));
	const s = Math.sign(m) * Math.sqrt(Math.abs(m));
	return ((s + 1) / 2) * (table.muCount - 1);
}

/** Floor of the log-domain interpolation, far below any radiance the field resolves. */
const LOG_FLOOR = 1e-30;

const logTables = new WeakMap<RadialTable, Float64Array>();

function logDataOf(table: RadialTable): Float64Array {
	let logs = logTables.get(table);
	if (logs === undefined) {
		logs = new Float64Array(table.data.length);
		for (let i = 0; i < logs.length; i += 1) logs[i] = Math.log(table.data[i]! + LOG_FLOOR);
		logTables.set(table, logs);
	}
	return logs;
}

/**
 * Bilinear lookup in the log domain (twilight values decay exponentially
 * across cells); writes `scale ×` the interpolated spectrum into `out`
 * (accumulating when `add`).
 */
export function sampleRadialTable(
	table: RadialTable,
	r: number,
	mu: number,
	scale: number,
	out: Float64Array,
	add: boolean,
): void {
	const fy = radialAxis(table, r);
	const fx = radialMuAxis(table, mu);
	const x0 = Math.min(table.muCount - 2, Math.floor(fx));
	const y0 = Math.min(table.radiusCount - 2, Math.floor(fy));
	const tx = fx - x0;
	const ty = fy - y0;
	const n = table.samples;
	const i00 = (y0 * table.muCount + x0) * n;
	const i10 = i00 + n;
	const i01 = i00 + table.muCount * n;
	const i11 = i01 + n;
	const w00 = (1 - tx) * (1 - ty);
	const w10 = tx * (1 - ty);
	const w01 = (1 - tx) * ty;
	const w11 = tx * ty;
	const d = logDataOf(table);
	for (let i = 0; i < n; i += 1) {
		const l = d[i00 + i]! * w00 + d[i10 + i]! * w10 + d[i01 + i]! * w01 + d[i11 + i]! * w11;
		const v = Math.max(0, Math.exp(l) - LOG_FLOOR) * scale;
		out[i] = add ? out[i]! + v : v;
	}
}

export type TransportContext = {
	readonly medium: SpectralMedium;
	readonly columns: ColumnTable;
	/** Ψ per unit TOA irradiance; omitted for single scattering only. */
	readonly multiple?: RadialTable | null;
	/** Diffuse sky irradiance on the ground per unit TOA irradiance; omitted: direct only. */
	readonly groundDiffuse?: RadialTable | null;
	/**
	 * Directional multiple-scattering fields (`ms-field.ts`); replaces Ψ when
	 * present. Its ground diffuse is supplied through `groundDiffuse`.
	 */
	readonly directional?: MsTable | null;
};

export type RayOptions = {
	/** Uniform steps per breakpoint segment. */
	readonly segmentSteps?: number;
	/** Add the transmitted ground radiance when the ray meets the ground. Default true. */
	readonly includeGround?: boolean;
	/** Scattering orders from the bodies: 'all' (single + Ψ) or 'single'. */
	readonly orders?: 'all' | 'single';
	/**
	 * Continue through the ground sphere (densities and body visibility held at
	 * their ground values). Aerial-perspective segments end at a rendered
	 * surface, which the flat World ground may place outside the sphere.
	 */
	readonly ignoreGround?: boolean;
	/** Replace both body phase functions by the isotropic 1/4π (Hillaire's Ψ convention). */
	readonly isotropicPhase?: boolean;
	/** Per-step body optical-depth limit (0 disables). Default `MAX_STEP_BODY_DEPTH`. */
	readonly maxBodyDepthStep?: number;
	/** Split the path where it crosses each body's planetary shadow. Default true. */
	readonly shadowSplits?: boolean;
};

export type RayResult = {
	/** In-scattered (plus ground) radiance per sample. */
	readonly radiance: Float64Array;
	/** Transmittance over the integrated length per sample. */
	readonly transmittance: Float64Array;
	readonly groundHit: boolean;
	readonly length: number;
};

export function basisSize(basis: SpectralBasis): number {
	return basis.wavelengths.length;
}

/** Workspace reused across rays of one evaluation; not shared across threads. */
export class RayWorkspace {
	readonly n: number;
	readonly sigmaT: Float64Array;
	readonly bodyT: Float64Array;
	readonly source: Float64Array;
	readonly psi: Float64Array;
	readonly lookup = new MsLookup();
	readonly groundSpectrum: Float64Array;
	readonly densities: Densities = { rayleigh: 0, aerosol: 0, ozone: 0 };
	readonly columns: Columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	constructor(n: number) {
		this.n = n;
		this.sigmaT = new Float64Array(n);
		this.bodyT = new Float64Array(n);
		this.source = new Float64Array(n);
		this.psi = new Float64Array(n);
		this.groundSpectrum = new Float64Array(n);
	}
}

/**
 * Version of the ray integration rules (steps, splits, sources); part of every
 * derived product key. 2: shadow splits, body-depth steps, 4-step segments,
 * directional multiple scattering.
 */
export const TRANSPORT_VERSION = 'e1-transport/2';

export const DEFAULT_SEGMENT_STEPS = 4;
/** Largest optical depth of one integration step at any sample wavelength. */
export const MAX_STEP_OPTICAL_DEPTH = 0.3;
const MAX_STEPS_PER_SEGMENT = 512;

const peakCache = new WeakMap<
	SpectralMedium,
	{ rayleigh: number; aerosol: number; ozone: number }
>();

function peakCoefficients(medium: SpectralMedium): {
	rayleigh: number;
	aerosol: number;
	ozone: number;
} {
	let peak = peakCache.get(medium);
	if (peak === undefined) {
		peak = { rayleigh: 0, aerosol: 0, ozone: 0 };
		for (let i = 0; i < medium.rayleigh.length; i += 1) {
			peak.rayleigh = Math.max(peak.rayleigh, medium.rayleigh[i]!);
			peak.aerosol = Math.max(
				peak.aerosol,
				medium.aerosolScattering[i]! + medium.aerosolAbsorption[i]!,
			);
			peak.ozone = Math.max(peak.ozone, medium.ozone[i]!);
		}
		peakCache.set(medium, peak);
	}
	return peak;
}

const stepDensities: Densities = { rayleigh: 0, aerosol: 0, ozone: 0 };

/**
 * Largest radial span of one step, in molecular scale heights: the midpoint
 * rule on an exponentially varying source errs by about (Δh/H)²/24, so half a
 * scale height bounds it near 1 % even on long, optically thin high-altitude
 * segments (an upward ray's 36 km segment otherwise lost 5–18 %).
 */
const MAX_STEP_SCALE_HEIGHTS = 0.5;

/**
 * Steps for a path piece between radii `ra` and `rb`: at least `minimum`,
 * enough that no step exceeds `MAX_STEP_OPTICAL_DEPTH` at the denser end, and
 * no step spans more than `MAX_STEP_SCALE_HEIGHTS` in radius. Densities are
 * monotone between consecutive breakpoints, so the ends bound it.
 */
export function adaptiveSteps(
	medium: SpectralMedium,
	ra: number,
	rb: number,
	width: number,
	minimum: number,
): number {
	const peak = peakCoefficients(medium);
	let sigma = 0;
	for (const r of [ra, rb]) {
		const d = densitiesAt(medium, r, stepDensities);
		sigma = Math.max(
			sigma,
			peak.rayleigh * d.rayleigh + peak.aerosol * d.aerosol + peak.ozone * d.ozone,
		);
	}
	const radial = Math.ceil(
		Math.abs(rb - ra) / (MAX_STEP_SCALE_HEIGHTS * medium.rayleighScaleHeight),
	);
	return Math.min(
		MAX_STEPS_PER_SEGMENT,
		Math.max(minimum, radial, Math.ceil((sigma * width) / MAX_STEP_OPTICAL_DEPTH)),
	);
}

function radiusAlong(origin: Vec3, direction: Vec3, t: number): number {
	const x = origin[0] + direction[0] * t;
	const y = origin[1] + direction[1] * t;
	const z = origin[2] + direction[2] * t;
	return Math.sqrt(x * x + y * y + z * z);
}

/**
 * Append the distances in (0, length) where the ray enters or leaves the
 * planetary shadow of a body at `s`: the half-cylinder of the ground radius
 * behind the planet, `p·s < 0` and `|p|² − (p·s)² < R_g²`. The column table
 * blocks exactly these points, so splitting here keeps the midpoint rule from
 * straddling the terminator.
 */
export function addShadowCrossings(
	medium: Pick<SpectralMedium, 'groundRadius'>,
	origin: Vec3,
	direction: Vec3,
	s: Vec3,
	length: number,
	points: number[],
): void {
	const a = origin[0] * s[0] + origin[1] * s[1] + origin[2] * s[2];
	const b = direction[0] * s[0] + direction[1] * s[1] + direction[2] * s[2];
	const ow = origin[0] * direction[0] + origin[1] * direction[1] + origin[2] * direction[2];
	const oo = origin[0] * origin[0] + origin[1] * origin[1] + origin[2] * origin[2];
	const qa = 1 - b * b;
	const qb = ow - a * b;
	const qc = oo - a * a - medium.groundRadius * medium.groundRadius;
	if (qa < 1e-12) return;
	const discriminant = qb * qb - qa * qc;
	if (discriminant < 0) return;
	const root = Math.sqrt(discriminant);
	for (const t of [(-qb - root) / qa, (-qb + root) / qa])
		if (t > 0 && t < length && a + t * b < 0) points.push(t);
}

/**
 * Largest change of a body's optical depth (at the most attenuated sample)
 * across one step. The midpoint rule integrates the body transmittance
 * exactly only when it is nearly linear over the step; grazing twilight
 * light crossing the lit layer violates that on long segments.
 */
export const MAX_STEP_BODY_DEPTH = 0.2;

function peakBodyDepth(
	context: TransportContext,
	p: Vec3,
	body: SpectralBody,
	work: RayWorkspace,
): number {
	const r = Math.hypot(p[0], p[1], p[2]);
	const mu = (p[0] * body.direction[0] + p[1] * body.direction[1] + p[2] * body.direction[2]) / r;
	if (!sampleColumnTable(context.columns, r, mu, work.columns)) return Number.NaN;
	const peak = peakCoefficients(context.medium);
	return (
		peak.rayleigh * work.columns.rayleigh +
		peak.aerosol * work.columns.aerosol +
		peak.ozone * work.columns.ozone
	);
}

/** Steps that keep every body's optical-depth change per step within `limit`. */
function bodyDepthSteps(
	context: TransportContext,
	origin: Vec3,
	direction: Vec3,
	ta: number,
	tb: number,
	bodies: readonly SpectralBody[],
	work: RayWorkspace,
	limit: number,
): number {
	let count = 1;
	const pa: Vec3 = [
		origin[0] + direction[0] * ta,
		origin[1] + direction[1] * ta,
		origin[2] + direction[2] * ta,
	];
	const pb: Vec3 = [
		origin[0] + direction[0] * tb,
		origin[1] + direction[1] * tb,
		origin[2] + direction[2] * tb,
	];
	for (const body of bodies) {
		const da = peakBodyDepth(context, pa, body, work);
		const db = peakBodyDepth(context, pb, body, work);
		if (Number.isFinite(da) && Number.isFinite(db))
			count = Math.max(count, Math.ceil(Math.abs(da - db) / limit));
	}
	return Math.min(MAX_STEPS_PER_SEGMENT, count);
}

/** Transmittance below which every sample is treated as extinguished. */
const EXTINGUISHED = 1e-9;

/**
 * Lambertian ground radiance at the ground point `p` (planet-centred), per
 * sample, written into `out`: `ρ/π · Σ_b E_b (T_b μ_b⁺ + D(μ_b))`.
 */
export function groundRadianceAt(
	context: TransportContext,
	p: Vec3,
	bodies: readonly SpectralBody[],
	work: RayWorkspace,
	out: Float64Array,
): Float64Array {
	const medium = context.medium;
	const n = work.n;
	out.fill(0);
	const r = Math.hypot(p[0], p[1], p[2]);
	for (const body of bodies) {
		const mu = (p[0] * body.direction[0] + p[1] * body.direction[1] + p[2] * body.direction[2]) / r;
		if (mu > 0 && sampleColumnTable(context.columns, r, mu, work.columns)) {
			transmittanceOf(medium, work.columns, work.bodyT);
			for (let i = 0; i < n; i += 1) out[i] = out[i]! + body.irradiance[i]! * work.bodyT[i]! * mu;
		}
		if (context.groundDiffuse) {
			sampleRadialTable(context.groundDiffuse, r, mu, 1, work.psi, false);
			for (let i = 0; i < n; i += 1) out[i] = out[i]! + body.irradiance[i]! * work.psi[i]!;
		}
	}
	for (let i = 0; i < n; i += 1) out[i] = (out[i]! * medium.groundAlbedo[i]!) / Math.PI;
	return out;
}

/**
 * Integrate radiance and transmittance from `origin` (planet-centred) along
 * `direction` for at most `maxLength` metres, stopping at the ground or the top.
 */
export function integrateRay(
	context: TransportContext,
	origin: Vec3,
	direction: Vec3,
	maxLength: number,
	bodies: readonly SpectralBody[],
	work: RayWorkspace,
	options: RayOptions = {},
	result?: RayResult,
): RayResult {
	const medium = context.medium;
	const n = work.n;
	const radiance = result?.radiance ?? new Float64Array(n);
	const transmittance = result?.transmittance ?? new Float64Array(n);
	radiance.fill(0);
	transmittance.fill(1);
	const r0 = Math.hypot(origin[0], origin[1], origin[2]);
	const mu = (origin[0] * direction[0] + origin[1] * direction[1] + origin[2] * direction[2]) / r0;
	const toGround = options.ignoreGround ? Number.POSITIVE_INFINITY : groundDistance(medium, r0, mu);
	const toTop = r0 > medium.topRadius ? 0 : topDistance(medium, r0, mu);
	const groundHit = toGround <= maxLength && Number.isFinite(toGround);
	const length = Math.max(0, Math.min(maxLength, groundHit ? toGround : toTop));
	const steps = options.segmentSteps ?? DEFAULT_SEGMENT_STEPS;
	const bodyDepthStep = options.maxBodyDepthStep ?? MAX_STEP_BODY_DEPTH;
	const directional = options.orders !== 'single' ? (context.directional ?? null) : null;
	const withMultiple =
		options.orders !== 'single' && context.multiple != null && directional === null;
	const g = medium.aerosolAsymmetry;
	const nus = bodies.map(
		(b) =>
			direction[0] * b.direction[0] + direction[1] * b.direction[1] + direction[2] * b.direction[2],
	);
	const isotropic = 1 / (4 * Math.PI);
	const phaseR = nus.map((nu) => (options.isotropicPhase ? isotropic : rayleighPhase(nu)));
	const phaseA = nus.map((nu) =>
		options.isotropicPhase ? isotropic : henyeyGreensteinPhase(nu, g),
	);
	if (length > 0) {
		const points = pathBreakpoints(medium, r0, mu, length);
		if (options.shadowSplits !== false) {
			for (const body of bodies)
				addShadowCrossings(medium, origin, direction, body.direction, length, points);
			points.sort((a, b) => a - b);
		}
		let extinguished = false;
		for (let s = 0; s + 1 < points.length && !extinguished; s += 1) {
			const a0 = points[s]!;
			const span = points[s + 1]! - a0;
			let count = adaptiveSteps(
				medium,
				radiusAlong(origin, direction, a0),
				radiusAlong(origin, direction, points[s + 1]!),
				span,
				steps,
			);
			if (bodyDepthStep > 0)
				count = Math.max(
					count,
					bodyDepthSteps(
						context,
						origin,
						direction,
						a0,
						points[s + 1]!,
						bodies,
						work,
						bodyDepthStep,
					),
				);
			const width = span / count;
			for (let k = 0; k < count; k += 1) {
				const t = a0 + (k + 0.5) * width;
				const px = origin[0] + direction[0] * t;
				const py = origin[1] + direction[1] * t;
				const pz = origin[2] + direction[2] * t;
				const r = Math.sqrt(px * px + py * py + pz * pz);
				const d = densitiesAt(medium, r, work.densities);
				const source = work.source;
				source.fill(0);
				for (let b = 0; b < bodies.length; b += 1) {
					const body = bodies[b]!;
					const muB =
						(px * body.direction[0] + py * body.direction[1] + pz * body.direction[2]) / r;
					const lit = sampleColumnTable(context.columns, r, muB, work.columns);
					if (lit) transmittanceOf(medium, work.columns, work.bodyT);
					if (withMultiple) sampleRadialTable(context.multiple!, r, muB, 1, work.psi, false);
					if (directional !== null) {
						const muV = (px * direction[0] + py * direction[1] + pz * direction[2]) / r;
						const cosPhi = meridianCosine(nus[b]!, muV, muB);
						sampleMsSource(
							directional,
							r,
							muB,
							muV,
							cosPhi,
							d.rayleigh,
							d.aerosol,
							work.lookup,
							work.psi,
						);
					}
					const pr = phaseR[b]! * d.rayleigh;
					const pa = phaseA[b]! * d.aerosol;
					for (let i = 0; i < n; i += 1) {
						const sr = medium.rayleigh[i]!;
						const sa = medium.aerosolScattering[i]!;
						let j = lit ? (sr * pr + sa * pa) * work.bodyT[i]! : 0;
						if (withMultiple) j += (sr * d.rayleigh + sa * d.aerosol) * work.psi[i]!;
						else if (directional !== null) j += work.psi[i]!;
						source[i] = source[i]! + j * body.irradiance[i]!;
					}
				}
				for (let i = 0; i < n; i += 1) {
					const sigma =
						medium.rayleigh[i]! * d.rayleigh +
						(medium.aerosolScattering[i]! + medium.aerosolAbsorption[i]!) * d.aerosol +
						medium.ozone[i]! * d.ozone;
					const optical = sigma * width;
					const stepT = Math.exp(-optical);
					const integral = optical > 1e-7 ? (1 - stepT) / sigma : width;
					radiance[i] = radiance[i]! + transmittance[i]! * source[i]! * integral;
					transmittance[i] = transmittance[i]! * stepT;
				}
				let peakT = 0;
				for (let i = 0; i < n; i += 1) peakT = Math.max(peakT, transmittance[i]!);
				if (peakT < EXTINGUISHED) {
					transmittance.fill(0);
					extinguished = true;
					break;
				}
			}
		}
	}
	if (groundHit && options.includeGround !== false) {
		const hit: Vec3 = [
			origin[0] + direction[0] * length,
			origin[1] + direction[1] * length,
			origin[2] + direction[2] * length,
		];
		groundRadianceAt(context, hit, bodies, work, work.groundSpectrum);
		for (let i = 0; i < n; i += 1)
			radiance[i] = radiance[i]! + transmittance[i]! * work.groundSpectrum[i]!;
	}
	return { radiance, transmittance, groundHit, length };
}
