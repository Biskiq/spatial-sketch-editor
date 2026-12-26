/**
 * G4 Stage 6b WS8 · where more samples still show.
 *
 * After a few samples the bounce filter has evened out the broad surfaces. What is left stands at
 * edges, glints and in sharp reflections, which it does not touch, and those are the pixels that
 * differ most from their neighbours. Square roots, so that a dark edge counts beside a bright one.
 *
 * A pixel is judged against all around it, not by its own spread: picking those whose own samples
 * scatter would leave out the ones that missed a rare bright path, and darken the picture.
 */

/** The `share` of `pixels` that differ most from their neighbours, in the order given. */
export function unevenPixels(
	radiance: Float32Array,
	width: number,
	height: number,
	pixels: readonly number[],
	share: number,
): number[] {
	const wanted = Math.ceil(pixels.length * share);
	if (wanted >= pixels.length) return [...pixels];
	const level = new Float32Array(width * height).fill(-1);
	for (const pixel of pixels) {
		const at = pixel * 4;
		if (radiance[at + 3] === 0) continue;
		level[pixel] = Math.sqrt(
			Math.max(0, 0.2126 * radiance[at]! + 0.7152 * radiance[at + 1]! + 0.0722 * radiance[at + 2]!),
		);
	}
	const contrast = new Float32Array(pixels.length);
	pixels.forEach((pixel, i) => {
		const own = level[pixel]!;
		if (own < 0) return;
		const [px, py] = [pixel % width, Math.floor(pixel / width)];
		let sum = 0;
		let count = 0;
		for (let y = Math.max(0, py - 1); y <= Math.min(height - 1, py + 1); y++)
			for (let x = Math.max(0, px - 1); x <= Math.min(width - 1, px + 1); x++) {
				const other = level[y * width + x]!;
				if (other < 0) continue;
				sum += Math.abs(other - own);
				count++;
			}
		contrast[i] = sum / count;
	});
	const least = contrast.slice().sort()[pixels.length - wanted]!;
	const above = contrast.reduce((n, c) => n + (c > least ? 1 : 0), 0);
	let ties = wanted - above;
	return pixels.filter((_, i) => contrast[i]! > least || (contrast[i] === least && ties-- > 0));
}
