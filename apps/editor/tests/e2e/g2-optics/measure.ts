/**
 * Measurement helpers for the G2 prodution probe.
 *
 * These are independent of the renderer: the probe reads pixels and compares
 * them with analytic references, never with the shader's own intermediate.
 */

/** CIEDE2000 between two sRGB triples in [0, 1]. */
export function deltaE00(a: readonly number[], b: readonly number[]): number {
	const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
	const lab = (rgb: readonly number[]) => {
		const r = lin(rgb[0]!);
		const g = lin(rgb[1]!);
		const bl = lin(rgb[2]!);
		const x = (r * 0.4124 + g * 0.3576 + bl * 0.1805) / 0.95047;
		const y = r * 0.2126 + g * 0.7152 + bl * 0.0722;
		const z = (r * 0.0193 + g * 0.1192 + bl * 0.9505) / 1.08883;
		const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
		return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
	};
	const [l1, a1, b1] = lab(a);
	const [l2, a2, b2] = lab(b);
	const c1 = Math.hypot(a1!, b1!);
	const c2 = Math.hypot(a2!, b2!);
	const cBar = (c1 + c2) / 2;
	const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)));
	const a1p = (1 + g) * a1!;
	const a2p = (1 + g) * a2!;
	const c1p = Math.hypot(a1p, b1!);
	const c2p = Math.hypot(a2p, b2!);
	const hp = (b: number, ap: number) => {
		if (b === 0 && ap === 0) return 0;
		const angle = (Math.atan2(b, ap) * 180) / Math.PI;
		return angle >= 0 ? angle : angle + 360;
	};
	const h1p = hp(b1!, a1p);
	const h2p = hp(b2!, a2p);
	const dLp = l2! - l1!;
	const dCp = c2p - c1p;
	let dhp = 0;
	if (c1p * c2p !== 0) {
		dhp = h2p - h1p;
		if (dhp > 180) dhp -= 360;
		else if (dhp < -180) dhp += 360;
	}
	const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin(((dhp / 2) * Math.PI) / 180);
	const lBar = (l1! + l2!) / 2;
	const cBarp = (c1p + c2p) / 2;
	let hBarp = h1p + h2p;
	if (c1p * c2p !== 0) {
		if (Math.abs(h1p - h2p) > 180)
			hBarp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
		else hBarp = (h1p + h2p) / 2;
	}
	const t =
		1 -
		0.17 * Math.cos(((hBarp - 30) * Math.PI) / 180) +
		0.24 * Math.cos((2 * hBarp * Math.PI) / 180) +
		0.32 * Math.cos(((3 * hBarp + 6) * Math.PI) / 180) -
		0.2 * Math.cos(((4 * hBarp - 63) * Math.PI) / 180);
	const dTheta = 30 * Math.exp(-(((hBarp - 275) / 25) ** 2));
	const rC = 2 * Math.sqrt(cBarp ** 7 / (cBarp ** 7 + 25 ** 7));
	const sL = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
	const sC = 1 + 0.045 * cBarp;
	const sH = 1 + 0.015 * cBarp * t;
	const rT = -Math.sin((2 * dTheta * Math.PI) / 180) * rC;
	return Math.sqrt(
		(dLp / sL) ** 2 +
			(dCp / sC) ** 2 +
			(dHp / sH) ** 2 +
			rT * (dCp / sC) * (dHp / sH),
	);
}

export const linearToSrgb = (v: number) =>
	v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;

/** One sRGB channel in [0, 1] to linear light. */
export const srgbChannelToLinear = (v: number) =>
	v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

/** The mean sRGB triple of a 5×5 patch. */
export function meanPatch(
	pixels: Uint8Array,
	size: number,
	centreX: number,
	centreY: number,
	radius = 2,
): number[] {
	const sum = [0, 0, 0];
	let count = 0;
	for (let y = centreY - radius; y <= centreY + radius; y += 1) {
		for (let x = centreX - radius; x <= centreX + radius; x += 1) {
			const offset = (y * size + x) * 4;
			for (let channel = 0; channel < 3; channel += 1)
				sum[channel] += linearToSrgb(pixels[offset + channel]! / 255);
			count += 1;
		}
	}
	return sum.map((value) => value / count);
}

/** The 99th percentile of the per-pixel CIEDE2000 change, excluding the top 1%. */
export function outsideSpecularPercentile(
	bare: Uint8Array,
	covered: Uint8Array,
	size: number,
): { value: number; changed: number } {
	const values: number[] = [];
	let changed = 0;
	for (let offset = 0; offset < bare.length; offset += 4) {
		const a = [
			linearToSrgb(bare[offset]! / 255),
			linearToSrgb(bare[offset + 1]! / 255),
			linearToSrgb(bare[offset + 2]! / 255),
		];
		const b = [
			linearToSrgb(covered[offset]! / 255),
			linearToSrgb(covered[offset + 1]! / 255),
			linearToSrgb(covered[offset + 2]! / 255),
		];
		const delta = deltaE00(a, b);
		values.push(delta);
		if (delta > 1e-4) changed += 1;
	}
	values.sort((left, right) => left - right);
	return {
		value: values[Math.floor(values.length * 0.99)] ?? 0,
		changed: changed / (size * size),
	};
}

/**
 * The centroid of the bright pixels of a region: the centre of a small marker,
 * not the first of its pixels the scan finds.
 */
export function brightCentroid(
	pixels: Uint8Array,
	size: number,
	region: { x0: number; y0: number; x1: number; y1: number },
): { x: number; y: number; luminance: number } {
	let max = 0;
	const at = (x: number, y: number) => {
		const offset = (y * size + x) * 4;
		return 0.2126 * pixels[offset]! + 0.7152 * pixels[offset + 1]! + 0.0722 * pixels[offset + 2]!;
	};
	for (let y = region.y0; y < region.y1; y += 1)
		for (let x = region.x0; x < region.x1; x += 1) max = Math.max(max, at(x, y));
	let sumX = 0;
	let sumY = 0;
	let count = 0;
	for (let y = region.y0; y < region.y1; y += 1) {
		for (let x = region.x0; x < region.x1; x += 1) {
			if (at(x, y) < max * 0.95) continue;
			sumX += x;
			sumY += y;
			count += 1;
		}
	}
	return { x: sumX / count, y: sumY / count, luminance: max };
}

/** The brightest pixel of a region, in top-left pixel coordinates. */
export function brightestPixel(
	pixels: Uint8Array,
	size: number,
	region: { x0: number; y0: number; x1: number; y1: number },
): { x: number; y: number; luminance: number } {
	let best = { x: region.x0, y: region.y0, luminance: -1 };
	for (let y = region.y0; y < region.y1; y += 1) {
		for (let x = region.x0; x < region.x1; x += 1) {
			const offset = (y * size + x) * 4;
			const luminance =
				0.2126 * pixels[offset]! + 0.7152 * pixels[offset + 1]! + 0.0722 * pixels[offset + 2]!;
			if (luminance > best.luminance) best = { x, y, luminance };
		}
	}
	return best;
}
