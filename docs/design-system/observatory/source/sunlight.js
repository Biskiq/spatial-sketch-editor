// Axonometric study of the same 4 m wide, 4 m tall wall used by the LF witness.
// The receiver is measured on the floor. The graphic is a picking surface.
import { dial } from "./marks";
import { clamp, offset, make, custom, read } from "./sky";
const project = ([x, y, z]) => [
	85 + 35 * x + 33 * z,
	134 + 13 * x - 26 * y - 12 * z,
];
const path = (points, c, edge = "none") =>
	'<polygon points="' +
	points.map(project).join(" ") +
	'" fill="' +
	c +
	'" stroke="' +
	edge +
	'" stroke-width=".7"/>';
const surface = (x, z, w, d) => [
	[x, 0, z],
	[x + w, 0, z],
	[x + w, 0, z + d],
	[x, 0, z + d],
];
const wall = (z, y, w, h, x = 0) => [
	[x, y, z],
	[x, y, z + w],
	[x, y + h, z + w],
	[x, y + h, z],
];
const spot = ([x, y], color) =>
	'<circle cx="' +
	x +
	'" cy="' +
	y +
	'" r="7" fill="' +
	color +
	'" stroke="#fff8e4" stroke-width="2"/><circle cx="' +
	x +
	'" cy="' +
	y +
	'" r="2" fill="#263c34"/>';
const pair = (name, items, value) =>
	'<div class="pair">' +
	items
		.map(
			([k, label]) =>
				'<button data-choice="' +
				name +
				'" data-value="' +
				k +
				'" aria-pressed="' +
				(value === k) +
				'">' +
				label +
				"</button>",
		)
		.join("") +
	"</div>";
export function gallery({ point, opening, shutter }, lit) {
	const a = project([0, opening, 0]),
		b = project(point);
	let g =
		'<rect width="300" height="224" fill="#d7e4dc"/><path d="M0 50L75 26L150 68L260 25L300 43V224H0Z" fill="#afc9b9"/><path d="M0 71Q170 39 300 73V224H0Z" fill="#e1d9bc"/>';
	for (let i = 0; i < 9; i++)
		for (let j = 0; j < 8; j++)
			g += path(
				surface(i * 0.5, j * 0.5 - 2, 0.5, 0.5),
				(i + j) % 2 ? "#e8dec7" : "#ede6d0",
				"#d1c4aa",
			);
	g +=
		path(wall(-2, 0, 4, 4, -0.13), "#8d7258") +
		path(wall(-2, 0, 4, 4), "#fbebca") +
		path(wall(-0.8, 0.39, 1.6, 2.22), "#916448") +
		path(wall(-0.7, 0.5, 1.4, 2), shutter ? "#416153" : "#8fbccb");
	for (let j = 0; j < 6; j++)
		g += path(
			wall(-0.7, 0.5 + j / 3, 1.4, 0.31),
			shutter
				? "#54715a"
				: ["#f8ebbe", "#eee5c2", "#e3ebd6", "#c4dfd7", "#a9d1dc", "#9dc8d6"][j],
		);
	g += path(
		[
			[-0.1, 0.5, -0.8],
			[-0.1, 0.5, 0.8],
			[0.17, 0.5, 0.8],
			[0.17, 0.5, -0.8],
		],
		"#bd875d",
	);
	if (!shutter && lit) {
		const [x, , z] = point;
		g +=
			'<defs><clipPath id="tilesClip">' +
			path(surface(0, -2, 4.5, 4), "white") +
			'</clipPath></defs><g clip-path="url(#tilesClip)">' +
			path(
				[0.5, 2.5].flatMap((y, i) =>
					(i ? [0.7, -0.7] : [-0.7, 0.7]).map((w) => [
						(x * y) / opening,
						0,
						w + (z * y) / opening,
					]),
				),
				"#fff7ba",
			) +
			"</g>";
	}
	g +=
		'<path d="M' +
		a +
		"L" +
		b +
		'" stroke="' +
		(shutter ? "#964836" : lit ? "#ffb11a" : "#746947") +
		'" stroke-width="2" ' +
		(lit ? "" : 'stroke-dasharray="4 3"') +
		"/>" +
		spot(b, "#214937") +
		spot(a, "#edae46");
	return (
		'<svg id="gallery" aria-label="West window study. Choose a point on the tiled floor." viewBox="0 0 300 224">' +
		g +
		"</svg>"
	);
}
const messages = {
	certified: "Sunlight reaches this point.",
	approximate: "Geometry only. Obstructions were not checked.",
	occluded: "The path is blocked. Open the shutter or move the target.",
	atmospheric:
		"Too little direct light reaches the point. Try clearer weather.",
	unreachable:
		"The Sun misses this point in the chosen period. Change the date range or try a Custom direction.",
	indeterminate:
		"The check was inconclusive. Try one day or a different point.",
	"artistic-pin":
		"A direction is pinned. Release it in Custom before searching by date.",
	"below-horizon": "This path is below the horizon.",
	"partial-disc": "Too little of the Sun clears this opening.",
	"missed-receiver": "The beam misses the floor point.",
	"out-of-tolerance": "This path misses the target.",
	invalid: "This arrangement could not be evaluated. Move the floor point.",
};
export function sunlight({ worker, sky, show, commit, close }) {
	let channel,
		serial = 0,
		report,
		index = -1,
		busy = false;
	const config = {
		point: [3, 0, 0],
		opening: 1.5,
		yearOnly: true,
		shutter: false,
		quick: false,
	};
	const root = () => document.querySelector("#west");
	function reset() {
		channel?.terminate();
		channel = null;
		serial++;
		report = null;
		index = -1;
		busy = false;
	}
	function clear() {
		reset();
		show(null);
	}
	function paint() {
		const host = root();
		if (!host) return;
		const choice = report?.items[index];
		const s = sky(),
			when = choice ? candidate(choice) : s;
		const shift = when.instant.utcSeconds - s.instant.utcSeconds;
		const hours = Math.floor(Math.abs(shift) / 3600);
		const delta =
			(shift < 0 ? "−" : "+") +
			Math.floor(hours / 24) +
			" d " +
			(hours % 24) +
			" h " +
			Math.floor((Math.abs(shift) % 3600) / 60) +
			" min";
		const preview = report
			? '<svg class="miniDial" viewBox="-155 -155 310 310" aria-hidden="true">' +
				dial(read(when), "trial") +
				"</svg>"
			: "";
		host.classList.toggle("results", !!report);
		host.innerHTML =
			'<div class="legend">Window study · Sample wall</div><div class="studyImages">' +
			gallery(config, !!choice) +
			preview +
			"</div>" +
			(report
				? ""
				: "<small>Pick a floor tile or a mark. Tap the opening to set the height.</small>" +
					pair(
						"point",
						[
							[3, "Centre"],
							[4, "Far right"],
							[2, "Near"],
						],
						config.point[2] === 0 && config.point[0] !== 4
							? config.point[0]
							: config.point[2] === 1 && config.point[0] === 4
								? 4
								: -1,
					) +
					pair(
						"opening",
						[
							[1, "Low"],
							[1.5, "Midpoint"],
							[2, "High"],
						],
						config.opening,
					) +
					pair(
						"shutter",
						[
							[false, "Open window"],
							[true, "Shutter closed"],
						],
						config.shutter,
					) +
					pair(
						"yearOnly",
						[
							[false, "This day"],
							[true, "This year"],
						],
						config.yearOnly,
					) +
					"") +
			"<small>" +
			Math.abs(s.site.latitude) +
			"° " +
			(s.site.latitude < 0 ? "S" : "N") +
			" · " +
			offset(sky().instant.offsetMinutes) +
			" fixed · " +
			(config.quick
				? "Geometry only"
				: "Window at " + config.opening.toFixed(1) + " m") +
			"</small>" +
			(busy
				? '<p role="status">Checking the light…</p>'
				: report
					? '<p role="status">' +
						(messages[report.status] || messages.indeterminate) +
						(report.incomplete && report.items.length
							? " Other dates remain unchecked."
							: "") +
						"</p>" +
						report.items
							.map(
								(c, i) =>
									'<button class="proposal" data-proposal="' +
									i +
									'" aria-pressed="' +
									(i === index) +
									'">' +
									(c.manual
										? "Pin Custom direction"
										: new Date(c.date + "T12:00Z").toLocaleDateString("en-GB", {
												day: "numeric",
												month: "short",
												year: "numeric",
												timeZone: "UTC",
											}) +
											" · " +
											c.time) +
									"<small>" +
									(c.approx ? "Estimate" : c.mm + " mm off") +
									"</small></button>",
							)
							.join("") +
						(choice
							? '<div class="trialTime">' +
								(choice.manual
									? "Same instant · Sun direction only"
									: delta + " from current time") +
								'</div><button class="primary" data-job="accept">' +
								(choice.approx ? "Accept estimate · " : "Accept ") +
								(choice.manual ? "Custom pin" : choice.time) +
								"</button>"
							: "") +
						'<button data-job="again">Change study</button>'
					: '<button class="primary" data-job="find">Find sunlight</button>') +
			(!config.shutter && !busy && !report
				? '<button data-choice="quick" data-value="' +
					!config.quick +
					'">' +
					(config.quick ? "Include obstructions" : "Try geometry only") +
					"</button>"
				: "") +
			"<small>Preview changes the light. Acceptance sets one instant or direction. No lasting constraint.</small>";
	}
	function candidate(c) {
		const s = sky();
		return c.manual
			? custom(s, "sunDirection", c.direction)
			: make(s, { instant: { ...s.instant, utcSeconds: c.utcSeconds } });
	}
	function preview(i) {
		const c = report.items[i];
		index = i;
		show(candidate(c));
		paint();
	}
	function hostTop() {
		const panel = root()?.closest("[role=dialog]");
		if (panel) panel.scrollTop = 0;
	}
	function click(b) {
		const d = b.dataset;
		if (busy) return;
		if (d.choice) {
			clear();
			const v = JSON.parse(d.value);
			if (d.choice === "point") config.point = [v, 0, v === 4 ? 1 : 0];
			else config[d.choice] = v;
			if (config.shutter) config.quick = false;
			paint();
		} else if (d.job === "again") {
			clear();
			paint();
			hostTop();
		} else if (d.job === "find") {
			reset();
			busy = true;
			paint();
			const id = serial;
			channel = worker();
			const fail = () => {
				if (id !== serial) return;
				busy = false;
				report = { status: "indeterminate", items: [] };
				show(null);
				paint();
			};
			channel.onerror = fail;
			channel.onmessage = ({ data }) => {
				if (id !== serial || !root()) return;
				if (data.error || data.kind === "refused") return fail();
				if (data.kind === "accepted") {
					const s = sky(),
						p = data.patch;
					close();
					commit(
						p.instant
							? make(s, { instant: { ...s.instant, ...p.instant } })
							: custom(s, "sunDirection", p.artistic.sunDirection),
					);
					return;
				}
				busy = false;
				report = data;
				paint();
				hostTop();
			};
			channel.postMessage({
				...config,
				kind: "search",
				sky: sky(),
				revision: id,
				id,
			});
		} else if (d.proposal !== undefined) preview(+d.proposal);
		else if (d.job === "accept" && !busy) {
			busy = true;
			channel.postMessage({
				kind: "accept",
				index,
				sky: sky(),
				revision: serial,
				allowApproximate: report.items[index].approx,
				id: serial,
			});
		}
	}
	function pick(e) {
		const q = e.target.getBoundingClientRect(),
			x = ((e.clientX - q.left) * 300) / q.width - 85,
			y = ((e.clientY - q.top) * 224) / q.height - 134;
		if (report || busy) return;
		const height = -(y + (12 * x) / 33) / 26;
		if (Math.abs(x) < 23 && height >= 0.5 && height <= 2.5) {
			clear();
			config.opening = clamp(Math.round(height * 10) / 10, 0.6, 2.4);
			paint();
			return;
		}
		const u = (12 * x + 33 * y) / 849,
			v = (13 * x - 35 * y) / 849;
		if (u < 0.5 || u > 4.5 || Math.abs(v) > 2) return;
		clear();
		config.point = [
			clamp(Math.round(u * 4) / 4, 0.5, 4.5),
			0,
			clamp(Math.round(v * 4) / 4, -2, 2),
		];
		paint();
	}
	return { paint, click, pick, reset };
}
