/**
 * E3 inverse sunlight query, without V1 geometry: temporal discovery, target
 * construction, provisional results and the one-patch acceptance policy.
 * The V1/G1 witnesses live in the qualification suite.
 */
import { describe, expect, it } from 'vitest';
import {
	clearArtisticSunlight,
	inverseSunlight,
	proposeArtisticSunlight,
	sunlightAcceptance,
	type SunlightAcceptanceContext,
	type SunlightCandidate,
} from '$lib/render/observatory/inverse-sunlight';
import { certifySunlightAt } from '$lib/render/observatory/certify';
import { horizontalDirection, siteFrame } from '$lib/render/atmosphere';
import { topocentricSun } from '$lib/render/environment/ephemeris';
import {
	geographicSkyFrom,
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_UTC_MIN,
	type SceneGeographicSky,
} from '@portfolio/project-model/units';
import type { Vec3 } from '$lib/render/atmosphere/types';

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const OFFSET = -240;
const DAY = Date.UTC(2026, 5, 21, 0) / 1000;
const frame = siteFrame(SITE.northBearing);

function skyFor(date: string): SceneGeographicSky {
	const [year, month, day] = date.split('-').map(Number);
	return geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds: Date.UTC(year!, month! - 1, day!, 14) / 1000, offsetMinutes: OFFSET },
	});
}

function sunAt(utcSeconds: number): Vec3 {
	const state = topocentricSun(SITE, utcSeconds);
	return horizontalDirection(state.azimuthDegrees, state.geometricAltitudeDegrees, frame);
}

const P: Vec3 = [0, 0, 0];
const NORMAL: Vec3 = [0, 1, 0];
const REVISION = { projectId: 'e3-test', revisionId: 'revision-1' } as const;
const BINDING = { revision: REVISION, sourceContentId: 'content-1' } as const;
const CURRENT: SunlightAcceptanceContext = {
	revision: REVISION,
	sourceContentId: 'content-1',
	apertureKey: 'window:unqualified',
	opticalEpoch: null,
};
const targetInstant = DAY + 14 * 3600;
const target = sunAt(targetInstant);
const A: Vec3 = [20 * target[0], 20 * target[1], 20 * target[2]];

const receiver = {
	kind: 'plane' as const,
	plane: {
		point: P,
		normal: NORMAL,
		u: [1, 0, 0] as Vec3,
		v: [0, 0, 1] as Vec3,
		halfWidth: 50,
		halfHeight: 50,
	},
};

function natural(date: string, overrides: Record<string, unknown> = {}) {
	return inverseSunlight({
		sky: skyFor(date),
		calendar: { kind: 'date', date },
		aperture: { id: 'window', point: A },
		binding: BINDING,
		receiver,
		receiverPoint: P,
		angularToleranceDegrees: 0.02,
		...overrides,
	});
}

describe('E3 natural query', () => {
	it('finds the authored day and keeps a provisional result distinct from certification', () => {
		const result = natural('2026-06-21');
		expect(result.status).toBe('approximate');
		expect(result.reason).toBe('no-qualified-visibility-model');
		expect(result.temporalComplete).toBe(true);
		expect(result.opticalComplete).toBe(true);
		expect(result.budgetExhausted).toBe(false);
		expect(result.opticalResolved).toBe(true);
		expect(result.unresolved).toEqual([]);
		expect(result.branches).toHaveLength(1);
		expect(result.candidates.length).toBe(1);
		const candidate = result.candidates[0]!;
		expect(Math.abs(candidate.utcSeconds - targetInstant)).toBeLessThanOrEqual(2);
		expect(candidate.certificate.angularErrorDegrees).toBeLessThanOrEqual(0.02);
		expect(candidate.certificate.metric.missMeters).toBeLessThan(1e-6);
		expect(candidate.certificate.status).toBe('approximate');
		expect(candidate.certificate.causes).toContain('no-visibility-model');
		expect(candidate.localTime.slice(0, 5)).toBe('10:00');
		expect(candidate.visibleFromUtc).toBeLessThanOrEqual(candidate.utcSeconds);
		expect(candidate.visibleToUtc).toBeGreaterThanOrEqual(candidate.utcSeconds);
		expect(result.visibilityCost.rays).toBe(0);
	});

	it('keeps angular out-of-tolerance separate from a missed receiver', () => {
		const sun = sunAt(targetInstant);
		// The projected hit is a few millimetres from the authored point, inside
		// the projected-disc tolerance, but the centre is outside the angular
		// tolerance. It must not be reported as a metric receiver miss.
		const raw = [sun[0] + 0.0001, sun[1], sun[2]] as Vec3;
		const rawLength = Math.hypot(...raw);
		const offset: Vec3 = [raw[0] / rawLength, raw[1] / rawLength, raw[2] / rawLength];
		const certificate = certifySunlightAt({
			sky: skyFor('2026-06-21'),
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
			target: offset,
			utcSeconds: targetInstant,
			angularToleranceDegrees: 0.001,
			metricToleranceMeters: 0.01,
			clearFraction: 0.5,
			discSamples: 64,
		});
		expect(certificate.projection.status).toBe('hit');
		expect(certificate.metric.missMeters).toBeLessThanOrEqual(certificate.metric.limitMeters);
		expect(certificate.metric.passed).toBe(true);
		expect(certificate.angularErrorDegrees).toBeGreaterThan(0.001);
		expect(certificate.status).toBe('out-of-tolerance');
	});

	it('reports the two same-declination seasonal branches in a multi-month interval', () => {
		// 2026-05-20 and 2026-07-23 are symmetric about the June solstice, so the
		// same declination returns in the other season at the matching hour angle.
		const spring = sunAt(Date.UTC(2026, 4, 20, 14) / 1000);
		const springAperture: Vec3 = [20 * spring[0], 20 * spring[1], 20 * spring[2]];
		const result = inverseSunlight({
			sky: skyFor('2026-05-20'),
			calendar: { kind: 'interval', startDate: '2026-05-01', endDate: '2026-08-31' },
			aperture: { id: 'window', point: springAperture },
			receiver,
			receiverPoint: P,
			// The second same-declination date is 0.071° from the fixed direction:
			// the equation of time shifts the solar hour angle by a few minutes.
			angularToleranceDegrees: 0.1,
		});
		expect(result.temporalComplete).toBe(true);
		expect(result.opticalComplete).toBe(true);
		expect(result.candidates.length).toBeGreaterThanOrEqual(2);
		const dates = new Set(result.candidates.map((candidate) => candidate.civilDate));
		expect(dates.size).toBeGreaterThanOrEqual(2);
		const seasons = new Set(result.candidates.map((candidate) => candidate.season));
		expect(seasons.size).toBeGreaterThanOrEqual(2);
		expect(result.alternates.length).toBe(result.candidates.length - 1);
	});

	it('reports an exhausted node budget as indeterminate, never unreachable', () => {
		const bounded = natural('2026-06-21', { maxNodes: 1 });
		expect(bounded.temporalComplete).toBe(false);
		expect(bounded.opticalComplete).toBe(true);
		expect(bounded.searchCost.exhausted).toBe(true);
		expect(bounded.searchCost.unresolvedSeconds).toBeGreaterThan(0);
		expect(bounded.status).toBe('indeterminate');
		expect(bounded.reason).toBe('bounded-search-unresolved');
	});

	it('keeps temporal completion separate from an exhausted optical budget', () => {
		const bounded = natural('2026-06-21', { maxCertifications: 1 });
		expect(bounded.temporalComplete).toBe(true);
		expect(bounded.opticalComplete).toBe(false);
		expect(bounded.budgetExhausted).toBe(true);
		expect(bounded.visibilityCost.seconds).toBe(1);
	});

	it('refuses a target below the horizon and a backwards receiver side', () => {
		const low = inverseSunlight({
			sky: skyFor('2026-01-15'),
			calendar: { kind: 'date', date: '2026-01-15' },
			aperture: { id: 'window', point: [0, -2, 0] },
			// A downward-facing receiver makes the target backward-legal but
			// naturally unreachable: the Sun never illuminates that side here.
			receiver: { ...receiver, plane: { ...receiver.plane, normal: [0, -1, 0] } },
			receiverPoint: P,
		});
		expect(low.status).toBe('unreachable');
		expect(low.reason).toBe('target-below-horizon');
		const backwards = inverseSunlight({
			sky: skyFor('2026-06-21'),
			aperture: { id: 'window', point: A },
			receiver: { ...receiver, plane: { ...receiver.plane, normal: [0, -1, 0] } },
			receiverPoint: P,
		});
		expect(backwards.status).toBe('invalid');
		expect(backwards.reason).toBe('backwards-target');
	});

	it('bounds a single query to one year and refuses an empty or reversed interval', () => {
		const tooLong = inverseSunlight({
			sky: skyFor('2026-06-21'),
			calendar: { kind: 'interval', startDate: '2025-01-01', endDate: '2026-06-21' },
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
		});
		expect(tooLong.status).toBe('invalid');
		expect(tooLong.reason).toBe('calendar-interval-exceeds-one-year');
		const reversed = inverseSunlight({
			sky: skyFor('2026-06-21'),
			calendar: { kind: 'interval', startDate: '2026-06-22', endDate: '2026-06-21' },
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
		});
		expect(reversed.reason).toBe('calendar-interval-reversed');
		const badRate = natural('2026-06-21', { angularRateDegreesPerSecond: 0 });
		expect(badRate.status).toBe('invalid');
		expect(badRate.reason).toBe('angular-rate-bound-out-of-range');
		const unsafeRate = natural('2026-06-21', { angularRateDegreesPerSecond: 0.004 });
		expect(unsafeRate.status).toBe('invalid');
		expect(unsafeRate.reason).toBe('angular-rate-bound-unsafe');
		const zeroFraction = natural('2026-06-21', { clearFraction: 0 });
		expect(zeroFraction.status).toBe('invalid');
		expect(zeroFraction.reason).toBe('clear-fraction-out-of-range');
	});

	it('reports only civil days it can search at the admitted UTC boundary', () => {
		// East of UTC, local 1899-12-31 starts before the first admitted instant.
		// The report must not name a day the search never enters.
		const boundarySky = geographicSkyFrom({
			site: SITE,
			instant: { utcSeconds: SCENE_GEOGRAPHIC_UTC_MIN + 6 * 3600, offsetMinutes: 240 },
		});
		const result = inverseSunlight({
			sky: boundarySky,
			calendar: { kind: 'interval', startDate: '1899-12-31', endDate: '1900-01-01' },
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
		});
		expect(result.domain?.startUtc).toBe(SCENE_GEOGRAPHIC_UTC_MIN);
		expect(result.domain?.civilStart).toBe('1900-01-01');
		expect(result.domain?.civilEnd).toBe('1900-01-01');

		// West of UTC, local 2101-01-01 starts after the last admitted instant.
		const upperSky = geographicSkyFrom({
			site: SITE,
			instant: { utcSeconds: SCENE_GEOGRAPHIC_UTC_MAX - 6 * 3600, offsetMinutes: -720 },
		});
		const upper = inverseSunlight({
			sky: upperSky,
			calendar: { kind: 'interval', startDate: '2100-12-31', endDate: '2101-01-01' },
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
		});
		expect(upper.domain?.endUtc).toBe(SCENE_GEOGRAPHIC_UTC_MAX);
		expect(upper.domain?.civilStart).toBe('2100-12-31');
		expect(upper.domain?.civilEnd).toBe('2100-12-31');
	});

	it('keeps environment locks and a fixed civil date explicit', () => {
		const locked = inverseSunlight({
			sky: skyFor('2026-06-21'),
			calendar: { kind: 'interval', startDate: '2026-05-01', endDate: '2026-08-31' },
			locks: { civilDate: true },
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
		});
		expect(locked.candidates.every((candidate) => candidate.civilDate === '2026-06-21')).toBe(true);
		const environment = inverseSunlight({
			sky: skyFor('2026-06-21'),
			locks: { environment: false },
			aperture: { id: 'window', point: A },
			binding: BINDING,
			receiver,
			receiverPoint: P,
		});
		expect(environment.reason).toBe('environment-locked');
	});
});

describe('E3 acceptance policy', () => {
	const sky = skyFor('2026-06-21');
	const result = natural('2026-06-21');
	const candidate = result.candidates[0]!;

	it('writes one UTC second for Natural and refuses an uncertified proposal by default', () => {
		const accepted = sunlightAcceptance(sky, candidate, { current: () => CURRENT });
		expect(accepted.kind).toBe('refused');
		if (accepted.kind === 'refused') expect(accepted.reason).toBe('candidate-not-certified');
		const approximate = sunlightAcceptance(sky, candidate, {
			allowApproximate: true,
			current: () => CURRENT,
		});
		expect(approximate.kind).toBe('accepted');
		if (approximate.kind === 'accepted') {
			expect(approximate.patch).toEqual({ instant: { utcSeconds: candidate.utcSeconds } });
			expect(approximate.fields).toEqual(['environment.sky.instant.utcSeconds']);
		}
	});

	it('refuses a civil-date lock that the chosen instant would break', () => {
		const other = {
			...candidate,
			utcSeconds: candidate.utcSeconds + 86_400,
			civilDate: '2026-06-22',
		};
		expect(
			sunlightAcceptance(sky, other, { allowApproximate: true, current: () => CURRENT }).kind,
		).toBe('accepted');
		const moved = sunlightAcceptance(sky, other, {
			allowApproximate: true,
			locks: { civilDate: true },
			current: () => CURRENT,
		});
		expect(moved.kind).toBe('refused');
		if (moved.kind === 'refused') expect(moved.reason).toBe('civil-date-locked');
	});

	it('refuses an occluded candidate even when approximation is allowed', () => {
		const occluded: SunlightCandidate = {
			...candidate,
			certificate: { ...candidate.certificate, status: 'occluded' },
		};
		const accepted = sunlightAcceptance(sky, occluded, {
			allowApproximate: true,
			current: () => CURRENT,
		});
		expect(accepted).toEqual({ kind: 'refused', reason: 'candidate-not-visible' });
	});

	it('reads dependency identities through the live provider at acceptance time', () => {
		let current = CURRENT;
		const accepted = sunlightAcceptance(sky, candidate, {
			allowApproximate: true,
			current: () => current,
		});
		expect(accepted.kind).toBe('accepted');
		current = { ...CURRENT, apertureKey: 'window:another-opening' };
		const refused = sunlightAcceptance(sky, candidate, {
			allowApproximate: true,
			current: () => current,
		});
		expect(refused).toEqual({ kind: 'refused', reason: 'stale-aperture' });
	});

	it('refuses an unbound proposal and a caller that omits current dependencies', () => {
		const unbound = { ...candidate, source: null };
		expect(sunlightAcceptance(sky, unbound, { current: () => CURRENT })).toEqual({
			kind: 'refused',
			reason: 'candidate-unbound',
		});
		expect(sunlightAcceptance(sky, candidate)).toEqual({
			kind: 'refused',
			reason: 'current-dependencies-required',
		});
	});

	it('refuses a proposal whose revision, Sky, opening or optical scene moved', () => {
		const context = (patch: Partial<SunlightAcceptanceContext>): SunlightAcceptanceContext => ({
			...CURRENT,
			...patch,
		});
		const cases: SunlightAcceptanceContext[] = [
			context({ revision: { projectId: 'e3-test', revisionId: 'revision-2' } }),
			context({ sourceContentId: 'content-2' }),
			context({ apertureKey: 'window:other-opening' }),
			context({
				opticalEpoch: { project: 'p', source: 2, assets: 0, acceptance: 1 },
			}),
		];
		const expected = [
			'stale-source-revision',
			'stale-source-content',
			'stale-aperture',
			'stale-optical-scene',
		];
		for (const [index, current] of cases.entries()) {
			const refused = sunlightAcceptance(sky, candidate, {
				allowApproximate: true,
				current: () => current,
			});
			expect(refused).toEqual({ kind: 'refused', reason: expected[index] });
		}
		const movedSky = { ...sky, clouds: { ...sky.clouds, coverage: 0.5 } } as typeof sky;
		const staleSky = sunlightAcceptance(movedSky, candidate, {
			allowApproximate: true,
			current: () => CURRENT,
		});
		expect(staleSky).toEqual({ kind: 'refused', reason: 'stale-sky' });
	});

	it('clears an Artistic pin without changing the authored instant', () => {
		const cleared = clearArtisticSunlight();
		expect(cleared).toEqual({
			kind: 'accepted',
			patch: { artistic: { sunDirection: null } },
			fields: ['environment.artistic.sunDirection'],
		});
	});
});

describe('E3 Artistic prediction', () => {
	it('uses the explicit direction and never the ephemeris when one is pinned', () => {
		const base = skyFor('2026-06-21');
		const pinned: SceneGeographicSky = { ...base, artistic: { sunDirection: target } };
		const result = inverseSunlight({
			sky: pinned,
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
		});
		expect(result.status).toBe('artistic-pin');
		expect(result.candidates).toEqual([]);
		expect(result.pinnedDirection).toEqual(target);
		expect(result.closest?.certificate.angularErrorDegrees).toBeLessThan(1e-9);
		const predicted = proposeArtisticSunlight({
			sky: base,
			aperture: { id: 'window', point: A },
			receiver,
			receiverPoint: P,
		});
		expect(predicted?.kind).toBe('artistic');
		expect(predicted?.certificate.quality).toBe('artistic');
		expect(predicted?.certificate.status).toBe('approximate');
	});
});
