const aBearing = (s) => Number(s.site.northBearing.toFixed(1));
import * as S from "./sky";
import * as M from "./marks";
import { matches, placeName, equal } from "./collection";
export const safe = (s) =>
	String(s).replace(
		/[&<>"']/g,
		(ch) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				ch
			],
	);
const action = (id, label, cls = "", arg = "") =>
	'<button class="' +
	cls +
	'" data-task="' +
	id +
	'" data-id="' +
	arg +
	'">' +
	label +
	"</button>";
const input = (name) =>
	'<label class="named">Name<input required id="itemName" autocomplete="off" maxlength="42" value="' +
	safe(name) +
	'"></label>';
const help =
	'<small class="memo">Review session · Personal items last until reload.</small>';
const back = () => action("presets", "‹ All presets", "subtle");
const submit = (key, label, id) =>
	action(key, label, "primary", id) +
	'<small role="alert" id="failure"></small>';
const shortDate = (s) =>
	S.local(s).d.toLocaleDateString("en-GB", {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		year: "numeric",
	});
function summary(s) {
	return (
		safe(S.siteName(s)) +
		" · " +
		shortDate(s) +
		" · " +
		S.clock(S.local(s).minute) +
		" · " +
		S.weatherLabel(s) +
		(s.artistic ? " · Custom" : "")
	);
}
const miniature = new WeakMap();
function mark(it) {
	if (!miniature.has(it.sky)) {
		const s = it.sky;
		const r = S.read(s);
		const id = "preset" + it.id;
		miniature.set(
			s,
			'<span class="miniSky"><svg aria-hidden="true" viewBox="-83 -74 166 114" preserveAspectRatio="xMidYMid slice">' +
				M.enamel(r, id) +
				"</svg></span>",
		);
	}
	return miniature.get(it.sky);
}
export function panel(
	name,
	id,
	{ lib, s, ref, dirty, saved, field, p, which, level },
) {
	const { presets, places } = lib;
	const current = presets.find((i) => i.id === ref),
		item = presets.find((i) => i.id === id);
	const edited = current && !equal(s, current.sky);
	const label = (it) => safe(it.name);
	const short = (it) =>
		"<span><b>" +
		label(it) +
		"</b><small>" +
		summary(it.sky) +
		"</small></span>";
	const rows = (built) =>
		presets
			.filter((i) => !!i.built === built)
			.map(
				(i) =>
					'<div class="item">' +
					action("apply", mark(i) + short(i), "load", i.id) +
					action(
						"manage",
						'•••<span class="sr"> Manage ' + label(i) + "</span>",
						"more",
						i.id,
					) +
					"</div>",
			)
			.join("");
	if (name === "presets")
		return [
			"Environments",
			'<div class="subhead">In this World</div><b>' +
				(current
					? label(current) + (edited ? " · Edited" : "")
					: "Current sky") +
				"</b><p>Apply a copy with place, time, north, weather and pins. Edit it freely.</p>" +
				'<div class="pair">' +
				action("saveAs", "Save as new") +
				(edited ? action("reset", "Restore preset", "", current.id) : "") +
				"</div>" +
				(current && !current.built && edited
					? action(
							"update",
							"Update “" + label(current) + "”",
							"primary",
							current.id,
						)
					: "") +
				'<div class="subhead">My presets</div>' +
				(rows(false) || "<small>Save a copy to reuse this sky.</small>") +
				'<div class="subhead">Built in</div>' +
				rows(true) +
				help,
		];
	if (name === "manage")
		return [
			"Preset details",
			back() +
				'<div class="item info">' +
				short(item) +
				"</div>" +
				"<p>" +
				S.offset(item.sky.instant.offsetMinutes) +
				" fixed · Site north " +
				item.sky.site.northBearing +
				"°</p>" +
				action("apply", "Apply to World", "primary", id) +
				action("duplicate", "Duplicate saved version", "", id) +
				(item.built
					? "<p>Built-in presets stay unchanged. Duplicate to keep a personal version.</p>"
					: action("update", "Update from current World", "", id) +
						action("rename", "Rename", "", id) +
						action("remove", "Remove…", "danger", id)) +
				help,
		];
	if (
		name === "saveAs" ||
		name === "duplicate" ||
		name === "rename" ||
		name === "remember"
	) {
		const place = name === "remember",
			snapshot = name === "duplicate" || name === "rename" ? item.sky : s;
		const title = {
			saveAs: "Save as new preset",
			duplicate: "Duplicate preset",
			rename: "Rename preset",
			remember: "Pin location",
		}[name];
		return [
			title,
			(place ? "" : back()) +
				input(
					place
						? S.siteName(s) === "Custom site"
							? ""
							: S.siteName(s)
						: name === "rename"
							? item.name
							: name === "duplicate"
								? item.name.slice(0, 37) + " copy"
								: "",
				) +
				"<p>" +
				(place
					? "The World already uses this location. Pin its coordinates, elevation and fixed offset. Each World keeps its north alignment."
					: summary(snapshot) +
						"<br>" +
						S.offset(snapshot.instant.offsetMinutes) +
						" fixed · Site north " +
						snapshot.site.northBearing +
						"°") +
				"</p>" +
				submit(
					"confirm-" + name,
					{
						saveAs: "Save preset",
						duplicate: "Duplicate",
						rename: "Rename",
						remember: "Pin location",
					}[name],
					id,
				) +
				help,
		];
	}
	if (name === "remove" || name === "update") {
		const removing = name === "remove";
		return [
			removing ? "Remove preset?" : "Update preset?",
			back() +
				'<div class="item info">' +
				short(item) +
				"</div><p>" +
				(removing
					? "Remove this personal copy. Applied Worlds keep their skies."
					: "Replace this version with the current sky.<br><b>" +
						summary(s) +
						"</b>") +
				"</p><p>World Undo won’t reverse library changes.</p>" +
				submit(
					"confirm-" + name,
					removing ? "Remove preset" : "Update preset",
					id,
				) +
				action("manage", "Cancel", "", id),
		];
	}
	if (name === "place") {
		const done = places.find((i) => matches(s, i));
		return [
			"Location",
			'<div class="subhead">Current · ' +
				S.offset(s.instant.offsetMinutes) +
				" fixed</div><b>" +
				safe(placeName(s, places)) +
				"</b><small>" +
				s.site.latitude +
				"°, " +
				s.site.longitude +
				"° · " +
				s.site.elevation +
				" m</small>" +
				'<div class="pair">' +
				(done
					? action("forget", "Unpin location", "", done.id)
					: action("remember", "Pin location")) +
				action("coords", "Coordinates…") +
				"</div>" +
				'<button data-option="north">Turn site north <small>' +
				aBearing(s) +
				"° from −Z  ›</small></button>" +
				"<p>Moving keeps local date and time. Fixed offsets stay the same across seasons. Check daylight saving for your date.</p>" +
				(places.length
					? '<div class="subhead">Pinned places</div>' +
						places
							.map(
								(i) =>
									'<div class="item">' +
									action(
										"visit",
										label(i) + "<small>" + S.offset(i.minutes) + "</small>",
										"load",
										i.id,
									) +
									action("forget", "Unpin", "", i.id) +
									"</div>",
							)
							.join("")
					: "") +
				'<div class="subhead">Starting locations</div>' +
				S.sites
					.map(([city, c, , , , z], i) =>
						action(
							"city",
							city + "<small>" + c + " · " + S.offset(z) + "</small>",
							"",
							i,
						),
					)
					.join("") +
				help,
		];
	}
	if (name === "coords") {
		const a = s.site,
			z = s.instant.offsetMinutes;
		return [
			"Coordinates",
			action("place", "‹ Locations", "subtle") +
				field("Latitude ° N", "lat", a.latitude, -90, 90, "any") +
				field("Longitude ° E", "lon", a.longitude, -180, 179.999999, "any") +
				field("Elevation m", "elev", a.elevation, -400, 8000, "any") +
				field(
					"Site north from −Z °",
					"north",
					a.northBearing,
					0,
					359.999999,
					"any",
				) +
				'<label>Fixed UTC offset<input id="utc" required aria-label="Fixed UTC offset" value="' +
				S.offset(z).slice(3).replace("−", "-") +
				'" placeholder="+05:30" maxlength="6"></label>' +
				"<p>Use ±HH:MM, from −12:00 to +14:00. Changing only the offset relabels the same instant. Moving site keeps the clock.</p>" +
				submit("coordsApply", "Apply coordinates") +
				action("coordsPin", "Apply, then pin…"),
		];
	}
	if (name === "world")
		return [
			"World save · simulation",
			"<b>Juniper Hill" +
				(dirty ? " · Unsaved changes" : " · Saved") +
				"</b><p>Save the World’s sky and model placement in this tab. Presets and pinned places are managed separately.</p>" +
				action("saveWorld", "Save World", "primary") +
				'<div class="subhead">Last save</div><small>' +
				summary(saved.sky) +
				"</small>" +
				action("restoreWorld", "Restore last World save") +
				"<p>Review session only. Reloading clears these changes. No project is written.</p>",
		];
	if (name === "position")
		return [
			"Sky compass",
			"<b>" +
				(level ? "Upper terrace · +3 m" : "Ground level") +
				"</b><p>" +
				(p
					? "The compass stays on the active floor. Pick a new clear patch or let the Stage find one."
					: "No clear view at this anchor. Use the strip, try another patch or frame the scene.") +
				"</p>" +
				action("relocate", "Place on floor…", "primary") +
				action("find", "Find clear space") +
				action("frame", "Frame scene and compass") +
				(which === 4
					? action("level", level ? "Use ground floor" : "Use upper terrace")
					: "") +
				action("hideGround", "Hide compass"),
		];
}
