import * as S from "./sky";
import { sun } from "./marks";
import {
	hazeOfAerosolOpticalDepth,
	aerosolOpticalDepthOfHaze,
} from "@portfolio/project-model/units";
const seq = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");
const rad = Math.PI / 180;
const round = (n) => Number(n.toFixed(1));
const action = (id, label, extra = "") =>
	'<button data-action="' + id + '" ' + extra + ">" + label + "</button>";
const spin = (a, marks) => '<g transform="rotate(' + a + ')">' + marks + "</g>";
const at = (x, y, marks) =>
	'<g transform="translate(' + x + " " + y + ')">' + marks + "</g>";
const dot = (x, y, r, c) =>
	'<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '"/>';
const svg = (w, h, body) =>
	'<svg viewBox="0 0 ' +
	w +
	" " +
	h +
	'" aria-hidden="true">' +
	body +
	"</svg>";
const tick = (n, r, major, c) =>
	seq(n, (i) =>
		spin(
			(i * 360) / n,
			'<path d="M0 -' +
				r +
				"v" +
				(i % major ? 3 : 7) +
				'" stroke="' +
				c +
				'" stroke-width="' +
				(i % major ? 0.65 : 1.35) +
				'"/>',
		),
	);
const readout = (key, label, min, max, step, unit) =>
	'<label class="precise">' +
	label +
	'<span><input type="number" data-exact="' +
	key +
	'" aria-label="Exact ' +
	label +
	'" min="' +
	min +
	'" max="' +
	max +
	'" step="' +
	step +
	'">' +
	unit +
	"</span></label>";
const track = (key, label, min, max, step, unit, from, to) =>
	'<div class="track ' +
	key +
	'">' +
	readout(key, label, min, key === "density" ? 100 : max, step, unit) +
	'<input type="range" data-scale="' +
	key +
	'" aria-label="' +
	label +
	'" min="' +
	min +
	'" max="' +
	max +
	'" step="' +
	step +
	'"><small><span>' +
	from +
	"</span>" +
	to +
	"</small></div>";
const tab = (key, label, pressed) =>
	action(key, label, 'aria-pressed="' + pressed + '"');
const compass = (a, orient) =>
	tick(72, 94, 3, "#dce6d6") +
	seq(4, (i) =>
		at(
			78 * Math.sin(i * 90 * rad),
			-78 * Math.cos(i * 90 * rad) + 4,
			'<text fill="#faf3db" text-anchor="middle" font-size="11">' +
				(orient ? ["−Z", "+X", "+Z", "−X"][i] : "NESW"[i]) +
				"</text>",
		),
	) +
	spin(
		a,
		'<path d="M0 0V-94" stroke="#ffc975" stroke-width="1.5"/><path d="M-5 -90L0 -99L5 -90L0 -85Z" fill="#ffb652"/>',
	);

export function manual(r) {
	const a = r.sun.azimuthDegrees,
		h = r.sun.altitudeDegrees;
	const n = naturalSun(r);
	const radius = (v) => (v >= 0 ? 64 * (1 - v / 90) : 64 - v / 3);
	return svg(
		212,
		212,
		at(
			106,
			106,
			dot(0, 0, 102, "#cdb682") +
				dot(0, 0, 100, "#15382f") +
				dot(0, 0, 65, "#345849") +
				'<path d="M-64 0H64M0 -64V64" stroke="#87a493" stroke-width=".5"/>' +
				[0, 30, 60, 90]
					.map(
						(x) =>
							'<circle r="' +
							radius(x) +
							'" fill="none" stroke="' +
							(x ? "#89a593" : "#f6e9be") +
							'" stroke-width="' +
							(x ? 0.6 : 1.2) +
							'"/>',
					)
					.join("") +
				'<text x="-6" y="-52" text-anchor="end" font-size="7" fill="#fff5d0">0°</text><text y="3" text-anchor="middle" fill="#eff1cf" font-size="8">90°</text>' +
				compass(a, false) +
				spin(
					n.azimuthDegrees,
					'<circle cy="' +
						-radius(n.altitudeDegrees) +
						'" r="7" stroke="#fff" stroke-dasharray="2 2" stroke-width="1.6" fill="none"/>',
				) +
				spin(
					a,
					at(
						0,
						-radius(h),
						dot(0, 0, 17, "#ffbe4636") +
							sun(9) +
							(r.art ? dot(0, 0, 3, "#8a3937") : ""),
					),
				),
		),
	);
}
export function northMap(r) {
	const a = r.s.site.northBearing;
	return svg(
		212,
		212,
		at(
			106,
			106,
			dot(0, 0, 101, "#183c32") +
				dot(0, 0, 65, "#eee7cf") +
				'<g stroke="#a4ac90" stroke-width=".6">' +
				seq(
					9,
					(i) =>
						'<path d="M-44 ' +
						(i * 11 - 44) +
						"h88M" +
						(i * 11 - 44) +
						' -44v88"/>',
				) +
				"</g>" +
				'<path d="M-32 10V-28H36V25H18V-11H-13V10Z" fill="#798875"/><path d="M-30 8V-26H34V23H20V-13H-15V8Z" fill="#fff9e8"/>' +
				compass(a, true) +
				spin(
					a,
					'<path d="M-6 0L0 -65L6 0L0 35Z" fill="#faf4dd" stroke="#254838"/><path d="M-6 0L0 -65L6 0Z" fill="#b3493e"/><text y="-59" fill="#fff" font-size="10" text-anchor="middle">N</text>',
				) +
				dot(0, 0, 4, "#17382f") +
				spin(a + r.sun.azimuthDegrees, at(0, -46, sun(6))),
		),
	);
}
export function values(r, display) {
	const c = r.s.clouds;
	return {
		bearing: Math.min(359.9, round(r.sun.azimuthDegrees)),
		altitude: round(r.sun.altitudeDegrees),
		strength: Math.round((r.s.artistic?.sunGain ?? 1) * 100),
		north: r.s.site.northBearing,
		coverage: Math.round((c?.coverage ?? 0) * 100),
		density: c?.opticalDepth ?? 0,
		rain: Math.round((c?.precipitation ?? 0) * 100),
		haze: Math.round(
			hazeOfAerosolOpticalDepth(r.s.atmosphere.aerosolOpticalDepth) * 100,
		),
		ev: display.ev ?? 0,
	};
}
export function change(s, key, value) {
	if (key === "north")
		return S.make(s, { site: { ...s.site, northBearing: value } });
	if (key === "haze")
		return S.make(s, {
			atmosphere: {
				...s.atmosphere,
				aerosolOpticalDepth: aerosolOpticalDepthOfHaze(value / 100),
			},
		});
	if (key === "strength") return S.custom(s, "sunGain", value / 100);
	if (key === "bearing" || key === "altitude") {
		const sun = S.read(s).sun;
		return S.point(
			s,
			key === "bearing" ? value : sun.azimuthDegrees,
			key === "altitude" ? value : sun.altitudeDegrees,
		);
	}
	const clouds = { ...(s.clouds ?? S.weather(1)) };
	if (key === "density") clouds.opticalDepth = value;
	else if (key === "coverage") clouds.coverage = value / 100;
	else if (key === "rain") clouds.precipitation = value / 100;
	else throw new Error("Unknown weather adjustment");
	return S.make(s, { clouds });
}
export function atmosphere(v) {
	return svg(
		294,
		92,
		'<defs><linearGradient id="air" x2="0" y2="1"><stop stop-color="#498cb2"/><stop offset="1" stop-color="#ffe0ae"/></linearGradient></defs><rect width="294" height="92" fill="url(#air)"/>' +
			dot(213, 26, 23, "#fff4c755") +
			dot(213, 26, 14, "#fff8d7") +
			'<path d="M0 50L49 27L77 46L115 30L163 58L256 27L294 45V92H0Z" fill="#6a9297"/><path d="M0 47L90 69L171 48L265 64L294 59V92H0Z" fill="#467673"/>' +
			'<rect width="294" height="92" fill="#f8ecd7" opacity="' +
			v.haze / 111 +
			'"/>' +
			'<g opacity="' +
			Math.min(0.98, 0.2 + Math.sqrt(v.density) * 0.24) +
			'">' +
			seq(Math.round(v.coverage * 0.32), (i) =>
				at(
					((i * 103) % 332) - 19,
					13 + ((i * 13) % 29),
					'<path d="M-38 0Q-34 -9 -17 -7Q-1 -30 15 -10Q35 -13 37 0Z" fill="' +
						(i % 3 === 1 ? "#d8ded7" : "#fffaec") +
						'"/>',
				),
			) +
			"</g>" +
			'<rect width="294" height="92" fill="#334458" opacity="' +
			(Math.min(1, v.density / 15) * v.coverage) / 150 +
			'"/>' +
			seq(
				Math.round(v.rain * 0.85),
				(i) =>
					'<path d="M' +
					((i * 137) % 302) +
					" " +
					(39 + ((i * 27) % 48)) +
					'l-3 7" stroke="#def5ff" opacity=".8"/>',
			) +
			'<path d="M0 64Q63 92 136 84T294 59V92H0Z" fill="#224d40"/>' +
			seq(26, (i) =>
				at(
					(i * 11) % 74,
					87 + (i % 5),
					'<path d="M-7 0L0 -' +
						(13 + ((i * 17) % 27)) +
						'L6 0Z" fill="#14382e"/>',
				),
			),
	);
}
export function panel(name, r, display, tiles) {
	if (name === "weather")
		return [
			"Weather & air",
			'<div class="illustration" id="airView"></div><div class="tiles">' +
				tiles() +
				"</div>" +
				track("coverage", "Cloud cover", 0, 100, 1, "%", "Open", "Overcast") +
				track("density", "Cloud density", 0, 20, 0.01, "", "Thin", "Opaque") +
				track("rain", "Precipitation", 0, 100, 1, "%", "Dry", "Heavy rain") +
				track("haze", "Haze", 0, 100, 1, "%", "Crisp", "Veiled") +
				'<p id="airNote"></p><small>Scene conditions · No weather feed. Distant haze affects the whole sky.</small>',
		];
	if (name === "north")
		return [
			"Site north",
			'<div class="instrument" data-drag="north" id="northMap"></div>' +
				track(
					"north",
					"North bearing",
					0,
					359.9,
					0.1,
					"°",
					"From World −Z",
					"Clockwise",
				) +
				"<p>Turn the red needle to align the sky with the building. The clock and World stay fixed. A pinned Sun keeps its World direction.</p>" +
				action("align", "Align north to −Z"),
		];
	if (name === "art")
		return [
			"Custom sunlight",
			'<div class="instrument" data-drag="solar" id="sunMap"></div><div class="legend" id="reference"></div>' +
				'<p class="help">Drag to aim and pin. The centre is overhead. Beyond the horizon ring the Sun sets.</p>' +
				'<div class="pair angles">' +
				readout("bearing", "Bearing", 0, 359.9, 0.1, "°") +
				readout("altitude", "Altitude", -90, 90, 0.1, "°") +
				"</div>" +
				'<div class="pinrow" id="pins"></div>' +
				track("strength", "Sun strength", 0, 200, 1, "%", "Off", "2×") +
				'<div class="pinrow" id="powerPin"></div><div id="releaseAll"></div>',
		];
	if (name === "exposure")
		return [
			"Display exposure",
			'<div id="meter"></div><div class="pair">' +
				tab("metered", "Metered", display.hold === null) +
				tab("hold", "Held", display.hold !== null) +
				"</div>" +
				"<p>" +
				(display.hold === null
					? "Follow the light. Hold this reading to keep the same display gain as conditions change."
					: "The baseline stays fixed. Return to Metered to follow the sky again.") +
				"</p>" +
				'<div class="subhead">Display response</div><div class="pair">' +
				tab("calibrated", "Calibrated", display.ev === null) +
				tab("spatial", "Spatial", display.ev !== null) +
				"</div>" +
				(display.ev === null
					? "<p>Choose Spatial for exposure compensation.</p>"
					: track("ev", "Compensation", -12, 12, 0.1, " EV", "−12", "+12") +
						action("zero", "Reset compensation")) +
				"<small>Display only · Sun strength and atmosphere stay unchanged.</small>",
		];
}
export function update(name, r, display) {
	const $ = (s) => document.querySelector("#pop " + s);
	const v = values(r, display);
	for (const el of document.querySelectorAll(
		"#pop [data-scale],#pop [data-exact]",
	)) {
		const value = v[el.dataset.scale || el.dataset.exact];
		if (el !== document.activeElement || !el.dataset.exact) el.value = value;
		el.style.setProperty(
			"--amount",
			S.clamp((value - el.min) / (el.max - el.min)) * 100 + "%",
		);
		el.classList.toggle("beyond", value > Number(el.max));
	}
	if (name === "north") $("#northMap").innerHTML = northMap(r);
	if (name === "weather") {
		$("#airView").innerHTML = atmosphere(v);
		$("#airNote").textContent = r.s.clouds
			? "Density is optical depth. More depth lets less direct light through."
			: "Clear sky · Adjusting a cloud control starts a scattered layer.";
		for (const [i, b] of Array.from(
			document.querySelectorAll("#pop [data-weather]"),
		).entries())
			b.setAttribute("aria-pressed", S.recipe(r.s) === i);
	}
	if (name === "art") {
		$("#sunMap").innerHTML = manual(r);
		const n = naturalSun(r);
		$("#reference").textContent =
			"◌  Natural now  ·  " +
			round(n.azimuthDegrees) +
			"° bearing  /  " +
			round(n.altitudeDegrees) +
			"° high";
		const gain = r.s.artistic?.sunGain !== undefined;
		if ($("#pins").dataset.mode !== String(r.custom) + r.art + gain) {
			$("#pins").dataset.mode = String(r.custom) + r.art + gain;
			$("#pins").innerHTML =
				(r.art ? "Direction pinned" : "Follows time") +
				action(
					r.art ? "releaseDirection" : "pin",
					r.art ? "Release direction" : "Pin direction",
				);
			$("#powerPin").innerHTML =
				(gain ? "Strength pinned" : "Natural · 100%") +
				action(
					gain ? "releaseGain" : "gain",
					gain ? "Release strength" : "Pin strength",
				);
			$("#releaseAll").innerHTML = r.custom
				? action("natural", "Release all · Natural")
				: "";
		}
	}
}
export function exposure(m, display) {
	if (!m) return '<div class="waiting">Reading open sky…</div>';
	if (m.error)
		return "<p>Meter unavailable. Keep the current display or try again.</p>";
	const x = (ev) => 14 + 266 * (1 + S.clamp(ev, -20, 0) / 20);
	return (
		svg(
			294,
			78,
			'<defs><linearGradient id="stops">' +
				seq(
					11,
					(i) =>
						'<stop offset="' +
						i / 10 +
						'" stop-color="hsl(45,22%,' +
						(14 + 8 * i) +
						'%)"/>',
				) +
				'</linearGradient></defs><rect width="294" height="78" fill="#18392e" rx="8"/><rect x="14" y="32" rx="2" width="266" height="15" fill="url(#stops)"/>' +
				seq(
					21,
					(i) =>
						'<path d="M' +
						(14 + i * 13.3) +
						" 47v" +
						(i % 5 ? 4 : 8) +
						'" stroke="#c6d3bd"/>',
				) +
				seq(
					5,
					(i) =>
						'<text x="' +
						(14 + i * 66.5) +
						'" y="69" fill="#e3e9cf" font-size="10" text-anchor="middle">' +
						(5 * i - 20) +
						"</text>",
				) +
				at(x(m.ev), 29, '<path d="M-5 -7H5L0 1Z" fill="#ffc663"/>') +
				(display.hold !== null
					? at(
							x(display.hold),
							41,
							'<path d="M0 -11V9" stroke="#ab4642" stroke-width="3"/>',
						)
					: "") +
				'<text x="147" y="15" font-size="10" fill="#fff6da" text-anchor="middle">OPEN SKY  ·  EV</text>',
		) +
		'<div class="legend">Meter ' +
		m.ev.toFixed(1) +
		" EV  ·  " +
		m.lux.toLocaleString("en", { maximumFractionDigits: 2 }) +
		" lx" +
		(display.hold !== null
			? "<br>Held at " + display.hold.toFixed(1) + " EV"
			: "") +
		"</div>"
	);
}

function naturalSun(r) {
	return r.custom ? S.read(S.make(r.s, { artistic: undefined })).sun : r.sun;
}
