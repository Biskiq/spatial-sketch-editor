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
	const startUtc = civilDayStartUtc(days[0]!, offset);
	const endUtc = civilDayStartUtc(nextCivilDate(days[days.length - 1]!), offset) - 1;
	if (endUtc < SCENE_GEOGRAPHIC_UTC_MIN || startUtc > SCENE_GEOGRAPHIC_UTC_MAX)
		return 'calendar-outside-admitted-utc-range';
	return {
		startUtc: clamp(startUtc, SCENE_GEOGRAPHIC_UTC_MIN, SCENE_GEOGRAPHIC_UTC_MAX),
		endUtc: clamp(endUtc, SCENE_GEOGRAPHIC_UTC_MIN, SCENE_GEOGRAPHIC_UTC_MAX),
		days,
	};
}
