/**
 * E3 civil-domain resolution: fixed day, one date or a bounded interval, with
 * the optional civil-date lock. Local presentation uses only the accepted fixed
 * offset; no device time zone enters the query.
 */
import {
	SCENE_GEOGRAPHIC_UTC_MAX,
	SCENE_GEOGRAPHIC_UTC_MIN,
	type SceneGeographicSky,
} from '@portfolio/project-model/units';
import type { SunlightCalendar, SunlightLocks } from './inverse-sunlight';
import {
	civilDateAt,
	civilDateKey,
	civilDayStartUtc,
	civilDaysBetween,
	nextCivilDate,
	parseCivilDate,
	type CivilDate,
} from './search';

export type SunlightDomain = {
	readonly startUtc: number;
	readonly endUtc: number;
	readonly days: CivilDate[];
};

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function domainOf(
	sky: SceneGeographicSky,
	calendar: SunlightCalendar,
	locks: SunlightLocks,
): SunlightDomain | string {
	const offset = sky.instant.offsetMinutes;
	const base = civilDateAt(sky.instant.utcSeconds, offset);
	let days: CivilDate[];
	if (calendar.kind === 'day') days = [base];
	else if (calendar.kind === 'date') {
		const date = parseCivilDate(calendar.date);
		if (!date) return 'invalid-calendar-date';
		days = [date];
	} else {
		const start = parseCivilDate(calendar.startDate);
		const end = parseCivilDate(calendar.endDate);
		if (!start || !end) return 'invalid-calendar-date';
		if (civilDateKey(start) > civilDateKey(end)) return 'calendar-interval-reversed';
		days = civilDaysBetween(start, end);
		if (days.length > 366) return 'calendar-interval-exceeds-one-year';
	}
	if (locks.civilDate) {
		if (!days.some((day) => civilDateKey(day) === civilDateKey(base)))
			return 'civil-date-locked-outside-interval';
		days = [base];
	}
	const rawStartUtc = civilDayStartUtc(days[0]!, offset);
	const rawEndUtc = civilDayStartUtc(nextCivilDate(days[days.length - 1]!), offset) - 1;
	if (rawEndUtc < SCENE_GEOGRAPHIC_UTC_MIN || rawStartUtc > SCENE_GEOGRAPHIC_UTC_MAX)
		return 'calendar-outside-admitted-utc-range';
	const startUtc = clamp(rawStartUtc, SCENE_GEOGRAPHIC_UTC_MIN, SCENE_GEOGRAPHIC_UTC_MAX);
	const endUtc = clamp(rawEndUtc, SCENE_GEOGRAPHIC_UTC_MIN, SCENE_GEOGRAPHIC_UTC_MAX);
	// A local civil day can start before the admitted UTC instant. Report only
	// the days the clamped query actually intersects, never the unsearched one.
	const searchedDays = days.filter((day) => {
		const dayStart = civilDayStartUtc(day, offset);
		const dayEnd = civilDayStartUtc(nextCivilDate(day), offset) - 1;
		return dayEnd >= startUtc && dayStart <= endUtc;
	});
	return { startUtc, endUtc, days: searchedDays };
}
