import { describe, expect, it } from 'vitest';

import {
	ASTRONOMICAL_UNIT_METERS,
	EARTH_ATMOSPHERE,
	FULL_MOON_NORMAL_ILLUMINANCE_LUX,
	MEAN_MOON_DISTANCE_METERS,
	SOLAR_NORMAL_ILLUMINANCE_AT_1_AU_LUX,
	SOLAR_RGB,
	aboveAtmosphereNormalIlluminance,
	angularRadiusDegrees,
	atmosphereSourceOf,
	directNormalIlluminance,
	horizontalDirection,
	illuminatedFraction,
	lunarPhaseFlux,
	planckianLinearRgb,
	rec709Luminance,
	refractionDegrees,
	resolveCelestialBody,
	siteFrame,
	visibleDiscFraction
} from '$lib/render/atmosphere';

const observer = { heightMeters: 0 };
const frame = siteFrame(0);

describe('LF4 photometric body calibration', () => {
	it('composes a clockwise site bearing with eastward azimuth', () => {
		const northFrame = siteFrame(0);
		expect(horizontalDirection(0, 0, northFrame)).toEqual([0, 0, -1]);
		expect(horizontalDirection(90, 0, northFrame)[0]).toBeCloseTo(1, 12);
		const turned = siteFrame(90);
		expect(horizontalDirection(0, 0, turned)[0]).toBeCloseTo(1, 12);
		expect(horizontalDirection(90, 0, turned)[2]).toBeCloseTo(1, 12);
		expect(horizontalDirection(90, 90, turned)[1]).toBeCloseTo(1, 12);
	});

	it('normalises the solar RGB approximation to Rec.709 luminance one', () => {
		expect(rec709Luminance(SOLAR_RGB)).toBeCloseTo(1, 12);
		expect(SOLAR_RGB[0]).toBeGreaterThan(SOLAR_RGB[1]);
		expect(SOLAR_RGB[1]).toBeGreaterThan(SOLAR_RGB[2]);
		expect(rec709Luminance(planckianLinearRgb(6500))).toBeCloseTo(1, 12);
	});

	it('scales solar normal illuminance by inverse square distance', () => {
		const atOneAu = aboveAtmosphereNormalIlluminance('sun', ASTRONOMICAL_UNIT_METERS);
		const atTwoAu = aboveAtmosphereNormalIlluminance('sun', 2 * ASTRONOMICAL_UNIT_METERS);
		expect(rec709Luminance(atOneAu)).toBeCloseTo(SOLAR_NORMAL_ILLUMINANCE_AT_1_AU_LUX, 6);
		expect(rec709Luminance(atTwoAu)).toBeCloseTo(
			SOLAR_NORMAL_ILLUMINANCE_AT_1_AU_LUX / 4,
			6
		);
		expect(atOneAu[0] / atOneAu[1]).toBeCloseTo(SOLAR_RGB[0] / SOLAR_RGB[1], 12);
	});

	it('uses the empirical lunar phase law and geometric illuminated fraction', () => {
		const full = aboveAtmosphereNormalIlluminance(
			'moon',
			MEAN_MOON_DISTANCE_METERS,
			0
		);
		expect(rec709Luminance(full)).toBeCloseTo(FULL_MOON_NORMAL_ILLUMINANCE_LUX, 12);
		expect(lunarPhaseFlux(0)).toBe(1);
		expect(lunarPhaseFlux(90)).toBeCloseTo(0.09098, 4);
		expect(lunarPhaseFlux(90)).toBeGreaterThan(0.08);
		expect(lunarPhaseFlux(90)).toBeLessThan(0.1);
		expect(illuminatedFraction(0)).toBe(1);
		expect(illuminatedFraction(90)).toBeCloseTo(0.5, 12);
		expect(illuminatedFraction(180)).toBe(0);
	});

	it('derives nominal angular radii from physical radius and distance', () => {
		const sun = angularRadiusDegrees('sun', ASTRONOMICAL_UNIT_METERS);
		const moon = angularRadiusDegrees('moon', MEAN_MOON_DISTANCE_METERS);
		expect(sun).toBeCloseTo(0.2666, 3);
		expect(moon).toBeCloseTo(0.2588, 3);
		expect(angularRadiusDegrees('moon', MEAN_MOON_DISTANCE_METERS / 2)).toBeCloseTo(
			moon * 2,
			2
		);
	});

	it('clips the visible disc fraction continuously with the circular cap area', () => {
		expect(visibleDiscFraction(0, 0.5)).toBeCloseTo(0.5, 12);
		expect(visibleDiscFraction(0.5, 0.5)).toBe(1);
		expect(visibleDiscFraction(-0.5, 0.5)).toBe(0);
		expect(visibleDiscFraction(10, 0.5)).toBe(1);
		expect(visibleDiscFraction(-10, 0.5)).toBe(0);
		expect(visibleDiscFraction(0.25, 0.5)).toBeGreaterThan(0.5);
		expect(visibleDiscFraction(0.25, 0.5) + visibleDiscFraction(-0.25, 0.5)).toBeCloseTo(
			1,
			12
		);
		expect(visibleDiscFraction(0, 0)).toBe(1);
		expect(visibleDiscFraction(-0.001, 0)).toBe(0);
	});

	it('bounds near-horizon refraction and leaves the zenith untouched', () => {
		expect(refractionDegrees(0)).toBeCloseTo(0.575, 2);
		expect(refractionDegrees(45)).toBeCloseTo(0.0167, 3);
		expect(refractionDegrees(90)).toBe(0);
		expect(refractionDegrees(-2)).toBe(0);
		expect(refractionDegrees(-1)).toBeGreaterThan(refractionDegrees(0));
		expect(refractionDegrees(-1)).toBeLessThanOrEqual(1);
		for (let altitude = -1; altitude <= 45; altitude += 1) {
			if (altitude === 45) break;
			expect(refractionDegrees(altitude)).toBeGreaterThanOrEqual(
				refractionDegrees(altitude + 1) - 1e-12
			);
		}
	});

	it('resolves the same topocentric state into direction, transmittance and flux', () => {
		const body = resolveCelestialBody(
			EARTH_ATMOSPHERE,
			observer,
			{
				kind: 'sun',
				azimuthDegrees: 90,
				geometricAltitudeDegrees: 30,
				distanceMeters: ASTRONOMICAL_UNIT_METERS
			},
			frame
		);
		expect(body.geometricDirection[1]).toBeCloseTo(Math.sin(Math.PI / 6), 12);
		expect(body.apparentAltitudeDegrees).toBeGreaterThan(body.geometricAltitudeDegrees);
		expect(body.transmittance[0]).toBeGreaterThan(0);
		expect(body.directNormalIlluminance[0]).toBeGreaterThan(0);
		expect(rec709Luminance(body.directNormalIlluminance)).toBeLessThan(
			rec709Luminance(body.aboveAtmosphereNormalIlluminance)
		);
		expect(body.blockedByPlanet).toBe(false);
		expect(atmosphereSourceOf(body).direction).toEqual(body.geometricDirection);

		const source = atmosphereSourceOf(body);
		const direct = directNormalIlluminance(EARTH_ATMOSPHERE, observer, source);
		expect(direct[0]).toBeCloseTo(body.directNormalIlluminance[0], 12);
		expect(direct[1]).toBeCloseTo(body.directNormalIlluminance[1], 12);
		expect(direct[2]).toBeCloseTo(body.directNormalIlluminance[2], 12);
	});

	it('separates geometric blocking, apparent disc lift and direct flux', () => {
		const below = resolveCelestialBody(
			EARTH_ATMOSPHERE,
			observer,
			{
				kind: 'sun',
				azimuthDegrees: 90,
				geometricAltitudeDegrees: -1,
				distanceMeters: ASTRONOMICAL_UNIT_METERS
			},
			frame
		);
		expect(below.blockedByPlanet).toBe(true);
		expect(below.geometricVisibleDiscFraction).toBe(0);
		expect(below.apparentVisibleDiscFraction).toBeGreaterThan(0);
		expect(below.directNormalIlluminance).toEqual([0, 0, 0]);
		expect(below.observedDiscRadiance).toEqual([0, 0, 0]);
	});

	it('orients the lunar terminator toward the projected effective Sun', () => {
		const sun = resolveCelestialBody(
			EARTH_ATMOSPHERE,
			observer,
			{
				kind: 'sun',
				azimuthDegrees: 180,
				geometricAltitudeDegrees: 20,
				distanceMeters: ASTRONOMICAL_UNIT_METERS
			},
			frame
		);
		const moon = resolveCelestialBody(
			EARTH_ATMOSPHERE,
			observer,
			{
				kind: 'moon',
				azimuthDegrees: 90,
				geometricAltitudeDegrees: 30,
				distanceMeters: MEAN_MOON_DISTANCE_METERS,
				phaseAngleDegrees: 90
			},
			frame,
			{ sunGeometricDirection: sun.geometricDirection }
		);
		expect(moon.illuminatedFraction).toBeCloseTo(0.5, 12);
		expect(moon.brightLimbDirection).not.toBeNull();
		const limb = moon.brightLimbDirection!;
		const alignment = limb[0] * moon.geometricDirection[0] + limb[1] * moon.geometricDirection[1] + limb[2] * moon.geometricDirection[2];
		expect(alignment).toBeCloseTo(0, 12);
		expect(
			limb[0] * sun.geometricDirection[0] +
				limb[1] * sun.geometricDirection[1] +
				limb[2] * sun.geometricDirection[2]
		).toBeGreaterThan(0);

		expect(() =>
			resolveCelestialBody(
				EARTH_ATMOSPHERE,
				observer,
				{
					kind: 'moon',
					azimuthDegrees: 90,
					geometricAltitudeDegrees: 30,
					distanceMeters: MEAN_MOON_DISTANCE_METERS,
					phaseAngleDegrees: 181
				},
				frame
			)
		).toThrow(RangeError);
		expect(() =>
			resolveCelestialBody(
				EARTH_ATMOSPHERE,
				observer,
				{
					kind: 'moon',
					azimuthDegrees: 90,
					geometricAltitudeDegrees: 30,
					distanceMeters: MEAN_MOON_DISTANCE_METERS
				},
				frame
			)
		).toThrow(/phase/);

		const newMoon = resolveCelestialBody(
			EARTH_ATMOSPHERE,
			observer,
			{
				kind: 'moon',
				azimuthDegrees: 90,
				geometricAltitudeDegrees: 30,
				distanceMeters: MEAN_MOON_DISTANCE_METERS,
				phaseAngleDegrees: 179.9
			},
			frame
		);
		expect(newMoon.litDiscRadiance).toEqual([0, 0, 0]);

		const aligned = resolveCelestialBody(
			EARTH_ATMOSPHERE,
			observer,
			{
				kind: 'moon',
				azimuthDegrees: 180,
				geometricAltitudeDegrees: 20,
				distanceMeters: MEAN_MOON_DISTANCE_METERS,
				phaseAngleDegrees: 90
			},
			frame,
			{ sunGeometricDirection: sun.geometricDirection }
		);
		expect(aligned.brightLimbDirection).toBeNull();
	});

	it('keeps a body below the astronomical horizon out of direct illumination', () => {
		const source = {
			direction: horizontalDirection(90, -0.5, frame),
			aboveAtmosphereNormalIlluminance: [1, 1, 1] as const
		};
		expect(directNormalIlluminance(EARTH_ATMOSPHERE, observer, source)).toEqual([
			0, 0, 0
		]);
		const above = directNormalIlluminance(EARTH_ATMOSPHERE, observer, {
			...source,
			direction: horizontalDirection(90, 1, frame),
			visibleDiscFraction: 0.5
		});
		const full = directNormalIlluminance(EARTH_ATMOSPHERE, observer, {
			...source,
			direction: horizontalDirection(90, 1, frame),
			visibleDiscFraction: 1
		});
		expect(above[0]).toBeCloseTo(full[0] / 2, 12);
	});
});
