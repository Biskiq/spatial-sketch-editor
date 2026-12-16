import { day, jan, pad } from "./sky";
const months =
	"January February March April May June July August September October November December".split(
		" ",
	);
export function page(t, start = t.base) {
	const d = new Date(start * 1000),
		y = d.getUTCFullYear(),
		m = d.getUTCMonth();
	const first = Date.UTC(y, m, 1) / 1000,
		last = Date.UTC(y, m + 1, 1) / 1000;
	const nav = (target, label, glyph) =>
		'<button aria-label="' +
		label +
		'" data-month="' +
		target +
		'" ' +
		(target < jan(1901) || target >= jan(2100) ? "disabled" : "") +
		">" +
		glyph +
		"</button>";
	const cells = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");
	return (
		'<div class="monthNav">' +
		nav(first - day, "Previous month", "‹") +
		"<b>" +
		months[m] +
		'</b><input aria-label="Year" min="1901" max="2099" id="calendarYear" data-month-index="' +
		m +
		'" type="number" value="' +
		y +
		'">' +
		nav(last, "Next month", "›") +
		"</div>" +
		'<div class="days">' +
		cells(7, (i) => "<small>" + "MTWTFSS"[i] + "</small>") +
		cells((new Date(first * 1000).getUTCDay() + 6) % 7, () => "<i></i>") +
		cells(
			(last - first) / day,
			(i) =>
				'<button data-date="' +
				(first + i * day) +
				'" aria-pressed="' +
				(t.base === first + i * day) +
				'" aria-label="' +
				(i + 1) +
				" " +
				months[m] +
				" " +
				y +
				'">' +
				(i + 1) +
				"</button>",
		) +
		"</div>"
	);
}
