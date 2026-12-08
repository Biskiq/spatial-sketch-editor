import { describe, expect, it } from 'vitest';

import {
	ASTRONOMICAL_UNIT_METERS,
	EARTH_ATMOSPHERE,
	atmosphereProfileKey,
	atmosphereSourceOf,
	buildSkyRadianceMap,
	buildTransmittanceTable,
	discFreeRadiance,
	hemisphereQuadrature,
	henyeyGreensteinPhase,
	rayleighPhase,
	resolveCelestialBody,
	sampleSkyRadiance,
	siteFrame,
	transmittanceToTop,
	type AtmosphereProfile,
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

function luminance(color: readonly [number, number, number]): number {
	return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
}

describe('LF4 phase functions', () => {
	it('normalises Rayleigh and Henyey–Greenstein over the sphere', () => {
		const upper = hemisphereQuadrature([0, 1, 0], 1024, 512);
		const lower = hemisphereQuadrature([0, -1, 0], 1024, 512);
		const samples = [...upper, ...lower];
		let rayleigh = 0;
		let mie = 0;
		for (const sample of samples) {
			const mu = sample.direction[1];
			rayleigh += rayleighPhase(mu) * sample.weight;
			mie += henyeyGreensteinPhase(mu, 0.8) * sample.weight;
		}
		expect(rayleigh).toBeCloseTo(1, 3);
		expect(mie).toBeCloseTo(1, 2);
		expect(henyeyGreensteinPhase(1, 0)).toBeCloseTo(1 / (4 * Math.PI), 12);
		expect(henyeyGreensteinPhase(1, 0.8)).toBeGreaterThan(
			henyeyGreensteinPhase(-1, 0.8)
		);
		expect(() => henyeyGreensteinPhase(0, 1)).toThrow(RangeError);
	});
});

describe('LF4 disc-free single scattering', () => {
	it('matches the closed form for a constant-density vertical atmosphere', () => {
		const profile = constantDensityProfile();
		const distance = profile.topRadiusMeters - profile.groundRadiusMeters;
		const phase = rayleighPhase(1);
		const source = {
			direction: [0, 1, 0] as const,
			aboveAtmosphereNormalIlluminance: [1, 1, 1] as const
		};
		const radiance = discFreeRadiance(profile, observer, [0, 1, 0], [source], {
			viewSteps: 256
		});
		const expected = profile.rayleighScatteringPerMeter.map(
			(sigma) => sigma * phase * distance * Math.exp(-sigma * distance)
		);
		for (let channel = 0; channel < 3; channel += 1) {
			expect(radiance[channel]!).toBeCloseTo(expected[channel]!, 7);
		}
	});

	it('is linear in source flux, sky gain and sky tint', () => {
		const source = sourceAt(60);
		const base = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			viewSteps: 32
		});
		const doubleFlux = discFreeRadiance(
			EARTH_ATMOSPHERE,
			observer,
			[0, 1, 0],
			[
				{
					...source,
					aboveAtmosphereNormalIlluminance: [
						source.aboveAtmosphereNormalIlluminance[0] * 2,
						source.aboveAtmosphereNormalIlluminance[1] * 2,
						source.aboveAtmosphereNormalIlluminance[2] * 2
					]
				}
			],
			{ viewSteps: 32 }
		);
		for (let channel = 0; channel < 3; channel += 1) {
			expect(doubleFlux[channel]!).toBeCloseTo(base[channel]! * 2, 10);
		}
		const doubleGain = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			viewSteps: 32,
			skyGain: 2
		});
		for (let channel = 0; channel < 3; channel += 1) {
			expect(doubleGain[channel]!).toBeCloseTo(base[channel]! * 2, 10);
		}
		const tinted = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			viewSteps: 32,
			skyTint: [2, 1, 0.5]
		});
		expect(tinted[0]!).toBeCloseTo(base[0]! * 2, 10);
		expect(tinted[1]!).toBeCloseTo(base[1]!, 10);
		expect(tinted[2]!).toBeCloseTo(base[2]! * 0.5, 10);
		expect(discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [], {})).toEqual([
			0, 0, 0
		]);
	});

	it('adds two bodies without changing either contribution', () => {
		const sun = sourceAt(60, 90);
		const moon = sourceAt(25, 270);
		const both = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [sun, moon], {
			viewSteps: 32
		});
		const sunOnly = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [sun], {
			viewSteps: 32
		});
		const moonOnly = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [moon], {
			viewSteps: 32
		});
		for (let channel = 0; channel < 3; channel += 1) {
			expect(both[channel]!).toBeCloseTo(sunOnly[channel]! + moonOnly[channel]!, 10);
		}
	});

	it('produces blue zenith light and a whiter horizon', () => {
		const source = sourceAt(60);
		const zenith = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
			viewSteps: 64
		});
		const horizon = discFreeRadiance(EARTH_ATMOSPHERE, observer, [1, 0, 0], [source], {
			viewSteps: 64
		});
		expect(zenith[2]).toBeGreaterThan(zenith[1]!);
		expect(zenith[1]).toBeGreaterThan(zenith[0]!);
		expect(zenith[2] / zenith[0]).toBeGreaterThan(1.5);
		expect(horizon[2] / horizon[0]).toBeLessThan(zenith[2] / zenith[0]);
		expect(luminance(horizon)).toBeGreaterThan(luminance(zenith));
	});

	it('keeps twilight continuous and darkens it monotonically', () => {
		const atTen = discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [sourceAt(10)], {
			viewSteps: 64
		});
		const atThreeBelow = discFreeRadiance(
			EARTH_ATMOSPHERE,
			observer,
			[0, 1, 0],
			[sourceAt(-3)],
			{ viewSteps: 64 }
		);
		const atSixBelow = discFreeRadiance(
			EARTH_ATMOSPHERE,
			observer,
			[0, 1, 0],
			[sourceAt(-6)],
			{ viewSteps: 64 }
		);
		const atTwelveBelow = discFreeRadiance(
			EARTH_ATMOSPHERE,
			observer,
			[0, 1, 0],
			[sourceAt(-12)],
			{ viewSteps: 64 }
		);
		expect(luminance(atTen)).toBeGreaterThan(luminance(atThreeBelow));
		expect(luminance(atThreeBelow)).toBeGreaterThan(luminance(atSixBelow));
		expect(luminance(atSixBelow)).toBeGreaterThan(0);
		expect(luminance(atTwelveBelow)).toBeLessThan(1e-3);
		const horizonAtTwelve = discFreeRadiance(
			EARTH_ATMOSPHERE,
			observer,
			[1, 0, 0],
			[sourceAt(-12)],
			{ viewSteps: 64 }
		);
		expect(luminance(horizonAtTwelve)).toBeGreaterThan(0);
	});

	it('uses the Earth shadow at altitude while the ground-level body is blocked', () => {
		const belowHorizon = -Math.sin(Math.PI / 180);
		expect(transmittanceToTop(EARTH_ATMOSPHERE, 0, belowHorizon)).toEqual([0, 0, 0]);
		expect(transmittanceToTop(EARTH_ATMOSPHERE, 50_000, belowHorizon)[0]).toBeGreaterThan(
			0.99
		);
	});

	it('agrees with the direct reference through a 256×64 transmittance table by day', () => {
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 256, height: 64 });
		const source = sourceAt(60);
		for (const view of [
			[0, 1, 0],
			[1, 0, 0],
			[Math.SQRT1_2, Math.SQRT1_2, 0]
		] as const) {
			const direct = discFreeRadiance(EARTH_ATMOSPHERE, observer, view, [source], {
				viewSteps: 32
			});
			const tabled = discFreeRadiance(EARTH_ATMOSPHERE, observer, view, [source], {
				viewSteps: 32,
				transmittanceTable: table
			});
			for (let channel = 0; channel < 3; channel += 1) {
				const relative = Math.abs(tabled[channel]! - direct[channel]!) / Math.max(direct[channel]!, 1e-9);
				expect(relative).toBeLessThan(0.02);
			}
		}
	});

	it('keeps the terminator usable through the 256×64 transmittance table', () => {
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 256, height: 64 });
		const source = sourceAt(-6);
		for (const view of [
			[0, 1, 0],
			[1, 0, 0]
		] as const) {
			const direct = discFreeRadiance(EARTH_ATMOSPHERE, observer, view, [source], {
				viewSteps: 64
			});
			const tabled = discFreeRadiance(EARTH_ATMOSPHERE, observer, view, [source], {
				viewSteps: 64,
				transmittanceTable: table
			});
			for (let channel = 0; channel < 3; channel += 1) {
				const relative =
					Math.abs(tabled[channel]! - direct[channel]!) /
					Math.max(direct[channel]!, 1e-9);
				expect(relative).toBeLessThan(0.06);
			}
		}
	});

	it('converges as the view-step count increases', () => {
		const source = sourceAt(60);
		const low = discFreeRadiance(EARTH_ATMOSPHERE, observer, [1, 0, 0], [source], {
			viewSteps: 16
		});
		const medium = discFreeRadiance(EARTH_ATMOSPHERE, observer, [1, 0, 0], [source], {
			viewSteps: 64
		});
		const high = discFreeRadiance(EARTH_ATMOSPHERE, observer, [1, 0, 0], [source], {
			viewSteps: 256
		});
		for (let channel = 0; channel < 3; channel += 1) {
			// 16 midpoint steps is the bounded preview; 64 steps is the settled
			// horizon witness. Both are checked against the 256-step reference.
			expect(Math.abs(low[channel]! - high[channel]!) / high[channel]!).toBeLessThan(0.25);
			expect(Math.abs(medium[channel]! - high[channel]!) / high[channel]!).toBeLessThan(0.03);
		}
	});

	it('builds a deterministic, frame-oriented sky map that samples its own texels', () => {
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 128, height: 64 });
		const source = sourceAt(30);
		const options = { width: 32, height: 16, viewSteps: 32, transmittanceTable: table };
		const first = buildSkyRadianceMap(EARTH_ATMOSPHERE, observer, frame, [source], options);
		const second = buildSkyRadianceMap(EARTH_ATMOSPHERE, observer, frame, [source], options);
		expect(first.data).toEqual(second.data);
		expect(first.profileKey).toBe(atmosphereProfileKey(EARTH_ATMOSPHERE));
		const x = 10;
		const y = 6;
		const azimuth = ((x + 0.5) / first.width) * 360;
		const elevation = -90 + ((y + 0.5) / first.height) * 180;
		const direction = [
			Math.cos((elevation * Math.PI) / 180) * Math.sin((azimuth * Math.PI) / 180),
			Math.sin((elevation * Math.PI) / 180),
			-Math.cos((elevation * Math.PI) / 180) * Math.cos((azimuth * Math.PI) / 180)
		] as const;
		const sampled = sampleSkyRadiance(first, direction);
		const direct = discFreeRadiance(EARTH_ATMOSPHERE, observer, direction, [source], {
			viewSteps: 32,
			transmittanceTable: table
		});
		for (let channel = 0; channel < 3; channel += 1) {
			expect(
				Math.abs(sampled[channel]! - direct[channel]!) / Math.max(direct[channel]!, 1e-9)
			).toBeLessThan(1e-4);
		}
		expect(sampleSkyRadiance(first, [0, 2, 0])).toEqual(sampleSkyRadiance(first, [0, 1, 0]));
	});

	it('rejects malformed directions, budgets and table identities', () => {
		const source = sourceAt(30);
		expect(() => discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 0, 0], [source])).toThrow(
			Error
		);
		expect(() =>
			discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
				viewSteps: 0
			})
		).toThrow(RangeError);
		expect(() =>
			discFreeRadiance(EARTH_ATMOSPHERE, observer, [0, 1, 0], [source], {
				skyGain: -1
			})
		).toThrow(RangeError);
		const table = buildTransmittanceTable(EARTH_ATMOSPHERE, { width: 8, height: 4 });
		const other = { ...EARTH_ATMOSPHERE, rayleighScaleHeightMeters: 9_000 };
		expect(() =>
			discFreeRadiance(other, observer, [0, 1, 0], [source], {
				transmittanceTable: table
			})
		).toThrow(Error);
	});
});

