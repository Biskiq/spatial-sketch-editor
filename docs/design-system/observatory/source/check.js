import * as S from "./sky";
import { validateSceneGeographicSky } from "@portfolio/project-model/units/validate";
import { resolveGeographicBodies } from "$lib/render/geographic-environment";
import { dial, compass, yearBar, directions } from "./marks";
let n = 0;
function ok(flag, label) {
	if (!flag) throw new Error(label);
	n++;
}
const start = S.initial();
const at = (date, s = start) => S.at(s, Date.parse(date + "Z") / 1000);
const same = (x, y) => Math.hypot(...x.map((v, i) => v - y[i])) < 1e-9;
for (const [date, desc, phase] of [
	["09-19T16:40", "Daylight", "Waxing gibbous"],
	["09-19T19:38", "Civil twilight", "Waxing gibbous"],
	["09-26T23:00", "Moonlight", "Full moon"],
	["09-11T23:00", "Night", "New moon"],
	["06-21T19:00", null, "First quarter"],
]) {
	const r = S.read(at("2026-" + date));
	ok(!desc || r.desc === desc, date + " lighting");
	ok(r.phase === phase, date + " phase");
}
const sol = (i, month) =>
	S.read(
		at("2026-" + month + "-21T12:00", S.make(start, { site: S.siteAt(i) })),
	);
ok(
	sol(1, "06").paths.sun.every((v) => v.h > 0),
	"polar day",
);
ok(
	sol(1, "12").paths.sun.every((v) => v.h < 0),
	"polar night",
);
ok(
	sol(0, "06").sun.altitudeDegrees > sol(0, "12").sun.altitudeDegrees,
	"northern summer",
);
ok(
	sol(5, "06").sun.altitudeDegrees < sol(5, "12").sun.altitudeDegrees,
	"southern summer",
);
for (let i = 0; i < S.sites.length; i++) {
	const base = S.at(
		S.make(start, { site: { ...S.siteAt(i), northBearing: 32 } }),
		S.local(start).t,
		S.sites[i][5],
	);
	const ref = resolveGeographicBodies(base);
	for (let j = 0; j < 4; j++) {
		const s = S.make(base, { clouds: S.weather(j) });
		ok(validateSceneGeographicSky(s).success, "LF source");
		const r = S.read(s);
		ok(r.time.minute === 1000, "local clock");
		for (const b of ["sun", "moon"]) {
			ok(same(r[b].direction, ref[b].direction), "weather invariance");
			ok(
				same(r[b].direction, r.paths[b].find((v) => v.minute === 1000).v),
				"path equals direct geometric vector",
			);
		}
		const pinned = S.point(s, 58, 27);
		ok(validateSceneGeographicSky(pinned).success, "pin source");
		const later = S.at(pinned, r.time.t + 24000);
		ok(
			same(
				resolveGeographicBodies(later).sun.direction,
				pinned.artistic.sunDirection,
			),
			"pin held through time",
		);
		ok(
			!same(resolveGeographicBodies(later).moon.direction, r.moon.direction),
			"moon moves",
		);
		ok(
			same(
				resolveGeographicBodies(S.make(pinned, { artistic: undefined })).sun
					.direction,
				r.sun.direction,
			),
			"unpin",
		);
		const marks =
			dial(r) +
			compass(r, { at: (v) => [v[0], v[1]], x: 0, y: 0 }) +
			yearBar(r) +
			directions(r);
		ok(!/NaN|undefined|Infinity/.test(marks), "finite marks");
	}
}
for (const date of [
	"2024-02-29T09:45",
	"1901-01-01T00:00",
	"2099-12-31T23:59",
]) {
	const t = S.read(at(date)).time;
	ok(t.date + "T" + S.clock(t.minute) === date, "calendar round trip");
}
ok(
	S.read(S.make(start, { clouds: S.weather(0) })).sunLux >
		S.read(S.make(start, { clouds: S.weather(2) })).sunLux,
	"cloud shadow",
);
console.log(n + " checks passed");
