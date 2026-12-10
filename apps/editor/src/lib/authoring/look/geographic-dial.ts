/**
 * #361 annual-band dial for a geographic sky.
 *
 * The dial is a zenith-centred sky projection: north is up, east is right and
 * the geometric horizon is the outer ring. The panel renders the annual envelope
 * of every reachable solar direction, the accepted day's actual path, and the
 * accepted instant. Authoring never invents a solar direction:
 *
 * - the current day's path is sampled at five-minute local-clock steps;
 * - the annual band is sampled from the current local year every fourteen days;
 * - a date drag commits to the nearest sampled date/time and then refines it
 *   against the topocentric ephemeris;
 * - polar night or midnight sun simply produces no path, never a synthetic
 *   sunrise.
 *
 * Only the Sun is sampled here. Twilight scattering and the Moon retain their
 * existing accepted-source boundaries.
 */
import {
	geographicSkyFrom,
	type SceneGeographicSite,
	type SceneGeographicSky,
} from '@portfolio/project-model/units';
import { topocentricSun } from '$lib/render/environment/ephemeris';

export const GEOGRAPHIC_DIAL_RADIUS = 92;
export const GEOGRAPHIC_DIAL_CENTER = 110;
export const GEOGRAPHIC_DIAL_SIZE = 220;
export const GEOGRAPHIC_ANNUAL_COVERAGE = 0.3978;

const HORIZON_ALTITUDE = -0.833;
const DAILY_STEP_MINUTES = 5;
const ANNUAL_STEP_DAYS = 14;
const ANNUAL_STEP_MINUTES = 15;
const DATE_PATH_BIAS = 10;
const ANNUAL_CACHE_LIMIT = 6;
const DAILY_CACHE_LIMIT = 8;

export type LocalDate = {
	readonly year: number;
	readonly month: number;
	readonly day: number;
};

export type SunSample = {
	readonly utcSeconds: number;
	readonly localMinute: number;
	readonly x: number;
	readonly y: number;
	readonly azimuthDegrees: number;
	readonly altitudeDegrees: number;
};

export type DialPath = {
	readonly date: LocalDate;
	readonly dayOffset: number;
	/** Lit portions, split where the path crosses the horizon. */
	readonly segments: readonly (readonly SunSample[])[];
	readonly samples: readonly SunSample[];
};

export type GeographicDialModel = {
	readonly site: SceneGeographicSite;
	readonly localDate: LocalDate;
	readonly current: SunSample | null;
	readonly daily: DialPath | null;
	readonly annual: readonly DialPath[];
	readonly annualCoverage: number;
};

export type DialDragMode = 'time' | 'date';

export type DialInstant = {
	readonly utcSeconds: number;
	readonly distance: number;
	readonly date: LocalDate;
	readonly localMinute: number;
	readonly mode: DialDragMode;
};

type ProjectedPoint = { readonly x: number; readonly y: number };

const annualCache = new Map<string, readonly DialPath[]>();
const dailyCache = new Map<string, DialPath | null>();

function localDateOf(source: SceneGeographicSky): LocalDate {
	const shifted = new Date((source.instant.utcSeconds + source.instant.offsetMinutes * 60) * 1000);
	return {
		year: shifted.getUTCFullYear(),
		month: shifted.getUTCMonth() + 1,
		day: shifted.getUTCDate(),
	};
}

function localMinuteOf(source: SceneGeographicSky): number {
	const shifted = new Date((source.instant.utcSeconds + source.instant.offsetMinutes * 60) * 1000);
	return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

function localMidnightUtc(date: LocalDate, offsetMinutes: number): number {
	return Date.UTC(date.year, date.month - 1, date.day) / 1000 - offsetMinutes * 60;
}

function dateForDayOffset(year: number, dayOffset: number): LocalDate {
	const date = new Date(Date.UTC(year, 0, 1 + dayOffset));
	return {
		year: date.getUTCFullYear(),
		month: date.getUTCMonth() + 1,
		day: date.getUTCDate(),
	};
}

function siteKey(site: SceneGeographicSite): string {
	return `${site.latitude}:${site.longitude}:${site.elevation}:${site.northBearing}`;
}

function dateKey(date: LocalDate): string {
	return `${date.year}-${date.month}-${date.day}`;
}

function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number): T {
	cache.set(key, value);
	if (cache.size > limit) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	return value;
}

export function geographicDialKey(source: SceneGeographicSky): string {
	return `${siteKey(source.site)}|${localDateOf(source).year}|${source.instant.offsetMinutes}`;
}

function sampleSun(
	site: SceneGeographicSite,
	utcSeconds: number,
	localMinute: number,
): SunSample | null {
	const state = topocentricSun(site, Math.round(utcSeconds));
	if (state.geometricAltitudeDegrees < HORIZON_ALTITUDE) return null;
	const point = projectSkyDirection(state.azimuthDegrees, state.geometricAltitudeDegrees);
	return {
		utcSeconds: Math.round(utcSeconds),
		localMinute,
		x: point.x,
		y: point.y,
		azimuthDegrees: state.azimuthDegrees,
		altitudeDegrees: state.geometricAltitudeDegrees,
	};
}

function pathsOf(
	site: SceneGeographicSite,
	date: LocalDate,
	dayOffset: number,
	offsetMinutes: number,
	stepMinutes: number,
): DialPath | null {
	const midnight = localMidnightUtc(date, offsetMinutes);
	const samples: SunSample[] = [];
	let segment: SunSample[] = [];
	const segments: SunSample[][] = [];
	for (let minute = 0; minute < 24 * 60; minute += stepMinutes) {
		const sample = sampleSun(site, midnight + minute * 60, minute);
		if (sample === null) {
			if (segment.length > 1) segments.push(segment);
			segment = [];
			continue;
		}
		samples.push(sample);
		segment.push(sample);
	}
	if (segment.length > 1) segments.push(segment);
	if (samples.length === 0) return null;
	return { date, dayOffset, segments, samples };
}

function annualBand(source: SceneGeographicSky): readonly DialPath[] {
	const key = geographicDialKey(source);
	const cached = annualCache.get(key);
	if (cached !== undefined) return cached;
	const date = localDateOf(source);
	const paths: DialPath[] = [];
	for (let dayOffset = 0; dayOffset < 365; dayOffset += ANNUAL_STEP_DAYS) {
		const path = pathsOf(
			source.site,
			dateForDayOffset(date.year, dayOffset),
			dayOffset,
			source.instant.offsetMinutes,
			ANNUAL_STEP_MINUTES,
		);
		if (path !== null) paths.push(path);
	}
	return remember(annualCache, key, paths, ANNUAL_CACHE_LIMIT);
}

function dailyPath(source: SceneGeographicSky): DialPath | null {
	const date = localDateOf(source);
	const key = `${siteKey(source.site)}|${dateKey(date)}|${source.instant.offsetMinutes}`;
	if (dailyCache.has(key)) return dailyCache.get(key) ?? null;
	const path = pathsOf(source.site, date, 0, source.instant.offsetMinutes, DAILY_STEP_MINUTES);
	remember(dailyCache, key, path, DAILY_CACHE_LIMIT);
	return path;
}

/** Zenith-centred projection. North is up; east is right. */
export function projectSkyDirection(
	azimuthDegrees: number,
	altitudeDegrees: number,
): ProjectedPoint {
	const azimuth = (azimuthDegrees * Math.PI) / 180;
	const altitude = (altitudeDegrees * Math.PI) / 180;
	const horizontal = Math.cos(altitude);
	return {
		x: GEOGRAPHIC_DIAL_CENTER + Math.sin(azimuth) * horizontal * GEOGRAPHIC_DIAL_RADIUS,
		y: GEOGRAPHIC_DIAL_CENTER - Math.cos(azimuth) * horizontal * GEOGRAPHIC_DIAL_RADIUS,
	};
}

/** The annual band by site and local year is cached; current and daily values follow the source. */
export function buildGeographicDial(source: SceneGeographicSky): GeographicDialModel {
	const annual = annualBand(source);
	const date = localDateOf(source);
	const currentState = topocentricSun(source.site, source.instant.utcSeconds);
	const current =
		currentState.geometricAltitudeDegrees < HORIZON_ALTITUDE
			? null
			: {
					utcSeconds: source.instant.utcSeconds,
					localMinute: localMinuteOf(source),
					...projectSkyDirection(
						currentState.azimuthDegrees,
						currentState.geometricAltitudeDegrees,
					),
					azimuthDegrees: currentState.azimuthDegrees,
					altitudeDegrees: currentState.geometricAltitudeDegrees,
				};
	return {
		site: source.site,
		localDate: date,
		current,
		daily: dailyPath(source),
		annual,
		annualCoverage: GEOGRAPHIC_ANNUAL_COVERAGE,
	};
}

function distanceTo(point: ProjectedPoint, sample: SunSample): number {
	return Math.hypot(point.x - sample.x, point.y - sample.y);
}

function nearestSample(
	point: ProjectedPoint,
	samples: readonly SunSample[],
): { readonly sample: SunSample; readonly distance: number } | null {
	let best: SunSample | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const sample of samples) {
		const distance = distanceTo(point, sample);
		if (distance < bestDistance) {
			best = sample;
			bestDistance = distance;
		}
	}
	return best === null ? null : { sample: best, distance: bestDistance };
}

function sourceAt(
	site: SceneGeographicSite,
	date: LocalDate,
	localMinute: number,
	offsetMinutes: number,
): SceneGeographicSky {
	const midnight = localMidnightUtc(date, offsetMinutes);
	return geographicSkyFrom({
		site,
		instant: {
			utcSeconds: Math.round(midnight + localMinute * 60),
			offsetMinutes,
		},
		atmosphere: { haze: 0.15 },
	});
}

function refineTime(
	site: SceneGeographicSite,
	date: LocalDate,
	offsetMinutes: number,
	startMinute: number,
	point: ProjectedPoint,
	spanMinutes: number,
): { readonly utcSeconds: number; readonly localMinute: number; readonly distance: number } | null {
	const start = Math.max(0, Math.round(startMinute) - spanMinutes);
	const end = Math.min(24 * 60, Math.round(startMinute) + spanMinutes);
	let best: { utcSeconds: number; localMinute: number; distance: number } | null = null;
	for (let minute = start; minute <= end; minute += 1) {
		const source = sourceAt(site, date, minute, offsetMinutes);
		const sample = sampleSun(source.site, source.instant.utcSeconds, minute);
		if (sample === null) continue;
		const distance = distanceTo(point, sample);
		if (best === null || distance < best.distance) {
			best = { utcSeconds: source.instant.utcSeconds, localMinute: minute, distance };
		}
	}
	return best;
}

function refineDate(
	source: SceneGeographicSky,
	point: ProjectedPoint,
	startDayOffset: number,
	startMinute: number,
): DialInstant | null {
	const date = localDateOf(source);
	let best: DialInstant | null = null;
	for (let offset = startDayOffset - 7; offset <= startDayOffset + 7; offset += 1) {
		const candidateDate = dateForDayOffset(date.year, offset);
		const candidate = sourceAt(
			source.site,
			candidateDate,
			startMinute,
			source.instant.offsetMinutes,
		);
		const sample = sampleSun(candidate.site, candidate.instant.utcSeconds, startMinute);
		if (sample === null) continue;
		const distance = distanceTo(point, sample);
		if (best === null || distance < best.distance) {
			best = {
				utcSeconds: candidate.instant.utcSeconds,
				distance,
				date: candidateDate,
				localMinute: startMinute,
				mode: 'date',
			};
		}
	}
	if (best === null) return null;
	const refined = refineTime(
		source.site,
		best.date,
		source.instant.offsetMinutes,
		startMinute,
		point,
		30,
	);
	if (refined === null) return best;
	return {
		utcSeconds: refined.utcSeconds,
		distance: refined.distance,
		date: best.date,
		localMinute: refined.localMinute,
		mode: 'date',
	};
}

/**
 * Resolve a dial press/drag to one reachable solar instant.
 *
 * Time mode stays on the accepted local date. Date mode replaces the day but
 * keeps the current day's already-reachable path within a small hysteresis
 * band, so a drag near noon does not snap to a solstice. If no annual sample is
 * nearer than the current path, the current date remains the answer.
 */
export function nearestGeographicDialInstant(
	model: GeographicDialModel,
	point: ProjectedPoint,
	mode: DialDragMode,
	offsetMinutes: number,
): DialInstant | null {
	const daily = model.daily === null ? null : nearestSample(point, model.daily.samples);
	if (mode === 'time') {
		if (daily === null || model.daily === null) return null;
		const refined = refineTime(
			model.site,
			model.localDate,
			offsetMinutes,
			daily.sample.localMinute,
			point,
			30,
		);
		return refined === null
			? null
			: {
					utcSeconds: refined.utcSeconds,
					distance: refined.distance,
					date: model.localDate,
					localMinute: refined.localMinute,
					mode: 'time',
				};
	}

	let annualBest: { sample: SunSample; distance: number } | null = null;
	for (const path of model.annual) {
		const nearest = nearestSample(point, path.samples);
		if (nearest === null) continue;
		if (annualBest === null || nearest.distance < annualBest.distance) annualBest = nearest;
	}
	if (annualBest === null) {
		if (daily === null || model.daily === null) return null;
		return nearestGeographicDialInstant(model, point, 'time', offsetMinutes);
	}
	if (daily !== null && daily.distance <= annualBest.distance + DATE_PATH_BIAS) {
		return nearestGeographicDialInstant(model, point, 'time', offsetMinutes);
	}
	const annualPath = model.annual.find((path) => path.samples.includes(annualBest.sample));
	return refineDate(
		geographicSkyFrom({
			site: model.site,
			instant: {
				utcSeconds: annualBest.sample.utcSeconds,
				offsetMinutes,
			},
			atmosphere: { haze: 0.15 },
		}),
		point,
		annualPath?.dayOffset ?? 0,
		annualBest.sample.localMinute,
	);
}

export function formatLocalDate(date: LocalDate): string {
	return new Intl.DateTimeFormat(undefined, {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC',
	}).format(new Date(Date.UTC(date.year, date.month - 1, date.day)));
}

export function formatLocalMinute(minute: number): string {
	const wrapped = ((Math.round(minute) % (24 * 60)) + 24 * 60) % (24 * 60);
	const hours = Math.floor(wrapped / 60);
	const minutes = wrapped % 60;
	return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}
