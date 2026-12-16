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

import { study, meter } from "./light-study";
import { values, manual, change, northMap, atmosphere } from "./instruments";
import { page } from "./calendar";
for (const i of [0, 1, 2, 3]) {
	const s = snapshot(S.make(start, { clouds: S.weather(i) }));
	ok(S.recipe(s) === i, "weather recipe " + i);
	const tuned = change(
		change(change(change(s, "coverage", 84), "density", 7.3), "rain", 35),
		"haze",
		65,
	);
	const v = values(S.read(tuned), {});
	ok(
		v.coverage === 84 && v.density === 7.3 && v.rain === 35 && v.haze === 65,
		"weather round trip",
	);
	ok(
		!tuned.artistic &&
			S.recipe(tuned) === undefined &&
			validateSceneGeographicSky(tuned).success,
		"tuned Natural",
	);
	ok(
		same(S.read(s).sun.direction, S.read(tuned).sun.direction),
		"tuning keeps the direction",
	);
	ok(
		!/NaN|undefined/.test(
			atmosphere(v) + manual(S.read(s)) + northMap(S.read(tuned)),
		),
		"instrument marks",
	);
}
const turned = change(both, "north", 90);
ok(
	turned.instant.utcSeconds === both.instant.utcSeconds &&
		same(S.read(turned).sun.direction, S.read(both).sun.direction),
	"World pin survives site rotation",
);
ok(
	!same(
		S.read(change(start, "north", 90)).sun.direction,
		S.read(start).sun.direction,
	),
	"north turns Natural",
);
ok(
	page(S.local(at("2024-02-29T09:45"))).includes("29 February 2024"),
	"leap day selectable",
);
async function verifyLight() {
	const base = {
		sky: start,
		yearOnly: true,
		point: [3, 0, 0],
		opening: 1.5,
		shutter: false,
		quick: false,
		revision: 1,
	};
	const west = await study(base);
	const choices = west.summary.items;
	ok(
		west.summary.status === "certified" &&
			choices.filter((c) => !c.manual).length >= 2,
		"E3 seasonal branches",
	);
	const accepted = west.accept(0, start, 1, false);
	ok(
		accepted.kind === "accepted" &&
			accepted.patch.instant.utcSeconds === choices[0].utcSeconds &&
			!accepted.patch.artistic,
		"E3 accepts the exact UTC second",
	);
	const target = S.make(start, {
		instant: { ...start.instant, ...accepted.patch.instant },
	});
	ok(
		S.local(target).seconds === choices[0].utcSeconds % 60 &&
			same(S.read(target).sun.direction, choices[0].direction),
		"instant reads the forward Sun",
	);
	ok(
		west.accept(0, start, 2, false).kind === "refused" &&
			west.accept(0, turned, 1, false).kind === "refused",
		"refuse stale E3 results",
	);
	const blocked = await study({ ...base, shutter: true });
	ok(
		blocked.summary.status === "occluded" && !blocked.summary.items.length,
		"shutter blocks Natural and Custom",
	);
	const approximate = await study({ ...base, quick: true });
	ok(
		approximate.summary.status === "approximate" &&
			approximate.accept(0, start, 1, false).kind === "refused" &&
			approximate.accept(0, start, 1, true).kind === "accepted",
		"unverified opening requires explicit acceptance",
	);
	const miss = await study({ ...base, yearOnly: false });
	ok(
		miss.summary.status === "unreachable" &&
			miss.summary.items.every((c) => c.manual),
		"day cannot reach west point",
	);
	const pin = miss.accept(0, start, 1, false);
	ok(
		pin.kind === "accepted" &&
			pin.patch.artistic.sunDirection &&
			!pin.patch.instant,
		"Custom alternative writes direction only",
	);
	const reading = meter(start);
	ok(
		reading.lux > 0 && reading.ev < 0 && reading.ev >= -40,
		"LF metered baseline",
	);
	console.log(n + " checks passed");
}
verifyLight().catch((e) => {
	console.error(e.message);
	process.exitCode = 1;
});
