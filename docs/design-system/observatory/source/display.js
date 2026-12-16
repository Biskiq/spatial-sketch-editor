import { exposure } from "./instruments";
import { clamp } from "./sky";

// A worker keeps the real LF coarse meter off the interaction thread.
// Only the latest matching sky can supply a held baseline.
let url;
export function worker() {
	url ??= URL.createObjectURL(
		new Blob([document.getElementById("lf").textContent], {
			type: "text/javascript",
		}),
	);
	return new Worker(url);
}
export function displayMeter(stage) {
	let meterWorker,
		busy = false,
		requested,
		key,
		display,
		timer;
	const cache = new Map();
	function paint() {
		const m = cache.get(key),
			panel = document.getElementById("meter");
		if (panel) {
			panel.innerHTML = exposure(m, display);
			document.querySelector("[data-action=hold]").disabled =
				!m || m.error || display.hold !== null;
		}
		const button = document.querySelector("#exposure span");
		button.textContent =
			(display.hold !== null ? "Held" : "Metered") +
			(display.ev ? " " + (display.ev > 0 ? "+" : "") + display.ev : "");
		// The specimen compresses stops for the miniature. The LF readout stays exact.
		if (display.hold === null || m) {
			const delta =
				(display.hold !== null && m && !m.error ? display.hold - m.ev : 0) +
				(display.ev ?? 0);
			stage.style.setProperty("--light", clamp(2 ** (delta * 0.47), 0.055, 4));
		}
	}
	function send() {
		if (busy || !requested || cache.has(key)) return;
		busy = true;
		if (!meterWorker) {
			meterWorker = worker();
			meterWorker.onmessage = ({ data }) => receive(data);
			meterWorker.onerror = () => receive({ id: requested.id, error: true });
		}
		meterWorker.postMessage(requested);
	}
	function receive(result) {
		busy = false;
		if (cache.size > 14) cache.delete(cache.keys().next().value);
		cache.set(result.id, result);
		paint();
		if (requested && requested.id !== result.id) send();
	}
	return {
		update(s, view) {
			display = view;
			const next = JSON.stringify(s);
			if (next !== key) {
				key = next;
				clearTimeout(timer);
				requested = null;
			}
			if (
				(view.hold !== null || document.getElementById("meter")) &&
				!cache.has(key) &&
				!requested
			) {
				requested = { kind: "meter", sky: s, id: key };
				timer = setTimeout(send, 55);
			}
			paint();
		},
		baseline() {
			return cache.get(key)?.ev;
		},
	};
}
