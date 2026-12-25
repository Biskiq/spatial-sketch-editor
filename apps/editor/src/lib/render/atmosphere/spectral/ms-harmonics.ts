/**
 * The harmonic side of the E1 directional solver: radiance on the nodes to
 * moments, and moments to the scattered fields.
 *
 * A scattered field is a sum of `degree` harmonics, so its moments are all there
 * is to know about it. They are the solver's result, and what is stored and sent:
 * 0.7 million numbers for a World, where the aerosol field on the nodes has 4.6.
 */

import type { MsGrid } from './ms-grid';

/** Harmonic moments of the current radiance per band and cell: [band][cell][term]. */
export function projectMoments(
	grid: MsGrid,
	bands: number,
	radiance: Float32Array,
	moments: Float64Array,
): void {
	const o = grid.options;
	const N = grid.nodeCount;
	const T = grid.termCount;
	const M = o.degree + 1;
	const cells = o.radiusCount * o.cosineCount;
	const fourier = new Float64Array(grid.viewCount * M);
	for (let b = 0; b < bands; b += 1)
		for (let cell = 0; cell < cells; cell += 1) {
			const i = Math.floor(cell / o.cosineCount);
			const nodeBase = b * N + cell * grid.viewCount * grid.azimuthCount;
			fourier.fill(0);
			for (let k = 0; k < grid.viewCount; k += 1)
				for (let q = 0; q < grid.azimuthCount; q += 1) {
					const v = radiance[nodeBase + k * grid.azimuthCount + q]! * grid.azimuthWeights[q]!;
					if (v === 0) continue;
					for (let m = 0; m < M; m += 1) fourier[k * M + m] += v * grid.fourier[q * M + m]!;
				}
			const out = (b * cells + cell) * T;
			for (let t = 0; t < T; t += 1) moments[out + t] = 0;
			for (let k = 0; k < grid.viewCount; k += 1) {
				const wk = grid.viewWeights[i * grid.viewCount + k]!;
				if (wk === 0) continue;
				const leg = (i * grid.viewCount + k) * T;
				for (let t = 0; t < T; t += 1)
					moments[out + t] += wk * grid.legendre[leg + t]! * fourier[k * M + grid.termM[t]!]!;
			}
		}
}

/** Scattered fields on the nodes from moments: Rayleigh (l = 0, 2) and Henyey–Greenstein (`g^l`). */
export function synthesizeFields(
	grid: MsGrid,
	bands: number,
	moments: Float64Array,
	g: number,
	rayleighField: Float32Array,
	aerosolField: Float32Array,
): void {
	const o = grid.options;
	const N = grid.nodeCount;
	const T = grid.termCount;
	const M = o.degree + 1;
	const cells = o.radiusCount * o.cosineCount;
	const gl = Array.from({ length: o.degree + 1 }, (_, l) => g ** l);
	const sumA = new Float64Array(M);
	const sumR = new Float64Array(3);
	for (let b = 0; b < bands; b += 1)
		for (let cell = 0; cell < cells; cell += 1) {
			const i = Math.floor(cell / o.cosineCount);
			const mom = (b * cells + cell) * T;
			const nodeBase = b * N + cell * grid.viewCount * grid.azimuthCount;
			for (let k = 0; k < grid.viewCount; k += 1) {
				const leg = (i * grid.viewCount + k) * T;
				sumA.fill(0);
				sumR.fill(0);
				for (let t = 0; t < T; t += 1) {
					const l = grid.termL[t]!;
					const v = moments[mom + t]! * grid.legendre[leg + t]!;
					sumA[grid.termM[t]!] += gl[l]! * v;
					if (l === 0) sumR[0] += v;
					else if (l === 2) sumR[grid.termM[t]!] += 0.1 * v;
				}
				for (let q = 0; q < grid.azimuthCount; q += 1) {
					const f = q * M;
					let a = 0;
					for (let m = 0; m < M; m += 1) a += sumA[m]! * grid.fourier[f + m]!;
					const node = nodeBase + k * grid.azimuthCount + q;
					aerosolField[node] = a;
					rayleighField[node] =
						sumR[0]! + sumR[1]! * grid.fourier[f + 1]! + sumR[2]! * grid.fourier[f + 2]!;
				}
			}
		}
}

/**
 * The aerosol field of one band on the nodes, from its delivered moments: `each`
 * receives every node in order.
 */
export function synthesizeAerosol(
	grid: MsGrid,
	moments: Float32Array,
	band: number,
	g: number,
	each: (node: number, value: number) => void,
): void {
	const o = grid.options;
	const T = grid.termCount;
	const M = o.degree + 1;
	const cells = o.radiusCount * o.cosineCount;
	const gl = Array.from({ length: M }, (_, l) => g ** l);
	const sums = new Float64Array(M);
	let node = 0;
	for (let cell = 0; cell < cells; cell += 1) {
		const row = Math.floor(cell / o.cosineCount) * grid.viewCount;
		const at = (band * cells + cell) * T;
		for (let k = 0; k < grid.viewCount; k += 1) {
			const leg = (row + k) * T;
			sums.fill(0);
			for (let t = 0; t < T; t += 1)
				sums[grid.termM[t]!] += gl[grid.termL[t]!]! * moments[at + t]! * grid.legendre[leg + t]!;
			for (let q = 0; q < grid.azimuthCount; q += 1) {
				let value = 0;
				for (let m = 0; m < M; m += 1) value += sums[m]! * grid.fourier[q * M + m]!;
				each(node, value);
				node += 1;
			}
		}
	}
}
