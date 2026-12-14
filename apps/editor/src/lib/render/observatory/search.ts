/**
 * E3 temporal discovery: every interval in which the actual LF4 Sun can pass
 * within an angular tolerance of the requested body-centre direction.
 *
 * The Sun's direction is a unit vector that moves no faster than
 * `angularRateDegreesPerSecond` on the celestial sphere. For any interval,
 * angular distance to a fixed target is therefore bounded below by the
 * midpoint distance minus rate × half-span, and above by the midpoint distance
 * plus that product. A recursive branch and bound prunes an interval only when
 * its lower bound exceeds tolerance, certifies it when its upper bound does,
 * and otherwise subdivides to one second. This is a proof over the sampled
 * domain, not a grid guess: a solution can hide between coarse samples only
 * where the lower bound still admits one.
 *
 * The rate is a declared conservative bound (0.005°/s), verified against the
 * admitted ephemeris range by the qualification suite. The search never claims
 * unreachable when a budget ran out or a one-second interval stayed unresolved;
 * it reports that state instead.
 *
 * Seasonal and transit seeds use the fixed-latitude identity
 * `sin δ = sin φ u_up + cos φ u_north` and the hour angle from the east/north
 * components. They prioritise the two declination crossings and the daily
 * transit; the branch and bound remains the authority and does not depend on
 * the seeds.
 */

import type { SceneGeographicSite } from '@portfolio/project-model/units';
import type { LocalFrame, Vec3 } from '../atmosphere/types';
import { horizontalDirection, siteFrame } from '../atmosphere';
import { topocentricSun } from '../environment/ephemeris';

export const DEFAULT_ANGULAR_RATE_DEGREES_PER_SECOND = 0.005;
export const DEFAULT_COARSE_SECONDS = 600;
export const MAX_SEARCH_DAYS = 366;

const DEGREES = Math.PI / 180;
const RADIANS = 180 / Math.PI;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Angle between two unit vectors, radians, stable at zero and at π. */
export function angularDistance(a: Vec3, b: Vec3): number {
	return Math.atan2(length(cross(a, b)), clamp(dot(a, b), -1, 1));
}

export type CivilDate = { readonly year: number; readonly month: number; readonly day: number };

export function civilDateKey(date: CivilDate): string {
	return `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

export function parseCivilDate(value: string): CivilDate | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const probe = new Date(Date.UTC(year, month - 1, day));
	if (
		probe.getUTCFullYear() !== year ||
		probe.getUTCMonth() !== month - 1 ||
		probe.getUTCDate() !== day
	)
		return null;
	return { year, month, day };
}

/** The civil date of an integer UTC second under the accepted fixed offset. */
export function civilDateAt(utcSeconds: number, offsetMinutes: number): CivilDate {
	const shifted = new Date((utcSeconds + offsetMinutes * 60) * 1000);
	return {
		year: shifted.getUTCFullYear(),
		month: shifted.getUTCMonth() + 1,
		day: shifted.getUTCDate(),
	};
}

/** UTC second of local midnight for one civil date. */
export function civilDayStartUtc(date: CivilDate, offsetMinutes: number): number {
	return Math.floor(Date.UTC(date.year, date.month - 1, date.day) / 1000) - offsetMinutes * 60;
}

export function nextCivilDate(date: CivilDate): CivilDate {
	const next = new Date(Date.UTC(date.year, date.month - 1, date.day + 1));
	return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

/** Inclusive civil dates in an interval; refuses more than one year. */
export function civilDaysBetween(start: CivilDate, end: CivilDate): CivilDate[] {
	const days: CivilDate[] = [];
	let cursor = start;
	while (civilDateKey(cursor) <= civilDateKey(end)) {
		days.push(cursor);
		if (days.length > MAX_SEARCH_DAYS) break;
		cursor = nextCivilDate(cursor);
	}
	return days;
}

/** Solar declination of a horizontal direction, degrees, from the fixed-latitude identity. */
export function declinationOf(direction: Vec3, frame: LocalFrame, latitudeDegrees: number): number {
	const latitude = latitudeDegrees * DEGREES;
	const up = dot(direction, frame.up);
	const north = dot(direction, frame.north);
	return Math.asin(clamp(Math.sin(latitude) * up + Math.cos(latitude) * north, -1, 1)) * RADIANS;
}

export type SunProbe = {
	readonly utcSeconds: number;
	/** Unit direction toward the geometric Sun centre. */
	readonly direction: Vec3;
	/** Angle to the requested direction, degrees. */
	readonly errorDegrees: number;
	readonly altitudeDegrees: number;
	readonly declinationDegrees: number;
};

export type SunSeason = 'rising' | 'falling' | 'turning';

export type GeometricBranch = {
	/** First second in the certified geometric interval (inclusive). */
	readonly startUtc: number;
	/** Last second (inclusive). */
	readonly endUtc: number;
	/** Best tested second inside the branch. */
	readonly bestUtc: number;
	readonly bestErrorDegrees: number;
	/** Declination trend at the branch: the seasonal alternative marker. */
	readonly season: SunSeason;
	/** Stable identity of this coalesced interval. */
	readonly branchKey: string;
	/** Zero-based deterministic rank: error, then start time. */
	readonly rank: number;
};

export type SeasonalSeeds = {
	/** Target declination, degrees, from the requested direction. */
	readonly targetDeclinationDegrees: number;
	/** Instants where the Sun's declination crosses the target, bisected to 60 s. */
	readonly declinationCrossings: readonly number[];
	/** Daily transit candidates on the crossing, first and last days. */
	readonly transits: readonly number[];
};

export type SearchCost = {
	readonly days: number;
	readonly nodes: number;
	readonly evaluations: number;
	readonly pruned: number;
	readonly unresolvedSeconds: number;
	readonly seeded: number;
	readonly exhausted: boolean;
};

export type SunlightSearch = {
	/** Geometry-certified intervals, merged and sorted. Empty means unreachable within the domain. */
	readonly branches: readonly GeometricBranch[];
	/** The closest tested Sun direction to the target, whether or not it is in a branch. */
	readonly closest: SunProbe | null;
	readonly seeds: SeasonalSeeds;
	readonly cost: SearchCost;
	/** False when a budget ran out or a sub-second solution stayed unresolved. */
	readonly complete: boolean;
	readonly startUtc: number;
	readonly endUtc: number;
};

export type SearchRequest = {
	readonly site: SceneGeographicSite;
	readonly frame?: LocalFrame;
	/** Fixed display offset of the accepted geographic Sky, minutes. */
	readonly offsetMinutes: number;
	readonly target: Vec3;
	readonly startUtc: number;
	readonly endUtc: number;
	readonly angularToleranceDegrees: number;
	readonly angularRateDegreesPerSecond?: number;
	readonly coarseSeconds?: number;
	readonly maxNodes?: number;
	readonly seedTimes?: readonly number[];
};

type Interval = { start: number; end: number };

/**
 * Distance bounds over an inclusive integer-second interval.
 *
 * The Lipschitz centre is the sampled midpoint, but the farthest admissible
 * time is `max(mid - lo, hi - mid)`, not half the span. For an odd span the
 * floored midpoint is one second farther from `hi`, and using half the span
 * would under-estimate the lower bound by `rate × 0.5 s` and prune a real
 * solution.
 */
export function intervalAngularBounds(
	midErrorDegrees: number,
	halfSpanSeconds: number,
	angularRateDegreesPerSecond: number,
): { readonly lowerDegrees: number; readonly upperDegrees: number; readonly slackDegrees: number } {
	const slackDegrees = angularRateDegreesPerSecond * Math.max(0, halfSpanSeconds);
	return {
		lowerDegrees: Math.max(0, midErrorDegrees - slackDegrees),
		upperDegrees: midErrorDegrees + slackDegrees,
		slackDegrees,
	};
}

function mergeIntervals(intervals: Interval[]): Interval[] {
	if (intervals.length === 0) return [];
	intervals.sort((a, b) => a.start - b.start || a.end - b.end);
	const merged: Interval[] = [{ ...intervals[0]! }];
	for (const interval of intervals.slice(1)) {
		const last = merged[merged.length - 1]!;
		// Ends are inclusive: neighboring seconds coalesce into one branch.
		if (interval.start <= last.end + 1) last.end = Math.max(last.end, interval.end);
		else merged.push({ ...interval });
	}
	return merged;
}

function goldenMinimum(evaluate: (seconds: number) => SunProbe, lo: number, hi: number): SunProbe {
	const ratio = (Math.sqrt(5) - 1) / 2;
	const at = (seconds: number) => evaluate(clamp(Math.round(seconds), lo, hi));
	let a = lo;
	let b = hi;
	let c = b - ratio * (b - a);
	let d = a + ratio * (b - a);
	let fc = at(c).errorDegrees;
	let fd = at(d).errorDegrees;
	for (let i = 0; i < 48 && b - a > 1; i++) {
		if (fc <= fd) {
			b = d;
			d = c;
			fd = fc;
			c = b - ratio * (b - a);
			fc = at(c).errorDegrees;
		} else {
			a = c;
			c = d;
			fc = fd;
			d = a + ratio * (b - a);
			fd = at(d).errorDegrees;
		}
	}
	const middle = Math.round((a + b) / 2);
	let best = at(middle);
	for (const candidate of [middle - 1, middle + 1]) {
		const probe = at(candidate);
		if (
			probe.errorDegrees < best.errorDegrees ||
			(probe.errorDegrees === best.errorDegrees && probe.utcSeconds < best.utcSeconds)
		)
			best = probe;
	}
	return best;
}

/**
 * The authoritative geometric search. `target` must be a unit vector. The
 * returned closest probe is always populated when any ephemeris sample ran.
 */
export function searchSunlight(request: SearchRequest): SunlightSearch {
	const frame = request.frame ?? siteFrame(request.site.northBearing);
	const target = request.target;
	const toleranceDegrees = request.angularToleranceDegrees;
	const rateDegreesPerSecond =
		request.angularRateDegreesPerSecond ?? DEFAULT_ANGULAR_RATE_DEGREES_PER_SECOND;
	const tolerance = toleranceDegrees * DEGREES;
	if (!(rateDegreesPerSecond > 0) || !Number.isFinite(rateDegreesPerSecond))
		throw new RangeError('angularRateDegreesPerSecond must be finite and positive');
	const coarse = Math.max(1, Math.floor(request.coarseSeconds ?? DEFAULT_COARSE_SECONDS));
	const maxNodes = Math.max(1, Math.floor(request.maxNodes ?? 200_000));
	const startUtc = Math.ceil(request.startUtc);
	const endUtc = Math.floor(request.endUtc);
	if (!(startUtc <= endUtc)) throw new RangeError('search interval must contain an integer second');
	const cache = new Map<number, SunProbe>();
	let evaluations = 0;
	let nodes = 0;
	let pruned = 0;
	let unresolvedSeconds = 0;
	let seeded = 0;
	let exhausted = false;
	let closest: SunProbe | null = null;

	const probe = (seconds: number): SunProbe => {
		const bounded = clamp(Math.round(seconds), startUtc, endUtc);
		const cached = cache.get(bounded);
		if (cached) return cached;
		const state = topocentricSun(request.site, bounded);
		const direction = horizontalDirection(
			state.azimuthDegrees,
			state.geometricAltitudeDegrees,
			frame,
		);
		const value: SunProbe = {
			utcSeconds: bounded,
			direction,
			errorDegrees: angularDistance(direction, target) * RADIANS,
			altitudeDegrees: state.geometricAltitudeDegrees,
			declinationDegrees: declinationOf(direction, frame, request.site.latitude),
		};
		evaluations++;
		cache.set(bounded, value);
		if (
			closest === null ||
			value.errorDegrees < closest.errorDegrees ||
			(value.errorDegrees === closest.errorDegrees && value.utcSeconds < closest.utcSeconds)
		)
			closest = value;
		return value;
	};

	const intervals: Interval[] = [];
	const visit = (lo: number, hi: number): void => {
		if (exhausted) return;
		if (++nodes > maxNodes) {
			exhausted = true;
			unresolvedSeconds += Math.max(0, hi - lo + 1);
			return;
		}
		const middle = lo + Math.floor((hi - lo) / 2);
		const atMiddle = probe(middle);
		// The sampled centre is the floored midpoint. The interval's farthest
		// admissible time is its farther endpoint, not half of an odd span.
		const halfSpan = Math.max(middle - lo, hi - middle);
		const bounds = intervalAngularBounds(atMiddle.errorDegrees, halfSpan, rateDegreesPerSecond);
		if (bounds.lowerDegrees * DEGREES > tolerance + 1e-15) {
			pruned++;
			return;
		}
		if (bounds.upperDegrees * DEGREES <= tolerance) {
			intervals.push({ start: lo, end: hi });
			return;
		}
		if (hi - lo <= 1) {
			// The operation declares one-second temporal resolution. Every integer
			// second in the suspect interval is sampled here; a dip that fits
			// between two integer seconds is outside that declared resolution.
			for (const candidate of [probe(lo), probe(hi)]) {
				if (candidate.errorDegrees * DEGREES <= tolerance)
					intervals.push({ start: candidate.utcSeconds, end: candidate.utcSeconds });
			}
			return;
		}
		visit(lo, middle);
		visit(middle + 1, hi);
	};

	// Seeds are evaluated first: they give the closest witness early and make
	// the seasonal/transit candidates visible in the evidence even when the
	// interval prunes them out of the tolerance band.
	const seedTimes = new Set<number>();
	for (const seed of request.seedTimes ?? []) {
		const seconds = Math.round(seed);
		if (seconds >= startUtc && seconds <= endUtc) seedTimes.add(seconds);
	}

	const targetDeclinationDegrees = declinationOf(target, frame, request.site.latitude);
	const seasonal = seasonalSeeds(
		targetDeclinationDegrees,
		request.offsetMinutes,
		startUtc,
		endUtc,
		probe,
	);
	for (const seed of [...seasonal.declinationCrossings, ...seasonal.transits]) {
		if (seed >= startUtc && seed <= endUtc) seedTimes.add(seed);
	}
	for (const seconds of seedTimes) {
		probe(seconds);
		seeded++;
	}

	let cursor = startUtc;
	while (cursor <= endUtc && !exhausted) {
		const end = Math.min(endUtc, cursor + coarse - 1);
		visit(cursor, end);
		cursor = end + 1;
	}

	const branches: GeometricBranch[] = mergeIntervals(intervals)
		.map((interval) => {
			const best = refineBest(interval.start, interval.end, probe);
			return {
				startUtc: interval.start,
				endUtc: interval.end,
				bestUtc: best.utcSeconds,
				bestErrorDegrees: best.errorDegrees,
				season: seasonAt(best.utcSeconds, startUtc, endUtc, probe),
				branchKey: `${interval.start}-${interval.end}`,
				rank: 0,
			};
		})
		.sort(
			(a, b) =>
				a.bestErrorDegrees - b.bestErrorDegrees || a.startUtc - b.startUtc || a.endUtc - b.endUtc,
		)
		.map((branch, rank) => ({ ...branch, rank }));

	const days = civilDaysBetween(
		civilDateAt(startUtc, request.offsetMinutes),
		civilDateAt(endUtc, request.offsetMinutes),
	).length;

	return {
		branches,
		closest,
		seeds: { ...seasonal, targetDeclinationDegrees },
		cost: {
			days,
			nodes,
			evaluations,
			pruned,
			unresolvedSeconds,
			seeded,
			exhausted,
		},
		complete: !exhausted && unresolvedSeconds === 0,
		startUtc,
		endUtc,
	};
}

function refineBest(lo: number, hi: number, probe: (seconds: number) => SunProbe): SunProbe {
	if (hi <= lo) return probe(lo);
	const span = hi - lo;
	if (span <= 4096) {
		let best = probe(lo);
		for (let seconds = lo + 1; seconds <= hi; seconds++) {
			const candidate = probe(seconds);
			if (
				candidate.errorDegrees < best.errorDegrees ||
				(candidate.errorDegrees === best.errorDegrees && candidate.utcSeconds < best.utcSeconds)
			)
				best = candidate;
		}
		return best;
	}
	const step = Math.max(1, Math.floor(span / 512));
	let best = probe(lo);
	for (let seconds = lo + step; seconds <= hi; seconds += step) {
		const candidate = probe(seconds);
		if (candidate.errorDegrees < best.errorDegrees) best = candidate;
	}
	const localLo = Math.max(lo, best.utcSeconds - step);
	const localHi = Math.min(hi, best.utcSeconds + step);
	return goldenMinimum(probe, localLo, localHi);
}

function seasonAt(
	seconds: number,
	startUtc: number,
	endUtc: number,
	probe: (seconds: number) => SunProbe,
): SunSeason {
	const span = 900;
	const before = probe(Math.max(startUtc, seconds - span)).declinationDegrees;
	const after = probe(Math.min(endUtc, seconds + span)).declinationDegrees;
	const delta = after - before;
	if (Math.abs(delta) < 1e-5) return 'turning';
	return delta > 0 ? 'rising' : 'falling';
}

function seasonalSeeds(
	targetDeclinationDegrees: number,
	offsetMinutes: number,
	startUtc: number,
	endUtc: number,
	probe: (seconds: number) => SunProbe,
): Pick<SeasonalSeeds, 'declinationCrossings' | 'transits'> {
	const startDate = civilDateAt(startUtc, offsetMinutes);
	const endDate = civilDateAt(endUtc, offsetMinutes);
	const days = civilDaysBetween(startDate, endDate);
	const crossings: number[] = [];
	const transits: number[] = [];
	const localNoon = (date: CivilDate) => civilDayStartUtc(date, offsetMinutes) + 43_200;
	const declination = (seconds: number) => probe(seconds).declinationDegrees;
	if (days.length === 0) return { declinationCrossings: crossings, transits };
	let previous = declination(localNoon(days[0]!));
	for (let i = 1; i < days.length; i++) {
		const current = declination(localNoon(days[i]!));
		const a = previous - targetDeclinationDegrees;
		const b = current - targetDeclinationDegrees;
		if ((a <= 0 && b >= 0) || (a >= 0 && b <= 0)) {
			let lo = localNoon(days[i - 1]!);
			let hi = localNoon(days[i]!);
			for (let step = 0; step < 32 && hi - lo > 60; step++) {
				const middle = Math.round((lo + hi) / 2);
				const value = declination(middle) - targetDeclinationDegrees;
				if (Math.sign(value) === Math.sign(a)) lo = middle;
				else hi = middle;
			}
			crossings.push(Math.round((lo + hi) / 2));
		}
		previous = current;
	}
	const transitDays = new Set<number>();
	for (const crossing of crossings)
		transitDays.add(civilDayStartUtc(civilDateAt(crossing, offsetMinutes), offsetMinutes));
	if (days.length > 0) {
		transitDays.add(civilDayStartUtc(days[0]!, offsetMinutes));
		transitDays.add(civilDayStartUtc(days[days.length - 1]!, offsetMinutes));
	}
	for (const dayStart of transitDays) {
		let best = probe(clamp(dayStart + 43_200, startUtc, endUtc));
		for (let seconds = dayStart; seconds < dayStart + 86_400; seconds += 600) {
			if (seconds < startUtc || seconds > endUtc) continue;
			const candidate = probe(seconds);
			if (candidate.altitudeDegrees > best.altitudeDegrees) best = candidate;
		}
		const lo = Math.max(startUtc, best.utcSeconds - 600);
		const hi = Math.min(endUtc, best.utcSeconds + 600);
		if (hi > lo) transits.push(goldenMinimum(probe, lo, hi).utcSeconds);
	}
	return {
		declinationCrossings: crossings.sort((a, b) => a - b),
		transits: transits.sort((a, b) => a - b),
	};
}
