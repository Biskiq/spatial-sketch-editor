/**
 * C2 · Filtered plain-weave coverage for the `craft-surface/v1` cloth substrate.
 *
 * Warp yarns run along the weave `u` axis (the frame's fibre direction) and are
 * stacked across `v` at `pitch[0]`; weft yarns run along `v`, stacked along `u`
 * at `pitch[1]`. Each yarn band covers `coverage` of its pitch. At a crossing
 * the yarn on top alternates in a checkerboard (plain weave):
 *
 *   warp = b_w (1 − b_f) + b_w b_f (1 + s)/2,   s = (−1)^(i+j)
 *   weft = b_f (1 − b_w) + b_w b_f (1 − s)/2,   gap = (1 − b_w)(1 − b_f)
 *
 * With `e_w = b_w (−1)^j` and `e_f = b_f (−1)^i` the products separate, so every
 * term is a product of one function of `u` and one of `v`. Each factor is box
 * filtered exactly from its closed-form antiderivative over the footprint's
 * extent on its own axis; the product of filtered factors is the exact box
 * filter of the product when the footprint is axis-aligned in `(u, v)` and a
 * separable approximation otherwise. As the footprint grows the weights tend
 * to the area fractions `clothAreaFractions`, so a far weave converges to its
 * mean instead of aliasing.
 */

export type WeaveWeights = {
	readonly warp: number;
	readonly weft: number;
	readonly gap: number;
};

/** Antiderivative of a unit-period band of duty `c` starting at 0. */
function bandIntegral(y: number, c: number): number {
	const m = Math.floor(y);
	return m * c + Math.min(y - m, c);
}

/** Antiderivative of the same band with alternating sign per period. */
function signedBandIntegral(y: number, c: number): number {
	const m = Math.floor(y);
	const sign = (m & 1) === 0 ? 1 : -1;
	return (c * (1 - sign)) / 2 + sign * Math.min(y - m, c);
}

/**
 * Box-filtered band centred on multiples of `pitch`, at `x` over full width
 * `width` (metres). Returns `[coverage, signed]`.
 */
export function filteredYarn(
	x: number,
	pitch: number,
	coverage: number,
	width: number,
): readonly [number, number] {
	const y = x / pitch + coverage / 2;
	const w = width / pitch;
	if (w < 1e-6) {
		const m = Math.floor(y);
		const inside = y - m < coverage ? 1 : 0;
		return [inside, inside * ((m & 1) === 0 ? 1 : -1)];
	}
	const lo = y - w / 2;
	const hi = y + w / 2;
	return [
		(bandIntegral(hi, coverage) - bandIntegral(lo, coverage)) / w,
		(signedBandIntegral(hi, coverage) - signedBandIntegral(lo, coverage)) / w,
	];
}

/**
 * Filtered warp/weft/gap weights at weave coordinates `(u, v)` with footprint
 * extents `(widthU, widthV)` in metres.
 */
export function weaveWeights(
	u: number,
	v: number,
	widthU: number,
	widthV: number,
	pitchMeters: readonly [number, number],
	coverage: readonly [number, number],
): WeaveWeights {
	const [bw, ew] = filteredYarn(v, pitchMeters[0], coverage[0], widthV);
	const [bf, ef] = filteredYarn(u, pitchMeters[1], coverage[1], widthU);
	const both = bw * bf;
	const crossed = ew * ef;
	const warp = Math.max(0, bw - (both - crossed) / 2);
	const weft = Math.max(0, bf - (both + crossed) / 2);
	return { warp, weft, gap: Math.max(0, 1 - warp - weft) };
}
