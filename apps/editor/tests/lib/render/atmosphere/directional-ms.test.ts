/**
 * E1 directional multiple scattering: quadrature, harmonics, the exact first
 * order, convergence diagnostics and the World's preview → directional
 * transport. Accuracy against the independent reference is qualified in the
 * QA record (docs/qa/e1-spectral-atmosphere); these are its fast invariants on
 * a reduced grid.
 */
import { describe, expect, it } from 'vitest';
import { siteFrame } from '$lib/render/atmosphere';
import { buildColumnTable } from '$lib/render/atmosphere/spectral/columns';
import { createSpectralMedium, NATURAL_EARTH_RECIPE } from '$lib/render/atmosphere/spectral/medium';
import { MsLookup, sampleMsSource } from '$lib/render/atmosphere/spectral/ms-field';
import {
	buildMsGrid,
	clenshawCurtis,
	harmonicLegendre,
	meridianCosine,
	type MsGridOptions,
} from '$lib/render/atmosphere/spectral/ms-grid';
import { nodeIndex, solveMsBands } from '$lib/render/atmosphere/spectral/ms-orders';
import {
	assembleDirectionalTable,
	directionalBlocks,
	directionalTableKey,
	solveDirectionalBlock,
} from '$lib/render/atmosphere/spectral/ms-recipe';
import { integrateRay, RayWorkspace, type Vec3 } from '$lib/render/atmosphere/spectral/transport';
import {
	buildWorldAtmosphere,
	installWorldDirectional,
	worldBasis,
	worldRecipeTables,
} from '$lib/render/atmosphere/spectral/world';

/** Reduced grid: every structural feature, a fraction of the cost. */
const SMALL: MsGridOptions = {
	radiusCount: 8,
	cosineCount: 12,
	upIntervals: 6,
	downIntervals: 4,
	groundIntervals: 4,
	azimuthIntervals: 6,
	degree: 6,
};

describe('E1 directional quadrature and harmonics', () => {
	it('integrates polynomials exactly with Clenshaw–Curtis', () => {
		const { x, w } = clenshawCurtis(-0.3, 0.8, 8);
		for (let p = 0; p <= 8; p += 1) {
			const sum = x.reduce((acc, xi, i) => acc + w[i]! * xi ** p, 0);
			const exact = (0.8 ** (p + 1) - (-0.3) ** (p + 1)) / (p + 1);
			expect(sum).toBeCloseTo(exact, 12);
		}
	});

	it('keeps the real harmonics orthonormal over the sphere', () => {
		const degree = 6;
		const terms = ((degree + 1) * (degree + 2)) / 2;
		const { x, w } = clenshawCurtis(-1, 1, 64);
		const values = new Float64Array(terms);
		const gram = new Float64Array(terms * terms);
		const ms: number[] = [];
		for (let l = 0; l <= degree; l += 1) for (let m = 0; m <= l; m += 1) ms.push(m);
		x.forEach((xi, i) => {
			harmonicLegendre(degree, xi, values);
			for (let a = 0; a < terms; a += 1)
				for (let b = 0; b < terms; b += 1)
					if (ms[a] === ms[b]) gram[a * terms + b]! += w[i]! * values[a]! * values[b]!;
		});
		for (let a = 0; a < terms; a += 1)
			for (let b = 0; b < terms; b += 1) {
				if (ms[a] !== ms[b]) continue;
				// ∫cos²(mφ) dφ over the circle: π for m > 0 (the √2 restores unity), 2π for m = 0.
				const azimuth = ms[a] === 0 ? 2 * Math.PI : Math.PI;
				expect(gram[a * terms + b]! * azimuth).toBeCloseTo(a === b ? 1 : 0, 9);
			}
	});

	it('measures the meridian azimuth from the body, mirror-symmetric', () => {
		// ν = μu + √(1−μ²)√(1−u²) cos φ.
		const u = 0.3;
		const mu = -0.2;
		const phi = 1.1;
		const nu = mu * u + Math.sqrt(1 - mu * mu) * Math.sqrt(1 - u * u) * Math.cos(phi);
		expect(meridianCosine(nu, mu, u)).toBeCloseTo(Math.cos(phi), 12);
		expect(meridianCosine(1, 1, 1)).toBeGreaterThanOrEqual(-1);
	});
});

describe('E1 directional solver', () => {
	const medium = createSpectralMedium(NATURAL_EARTH_RECIPE, worldBasis());
	const columns = buildColumnTable(medium);

	it('integrates the first order exactly along long characteristics', () => {
		const grid = buildMsGrid(medium, SMALL);
		let first: Float32Array | null = null;
		solveMsBands(medium, columns, {
			...SMALL,
			bands: [6],
			maxOrders: 1,
			observeRadiance: (order, radiance) => {
				if (order === 1) first = radiance.slice();
			},
		});
		const unit = new Float64Array(medium.rayleigh.length).fill(1);
		const work = new RayWorkspace(unit.length);
		let worst = 0;
		let compared = 0;
		for (const i of [0, 3, 6])
			for (let j = 0; j < SMALL.cosineCount!; j += 3) {
				const u = grid.cosines[j]!;
				const sun: Vec3 = [Math.sqrt(1 - u * u), u, 0];
				for (let k = 0; k < grid.groupStart[2]!; k += 2)
					for (let q = 0; q < grid.azimuthCount; q += 3) {
						const mu = grid.views[i * grid.viewCount + k]!;
						const s = Math.sqrt(Math.max(0, 1 - mu * mu));
						const phi = grid.azimuths[q]!;
						const look: Vec3 = [s * Math.cos(phi), mu, s * Math.sin(phi)];
						const exact = integrateRay(
							{ medium, columns },
							[0, grid.radii[i]!, 0],
							look,
							Number.POSITIVE_INFINITY,
							[{ direction: sun, irradiance: unit }],
							work,
							{ orders: 'single' },
						).radiance[6]!;
						if (exact < 1e-9) continue;
						const solved = first![nodeIndex(grid, i, j, k, q)]!;
						worst = Math.max(worst, Math.abs(solved / exact - 1));
						compared += 1;
					}
			}
		expect(compared).toBeGreaterThan(100);
		expect(worst).toBeLessThan(0.05);
	});

	it('converges every band to a nonnegative field and declares its diagnostics', () => {
		const solution = solveDirectionalBlock(medium, columns, [0, 11], SMALL);
		for (const d of solution.diagnostics) {
			expect(d.orders).toBeGreaterThanOrEqual(3);
			expect(d.orders).toBeLessThan(80);
			expect(d.stop).not.toBe('limit');
			if (d.stop === 'converged') expect(d.remainder).toBeLessThan(2e-4);
			else expect(d.tail).toBeGreaterThan(0);
			// Truncated-harmonic ringing; small at this reduced degree, ~0 at L12.
			expect(d.negativity).toBeGreaterThan(-0.02);
		}
		// Shorter wavelengths scatter more, so their higher orders persist longer.
		expect(solution.diagnostics[0]!.ratio).toBeGreaterThan(solution.diagnostics[1]!.ratio);
		expect(solution.groundIrradiance.every((v) => v >= 0 && Number.isFinite(v))).toBe(true);
	});

	it('assembles blocks into one recipe-keyed table and refuses an incomplete set', () => {
		const blocks = directionalBlocks(medium);
		expect(blocks.flat()).toEqual([...Array(medium.rayleigh.length).keys()]);
		const solved = blocks.map((bands) => solveDirectionalBlock(medium, columns, bands, SMALL));
		expect(() => assembleDirectionalTable(medium, solved.slice(1), SMALL)).toThrow(/missing/);
		const table = assembleDirectionalTable(medium, solved, SMALL);
		expect(table.key).toBe(directionalTableKey(medium, SMALL));
		expect(table.recipeKey).toBe(medium.recipeKey);
		const source = new Float64Array(12);
		const r = medium.groundRadius + 1_000;
		sampleMsSource(table, r, 0.2, 0.5, 0.3, 0.9, 0.4, new MsLookup(), source);
		expect([...source].every((v) => v > 0 && Number.isFinite(v))).toBe(true);
		// No scatterers, no source.
		sampleMsSource(table, r, 0.6, 0.5, 0.3, 0, 0, new MsLookup(), source);
		expect([...source].every((v) => v === 0)).toBe(true);
	});
});

describe('E1 World transport: preview until the directional table, then directional', () => {
	const toward = (altitude: number): Vec3 => {
		const a = (altitude * Math.PI) / 180;
		return [0, Math.sin(a), -Math.cos(a)];
	};
	const moon = { direction: [0, -1, 0] as Vec3, aboveLux: 0, discFraction: 0 };
	const zenith = (altitude: number) => {
		const tables = worldRecipeTables(NATURAL_EARTH_RECIPE, 'coarse');
		const world = buildWorldAtmosphere(
			tables,
			siteFrame(0),
			{ direction: toward(altitude), aboveLux: 127_500, discFraction: altitude > 0 ? 1 : 0 },
			moon,
			{ quality: 'coarse', sourcesKey: `directional-${altitude}` },
		);
		return { world, sky: world.field.sample([0, 1, 0]) };
	};

	it('labels the isotropic preview, then evaluates the installed directional table', () => {
		const before = zenith(-9);
		expect(before.world.transport).toBe('preview');
		const medium = createSpectralMedium(NATURAL_EARTH_RECIPE, worldBasis());
		const columns = buildColumnTable(medium);
		const blocks = directionalBlocks(medium).map((b) => solveDirectionalBlock(medium, columns, b, SMALL));
		installWorldDirectional(assembleDirectionalTable(medium, blocks, SMALL));
		const after = zenith(-9);
		expect(after.world.transport).toBe('directional');
		expect(after.world.field.recipeKey).not.toBe(before.world.field.recipeKey);
		// Accuracy against the reference is qualified at the production grid
		// (QA record); here the two transports stay the same order of magnitude.
		const lum = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
		const ratio = lum(after.sky) / lum(before.sky);
		expect(ratio).toBeGreaterThan(0.5);
		expect(ratio).toBeLessThan(2);
	});
});
