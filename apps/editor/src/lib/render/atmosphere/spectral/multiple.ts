/**
 * Recipe-level spectral tables: Hillaire's multiple-scattering transfer Ψ and
 * the ground's diffuse sky irradiance, both per unit top-of-atmosphere body
 * irradiance and independent of instant, observer and camera.
 *
 * Ψ (Hillaire 2020): at each (r, μ_b) the second-order radiance arriving
 * isotropically, `L₂ = ∫ L′(ω) p_u dω`, and the transfer fraction
 * `f = ∫ ∫ σ_s T dt p_u dω` are integrated over a sphere quadrature; higher
 * orders are summed as the geometric series `Ψ = L₂ / (1 − f)`. `L′` contains
 * body single scattering along ω (with the medium's phase functions, or the
 * isotropic phase of Hillaire's reference implementation) and the direct-lit
 * Lambertian ground. Multiple scattering at a point is then `σ_s(x)·Ψ(r, μ_b)`.
 *
 * D(μ_b): diffuse sky irradiance on the horizontal ground, the cosine-weighted
 * hemisphere integral of the sky radiance (single + Ψ) seen from the ground.
 */

import { buildColumnTable, pathBreakpoints, type ColumnTable } from './columns';
import { densitiesAt, type SpectralMedium } from './medium';
import type { MsTable } from './ms-field';
import {
	adaptiveSteps,
	TRANSPORT_VERSION,
	integrateRay,
	radialTableMu,
	radialTableRadius,
	RayWorkspace,
	type RadialTable,
	type SpectralBody,
	type TransportContext,
	type Vec3,
} from './transport';

/** Fibonacci sphere directions (unit vectors), deterministic. */
export function sphereDirections(count: number): Vec3[] {
	const directions: Vec3[] = [];
	const golden = Math.PI * (3 - Math.sqrt(5));
	for (let i = 0; i < count; i += 1) {
		const y = 1 - (2 * (i + 0.5)) / count;
		const radius = Math.sqrt(Math.max(0, 1 - y * y));
		const phi = golden * i;
		directions.push([radius * Math.cos(phi), y, radius * Math.sin(phi)]);
	}
	return directions;
}

export type MultipleScatteringOptions = {
	readonly radiusCount?: number;
	readonly muCount?: number;
	/** Sphere quadrature directions. */
	readonly directions?: number;
	/** Breakpoint-segment subdivision of each quadrature ray. */
	readonly segmentSteps?: number;
	/** Single-scattering phase inside L′: the medium's phases or Hillaire's isotropic phase. */
	readonly phase?: 'medium' | 'isotropic';
	/** Observer for diagnostics: receives the transfer fraction f per cell (max over samples). */
	readonly observe?: (cell: { r: number; mu: number; f: Float64Array }) => void;
};

export const MULTIPLE_SCATTERING_DEFAULTS = {
	radiusCount: 32,
	muCount: 32,
	directions: 64,
	segmentSteps: 2,
	phase: 'medium',
} as const;

/** Unit-irradiance body at cosine `mu` from the local zenith (+Y) in the XY plane. */
function unitBody(n: number, mu: number): SpectralBody {
	const s = Math.sqrt(Math.max(0, 1 - mu * mu));
	return { direction: [s, mu, 0], irradiance: new Float64Array(n).fill(1) };
}

export function multipleScatteringKey(
	medium: SpectralMedium,
	options: MultipleScatteringOptions = {},
): string {
	const o = { ...MULTIPLE_SCATTERING_DEFAULTS, ...options };
	return `e1-ms/2|${medium.recipeKey}|${o.radiusCount}x${o.muCount}|${o.directions}|${o.segmentSteps}|${o.phase}`;
}

export function buildMultipleScatteringTable(
	medium: SpectralMedium,
	columns: ColumnTable,
	options: MultipleScatteringOptions = {},
): RadialTable {
	const o = { ...MULTIPLE_SCATTERING_DEFAULTS, ...options };
	const n = medium.basis.wavelengths.length;
	const shape = {
		radiusCount: o.radiusCount,
		muCount: o.muCount,
		groundRadius: medium.groundRadius,
		topRadius: medium.topRadius,
	};
	const data = new Float64Array(o.radiusCount * o.muCount * n);
	const directions = sphereDirections(o.directions);
	const weight = 1 / o.directions; // p_u dω = (1/4π)(4π/N)
	const work = new RayWorkspace(n);
	const context: TransportContext = { medium, columns };
	const l2 = new Float64Array(n);
	const f = new Float64Array(n);
	const scatter = new Float64Array(n);
	const transferT = new Float64Array(n);
	for (let y = 0; y < o.radiusCount; y += 1) {
		const r = Math.min(
			medium.topRadius - 1,
			Math.max(medium.groundRadius + 1, radialTableRadius(shape, y)),
		);
		const origin: Vec3 = [0, r, 0];
		for (let x = 0; x < o.muCount; x += 1) {
			const mu = radialTableMu(shape, x);
			const body = unitBody(n, mu);
			l2.fill(0);
			f.fill(0);
			for (const direction of directions) {
				const ray = integrateRay(
					context,
					origin,
					direction,
					Number.POSITIVE_INFINITY,
					[body],
					work,
					{
						segmentSteps: o.segmentSteps,
						orders: 'single',
						isotropicPhase: o.phase === 'isotropic',
					},
				);
				transferFraction(medium, origin, direction, ray.length, o.segmentSteps, scatter, transferT);
				for (let i = 0; i < n; i += 1) {
					l2[i] = l2[i]! + ray.radiance[i]! * weight;
					f[i] = f[i]! + scatter[i]! * weight;
				}
			}
			const index = (y * o.muCount + x) * n;
			for (let i = 0; i < n; i += 1) data[index + i] = l2[i]! / (1 - Math.min(f[i]!, 0.999));
			o.observe?.({ r, mu, f: f.slice() });
		}
	}
	return {
		key: multipleScatteringKey(medium, options),
		...shape,
		samples: n,
		data,
	};
}

/** `∫ σ_s(t) T(0,t) dt` along the ray, per sample (single-scattering albedo path integral). */
function transferFraction(
	medium: SpectralMedium,
	origin: Vec3,
	direction: Vec3,
	length: number,
	segmentSteps: number,
	out: Float64Array,
	transmittance: Float64Array,
): void {
	out.fill(0);
	transmittance.fill(1);
	if (length <= 0) return;
	const r0 = origin[1];
	const mu = direction[1];
	const points = pathBreakpoints(medium, r0, mu, length);
	const d = { rayleigh: 0, aerosol: 0, ozone: 0 };
	for (let s = 0; s + 1 < points.length; s += 1) {
		const span = points[s + 1]! - points[s]!;
		const ra = Math.hypot(
			direction[0] * points[s]!,
			r0 + direction[1] * points[s]!,
			direction[2] * points[s]!,
		);
		const rb = Math.hypot(
			direction[0] * points[s + 1]!,
			r0 + direction[1] * points[s + 1]!,
			direction[2] * points[s + 1]!,
		);
		const count = adaptiveSteps(medium, ra, rb, span, segmentSteps);
		const width = span / count;
		for (let k = 0; k < count; k += 1) {
			const t = points[s]! + (k + 0.5) * width;
			const px = direction[0] * t;
			const py = r0 + direction[1] * t;
			const pz = direction[2] * t;
			densitiesAt(medium, Math.sqrt(px * px + py * py + pz * pz), d);
			for (let i = 0; i < out.length; i += 1) {
				const scattering =
					medium.rayleigh[i]! * d.rayleigh + medium.aerosolScattering[i]! * d.aerosol;
				const sigma =
					scattering + medium.aerosolAbsorption[i]! * d.aerosol + medium.ozone[i]! * d.ozone;
				const optical = sigma * width;
				const stepT = Math.exp(-optical);
				const integral = optical > 1e-7 ? (1 - stepT) / sigma : width;
				out[i] = out[i]! + transmittance[i]! * scattering * integral;
				transmittance[i] = transmittance[i]! * stepT;
			}
		}
	}
}

export type GroundIrradianceOptions = {
	readonly muCount?: number;
	/**
	 * Hemisphere quadrature: elevation rings × azimuth sectors. Rings follow the
	 * sky field's quadratic elevation layout (dense at the horizon, where the
	 * twilight sky concentrates), each weighted by its exact `∫cos θ dΩ`.
	 */
	readonly rings?: number;
	readonly sectors?: number;
	readonly segmentSteps?: number;
};

export const GROUND_IRRADIANCE_DEFAULTS = {
	muCount: 96,
	rings: 12,
	sectors: 24,
	segmentSteps: 2,
} as const;

/**
 * Diffuse sky irradiance on the horizontal ground per unit TOA body irradiance,
 * as a two-row radial table (both rows hold the ground value).
 */
export function buildGroundIrradianceTable(
	medium: SpectralMedium,
	columns: ColumnTable,
	multiple: RadialTable | null,
	options: GroundIrradianceOptions = {},
): RadialTable {
	const o = { ...GROUND_IRRADIANCE_DEFAULTS, ...options };
	const n = medium.basis.wavelengths.length;
	const shape = {
		radiusCount: 2,
		muCount: o.muCount,
		groundRadius: medium.groundRadius,
		topRadius: medium.topRadius,
	};
	const data = new Float64Array(2 * o.muCount * n);
	const work = new RayWorkspace(n);
	const context: TransportContext = { medium, columns, multiple };
	const origin: Vec3 = [0, medium.groundRadius + 0.01, 0];
	for (let x = 0; x < o.muCount; x += 1) {
		const body = unitBody(n, radialTableMu(shape, x));
		const sum = new Float64Array(n);
		for (let ring = 0; ring < o.rings; ring += 1) {
			// Elevation band [lo, hi] with lo = (ring/rings)²·π/2; its cosine-weighted
			// measure per sector is (sin²hi − sin²lo)·π / sectors.
			const lo = (ring / o.rings) ** 2 * (Math.PI / 2);
			const hi = ((ring + 1) / o.rings) ** 2 * (Math.PI / 2);
			const elevation = ((ring + 0.5) / o.rings) ** 2 * (Math.PI / 2);
			const sinT = Math.cos(elevation);
			const cosT = Math.sin(elevation);
			const weight = ((Math.sin(hi) ** 2 - Math.sin(lo) ** 2) * Math.PI) / o.sectors;
			for (let sector = 0; sector < o.sectors; sector += 1) {
				const phi = ((sector + 0.5) / o.sectors) * 2 * Math.PI;
				const ray = integrateRay(
					context,
					origin,
					[sinT * Math.cos(phi), cosT, sinT * Math.sin(phi)],
					Number.POSITIVE_INFINITY,
					[body],
					work,
					{ segmentSteps: o.segmentSteps, includeGround: false },
				);
				for (let i = 0; i < n; i += 1) sum[i] = sum[i]! + ray.radiance[i]! * weight;
			}
		}
		for (let i = 0; i < n; i += 1) {
			data[x * n + i] = sum[i]!;
			data[(o.muCount + x) * n + i] = sum[i]!;
		}
	}
	return {
		key: `e1-ground/3|${multiple?.key ?? medium.recipeKey}|${o.muCount}|${o.rings}x${o.sectors}`,
		...shape,
		samples: n,
		data,
	};
}

/** Every recipe-level table for one medium; reusable across instants, bodies and observers. */
export type RecipeTables = {
	readonly medium: SpectralMedium;
	readonly columns: ColumnTable;
	/** Hillaire's isotropic Ψ: the labelled preview transport until `directional` is ready. */
	readonly multiple: RadialTable;
	/** Ground diffuse of the preview transport. */
	readonly groundDiffuse: RadialTable;
	/**
	 * The qualified directional multiple scattering (`ms-recipe.ts`), prepared
	 * asynchronously; null while only the preview exists.
	 */
	readonly directional: MsTable | null;
};

/** Which multiple-scattering transport a set of recipe tables evaluates. */
export type RecipeTransport = 'directional' | 'preview';

export function recipeTransport(tables: RecipeTables): RecipeTransport {
	return tables.directional === null ? 'preview' : 'directional';
}

/** The same recipe with its directional table installed. */
export function withDirectional(tables: RecipeTables, directional: MsTable): RecipeTables {
	if (directional.recipeKey !== tables.medium.recipeKey)
		throw new Error('directional table belongs to another recipe');
	return { ...tables, directional };
}

/** Identity of the multiple-scattering transport, for derived product keys. */
export function recipeTransportKey(tables: RecipeTables): string {
	return tables.directional !== null
		? `${TRANSPORT_VERSION}|${tables.directional.key}`
		: `${TRANSPORT_VERSION}|${tables.multiple.key}|${tables.groundDiffuse.key}`;
}

export type RecipeTableOptions = {
	readonly columns?: { width?: number; height?: number; subdivide?: number };
	readonly multiple?: MultipleScatteringOptions;
	readonly ground?: GroundIrradianceOptions;
	/** Reuse a column table built for the same geometry. */
	readonly reuseColumns?: ColumnTable | null;
};

export function buildRecipeTables(
	medium: SpectralMedium,
	options: RecipeTableOptions = {},
): RecipeTables {
	const columns =
		options.reuseColumns && options.reuseColumns.geometryKey === medium.geometryKey
			? options.reuseColumns
			: buildColumnTable(medium, options.columns);
	const multiple = buildMultipleScatteringTable(medium, columns, options.multiple);
	const groundDiffuse = buildGroundIrradianceTable(medium, columns, multiple, options.ground);
	return { medium, columns, multiple, groundDiffuse, directional: null };
}

export function transportContext(tables: RecipeTables): TransportContext {
	const directional = tables.directional;
	return {
		medium: tables.medium,
		columns: tables.columns,
		multiple: tables.multiple,
		groundDiffuse: directional !== null ? directional.groundDiffuse : tables.groundDiffuse,
		directional,
	};
}
