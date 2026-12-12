// E1 production-versus-reference comparison.
//
// Evaluates the production spectral transport at the predeclared cases of
// reference/MATCHED-INPUTS.md and compares it with reference/results.json (an
// independent Monte Carlo written without reading production code). Three
// production estimates are reported per quantity: the 12-band runtime basis
// through the exact ray integrator ("prod"), the same transport on a 10 nm
// basis ("hires", isolating transport error from basis error) and, for
// illuminance, the shipped 128×64 field quadrature ("field"). Multiple
// scattering is the qualified directional transport (`ms-recipe.ts`); the
// isotropic Ψ preview is reported alongside ("psi") as the unqualified baseline.
//
//   npx vite-node tests/e2e/e1-qualification/compare.ts [results.json] [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	stratifiedBasis,
	solarSpectrum,
	toXyz,
	uniformBasis,
	type SpectralBasis,
} from '../../../src/lib/render/atmosphere/spectral/basis';
import { fieldIrradiance, fieldDirection } from '../../../src/lib/render/atmosphere/spectral/field';
import {
	createSpectralMedium,
	NATURAL_EARTH_RECIPE,
	type EarthRecipe,
} from '../../../src/lib/render/atmosphere/spectral/medium';
import {
	buildRecipeTables,
	transportContext,
	withDirectional,
	type RecipeTables,
} from '../../../src/lib/render/atmosphere/spectral/multiple';
import { buildDirectionalTable } from '../../../src/lib/render/atmosphere/spectral/ms-recipe';
import { buildSkyField, directSpectral } from '../../../src/lib/render/atmosphere/spectral/sky';
import {
	integrateRay,
	RayWorkspace,
	type SpectralBody,
	type Vec3,
} from '../../../src/lib/render/atmosphere/spectral/transport';
import { worldBasis } from '../../../src/lib/render/atmosphere/spectral/world';
import type { LocalFrame } from '../../../src/lib/render/atmosphere/types';

type Xyz = { X: number; Y: number; Z: number };
type RefDirection = {
	elevation: number;
	relativeAzimuth: number;
	singleDeterministic: Xyz;
	mcTotal: { mean: Xyz; half95: Xyz };
};
type RefSun = {
	sunElevation: number;
	directNormal: Xyz & { blockedByGround?: boolean };
	diffuseHorizontal: { mean: Xyz; half95: Xyz };
	transmittance: Record<string, { elevation: number; length: number; wavelengths: number[]; T: number[] }>;
	directions: RefDirection[];
};
type RefAtmosphere = {
	parameters: {
		id: string; e: number; ho: number; tauA: number; alpha: number; omega: number; g: number;
		Ha: number; HR: number; D: number; rho: number;
	};
	sunElevations: Record<string, RefSun>;
};

const here = dirname(fileURLToPath(import.meta.url));
const resultsPath = process.argv[2] ?? resolve(here, 'reference/results.json');
const outPath = process.argv[3] ?? resolve(here, 'comparison.json');
const reference = JSON.parse(readFileSync(resultsPath, 'utf8')) as {
	meta: { stage: string; date: string };
	atmospheres: Record<string, RefAtmosphere>;
};

const SUN_LUX = 127_500;
const DEG = Math.PI / 180;
const FRAME: LocalFrame = { up: [0, 1, 0], north: [0, 0, -1], east: [1, 0, 0] };
// Linear Rec.709 to CIE XYZ (D65), the inverse of the production conversion.
const RGB_TO_XYZ = [
	[0.4124564, 0.3575761, 0.1804375],
	[0.2126729, 0.7151522, 0.072175],
	[0.0193339, 0.119192, 0.9503041],
] as const;

function recipeOf(p: RefAtmosphere['parameters']): EarthRecipe {
	return {
		...NATURAL_EARTH_RECIPE,
		siteElevationMeters: p.e,
		molecularScaleHeightMeters: p.HR,
		aerosolScaleHeightMeters: p.Ha,
		aerosolOpticalDepth: p.tauA,
		angstromExponent: p.alpha,
		aerosolAlbedo: p.omega,
		aerosolAsymmetry: p.g,
		ozoneColumnDobson: p.D,
		groundAlbedo: [p.rho, p.rho, p.rho],
	};
}

const xyzOf = (v: readonly number[]): Xyz => ({ X: v[0]!, Y: v[1]!, Z: v[2]! });
const rgbToXyz = (rgb: readonly number[]): Xyz =>
	xyzOf(RGB_TO_XYZ.map((row) => row[0] * rgb[0]! + row[1] * rgb[1]! + row[2] * rgb[2]!));
function upv(c: Xyz): [number, number] {
	const d = c.X + 15 * c.Y + 3 * c.Z;
	return d > 0 ? [(4 * c.X) / d, (9 * c.Y) / d] : [0, 0];
}
const duv = (a: Xyz, b: Xyz) => {
	const [ua, va] = upv(a);
	const [ub, vb] = upv(b);
	return Math.hypot(ua - ub, va - vb);
};
const rel = (a: number, b: number) => (b !== 0 ? a / b - 1 : a === 0 ? 0 : Number.POSITIVE_INFINITY);
const median = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	return s.length === 0 ? Number.NaN : s[Math.floor((s.length - 1) / 2)]!;
};

type Production = {
	tables: RecipeTables;
	preview: RecipeTables;
	basis: SpectralBasis;
	buildMs: number;
	directionalMs: number;
};
function production(recipe: EarthRecipe, basis: SpectralBasis): Production {
	const start = performance.now();
	const medium = createSpectralMedium(recipe, basis);
	const preview = buildRecipeTables(medium);
	const buildMs = performance.now() - start;
	const directional = buildDirectionalTable(medium, preview.columns);
	return {
		tables: withDirectional(preview, directional),
		preview,
		basis,
		buildMs,
		directionalMs: performance.now() - start - buildMs,
	};
}

function radiance(p: Production, ho: number, sun: SpectralBody, direction: Vec3, psi = false): Xyz {
	const n = p.basis.wavelengths.length;
	const origin: Vec3 = [0, p.tables.medium.groundRadius + ho, 0];
	const result = integrateRay(
		transportContext(psi ? p.preview : p.tables),
		origin,
		direction,
		Number.POSITIVE_INFINITY,
		[sun],
		new RayWorkspace(n),
	);
	return xyzOf(toXyz(p.basis, result.radiance));
}

/** Diffuse horizontal by the exact integrator on a fine (elevation², azimuth) quadrature. */
function diffuse(p: Production, ho: number, sun: SpectralBody): Xyz {
	const rings = 48;
	const sectors = 48;
	const n = p.basis.wavelengths.length;
	const work = new RayWorkspace(n);
	const context = transportContext(p.tables);
	const origin: Vec3 = [0, p.tables.medium.groundRadius + ho, 0];
	const acc = new Float64Array(n);
	for (let i = 0; i < rings; i += 1) {
		const lo = (i / rings) ** 2 * (Math.PI / 2);
		const hi = ((i + 1) / rings) ** 2 * (Math.PI / 2);
		const el = (lo + hi) / 2;
		// ∫ cosθ dω over the ring = π (sin²hi − sin²lo) / sectors per sector.
		const w = (Math.PI * (Math.sin(hi) ** 2 - Math.sin(lo) ** 2)) / sectors;
		for (let j = 0; j < sectors; j += 1) {
			const d = fieldDirection(FRAME, ((j + 0.5) / sectors) * 2 * Math.PI, el);
			const r = integrateRay(context, origin, d, Number.POSITIVE_INFINITY, [sun], work);
			for (let k = 0; k < n; k += 1) acc[k]! += r.radiance[k]! * w;
		}
	}
	return xyzOf(toXyz(p.basis, acc));
}

function knownLength(recipe: EarthRecipe, ho: number, elevation: number, length: number, lambdas: number[]) {
	const step = lambdas[1]! - lambdas[0]!;
	const basis = stratifiedBasis(lambdas.length, {
		min: lambdas[0]! - step / 2,
		max: lambdas[lambdas.length - 1]! + step / 2,
		foldTails: false,
	});
	const medium = createSpectralMedium(recipe, basis);
	const p = production(recipe, basis);
	const r = integrateRay(
		{ medium, columns: p.tables.columns },
		[0, medium.groundRadius + ho, 0],
		fieldDirection(FRAME, 0, elevation * DEG),
		length,
		[],
		new RayWorkspace(lambdas.length),
		{ includeGround: false, ignoreGround: true },
	);
	return Array.from(r.transmittance);
}

const report: Record<string, unknown> = {};
const all = {
	duv: [] as number[],
	duvHires: [] as number[],
	twilightZ: [] as number[],
	rel: [] as number[],
	relPsi: [] as number[],
	relHires: [] as number[],
	/** |prod − ref| beyond the reference's own 95 % half-width, relative to ref. */
	excess: [] as number[],
};
const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))]!;
const illuminance: { atm: string; sun: number; kind: string; prod: number; field?: number; hires: number; ref: number; half95?: number }[] = [];

for (const [id, atm] of Object.entries(reference.atmospheres)) {
	const recipe = recipeOf(atm.parameters);
	const ho = atm.parameters.ho;
	const prod = production(recipe, worldBasis());
	const hires = production(recipe, uniformBasis(10));
	const cases: unknown[] = [];
	const transmittanceDone = new Set<string>();
	for (const ref of Object.values(atm.sunElevations)) {
		const sunDir = fieldDirection(FRAME, 0, ref.sunElevation * DEG);
		const sunProd = { direction: sunDir, irradiance: solarSpectrum(prod.basis, SUN_LUX) };
		const sunHires = { direction: sunDir, irradiance: solarSpectrum(hires.basis, SUN_LUX) };
		const start = performance.now();
		const field = buildSkyField(prod.tables, ho, FRAME, [sunProd], { width: 128, height: 64, sourcesKey: 'cmp' });
		const fieldMs = performance.now() - start;
		const dniProd = xyzOf(toXyz(prod.basis, directSpectral(prod.tables, ho, sunProd, 1).normal));
		const dniHires = xyzOf(toXyz(hires.basis, directSpectral(hires.tables, ho, sunHires, 1).normal));
		const ehProd = diffuse(prod, ho, sunProd);
		const ehHires = diffuse(hires, ho, sunHires);
		const ehField = rgbToXyz(fieldIrradiance(field, FRAME.up));
		const ehRef = ref.diffuseHorizontal.mean;
		illuminance.push(
			{ atm: id, sun: ref.sunElevation, kind: 'direct', prod: dniProd.Y, hires: dniHires.Y, ref: ref.directNormal.Y },
			{ atm: id, sun: ref.sunElevation, kind: 'diffuse', prod: ehProd.Y, field: ehField.Y, hires: ehHires.Y, ref: ehRef.Y, half95: ref.diffuseHorizontal.half95.Y },
		);
		const directions = ref.directions.map((d) => {
			const dir = fieldDirection(FRAME, d.relativeAzimuth * DEG, d.elevation * DEG);
			const p = radiance(prod, ho, sunProd, dir);
			const h = radiance(hires, ho, sunHires, dir);
			const psi = radiance(prod, ho, sunProd, dir, true);
			const m = d.mcTotal.mean;
			const z = (p.Y - m.Y) / Math.max(d.mcTotal.half95.Y / 1.96, 1e-30);
			const entry = {
				elevation: d.elevation,
				relativeAzimuth: d.relativeAzimuth,
				prodY: p.Y,
				hiresY: h.Y,
				psiY: psi.Y,
				refY: m.Y,
				refHalf95Y: d.mcTotal.half95.Y,
				relY: rel(p.Y, m.Y),
				relYPsi: rel(psi.Y, m.Y),
				relYHires: rel(h.Y, m.Y),
				zY: z,
				duv: duv(p, m),
				duvHires: duv(h, m),
				duvBasis: duv(p, h),
			};
			all.duv.push(entry.duv);
			all.duvHires.push(entry.duvHires);
			all.rel.push(Math.abs(entry.relY));
			all.relPsi.push(Math.abs(entry.relYPsi));
			all.relHires.push(Math.abs(entry.relYHires));
			all.excess.push(Math.max(0, Math.abs(p.Y - m.Y) - d.mcTotal.half95.Y) / m.Y);
			if (ref.sunElevation < 0) all.twilightZ.push(z);
			return entry;
		});
		const transmittance: Record<string, unknown> = {};
		for (const [name, t] of Object.entries(ref.transmittance)) {
			if (transmittanceDone.has(name)) continue;
			transmittanceDone.add(name);
			const mine = knownLength(recipe, ho, t.elevation, t.length, t.wavelengths);
			transmittance[name] = {
				wavelengths: t.wavelengths,
				prod: mine,
				ref: t.T,
				maxAbs: Math.max(...mine.map((v, i) => Math.abs(v - t.T[i]!))),
			};
		}
		cases.push({
			sunElevation: ref.sunElevation,
			fieldMs,
			directNormal: { prodY: dniProd.Y, hiresY: dniHires.Y, refY: ref.directNormal.Y, rel: rel(dniProd.Y, ref.directNormal.Y), duv: dniProd.Y > 0 ? duv(dniProd, ref.directNormal) : null },
			diffuseHorizontal: {
				prodY: ehProd.Y, fieldY: ehField.Y, hiresY: ehHires.Y, refY: ehRef.Y, refHalf95Y: ref.diffuseHorizontal.half95.Y,
				rel: rel(ehProd.Y, ehRef.Y), relField: rel(ehField.Y, ehRef.Y), relHires: rel(ehHires.Y, ehRef.Y),
				duv: duv(ehProd, ehRef), duvField: duv(ehField, ehRef),
			},
			transmittance,
			directions,
		});
		console.log(
			`${id.padEnd(9)} sun ${String(ref.sunElevation).padStart(4)}°  Eh prod ${ehProd.Y.toPrecision(4)} field ${ehField.Y.toPrecision(4)} ref ${ehRef.Y.toPrecision(4)} (${(100 * rel(ehProd.Y, ehRef.Y)).toFixed(1)}% / field ${(100 * rel(ehField.Y, ehRef.Y)).toFixed(1)}%)  DNI ${(100 * rel(dniProd.Y, ref.directNormal.Y || 1e-30)).toFixed(2)}%  zenith ${(100 * directions[0]!.relY).toFixed(1)}%  med Δu′v′ ${median(directions.map((d) => d.duv)).toFixed(4)}`,
		);
	}
	report[id] = {
		parameters: atm.parameters,
		buildMs: { prod: prod.buildMs, hires: hires.buildMs },
		directionalMs: { prod: prod.directionalMs, hires: hires.directionalMs },
		diagnostics: prod.tables.directional!.diagnostics,
		cases,
	};
}

const summary = {
	referenceStage: reference.meta.stage,
	referenceDate: reference.meta.date,
	medianDuv: median(all.duv),
	medianDuvHires: median(all.duvHires),
	p90Duv: [...all.duv].sort((a, b) => a - b)[Math.floor(0.9 * all.duv.length)],
	twilightMedianAbsZ: median(all.twilightZ.map(Math.abs)),
	observations: all.rel.length,
	absRelY: { median: median(all.rel), p90: quantile(all.rel, 0.9), max: Math.max(...all.rel) },
	absRelYPsi: { median: median(all.relPsi), p90: quantile(all.relPsi, 0.9), max: Math.max(...all.relPsi) },
	absRelYHires: { median: median(all.relHires), p90: quantile(all.relHires, 0.9), max: Math.max(...all.relHires) },
	excessBeyondHalf95: { p90: quantile(all.excess, 0.9), max: Math.max(...all.excess) },
	illuminance: illuminance.map((e) => ({
		...e,
		rel: rel(e.prod, e.ref),
		relField: e.field === undefined ? undefined : rel(e.field, e.ref),
		relHires: rel(e.hires, e.ref),
	})),
};
writeFileSync(outPath, `${JSON.stringify({ summary, atmospheres: report }, null, 1)}\n`);
console.log(JSON.stringify({ ...summary, illuminance: undefined }, null, 1));
