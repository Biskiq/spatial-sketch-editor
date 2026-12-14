/**
 * E3 exhaustive temporal qualification.
 *
 * The oracle samples every integer second and asks the forward question with
 * the same LF4 solar direction and authored receiver geometry, but never uses
 * the search tree. The search must discover exactly the same seconds for a
 * narrow branch, a near-zenith branch and a civil-date boundary at polar noon
 * and midnight; a multi-month seasonal pair is checked around each branch.
 */
import { describe, expect, it } from 'vitest';
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import { horizontalDirection, siteFrame } from '$lib/render/atmosphere';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { topocentricSun } from '$lib/render/environment/ephemeris';
import {
	inverseSunlight,
	retainSunlightCandidate,
	type InverseSunlightResult,
} from '$lib/render/observatory/inverse-sunlight';
import { angularDistance } from '$lib/render/observatory/search';
import { projectApertureBeam, type Receiver } from '$lib/render/observatory/receiver';

const DEGREES = 180 / Math.PI;
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vec3): Vec3 => {
	const length = Math.hypot(...a);
	return [a[0] / length, a[1] / length, a[2] / length];
};

function perpendicular(target: Vec3): [Vec3, Vec3] {
	const side = cross(target, [0, 1, 0]);
	const u = normalize(Math.hypot(...side) > 1e-6 ? side : [1, 0, 0]);
	return [u, normalize(cross(target, u))];
}

function targetAt(sky: SceneGeographicSky, utcSeconds: number): Vec3 {
	const sun = topocentricSun(sky.site, utcSeconds);
	return horizontalDirection(
		sun.azimuthDegrees,
		sun.geometricAltitudeDegrees,
		siteFrame(sky.site.northBearing),
	);
}

function receiverAt(target: Vec3): Receiver {
	const [u, v] = perpendicular(target);
	return {
		kind: 'plane',
		plane: {
			point: [0, 0, 0],
			normal: target,
			u,
			v,
			halfWidth: 2,
			halfHeight: 2,
		},
	};
}

function requestFor(
	sky: SceneGeographicSky,
	target: Vec3,
	tolerance: number,
	date: string,
) {
	return {
		sky,
		calendar: { kind: 'date' as const, date },
		aperture: { id: 'opening', point: [target[0] * 5, target[1] * 5, target[2] * 5] as Vec3 },
		receiver: receiverAt(target),
		receiverPoint: [0, 0, 0] as Vec3,
		angularToleranceDegrees: tolerance,
	};
}

/** Independent forward oracle: one second at a time, no search tree. */
function geometricOracle(
	sky: SceneGeographicSky,
	target: Vec3,
	toleranceDegrees: number,
	startUtc: number,
	endUtc: number,
): number[] {
	const frame = siteFrame(sky.site.northBearing);
	const receiver = receiverAt(target);
	const aperture: Vec3 = [target[0] * 5, target[1] * 5, target[2] * 5];
	const found: number[] = [];
	for (let utc = Math.ceil(startUtc); utc <= Math.floor(endUtc); utc++) {
		const sun = topocentricSun(sky.site, utc);
		if (!(sun.geometricAltitudeDegrees > 0)) continue;
		const direction = horizontalDirection(
			sun.azimuthDegrees,
			sun.geometricAltitudeDegrees,
			frame,
		);
		if (angularDistance(direction, target) * DEGREES > toleranceDegrees) continue;
		const projection = projectApertureBeam(receiver, aperture, direction, [0, 0, 0]);
		if (projection.status !== 'hit') continue;
		found.push(utc);
	}
	return found;
}

function visibleSeconds(result: InverseSunlightResult): number[] {
	const seconds: number[] = [];
	for (const candidate of result.candidates) {
		if (candidate.visibleFromUtc === null || candidate.visibleToUtc === null) continue;
		for (let utc = candidate.visibleFromUtc; utc <= candidate.visibleToUtc; utc++) seconds.push(utc);
	}
	return seconds;
}

function expectSameSeconds(actual: number[], oracle: number[], tolerance = 1) {
	const sorted = [...new Set(actual)].sort((a, b) => a - b);
	const reference = [...new Set(oracle)].sort((a, b) => a - b);
	expect(sorted.length).toBeGreaterThan(0);
	expect(reference.length).toBeGreaterThan(0);
	for (const utc of reference) {
		expect(sorted.some((second) => Math.abs(second - utc) <= tolerance)).toBe(true);
	}
	for (const utc of sorted) {
		expect(reference.some((second) => Math.abs(second - utc) <= tolerance)).toBe(true);
	}
}

const EQUATOR = geographicSkyFrom({
	site: { latitude: 0, longitude: 0, elevation: 0, northBearing: 0 },
	instant: { utcSeconds: Date.UTC(2026, 2, 20, 18) / 1000, offsetMinutes: 0 },
});

function toronto(): SceneGeographicSky {
	return geographicSkyFrom({
		site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
		instant: { utcSeconds: Date.UTC(2026, 4, 20, 14) / 1000, offsetMinutes: -240 },
	});
}

function svalbard(): SceneGeographicSky {
	return geographicSkyFrom({
		site: { latitude: 78.2232, longitude: 15.6267, elevation: 10, northBearing: 0 },
		instant: { utcSeconds: Date.UTC(2026, 5, 21, 12) / 1000, offsetMinutes: 60 },
	});
}

describe('E3 exhaustive temporal qualification', () => {
	it('finds every second of a narrow branch that a 600 s grid would skip', () => {
		const sky = EQUATOR;
		const target = targetAt(sky, Date.UTC(2026, 2, 20, 17, 7, 23) / 1000);
		const tolerance = 0.005;
		const result = inverseSunlight(requestFor(sky, target, tolerance, '2026-03-20'));
		expect(['certified', 'approximate']).toContain(result.status);
		expect(result.temporalComplete).toBe(true);
		expect(result.searchCost.unresolvedSeconds).toBe(0);
		const oracle = geometricOracle(
			sky,
			target,
			tolerance,
			result.domain!.startUtc,
			result.domain!.endUtc,
		);
		expect(oracle.length).toBeGreaterThan(0);
		expect(oracle.length).toBeLessThan(15);
		expectSameSeconds(visibleSeconds(result), oracle);
		const best = result.candidates[0]!;
		expect(best.certificate.angularErrorDegrees).toBeLessThanOrEqual(tolerance);
		expect(best.certificate.metric.missMeters).toBeLessThanOrEqual(
			best.certificate.metric.limitMeters,
		);
	});

	it('finds a near-zenith branch at the equator', () => {
		const target: Vec3 = [0, 1, 0];
		const tolerance = 0.1;
		const result = inverseSunlight(requestFor(EQUATOR, target, tolerance, '2026-03-20'));
		expect(['certified', 'approximate']).toContain(result.status);
		expect(result.temporalComplete).toBe(true);
		const oracle = geometricOracle(
			EQUATOR,
			target,
			tolerance,
			result.domain!.startUtc,
			result.domain!.endUtc,
		);
		expectSameSeconds(visibleSeconds(result), oracle);
		expect(result.candidates[0]!.certificate.altitudeDegrees).toBeGreaterThan(89);
	});

	it('finds the flat minimum at a solstice transit', () => {
		const sky = toronto();
		// Local noon on the June solstice: declination is turning, so the target
		// error stays near zero across a wide interval.
		const target = targetAt(sky, Date.UTC(2026, 5, 21, 16) / 1000);
		const tolerance = 0.01;
		const result = inverseSunlight(requestFor(sky, target, tolerance, '2026-06-21'));
		expect(result.temporalComplete).toBe(true);
		expect(['certified', 'approximate']).toContain(result.status);
		expect(result.branches).toHaveLength(1);
		const oracle = geometricOracle(
			sky,
			target,
			tolerance,
			result.domain!.startUtc,
			result.domain!.endUtc,
		);
		expectSameSeconds(visibleSeconds(result), oracle);
	}, 120_000);

	it('finds the two same-declination seasonal dates and verifies both by oracle', () => {
		const sky = toronto();
		const target = targetAt(sky, Date.UTC(2026, 4, 20, 14) / 1000);
		const tolerance = 0.1;
		const result = inverseSunlight({
			...requestFor(sky, target, tolerance, '2026-05-01'),
			calendar: { kind: 'interval', startDate: '2026-05-01', endDate: '2026-08-31' },
		});
		expect(result.temporalComplete).toBe(true);
		expect(result.candidates.length).toBeGreaterThanOrEqual(2);
		// Deterministic branch ranking: lower best error first, then earlier start.
		expect(result.branches.map((branch) => branch.rank)).toEqual(
			result.branches.map((_, index) => index),
		);
		for (let index = 1; index < result.branches.length; index++) {
			const before = result.branches[index - 1]!;
			const after = result.branches[index]!;
			expect(
				before.bestErrorDegrees < after.bestErrorDegrees ||
					(before.bestErrorDegrees === after.bestErrorDegrees &&
						before.startUtc <= after.startUtc),
			).toBe(true);
		}
		for (const candidate of result.candidates) {
			expect(result.branches[candidate.branchRank]?.branchKey).toBe(candidate.branchKey);
		}

		// Retain the current branch during a gesture even when another branch
		// ranks first; switch only after the branch disappears.
		const previous = result.candidates.at(-1)!;
		const kept = retainSunlightCandidate(previous, result);
		expect(kept.retained).toBe(true);
		expect(kept.candidate?.branchKey).toBe(previous.branchKey);
		const otherDay = inverseSunlight(requestFor(sky, target, tolerance, '2026-05-20'));
		const switched = retainSunlightCandidate(previous, otherDay);
		expect(switched.retained).toBe(false);
		expect(switched.switched).toBe(true);
		expect(switched.candidate).not.toBeNull();
		const dates = new Set(result.candidates.map((candidate) => candidate.civilDate));
		const seasons = new Set(result.candidates.map((candidate) => candidate.season));
		expect(dates.size).toBeGreaterThanOrEqual(2);
		expect(seasons.size).toBeGreaterThanOrEqual(2);
		for (const candidate of result.candidates) {
			const oracle = geometricOracle(
				sky,
				target,
				tolerance,
				candidate.utcSeconds - 86_400,
				candidate.utcSeconds + 86_400,
			);
			expect(oracle).toContain(candidate.utcSeconds);
		}
	});

	it('keeps a polar-summer civil-date boundary and a polar-winter negative separate', () => {
		const sky = svalbard();
		const target = targetAt(sky, Date.UTC(2026, 5, 20, 23, 30) / 1000);
		const summer = inverseSunlight(requestFor(sky, target, 0.1, '2026-06-21'));
		expect(['certified', 'approximate']).toContain(summer.status);
		expect(summer.temporalComplete).toBe(true);
		for (const candidate of summer.candidates) expect(candidate.civilDate).toBe('2026-06-21');
		const oracle = geometricOracle(
			sky,
			target,
			0.1,
			summer.domain!.startUtc,
			summer.domain!.endUtc,
		);
		expectSameSeconds(visibleSeconds(summer), oracle);

		const next = inverseSunlight(requestFor(sky, target, 0.1, '2026-06-22'));
		expect(['certified', 'approximate']).toContain(next.status);
		for (const candidate of next.candidates) expect(candidate.civilDate).toBe('2026-06-22');

		const winter = inverseSunlight(requestFor(sky, target, 0.1, '2026-12-21'));
		expect(winter.status).toBe('unreachable');
		expect(winter.temporalComplete).toBe(true);
		expect(winter.branches).toEqual([]);
		const winterOracle = geometricOracle(
			sky,
			target,
			0.1,
			winter.domain!.startUtc,
			winter.domain!.endUtc,
		);
		expect(winterOracle).toEqual([]);
	});
});
