/** Seeded Monte-Carlo plane-parallel slab, HG phase. Returns downward flux
 * leaving the base per unit incident flux, split by scattering order. */
export function slab(tau: number, source: 'beam' | 'sky' | 'ground', mu0: number, photons: number, seed = 1, omega = 0.999, g = 0.82) {
	let s = seed >>> 0;
	const rnd = () => ((s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0), ((s ^ (s >>> 13)) >>> 0) / 4294967296);
	const sampleHG = () => {
		const r = rnd(), t = (1 - g * g) / (1 - g + 2 * g * r);
		return (1 + g * g - t * t) / (2 * g);
	};
	const out = { direct: 0, first: 0, multiple: 0 };
	for (let p = 0; p < photons; p++) {
		// z: optical depth from top (0) to base (tau); mu > 0 travels down.
		let z: number, mu: number;
		if (source === 'beam') (z = 0), (mu = mu0);
		else if (source === 'sky') (z = 0), (mu = Math.sqrt(rnd() || 1e-12));
		else (z = tau), (mu = -Math.sqrt(rnd() || 1e-12));
		let w = 1, order = 0;
		for (;;) {
			const step = -Math.log(1 - rnd()) ;
			const zn = z + step * mu;
			if (zn >= tau) {
				if (mu > 0) out[order === 0 ? 'direct' : order === 1 ? 'first' : 'multiple'] += w;
				break;
			}
			if (zn <= 0) break;
			z = zn;
			w *= omega;
			if (w < 1e-4) break;
			order++;
			const c = sampleHG(), phi = 2 * Math.PI * rnd(), st = Math.sqrt(Math.max(0, 1 - mu * mu)), sc = Math.sqrt(Math.max(0, 1 - c * c));
			mu = mu * c + st * sc * Math.cos(phi);
		}
	}
	for (const k of ['direct', 'first', 'multiple'] as const) out[k] /= photons;
	return out;
}
