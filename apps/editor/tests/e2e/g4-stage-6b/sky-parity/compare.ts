/**
 * How far two tables of a recipe are apart, as numbers and as the light a World reads from them:
 * `compare.ts <folder> <recipe>`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { siteFrame } from '$lib/render/atmosphere';
import { createSpectralMedium } from '$lib/render/atmosphere/spectral/medium';
import type { MsBandSolution } from '$lib/render/atmosphere/spectral/ms-chords';
import { assembleDirectionalTable } from '$lib/render/atmosphere/spectral/ms-recipe';
import { decodeDirectionalTable } from '$lib/render/atmosphere/spectral/ms-table-file';
import {
	buildWorldAtmosphere,
	installWorldDirectional,
	worldBasis,
	worldRecipeTables,
} from '$lib/render/atmosphere/spectral/world';
import { RECIPES } from './recipes';

const [folder, name] = process.argv.slice(-2) as [string, string];
const recipe = RECIPES[name]!;
const medium = createSpectralMedium(recipe, worldBasis());
const [cpu, gpu] = (['cpu', 'gpu'] as const).map((side) => {
	const { table } = JSON.parse(readFileSync(join(folder, `${side}-${name}.json`), 'utf8'));
	const bytes = new Uint8Array(Buffer.from(table, 'base64'));
	const found = decodeDirectionalTable(medium, bytes.buffer);
	if (!found) throw new Error(`${side} ${name}: not the table of this recipe`);
	return found;
}) as [MsBandSolution, MsBandSolution];

const TERMS = 91;
const cells = cpu.moments.length / 12 / TERMS;
let apart = 0;
let size = 0;
let peak = 0;
const local: number[] = [];
for (let b = 0; b < 12; b += 1) {
	let most = 0;
	let worst = 0;
	for (let cell = 0; cell < cells; cell += 1) {
		const at = (b * cells + cell) * TERMS;
		let off = 0;
		for (let t = 0; t < TERMS; t += 1) {
			const d = gpu.moments[at + t]! - cpu.moments[at + t]!;
			apart += d * d;
			size += cpu.moments[at + t]! ** 2;
			off = Math.max(off, Math.abs(d));
		}
		most = Math.max(most, cpu.moments[at]!);
		worst = Math.max(worst, off);
		if (cpu.moments[at]! > 0) local.push(off / cpu.moments[at]!);
	}
	peak = Math.max(peak, worst / most);
}
local.sort((a, b) => a - b);
const ground = Math.max(
	...Array.from(
		cpu.groundIrradiance,
		(value, i) => Math.abs(gpu.groundIrradiance[i]! - value) / Math.max(...cpu.groundIrradiance),
	),
);

const world = (solution: MsBandSolution, altitude: number) => {
	installWorldDirectional(assembleDirectionalTable(medium, [solution]));
	const a = (altitude * Math.PI) / 180;
	return buildWorldAtmosphere(
		worldRecipeTables(recipe, 'coarse'),
		siteFrame(0),
		{ direction: [0, Math.sin(a), -Math.cos(a)], aboveLux: 127_500 },
		{ direction: [0, -1, 0], aboveLux: 0 },
		{ quality: 'coarse', sourcesKey: `${altitude}` },
	);
};
/** Relative to the light of the same direction. */
const sky = [45, 10, 0, -6, -12].map((altitude) => {
	const [a, b] = [world(cpu, altitude), world(gpu, altitude)];
	let worst = 0;
	for (let i = 0; i < a.field.data.length; i += 1)
		if (a.field.data[i]! > 0)
			worst = Math.max(worst, Math.abs(b.field.data[i]! / a.field.data[i]! - 1));
	const total = Math.max(...a.skyIrradiance.map((x, c) => Math.abs(b.skyIrradiance[c]! / x - 1)));
	return { altitude, direction: worst, irradiance: total };
});
writeFileSync(
	join(folder, `compare-${name}.json`),
	JSON.stringify({
		rms: Math.sqrt(apart / size),
		peak,
		ground,
		cellMedian: local[local.length >> 1],
		cell99: local[Math.floor(0.99 * local.length)],
		cellMost: local.at(-1),
		stops: cpu.diagnostics.map((d, i) => [d.orders, gpu.diagnostics[i]!.orders]),
		sky,
	}),
);
