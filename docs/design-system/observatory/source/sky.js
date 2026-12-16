// Only LF evaluates a body. All other samples below are display lookups.
import { geographicSkyFrom } from "@portfolio/project-model/units";
import {
	topocentricEphemeris,
	topocentricSun,
	ephemerisFrame,
} from "$lib/render/environment/ephemeris";
import { resolveGeographicBodies } from "$lib/render/geographic-environment";
import { horizontalDirection, rec709Luminance } from "$lib/render/atmosphere";
export const sites = [
	["Toronto", "Canada", 43.65, -79.38, 76, -240],
	["Tromsø", "Norway", 69.65, 18.96, 10, 120],
	["Kyoto", "Japan", 35.01, 135.77, 50, 540],
	["Quito", "Ecuador", -0.18, -78.47, 2850, -300],
	["Cape Town", "South Africa", -33.92, 18.42, 25, 120],
	["Sydney", "Australia", -33.87, 151.21, 58, 600],
	["London", "United Kingdom", 51.51, -0.13, 22, 60],
];
export const kinds = ["Clear", "Scattered", "Overcast", "Rain"];
export const weather = (i) =>
	i === 0
		? undefined
		: {
				base: 1200,
				top: 2400,
				coverage: [0, 0.36, 1, 1][i],
				opticalDepth: [0, 0.64, 6, 14][i],
				seed: 7,
				originX: 0,
				originZ: 0,
				phaseX: 0,
				phaseZ: 0,
				precipitation: i === 3 ? 0.72 : 0,
			};
export const condition = (s) =>
	!s.clouds ? 0 : s.clouds.precipitation ? 3 : s.clouds.coverage === 1 ? 2 : 1;
export const recipe = (s) =>
	[0, 1, 2, 3].find(
		(i) => JSON.stringify(s.clouds) === JSON.stringify(weather(i)),
	);
export const weatherLabel = (s) =>
	kinds[condition(s)] + (recipe(s) === undefined ? " · Tuned" : "");
export const siteAt = (i) => {
	const [, , latitude, longitude, elevation] = sites[i];
	return { latitude, longitude, elevation, northBearing: 0 };
};
export const siteName = (s) =>
	sites.find(
		(a) => a[2] === s.site.latitude && a[3] === s.site.longitude,
	)?.[0] || "Custom site";
export const pad = (n) => String(n).padStart(2, "0"),
	clock = (m) => pad(Math.floor(m / 60)) + ":" + pad(m % 60);
export const offset = (m) => "UTC" + (m < 0 ? "−" : "+") + clock(Math.abs(m));
export const clamp = (x, l = 0, h = 1) => Math.max(l, Math.min(h, x));
export const day = 86400;
export const jan = (y) => Date.UTC(y, 0, 1) / 1000;
export function local(s) {
	const { utcSeconds, offsetMinutes } = s.instant,
		t = utcSeconds + 60 * offsetMinutes,
		d = new Date(t * 1000),
		y = d.getUTCFullYear(),
		base = Math.floor(t / day) * day;
	return {
		d,
		y,
		t,
		base,
		date: d.toISOString().slice(0, 10),
		minute: Math.floor((t - base) / 60),
		seconds: t % 60,
		index: (base - jan(y)) / day,
		days: (jan(y + 1) - jan(y)) / day,
	};
}
export const make = (s, change) => geographicSkyFrom({ ...s, ...change });
export const initial = () =>
	geographicSkyFrom({
		site: siteAt(0),
		instant: {
			utcSeconds: Date.parse("2026-09-19T16:40:00-04:00") / 1000,
			offsetMinutes: -240,
		},
		clouds: weather(1),
	});
export function at(s, t, offsetMinutes = s.instant.offsetMinutes) {
	return make(s, {
		instant: {
			utcSeconds:
				clamp(Math.round(t), jan(1901), jan(2100) - 1) - offsetMinutes * 60,
			offsetMinutes,
		},
	});
}
export const vector = (s, a, h) =>
	horizontalDirection(a, h, ephemerisFrame(s.site));
export function point(s, a, h) {
	return custom(s, "sunDirection", vector(s, a, h));
}
const cached = new Map();
function memo(k, f) {
	if (!cached.has(k)) {
		if (cached.size >= 35) cached.delete(cached.keys().next().value);
		cached.set(k, f());
	}
	const v = cached.get(k);
	cached.delete(k);
	cached.set(k, v);
	return v;
}
export const sample = (s, m) =>
	topocentricEphemeris(
		s.site,
		local(s).base - 60 * s.instant.offsetMinutes + m * 60,
	);
export function paths(s) {
	const l = local(s),
		k = JSON.stringify([s.site, s.instant.offsetMinutes]);
	return memo(k + l.base, () => {
		const pair = { sun: [], moon: [] },
			frame = ephemerisFrame(s.site);
		for (let minute = 0; minute <= 1440; minute += 10) {
			const e = sample(s, minute);
			for (const b of ["sun", "moon"]) {
				const { azimuthDegrees: a, geometricAltitudeDegrees: h } = e[b].state;
				pair[b].push({ minute, a, h, v: horizontalDirection(a, h, frame) });
			}
		}
		return pair;
	});
}
// Day length is a rough visual comparison, sampled every half hour, twice per month.
export function year(s) {
	const l = local(s);
	return memo(
		"year" + JSON.stringify([s.site, l.y, s.instant.offsetMinutes]),
		() =>
			Array.from({ length: 25 }, (_, i) => {
				let n = 0;
				for (let j = 0; j < 48; j++)
					if (
						topocentricSun(
							s.site,
							jan(l.y) +
								Math.round((l.days * i) / 24) * day -
								s.instant.offsetMinutes * 60 +
								1800 * j +
								900,
						).geometricAltitudeDegrees >= 0
					)
						n++;
				return n / 48;
			}),
	);
}
export function read(s) {
	const time = local(s),
		{ sun, moon, frame } = resolveGeographicBodies(s),
		a = sun.altitudeDegrees;
	const waxing =
		topocentricEphemeris(s.site, s.instant.utcSeconds + 3600).moon
			.illuminatedFraction >= moon.illuminatedFraction;
	const f = moon.illuminatedFraction,
		phase =
			f > 0.987
				? "Full moon"
				: f < 0.013
					? "New moon"
					: Math.abs(f - 0.5) < 0.04
						? waxing
							? "First quarter"
							: "Last quarter"
						: (waxing ? "Waxing " : "Waning ") +
							(f > 0.5 ? "gibbous" : "crescent");
	const desc =
		a > 10
			? "Daylight"
			: a >= 0
				? "Low sun"
				: a >= -6
					? "Civil twilight"
					: a >= -12
						? "Nautical twilight"
						: a >= -18
							? "Deep twilight"
							: moon.altitudeDegrees > 0 &&
									rec709Luminance(moon.directNormalIlluminance) > 0.001
								? "Moonlight"
								: "Night";
	return {
		s,
		time,
		sun,
		moon,
		frame,
		f,
		waxing,
		phase,
		desc,
		art: !!s.artistic?.sunDirection,
		custom: !!s.artistic,
		paths: paths(s),
		year: year(s),
		weather: condition(s),
		sunLux: rec709Luminance(sun.directNormalIlluminance),
		moonLux: rec709Luminance(moon.directNormalIlluminance),
	};
}

export function custom(s, key, value) {
	const pins = { ...s.artistic };
	if (value === null) delete pins[key];
	else pins[key] = value;
	return make(s, { artistic: Object.keys(pins).length ? pins : undefined });
}
export function relocate(s, site, minutes) {
	const moved = ["latitude", "longitude", "elevation"].some(
		(k) => s.site[k] !== site[k],
	);
	const localSeconds = moved ? local(s).t : s.instant.utcSeconds + 60 * minutes;
	if (localSeconds < jan(1901) || localSeconds >= jan(2100)) return null;
	return at(make(s, { site }), localSeconds, minutes);
}
export function parseOffset(value) {
	const m = /^([+−-])(\d{2}):([0-5]\d)$/.exec(value.trim());
	if (!m) return null;
	const v = (m[1] === "+" ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3]));
	return v >= -720 && v <= 840 ? v : null;
}
