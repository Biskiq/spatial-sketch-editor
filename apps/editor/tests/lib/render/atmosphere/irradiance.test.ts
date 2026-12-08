import { describe, expect, it } from 'vitest';

import {
	ASTRONOMICAL_UNIT_METERS,
	EARTH_ATMOSPHERE,
	atmosphereSourceOf,
	buildSkyRadianceMap,
	buildTransmittanceTable,
	diffuseSkyIrradiance,
	hemisphereQuadrature,
	resolveCelestialBody,
	siteFrame,
	type AtmosphereSource
} from '$lib/render/atmosphere';

const frame = siteFrame(0);
const observer = { heightMeters: 0 };

function sourceAt(altitudeDegrees: number, azimuthDegrees = 90): AtmosphereSource {
	const body = resolveCelestialBody(
		EARTH_ATMOSPHERE,
		observer,
		{
			kind: 'sun',
			azimuthDegrees,
			geometricAltitudeDegrees: altitudeDegrees,
			distanceMeters: ASTRONOMICAL_UNIT_METERS
		},
		frame
	);
	return atmosphereSourceOf(body);
}

function luminance(color: readonly [number, number, number]): number {
	return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
}

describe('LF4 diffuse sky quadrature', () => {
	it('integrates a constant hemisphere radiance to πL', () => {
		for (const raw of [
			[0, 1, 0],
			[1, 0, 0],
			[0.3, 0.8, 0.5]
		] as const) {
			const length = Math.hypot(raw[0], raw[1], raw[2]);
			const normal = [raw[0] / length, raw[1] / length, raw[2] / length] as const;
			const samples = hemisphereQuadrature(normal, 64, 32);
			expect(samples).toHaveLength(64 * 32);
			let integral = 0;
			let weight = 0;
			for (const sample of samples) {
				const cosine = Math.max(
					0,
					normal[0] * sample.direction[0] +
						normal[1] * sample.direction[1] +
						normal[2] * sample.direction[2]
				);
				integral += cosine * sample.weight;
				weight += sample.weight;
			}
			expect(integral).toBeCloseTo(Math.PI, 12);
			expect(weight).toBeCloseTo(2 * Math.PI, 12);
		}
	});

	it('rejects zero sample counts and excessive grids', () => {
		expect(() => hemisphereQuadrature([0, 1, 0], 0, 32)).toThrow(RangeError);
		expect(() => hemisphereQuadrature([0, 1, 0], 32, 0)).toThrow(RangeError);
		expect(() => hemisphereQuadrature([0, 1, 0], 5000, 1)).toThrow(RangeError);
	});
});

describe('LF4 diffuse sky irradiance', () => {
	it('gives a horizontal receiver diffuse sky, no ground, and a positive ground radiance', () => {
		const source = sourceAt(60);
		const result = diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			azimuthSamples: 64,
			polarSamples: 32,
			viewSteps: 32
		});
		expect(luminance(result.irradiance)).toBeGreaterThan(1_000);
		expect(luminance(result.irradiance)).toBeLessThan(50_000);
		expect(result.atmosphere).toEqual(result.irradiance);
		expect(result.ground).toEqual([0, 0, 0]);
		expect(result.groundRadiance).toEqual([0, 0, 0]);
		expect(result.sampleCount).toBe(64 * 32);
		expect(result.groundSampleCount).toBe(0);
		expect(result.groundAlbedo).toEqual(EARTH_ATMOSPHERE.groundAlbedo);
	});

	it('adds a ground bounce on a tilted receiver and removes it with zero albedo', () => {
		const source = sourceAt(60);
		const options = { azimuthSamples: 64, polarSamples: 32, viewSteps: 32 };
		const withGround = diffuseSkyIrradiance(
			EARTH_ATMOSPHERE,
			observer,
			[1, 0, 0],
			[source],
			options
		);
		const blackGround = diffuseSkyIrradiance(
			EARTH_ATMOSPHERE,
			observer,
			[1, 0, 0],
			[source],
			{ ...options, groundAlbedo: [0, 0, 0] }
		);
		expect(withGround.ground[0]).toBeGreaterThan(0);
		expect(blackGround.ground).toEqual([0, 0, 0]);
		expect(luminance(withGround.irradiance)).toBeGreaterThan(
			luminance(blackGround.irradiance)
		);
		expect(withGround.atmosphere[0]).toBeCloseTo(blackGround.atmosphere[0]!, 10);
		expect(withGround.atmosphere[1]).toBeCloseTo(blackGround.atmosphere[1]!, 10);
		expect(withGround.atmosphere[2]).toBeCloseTo(blackGround.atmosphere[2]!, 10);

		const doubled = diffuseSkyIrradiance(
			EARTH_ATMOSPHERE,
			observer,
			[1, 0, 0],
			[source],
			{ ...options, groundAlbedo: [0.6, 0.6, 0.6] }
		);
		expect(doubled.ground[0]).toBeCloseTo(withGround.ground[0]! * 2, 8);
	});

	it('leaves a horizontal receiver independent of ground albedo', () => {
		const source = sourceAt(60);
		const bright = diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			azimuthSamples: 64,
			polarSamples: 32,
			viewSteps: 32,
			groundAlbedo: [0.5, 0.5, 0.5]
		});
		const dark = diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			azimuthSamples: 64,
			polarSamples: 32,
			viewSteps: 32,
			groundAlbedo: [0, 0, 0]
		});
		expect(bright.irradiance).toEqual(dark.irradiance);
		expect(bright.ground).toEqual([0, 0, 0]);
	});

	it('scales with sky gain and tint when the ground is excluded', () => {
		const source = sourceAt(60);
		const options = {
			azimuthSamples: 32,
			polarSamples: 16,
			viewSteps: 16,
			includeGround: false
		};
		const base = diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], options);
		const doubled = diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			...options,
			skyGain: 2
		});
		const red = diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			...options,
			skyTint: [1, 0, 0]
		});
		for (let channel = 0; channel < 3; channel += 1) {
			expect(doubled.irradiance[channel]!).toBeCloseTo(base.irradiance[channel]! * 2, 8);
		}
		expect(red.irradiance[0]).toBeCloseTo(base.irradiance[0]!, 8);
		expect(red.irradiance[1]).toBe(0);
		expect(red.irradiance[2]).toBe(0);
	});

	it('matches a map-integrated irradiance to the directly sampled atmosphere', () => {
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 128, height: 64 });
		const source = sourceAt(45);
		const map = buildSkyRadianceMap(EARTH_ATMOSPHERE, observer, frame, [source], {
			width: 64,
			height: 32,
			viewSteps: 32,
			transmittanceTable: table
		});
		const options = {
			azimuthSamples: 48,
			polarSamples: 24,
			viewSteps: 32,
			includeGround: false
		};
		const direct = diffuseSkyIrradiance(
			EARTH_ATMOSPHERE,
			observer,
			[0, 1, 0],
			[source],
			{ ...options, transmittanceTable: table }
		);
		const viaMap = diffuseSkyIrradiance(
			EARTH_ATMOSPHERE,
			observer,
			[0, 1, 0],
			[source],
			{ ...options, radianceMap: map }
		);
		for (let channel = 0; channel < 3; channel += 1) {
			const relative =
				Math.abs(viaMap.irradiance[channel]! - direct.irradiance[channel]!) /
				Math.max(direct.irradiance[channel]!, 1e-9);
			expect(relative).toBeLessThan(0.05);
		}
	});

	it('refuses a map built for another profile, height, up or source set', () => {
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 64, height: 32 });
		const source = sourceAt(45);
		const map = buildSkyRadianceMap(EARTH_ATMOSPHERE, observer, frame, [source], {
			width: 16,
			height: 8,
			viewSteps: 16,
			transmittanceTable: table
		});
		const options = { azimuthSamples: 8, polarSamples: 4, includeGround: false };
		expect(() =>
			diffuseSkyIrradiance(
				{ ...EARTH_ATMOSPHERE, rayleighScaleHeightMeters: 9_000 },
				observer,
				[0, 1, 0],
				[source],
				{ ...options, radianceMap: map }
			)
		).toThrow(/profile/);
		expect(() =>
			diffuseSkyIrradiance(
				EARTH_ATMOSPHERE,
				{ heightMeters: 100 },
				[0, 1, 0],
				[source],
				{ ...options, radianceMap: map }
			)
		).toThrow(/height/);
		expect(() =>
			diffuseSkyIrradiance(
				EARTH_ATMOSPHERE,
				{ heightMeters: 0, up: [1, 0, 0] },
				[0, 1, 0],
				[source],
				{ ...options, radianceMap: map }
			)
		).toThrow(/up/);
		expect(() =>
			diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [sourceAt(30)], {
				...options,
				radianceMap: map
			})
		).toThrow(/sources/);
	});

	it('returns finite, non-negative light with both celestial bodies below the horizon', () => {
		const sun = sourceAt(-15);
		const moon = sourceAt(-10, 270);
		const result = diffuseSkyIrradiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [sun, moon], {
			azimuthSamples: 32,
			polarSamples: 16,
			viewSteps: 32
		});
		for (const channel of result.irradiance) {
			expect(Number.isFinite(channel)).toBe(true);
			expect(channel).toBeGreaterThanOrEqual(0);
		}
		expect(luminance(result.irradiance)).toBeLessThan(1);
	});
});
