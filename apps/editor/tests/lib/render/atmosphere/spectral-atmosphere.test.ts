/**
 * E1 spectral World atmosphere: photometry, identities, shadow, recipe
 * sensitivity and the consistency every consumer relies on. The historical
 * browser witness and independent reference at commit 7bba11020 cover visible
 * output and accuracy; their evidence is pinned at
 * https://github.com/Biskiq/spatial-sketch-editor/tree/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e.
 */
import { describe, expect, it } from 'vitest';
import { rec709Luminance, siteFrame, visibleDiscFraction } from '$lib/render/atmosphere';
import { sampleAerialTable, aerialSegment } from '$lib/render/atmosphere/spectral/aerial';
import { solarSpectrum, toRgb, toXyz } from '$lib/render/atmosphere/spectral/basis';
import { NATURAL_EARTH_RECIPE, type EarthRecipe } from '$lib/render/atmosphere/spectral/medium';
import { henyeyGreensteinPhase, rayleighPhase, type Vec3 } from '$lib/render/atmosphere/spectral/transport';
import { directSpectral, visibleDiscExtent } from '$lib/render/atmosphere/spectral/sky';
import {
	buildWorldAtmosphere,
	WORLD_OBSERVER_HEIGHT_METERS,
	worldBasis,
	worldColumnOptics,
	worldRecipeTables,
	worldTransmittance,
	type WorldAtmosphere,
} from '$lib/render/atmosphere/spectral/world';

const frame = siteFrame(0);
const SUN_LUX = 127_500;
const toward = (altitudeDegrees: number): Vec3 => {
	const a = (altitudeDegrees * Math.PI) / 180;
	return [0, Math.sin(a), -Math.cos(a)];
};
const NO_MOON = { direction: [0, -1, 0] as Vec3, aboveLux: 0 };
const SUN_RADIUS_DEGREES = 0.2666;
const SUN_RADIUS = (SUN_RADIUS_DEGREES * Math.PI) / 180;

function world(
	sunAltitude: number,
	recipe: EarthRecipe = NATURAL_EARTH_RECIPE,
	moon = NO_MOON,
	sunLux = SUN_LUX,
): WorldAtmosphere {
	const sun = { direction: toward(sunAltitude), aboveLux: sunLux };
	return buildWorldAtmosphere(worldRecipeTables(recipe, 'coarse'), frame, sun, moon, {
		quality: 'coarse',
		sourcesKey: `${sunAltitude}|${sunLux}|${moon.aboveLux}`,
	});
}
const Y = rec709Luminance;
/** The Sun's direct light as production computes it: the visible disc's transmittance and fraction. */
function sunDirect(altitude: number, recipe: EarthRecipe = NATURAL_EARTH_RECIPE, lux = SUN_LUX) {
	const optics = worldColumnOptics(recipe);
	const body = { direction: toward(altitude), irradiance: solarSpectrum(optics.medium.basis, lux) };
	const fraction = visibleDiscFraction(altitude, SUN_RADIUS_DEGREES);
	return directSpectral(optics, WORLD_OBSERVER_HEIGHT_METERS, body, fraction, SUN_RADIUS);
}
const horizontalDirect = (altitude: number) =>
	Math.max(0, Math.sin((altitude * Math.PI) / 180)) * Y(sunDirect(altitude).normalRgb);

describe('E1 spectral photometry', () => {
	it('normalizes the solar spectrum to its illuminance and stays nonnegative per wavelength', () => {
		const basis = worldBasis();
		const spectrum = solarSpectrum(basis, SUN_LUX);
		expect(spectrum.every((value) => value >= 0)).toBe(true);
		expect(Y(toRgb(basis, spectrum)) / SUN_LUX).toBeCloseTo(1, 3);
		expect(toXyz(basis, spectrum)[1] / SUN_LUX).toBeCloseTo(1, 3);
	});

	it('normalizes the Rayleigh and Henyey–Greenstein phase functions over the sphere', () => {
		for (const phase of [rayleighPhase, (nu: number) => henyeyGreensteinPhase(nu, 0.8)]) {
			let sum = 0;
			const n = 20_000;
			for (let i = 0; i < n; i += 1) sum += phase(-1 + (2 * (i + 0.5)) / n) * (2 / n) * 2 * Math.PI;
			expect(sum).toBeCloseTo(1, 3);
		}
	});
});

describe('E1 direct light and planetary shadow', () => {
	it('reddens and dims the Sun toward the horizon and blocks it below', () => {
		const optics = worldColumnOptics(NATURAL_EARTH_RECIPE);
		const zenith = worldTransmittance(optics, toward(90));
		const low = worldTransmittance(optics, toward(3));
		const below = worldTransmittance(optics, toward(-1));
		expect(zenith.blocked).toBe(false);
		expect(Y(zenith.transmittance)).toBeGreaterThan(0.8);
		expect(Y(zenith.transmittance)).toBeLessThan(0.95);
		expect(Y(low.transmittance)).toBeLessThan(Y(zenith.transmittance));
		expect(low.transmittance[0] / low.transmittance[2]).toBeGreaterThan(
			zenith.transmittance[0] / zenith.transmittance[2],
		);
		expect(below.blocked).toBe(true);
	});

	it('lights a disc cut by the horizon with its visible part, not its centre', () => {
		// Upper limb only (centre 0.2° down, 7.2 % visible): the centre is shadowed, the limb is not.
		const limb = sunDirect(-0.2);
		expect(limb.blocked).toBe(false);
		expect(Y(limb.normalRgb)).toBeGreaterThan(0);
		// Half a disc on the horizon carries its upper half's mean transmittance, above the centre's.
		const half = sunDirect(0);
		const centreOnly = worldTransmittance(worldColumnOptics(NATURAL_EARTH_RECIPE), toward(0));
		expect(Y(half.transmittanceRgb)).toBeGreaterThan(1.2 * Y(centreOnly.transmittance));
		expect(Y(half.normalRgb)).toBeLessThan(Y(sunDirect(0.2).normalRgb));
	});

	it('lights a crescent thinner than any fixed node spacing', () => {
		// Centre −0.264°, radius 0.2666°: only the top 1 % of the diameter is up,
		// above every node of a fixed 16-node full-disc rule (highest at 0.983 radii).
		const crescent = sunDirect(-0.264);
		expect(visibleDiscFraction(-0.264, SUN_RADIUS_DEGREES)).toBeGreaterThan(0);
		expect(crescent.blocked).toBe(false);
		expect(Y(crescent.normalRgb)).toBeGreaterThan(0);
		// Its mean transmittance is the upper limb's, at the horizon.
		const limb = worldTransmittance(worldColumnOptics(NATURAL_EARTH_RECIPE), toward(0.0026));
		const mean = Y(crescent.transmittanceRgb);
		expect(Math.abs(mean / Y(limb.transmittance) - 1)).toBeLessThan(0.02);
	});

	it('is continuous through both disc contacts, setting and rising', () => {
		// Sweep the centre across both contacts (±radius) on a grid finer than the
		// disc: direct light and the visible-part transmittance never jump.
		const step = SUN_RADIUS_DEGREES / 40;
		const centres = Array.from({ length: 161 }, (_, k) => -2 * SUN_RADIUS_DEGREES + k * step);
		const series = centres.map((c) => {
			const d = sunDirect(c);
			return { c, direct: Y(d.normalRgb), t: Y(d.transmittanceRgb) };
		});
		for (let k = 1; k < series.length; k += 1) {
			const a = series[k - 1]!;
			const b = series[k]!;
			expect(b.direct).toBeGreaterThanOrEqual(a.direct);
			// Fully set below the lower contact; above it the disc is never dark.
			if (b.c < -SUN_RADIUS_DEGREES) expect(b.direct).toBe(0);
			else if (b.c > -SUN_RADIUS_DEGREES + 1e-9) expect(b.direct).toBeGreaterThan(0);
			if (a.c > -SUN_RADIUS_DEGREES + 1e-9) expect(Math.abs(b.t / a.t - 1)).toBeLessThan(0.08);
		}
		// At the upper contact the visible-part rule is the whole-disc rule: no switch.
		const upper = sunDirect(SUN_RADIUS_DEGREES);
		const justBelow = sunDirect(SUN_RADIUS_DEGREES - 1e-7);
		expect(Math.abs(Y(justBelow.normalRgb) / Y(upper.normalRgb) - 1)).toBeLessThan(1e-5);
		expect(visibleDiscExtent((SUN_RADIUS_DEGREES * Math.PI) / 180, SUN_RADIUS)).toBe(Math.PI);
	});

	it('keeps the twilight sky lit from the sunlit upper atmosphere after sunset', () => {
		let previous = Infinity;
		for (const altitude of [-1, -3, -6, -9, -12]) {
			const w = world(altitude);
			const zenith = Y(w.field.sample([0, 1, 0]));
			expect(Y(sunDirect(altitude).normalRgb)).toBe(0);
			expect(zenith).toBeGreaterThan(0);
			expect(zenith).toBeLessThan(previous);
			previous = zenith;
		}
	});
});

describe('E1 one World atmosphere', () => {
	it('gives open ground the radiance its sky and Sun irradiance imply', () => {
		// ρ/π (E_sky + E_direct): the lit ground and the field's Earth-intersected
		// lower hemisphere read one quantity, through the horizon and twilight.
		for (const altitude of [30, 2, -2, -5]) {
			const w = world(altitude);
			const implied = (0.2 / Math.PI) * (Y(w.skyIrradiance) + horizontalDirect(altitude));
			expect(Math.abs(Y(w.groundRadiance) / implied - 1)).toBeLessThan(0.05);
			// The nadir of the disc-free field is that ground seen from 1.6 m.
			const nadir = Y(w.field.sample([0, -1, 0]));
			expect(Math.abs(nadir / Y(w.groundRadiance) - 1)).toBeLessThan(0.05);
		}
	});

	it('keeps the solar disc out of the field', () => {
		const w = world(20);
		const atSun = Y(w.field.sample(toward(20)));
		const beside = Y(w.field.sample(toward(26)));
		expect(atSun).toBeLessThan(beside * 20);
		// The aureole, not the disc: the disc's own radiance (normal illuminance
		// over its ~6.8e-5 sr) is 1.5 × 10⁴ sr⁻¹ above its illuminance.
		const discSolidAngle = Math.PI * Math.sin((0.2666 * Math.PI) / 180) ** 2;
		expect(atSun).toBeLessThan((Y(sunDirect(20).normalRgb) / discSolidAngle) * 1e-3);
	});

	it('carries the Moon through the same response, linearly', () => {
		const moon = (lux: number) => ({ direction: toward(40), aboveLux: lux });
		const a = world(-20, NATURAL_EARTH_RECIPE, moon(0.25), 0);
		const b = world(-20, NATURAL_EARTH_RECIPE, moon(0.5), 0);
		const zenith = (w: WorldAtmosphere) => w.field.sample([0, 1, 0]);
		for (const c of [0, 1, 2] as const) expect(zenith(b)[c] / zenith(a)[c]).toBeCloseTo(2, 6);
		expect(Y(b.skyIrradiance) / Y(a.skyIrradiance)).toBeCloseTo(2, 6);
	});
});

describe('E1 recipe sensitivity', { timeout: 30_000 }, () => {
	it('lets ozone absorb Chappuis light and turn the twilight zenith bluer', () => {
		const thin = world(-6, { ...NATURAL_EARTH_RECIPE, ozoneColumnDobson: 100 });
		const thick = world(-6, { ...NATURAL_EARTH_RECIPE, ozoneColumnDobson: 500 });
		const zt = thin.field.sample([0, 1, 0]);
		const zk = thick.field.sample([0, 1, 0]);
		expect(Y(zk)).toBeLessThan(Y(zt));
		expect(zk[2] / zk[0]).toBeGreaterThan(zt[2] / zt[0]);
	});

	it('stays finite and nonnegative under high aerosol and dims the direct Sun', () => {
		const dense = { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 2 };
		const hazy = world(20, dense);
		expect(Y(sunDirect(20, dense).normalRgb)).toBeLessThan(Y(sunDirect(20).normalRgb) * 0.2);
		expect(hazy.field.data.every((value) => Number.isFinite(value) && value >= 0)).toBe(true);
		const segment = aerialSegment(hazy.tables, [0, hazy.tables.medium.groundRadius + 2, 0], toward(0.5), 50_000, [
			{ direction: toward(20), irradiance: solarSpectrum(hazy.tables.medium.basis, SUN_LUX) },
		]);
		expect(segment.inScatter.every((value) => value >= 0)).toBe(true);
	});

	it('darkens the daytime zenith at a high site, with less Rayleigh column above', () => {
		const highSite = { ...NATURAL_EARTH_RECIPE, siteElevationMeters: 3_000 };
		const sea = world(40);
		const high = world(40, highSite);
		expect(Y(high.field.sample([0, 1, 0]))).toBeLessThan(Y(sea.field.sample([0, 1, 0])));
		expect(Y(sunDirect(40, highSite).normalRgb)).toBeGreaterThan(Y(sunDirect(40).normalRgb));
	});
});

describe('E1 aerial perspective', () => {
	const w = world(25);
	const tables = w.tables;
	const R = tables.medium.groundRadius;
	const bodies = [{ direction: toward(25), irradiance: solarSpectrum(tables.medium.basis, SUN_LUX) }];
	const close = (a: ArrayLike<number>, b: ArrayLike<number>, relative: number) => {
		for (let i = 0; i < a.length; i += 1) {
			expect(Math.abs(a[i]! - b[i]!)).toBeLessThanOrEqual(relative * Math.max(Math.abs(b[i]!), 1e-12));
		}
	};

	it('is the identity at zero distance and outside the atmosphere', () => {
		const zero = aerialSegment(tables, [0, R + 10, 0], toward(5), 0, bodies);
		expect(Array.from(zero.transmittance).every((v) => v === 1)).toBe(true);
		expect(Array.from(zero.inScatter).every((v) => v === 0)).toBe(true);
		const space = aerialSegment(tables, [0, tables.medium.topRadius + 1_000, 0], toward(90), 10_000, bodies);
		expect(Array.from(space.transmittance).every((v) => v === 1)).toBe(true);
		expect(Array.from(space.inScatter).every((v) => v === 0)).toBe(true);
	});

	it('composes: T02 = T01·T12 and S02 = S01 + T01·S12', () => {
		const origin: Vec3 = [0, R + 50, 0];
		const direction = toward(4);
		const first = 6_000;
		const whole = aerialSegment(tables, origin, direction, 2 * first, bodies, { segmentSteps: 16 });
		const a = aerialSegment(tables, origin, direction, first, bodies, { segmentSteps: 16 });
		const middle: Vec3 = [origin[0] + direction[0] * first, origin[1] + direction[1] * first, origin[2] + direction[2] * first];
		const b = aerialSegment(tables, middle, direction, first, bodies, { segmentSteps: 16 });
		close(whole.transmittance, a.transmittance.map((t, i) => t * b.transmittance[i]!), 1e-6);
		close(whole.inScatter, a.inScatter.map((s, i) => s + a.transmittance[i]! * b.inScatter[i]!), 2e-3);
	});

	it('samples the camera-independent table close to the exact segment', () => {
		for (const [height, elevation, distance] of [
			[2, -2, 800],
			[30, 0.5, 5_000],
			[300, -10, 2_000],
			[2, 10, 20_000],
		] as const) {
			const direction = toward(elevation);
			const exact = aerialSegment(tables, [0, R + height, 0], direction, distance, bodies);
			const table = sampleAerialTable(w.aerial, height, direction, distance);
			const surface = 1_000;
			type Triple = readonly [number, number, number];
			const viewed = (t: Triple, s: Triple) =>
				Y([t[0] * surface + s[0], t[1] * surface + s[1], t[2] * surface + s[2]]);
			const error = viewed(table.transmittance, table.inScatter) / viewed(exact.transmittanceRgb, exact.inScatterRgb) - 1;
			expect(Math.abs(error)).toBeLessThan(0.05);
		}
	});
});
