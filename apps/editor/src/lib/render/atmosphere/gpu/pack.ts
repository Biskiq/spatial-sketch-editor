/**
 * WS9 · what the kernels of the directional solver read (`wgsl.ts`), worked out in double
 * precision by the functions of the CPU solver.
 */
import type { ColumnTable } from '../spectral/columns';
import type { SpectralMedium } from '../spectral/medium';
import { buildChords, chordWeights, MS_SOLVER_DEFAULTS, type Chords } from '../spectral/ms-chords';
import { buildMsPaths, msPathWeights, MS_PATH_DEFAULTS, type MsPaths } from '../spectral/ms-first';
import type { MsGrid } from '../spectral/ms-grid';
import { buildCorners } from '../spectral/ms-orders';
import { CHORD_ROWS, gridLayout, STEP_WORDS } from './wgsl';

/** Bands to a vector. */
export const LANES = 4;

export type SolverGeometry = {
	readonly paths: MsPaths;
	readonly chords: Chords;
	/** Tables that no band changes, see `gridLayout`. */
	readonly grid: Float32Array;
	/** For every node: the first of its eight exit nodes, and two fractions as bits. */
	readonly corners: Uint32Array;
	/** Steps of all paths, each followed by one for the ground it meets. */
	readonly steps: number;
	readonly stepAt: Int32Array;
};

export function packGeometry(medium: SpectralMedium, grid: MsGrid): SolverGeometry {
	const paths = buildMsPaths(medium, grid, MS_PATH_DEFAULTS);
	const chords = buildChords(medium, grid, MS_SOLVER_DEFAULTS);
	const { at, words } = gridLayout(grid);
	const out = new Float32Array(words);
	const count = grid.options.radiusCount * grid.viewCount;
	const stepAt = new Int32Array(count);
	let steps = 0;
	for (let c = 0; c < count; c += 1) {
		const mu = grid.views[c]!;
		out.set(
			[mu, Math.sqrt(Math.max(0, 1 - mu * mu)), Math.acos(mu), grid.viewWeights[c]!],
			at.view + 4 * c,
		);
		out[at.exit + c] = chords.exitTk[c]!;
		stepAt[c] = steps;
		const last = steps + paths.start[c + 1]! - paths.start[c]!;
		out.set([steps, last, paths.ground[c]!, 0], at.path + 4 * c);
		steps = last + paths.ground[c]!;
	}
	grid.cosines.forEach((u, j) => {
		out.set([u, Math.sqrt(Math.max(0, 1 - u * u)), Math.acos(u), 0], at.cosine + 4 * j);
	});
	grid.azimuths.forEach((phi, q) => {
		const half = Math.sin(phi / 2);
		out.set(
			[grid.azimuthCosines[q]!, 2 * half * half, grid.azimuthWeights[q]!, 0],
			at.azimuth + 4 * q,
		);
	});
	out.set(grid.legendre, at.legendre);
	out.set(grid.fourier, at.fourier);
	for (let l = 0; l <= grid.options.degree; l += 1)
		out[at.power + l] = medium.aerosolAsymmetry ** l;

	const { base, tu, tq } = buildCorners(grid, chords);
	const corners = new Uint32Array(4 * grid.nodeCount);
	const fractions = new Float32Array(corners.buffer);
	for (let node = 0; node < grid.nodeCount; node += 1) {
		corners[4 * node] = base[node]!; // −1, no exit, becomes 0xffffffff
		fractions[4 * node + 1] = tu[node]!;
		fractions[4 * node + 2] = tq[node]!;
	}
	return { paths, chords, grid: out, corners, steps, stepAt };
}

export type SolverBands = {
	readonly columns: Float32Array;
	readonly steps: Float32Array;
	readonly chords: Float32Array;
	/** Ground reflectance over π. */
	readonly albedo: Float32Array;
};

/** The same for up to `LANES` bands; lanes without a band stay dark. */
export function packBands(
	medium: SpectralMedium,
	grid: MsGrid,
	table: ColumnTable,
	geometry: SolverGeometry,
	bands: readonly number[],
): SolverBands {
	const { paths, stepAt } = geometry;
	const texels = table.width * table.height;
	const columns = new Float32Array(LANES * texels);
	const steps = new Float32Array(STEP_WORDS * geometry.steps);
	const count = grid.options.radiusCount * grid.viewCount;
	const chords = new Float32Array(4 * CHORD_ROWS * count);
	const albedo = new Float32Array(LANES);

	// A step's row of the column table, in ratios to its own radius (`sampleColumnTable`).
	const g = table.groundRadius;
	const H = Math.sqrt(table.topRadius ** 2 - g * g);
	const writeStep = (at: number, r: number, t: number, rt: number) => {
		const radius = Math.min(table.topRadius, Math.max(g, rt));
		const rho = Math.sqrt(Math.max(0, radius * radius - g * g));
		const nearest = table.topRadius - radius;
		const fy = Math.min(1, Math.max(0, rho / H)) * (table.height - 1);
		const row = Math.min(table.height - 2, Math.floor(fy));
		steps.set(
			[
				-rho / radius,
				(table.topRadius ** 2 - radius * radius) / (radius * radius),
				nearest / radius,
				radius / (rho + H - nearest),
				row,
				fy - row,
				r / rt,
				t / rt,
			],
			STEP_WORDS * at,
		);
	};
	for (let c = 0; c < count; c += 1) {
		const r = grid.radii[Math.floor(c / grid.viewCount)]!;
		const from = paths.start[c]!;
		const to = paths.start[c + 1]!;
		for (let s = from; s < to; s += 1)
			writeStep(stepAt[c]! + s - from, r, paths.t[s]!, paths.r[s]!);
		if (paths.ground[c]) writeStep(stepAt[c]! + to - from, r, paths.length[c]!, grid.groundRadius);
	}
	bands.forEach((band, lane) => {
		const kR = medium.rayleigh[band]!;
		const kA = medium.aerosolScattering[band]! + medium.aerosolAbsorption[band]!;
		const kO = medium.ozone[band]!;
		for (let i = 0; i < texels; i += 1)
			columns[LANES * i + lane] =
				kR * table.data[3 * i]! + kA * table.data[3 * i + 1]! + kO * table.data[3 * i + 2]!;
		const path = msPathWeights(medium, paths, band);
		const chord = chordWeights(medium, grid, geometry.chords, band);
		albedo[lane] = medium.groundAlbedo[band]! / Math.PI;
		for (let c = 0; c < count; c += 1) {
			const from = paths.start[c]!;
			const to = paths.start[c + 1]!;
			for (let s = from; s < to; s += 1) {
				const at = STEP_WORDS * (stepAt[c]! + s - from) + 8 + lane;
				steps[at] = path.rayleigh[s]!;
				steps[at + 4] = path.aerosol[s]!;
			}
			if (paths.ground[c])
				steps[STEP_WORDS * (stepAt[c]! + to - from) + 8 + lane] = albedo[lane]! * path.end[c]!;
			const at = 4 * CHORD_ROWS * c + lane;
			[chord.transmittance, chord.w0R, chord.w1R, chord.w0A, chord.w1A].forEach((row, i) => {
				chords[at + 4 * i] = row[c]!;
			});
		}
	});
	return { columns, steps, chords, albedo };
}
