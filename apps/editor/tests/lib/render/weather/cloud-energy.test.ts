import { expect, it } from 'vitest';
import { cloudMissParts } from '$lib/render/weather/clouds';
import { column } from '$lib/render/weather/column';
import { slab } from './slab-reference';

/** Component-wise energy qualification of the overcast cloud miss.
 * Each component is a downward flux at the base per unit incident flux,
 * integrated over the receiver hemisphere and compared with an independent
 * seeded Monte-Carlo slab (HG g = 0.82, omega = 0.999). The two-stream
 * column is a declared scheme limit: its residuals are recorded, bounded and
 * never folded into one aggregate. */
const layer = {
	base: 400,
	top: 650,
	originX: 7,
	originZ: 15,
	phaseX: 30,
	phaseZ: -51,
	seed: 14,
	coverage: 1,
	opticalDepth: 4,
	precipitation: 0.8,
};
// Declared absolute bounds per unit incident flux. Two-stream Sun multiple
// scattering is the known scheme limit (measured worst 0.100 at tau 10, mu0 1).
const BOUNDS = { transmitted: 0.01, sky: 0.05, ground: 0.02, first: 0.02, multiple: 0.12, closure: 1e-11 };

function hemisphere(opticalDepth: number, mu0: number, n: number, m: number) {
	const sun = [Math.sqrt(1 - mu0 * mu0), mu0, 0] as const;
	const w = {
		layer: { ...layer, opticalDepth },
		bodies: [{ direction: sun, directNormalIlluminance: [1, 1, 1] as const }],
		sky: [1, 1, 1] as const,
		ground: [1, 1, 1] as const,
	};
	const sum = { transmitted: 0, sky: 0, ground: 0, first: 0, multiple: 0 };
	// Cosine-weighted stratified quadrature: each sample carries pi/(n m) of flux.
	for (let i = 0; i < n; i++)
		for (let j = 0; j < m; j++) {
			const mu = Math.sqrt((i + 0.5) / n),
				s = Math.sqrt(1 - mu * mu),
				phi = (2 * Math.PI * (j + 0.5)) / m;
			const p = cloudMissParts(w, [0, 0, 0], [s * Math.cos(phi), mu, s * Math.sin(phi)])!;
			const k = Math.PI / (n * m);
			// Clear-sky radiance 1/pi carries unit flux into the transmitted term.
			sum.transmitted += (k * p.transmitted) / Math.PI;
			sum.sky += k * p.sky;
			sum.ground += k * p.ground;
			sum.first += (k * p.first[0]!) / mu0;
			sum.multiple += (k * p.multiple[0]!) / mu0;
		}
	return sum;
}

it('qualifies each cloud-miss component against an independent Monte-Carlo slab', () => {
	const rows = [];
	const worst = { transmitted: 0, sky: 0, ground: 0, first: 0, multiple: 0, closure: 0, noise: 0 };
	for (const opticalDepth of [0.1, 1, 4, 10, 30])
		for (const mu0 of [1, 0.5]) {
			const got = hemisphere(opticalDepth, mu0, 96, 64);
			const coarse = hemisphere(opticalDepth, mu0, 48, 32);
			const N = 40000,
				beam = slab(opticalDepth, 'beam', mu0, N, 3),
				sky = slab(opticalDepth, 'sky', mu0, N, 5),
				ground = slab(opticalDepth, 'ground', mu0, N, 7);
			const ref = {
				transmitted: sky.direct,
				sky: sky.first + sky.multiple,
				ground: ground.first + ground.multiple,
				first: beam.first,
				multiple: beam.multiple,
			};
			const err = Object.fromEntries(
				(Object.keys(ref) as (keyof typeof ref)[]).map((k) => [k, got[k] - ref[k]]),
			) as typeof ref;
			for (const k of Object.keys(ref) as (keyof typeof ref)[])
				worst[k] = Math.max(worst[k], Math.abs(err[k]));
			worst.noise = Math.max(
				worst.noise,
				...(Object.keys(ref) as (keyof typeof ref)[]).map((k) => Math.abs(got[k] - coarse[k])),
			);
			// Energy closure per component of the column solve the miss composes.
			for (const [beamIn, skyIn, groundIn] of [
				[mu0, 0, 0],
				[0, 1, 0],
				[0, 0, 1],
			]) {
				const c = column(opticalDepth, mu0, beamIn!, skyIn!, groundIn!);
				worst.closure = Math.max(
					worst.closure,
					Math.abs(c.up + c.down + c.direct + c.absorbed - beamIn! - skyIn! - groundIn!),
				);
			}
			rows.push({ opticalDepth, mu0, err });
		}
	console.log(JSON.stringify({ worst, rows }, (_, v) => (typeof v === 'number' ? +v.toFixed(4) : v)));
	expect(worst.closure).toBeLessThan(BOUNDS.closure);
	expect(worst.noise).toBeLessThan(0.01);
	for (const k of ['transmitted', 'sky', 'ground', 'first', 'multiple'] as const)
		expect(worst[k], k).toBeLessThan(BOUNDS[k]);
}, 300_000);
