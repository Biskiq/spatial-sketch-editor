import { clamp, clock } from "./sky";
export const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("");
const rad = Math.PI / 180;
export const polar = (a, r) => [Math.sin(a * rad) * r, -Math.cos(a * rad) * r];
const P = (m, r) => polar(m / 4 - 180, r),
	ink = "#183d32",
	ivory = "#fff7df",
	blue = "#a9d8f5";
const line = (a, b, c, w = 1, extra = "") =>
	'<path d="M' +
	a +
	" L" +
	b +
	'" stroke="' +
	c +
	'" stroke-width="' +
	w +
	'" ' +
	extra +
	"/>";
const circle = ([x, y], r, c, e = "") =>
	'<circle cx="' +
	x +
	'" cy="' +
	y +
	'" r="' +
	r +
	'" fill="' +
	c +
	'" ' +
	e +
	"/>";
const txt = ([x, y], t, c, n = 10, e = "") =>
	'<text x="' +
	x +
	'" y="' +
	y +
	'" text-anchor="middle" dominant-baseline="central" font-size="' +
	n +
	'" fill="' +
	c +
	'" ' +
	e +
	">" +
	t +
	"</text>";
const group = ([x, y], s, k = 1) =>
	'<g transform="translate(' +
	x +
	" " +
	y +
	") scale(" +
	k +
	')">' +
	s +
	"</g>";
function gradient(id, cols) {
	return (
		'<linearGradient id="' +
		id +
		'" x2="0" y2="1">' +
		cols
			.map(
				(c, i) =>
					'<stop offset="' +
					i / (cols.length - 1) +
					'" stop-color="' +
					c +
					'"/>',
			)
			.join("") +
		"</linearGradient>"
	);
}
export function moon(r, size) {
	const points = seq(41, (i) => {
		let y = (i - 20) / 20;
		return (1 - 2 * r.f) * Math.sqrt(1 - y * y) * size + "," + y * size + " ";
	});
	return (
		circle([0, 0], size, "#263950", 'stroke="#bdd7e8" stroke-width="1.2"') +
		'<g transform="scale(' +
		(r.waxing ? 1 : -1) +
		' 1)"><path fill="#fff5ce" d="M0,' +
		size +
		" A" +
		size +
		"," +
		size +
		" 0 0 0 0," +
		-size +
		" L" +
		points +
		'Z"/></g>'
	);
}
export function sun(size) {
	return (
		seq(12, (i) =>
			line(
				polar(i * 30, size * 1.28),
				polar(i * 30, size * (i % 2 ? 1.52 : 1.88)),
				"#ffbb44",
				1.6,
				'stroke-linecap="round"',
			),
		) + circle([0, 0], size, "#ffb631", 'stroke="#fff5cf" stroke-width="2"')
	);
}
function cloud(x, y, w, c) {
	return group(
		[x, y],
		'<path fill="' +
			c +
			'" d="M-42 0Q-42-4-30-4Q-23-14-12-10C-4-29 16-26 20-11Q32-13 33-6Q45-6 46 0Z"/>',
		w / 86,
	);
}
function pine(x, y, h, c) {
	return group(
		[x, y],
		'<path fill="' +
			c +
			'" d="M-1 1V-6H-11L-5-16H-9L-4-24H-7L0-42L7-24H4L9-16H5L11-6H1V1Z"/>',
		h / 42,
	);
}
export function enamel(r, id) {
	const a = r.sun.altitudeDegrees,
		lit = a >= 0,
		dark = a < -8,
		n = r.weather;
	const colors = dark
		? ["#12203b", "#304670", "#947dac"]
		: n > 1
			? ["#6c8699", "#b8cad0", "#f6dec1"]
			: a > 12
				? ["#5196bb", "#acdbe5", "#ffe1b3"]
				: ["#565990", "#f29883", "#ffdc89"];
	const high = lit ? r.sun : r.moon,
		h = high.altitudeDegrees,
		x = clamp(-Math.sin(high.azimuthDegrees * rad) * 48, -50, 50),
		y = -9 - 60 * Math.sin(h * rad);
	const sky = "url(#" + id + ")";
	return (
		"<defs>" +
		gradient(id, colors) +
		'<clipPath id="cut' +
		id +
		'">' +
		circle([0, 0], 96, "white") +
		'</clipPath></defs><g clip-path="url(#cut' +
		id +
		')">' +
		circle([0, 0], 97, sky) +
		(a < 0
			? seq(50, (i) =>
					circle(
						[Math.sin(i * 12) * 90, Math.cos(i * 3) * 49 - 46],
						i % 4 ? 0.58 : 1,
						"#fffce0",
					),
				)
			: "") +
		(h >= 0
			? group(
					[x, y],
					lit
						? circle([0, 0], 34, "#ffe5a444") +
								circle([0, 0], 23, "#ffe7b055") +
								seq(16, (i) =>
									line(
										polar(i * 22.5, 17),
										polar(i * 22.5, i % 2 ? 21 : 27),
										ivory,
										1,
									),
								) +
								circle([0, 0], 13, ivory)
						: moon(r, 13),
				)
			: "") +
		'<g opacity="' +
		Math.min(0.92, 0.32 + Math.sqrt(r.s.clouds?.opticalDepth ?? 0) * 0.26) +
		'">' +
		seq(Math.round((r.s.clouds?.coverage ?? 0) * 16), (i) =>
			cloud(
				Math.sin(i * 5 + 1) * 84,
				-12 - ((i * 31) % 63),
				i > 4 ? 120 : 30 + i * 9,
				dark ? "#5a6784" : n === 3 ? "#8896a7" : i % 2 ? "#ffdfc3" : "#fffbee",
			),
		) +
		"</g>" +
		'<path fill="' +
		(dark ? "#44537a" : "#8faaa9") +
		'" d="M-110 0L-55-31L-34-20L-19-30L3-12L33-26L44-21L55-30L99-10V32H-110Z"/><path fill="#ffe5c9" opacity=".7" d="M-72-21L-55-31L-41-24L-55-27L-59-24L-62-25ZM23-21L33-26L44-21L34-23L29-21L30-24Z"/>' +
		'<path fill="' +
		(dark ? "#263959" : "#547e7b") +
		'" d="M-99-14Q-60-26-28-5Q-7 8 24-4L91-22V25H-99Z"/><path fill="#203f3d" d="M-100 0L-74-8L-25 8L10 11L67-6L100-4V27H-100Z"/>' +
		seq(42, (i) => {
			const k = (i - 21) * 4.65;
			return pine(
				k,
				17 - Math.abs(k) * 0.25,
				5 + Math.abs(k) * (0.18 + 0.15 * Math.sin(i * 13)),
				"#203f3d",
			);
		}) +
		'<path fill="' +
		(dark ? "#324968" : "#72a19b") +
		'" d="M-110 8H110V48H-110Z"/>' +
		seq(22, (i) =>
			line(
				[Math.cos(i * 45) * 69, 9 + i * 0.89],
				[Math.cos(i * 45) * 69 + 6 + (i % 5) * 3, 9 + i * 0.89],
				"#ffedbd",
				0.7,
				'opacity=".72"',
			),
		) +
		'<path fill="#12352f" d="M-110 9L-52 15L-26 25L27 25L73 14L110 7V108H-110Z"/>' +
		seq(18, (i) =>
			pine(
				(i % 2 ? 1 : -1) * (52 + i * 2.5),
				27 - i * 0.35,
				16 + i * (2 + Math.sin(i * 77)),
				"#12352f",
			),
		) +
		(n === 3
			? seq(46, (i) =>
					line(
						[Math.cos(i * 23) * 89, (-i * 3) % 95],
						[Math.cos(i * 23) * 89 - 2, ((-i * 3) % 95) + 6],
						ivory,
						0.75,
					),
				)
			: "") +
		"</g>"
	);
}
export const bandColor = (h) =>
	h > 0
		? "#ffc060"
		: h > -6
			? "#eb8e72"
			: h > -12
				? "#b48cbe"
				: h > -18
					? "#7e8ab0"
					: "#47647b";
export function dial(r, id = "skyFace") {
	const m = r.time.minute;
	let result =
		circle([0, 0], 149, "#cebc93") +
		circle([0, 0], 147, ink) +
		circle([0, 0], 143, "none", 'stroke="#94a68a" stroke-width=".7"');
	result += seq(144, (i) =>
		line(
			P(i * 10, 141),
			P(i * 10, i % 6 ? (i % 3 ? 138 : 136) : 133),
			i % 6 ? "#95b09b" : ivory,
			i % 6 ? 0.86 : 1.5,
		),
	);
	result += seq(12, (i) =>
		txt(
			P(i * 120, 122),
			String(i * 2).padStart(2, "0"),
			ivory,
			i % 3 ? 10 : 13,
			'font-weight="' + (i % 3 ? 500 : 700) + '"',
		),
	);
	result += seq(144, (i) =>
		line(
			P(i * 10, 108),
			P(i * 10 + 10.6, 108),
			bandColor((r.paths.sun[i].h + r.paths.sun[i + 1].h) / 2),
			6,
		),
	);
	result += seq(144, (i) =>
		r.paths.moon[i].h >= 0 ? circle(P(i * 10, 101), 1.05, blue) : "",
	);
	result +=
		enamel(r, id) +
		circle([0, 0], 96, "none", 'stroke="#dac493" stroke-width="1.5"');
	result +=
		txt(
			[0, 45],
			clock(m),
			ivory,
			31,
			'font-weight="500" letter-spacing="-.7"',
		) +
		txt(
			[0, 70],
			r.art ? "Sun pinned" : r.desc,
			"#c6dbc7",
			11,
			'font-weight="500"',
		);
	return (
		result +
		'<g transform="rotate(' +
		(m / 4 - 180) +
		')"><path d="M0-95L-6-107L0-115L6-107ZM0-131L-8-145L0-152L8-145Z" fill="#ffb236" stroke="#17392c" stroke-width="1.7"/>' +
		circle([0, -108], 4, ivory) +
		circle([0, -145], 2, ink) +
		"</g>"
	);
}
export function yearBar(r, id = "profile") {
	const t = r.time,
		x = ((t.index + 0.5) * 288) / t.days;
	const strip = r.year.map((v, i) => i * 12 + "," + (26 - v * 22)).join(" ");
	const start = (i) =>
		(((Date.UTC(t.y, i, 1) - Date.UTC(t.y, 0, 1)) / 86400000) * 288) / t.days;
	return (
		"<defs>" +
		gradient(id + t.y, ["#9bb58e", "#e5e9d7"]) +
		'</defs><path d="M0 29L' +
		strip +
		'L288 29" fill="url(#' +
		id +
		t.y +
		')"/><polyline points="' +
		strip +
		'" fill="none" stroke="#517352" stroke-width="1.35"/>' +
		seq(
			12,
			(i) =>
				seq(4, (j) => {
					const a = start(i) + ((start(i + 1) - start(i)) * j) / 4;
					return line([a, 29], [a, j ? 26 : 21], "#55755e", j ? 0.65 : 1);
				}) +
				txt([(start(i) + start(i + 1)) / 2, 40], "JFMAMJJASOND"[i], ink, 10),
		) +
		line([x, 6], [x, 31], ink, 1.6) +
		group(
			[x, 7],
			'<path d="M0-6L5 0L0 7L-5 0Z" fill="#efab3c" stroke="#183d32" stroke-width="1.4"/>',
		)
	);
}
export function weatherTile(i, id = "w") {
	return (
		'<svg viewBox="0 0 64 36" preserveAspectRatio="none"><defs>' +
		gradient(id + i, i < 2 ? ["#73accc", "#ffdb9c"] : ["#647d93", "#c9d2d6"]) +
		'</defs><rect width="64" height="36" fill="url(#' +
		id +
		i +
		')"/>' +
		circle([32, 15], 8, ivory) +
		seq([0, 2, 4, 4][i], (j) =>
			cloud(
				19 + j * 11,
				j === 0 ? 23 : j === 1 ? 30 : 16,
				47,
				i < 2 ? "#fffbea" : j % 2 ? "#9db1bc" : "#dde5e1",
			),
		) +
		(i === 3
			? seq(6, (j) => line([19 + j * 6, 25], [16 + j * 6, 32], ivory, 1.4))
			: "") +
		"</svg>"
	);
}
export function tape(r) {
	return (
		seq(144, (i) =>
			line([2 * i, 9], [2 * i + 2.1, 9], bandColor(r.paths.sun[i].h), 8),
		) +
		seq(25, (i) => line([i * 12, 5], [i * 12, i % 6 ? 8 : 13], ink, 0.95)) +
		seq(144, (i) =>
			r.paths.moon[i].h >= 0 ? circle([i * 2, 16], 0.69, "#aad0ed") : "",
		) +
		group(
			[r.time.minute / 5, 9],
			'<path d="M0-9L5-4V5L0 9L-5 5V-4Z" fill="#fff9dd" stroke="#173d32" stroke-width="1.7"/>',
		)
	);
}
export function compass(r, p) {
	if (!p) return "";
	let { x, y, R, at } = p;
	let point = (a, m = 1) => at([Math.sin(a * rad), 0, -Math.cos(a * rad)], m);
	const disc = (m, c, e) =>
		'<polygon points="' +
		seq(96, (i) => point(i * 3.75, m) + " ") +
		'" fill="' +
		c +
		'" ' +
		e +
		"/>";
	let out =
		disc(1.02, "#173f36e8", 'stroke="#fffcdf" stroke-width="1.6"') +
		disc(0.82, "#f7f2dcdb", 'stroke="#99ab8d"') +
		seq(120, (i) =>
			line(
				point(i * 3, 0.985),
				point(i * 3, i % 5 ? 0.942 : 0.87),
				i % 5 ? "#96ad9b" : ivory,
				i % 5 ? 0.7 : 1.3,
			),
		) +
		seq(4, (i) =>
			line(
				point(i * 90, 0.78),
				point(i * 90 + 180, 0.78),
				"#435e52",
				0.7,
				'opacity=".44"',
			),
		) +
		seq(
			8,
			(i) =>
				'<path d="M' +
				point(i * 45, i % 2 ? 0.24 : 0.43) +
				" L" +
				point(i * 45 + 90, 0.062) +
				" L" +
				point(i * 45 - 90, 0.062) +
				'Z" fill="' +
				(i % 2 ? "#93a792" : "#46675d") +
				'"/>',
		) +
		seq(4, (i) =>
			txt(
				point(i * 90, 0.655),
				"NESW"[i],
				ink,
				12,
				'font-weight="700" stroke="#eeeede" stroke-width="3" paint-order="stroke"',
			),
		);
	const north = at(r.frame.north, 0.99);
	out +=
		line([x, y], north, "#b75c40", 1.6) +
		circle(north, 4, "#bd563e", 'stroke="white" stroke-width="1.4"') +
		circle([x, y], 4, ink, 'stroke="#fffbea" stroke-width="1.5"');
	if (r.art) {
		const bearing = r.sun.azimuthDegrees + r.s.site.northBearing;
		out +=
			'<g data-drag="heading" class="arc">' +
			disc(0.93, "none", 'stroke="transparent" stroke-width="20"') +
			line(point(bearing, 0.8), point(bearing, 1.1), "#ac4954", 3) +
			circle(
				point(bearing, 1.07),
				6,
				"#a93e50",
				'stroke="white" stroke-width="2"',
			) +
			"</g>";
	}
	for (const b of ["moon", "sun"]) {
		const col = b === "sun" ? "#bc681a" : "#45638c",
			arr = r.paths[b],
			dots = b === "moon" || r.art;
		let path = "",
			beads = "";
		for (let i = 0; i < arr.length; i++) {
			const v = arr[i];
			if (v.h < 0) continue;
			const xy = at(v.v);
			path += (!i || arr[i - 1].h < 0 ? "M" : "L") + xy;
			if (v.minute % 60 === 0)
				beads += circle(xy, 1.95, ivory, 'stroke="' + col + '"');
		}
		out +=
			'<g data-drag="' +
			b +
			'" class="arc" opacity="' +
			(b === "sun" && r.art ? 0.5 : 1) +
			'"><path d="' +
			path +
			'" fill="none" stroke="#fff7e3" stroke-width="4"/><path d="' +
			path +
			'" stroke="' +
			col +
			'" stroke-width="1.9" fill="none" ' +
			(dots ? 'stroke-dasharray="4 3"' : "") +
			"/>" +
			beads +
			'<path d="' +
			path +
			'" fill="none" stroke="transparent" stroke-width="16"/></g>';
	}
	for (let b of ["moon", "sun"]) {
		const q = r[b];
		if (q.altitudeDegrees < 0) continue;
		const v = at(q.direction),
			foot = at([q.direction[0], 0, q.direction[2]]);
		out +=
			line([x, y], foot, b === "moon" ? "#476088" : "#b46720", 1.6) +
			line(foot, v, ink, 1, 'stroke-dasharray="3 3"') +
			circle(foot, 2, ink);
		out +=
			'<g class="arc" data-body="' +
			b +
			'" data-drag="' +
			(b === "sun" && r.art ? "aim" : b) +
			'">' +
			group(
				v,
				circle(
					[0, 0],
					15,
					b === "moon" ? "#29465a" : "#fff6d6",
					'stroke="' +
						(r.art && b === "sun" ? "#af5261" : ink) +
						'" stroke-width="1.5"',
				) + (b === "moon" ? moon(r, 10) : sun(7)),
			) +
			"</g>";
	}
	return (
		out +
		'<g class="arc" data-drag="siteNorth"><title>Drag to turn site north</title>' +
		circle(north, 11, "transparent") +
		circle(north, 4, "#bd563e", 'stroke="#fff" stroke-width="1.4"') +
		"</g>"
	);
}
