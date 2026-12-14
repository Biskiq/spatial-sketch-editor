/**
 * Independent G1 references: midpoint area quadrature over a rectangle or disc
 * with an analytic occluder test against axis-aligned blocker rectangles. It
 * shares no code with the sampler, the polygon integral, V1 or the estimator.
 */
export type V = readonly [number, number, number];

/** An axis-aligned opaque rectangle in the plane `axis` = `at`. */
export type Blocker = {
	readonly axis: 0 | 1 | 2;
	readonly at: number;
	/** Bounds on the two other axes, in increasing axis order. */
	readonly a: readonly [number, number];
	readonly b: readonly [number, number];
};

function blocked(p: V, q: V, blockers: readonly Blocker[]): boolean {
	for (const blocker of blockers) {
		const k = blocker.axis;
		const denominator = q[k] - p[k];
		if (denominator === 0) continue;
		const t = (blocker.at - p[k]) / denominator;
		if (!(t > 1e-9 && t < 1 - 1e-9)) continue;
		const [i, j] = k === 0 ? [1, 2] : k === 1 ? [0, 2] : [0, 1];
		const x = p[i]! + t * (q[i]! - p[i]!);
		const y = p[j]! + t * (q[j]! - p[j]!);
		if (x >= blocker.a[0] && x <= blocker.a[1] && y >= blocker.b[0] && y <= blocker.b[1]) return true;
	}
	return false;
}

/**
 * ∫ L cos_r cos_l / r² V dA for a downward-facing (−y) horizontal emitter at
 * height `h` centred at (cx, cz) — a rectangle of half-sizes (hx, hz) or, when
 * `disc` is set, a disc of radius hx. Returns { open, shadowed } with unit L.
 */
export function horizontalEmitterIrradiance(
	emitter: { readonly h: number; readonly cx: number; readonly cz: number; readonly hx: number; readonly hz: number; readonly disc?: boolean },
	p: V,
	n: V,
	blockers: readonly Blocker[],
	cells = 256,
) {
	let open = 0;
	let shadowed = 0;
	const sx = (2 * emitter.hx) / cells;
	const sz = (2 * emitter.hz) / cells;
	for (let i = 0; i < cells; i++) {
		for (let j = 0; j < cells; j++) {
			const x = -emitter.hx + (i + 0.5) * sx;
			const z = -emitter.hz + (j + 0.5) * sz;
			if (emitter.disc && x * x + z * z > emitter.hx * emitter.hx) continue;
			const q: V = [emitter.cx + x, emitter.h, emitter.cz + z];
			const d: V = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
			const r2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
			const r = Math.sqrt(r2);
			const cosR = (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / r;
			const cosL = d[1] / r; // n_L = −y and ω = d / r, so cos_l = n_L · (−ω) = d_y / r
			if (!(cosR > 0 && cosL > 0)) continue;
			const value = (cosR * cosL * sx * sz) / r2;
			open += value;
			if (!blocked(p, q, blockers)) shadowed += value;
		}
	}
	return { open, shadowed, lit: open > 0 ? shadowed / open : 1 };
}
