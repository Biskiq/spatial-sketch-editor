import { describe, expect, it } from 'vitest';

import {
	EARTH_ATMOSPHERE,
	atmospherePath,
	atmospherePathGeometry,
	atmosphereProfileKey,
	buildTransmittanceTable,
	horizonCosine,
	makeEarthAtmosphere,
	sampleTransmittance,
	transmittanceToGround,
	transmittanceToTop,
	type AtmosphereProfile
} from '$lib/render/atmosphere';

const TOP_HEIGHT = EARTH_ATMOSPHERE.topRadiusMeters - EARTH_ATMOSPHERE.groundRadiusMeters;

function constantDensityProfile(): AtmosphereProfile {
	return {
		groundRadiusMeters: 6_360_000,
		topRadiusMeters: 6_460_000,
		rayleighScatteringPerMeter: [1e-6, 2e-6, 3e-6],
		rayleighScaleHeightMeters: 1e12,
		mieScatteringPerMeter: [0, 0, 0],
		mieExtinctionPerMeter: [0, 0, 0],
		mieScaleHeightMeters: 1e12,
		mieAsymmetry: 0.8,
		ozoneAbsorptionPerMeter: [0, 0, 0],
		ozonePeakHeightMeters: 25_000,
		ozoneHalfWidthMeters: 15_000,
		groundAlbedo: [0, 0, 0]
	};
}

describe('LF4 atmospheric transmittance', () => {
	it('integrates the vertical exponential atmosphere analytically', () => {
		const H = EARTH_ATMOSPHERE.rayleighScaleHeightMeters;
		const expectedColumn = H * (1 - Math.exp(-TOP_HEIGHT / H));
		const path = atmospherePath(EARTH_ATMOSPHERE, 0, 1);
		expect(path.rayleighColumnMeters).toBeCloseTo(expectedColumn, 9);
		expect(path.mieColumnMeters).toBeCloseTo(
			EARTH_ATMOSPHERE.mieScaleHeightMeters *
				(1 - Math.exp(-TOP_HEIGHT / EARTH_ATMOSPHERE.mieScaleHeightMeters)),
			9
		);
		expect(path.ozoneColumnMeters).toBeCloseTo(15_000, 6);
		expect(path.groundHit).toBe(false);
		expect(path.endDistanceMeters).toBeCloseTo(TOP_HEIGHT, 6);
	});

	it('integrates a constant-density slanted ray over its exact chord', () => {
		const profile = constantDensityProfile();
		const geometry = atmospherePathGeometry(profile, 0, 0.5);
		const path = atmospherePath(profile, 0, 0.5);
		expect(path.groundHit).toBe(false);
		expect(
			Math.abs(path.rayleighColumnMeters - geometry.endDistanceMeters) /
				geometry.endDistanceMeters
		).toBeLessThan(1e-6);
		expect(
			Math.abs(path.mieColumnMeters - geometry.endDistanceMeters) / geometry.endDistanceMeters
		).toBeLessThan(1e-6);
	});

	it('turns an increasing optical path into decreasing transmittance', () => {
		const vertical = transmittanceToTop(EARTH_ATMOSPHERE, 0, 1);
		const slant = transmittanceToTop(EARTH_ATMOSPHERE, 0, 0.5);
		const grazing = transmittanceToTop(EARTH_ATMOSPHERE, 0, 0.2);
		expect(vertical[0]).toBeGreaterThan(slant[0]);
		expect(slant[0]).toBeGreaterThan(grazing[0]);
		expect(vertical[1]).toBeGreaterThan(slant[1]);
		expect(slant[1]).toBeGreaterThan(grazing[1]);
		expect(vertical[2]).toBeGreaterThan(slant[2]);
		expect(slant[2]).toBeGreaterThan(grazing[2]);
	});

	it('returns zero toward a body hidden behind the ground and nonzero above the local horizon', () => {
		const belowHorizon = -Math.sin(Math.PI / 180);
		expect(transmittanceToTop(EARTH_ATMOSPHERE, 0, belowHorizon)).toEqual([0, 0, 0]);
		expect(transmittanceToTop(EARTH_ATMOSPHERE, 0, 0)).not.toEqual([0, 0, 0]);
		const high = transmittanceToTop(EARTH_ATMOSPHERE, 50_000, belowHorizon);
		expect(high[0]).toBeGreaterThan(0.99);
		expect(high[1]).toBeGreaterThan(0.98);
		expect(high[2]).toBeGreaterThan(0.97);
	});

	it('distinguishes tangent, escaping and ground-hit geometry', () => {
		const vertical = atmospherePathGeometry(EARTH_ATMOSPHERE, 0, 1);
		expect(vertical.groundHit).toBe(false);
		expect(vertical.endDistanceMeters).toBeCloseTo(TOP_HEIGHT, 6);

		const tangent = atmospherePathGeometry(EARTH_ATMOSPHERE, 0, 0);
		expect(tangent.groundHit).toBe(false);
		expect(tangent.endDistanceMeters).toBeCloseTo(
			Math.sqrt(
				EARTH_ATMOSPHERE.topRadiusMeters ** 2 -
					EARTH_ATMOSPHERE.groundRadiusMeters ** 2
			),
			6
		);

		const down = atmospherePathGeometry(EARTH_ATMOSPHERE, 0, -0.5);
		expect(down.groundHit).toBe(true);
		expect(down.endDistanceMeters).toBe(0);

		const raisedDown = atmospherePathGeometry(EARTH_ATMOSPHERE, 8_000, -0.1);
		expect(raisedDown.groundHit).toBe(true);
		expect(raisedDown.endDistanceMeters).toBeGreaterThan(0);
		expect(transmittanceToGround(EARTH_ATMOSPHERE, 8_000, -0.1)[0]).toBeGreaterThan(0);
		expect(transmittanceToTop(EARTH_ATMOSPHERE, 8_000, -0.1)).toEqual([0, 0, 0]);
	});

	it('places the local horizon at zero cosine at ground level', () => {
		expect(horizonCosine(EARTH_ATMOSPHERE, 0)).toBe(0);
		expect(horizonCosine(EARTH_ATMOSPHERE, 8_000)).toBeLessThan(0);
		expect(horizonCosine(EARTH_ATMOSPHERE, 8_000)).toBeGreaterThan(-0.06);
	});

	it('samples a built table close to the direct reference in the daytime and at height', () => {
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 256, height: 64 });
		expect(table.profileKey).toBe(atmosphereProfileKey(EARTH_ATMOSPHERE));
		for (const height of [0, 1_000, 8_000, 50_000]) {
			for (const mu of [0.2, 0.5, 0.9, 1]) {
				const direct = transmittanceToTop(EARTH_ATMOSPHERE, height, mu);
				const sampled = sampleTransmittance(table, height, mu);
				for (let channel = 0; channel < 3; channel += 1) {
					const relative = Math.abs(sampled[channel]! - direct[channel]!) / Math.max(direct[channel]!, 1e-6);
											expect(relative, `height ${height} mu ${mu} channel ${channel}`).toBeLessThan(
							0.03
						);
				}
			}
		}
	});

	it('keeps the table horizon exact and refuses to invent illumination below it', () => {
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 128, height: 64 });
		const vertical = sampleTransmittance(table, 0, 1);
		const direct = transmittanceToTop(EARTH_ATMOSPHERE, 0, 1);
		expect(vertical[0]).toBeCloseTo(direct[0], 3);
		expect(vertical[1]).toBeCloseTo(direct[1], 3);
		expect(vertical[2]).toBeCloseTo(direct[2], 3);
		const blocked = sampleTransmittance(table, 0, -0.5);
		expect(blocked).toEqual([0, 0, 0]);
		expect(() => sampleTransmittance(table, -1, 0.5)).not.toThrow();
		expect(() => sampleTransmittance(table, 1e9, 0.5)).not.toThrow();
	});

	it('rebuilds deterministically and changes identity with haze', () => {
		const first = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 32, height: 16 });
		const second = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 32, height: 16 });
		expect(first.data).toEqual(second.data);
				const hazy = makeEarthAtmosphere({ hazeMultiplier: 3 });
		expect(atmosphereProfileKey(hazy)).not.toBe(atmosphereProfileKey(EARTH_ATMOSPHERE));
		expect(atmosphereProfileKey(makeEarthAtmosphere({ groundAlbedo: [0, 0, 0] }))).toBe(
			atmosphereProfileKey(EARTH_ATMOSPHERE)
		);
		const highSite = makeEarthAtmosphere({ siteElevationMeters: 8_000 });
		expect(highSite.groundRadiusMeters).toBe(EARTH_ATMOSPHERE.groundRadiusMeters + 8_000);
		expect(highSite.topRadiusMeters).toBe(EARTH_ATMOSPHERE.topRadiusMeters + 8_000);
		const lowSite = makeEarthAtmosphere({ siteElevationMeters: -400 });
		expect(lowSite.groundRadiusMeters).toBe(EARTH_ATMOSPHERE.groundRadiusMeters - 400);
		expect(atmosphereProfileKey(lowSite)).not.toBe(atmosphereProfileKey(EARTH_ATMOSPHERE));
		expect(() => makeEarthAtmosphere({ siteElevationMeters: -401 })).toThrow(RangeError);
		expect(() => makeEarthAtmosphere({ siteElevationMeters: 8_001 })).toThrow(RangeError);
		expect(transmittanceToTop(hazy, 0, 1)[0]).toBeLessThan(
			transmittanceToTop(EARTH_ATMOSPHERE, 0, 1)[0]
		);
	});

	it('rejects invalid heights, direction cosines and subdivision', () => {
		expect(() => atmospherePath(EARTH_ATMOSPHERE, -1, 1)).toThrow(RangeError);
		expect(() => atmospherePath(EARTH_ATMOSPHERE, TOP_HEIGHT + 1, 1)).toThrow(RangeError);
		expect(() => atmospherePath(EARTH_ATMOSPHERE, 0, 1.01)).toThrow(RangeError);
		expect(() => atmospherePath(EARTH_ATMOSPHERE, 0, 1, { subdivide: 0 })).toThrow(
			RangeError
		);
		expect(() => buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 1 })).toThrow(
			RangeError
		);
	});
});
