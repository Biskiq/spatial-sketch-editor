import { sameSkySource } from "@portfolio/project-model/units";
import { validateSceneGeographicSky } from "@portfolio/project-model/units/validate";
import * as S from "./sky";

const builtins = [
	["Afternoon", 0, "09-19T16:40", 1],
	["Civil twilight", 0, "09-19T19:38", 1],
	["Full moon", 0, "09-26T23:00", 0],
	["New moon", 0, "09-11T23:00", 0],
	["First quarter", 0, "06-21T19:00", 0],
	["Midnight sun", 1, "06-21T00:00", 1],
	["Polar winter", 1, "12-21T12:00", 0],
	["Summer rain", 5, "12-21T14:00", 3],
];
export const equal = sameSkySource;
export function snapshot(s) {
	const result = validateSceneGeographicSky(s);
	if (!result.success)
		throw new Error("This sky cannot be applied. Your World is unchanged.");
	return S.make(result.value, {});
}
export const locationOf = (s) => ({
	latitude: s.site.latitude,
	longitude: s.site.longitude,
	elevation: s.site.elevation,
	minutes: s.instant.offsetMinutes,
});
export const matches = (s, item) =>
	Object.entries(locationOf(s)).every(([key, value]) => value === item[key]);
export const placeName = (s, items) =>
	items.find((item) => matches(s, item))?.name || S.siteName(s);

// A tab-only stand-in for proposed owner Library operations. No project reference.
export function collection() {
	let serial = 0;
	const places = [],
		presets = builtins.map(([name, j, t, c], i) => ({
			id: "b" + i,
			name,
			built: true,
			sky: snapshot(
				S.at(
					S.make(S.initial(), { site: S.siteAt(j), clouds: S.weather(c) }),
					Date.parse("2026-" + t + "Z") / 1000,
					S.sites[j][5],
				),
			),
		}));
	function label(items, name, except) {
		const clean = name.trim().normalize("NFC");
		if (!clean || clean.length > 42)
			throw new Error("Use a name from 1 to 42 characters.");
		if (
			items.some(
				(it) => it !== except && it.name.toLowerCase() === clean.toLowerCase(),
			)
		)
			throw new Error("That name is taken. Choose another.");
		return clean;
	}
	function save(s, name) {
		const item = {
			id: "u" + ++serial,
			name: label(presets, name),
			sky: snapshot(s),
		};
		presets.unshift(item);
		return item;
	}
	function change(id, action, value) {
		const item = presets.find((it) => it.id === id);
		if (!item || item.built) throw new Error("Choose a personal preset.");
		if (action === "rename") item.name = label(presets, value, item);
		else if (action === "update") item.sky = snapshot(value);
		else if (action === "remove") presets.splice(presets.indexOf(item), 1);
		else throw new Error("Unknown preset command.");
	}
	function remember(s, name) {
		if (places.some((it) => matches(s, it)))
			throw new Error("This place is already pinned.");
		places.unshift({
			id: "p" + ++serial,
			name: label(places, name),
			...locationOf(s),
		});
	}
	function forget(id) {
		const i = places.findIndex((it) => it.id === id);
		if (i >= 0) places.splice(i, 1);
	}
	return { presets, places, save, change, remember, forget };
}
