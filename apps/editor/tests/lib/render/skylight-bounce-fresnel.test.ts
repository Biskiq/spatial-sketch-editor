/**
 * LF6 PBR capture qualification. three.js scales a physical hit's diffuse by
 * what its specular interface transmits toward the viewer; the capture keeps
 * one view-independent lobe with that factor averaged over the outgoing flux.
 * These cases rebuild the display factors from three.js's own formulas (Schlick
 * for direct light, its shipped DFG table for indirect light, Schlick for the
 * clearcoat) and require the captured diffuse exitance to match them.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import {
	CLEARCOAT_FLUX_FRESNEL,
	FLUX_NODES,
	GRAZING_POWER,
	GRAZING_SCALE,
} from '$lib/render/skylight/bounce-material';

const schlick = (f0: number, f90: number, cosine: number) => f0 + (f90 - f0) * (1 - cosine) ** 5;

/** three.js's 16² RG half-float DFG table, sampled bilinearly at (roughness, n·v). */
function dfgTable() {
	const source = createRequire(import.meta.url).resolve('three/src/nodes/functions/BSDF/DFGLUT.js');
	const text = readFileSync(source, 'utf8');
	const body = text.slice(text.indexOf('new Uint16Array( ['), text.indexOf('] );'));
	const data = [...body.matchAll(/0x[0-9a-f]{4}/g)].map((m) => DataUtils.fromHalfFloat(Number(m[0])));
	expect(data.length).toBe(2 * 16 * 16);
	return (roughness: number, mu: number): [number, number] => {
		const x = Math.min(15, Math.max(0, roughness * 16 - 0.5));
		const y = Math.min(15, Math.max(0, mu * 16 - 0.5));
		const x0 = Math.floor(x);
		const y0 = Math.floor(y);
		const x1 = Math.min(15, x0 + 1);
		const y1 = Math.min(15, y0 + 1);
		const tx = x - x0;
		const ty = y - y0;
		const at = (i: number, j: number, c: number) => data[2 * (j * 16 + i) + c]!;
		const lerp = (c: number) =>
			(1 - ty) * ((1 - tx) * at(x0, y0, c) + tx * at(x1, y0, c)) +
			ty * ((1 - tx) * at(x0, y1, c) + tx * at(x1, y1, c));
		return [lerp(0), lerp(1)];
	};
}

/** The display's indirect diffuse share at one view: 1 − (FssEss + Fms·Ems). */
function indirectShare(dfg: ReturnType<typeof dfgTable>, f0: number, f90: number, r: number, mu: number) {
	const [a, b] = dfg(r, mu);
	const single = f0 * a + f90 * b;
	const ems = 1 - (a + b);
	const favg = f0 + (1 - f0) / 21;
	return 1 - (single + ((single * favg) / (1 - ems * favg)) * ems);
}

/** Flux mean (1/π)∫ g(v) cos θ_v dω_v of the display's direct share for light at μ_l. */
function directFluxMean(f0: number, f90: number, muLight: number) {
	const light = [Math.sqrt(1 - muLight * muLight), 0, muLight];
	const steps = 96;
	let total = 0;
	for (let i = 0; i < steps; i++) {
		const theta = ((i + 0.5) / steps) * (Math.PI / 2);
		for (let k = 0; k < 2 * steps; k++) {
			const phi = ((k + 0.5) / (2 * steps)) * 2 * Math.PI;
			const view = [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
			const half = view.map((v, c) => v + light[c]!);
			const length = Math.hypot(...half);
			const vh = (view[0]! * half[0]! + view[1]! * half[1]! + view[2]! * half[2]!) / length;
			const omega = Math.sin(theta) * (Math.PI / 2 / steps) * (Math.PI / steps);
			total += (1 - schlick(f0, f90, vh)) * Math.cos(theta) * omega;
		}
	}
	return total / Math.PI;
}

/** Representative physical finishes: f0 per channel, f90 and roughness. */
const FINISHES = {
	'matte dielectric': { f0: [0.04], f90: 1, roughness: 1 },
	'satin dielectric': { f0: [0.04], f90: 1, roughness: 0.5 },
	'gloss dielectric': { f0: [0.04], f90: 1, roughness: 0.1 },
	'ior 1.8 lacquer': { f0: [((1.8 - 1) / (1.8 + 1)) ** 2], f90: 1, roughness: 0.3 },
	'tinted specular': { f0: [0.04, 0.02, 0.008], f90: 1, roughness: 0.4 },
	'no specular': { f0: [0], f90: 0, roughness: 0.5 },
} as const;

describe('LF6 PBR capture against the display diffuse', () => {
	const dfg = dfgTable();

	it.each(Object.entries(FINISHES))('%s: direct light at every elevation', (_, finish) => {
		for (const f0 of finish.f0) {
			for (const mu of [0.02, 0.1, 0.3, 0.5, 0.8, 1]) {
				const display = directFluxMean(f0, finish.f90, mu);
				const capture = 1 - (f0 + (finish.f90 - f0) * GRAZING_SCALE * (1 - mu) ** GRAZING_POWER);
				expect(Math.abs(capture - display)).toBeLessThan(1e-3);
				// The earlier Lambert capture omitted the factor entirely.
				if (f0 > 0) expect(1 - display).toBeGreaterThan(0.007);
			}
		}
	});

	it.each(Object.entries(FINISHES))('%s: indirect light', (_, finish) => {
		for (const f0 of finish.f0) {
			let display = 0;
			const steps = 512;
			for (let i = 0; i < steps; i++) {
				const t = (i + 0.5) / steps;
				display += indirectShare(dfg, f0, finish.f90, finish.roughness, Math.sqrt(t)) / steps;
			}
			const capture = FLUX_NODES.reduce(
				(sum, [mu, weight]) => sum + weight * indirectShare(dfg, f0, finish.f90, finish.roughness, mu),
				0,
			);
			expect(Math.abs(capture - display)).toBeLessThan(0.003);
		}
	});

	it('integrates the flux weight exactly', () => {
		expect(FLUX_NODES.reduce((sum, [, weight]) => sum + weight, 0)).toBeCloseTo(1, 8);
	});

	it('averages the clearcoat Schlick term over the outgoing flux', () => {
		let mean = 0;
		const steps = 4096;
		for (let i = 0; i < steps; i++) mean += schlick(0.04, 1, Math.sqrt((i + 0.5) / steps)) / steps;
		expect(CLEARCOAT_FLUX_FRESNEL).toBeCloseTo(mean, 5);
	});
});
