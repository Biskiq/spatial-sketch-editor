/**
 * Independent numerical references for the LF2 witness. Deliberately re-derived here
 * rather than imported from the product: the page's pixels are compared with this
 * arithmetic, so a shared bug could not make a wrong render pass.
 */
export const KNEE = 0.75;

export const srgbDecode = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const srgbEncode = (l) => {
	const c = Math.min(1, Math.max(0, l));
	return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
};

/** Max-channel shoulder: identity to the knee, then k + (1-k)·d/(d+1-k). */
export function shoulder(rgb, ev) {
	const g = 2 ** ev;
	const x = rgb.map((v) => Math.max(0, v) * g);
	const m = Math.max(...x);
	if (m <= KNEE) return x;
	const d = m - KNEE;
	const s = KNEE + ((1 - KNEE) * d) / (d + 1 - KNEE);
	return x.map((v) => (v * s) / m);
}

export const toSrgb8 = (rgb) => rgb.map((v) => Math.round(srgbEncode(v) * 255));
export const spatial8 = (rgb, ev) => toSrgb8(shoulder(rgb, ev));
export const calibrated8 = (rgb) => toSrgb8(rgb);

/** sRGB8 → CIELAB (D65). */
export function lab(rgb8) {
	const [r, g, b] = rgb8.map((v) => srgbDecode(v / 255));
	const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
	const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
	const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
	const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
	return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

/** CIEDE2000 (Sharma, Wu, Dalal). */
export function deltaE00(rgbA, rgbB) {
	const [L1, a1, b1] = lab(rgbA);
	const [L2, a2, b2] = lab(rgbB);
	const rad = Math.PI / 180;
	const C1 = Math.hypot(a1, b1);
	const C2 = Math.hypot(a2, b2);
	const Cm = (C1 + C2) / 2;
	const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
	const a1p = (1 + G) * a1;
	const a2p = (1 + G) * a2;
	const C1p = Math.hypot(a1p, b1);
	const C2p = Math.hypot(a2p, b2);
	const h = (b, a) => {
		if (b === 0 && a === 0) return 0;
		const v = Math.atan2(b, a) / rad;
		return v < 0 ? v + 360 : v;
	};
	const h1p = h(b1, a1p);
	const h2p = h(b2, a2p);
	const dLp = L2 - L1;
	const dCp = C2p - C1p;
	let dhp = 0;
	if (C1p * C2p !== 0) {
		dhp = h2p - h1p;
		if (dhp > 180) dhp -= 360;
		else if (dhp < -180) dhp += 360;
	}
	const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * rad) / 2);
	const Lpm = (L1 + L2) / 2;
	const Cpm = (C1p + C2p) / 2;
	let hpm = h1p + h2p;
	if (C1p * C2p !== 0) {
		if (Math.abs(h1p - h2p) <= 180) hpm /= 2;
		else hpm = (hpm + (hpm < 360 ? 360 : -360)) / 2;
	}
	const T =
		1 - 0.17 * Math.cos((hpm - 30) * rad) + 0.24 * Math.cos(2 * hpm * rad) +
		0.32 * Math.cos((3 * hpm + 6) * rad) - 0.2 * Math.cos((4 * hpm - 63) * rad);
	const dTheta = 30 * Math.exp(-(((hpm - 275) / 25) ** 2));
	const Rc = 2 * Math.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7));
	const Sl = 1 + (0.015 * (Lpm - 50) ** 2) / Math.sqrt(20 + (Lpm - 50) ** 2);
	const Sc = 1 + 0.045 * Cpm;
	const Sh = 1 + 0.015 * Cpm * T;
	const Rt = -Math.sin(2 * dTheta * rad) * Rc;
	return Math.sqrt(
		(dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh),
	);
}
