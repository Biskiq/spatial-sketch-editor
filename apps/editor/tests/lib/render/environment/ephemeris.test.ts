/**
 * LF4 ephemeris: the pinned library against an independent JPL Horizons fixture.
 *
 * The fixture is airless apparent topocentric azimuth/elevation from DE441
 * observer quantity 4, plus the Moon's illuminated percentage (quantity 10).
 * Comparison is on unit vectors, not azimuth: at the tropical near-zenith case
 * the azimuth changes quickly while the actual direction barely does.
 */
import { describe, expect, it } from 'vitest';
import {
	riseOrSetEvents,
	topocentricEphemeris,
} from '$lib/render/environment/ephemeris';
import { siteFrame, horizontalDirection, type Vec3 } from '$lib/render/atmosphere';
import fixture from '../../../fixtures/lf4/jpl-horizons-topocentric.json';

type Row = {
	azimuthDegrees: number;
	elevationDegrees: number;
	illuminatedPercent: number | null;
};
type Case = {
	readonly id: string;
	readonly utc: string;
	readonly utcSeconds: number;
	readonly site: {
		readonly latitude: number;
		readonly longitude: number;
		readonly elevation: number;
		readonly northBearing: number;
	};
	readonly sun: Row;
	readonly moon: Row;
};

const CASES = fixture.cases as Case[];

function angularSeparationDegrees(a: Vec3, b: Vec3): number {
	const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
	const cross: Vec3 = [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	];
	return Math.atan2(Math.hypot(...cross), dot) * (180 / Math.PI);
}

describe('LF4 topocentric ephemeris', () => {
	it.each(CASES)('$id matches JPL within 0.1° for both bodies', (row) => {
		const frame = siteFrame(row.site.northBearing);
		const ephemeris = topocentricEphemeris(row.site, row.utcSeconds);
		for (const kind of ['sun', 'moon'] as const) {
			const reference = row[kind];
			const expected = horizontalDirection(
				reference.azimuthDegrees,
				reference.elevationDegrees,
				frame,
			);
			const actual = ephemeris[kind].state;
			const direction = horizontalDirection(
				actual.azimuthDegrees,
				actual.geometricAltitudeDegrees,
				frame,
			);
			expect(angularSeparationDegrees(direction, expected)).toBeLessThan(0.1);
			// The library returns degrees for both values, and geometric altitude is
			// never silently replaced by a refracted value.
			expect(Math.abs(actual.geometricAltitudeDegrees - reference.elevationDegrees)).toBeLessThan(0.05);
		}
	});

	it('keeps the near-zenith case a vector comparison, not an azimuth comparison', () => {
		const row = CASES.find((candidate) => candidate.id === 'singapore-near-zenith')!;
		const frame = siteFrame(0);
		const expected = horizontalDirection(
			row.sun.azimuthDegrees,
			row.sun.elevationDegrees,
			frame,
		);
		const actual = topocentricEphemeris(row.site, row.utcSeconds).sun.state;
		const direction = horizontalDirection(
			actual.azimuthDegrees,
			actual.geometricAltitudeDegrees,
			frame,
		);
		expect(row.sun.elevationDegrees).toBeGreaterThan(85);
		expect(angularSeparationDegrees(direction, expected)).toBeLessThan(0.05);
	});

	it('reports the Moon illuminated fraction to within one percentage point', () => {
		// `Illumination` is geocentric; the JPL value is topocentric. The largest
		// residual in this fixture is 0.642 pp at the low-Moon Singapore case.
		for (const row of CASES) {
			if (row.moon.illuminatedPercent === null) continue;
			const moon = topocentricEphemeris(row.site, row.utcSeconds).moon;
			expect(Math.abs(moon.illuminatedFraction * 100 - row.moon.illuminatedPercent)).toBeLessThan(
				1,
			);
		}
	});

	it('distinguishes polar summer (both up) from polar winter (both down)', () => {
		const summer = CASES.find((candidate) => candidate.id === 'tromso-polar-summer')!;
		const winter = CASES.find((candidate) => candidate.id === 'tromso-polar-winter')!;
		const summerReading = topocentricEphemeris(summer.site, summer.utcSeconds);
		const winterReading = topocentricEphemeris(winter.site, winter.utcSeconds);
		expect(summerReading.sun.state.geometricAltitudeDegrees).toBeGreaterThan(0);
		expect(summerReading.moon.state.geometricAltitudeDegrees).toBeGreaterThan(0);
		expect(winterReading.sun.state.geometricAltitudeDegrees).toBeLessThan(0);
		expect(winterReading.moon.state.geometricAltitudeDegrees).toBeLessThan(0);
	});

	it('finds no apparent polar rise or set event for the Sun', () => {
		for (const id of ['tromso-polar-summer', 'tromso-polar-winter']) {
			const row = CASES.find((candidate) => candidate.id === id)!;
			expect(riseOrSetEvents(row.site, row.utcSeconds, 'sun', 2)).toEqual({
				rise: false,
				set: false,
			});
		}
	});

	it('uses one instant for both bodies and refuses out-of-range seconds', () => {
		const row = CASES[0]!;
		const reading = topocentricEphemeris(row.site, row.utcSeconds);
		expect(reading.utcSeconds).toBe(row.utcSeconds);
		expect(() => topocentricEphemeris(row.site, 0.5)).toThrow(/integer/);
		expect(() =>
			topocentricEphemeris(row.site, -2208988801),
		).toThrow(/utcSeconds/);
	});
});
