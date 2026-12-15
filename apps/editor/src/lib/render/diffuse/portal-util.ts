/** Pick the CDF bucket containing `u` in [0, 1). */
export function choose(cdf: Float64Array, u: number): number {
	let lo = 0;
	let hi = cdf.length - 2;
	const target = u * cdf[cdf.length - 1]!;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (cdf[mid]! <= target) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}
