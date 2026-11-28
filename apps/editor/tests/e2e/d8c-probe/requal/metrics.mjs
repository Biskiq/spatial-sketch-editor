/**
 * Region metrics on lossless captures.
 *
 * A mask capture (flat class colours) splits the frame into fixture, ceiling,
 * wall, receiver (furniture), floor (rug, slab or Layout floor) and background. Antialiased edge pixels
 * that match no class colour closely are excluded. Per region:
 * - `meanLin`: mean linear relative luminance of the displayed sRGB pixel;
 * - `p50`/`p95`/`p99`: sRGB luma percentiles (0–255);
 * - `sat`: share of pixels with any channel ≥ 254 (a hue has clipped);
 * - `white`: share with every channel ≥ 254 (blown to white);
 * - `crushed`: share with sRGB luma < 10 (reads as black).
 */
const CLASSES = {
	fixture: [255, 0, 0],
	ceiling: [0, 0, 255],
	wall: [0, 255, 0],
	receiver: [255, 255, 0],
	floor: [0, 255, 255],
	other: [255, 0, 255],
	background: [0, 0, 0]
};

const lut = new Float64Array(256);
for (let i = 0; i < 256; i += 1) {
	const c = i / 255;
	lut[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function classify(mask) {
	const labels = new Int8Array(mask.width * mask.height).fill(-1);
	const names = Object.keys(CLASSES);
	const colours = Object.values(CLASSES);
	for (let i = 0; i < labels.length; i += 1) {
		const r = mask.data[i * 4], g = mask.data[i * 4 + 1], b = mask.data[i * 4 + 2];
		for (let k = 0; k < colours.length; k += 1) {
			const c = colours[k];
			if (Math.abs(r - c[0]) + Math.abs(g - c[1]) + Math.abs(b - c[2]) <= 24) {
				labels[i] = k;
				break;
			}
		}
	}
	return { labels, names };
}

export function regionMetrics(image, classes) {
	const { labels, names } = classes;
	const buckets = names.map(() => ({ n: 0, lin: 0, sat: 0, white: 0, hist: new Uint32Array(256) }));
	const all = { n: 0, lin: 0, sat: 0, white: 0, hist: new Uint32Array(256) };
	for (let i = 0; i < labels.length; i += 1) {
		const r = image.data[i * 4], g = image.data[i * 4 + 1], b = image.data[i * 4 + 2];
		const lin = 0.2126 * lut[r] + 0.7152 * lut[g] + 0.0722 * lut[b];
		const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
		const sat = r >= 254 || g >= 254 || b >= 254 ? 1 : 0;
		const white = r >= 254 && g >= 254 && b >= 254 ? 1 : 0;
		for (const bucket of labels[i] >= 0 ? [buckets[labels[i]], all] : [all]) {
			bucket.n += 1;
			bucket.lin += lin;
			bucket.sat += sat;
			bucket.white += white;
			bucket.hist[luma] += 1;
		}
	}
	const finish = (bucket) => {
		if (bucket.n === 0) return { n: 0 };
		const pct = (q) => {
			let acc = 0;
			const goal = q * bucket.n;
			for (let v = 0; v < 256; v += 1) {
				acc += bucket.hist[v];
				if (acc >= goal) return v;
			}
			return 255;
		};
		return {
			n: bucket.n,
			meanLin: Number((bucket.lin / bucket.n).toFixed(5)),
			p50: pct(0.5),
			p95: pct(0.95),
			p99: pct(0.99),
			sat: Number((bucket.sat / bucket.n).toFixed(5)),
			white: Number((bucket.white / bucket.n).toFixed(5)),
			crushed: Number((bucket.hist.slice(0, 10).reduce((a, v) => a + v, 0) / bucket.n).toFixed(5))
		};
	};
	const out = { frame: finish(all) };
	names.forEach((name, k) => (out[name] = finish(buckets[k])));
	return out;
}

/** Share of pixels whose channels differ by more than `tolerance`. */
export function pixelDiff(a, b, tolerance = 2) {
	let differing = 0;
	let maxDelta = 0;
	const n = a.width * a.height;
	for (let i = 0; i < n; i += 1) {
		let d = 0;
		for (let c = 0; c < 3; c += 1) d = Math.max(d, Math.abs(a.data[i * 4 + c] - b.data[i * 4 + c]));
		if (d > tolerance) differing += 1;
		maxDelta = Math.max(maxDelta, d);
	}
	return { fraction: differing / n, maxDelta };
}
