/** Development reading of one completed local cube face (RGBA, row-major). */
export function faceSummary(face: ArrayLike<number>, size: number) {
	let max = 0;
	let sum = 0;
	const rgb = [0, 0, 0];
	let finite = true;
	for (let i = 0; i < face.length; i += 4) {
		const r = face[i]!,
			g = face[i + 1]!,
			b = face[i + 2]!;
		const value = Math.max(r, g, b);
		if (!Number.isFinite(value)) finite = false;
		max = Math.max(max, value);
		sum += value;
		rgb[0] += r;
		rgb[1] += g;
		rgb[2] += b;
	}
	const pixels = face.length / 4;
	const centre = Math.floor(size / 2);
	const c = (centre * size + centre) * 4;
	return {
		max: +max.toFixed(4),
		mean: +(sum / pixels).toFixed(5),
		meanRgb: rgb.map((ch) => +(ch / pixels).toFixed(5)),
		centreRgb: [face[c]!, face[c + 1]!, face[c + 2]!],
		finite,
	};
}
