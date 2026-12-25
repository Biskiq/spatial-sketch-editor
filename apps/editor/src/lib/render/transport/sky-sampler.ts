/**
 * G3 · the disc-free sky as a next-event source: a lat-long proposal with a
 * density evaluable for any BSDF-sampled direction.
 *
 * Built in the World frame (y up) from the accepted disc-free field: each cell
 * weighs luminance (2×2 interior samples) × its exact solid angle, a direction
 * is sampled uniformly in solid angle inside the chosen cell, and no Jacobian
 * is applied twice. A fixed share of a uniform sphere keeps full support where
 * the table reads zero; a zero total is the uniform proposal alone. Resolution
 * is independent of the sky evaluator, and the Sun disc is never in the field
 * (it is the distant source's own cone), so no second Sun appears.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';

export const SKY_COLUMNS = 64;
export const SKY_ROWS = 32;
/** The uniform-sphere share of the proposal (full support). */
export const SKY_UNIFORM_SHARE = 0.1;

const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export type SkySampler = {
	sample(u0: number, u1: number, u2: number): { direction: Vec3; pdf: number };
	pdf(direction: Vec3): number;
	/** ∫ luminance dω of the table (a selection weight). */
	readonly power: number;
	readonly cells: number;
	readonly bytes: number;
	/** Row by row from the zenith: the chance to pick a cell up to this one, and its density. */
	table(): { cumulative: Float64Array; density: Float64Array; readonly share: number };
};

function direction(cosTheta: number, phi: number): Vec3 {
	const sin = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
	return [sin * Math.cos(phi), cosTheta, sin * Math.sin(phi)];
}

export function createSkySampler(radiance: (d: Vec3) => Rgb): SkySampler {
	const n = SKY_COLUMNS * SKY_ROWS;
	const mass = new Float64Array(n);
	const omega = new Float64Array(n);
	const dPhi = (2 * Math.PI) / SKY_COLUMNS;
	let total = 0;
	for (let j = 0; j < SKY_ROWS; j++) {
		const c0 = Math.cos((j * Math.PI) / SKY_ROWS);
		const c1 = Math.cos(((j + 1) * Math.PI) / SKY_ROWS);
		for (let i = 0; i < SKY_COLUMNS; i++) {
			let l = 0;
			for (const a of [0.25, 0.75])
				for (const b of [0.25, 0.75])
					l += Math.max(0, luminance(radiance(direction(c0 + a * (c1 - c0), (i + b) * dPhi))));
			const cell = j * SKY_COLUMNS + i;
			omega[cell] = dPhi * (c0 - c1);
			mass[cell] = (l / 4) * omega[cell]!;
			if (!Number.isFinite(mass[cell]!)) mass[cell] = 0;
			total += mass[cell]!;
		}
	}
	const table = total > 0 ? 1 - SKY_UNIFORM_SHARE : 0;
	const cdf = new Float64Array(n);
	let running = 0;
	for (let k = 0; k < n; k++) cdf[k] = total > 0 ? (running += mass[k]!) / total : (k + 1) / n;
	const cellOf = (d: Vec3) => {
		const theta = Math.acos(Math.min(1, Math.max(-1, d[1])));
		let phi = Math.atan2(d[2], d[0]);
		if (phi < 0) phi += 2 * Math.PI;
		const j = Math.min(SKY_ROWS - 1, Math.floor((theta / Math.PI) * SKY_ROWS));
		const i = Math.min(SKY_COLUMNS - 1, Math.floor(phi / dPhi));
		return j * SKY_COLUMNS + i;
	};
	const pdf = (d: Vec3) => {
		const cell = cellOf(d);
		const tabled = total > 0 ? mass[cell]! / (total * omega[cell]!) : 0;
		return table * tabled + (1 - table) / (4 * Math.PI);
	};
	return {
		power: total,
		cells: n,
		bytes: mass.byteLength + omega.byteLength + cdf.byteLength,
		pdf,
		table: () => ({
			cumulative: cdf,
			density: mass.map((m, k) => (total > 0 ? m / (total * omega[k]!) : 0)),
			share: table,
		}),
		sample(u0, u1, u2) {
			if (u0 >= table) {
				const z = 1 - 2 * u1;
				const d = direction(z, 2 * Math.PI * u2);
				return { direction: d, pdf: pdf(d) };
			}
			const u = u0 / table;
			let lo = 0;
			let hi = n - 1;
			while (lo < hi) {
				const mid = (lo + hi) >> 1;
				if (cdf[mid]! <= u) lo = mid + 1;
				else hi = mid;
			}
			const j = Math.floor(lo / SKY_COLUMNS);
			const i = lo % SKY_COLUMNS;
			const c0 = Math.cos((j * Math.PI) / SKY_ROWS);
			const c1 = Math.cos(((j + 1) * Math.PI) / SKY_ROWS);
			const d = direction(c0 + u1 * (c1 - c0), (i + u2) * dPhi);
			// Evaluate the tabled term from the chosen cell directly so acos
			// rounding at cell edges never jumps to an adjacent cell's density.
			const tabled = total > 0 ? mass[lo]! / (total * omega[lo]!) : 0;
			return { direction: d, pdf: table * tabled + (1 - table) / (4 * Math.PI) };
		},
	};
}
