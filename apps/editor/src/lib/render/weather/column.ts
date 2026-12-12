/** Flux units throughout (2πμ times ordinate radiance). τ grows downwards.
 * Eliminate the upward unknown from the base up, then back-substitute.
 * Each slab sees exactly the beam flux lost between its two faces. */
export function column(
	depth: number,
	cosine: number,
	beam: number,
	sky: number,
	ground: number,
	n = 16,
	omega = 0.999,
	g = 0.82,
) {
	if (
		!Number.isInteger(n) ||
		n < 1 ||
		n > 4096 ||
		depth < 0 ||
		cosine <= 0 ||
		cosine > 1 ||
		omega < 0 ||
		omega > 1 ||
		Math.abs(g) > 1
	)
		throw new RangeError('column');
	const h = (depth * Math.sqrt(3)) / n;
	const same = (1 + g) / 2,
		cross = 1 - same;
	const diag = 1 + h * (1 - omega * same),
		off = h * omega * cross;
	const det = (diag - off) * (diag + off);
	const a = diag / det,
		b = off / det;
	const step = Math.exp(-depth / (n * cosine));
	const lost = beam * -Math.expm1(-depth / (n * cosine));
	const gain = new Float64Array(n),
		bias = new Float64Array(n);
	let R = 0,
		S = ground;
	for (let i = n - 1; i >= 0; i--) {
		const q = omega * lost * step ** i;
		const inv = 1 / (1 - b * R);
		gain[i] = a * inv;
		bias[i] = (b * S + q * (a * same + b * cross)) * inv;
		S = a * (R * bias[i]! + S) + q * (b * same + a * cross);
		R = b + a * R * gain[i]!;
	}
	const up = R * sky + S;
	let down = sky;
	// Independent streaming solves for orders zero and one. Subtract these
	// discrete orders, never a continuous Beer term from a discrete solution.
	let d0 = sky,
		u0 = ground,
		d1 = 0,
		u1 = 0;
	const t = 1 / (1 + h);
	for (let i = 0; i < n; i++) {
		down = gain[i]! * down + bias[i]!;
		d0 *= t;
		u0 *= t;
		const other = t ** (n - i);
		d1 = t * (d1 + omega * (same * lost * step ** i + h * (same * d0 + cross * ground * other)));
		u1 =
			t *
			(u1 + omega * (cross * lost * step ** (n - i - 1) + h * (same * u0 + cross * sky * other)));
	}
	const direct = beam * step ** n;
	// Sum absorption independently using the upwind cell intensities.
	let absorbed = (beam - direct) * (1 - omega),
		U = ground;
	const D = new Float64Array(n + 1);
	D[0] = sky;
	for (let i = 0; i < n; i++) D[i + 1] = gain[i]! * D[i]! + bias[i]!;
	for (let i = n - 1; i >= 0; i--) {
		U = (U + off * D[i + 1]! + omega * cross * lost * step ** i) / diag;
		absorbed += h * (1 - omega) * (D[i + 1]! + U);
	}
	return {
		up,
		down,
		direct,
		absorbed,
		firstDown: d1,
		firstUp: u1,
		multipleDown: !omega ? 0 : Math.max(0, down - d0 - d1),
		multipleUp: !omega ? 0 : Math.max(0, up - u0 - u1),
	};
}
