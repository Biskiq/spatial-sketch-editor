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
let source = S.initial(),
	r = S.read(source),
	past = [],
	future = [],
	mode = innerWidth < 510 && innerHeight < 740 ? "Ground" : "Both",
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
];
const ex = [
	["Afternoon", 0, "09-19T16:40", 1],
	["Civil twilight", 0, "09-19T19:38", 1],
	["Full moon", 0, "09-26T23:00", 0],
	["New moon", 0, "09-11T23:00", 0],
	["First quarter", 0, "06-21T19:00", 0],
	["Midnight sun", 1, "06-21T00:00", 1],
	["Polar winter", 1, "12-21T12:00", 0],
	["Summer rain", 5, "12-21T14:00", 3],
];
function tiles() {
	return S.kinds
		.map(
			(k, i) =>
				'<button data-weather="' +
				i +
				'" aria-pressed="' +
				(i === r.weather) +
				'">' +
				M.weatherTile(i) +
				k +
				"</button>",
		)
		.join("");
}
function draw(reset = false) {
	w.paint(r, paper);
	p = mode === "Card" ? null : w.place(reset);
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
	$("#recenter span").textContent = p ? "Recenter" : "Find space";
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
		: mode !== "Card" && !p
			? "Compass tucked away · Use the strip or frame the scene"
			: mode === "Card"
				? "Drag the rim for time · Drag the daylight curve for date"
				: r.art
					? "Sun pinned · Drag the rim for bearing or the Sun for height · Dashed amber shows the natural path"
					: "Drag a path for time   ·   Drag the scene to orbit   ·   Shift to pan   ·   Scroll to zoom";
}
function sync() {
	const { time: t, sun, moon, art } = r,
		place = S.siteName(source),
		f = Math.round(100 * r.f) + "%",
		z = offset(source.instant.offsetMinutes);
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
		Math.abs(source.site.latitude) +
		"° " +
		(source.site.latitude >= 0 ? "N" : "S") +
		" &nbsp; " +
		Math.abs(source.site.longitude) +
		"° " +
		(source.site.longitude >= 0 ? "E" : "W") +
		"</small></span><em>" +
		z +
		"</em> ›";
	$("#weather").textContent = S.kinds[r.weather] + "  ›";
	$("aside .tiles").innerHTML = tiles();
	$("#gtime").textContent = clock(t.minute);
	$(".tape").innerHTML = M.tape(r);
	$("#gdate").innerHTML = calendar + date(t, true);
	$("#gplace").innerHTML = pin + "<span>" + place + "</span>";
	$("#gweather").innerHTML = cloud + "<span>" + S.kinds[r.weather] + "</span>";
	$("#gart").innerHTML = icons(
		art ? "@edit<span>Pinned</span>" : "@nature<span>Natural</span>",
	);
	$("#gart").classList.toggle("pin", art);
	for (let [id, title] of Object.entries({
		gplace: place + " · " + z,
		gweather: S.kinds[r.weather],
		gart: art ? "Artistic · Sun pinned" : "Natural · Artistic controls",
		gtime: r.desc + " · " + r.phase + " " + f,
		gdate: date(t),
	}))
		$("#" + id).title = title;
	for (let el of all("svg[role=slider]:not(.bearing)")) {
		const yr = el.dataset.drag === "year";
		el.setAttribute("aria-valuemax", yr ? t.days : 1439);
		el.setAttribute("aria-valuemin", yr ? 1 : 0);
		el.setAttribute("aria-valuenow", yr ? t.index + 1 : t.minute);
		el.setAttribute("aria-valuetext", yr ? date(t) : clock(t.minute));
	}
	$("[data-action=natural]").setAttribute("aria-pressed", !art);
	$(".modes [data-pop=art]").setAttribute("aria-pressed", art);
	$("[data-action=undo]").disabled = !past.length;
	$("[data-action=redo]").disabled = !future.length;
	if (active === "date" || active === "art") {
		const yr = $("#pop [data-drag=year]");
		if (yr) yr.innerHTML = M.yearBar(r);
		if ($("#civil")) {
			$("#civil").value = t.date;
			const light =
				r.paths.sun.slice(0, -1).filter((v) => v.h >= 0).length * 10;
			$("#duration").textContent =
				light === 0
					? "No Sun above the sampled horizon"
					: light === 1440
						? "Sun up all day"
						: "≈ " +
							Math.floor(light / 60) +
							" h " +
							(light % 60) +
							" min of daylight";
		}
		if ($(".bearing")) {
			$("#bearingBox").innerHTML = M.bearing(r);
			if (drag?.kind !== "range") {
				const inputs = all("[data-range]");
				inputs[0].value = r.sun.azimuthDegrees;
				inputs[1].value = r.sun.altitudeDegrees;
			}
		}
		if ($("#angles"))
			$("#angles").textContent =
				deg(r.sun.azimuthDegrees) + " / " + deg(r.sun.altitudeDegrees);
	}
	draw();
}
function layout() {
	$("main").dataset.view = mode;
	$("aside").hidden = mode === "Ground";
	$("#dock").hidden = $("#recenter").hidden = mode === "Card";
	stage.dataset.sky = mode !== "Card";
	all("[data-view]").forEach((b) =>
		b.setAttribute("aria-pressed", b.dataset.view === mode),
	);
	w.view();
	draw(true);
}
function preview(next) {
	source = next;
	r = S.read(source);
	sync();
}
function record(old) {
	if (JSON.stringify(source) !== JSON.stringify(old)) {
		past.push(old);
		future = [];
	}
}
function apply(next, stay = false) {
	let old = source;
	source = next;
	record(old);
	if (!stay) hide();
	preview(next);
}
function undo(redo) {
	const a = redo ? future : past,
		b = redo ? past : future;
	if (!a.length) return;
	hide();
	b.push(source);
	preview(a.pop());
}
function hide() {
	active = null;
	pop.hidden = true;
	pop.innerHTML = "";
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
function open(name, b) {
	if (name === "study") {
		hide();
		$(".pages").innerHTML =
			"<h2>Three ways to read the same sky</h2><p>" +
			S.siteName(source) +
			" · " +
			date(r.time) +
			" · " +
			clock(r.time.minute) +
			" · Natural tracks" +
			(r.art ? " · Sun pinned" : "") +
			'</p><div class="directions">' +
			M.directions(r) +
			"</div><h2>One sky, two ways to work</h2><details open><summary>Try the horizon clock</summary><p>In Card, turn the rim or click the time. Gold tracks the Sun above the horizon. Rose and violet mark twilight. Blue dots follow the Moon above the horizon. Sweep the year beneath it to compare daylight at a fixed local hour. Select a body for bearings and readings.</p></details><details><summary>Try the ground</summary><p>Choose Ground. Pull the amber or dashed blue arc to move through that body’s day. Click a body for details. The compass stays on the ground. Drag empty space to orbit, Shift-drag to pan. If the compass would cover the model, use Recenter or Frame. The lower strip always offers a full day, season, site, weather and pinning.</p></details><details><summary>Compare Natural and Artistic</summary><p>Pin the Sun, then change the hour. The Sun stays in world space while the Moon moves. The dotted solar track and hour colours keep the natural reference. Return to Natural to release the pin. Undo restores one gesture at a time.</p></details><details><summary>What is real here?</summary><p>Biskiq’s geographic evaluator supplies the directions, phase, spectral direct light and cloud attenuation. Colours, cloud artwork, ambient light and the model are illustrative. The dial is a landscape miniature. Its pictorial sky is not a bearing map. Readings use the geometric horizon, not local obstructions. No project writes.</p></details>";
		modal.showModal();
		return;
	}
	trigger = b;
	active = name;
	const t = r.time,
		site = source.site,
		a = r.sun.azimuthDegrees,
		h = r.sun.altitudeDegrees;
	let title = "",
		html = "";
	if (name === "play") {
		title = "Preview motion";
		html =
			option("Play one day", "day", "Fixed date") +
			option("Play one year", "year", "Fixed local hour") +
			"<p>Pause to keep a moment. Esc returns to the start. A full cycle restores the starting sky.</p>";
	}
	if (name === "scene") {
		title = "Stage context";
		html =
			scenes.map((s, i) => option(s, i, "", which === i)).join("") +
			option("Sky examples", "examples", "8 moments");
	}
	if (name === "examples") {
		title = "Sky examples";
		html =
			"<p>Replace the scene’s sky with a Natural starting point. Undo returns to your edits.</p>" +
			ex
				.map(([label, i, d], j) =>
					option(label, j, S.sites[i][0] + " · " + d.slice(6)),
				)
				.join("");
	}
	if (name === "time") {
		title = "Local time";
		html =
			'<div class="row"><input class="big" id="exactTime" aria-label="Local time" type="time" value="' +
			clock(t.minute) +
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
			'%</p><button class="primary" data-action="time">Set time</button>';
	}
	if (name === "date") {
		title = "Date & season";
		html =
			'<label>Local date<input type="date" id="civil" min="1901-01-01" max="2099-12-31" value="' +
			t.date +
			'"></label><svg viewBox="-6 0 300 46" data-drag="year" tabindex="0" role="slider" aria-label="Day of year">' +
			M.yearBar(r) +
			"</svg><p>Drag to keep " +
			clock(t.minute) +
			' fixed. The curve shows approximate daylight duration.</p><p><b id="duration"></b></p><div class="row">' +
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
	if (name === "weather") {
		title = "Weather";
		html =
			'<div class="tiles">' +
			tiles() +
			"</div><p>Weather changes the light reaching the scene. The paths stay in place.</p><small>" +
			(source.clouds
				? "Cloud cover " +
					Math.round(source.clouds.coverage * 100) +
					"% · Optical depth " +
					source.clouds.opticalDepth +
					(r.weather === 3 ? " · Rain 72%" : "")
				: "Clear atmosphere · No cloud layer") +
			"</small>";
	}
	if (name === "place") {
		title = "Location";
		html =
			"<p>Choosing a city keeps local time. Changing the fixed UTC offset alone keeps the instant. No automatic daylight saving.</p>" +
			S.sites
				.map(([city, c, , , , z], i) =>
					option(city, i, c + " · " + offset(z), city === S.siteName(source)),
				)
				.join("") +
			'<div class="rule"></div>' +
			field("Latitude °", "lat", site.latitude, -90, 90, "any") +
			field("Longitude ° E", "lon", site.longitude, -180, 179.99999, "any") +
			field("Elevation m", "elev", site.elevation, -400, 8000, "any") +
			field(
				"UTC offset in minutes",
				"off",
				source.instant.offsetMinutes,
				-720,
				840,
				1,
			) +
			field(
				"Site north from −Z °",
				"north",
				site.northBearing,
				0,
				359.999,
				"any",
			) +
			'<button class="primary" data-action="place">Apply coordinates</button>';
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
				: "The clock band shows natural daylight. Pin a direction in Artistic to depart from the path.") +
			"</p>" +
			option("Date & season", "date", "›");
	}
	if (name === "art") {
		title = r.art ? "Artistic · Sun pinned" : "Artistic sunlight";
		html =
			"<p>" +
			(r.art
				? "The Sun stays fixed as time moves the Moon. " +
					(mode === "Card"
						? "Use the compass and altitude control to aim it."
						: "Turn the ground rim for bearing or drag the Sun for height.") +
					""
				: "Pin a world direction for the Sun. Date and time will still govern the Moon.") +
			'</p><b id="angles">' +
			deg(a) +
			" / " +
			deg(h) +
			"</b>" +
			(r.art
				? '<div id="bearingBox">' +
					M.bearing(r) +
					"</div><small>Drag the red point to aim the Sun</small>" +
					["Azimuth from site north", "Altitude"]
						.map(
							(label, i) =>
								"<label>" +
								label +
								'</label><input type="range" aria-label="' +
								label +
								'" data-range="' +
								i +
								'" min="' +
								(i ? -89 : 0) +
								'" max="' +
								(i ? 90 : 359.9) +
								'" step=".1" value="' +
								(i ? h : a) +
								'">',
						)
						.join("") +
					'<button class="primary" data-action="natural">Return to Natural</button>'
				: '<button class="primary" data-action="pin">Pin current direction</button>');
	}
	pop.innerHTML =
		'<div class="cap"><h1 id="popTitle">' +
		title +
		"</h1>" +
		icons('<button data-action="close" title="Close">@close</button>') +
		'</div><div class="content">' +
		html +
		"</div>";
	pop.hidden = false;
	pop.scrollTop = 0;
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
	if (name === "time") $("#exactTime").focus();
	if (name === "place" && innerWidth >= 940)
		pop.style.left = innerWidth - pop.offsetWidth - 10 + "px";
	if (name === "art" && r.art && q.left > innerWidth - 400 && innerWidth > 820)
		pop.style.left = innerWidth - pop.offsetWidth - 12 + "px";
	if (name === "art" && r.art && b.closest("aside"))
		pop.style.top = clamp(85, 6, innerHeight - pop.offsetHeight - 6) + "px";
	if (name === "art" && r.art && b.closest("aside") && innerHeight < 610)
		pop.style.top = "8px";
}
function run(kind) {
	hide();
	const old = source,
		t = local(old),
		start = performance.now();
	playback = { old, kind, start, frame: 0 };
	const b = $("#playSky");
	b.classList.add("active");
	b.innerHTML = icons("@stop Pause");
	b.title = "Pause and keep this moment";
	const tick = (now) => {
		if (!playback) return;
		const f = (now - start) / (kind === "day" ? 16500 : 24000);
		if (f >= 1) {
			finish(true);
			return;
		}
		const next =
			kind === "day"
				? at(old, t.base + 60 * ((t.minute + Math.floor(f * 1440)) % 1440))
				: at(
						old,
						jan(t.y) +
							day * ((t.index + Math.floor(t.days * f)) % t.days) +
							60 * t.minute,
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
	b.innerHTML = icons("@play");
	b.title = "Play one day or year";
	if (cancel) preview(old);
	else {
		record(old);
		sync();
	}
}
function command(action) {
	switch (action) {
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
			apply(make(source, { artistic: { sunDirection: r.sun.direction } }));
			open("art", trigger);
			break;
		case "paper":
			paper = !paper;
			$("#paper").textContent = paper ? "Paper" : "Living";
			draw();
			break;
		case "recenter":
			draw(true);
			if (!p) {
				w.frame();
				draw(true);
				if (!p)
					$("#hint").textContent =
						"No clear patch · Use the time strip or open Ground";
			}
			break;
		case "grid":
			w.toggleGrid();
			draw();
			break;
		case "frame":
			w.frame();
			draw();
			break;
		case "plus":
		case "minus":
			w.nav(action === "plus" ? 1.18 : 1 / 1.18, 0, "zoom");
			draw();
			break;
		case "time":
			if ($("#exactTime").value)
				apply(at(source, r.time.base + val("exactTime") / 1000));
			break;
		case "place":
			for (const el of all("#pop input")) if (!el.reportValidity()) return;
			apply(
				at(
					make(source, {
						site: {
							latitude: val("lat"),
							longitude: val("lon"),
							northBearing: val("north"),
							elevation: val("elev"),
						},
					}),
					r.time.t,
					val("off"),
				),
			);
			break;
	}
}
document.addEventListener("click", (e) => {
	const b = e.target.closest("button");
	if (!b) return;
	const d = b.dataset;
	if (playback && d.action !== "play") finish();
	if (d.view) {
		hide();
		mode = d.view;
		layout();
	}
	if (d.pop) open(d.pop, b);
	if (d.action) command(d.action);
	if (d.weather) apply(make(source, { clouds: S.weather(+d.weather) }));
	if (d.days) apply(at(source, r.time.t + day * d.days), true);
	if (d.step) {
		const n = val("exactTime") / 60000;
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
			w.frame(i);
			hide();
			draw();
		}
		if (active === "place")
			apply(
				at(
					make(source, {
						site: { ...S.siteAt(i), northBearing: source.site.northBearing },
					}),
					r.time.t,
					S.sites[i][5],
				),
			);
		if (active === "examples") {
			let [, j, t, c] = ex[i];
			apply(
				at(
					make(S.initial(), { site: S.siteAt(j), clouds: S.weather(c) }),
					Date.parse("2026-" + t + "Z") / 1000,
					S.sites[j][5],
				),
			);
		}
	}
});
pop.addEventListener("keydown", (e) => {
	if (e.key === "Enter" && e.target.id === "exactTime") command("time");
});
pop.addEventListener("change", (e) => {
	if (e.target.id === "civil" && e.target.value && e.target.reportValidity())
		apply(at(source, val("civil") / 1000 + r.time.minute * 60), true);
});
function aim() {
	return S.point(source, ...all("[data-range]").map((el) => +el.value));
}
pop.addEventListener("input", (e) => {
	if (e.target.dataset.range) {
		if (drag) preview(aim());
		else apply(aim(), true);
	}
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
	if (!drag.sky) {
		w.nav(dx, dy, k);
		drag.x = x;
		drag.y = y;
		drag.moved = true;
		draw();
		return;
	}
	if (drag.body && !drag.moved && Math.hypot(dx, dy) < 3) return;
	drag.moved = true;
	if (k === "bearing") {
		const a =
			(Math.atan2(x - q.left - q.width / 2, -(y - q.top - q.height / 2)) *
				180) /
			Math.PI;
		return preview(S.point(old, (a + 360) % 360, drag.h));
	}
	if (k === "heading" && !p) return;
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
					60 * t.minute,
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
	if (drag || modal.open) return;
	if (playback && !e.target.closest("#playSky")) finish();
	if (!pop.hidden && !pop.contains(e.target)) hide();
	const el = e.target.closest("[data-drag],canvas,[data-range]");
	if (!el || e.button === 2) return;
	let k =
		el.dataset.drag ||
		(el.dataset.range ? "range" : e.shiftKey ? "pan" : "orbit");
	if (e.button === 1) k = e.shiftKey ? "pan" : "orbit";
	const sky = !["orbit", "pan"].includes(k);
	drag = {
		id: e.pointerId,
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
	(el.closest("#guide,#bearingBox") || el).setPointerCapture(e.pointerId);
	if (sky && !drag.body) move(e);
	else if (drag.body) draw();
});
function end(cancel) {
	if (!drag) return;
	let d = drag;
	drag = null;
	if (cancel && d.sky) {
		if (d.kind === "range") hide();
		preview(d.old);
		return;
	}
	if (d.body && !d.moved) {
		draw();
		open(d.body, $("#gtime"));
		return;
	}
	if (d.sky) record(d.old);
	if (d.axis && !d.moved) w.nav(45, 0, "orbit");
	sync();
}
document.addEventListener("pointermove", move);
document.addEventListener("pointerup", (e) => {
	if (e.pointerId === drag?.id) end(false);
});
document.addEventListener("pointercancel", () => end(true));
window.addEventListener("blur", () => end(true));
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
	if (modal.open) return;
	if (playback) {
		finish(e.key === "Escape");
		return;
	}
	if (e.key === "Escape") {
		if (drag) end(true);
		else {
			hide();
			trigger?.focus();
		}
		return;
	}
	if (e.target.matches("input") || drag) return;
	if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
		e.preventDefault();
		undo(e.shiftKey);
		return;
	}
	if (e.target.matches(".bearing") && e.key.startsWith("Arrow")) {
		e.preventDefault();
		apply(
			S.point(
				source,
				(360 + r.sun.azimuthDegrees + (/Right|Up/.test(e.key) ? 1 : -1)) % 360,
				r.sun.altitudeDegrees,
			),
			true,
		);
		$(".bearing").focus();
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
layout();
sync();
new ResizeObserver(() => {
	w.view();
	draw(true);
}).observe(stage);
