import { describe, expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import {
	GEOGRAPHIC_DIAL_CENTER,
	GEOGRAPHIC_DIAL_RADIUS,
	buildGeographicDial,
	nearestGeographicDialInstant,
	projectSkyDirection,
} from '$lib/authoring/look/geographic-dial';

const TORONTO = {
	latitude: 43.6532,
	longitude: -79.3832,
	elevation: 76,
	northBearing: 0,
} as const;

const TROMSO = {
	latitude: 69.6492,
	longitude: 18.9553,
	elevation: 10,
	northBearing: 0,
} as const;

function skyAt(site: typeof TORONTO | typeof TROMSO, utcSeconds: number, offsetMinutes: number) {
	return geographicSkyFrom({
		site,
		instant: { utcSeconds, offsetMinutes },
		atmosphere: { haze: 0.15 },
	});
}

describe('annual-band geographic dial', () => {
	it('projects the horizon and zenith into the zenith-centred disk', () => {
		expect(projectSkyDirection(0, 0)).toEqual({
			x: GEOGRAPHIC_DIAL_CENTER,
			y: GEOGRAPHIC_DIAL_CENTER - GEOGRAPHIC_DIAL_RADIUS,
		});
		expect(projectSkyDirection(90, 0).x).toBeCloseTo(
			GEOGRAPHIC_DIAL_CENTER + GEOGRAPHIC_DIAL_RADIUS,
			10,
		);
		const south = projectSkyDirection(180, 0);
		expect(south.x).toBeCloseTo(GEOGRAPHIC_DIAL_CENTER, 10);
		expect(south.y).toBeCloseTo(GEOGRAPHIC_DIAL_CENTER + GEOGRAPHIC_DIAL_RADIUS, 10);
		expect(projectSkyDirection(135, 90)).toEqual({
			x: GEOGRAPHIC_DIAL_CENTER,
			y: GEOGRAPHIC_DIAL_CENTER,
		});
	});

	it('carries the actual current-day path and the annual envelope', () => {
		const source = skyAt(TORONTO, Date.UTC(2025, 5, 21, 16) / 1000, -240);
		const model = buildGeographicDial(source);
		expect(model.daily).not.toBeNull();
		expect(model.daily?.samples.length).toBeGreaterThan(150);
		expect(model.annual.length).toBeGreaterThan(20);
		expect(model.annual.some((path) => path.samples.some((sample) =>
			sample.altitudeDegrees > 60))).toBe(true);
		expect(model.current?.altitudeDegrees).toBeGreaterThan(60);
		expect(model.annualCoverage).toBeGreaterThan(0.39);
	});

	it('keeps a time drag on the accepted date and refines the minute', () => {
		const source = skyAt(TORONTO, Date.UTC(2025, 5, 21, 16) / 1000, -240);
		const model = buildGeographicDial(source);
		const target = model.daily?.samples[Math.floor((model.daily?.samples.length ?? 0) / 2)];
		expect(target).toBeDefined();
		const instant = nearestGeographicDialInstant(
			model,
			{ x: target!.x, y: target!.y },
			'time',
			-240,
		);
		expect(instant).not.toBeNull();
		expect(instant?.date).toEqual(model.localDate);
		expect(Math.abs((instant?.localMinute ?? 0) - target!.localMinute)).toBeLessThanOrEqual(1);
		expect(instant?.distance).toBeLessThan(0.5);
	});

	it('selects a reachable seasonal date from the annual band', () => {
		const source = skyAt(TORONTO, Date.UTC(2025, 5, 21, 16) / 1000, -240);
		const model = buildGeographicDial(source);
		const winter = model.annual.find((path) => path.dayOffset > 330 && path.samples.length > 0);
		expect(winter).toBeDefined();
		const target = winter!.samples[Math.floor(winter!.samples.length / 2)];
		const instant = nearestGeographicDialInstant(model, { x: target.x, y: target.y }, 'date', -240);
		expect(instant).not.toBeNull();
		expect(instant?.date.month).toBe(12);
		expect(instant?.mode).toBe('date');
		expect(instant?.distance).toBeLessThan(3);
	});

	it('does not leave the current path for a nearby annual sample', () => {
		const source = skyAt(TORONTO, Date.UTC(2025, 5, 21, 16) / 1000, -240);
		const model = buildGeographicDial(source);
		const target = model.daily!.samples[Math.floor(model.daily!.samples.length * 0.6)];
		const instant = nearestGeographicDialInstant(model, { x: target.x, y: target.y }, 'date', -240);
		expect(instant?.date).toEqual(model.localDate);
		expect(instant?.mode).toBe('time');
	});

	it('does not invent a polar-night sunrise', () => {
		const source = skyAt(TROMSO, Date.UTC(2025, 11, 21, 11) / 1000, 60);
		const model = buildGeographicDial(source);
		expect(model.daily).toBeNull();
		expect(model.current).toBeNull();
		expect(model.annual.length).toBeGreaterThan(0);
		expect(nearestGeographicDialInstant(model, { x: 110, y: 110 }, 'time', 60)).toBeNull();
		const summer = model.annual.reduce((best, path) =>
			path.samples.length > best.samples.length ? path : best);
		const target = summer.samples[Math.floor(summer.samples.length / 2)];
		const instant = nearestGeographicDialInstant(model, target, 'date', 60);
		expect(instant).not.toBeNull();
		expect(instant?.date.month).toBeGreaterThanOrEqual(5);
		expect(instant?.date.month).toBeLessThanOrEqual(8);
	});
});
