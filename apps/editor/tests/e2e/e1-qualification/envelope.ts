// E1 aerial-perspective envelope: the camera-independent aerial table against
// the exact per-ray segment, and the RGB-separable surface attenuation
// (T_rgb ⊙ L_rgb + S_rgb, what the GPU fog node applies) against the spectral
// product T(λ)·L(λ) + S(λ) for grey and coloured surfaces.
//
// Surfaces are lit by the World's own horizontal irradiance (solar spectral
// shape, luminance of the instant's direct + sky irradiance) and seen at
// distance d from camera height h; rays that reach the ground first are skipped
// (no such surface exists). Errors are of the viewed radiance, not of T or S
// separately, so a negligible S or T is weighted by what it contributes.
//
//   npx vite-node tests/e2e/e1-qualification/envelope.ts [out.json]
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reflectanceSpectrum, solarSpectrum, toXyz } from '../../../src/lib/render/atmosphere/spectral/basis';
import { aerialSegment, sampleAerialTable } from '../../../src/lib/render/atmosphere/spectral/aerial';
import { NATURAL_EARTH_RECIPE, type EarthRecipe } from '../../../src/lib/render/atmosphere/spectral/medium';
import { directSpectral } from '../../../src/lib/render/atmosphere/spectral/sky';
import type { Vec3 } from '../../../src/lib/render/atmosphere/spectral/transport';
import {
	buildWorldAtmosphere,
	prepareWorldDirectional,
	WORLD_OBSERVER_HEIGHT_METERS,
	worldRecipeTables,
	type WorldAtmosphereQuality,
} from '../../../src/lib/render/atmosphere/spectral/world';
import type { LocalFrame } from '../../../src/lib/render/atmosphere/types';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = process.argv[2] ?? resolve(here, 'envelope.json');
const DEG = Math.PI / 180;
const SUN_LUX = 127_500;
const FRAME: LocalFrame = { up: [0, 1, 0], north: [0, 0, -1], east: [1, 0, 0] };
const RGB_TO_XYZ = [
	[0.4124564, 0.3575761, 0.1804375],
	[0.2126729, 0.7151522, 0.072175],
	[0.0193339, 0.119192, 0.9503041],
] as const;
type Triple = readonly [number, number, number];
const xyzOfRgb = (c: Triple): Triple =>
	RGB_TO_XYZ.map((row) => row[0] * c[0] + row[1] * c[1] + row[2] * c[2]) as unknown as Triple;
const uv = (xyz: Triple) => {
	const d = xyz[0] + 15 * xyz[1] + 3 * xyz[2];
	return d > 0 ? [(4 * xyz[0]) / d, (9 * xyz[1]) / d] : [0, 0];
};
const duv = (a: Triple, b: Triple) => {
	const p = uv(a);
	const q = uv(b);
	return Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!);
};
const relY = (a: Triple, b: Triple) => (b[1] > 0 ? a[1] / b[1] - 1 : 0);

const RECIPES: Record<string, EarthRecipe> = {
	natural: NATURAL_EARTH_RECIPE,
	hazy: { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 0.4 },
	dense: { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 2 },
};
const SUNS = [30, 3, -4];
// Between table levels (full and coarse), where interpolation error is worst;
// 10 km lies above the 8 km envelope and records the clamp.
const HEIGHTS = [2, 30, 80, 180, 375, 750, 1250, 1750, 2500, 4000, 6500, 10_000];
const CEILING = 8_000;
const ELEVATIONS = [-30, -10, -3, -1, 0, 0.5, 1, 3, 10, 30];
const AZIMUTHS = [0, 90, 180];
const DISTANCES = [10, 100, 500, 2_000, 10_000, 30_000, 100_000, 200_000];
const SURFACES: Record<string, Triple> = {
	grey: [0.18, 0.18, 0.18],
	red: [0.55, 0.08, 0.05],
	green: [0.08, 0.4, 0.08],
	blue: [0.05, 0.1, 0.5],
	white: [0.9, 0.9, 0.9],
};

type Row = {
	recipe: string;
	quality: WorldAtmosphereQuality;
	sun: number;
	height: number;
	elevation: number;
	azimuth: number;
	distance: number;
	transmittanceY: number;
	/** Table vs exact segment, grey surface, viewed radiance. */
	tableRelY: number;
	tableDuv: number;
	/** Worst over surfaces: RGB-separable product vs spectral product (exact segment). */
	separableRelY: number;
	separableDuv: number;
	/** Worst over surfaces: table-sampled RGB vs spectral product (what the GPU shows). */
	shownRelY: number;
	shownDuv: number;
};

const rows: Row[] = [];
const started = Date.now();
// E1_ENVELOPE_RECIPES=dense,hazy limits the run (exploration); the record uses all.
const only = process.env.E1_ENVELOPE_RECIPES?.split(',');
for (const [name, recipe] of Object.entries(RECIPES)) {
	if (only && !only.includes(name)) continue;
	const t0 = Date.now();
	prepareWorldDirectional(recipe);
	console.log(`# ${name} directional ${Date.now() - t0} ms`);
	for (const quality of ['full', 'coarse'] as const) {
		const tables = worldRecipeTables(recipe, quality);
		const basis = tables.medium.basis;
		const R = tables.medium.groundRadius;
		for (const sun of SUNS) {
			const direction: Vec3 = [0, Math.sin(sun * DEG), -Math.cos(sun * DEG)];
			const world = buildWorldAtmosphere(
				tables,
				FRAME,
				{ direction, aboveLux: SUN_LUX },
				{ direction: [0, -1, 0], aboveLux: 0 },
				{ quality, sourcesKey: `envelope|${sun}` },
			);
			const horizontalLux =
				xyzOfRgb(directSpectral(tables, WORLD_OBSERVER_HEIGHT_METERS, { direction, irradiance: solarSpectrum(basis, SUN_LUX) }, sun > 0 ? 1 : 0).normalRgb)[1] *
					Math.max(0, Math.sin(sun * DEG)) +
				xyzOfRgb(world.skyIrradiance)[1];
			const illumination = solarSpectrum(basis, horizontalLux);
			const surfaces = Object.values(SURFACES).map((rgb) => {
				const rho = reflectanceSpectrum(basis, rgb);
				const radiance = rho.map((r, i) => (r * illumination[i]!) / Math.PI);
				return { radiance, rgb: toRgbOf(radiance) };
			});
			function toRgbOf(values: Float64Array): Triple {
				const w = basis.rgbWeights;
				const out = [0, 0, 0];
				for (let i = 0; i < values.length; i += 1) for (let c = 0; c < 3; c += 1) out[c] += values[i]! * w[i * 3 + c]!;
				return out as unknown as Triple;
			}
			const bodies = [{ direction, irradiance: solarSpectrum(basis, SUN_LUX) }];
			for (const height of HEIGHTS) {
				for (const elevation of ELEVATIONS) {
					for (const azimuth of AZIMUTHS) {
						// Relative azimuth from the Sun's (−z) toward +x.
						const a = azimuth * DEG;
						const ce = Math.cos(elevation * DEG);
						const view: Vec3 = [ce * Math.sin(a), Math.sin(elevation * DEG), -ce * Math.cos(a)];
						for (const distance of DISTANCES) {
							const exact = aerialSegment(tables, [0, R + height, 0], view, distance, bodies);
							if (exact.length < distance * 0.999) continue;
							const table = sampleAerialTable(world.aerial, height, view, distance);
							const transmittanceY = toXyz(basis, exact.transmittance.map((t, i) => t * illumination[i]!))[1] /
								Math.max(1e-30, toXyz(basis, illumination)[1]);
							let separableRelY = 0;
							let separableDuv = 0;
							let shownRelY = 0;
							let shownDuv = 0;
							let tableRelY = 0;
							let tableDuv = 0;
							surfaces.forEach((surface, s) => {
								const spectral = xyzOfSpectrum(
									surface.radiance.map((l, i) => exact.transmittance[i]! * l + exact.inScatter[i]!),
								);
								const viewed = (t: Triple, sc: Triple): Triple =>
									xyzOfRgb([0, 1, 2].map((c) => t[c]! * surface.rgb[c]! + sc[c]!) as unknown as Triple);
								const separable = viewed(exact.transmittanceRgb, exact.inScatterRgb);
								const shown = viewed(table.transmittance, table.inScatter);
								separableRelY = worse(separableRelY, relY(separable, spectral));
								separableDuv = Math.max(separableDuv, duv(separable, spectral));
								shownRelY = worse(shownRelY, relY(shown, spectral));
								shownDuv = Math.max(shownDuv, duv(shown, spectral));
								if (s === 0) {
									tableRelY = relY(shown, separable);
									tableDuv = duv(shown, separable);
								}
							});
							rows.push({
								recipe: name,
								quality,
								sun,
								height,
								elevation,
								azimuth,
								distance,
								transmittanceY,
								tableRelY,
								tableDuv,
								separableRelY,
								separableDuv,
								shownRelY,
								shownDuv,
							});
						}
					}
				}
			}
			function xyzOfSpectrum(values: Float64Array): Triple {
				return toXyz(basis, values) as unknown as Triple;
			}
		}
		console.log(`# ${name} ${quality} rows=${rows.length} ${Date.now() - started} ms`);
	}
}
function worse(a: number, b: number) {
	return Math.abs(b) > Math.abs(a) ? b : a;
}

// Summaries: per recipe × quality, inside and outside the declared table
// envelope (height ≤ 8000 m, distance ≤ 200 km), and by height band.
const quantile = (xs: number[], q: number) =>
	xs.length === 0 ? null : [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]!;
function summary(subset: Row[]) {
	const pick = (key: keyof Row) => subset.map((r) => Math.abs(r[key] as number));
	const stat = (key: keyof Row) => ({
		median: quantile(pick(key), 0.5),
		p95: quantile(pick(key), 0.95),
		max: subset.length === 0 ? null : Math.max(...pick(key)),
	});
	return {
		n: subset.length,
		tableRelY: stat('tableRelY'),
		tableDuv: stat('tableDuv'),
		separableRelY: stat('separableRelY'),
		separableDuv: stat('separableDuv'),
		shownRelY: stat('shownRelY'),
		shownDuv: stat('shownDuv'),
	};
}
const groups: Record<string, ReturnType<typeof summary>> = {};
for (const recipe of Object.keys(RECIPES).filter((r) => !only || only.includes(r))) {
	for (const quality of ['full', 'coarse']) {
		const base = rows.filter((r) => r.recipe === recipe && r.quality === quality);
		groups[`${recipe}|${quality}|h≤${CEILING}`] = summary(base.filter((r) => r.height <= CEILING));
		groups[`${recipe}|${quality}|h>${CEILING}`] = summary(base.filter((r) => r.height > CEILING));
		for (const band of [[0, 250], [251, 1000], [1001, 2000], [2001, CEILING]] as const) {
			groups[`${recipe}|${quality}|h${band[0]}–${band[1]}`] = summary(
				base.filter((r) => r.height >= band[0] && r.height <= band[1]),
			);
		}
	}
}
const worst = [...rows]
	.filter((r) => r.quality === 'full' && r.height <= CEILING)
	.sort((a, b) => Math.abs(b.tableRelY) - Math.abs(a.tableRelY))
	.slice(0, 12);
writeFileSync(
	outPath,
	// Per-row records (≈ 22 MB) only on request: E1_ENVELOPE_ROWS=1.
	`${JSON.stringify({ meta: { date: new Date().toISOString(), seconds: (Date.now() - started) / 1000 }, groups, worst, ...(process.env.E1_ENVELOPE_ROWS === '1' ? { rows } : {}) }, null, 1)}\n`,
);
for (const [key, value] of Object.entries(groups)) {
	const f = (x: number | null, s = 100) => (x === null ? '-' : (x * s).toFixed(s === 100 ? 2 : 4));
	console.log(
		`${key.padEnd(28)} n=${String(value.n).padStart(5)} table Y p95 ${f(value.tableRelY.p95)}% max ${f(value.tableRelY.max)}% duv p95 ${f(value.tableDuv.p95, 1)} | sep Y max ${f(value.separableRelY.max)}% duv max ${f(value.separableDuv.max, 1)} | shown Y p95 ${f(value.shownRelY.p95)}% duv p95 ${f(value.shownDuv.p95, 1)}`,
	);
}
