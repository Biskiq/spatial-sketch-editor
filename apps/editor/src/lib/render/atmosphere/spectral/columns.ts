/**
 * Wavelength-free density columns and the E1 column table.
 *
 * Optical depth at any wavelength is `σ_R(λ)·C_R + σ_a(λ)·C_a + σ_O(λ)·C_O`,
 * where the columns `C` are integrals of the dimensionless density profiles
 * along a path. Columns depend only on the recipe geometry (radii and scale
 * heights), so one table serves every aerosol amount, Ångström exponent,
 * ozone column, absorption and every spectral basis. Interpolating columns is
 * interpolating `log T`.
 *
 * Paths are integrated in distance with 8-point Gauss–Legendre on segments
 * split where the ray crosses fixed altitude levels (scale-height multiples
 * and the ozone kinks). Distance is smooth through a tangent point, so no
 * change of variable is required.
 *
 * The table uses Bruneton's horizon-aware parameterization: `x_r = ρ/H` with
 * `ρ = √(r² − R_g²)`, `H = √(R_top² − R_g²)`, and for the ray toward the top
 * `x_μ = (d − d_min)/(d_max − d_min)`, so rows concentrate at the horizon and
 * the last valid direction lies exactly on it. Directions below the local
 * horizon meet the ground; they are blocked (planetary shadow), never
 * extrapolated.
 */

import { densitiesAt, type Densities, type SpectralMedium } from './medium';

type ColumnMedium = Pick<
	SpectralMedium,
	'seaLevelRadius' | 'groundRadius' | 'topRadius' | 'rayleighScaleHeight' | 'aerosolScaleHeight'
>;

export type Columns = { rayleigh: number; aerosol: number; ozone: number };

const GL_X = [0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
const GL_W = [0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

/** Distance to the ground sphere along (r, μ), or +∞ when the ray misses it. */
export function groundDistance(medium: ColumnMedium, r: number, mu: number): number {
	if (mu >= 0) return Number.POSITIVE_INFINITY;
	const rmu = r * mu;
	const discriminant = rmu * rmu - (r - medium.groundRadius) * (r + medium.groundRadius);
	if (discriminant < 0) return Number.POSITIVE_INFINITY;
	return Math.max(0, -rmu - Math.sqrt(discriminant));
}

/** Distance to the top sphere along (r, μ); zero when already outside going up. */
export function topDistance(medium: ColumnMedium, r: number, mu: number): number {
	const rmu = r * mu;
	const discriminant = rmu * rmu - (r - medium.topRadius) * (r + medium.topRadius);
	if (discriminant < 0) return 0;
	return Math.max(0, -rmu + Math.sqrt(discriminant));
}

/** Cosine of the local geometric horizon at radius `r` (rays below it meet the ground). */
export function horizonMu(medium: ColumnMedium, r: number): number {
	if (r <= medium.groundRadius) return 0;
	const ratio = medium.groundRadius / r;
	return -Math.sqrt(Math.max(0, 1 - ratio * ratio));
}

function levelRadii(medium: ColumnMedium): number[] {
	const levels: number[] = [];
	const g = medium.groundRadius;
	for (const k of [0.25, 0.5, 1, 2, 3, 5, 8, 12, 20])
		levels.push(g + k * medium.aerosolScaleHeight);
	for (const k of [0.5, 1, 2, 3, 5, 8])
		levels.push(medium.seaLevelRadius + k * medium.rayleighScaleHeight);
	for (const z of [10_000, 25_000, 40_000]) levels.push(medium.seaLevelRadius + z);
	return levels.filter((value) => value > g && value < medium.topRadius);
}

const levelCache = new WeakMap<object, number[]>();

function levelsOf(medium: ColumnMedium): number[] {
	let levels = levelCache.get(medium);
	if (levels === undefined) {
		levels = levelRadii(medium);
		levelCache.set(medium, levels);
	}
	return levels;
}

/** Sorted segment breakpoints in [0, length] where the ray crosses an altitude level. */
export function pathBreakpoints(
	medium: ColumnMedium,
	r: number,
	mu: number,
	length: number,
): number[] {
	const points = [0, length];
	const rmu = r * mu;
	const tangent = -rmu;
	if (tangent > 0 && tangent < length) points.push(tangent);
	const c2 = r * r * (1 - mu * mu);
	for (const level of levelsOf(medium)) {
		const discriminant = level * level - c2;
		if (discriminant < 0) continue;
		const root = Math.sqrt(discriminant);
		for (const t of [-rmu - root, -rmu + root]) if (t > 0 && t < length) points.push(t);
	}
	points.sort((a, b) => a - b);
	return points;
}

const scratch: Densities = { rayleigh: 0, aerosol: 0, ozone: 0 };

/**
 * Columns along the straight segment of `length` metres from radius `r` with
 * radial cosine `mu`. `subdivide` splits every breakpoint segment uniformly.
 */
export function segmentColumns(
	medium: ColumnMedium,
	r: number,
	mu: number,
	length: number,
	subdivide = 1,
	out: Columns = { rayleigh: 0, aerosol: 0, ozone: 0 },
): Columns {
	out.rayleigh = 0;
	out.aerosol = 0;
	out.ozone = 0;
	if (!(length > 0)) return out;
	const points = pathBreakpoints(medium, r, mu, length);
	for (let s = 0; s + 1 < points.length; s += 1) {
		const a0 = points[s]!;
		const b0 = points[s + 1]!;
		const width = (b0 - a0) / subdivide;
		for (let k = 0; k < subdivide; k += 1) {
			const a = a0 + k * width;
			const half = width / 2;
			const mid = a + half;
			for (let q = 0; q < 4; q += 1) {
				for (const sign of [-1, 1]) {
					const t = mid + sign * half * GL_X[q]!;
					const radius = Math.sqrt(r * r + t * t + 2 * r * mu * t);
					densitiesAt(medium, radius, scratch);
					const w = GL_W[q]! * half;
					out.rayleigh += scratch.rayleigh * w;
					out.aerosol += scratch.aerosol * w;
					out.ozone += scratch.ozone * w;
				}
			}
		}
	}
	return out;
}

/** Columns from (r, μ) to the top of the atmosphere, or `null` when the ray meets the ground. */
export function columnsToTop(
	medium: ColumnMedium,
	r: number,
	mu: number,
	subdivide = 1,
	out?: Columns,
): Columns | null {
	if (Number.isFinite(groundDistance(medium, r, mu))) return null;
	return segmentColumns(medium, r, mu, topDistance(medium, r, mu), subdivide, out);
}

export type ColumnTable = {
	readonly geometryKey: string;
	readonly width: number;
	readonly height: number;
	readonly groundRadius: number;
	readonly topRadius: number;
	/** Interleaved Rayleigh, aerosol, ozone columns, row-major by height then direction. */
	readonly data: Float64Array;
};

function horizonH(table: Pick<ColumnTable, 'groundRadius' | 'topRadius'>): number {
	return Math.sqrt(table.topRadius * table.topRadius - table.groundRadius * table.groundRadius);
}

function rowToRadiusMu(
	table: Pick<ColumnTable, 'groundRadius' | 'topRadius'>,
	xMu: number,
	xR: number,
): { r: number; mu: number } {
	const H = horizonH(table);
	const rho = H * xR;
	const r = Math.sqrt(rho * rho + table.groundRadius * table.groundRadius);
	const dMin = table.topRadius - r;
	const dMax = rho + H;
	const d = dMin + xMu * (dMax - dMin);
	const mu = d === 0 ? 1 : (H * H - rho * rho - d * d) / (2 * r * d);
	return { r, mu: Math.min(1, Math.max(-1, mu)) };
}

export function buildColumnTable(
	medium: SpectralMedium,
	options: {
		readonly width?: number;
		readonly height?: number;
		readonly subdivide?: number;
	} = {},
): ColumnTable {
	const width = options.width ?? 256;
	const height = options.height ?? 64;
	const subdivide = options.subdivide ?? 1;
	const data = new Float64Array(width * height * 3);
	const tableShape = {
		groundRadius: medium.groundRadius,
		topRadius: medium.topRadius,
	};
	const columns: Columns = { rayleigh: 0, aerosol: 0, ozone: 0 };
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const { r, mu } = rowToRadiusMu(tableShape, x / (width - 1), y / (height - 1));
			// The last column lies on the horizon; integrate it as the grazing, ground-tangent ray.
			const length = topDistance(medium, r, mu);
			segmentColumns(medium, r, mu, length, subdivide, columns);
			const index = (y * width + x) * 3;
			data[index] = columns.rayleigh;
			data[index + 1] = columns.aerosol;
			data[index + 2] = columns.ozone;
		}
	}
	return {
		geometryKey: medium.geometryKey,
		width,
		height,
		groundRadius: medium.groundRadius,
		topRadius: medium.topRadius,
		data,
	};
}

/**
 * Interpolated columns to the top for (r, μ). Returns `false` (and leaves `out`
 * untouched) when the direction meets the ground: the body is in planetary shadow.
 */
export function sampleColumnTable(
	table: ColumnTable,
	r: number,
	mu: number,
	out: Columns,
): boolean {
	const g = table.groundRadius;
	const radius = Math.min(table.topRadius, Math.max(g, r));
	const H = horizonH(table);
	const rho = Math.sqrt(Math.max(0, radius * radius - g * g));
	const rmu = radius * mu;
	const discriminantGround = rmu * rmu - rho * rho;
	if (mu < 0 && discriminantGround >= 0 && rho > 0) return false;
	if (mu < 0 && rho === 0) return false;
	const discriminantTop = rmu * rmu - radius * radius + table.topRadius * table.topRadius;
	const d = Math.max(0, -rmu + Math.sqrt(Math.max(0, discriminantTop)));
	const dMin = table.topRadius - radius;
	const dMax = rho + H;
	const xMu = dMax > dMin ? (d - dMin) / (dMax - dMin) : 0;
	const xR = rho / H;
	const fx = Math.min(1, Math.max(0, xMu)) * (table.width - 1);
	const fy = Math.min(1, Math.max(0, xR)) * (table.height - 1);
	const x0 = Math.min(table.width - 2, Math.floor(fx));
	const y0 = Math.min(table.height - 2, Math.floor(fy));
	const tx = fx - x0;
	const ty = fy - y0;
	const data = table.data;
	const i00 = (y0 * table.width + x0) * 3;
	const i10 = i00 + 3;
	const i01 = i00 + table.width * 3;
	const i11 = i01 + 3;
	const w00 = (1 - tx) * (1 - ty);
	const w10 = tx * (1 - ty);
	const w01 = (1 - tx) * ty;
	const w11 = tx * ty;
	out.rayleigh = data[i00]! * w00 + data[i10]! * w10 + data[i01]! * w01 + data[i11]! * w11;
	out.aerosol =
		data[i00 + 1]! * w00 + data[i10 + 1]! * w10 + data[i01 + 1]! * w01 + data[i11 + 1]! * w11;
	out.ozone =
		data[i00 + 2]! * w00 + data[i10 + 2]! * w10 + data[i01 + 2]! * w01 + data[i11 + 2]! * w11;
	return true;
}

/** Per-sample transmittance `exp(−τ)` for the given columns, written to `out`. */
export function transmittanceOf(
	medium: SpectralMedium,
	columns: Columns,
	out: Float64Array,
): Float64Array {
	for (let i = 0; i < out.length; i += 1) {
		const tau =
			medium.rayleigh[i]! * columns.rayleigh +
			(medium.aerosolScattering[i]! + medium.aerosolAbsorption[i]!) * columns.aerosol +
			medium.ozone[i]! * columns.ozone;
		out[i] = Math.exp(-tau);
	}
	return out;
}
