// E1 focused partial-disc and simultaneous-body comparison: production against
// reference/bodies.json (see reference/bodies.mjs for the reference quantities).
//
// Production is evaluated as it ships: direct light is the geometric visible disc
// fraction (`visibleDiscFraction`) times the transmittance averaged over the
// visible part of the disc (`directSpectral` with the disc radius); the
// disc-free sky is the point source at the disc centre; two bodies are two
// sources of one transport. Radiance uses the exact ray integrator on the 12-band
// basis and the directional table; illuminance also uses the shipped 128 × 64 field.
//
//   npx vite-node tests/e2e/e1-qualification/bodies.ts [reference/bodies.json] [bodies-comparison.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { visibleDiscFraction } from '../../../src/lib/render/atmosphere/photometry';
import { solarSpectrum, toXyz } from '../../../src/lib/render/atmosphere/spectral/basis';
import { fieldDirection, fieldIrradiance } from '../../../src/lib/render/atmosphere/spectral/field';
import { createSpectralMedium, NATURAL_EARTH_RECIPE } from '../../../src/lib/render/atmosphere/spectral/medium';
import { buildRecipeTables, transportContext, withDirectional } from '../../../src/lib/render/atmosphere/spectral/multiple';
import { buildDirectionalTable } from '../../../src/lib/render/atmosphere/spectral/ms-recipe';
import { buildSkyField, directSpectral } from '../../../src/lib/render/atmosphere/spectral/sky';
import { integrateRay, RayWorkspace, type SpectralBody, type Vec3 } from '../../../src/lib/render/atmosphere/spectral/transport';
import { worldBasis } from '../../../src/lib/render/atmosphere/spectral/world';
import type { LocalFrame } from '../../../src/lib/render/atmosphere/types';

type View = { name: string; mode: 'view' | 'diffuse'; elevation?: number; azimuth?: number; discY: number; discHalf95: number };
type Reference = {
	meta: {
		atmosphere: { tauA: number; alpha: number; omega: number; g: number; Ha: number; HR: number; D: number; rho: number; ho: number };
		sunRadiusDegrees: number;
		moon: { elevation: number; azimuth: number; lux: number };
		sunWithMoon: number;
	};
	partialDisc: { centre: number; directNormal: { discY: number; pointY: number }; views: View[] }[];
	simultaneous: {
		directions: { elevation: number; relativeAzimuth: number; sunY: number; moonY: number; Y: number; half95: number }[];
		diffuse: { sunY: number; moonY: number; Y: number; half95: number };
	};
};

const here = dirname(fileURLToPath(import.meta.url));
const inPath = process.argv[2] ?? resolve(here, 'reference/bodies.json');
const outPath = process.argv[3] ?? resolve(here, 'bodies-comparison.json');
const ref = JSON.parse(readFileSync(inPath, 'utf8')) as Reference;

const SUN_LUX = 127_500;
const DEG = Math.PI / 180;
const FRAME: LocalFrame = { up: [0, 1, 0], north: [0, 0, -1], east: [1, 0, 0] };
const RGB_TO_Y = [0.2126729, 0.7151522, 0.072175] as const;
const a = ref.meta.atmosphere;
const recipe = {
	...NATURAL_EARTH_RECIPE,
	molecularScaleHeightMeters: a.HR,
	aerosolScaleHeightMeters: a.Ha,
	aerosolOpticalDepth: a.tauA,
	angstromExponent: a.alpha,
	aerosolAlbedo: a.omega,
	aerosolAsymmetry: a.g,
	ozoneColumnDobson: a.D,
	groundAlbedo: [a.rho, a.rho, a.rho] as [number, number, number],
};
const basis = worldBasis();
const medium = createSpectralMedium(recipe, basis);
const preview = buildRecipeTables(medium);
const tables = withDirectional(preview, buildDirectionalTable(medium, preview.columns));
const context = transportContext(tables);
const n = basis.wavelengths.length;
const origin: Vec3 = [0, medium.groundRadius + a.ho, 0];
const body = (elevation: number, azimuth: number, lux: number): SpectralBody => ({
	direction: fieldDirection(FRAME, azimuth * DEG, elevation * DEG),
	irradiance: solarSpectrum(basis, lux),
});
const Y = (spectrum: ArrayLike<number>) => toXyz(basis, spectrum)[1]!;
const radianceY = (bodies: SpectralBody[], elevation: number, azimuth: number) =>
	Y(
		integrateRay(context, origin, fieldDirection(FRAME, azimuth * DEG, elevation * DEG), Number.POSITIVE_INFINITY, bodies, new RayWorkspace(n))
			.radiance,
	);
/** Diffuse horizontal by the exact integrator on a fine (elevation², azimuth) quadrature (as compare.ts). */
function diffuseY(bodies: SpectralBody[]): number {
	const rings = 48;
	const sectors = 48;
	const work = new RayWorkspace(n);
	const acc = new Float64Array(n);
	for (let i = 0; i < rings; i += 1) {
		const lo = (i / rings) ** 2 * (Math.PI / 2);
		const hi = ((i + 1) / rings) ** 2 * (Math.PI / 2);
		const w = (Math.PI * (Math.sin(hi) ** 2 - Math.sin(lo) ** 2)) / sectors;
		for (let j = 0; j < sectors; j += 1) {
			const d = fieldDirection(FRAME, ((j + 0.5) / sectors) * 2 * Math.PI, (lo + hi) / 2);
			const r = integrateRay(context, origin, d, Number.POSITIVE_INFINITY, bodies, work);
			for (let k = 0; k < n; k += 1) acc[k]! += r.radiance[k]! * w;
		}
	}
	return Y(acc);
}
const fieldDiffuseY = (bodies: SpectralBody[]) => {
	const field = buildSkyField(tables, a.ho, FRAME, bodies, { width: 128, height: 64, sourcesKey: 'bodies' });
	const rgb = fieldIrradiance(field, FRAME.up);
	return RGB_TO_Y[0] * rgb[0]! + RGB_TO_Y[1] * rgb[1]! + RGB_TO_Y[2] * rgb[2]!;
};
const rel = (p: number, r: number) => (r !== 0 ? p / r - 1 : p === 0 ? 0 : Number.POSITIVE_INFINITY);
/** Beyond the reference's own 95 % half-width, relative to the reference. */
const excess = (p: number, r: number, h: number) => (r > 0 ? Math.max(0, Math.abs(p - r) - h) / r : 0);

const partialDisc = ref.partialDisc.map((c) => {
	const sun = body(c.centre, 0, SUN_LUX);
	const fraction = visibleDiscFraction(c.centre, ref.meta.sunRadiusDegrees);
	const direct = Y(directSpectral(tables, a.ho, sun, fraction, ref.meta.sunRadiusDegrees * DEG).normal);
	const views = c.views.map((v) => {
		const prodY = v.mode === 'diffuse' ? diffuseY([sun]) : radianceY([sun], v.elevation!, v.azimuth!);
		const fieldY = v.mode === 'diffuse' ? fieldDiffuseY([sun]) : undefined;
		return {
			name: v.name,
			prodY,
			fieldY,
			refY: v.discY,
			refHalf95: v.discHalf95,
			rel: rel(prodY, v.discY),
			relField: fieldY === undefined ? undefined : rel(fieldY, v.discY),
			excess: excess(prodY, v.discY, v.discHalf95),
		};
	});
	const entry = {
		centre: c.centre,
		discFraction: fraction,
		directNormal: { prodY: direct, refY: c.directNormal.discY, refPointY: c.directNormal.pointY, rel: rel(direct, c.directNormal.discY) },
		views,
	};
	console.log(
		`disc ${String(c.centre).padStart(4)}°  fraction ${fraction.toFixed(3)}  DNI ${(100 * entry.directNormal.rel).toFixed(1)}%  ` +
			views.map((v) => `${v.name} ${(100 * v.rel).toFixed(1)}%`).join('  '),
	);
	return entry;
});

const m = ref.meta.moon;
const both = [body(ref.meta.sunWithMoon, 0, SUN_LUX), body(m.elevation, m.azimuth, m.lux)];
const directions = ref.simultaneous.directions.map((d) => {
	const prodY = radianceY(both, d.elevation, d.relativeAzimuth);
	return { ...d, prodY, rel: rel(prodY, d.Y), excess: excess(prodY, d.Y, d.half95), moonShare: d.moonY / d.Y };
});
const ed = ref.simultaneous.diffuse;
const diffProd = diffuseY(both);
const diffField = fieldDiffuseY(both);
const simultaneous = {
	directions,
	diffuse: { ...ed, prodY: diffProd, fieldY: diffField, rel: rel(diffProd, ed.Y), relField: rel(diffField, ed.Y) },
};
const absRel = directions.map((d) => Math.abs(d.rel)).sort((x, y) => x - y);
console.log(
	`two bodies: |ΔY| median ${(100 * absRel[Math.floor((absRel.length - 1) / 2)]!).toFixed(2)}% max ${(100 * absRel.at(-1)!).toFixed(2)}%  ` +
		`diffuse ${(100 * simultaneous.diffuse.rel).toFixed(2)}% (field ${(100 * simultaneous.diffuse.relField).toFixed(2)}%)`,
);
writeFileSync(outPath, `${JSON.stringify({ meta: ref.meta, partialDisc, simultaneous }, null, 1)}\n`);
