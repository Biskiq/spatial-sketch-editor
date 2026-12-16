import * as S from "./sky";
import { validateSceneGeographicSky } from "@portfolio/project-model/units/validate";
import { resolveGeographicBodies } from "$lib/render/geographic-environment";
import { dial, compass, yearBar } from "./marks";
import { collection, snapshot, equal, matches, placeName } from "./collection";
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
			yearBar(r);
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

function refused(fn, label) {
	let caught = false;
	try {
		fn();
	} catch {
		caught = true;
	}
	ok(caught, label);
}
const library = collection();
const original = library.presets[0];
ok(equal(start, original.sky), "initial preset is unedited");
for (const it of library.presets)
	ok(equal(it.sky, snapshot(it.sky)), it.name + " validates and round trips");
const gain = S.custom(start, "sunGain", 0.65);
ok(
	S.read(gain).custom && !S.read(gain).art,
	"strength alone leaves the Sun on its path",
);
const both = S.point(gain, 70, 28);
ok(both.artistic.sunGain === 0.65, "direction keeps strength");
ok(
	equal(S.custom(both, "sunDirection", null), gain),
	"release direction independently",
);
const direction = S.custom(both, "sunGain", null);
ok(equal(direction, S.point(start, 70, 28)), "release strength independently");
ok(
	equal(S.custom(direction, "sunDirection", null), start),
	"last release returns to Natural",
);
ok(S.read(both).paths === S.read(start).paths, "natural reference retained");
const mine = library.save(both, "  Garden ");
const copy = library.save(mine.sky, "Garden copy");
ok(
	mine.name === "Garden" &&
		mine.sky !== both &&
		mine.sky.artistic.sunDirection !== both.artistic.sunDirection,
	"detached pin vector",
);
refused(() => library.save(start, "garden"), "duplicate preset name");
refused(
	() => library.change(original.id, "remove"),
	"built-in removal refused",
);
refused(
	() =>
		library.change(mine.id, "update", {
			...start,
			site: { ...start.site, latitude: 120 },
		}),
	"invalid preset refused",
);
ok(equal(mine.sky, both), "invalid update preserves preset");
library.change(mine.id, "update", start);
library.change(mine.id, "rename", "Orchard");
ok(
	mine.name === "Orchard" && equal(mine.sky, start) && equal(copy.sky, both),
	"duplicate isolated from update and rename",
);
const applied = snapshot(copy.sky);
library.change(copy.id, "remove");
ok(
	!library.presets.includes(copy) && equal(applied, both),
	"remove leaves World intact",
);
const tilted = S.make(both, { site: { ...both.site, northBearing: 37 } });
library.remember(tilted, "Hill");
ok(
	!("northBearing" in library.places[0]) &&
		matches(start, library.places[0]) &&
		placeName(start, library.places) === "Hill",
	"pin excludes World north",
);
refused(
	() => library.remember(start, "Hill two"),
	"duplicate location refused",
);
library.forget(library.places[0].id);
ok(placeName(start, library.places) === "Toronto", "unpin leaves site intact");
for (const [input, want] of [
	["+05:45", 345],
	["−03:30", -210],
	["-12:00", -720],
	["+14:00", 840],
	["-12:01", null],
	["+14:01", null],
	["+02:60", null],
	["4", null],
])
	ok(S.parseOffset(input) === want, "offset " + input);
const shifted = S.relocate(start, start.site, 345);
ok(
	shifted.instant.utcSeconds === start.instant.utcSeconds &&
		S.local(shifted).date === "2026-09-20",
	"relabel rolls date at fixed instant",
);
const moved = S.relocate(both, S.siteAt(2), 540);
ok(
	S.local(moved).t === S.local(start).t &&
		equal(S.make(moved, { site: start.site, instant: start.instant }), both),
	"move keeps local time and pins",
);
const edge = at("2099-12-31T23:59");
ok(
	S.relocate(edge, edge.site, 840) === null,
	"offset cannot silently clamp instant",
);
console.log(n + " checks passed");
