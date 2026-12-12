// Artistic/stress grid for the directional solver: finiteness, pre-clamp ringing,
// stop reason, solve time and a conservative energy bound
//   G(u) = T(u)·u + D(u) ≤ u / (1 − ρ)   (per band, unit TOA normal irradiance)
// which holds for any medium (absorption only lowers G). It is plane-parallel,
// so it is meaningful only with the Sun well above the horizon.
//   npx vite-node tests/e2e/e1-qualification/stress.ts [out.json]   # ≈ 25 min
import { writeFileSync } from 'node:fs';
import { createSpectralMedium, NATURAL_EARTH_RECIPE, type EarthRecipe } from '$lib/render/atmosphere/spectral/medium';
import { buildColumnTable, sampleColumnTable, transmittanceOf } from '$lib/render/atmosphere/spectral/columns';
import { sampleRadialTable } from '$lib/render/atmosphere/spectral/transport';
import { buildDirectionalTable } from '$lib/render/atmosphere/spectral/ms-recipe';
import { worldBasis } from '$lib/render/atmosphere/spectral/world';

const N = NATURAL_EARTH_RECIPE;
const CASES: Record<string, Partial<EarthRecipe>> = {
	natural: {},
	'scatter×8': { scatteringScale: 8 },
	'absorb×0': { absorptionScale: 0 },
	'absorb×8': { absorptionScale: 8 },
	'aod3': { aerosolOpticalDepth: 3 },
	'aod3 ω1 g.95 O3 0': { aerosolOpticalDepth: 3, aerosolAlbedo: 1, aerosolAsymmetry: 0.95, ozoneColumnDobson: 0 },
	'aod3 ω1 g−.95': { aerosolOpticalDepth: 3, aerosolAlbedo: 1, aerosolAsymmetry: -0.95 },
	'aod2 ω0': { aerosolOpticalDepth: 2, aerosolAlbedo: 0 },
	'aod0.4 g.95': { aerosolOpticalDepth: 0.4, aerosolAsymmetry: 0.95 },
	'aod0.4 g−.95': { aerosolOpticalDepth: 0.4, aerosolAsymmetry: -0.95 },
	'aod0.4 g0': { aerosolOpticalDepth: 0.4, aerosolAsymmetry: 0 },
	'aod0.4 Ha200': { aerosolOpticalDepth: 0.4, aerosolScaleHeightMeters: 200 },
	'aod0.4 Ha8000': { aerosolOpticalDepth: 0.4, aerosolScaleHeightMeters: 8000 },
	'HR6000': { molecularScaleHeightMeters: 6000 },
	'HR10000': { molecularScaleHeightMeters: 10000 },
	'site8000': { siteElevationMeters: 8000 },
	'site−400 aod1': { siteElevationMeters: -400, aerosolOpticalDepth: 1 },
	'α−0.5 aod1': { angstromExponent: -0.5, aerosolOpticalDepth: 1 },
	'α3 aod1': { angstromExponent: 3, aerosolOpticalDepth: 1 },
	'O3 600': { ozoneColumnDobson: 600 },
	'scatter×8 aod3 ω1': { scatteringScale: 8, aerosolOpticalDepth: 3, aerosolAlbedo: 1, absorptionScale: 0 },
	'ρ0.9': { groundAlbedo: [0.9, 0.9, 0.9] },
	'ρ0.9 aod3 ω1 O3 0': { groundAlbedo: [0.9, 0.9, 0.9], aerosolOpticalDepth: 3, aerosolAlbedo: 1, ozoneColumnDobson: 0 },
};
const SUNS = [90, 45, 10, 2, -3];
const basis = worldBasis();
const rows: unknown[] = [];
for (const [name, patch] of Object.entries(CASES)) {
	const recipe = { ...N, ...patch } as EarthRecipe;
	const medium = createSpectralMedium(recipe, basis);
	const columns = buildColumnTable(medium);
	const t0 = performance.now();
	const table = buildDirectionalTable(medium, columns);
	const ms = performance.now() - t0;
	let finite = true;
	for (const v of table.rayleigh) {
		if (!Number.isFinite(v)) finite = false;
	}
	for (const v of table.aerosol) {
		if (!Number.isFinite(v)) finite = false;
	}
	for (const v of table.groundDiffuse.data) {
		if (!Number.isFinite(v)) finite = false;
	}
	const stops = table.diagnostics.map((d) => d.stop);
	const maxOrders = Math.max(...table.diagnostics.map((d) => d.orders));
	const maxTail = Math.max(...table.diagnostics.map((d) => d.tail));
	const maxRemainder = Math.max(...table.diagnostics.map((d) => d.remainder));
	const n = basis.wavelengths.length;
	const rho = Math.max(...recipe.groundAlbedo);
	let worstEnergy = 0;
	const c = { rayleigh: 0, aerosol: 0, ozone: 0 };
	const T = new Float64Array(n);
	const D = new Float64Array(n);
	for (const sun of SUNS) {
		const u = Math.sin((sun * Math.PI) / 180);
		const lit = sampleColumnTable(columns, medium.groundRadius, u, c);
		if (lit) transmittanceOf(medium, c, T);
		else T.fill(0);
		sampleRadialTable(table.groundDiffuse, medium.groundRadius, u, 1, D, false);
		for (let i = 0; i < n; i += 1) {
			const G = T[i]! * Math.max(0, u) + D[i]!;
			const bound = Math.max(0, u) / (1 - rho);
			if (u > 0) worstEnergy = Math.max(worstEnergy, G / bound);
			if (!Number.isFinite(G) || D[i]! < 0) finite = false;
		}
	}
	const row = {
		name,
		ms: Math.round(ms),
		finite,
		// Before the clamp in assembleMsTable: truncated-harmonic ringing as a
		// fraction of the band's peak aerosol field (the delivered table is clamped).
		negativity: Math.min(...table.diagnostics.map((d) => d.negativity)),
		stops: [...new Set(stops)].join('/'),
		maxOrders,
		maxTail,
		maxRemainder,
		energyRatio: worstEnergy,
	};
	rows.push(row);
	console.log(
		`${name.padEnd(22)} ${String(row.ms).padStart(6)} ms finite ${finite} neg ${row.negativity.toExponential(1)} stop ${row.stops} orders ${maxOrders} tail ${(maxTail * 100).toFixed(1)}% rem ${maxRemainder.toExponential(1)} G/bound ${worstEnergy.toFixed(3)}`,
	);
}
writeFileSync(process.argv[2] ?? 'stress.json', `${JSON.stringify(rows, null, 1)}\n`);
