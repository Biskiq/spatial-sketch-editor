import * as I from "./instruments";
import { page } from "./calendar";
import { displayMeter, worker } from "./display";
import { sunlight } from "./sunlight";
import { collection, snapshot, equal, placeName, matches } from "./collection";
import { safe, panel } from "./panels";
import * as S from "./sky";
import * as M from "./marks";
import { world } from "./world";
const $ = (s) => document.querySelector(s),
	all = (s) => [...document.querySelectorAll(s)];
const icons = (s) =>
	s.replace(
		/@(\w+)/g,
		'<svg aria-hidden="true" class="ic"><use href="#$1"/></svg>',
	);
const ico = (name, shape) =>
	'<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round" aria-label="' +
	name +
	'">' +
	shape +
	"</svg>";
const pin = ico(
		"Place",
		'<path d="M12 22C11 21 4 13 4 9a8 8 0 1 1 16 0c0 4-7 12-8 13Z"/><circle cx="12" cy="9" r="2.7"/>',
	),
	cloud = ico(
		"Weather",
		'<path d="M7 18a4.5 4.5 0 1 1 .1-9 6 6 0 0 1 11.6 1.5A3.8 3.8 0 0 1 18 18Z"/>',
	),
	calendar = ico(
		"Date",
		'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4m8-4v4M3 10h18"/>',
	);
all("button").forEach((b) => {
	if (b.innerHTML.includes("@")) b.innerHTML = icons(b.innerHTML);
});
const stage = $("#stage"),
	w = world(stage),
	pop = $("#pop"),
	modal = $("dialog"),
	guide = $("#guide");
let playback = null;
let source = snapshot(S.initial()),
	r = S.read(source),
	past = [],
	future = [],
	card = innerWidth > 860 ? "open" : "closed",
	ground = false,
	selected = false,
	tool = "select",
	positioning = false,
	paper = false,
	p,
	drag,
	active,
	trigger,
	which = 0;
const { clock, clamp, local, at, day, jan, make, offset } = S;
const date = (t, short = false) =>
	t.d.toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		year: short ? undefined : "numeric",
		timeZone: "UTC",
	});
const deg = (a) => (a < 0 ? "−" : "") + Math.abs(a).toFixed(1) + "°";
const icon = (b) =>
	'<svg viewBox="-16 -16 32 32">' +
	(b === "moon" ? M.moon(r, 12) : M.sun(7.7)) +
	"</svg>";
const scenes = [
	"Observatory",
	"Small pavilion",
	"Three towers",
	"Empty ground",
	"Two levels",
];
const lib = collection(),
	meter = displayMeter(stage);
let display = { hold: null, ev: null },
	reference = null,
	temporary = null;
function showPreview(s, view = display, label = "Sunlight preview") {
	temporary = s ? { view, label } : null;
	r = S.read(s ?? source);
	sync();
}
const west = sunlight({
	worker,
	sky: () => source,
	show: showPreview,
	close: hide,
	commit: apply,
});
function setDisplay(next, live = false) {
	const old = state();
	display = next;
	if (!live) record(old);
	sync();
}
let ref = "b0",
	positions = scenes.map(() => [0, 0, 0]),
	saved = {
		sky: snapshot(source),
		display,
		positions: structuredClone(positions),
	},
	timer;
const current = () => lib.presets.find((i) => i.id === ref);
const dirty = () =>
	!equal(source, saved.sky) ||
	different(display, saved.display) ||
	JSON.stringify(positions) !== JSON.stringify(saved.positions);
function say(msg) {
	const el = $("#notice");
	el.textContent = msg;
	el.hidden = false;
	clearTimeout(timer);
	timer = setTimeout(() => (el.hidden = true), 3200);
}
function writePosition(pos) {
	positions[which] = pos;
	w.setPosition(pos);
}
function toolbar() {
	const item = current(),
		edited = item && !equal(source, item.sky);
	$("#presetName").innerHTML =
		icons("@layers") +
		"<span>" +
		safe(item?.name || "Environment presets") +
		"</span>" +
		(edited ? "<em>Edited</em>" : "") +
		" ⌄";
	$("#gpresets").classList.toggle("edited", !!edited);
	$("#gpresets").title =
		(item?.name || "Presets") +
		(edited ? " · Edited" : "") +
		" · Environment presets";
	$("#worldSave").innerHTML =
		(dirty() ? "<em></em> Save World" : "✓ World saved") + " ⌄";
	$("#worldSave").setAttribute(
		"aria-label",
		dirty() ? "Save World" : "World saved",
	);
	const bodyIcon = icon(r.sun.altitudeDegrees >= 0 ? "sun" : "moon");
	$("#medallion").innerHTML = bodyIcon;
	$("#mini button").innerHTML =
		bodyIcon +
		"<span><b>Light &amp; Sky · " +
		clock(r.time.minute) +
		"</b><small>" +
		safe(placeName(r.s, lib.places)) +
		" · " +
		S.weatherLabel(r.s) +
		(r.custom ? " · Custom" : "") +
		"</small></span>";
}
function tiles(id) {
	return S.kinds
		.map(
			(k, i) =>
				'<button data-weather="' +
				i +
				'" aria-pressed="' +
				(i === S.recipe(r.s)) +
				'">' +
				M.weatherTile(i, id) +
				k +
				"</button>",
		)
		.join("");
}
function draw(reset = false) {
	w.selectMarks(selected);
	w.paint(r, paper);
	$("#chosen").hidden = !selected;
	$("#chosen span").textContent = scenes[which];
	$("#chosen [data-action=move]").setAttribute("aria-pressed", tool === "move");
	$("#chosen [data-action=move]").disabled = which === 4;
	$("#level").hidden = which !== 4;
	$("#level").textContent = w.level ? "Upper · 3 m" : "Ground · 0 m";
	$("#arrange").hidden = !positioning;
	$("#projection").title = w.isPerspective
		? "Perspective · Switch to orthographic"
		: "Orthographic · Switch to perspective";
	$("#projection").innerHTML = icons(
		w.isPerspective ? "@perspective" : "@orthographic",
	);
	$("[data-action=pan]").setAttribute("aria-pressed", tool === "pan");
	stage.dataset.tool = positioning ? "place" : tool;
	p = ground ? w.place(reset) : null;
	$("#dock").classList.toggle("withdrawn", !p);

	guide.innerHTML = M.compass(r, p);
	const reading = $("#reading"),
		body =
			drag?.body || (["sun", "moon"].includes(drag?.kind) ? drag.kind : null);
	reading.hidden = !(p && body);
	if (!reading.hidden) {
		const v = r[body],
			pos = p.at(v.direction);
		reading.style.left = clamp(pos[0], 75, stage.clientWidth - 75) + "px";
		reading.style.top = pos[1] - 21 + "px";
		reading.textContent =
			(body === "sun" ? "Sun" : "Moon") +
			" · " +
			clock(r.time.minute) +
			" · " +
			deg(v.altitudeDegrees);
	}
	$("#recenter span").textContent = p ? "Place" : "Find space";
	$("#recenter").setAttribute(
		"aria-label",
		p ? "Place compass" : "Find space for compass",
	);
	$("#recenter").title = p
		? "Place compass near current work"
		: "Find room for the compass or frame the scene";
	$("#axis svg").innerHTML =
		'<circle r="25" stroke="#53726066" fill="none"/>' +
		w
			.axes()
			.map(([a, b], i) => {
				const x = a * 22,
					y = b * 22,
					c = ["#c85a4c", "#5c9450", "#5785c4"][i];
				return (
					'<path d="M' +
					-x +
					"," +
					-y +
					"L" +
					x +
					"," +
					y +
					'" stroke="' +
					c +
					'" stroke-width="1.8"/><circle r="3" cx="' +
					-x +
					'" cy="' +
					-y +
					'" fill="#f4f1e7" stroke="' +
					c +
					'"/><circle r="7" cx="' +
					x +
					'" cy="' +
					y +
					'" fill="' +
					c +
					'"/><text x="' +
					x +
					'" y="' +
					(y + 3) +
					'" font-size="9" font-weight="bold" text-anchor="middle" fill="white">' +
					"XYZ"[i] +
					"</text>"
				);
			})
			.join("") +
		'<circle r="3.5" fill="#c59349"/>';
	$("#hint").textContent = drag?.sky
		? clock(r.time.minute) +
			"  ·  " +
			date(r.time) +
			"  ·  " +
			r.desc +
			"  ·  Esc to cancel"
		: positioning
			? "Choose a clear patch on the active floor · Esc to cancel"
			: tool === "move"
				? "Drag the group on the floor · Arrows to nudge · Esc to exit"
				: tool === "pan"
					? "Drag to pan · Esc for Select"
					: ground && !p
						? "Compass tucked away · Use the strip or Find space"
						: ground
							? r.art
								? "Sun pinned · Rim turns the Sun · Drag the Sun for height"
								: "Drag either path for time · Middle drag to orbit · Shift to pan"
							: selected
								? "Selection kept · Choose Move or open Light & Sky"
								: "Select a subject · Drag the navigator to orbit · Scroll to zoom";
}
function sync() {
	const badge = $("#previewBadge");
	badge.hidden = !temporary && !playback;
	badge.textContent =
		(temporary?.label || (playback?.kind === "year" ? "Year" : "Day")) +
		" · " +
		date(r.time) +
		" · " +
		clock(r.time.minute) +
		(r.time.seconds ? ":" + S.pad(r.time.seconds) : "");
	meter.update(r.s, temporary?.view ?? display);
	if ($("#comparison"))
		$("#comparison").innerHTML =
			'<svg aria-hidden="true" viewBox="-80 -82 160 120">' +
			M.enamel(r, "comparison") +
			"</svg><div><b>" +
			(temporary?.label || "Current") +
			" · " +
			clock(r.time.minute) +
			"</b><small>" +
			date(r.time) +
			" · " +
			(r.custom ? "Custom" : "Natural") +
			"<br>" +
			S.weatherLabel(r.s) +
			" · " +
			((temporary?.view ?? display).hold === null ? "Metered" : "Held") +
			"</small></div>";
	const { time: t, sun, moon, art } = r,
		place = safe(placeName(r.s, lib.places)),
		f = Math.round(100 * r.f) + "%",
		z = offset(r.s.instant.offsetMinutes);
	$("#dial").innerHTML = M.dial(r);
	$("#year").innerHTML = M.yearBar(r);
	$("#sun").innerHTML =
		icon("sun") +
		"<span>" +
		(art ? "Pinned sun" : "Sun") +
		"<small>" +
		deg(sun.altitudeDegrees) +
		" altitude</small></span>";
	$("#moon").innerHTML =
		icon("moon") +
		"<span>" +
		r.phase +
		"<small>" +
		f +
		" · " +
		(moon.altitudeDegrees < 0 ? "Below horizon" : deg(moon.altitudeDegrees)) +
		"</small></span>";
	$("#date").textContent = date(t) + "  ›";
	$("#place").innerHTML =
		pin +
		"<span><b>" +
		place +
		"</b><small>" +
		Math.abs(r.s.site.latitude) +
		"° " +
		(r.s.site.latitude >= 0 ? "N" : "S") +
		" &nbsp; " +
		Math.abs(r.s.site.longitude) +
		"° " +
		(r.s.site.longitude >= 0 ? "E" : "W") +
		"</small></span><em>" +
		z +
		"</em> ›";
	$("#weather").textContent = S.weatherLabel(r.s) + "  ›";
	$("aside .tiles").innerHTML = tiles();
	$("#gtime").textContent = clock(t.minute);
	$(".tape").innerHTML = M.tape(r);
	$("#gdate").innerHTML = calendar + date(t, true);
	$("#gplace").innerHTML = pin + "<span>" + place + "</span>";
	$("#gweather").innerHTML = cloud + "<span>" + S.weatherLabel(r.s) + "</span>";
	$("#gart").innerHTML = icons(
		r.custom ? "@edit<span>Custom</span>" : "@nature<span>Natural</span>",
	);
	$("#gart").classList.toggle("pin", r.custom);
	for (let [id, title] of Object.entries({
		gplace: place + " · " + z,
		gweather: S.weatherLabel(r.s),
		gart: r.custom ? "Custom · Inspect pins" : "Natural · Customize sky",
		gtime:
			clock(t.minute) +
			":" +
			S.pad(t.seconds) +
			" · " +
			r.desc +
			" · " +
			r.phase +
			" " +
			f,
		gdate: date(t),
	})) {
		const el = $("#" + id);
		el.title = title;
		if (id === "gart")
			el.setAttribute(
				"aria-label",
				r.custom ? "Custom sunlight" : "Natural sky · Customize",
			);
		if (id === "gweather") el.setAttribute("aria-label", "Weather " + title);
		if (id === "gplace")
			el.setAttribute(
				"aria-label",
				"Location " + placeName(r.s, lib.places) + " · " + z,
			);
	}
	for (let el of all("svg[role=slider]")) {
		const yr = el.dataset.drag === "year";
		el.setAttribute("aria-valuemax", yr ? t.days : 1439);
		el.setAttribute("aria-valuemin", yr ? 1 : 0);
		el.setAttribute("aria-valuenow", yr ? t.index + 1 : t.minute);
		el.setAttribute("aria-valuetext", yr ? date(t) : clock(t.minute));
	}
	$("[data-action=natural]").setAttribute("aria-pressed", !r.custom);
	$(".modes [data-pop=art]").setAttribute("aria-pressed", r.custom);
	$("[data-action=undo]").disabled = !past.length;
	$("[data-action=redo]").disabled = !future.length;
	if (active === "date") {
		$("#calendar").innerHTML = page(t);
		$("#pop [data-drag=year]").innerHTML = M.yearBar(r, "month");
		const light = r.paths.sun.slice(0, -1).filter((v) => v.h >= 0).length * 10;
		$("#duration").textContent =
			light === 0
				? "Sun below the sampled horizon"
				: light === 1440
					? "Sun up all day"
					: "≈ " +
						Math.floor(light / 60) +
						" h " +
						(light % 60) +
						" min daylight";
	}
	if (["art", "north", "weather", "exposure"].includes(active))
		I.update(active, r, display);
	toolbar();
	draw();
}
function layout(reset = false) {
	$("main").dataset.card = card;
	$("aside").hidden = card !== "open";
	$("#medallion").hidden = card !== "closed" || ground;
	$("#mini").hidden = card !== "mini";
	$("#dock").hidden = !ground;
	stage.dataset.sky = ground;
	stage.dataset.smallcard = card === "mini";
	for (const key of ["card", "ground", "select"])
		$("nav [data-action=" + key + "]").setAttribute(
			"aria-pressed",
			key === "card"
				? card === "open"
				: key === "ground"
					? ground
					: !ground && tool === "select",
		);
	w.view();
	draw(reset);
}
function preview(next) {
	source = next;
	r = S.read(source);
	sync();
}
function state(sky = source) {
	return { sky, ref, display, positions: structuredClone(positions) };
}
const different = (a, b) => a.ev !== b.ev || a.hold !== b.hold;
function record(old) {
	if (
		!equal(source, old.sky) ||
		different(display, old.display) ||
		JSON.stringify(old.positions) !== JSON.stringify(positions)
	) {
		past.push(old);
		future = [];
	}
}
function apply(next, stay = false, nextRef = ref) {
	if (!next) {
		say("That offset falls outside the study dates.");
		return;
	}
	const old = state();
	source = snapshot(next);
	ref = nextRef;
	record(old);
	if (!stay) hide();
	preview(source);
}
function undo(redo) {
	const from = redo ? future : past,
		to = redo ? past : future;
	if (!from.length) return;
	hide();
	to.push(state());
	const prev = from.pop();
	ref = prev.ref;
	display = prev.display;
	positions = prev.positions;
	w.setPosition(positions[which]);
	preview(prev.sky);
}
function hide() {
	if (active === "sunlight") west.reset();
	active = null;
	pop.hidden = true;
	pop.innerHTML = "";
	if (temporary) showPreview(null);
}
function option(label, value, hint = "", sel = false) {
	return (
		'<button data-option="' +
		value +
		'" aria-pressed="' +
		sel +
		'">' +
		label +
		"<small>" +
		hint +
		"</small></button>"
	);
}
function field(label, id, value, min, max, step = 0.1) {
	return (
		"<label>" +
		label +
		'<input id="' +
		id +
		'" required type="number" value="' +
		value +
		'" min="' +
		min +
		'" max="' +
		max +
		'" step="' +
		step +
		'"></label>'
	);
}
const val = (id) => $("#" + id).valueAsNumber;
function open(name, b, id = "") {
	if (temporary || active === "sunlight") hide();
	if (name === "study") {
		hide();
		$(".pages").innerHTML =
			"<h2>The Horizon Clock</h2><p>Open <b>Light &amp; Sky</b> for precise editing. Use − to keep a live summary or × to dismiss. <b>Sky compass</b> works independently. Select returns to ordinary selection. Your sky stays put.</p><details open><summary>When, where and weather</summary><p>Drag the rim, or click the time. Gold marks natural daylight. Rose and violet mark twilight. Blue dots track the Moon above the geometric horizon. Sweep the year curve to keep the hour fixed. City offsets are fixed. Weather is authored.</p></details><details open><summary>Working on the ground</summary><p>Drag the paths or use the strip for a full day. Click Place to reposition the compass. Try Two levels and switch floors. Drag the XYZ navigator or middle-drag to orbit, Shift + middle-drag to pan, and scroll to zoom. Click the model to select it. Move lets you drag the group on its floor.</p></details><details open><summary>Custom and reuse</summary><p>Pin the Sun or adjust its strength independently. Natural releases all pins. The layers button opens environments. Saving a preset keeps a personal copy. Save World keeps a separate snapshot. All saves in this study disappear on reload.</p></details><p>Illustrative Stage with LF geographic directions and direct readings. Use Find sunlight to try the sample window. Pick a tile and compare dates before accepting one. Display exposure can hold the current reading. Compare keeps a temporary sky and display reference. Open the weather name to tune the air. Turn site north from Location or the red ground needle. The coloured landscape is a miniature. Paths use sampled geometric heights. No project writes.</p>";
		modal.showModal();
		return;
	}
	trigger = b;
	active = name;
	const t = r.time,
		site = source.site,
		a = r.sun.azimuthDegrees,
		h = r.sun.altitudeDegrees;
	let [title, html] = panel(name, id, {
		lib,
		s: source,
		ref,
		dirty: dirty(),
		saved,
		field,
		p,
		which,
		level: w.level,
	}) || ["", ""];
	if (name === "play") {
		title = "Play & compare";
		html =
			'<div class="peek" id="comparison"></div>' +
			option("Play one day", "day", "Keep date") +
			option("Play one year", "year", "Keep hour") +
			'<p>Pause to keep a moment. Escape or a full cycle returns to the start.</p><div class="subhead">Compare without applying</div>' +
			'<div class="pair"><button data-peek="current" aria-pressed="true">Current</button><button data-peek="natural">Natural</button></div>' +
			'<div class="pair"><button data-peek="clear">Clear sky</button><button data-peek="rain">Rain</button></div>' +
			'<button data-peek="meter">Metered display</button>' +
			(reference
				? '<button data-peek="memory">Recall reference <small>' +
					date(local(reference.sky), true) +
					" · " +
					clock(local(reference.sky).minute) +
					"</small></button>"
				: "") +
			'<button data-action="rememberView">' +
			(reference ? "Replace" : "Remember") +
			" current sky &amp; display</button><small>Compare sky and exposure. Closing restores your edit.</small>";
	}
	if (name === "sunlight") {
		title = "Find sunlight";
		html = '<div id="west"></div>';
	}
	if (name === "scene") {
		title = "Stage context";
		html =
			scenes.map((s, i) => option(s, i, "", which === i)).join("") +
			option("Environment presets", "presets", "›");
	}

	if (name === "time") {
		title = "Local time";
		html =
			'<div class="row"><input class="big" id="exactTime" aria-label="Local time" type="text" maxlength="8" required pattern="([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?" title="Use HH:MM or HH:MM:SS" value="' +
			clock(t.minute) +
			(t.seconds ? ":" + S.pad(t.seconds) : "") +
			'"><span>' +
			offset(source.instant.offsetMinutes) +
			'</span></div><div class="row">' +
			[-60, -5, 5, 60]
				.map(
					(i) =>
						'<button data-step="' +
						i +
						'">' +
						(i > 0 ? "+" : "") +
						i +
						" min</button>",
				)
				.join("") +
			"</div><p>" +
			r.desc +
			" · " +
			r.phase +
			" · " +
			Math.round(r.f * 100) +
			'% · Fixed offset</p><button class="primary" data-action="time">Set time</button>' +
			option(
				"Inspect Sun",
				"sun",
				deg(r.sun.altitudeDegrees) +
					(r.sun.altitudeDegrees < 0 ? " · Below horizon" : ""),
			) +
			option(
				"Inspect Moon",
				"moon",
				deg(r.moon.altitudeDegrees) +
					(r.moon.altitudeDegrees < 0 ? " · Below horizon" : ""),
			);
	}
	if (name === "date") {
		title = "Date & season";
		html =
			'<div id="calendar"></div><svg viewBox="-6 0 300 46" data-drag="year" tabindex="0" role="slider" aria-label="Day of year">' +
			M.yearBar(r) +
			'</svg><div class="legend" id="duration"></div><div class="row">' +
			[-30, -1, 1, 30]
				.map(
					(i) =>
						'<button data-days="' +
						i +
						'">' +
						(i > 0 ? "+" : "") +
						i +
						" d</button>",
				)
				.join("") +
			"</div>";
	}
	if (name === "sun" || name === "moon") {
		const v = r[name];
		title = name === "moon" ? r.phase : r.art ? "Pinned sun" : "Sun";
		html =
			'<div class="summary">' +
			icon(name) +
			"<div><b>" +
			(name === "moon" ? Math.round(r.f * 100) + "% illuminated" : r.desc) +
			"</b><small>" +
			(v.altitudeDegrees < 0 ? "Below" : "Above") +
			" geometric horizon</small></div></div>" +
			[
				["Azimuth from site north", deg(v.azimuthDegrees)],
				["Altitude", deg(v.altitudeDegrees)],
				[
					"Direct normal light",
					(name === "moon"
						? r.moonLux.toFixed(4)
						: Math.round(r.sunLux).toLocaleString()) + " lx",
				],
			]
				.map(([k, v]) => "<label>" + k + "<b>" + v + "</b></label>")
				.join("") +
			"<p>" +
			(name === "moon"
				? "The illuminated fraction follows the instant. Change date to change phase."
				: "The clock band shows natural daylight. Pin a direction in Custom to depart from the path.") +
			"</p>" +
			option("Date & season", "date", "›");
	}
	const instrument = I.panel(name, r, display, () => tiles("skyTile"));
	if (instrument) [title, html] = instrument;
	pop.dataset.panel = name;
	pop.innerHTML =
		'<div class="cap"><h1 id="popTitle">' +
		title +
		"</h1>" +
		icons('<button data-action="close" title="Close">@close</button>') +
		'</div><div class="content">' +
		html +
		"</div>";
	pop.hidden = false;
	if (name === "sunlight") west.paint();
	if (name === "play") sync();
	if (instrument) {
		I.update(name, r, display);
		meter.update(r.s, display);
	}
	pop.scrollTop = 0;
	placePanel(b, name);
	if (name === "time") {
		$("#exactTime").focus();
		$("#exactTime").select();
	}
	if ($("#itemName")) $("#itemName").select();
	else if (name !== "time")
		$("#pop .cap button").focus({ preventScroll: true });
}
function placePanel(b, name) {
	const q = b.getBoundingClientRect(),
		x = b.closest("aside") ? q.left - 336 : q.left + q.width / 2 - 162;
	pop.style.left = clamp(x, 6, innerWidth - pop.offsetWidth - 6) + "px";
	pop.style.top =
		clamp(
			b.closest("#dock") ? q.top - pop.offsetHeight - 17 : q.top,
			6,
			innerHeight - pop.offsetHeight - 6,
		) + "px";
	if (name === "date") sync();
	if (name === "date" || name === "time")
		pop.style.top =
			clamp(parseFloat(pop.style.top), 6, innerHeight - pop.offsetHeight - 6) +
			"px";

	if (
		[
			"place",
			"coords",
			"presets",
			"manage",
			"rename",
			"update",
			"duplicate",
			"saveAs",
			"remember",
			"remove",
		].includes(name) &&
		b.closest("aside") &&
		innerWidth >= 940
	)
		pop.style.left = innerWidth - pop.offsetWidth - 10 + "px";
	if (
		["art", "weather", "north", "exposure", "sunlight", "play"].includes(
			name,
		) &&
		innerWidth > 860
	)
		pop.style.left = innerWidth - pop.offsetWidth - 12 + "px";
	if (
		["art", "weather", "north", "exposure", "sunlight", "play"].includes(
			name,
		) &&
		innerWidth > 860
	)
		pop.style.top = clamp(58, 6, innerHeight - pop.offsetHeight - 6) + "px";
}
function run(kind) {
	hide();
	const old = source,
		t = local(old),
		start = performance.now();
	playback = { old, kind, start, frame: 0 };
	const b = $("#playSky");
	b.classList.add("active");
	b.innerHTML = icons("@stop<span>Pause</span>");
	b.setAttribute("aria-label", "Pause and keep");
	b.title = "Pause and keep this moment";
	const tick = (now) => {
		if (!playback) return;
		const f = (now - start) / (kind === "day" ? 16500 : 24000);
		if (f >= 1) {
			finish(true);
			return;
		}
		b.style.setProperty("--progress", f * 100 + "%");
		const next =
			kind === "day"
				? at(old, t.base + 60 * ((t.minute + Math.floor(f * 1440)) % 1440))
				: at(
						old,
						jan(t.y) +
							day * ((t.index + Math.floor(t.days * f)) % t.days) +
							60 * t.minute +
							t.seconds,
					);
		if (next.instant.utcSeconds !== source.instant.utcSeconds) preview(next);
		playback.frame = requestAnimationFrame(tick);
	};
	playback.frame = requestAnimationFrame(tick);
}
function finish(cancel = false) {
	if (!playback) return;
	const { old, frame } = playback;
	playback = null;
	cancelAnimationFrame(frame);
	const b = $("#playSky");
	b.classList.remove("active");
	b.style.removeProperty("--progress");
	b.innerHTML = icons("@play<span>Compare</span>");
	b.setAttribute("aria-label", "Play and compare");
	b.title = "Play and compare";
	if (cancel) preview(old);
	else {
		record(state(old));
		sync();
	}
}
function task(key, id) {
	const item = lib.presets.find((i) => i.id === id);
	const show = (name, identity = id) => open(name, trigger, identity);
	try {
		const name = $("#itemName")?.value;
		if (key.startsWith("confirm-")) {
			const action = key.slice(8);
			if (action === "remember") {
				lib.remember(source, name);
				sync();
				show("place");
				say("Location pinned for this session");
				return;
			}
			if (action === "saveAs") ref = lib.save(source, name).id;
			else if (action === "duplicate") lib.save(item.sky, name);
			else {
				lib.change(id, action, action === "update" ? source : name);
				if (action === "update") ref = id;
				if (action === "remove" && ref === id) ref = null;
			}
			hide();
			sync();
			say(
				{
					saveAs: "Preset saved",
					duplicate: "Saved version duplicated",
					remove: "Preset removed",
					rename: "Preset renamed",
					update: "Preset updated",
				}[action] + " · World save unchanged",
			);
			return;
		}
		if (
			[
				"manage",
				"rename",
				"remove",
				"update",
				"duplicate",
				"saveAs",
				"coords",
				"remember",
				"place",
				"presets",
			].includes(key)
		)
			return show(key);
		if (["apply", "reset"].includes(key)) {
			apply(item.sky, false, id);
			say(
				(key === "apply" ? "Applied " : "Restored ") +
					item.name +
					" · Undo to go back",
			);
			return;
		}
		if (key === "forget") {
			lib.forget(id);
			sync();
			show("place");
			return;
		}
		if (key === "visit" || key === "city") {
			const place =
				key === "city"
					? { ...S.siteAt(+id), minutes: S.sites[id][5] }
					: lib.places.find((i) => i.id === id);
			const { latitude, longitude, elevation, minutes } = place;
			apply(
				S.relocate(
					source,
					{
						latitude,
						longitude,
						elevation,
						northBearing: source.site.northBearing,
					},
					minutes,
				),
			);
			return;
		}
		if (key === "coordsApply" || key === "coordsPin") {
			for (const el of all("#pop input")) if (!el.reportValidity()) return;
			const minutes = S.parseOffset($("#utc").value);
			if (minutes === null)
				throw new Error("Enter an offset such as +05:30 or −04:00.");
			const next = S.relocate(
				source,
				{
					latitude: val("lat"),
					longitude: val("lon"),
					northBearing: val("north"),
					elevation: val("elev"),
				},
				minutes,
			);
			if (!next)
				throw new Error("Choose an offset within the supported calendar.");
			apply(next);
			if (key === "coordsPin") {
				if (lib.places.some((i) => matches(source, i))) say("Already pinned");
				else show("remember");
			}
			return;
		}
		if (key === "saveWorld") {
			saved = {
				sky: snapshot(source),
				display,
				positions: structuredClone(positions),
			};
			hide();
			sync();
			say("World saved in this tab · Presets unchanged");
			return;
		}
		if (key === "restoreWorld") {
			const old = state();
			positions = structuredClone(saved.positions);
			w.setPosition(positions[which]);
			source = snapshot(saved.sky);
			display = saved.display;
			ref = null;
			record(old);
			hide();
			preview(source);
			say("Last World save restored · Undo to go back");
			return;
		}
		if (key === "relocate") {
			hide();
			positioning = true;
			tool = "select";
			layout();
			return;
		}
		if (
			key === "find" ||
			key === "hideGround" ||
			key === "level" ||
			key === "frame" ||
			key === "move" ||
			key === "deselect"
		)
			return command(
				key === "find" ? "recenter" : key === "hideGround" ? "ground" : key,
			);
	} catch (error) {
		const failure = $("#failure");
		if (failure) failure.textContent = error.message;
		else say(error.message);
	}
}
function command(action) {
	if (
		[
			"card",
			"ground",
			"select",
			"minimize",
			"dismiss",
			"projection",
			"deselect",
			"level",
			"pan",
			"move",
			"frame",
			"recenter",
			"stopPlace",
		].includes(action)
	) {
		hide();
		positioning = false;
		if (action === "card") card = card === "open" ? "mini" : "open";
		if (action === "minimize") card = "mini";
		if (action === "dismiss") card = "closed";
		if (action === "ground") {
			ground = !ground;
			tool = "select";
		}
		if (action === "select") {
			ground = false;
			tool = "select";
		}
		if (action === "pan") tool = tool === "pan" ? "select" : "pan";
		if (action === "move") {
			tool = tool === "move" ? "select" : "move";
			ground = false;
		}
		if (action === "deselect") {
			selected = false;
			tool = "select";
		}
		if (action === "projection") w.projectSwitch();
		if (action === "level") w.floorSwitch();
		if (action === "frame") w.frame();
		layout(["ground", "level", "frame", "recenter"].includes(action));
		if (action === "recenter" && !p)
			say("No clear patch · Frame the scene or use the strip");
		if (["minimize", "card", "dismiss"].includes(action)) {
			const target =
				card === "open"
					? $("aside [data-action=minimize]")
					: card === "mini"
						? $("#mini button")
						: $("nav [data-action=card]");
			target.focus({ preventScroll: true });
		}
		return;
	}
	switch (action) {
		case "rememberView":
			reference = { sky: source, display };
			hide();
			say("Reference kept · Compare to recall");
			break;
		case "align":
			apply(I.change(source, "north", 0), true);
			break;
		case "hold":
		case "metered":
		case "spatial":
		case "calibrated":
		case "zero": {
			if (action === "hold" && meter.baseline() === undefined) return;
			setDisplay(
				action === "hold" || action === "metered"
					? { ...display, hold: action === "hold" ? meter.baseline() : null }
					: {
							...display,
							ev:
								action === "calibrated"
									? null
									: action === "zero"
										? 0
										: (display.ev ?? 0),
						},
			);
			open("exposure", trigger);
			break;
		}

		case "play":
			if (playback) finish();
			else open("play", $("#playSky"));
			break;
		case "undo":
		case "redo":
			undo(action === "redo");
			break;
		case "close":
			modal.close();
			hide();
			trigger?.focus();
			break;
		case "natural":
			if (source.artistic) apply(make(source, { artistic: undefined }));
			else hide();
			break;
		case "pin":
		case "gain":
		case "releaseGain":
		case "releaseDirection": {
			const direction = action === "pin" || action === "releaseDirection";
			const value = action.startsWith("release")
				? null
				: direction
					? r.sun.direction
					: 1;
			apply(S.custom(source, direction ? "sunDirection" : "sunGain", value));
			open("art", trigger);
			break;
		}
		case "paper":
			paper = !paper;
			$("#paper").textContent = paper ? "Paper" : "Living";
			draw();
			break;
		case "grid":
			w.toggleGrid();
			draw();
			break;
		case "plus":
		case "minus":
			w.nav(action === "plus" ? 1.18 : 1 / 1.18, 0, "zoom");
			draw();
			break;
		case "time":
			if ($("#exactTime").reportValidity())
				apply(at(source, r.time.base + seconds()));
			break;
	}
}
function seconds() {
	const [h, m, s = 0] = $("#exactTime").value.split(":").map(Number);
	return h * 3600 + m * 60 + s;
}
document.addEventListener("click", (e) => {
	if (drag) return;
	const b = e.target.closest("button");
	if (!b) return;
	const d = b.dataset;
	if (playback && d.action !== "play") finish();
	if (b.closest("#west")) return west.click(b);
	if (d.month) {
		$("#calendar").innerHTML = page(r.time, +d.month);
		return;
	}
	if (d.date) {
		apply(at(source, +d.date + r.time.minute * 60 + r.time.seconds), true);
		return;
	}
	if (d.peek) {
		for (const el of all("[data-peek]"))
			el.setAttribute("aria-pressed", el === b);
		const k = d.peek;
		if (k === "current") showPreview(null);
		else if (k === "memory")
			showPreview(reference.sky, reference.display, "Reference");
		else if (k === "meter")
			showPreview(source, { ...display, hold: null }, "Metered");
		else
			showPreview(
				make(
					source,
					k === "natural"
						? { artistic: undefined }
						: { clouds: S.weather(k === "clear" ? 0 : 3) },
				),
				display,
				b.textContent,
			);
		return;
	}
	if (d.task) return task(d.task, d.id);
	if (d.pop && positioning) {
		positioning = false;
		draw();
	}
	if (d.pop) open(d.pop, b);
	if (d.action && active && !pop.contains(b) && d.action !== "close") hide();
	if (d.action) command(d.action);
	if (d.weather)
		apply(
			make(source, { clouds: S.weather(+d.weather) }),
			active === "weather" && pop.contains(b),
		);
	if (d.days) apply(at(source, r.time.t + day * d.days), true);
	if (d.step) {
		const n = $("#exactTime").checkValidity()
			? Math.floor(seconds() / 60)
			: r.time.minute;
		$("#exactTime").value = clock(
			((Number.isFinite(n) ? n : r.time.minute) + Number(d.step) + 1440) % 1440,
		);
	}
	if (d.option) {
		let i = +d.option;
		if (active === "play") return run(d.option);
		if (isNaN(i)) return open(d.option, trigger);
		if (active === "scene") {
			which = i;
			$("#scene").textContent = scenes[i];
			selected = false;
			positioning = false;
			tool = "select";
			w.frame(i, positions[i]);
			hide();
			layout(true);
		}
	}
});
pop.addEventListener("keydown", (e) => {
	if (e.key === "Enter" && e.target.id === "itemName")
		$("#pop .primary").click();
	if (e.key === "Enter" && e.target.id === "exactTime") command("time");
	if (
		e.key === "Enter" &&
		(e.target.dataset.exact || e.target.id === "calendarYear")
	)
		e.target.blur();
});
function adjust(key, value) {
	if (key === "ev") return setDisplay({ ...display, ev: value }, !!drag);
	const next = I.change(source, key, value);
	if (drag) preview(next);
	else apply(next, true);
}
pop.addEventListener("change", (e) => {
	const el = e.target;
	if (el.id === "calendarYear" && el.value && el.reportValidity())
		$("#calendar").innerHTML = page(
			r.time,
			Date.UTC(el.valueAsNumber, +el.dataset.monthIndex, 1) / 1000,
		);
	if (el.dataset.exact) {
		if (el.value && el.reportValidity())
			adjust(el.dataset.exact, el.valueAsNumber);
		el.value = I.values(r, display)[el.dataset.exact];
	}
});
pop.addEventListener("input", (e) => {
	const key = e.target.dataset.scale;
	if (key) adjust(key, e.target.valueAsNumber);
});
function nearest(b, x, y) {
	const q = stage.getBoundingClientRect();
	let best = Infinity,
		minute = drag.minute;
	for (let i = 1; i < r.paths[b].length; i++) {
		const v = r.paths[b][i - 1],
			u = r.paths[b][i];
		if (v.h < 0 || u.h < 0) continue;
		const [ax, ay] = p.at(v.v),
			[bx, by] = p.at(u.v),
			dx = bx - ax,
			dy = by - ay;
		const k = clamp(
			((x - q.left - ax) * dx + (y - q.top - ay) * dy) /
				(dx * dx + dy * dy || 1),
		);
		const m = v.minute + k * 10,
			dist =
				Math.hypot(x - q.left - ax - dx * k, y - q.top - ay - dy * k) +
				Math.min(4, Math.abs(m - drag.minute) * 0.014);
		if (dist < best) {
			best = dist;
			minute = clamp(Math.round(m), 0, 1439);
		}
	}
	return minute;
}
function move(e) {
	if (!drag || drag.id !== e.pointerId) return;
	const { kind: k, q, old } = drag,
		x = e.clientX,
		y = e.clientY,
		t = local(old),
		dx = x - drag.x,
		dy = y - drag.y;
	if (k === "range") return;
	if (k === "pick") {
		if (Math.hypot(dx, dy) > 4) drag.moved = true;
		return;
	}
	if (k === "move") {
		const dest = w.onGround(x - q.left, y - q.top, 0);
		if (dest && drag.start) {
			const [ox, , oz] = drag.before.positions[which];
			writePosition([
				clamp(ox + dest[0] - drag.start[0], -15, 15),
				0,
				clamp(oz + dest[2] - drag.start[2], -15, 15),
			]);
			draw();
		}
		return;
	}
	if (!drag.sky) {
		w.nav(k === "zoom" ? Math.exp(-dy * 0.01) : dx, dy, k);
		drag.x = x;
		drag.y = y;
		drag.moved = true;
		draw();
		return;
	}
	if (drag.body && !drag.moved && Math.hypot(dx, dy) < 3) return;
	drag.moved = true;
	if (k === "north" || k === "solar") {
		const u = ((x - q.left - q.width / 2) * 212) / q.width,
			v = ((y - q.top - q.height / 2) * 212) / q.height;
		const a = ((Math.atan2(u, -v) * 180) / Math.PI + 360) % 360;
		if (k === "north")
			return preview(I.change(old, "north", Math.round(a) % 360));
		const radius = Math.hypot(u, v),
			h = clamp(
				radius <= 64 ? 90 * (1 - radius / 64) : (64 - radius) * 3,
				-90,
				90,
			);
		return preview(S.point(old, a, h));
	}
	if (k === "siteNorth" && p) {
		const rect = stage.getBoundingClientRect();
		let nearest = 0,
			best = Infinity;
		for (let i = 0; i < 360; i++) {
			const a = (i * Math.PI) / 180,
				[u, v] = p.at([Math.sin(a), 0, -Math.cos(a)], 0.99);
			const distance = Math.hypot(x - rect.left - u, y - rect.top - v);
			if (distance < best) {
				nearest = i;
				best = distance;
			}
		}
		return preview(I.change(old, "north", nearest));
	}
	if ((k === "heading" || k === "siteNorth") && !p) return;
	if (k === "heading" && p) {
		const s = stage.getBoundingClientRect();
		const markers = Array.from({ length: 360 }, (_, i) => {
			const v = p.at(S.vector(old, i, 0));
			return Math.hypot(x - s.left - v[0], y - s.top - v[1]);
		});
		return preview(S.point(old, markers.indexOf(Math.min(...markers)), drag.h));
	}
	if (k === "year")
		return preview(
			at(
				old,
				jan(t.y) +
					day *
						clamp(
							Math.floor(((((x - q.left) / q.width) * 300 - 6) / 288) * t.days),
							0,
							t.days - 1,
						) +
					60 * t.minute +
					t.seconds,
			),
		);
	if (k === "aim")
		return preview(
			S.point(
				old,
				(drag.a + ((dx * 0.8) % 360) + 360) % 360,
				clamp(drag.h - dy * 0.6, -89, 90),
			),
		);
	let m = t.minute;
	if (k === "dial") {
		const a = x - q.left - q.width / 2,
			b = y - q.top - q.height / 2;
		if (Math.hypot(a, b) < q.width * 0.16) return;
		m = (Math.round((Math.atan2(a, -b) * 720) / Math.PI) + 720 + 1440) % 1440;
	} else if (k === "tape")
		m = clamp(Math.round((((x - q.left) / q.width) * 300 - 6) * 5), 0, 1439);
	else if (p) m = nearest(k, x, y);
	drag.minute = m;
	if (m !== r.time.minute) preview(at(old, t.base + m * 60));
}
document.addEventListener("pointerdown", (e) => {
	document.body.classList.remove("keyboard");
	if (modal.open) return;
	if (drag) {
		e.preventDefault();
		return;
	}
	if (
		!pop.hidden &&
		!pop.contains(e.target) &&
		e.target.closest("canvas,#guide")
	) {
		hide();
		trigger?.focus();
		e.preventDefault();
		return;
	}
	if (playback && !e.target.closest("#playSky")) finish();
	if (!pop.hidden && !pop.contains(e.target)) hide();

	if (e.target.closest("#gallery")) {
		west.pick(e);
		return;
	}
	const el = e.target.closest("[data-drag],canvas,[data-scale]");
	if (!el || e.button === 2) return;
	const q = el.getBoundingClientRect(),
		x = e.clientX - q.left,
		y = e.clientY - q.top;
	let k = el.dataset.drag || (el.dataset.scale ? "range" : "pick");
	if (e.button === 1) k = e.shiftKey ? "pan" : e.ctrlKey ? "zoom" : "orbit";
	else if (k === "pick") {
		if (positioning) {
			const ok = w.place(false, [x, y]);
			if (ok) {
				positioning = false;
				say("Compass placed");
			} else say("Choose more open floor space");
			draw();
			return;
		}
		if (tool === "pan" || e.shiftKey) k = "pan";
		else if (tool === "move" && selected && w.hit(x, y)) k = "move";
	}
	const sky = !["orbit", "pan", "zoom", "pick", "move"].includes(k);
	drag = {
		id: e.pointerId,
		before: state(),
		start: k === "move" ? w.onGround(x, y, 0) : null,
		hit: k === "pick" && w.hit(x, y),
		body: el.dataset.body,
		kind: k,
		sky,
		old: source,
		q: el.getBoundingClientRect(),
		x: e.clientX,
		y: e.clientY,
		minute: r.time.minute,
		a: r.sun.azimuthDegrees,
		h: r.sun.altitudeDegrees,
		axis: el.id === "axis",
	};
	if (k === "range") return;
	e.preventDefault();
	if (el.hasAttribute("tabindex")) el.focus({ preventScroll: true });
	(el.closest("#guide") || el).setPointerCapture(e.pointerId);
	if (sky && !drag.body) move(e);
	else if (drag.body) draw();
});
function end(cancel) {
	if (!drag) return;
	let d = drag;
	drag = null;
	if (d.kind === "pick" && !cancel && !d.moved) {
		selected = d.hit;
		tool = "select";
		layout();
	}
	if (d.kind === "move") {
		if (cancel) writePosition(d.before.positions[which]);
		else record(d.before);
	}
	if (cancel && d.sky) {
		display = d.before.display;
		if (d.kind === "range") hide();
		preview(d.old);
		return;
	}
	if (d.body && d.sky && !d.moved) {
		draw();
		open(d.body, $("#gtime"));
		return;
	}
	if (d.sky) record(d.before);
	if (d.axis && !cancel && !d.moved) w.nav(45, 0, "orbit");
	sync();
}
document.addEventListener("pointermove", move);
document.addEventListener("pointerup", (e) => {
	if (e.pointerId === drag?.id) end(false);
});
document.addEventListener("pointercancel", () => end(true));
window.addEventListener("blur", () => {
	end(true);
	if (playback) finish(true);
	positioning = false;
	draw();
});
document.addEventListener("lostpointercapture", (e) => {
	if (drag && drag.id === e.pointerId) end(true);
});
stage.addEventListener(
	"wheel",
	(e) => {
		e.preventDefault();
		if (!drag) {
			w.nav(Math.exp(-clamp(e.deltaY, -150, 150) * 0.002), 0, "zoom");
			draw();
		}
	},
	{ passive: false },
);
document.addEventListener("keydown", (e) => {
	document.body.classList.add("keyboard");
	if (modal.open) return;
	if (playback) {
		if (e.key !== "Escape" && e.key !== " ") return;
		e.preventDefault();
		finish(e.key === "Escape");
		return;
	}
	if (e.key === "Escape") {
		if (drag) end(true);
		else if (active) {
			hide();
			trigger?.focus();
		} else if (positioning || tool !== "select") {
			positioning = false;
			tool = "select";
			layout();
		} else if (ground) command("ground");
		else if (card === "open") command("dismiss");
		else if (selected) command("deselect");
		return;
	}
	if (e.target.matches("input") || drag) return;
	if (active && !pop.contains(e.target)) hide();
	if (
		!active &&
		selected &&
		which !== 4 &&
		!e.metaKey &&
		!e.ctrlKey &&
		e.key.toLowerCase() === "g"
	) {
		command("move");
		return;
	}
	if (
		tool === "move" &&
		selected &&
		!active &&
		e.key.startsWith("Arrow") &&
		!e.target.matches("[role=slider]")
	) {
		e.preventDefault();
		const old = state(),
			[x, , z] = positions[which];
		writePosition([
			x + (e.key === "ArrowLeft" ? 0.1 : e.key === "ArrowRight" ? -0.1 : 0),
			0,
			z + (e.key === "ArrowDown" ? -0.1 : e.key === "ArrowUp" ? 0.1 : 0),
		]);
		record(old);
		sync();
		return;
	}
	if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
		e.preventDefault();
		undo(e.shiftKey);
		return;
	}
	if (e.target.matches("[role=slider]") && e.key.startsWith("Arrow")) {
		e.preventDefault();
		const delta = (/Right|Up/.test(e.key) ? 1 : -1) * (e.shiftKey ? 15 : 1);
		apply(
			at(
				source,
				e.target.dataset.drag === "year"
					? r.time.t + delta * day
					: r.time.base + ((r.time.minute + delta + 1440) % 1440) * 60,
			),
			true,
		);
	}
});
layout(true);
sync();
new ResizeObserver(() => {
	if (drag) end(true);
	w.view();
	draw();
	if (active && trigger) placePanel(trigger, active);
}).observe(stage);
