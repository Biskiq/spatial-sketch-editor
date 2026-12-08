#!/usr/bin/env node
/**
 * Read the LF4 browser witness JSON and produce the review table.
 *
 * The witness already records the linear card mean and the evaluator's expected
 * incident illuminance, so this script does not resample PNGs. It refuses a
 * missing check or a backend disagreement above 0.1% rather than turning it
 * into a pass.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? join(import.meta.dirname, 'evidence'));
const read = async (name) => JSON.parse(await readFile(join(dir, name), 'utf8'));
const webgpu = await read('webgpu.json');
const webgl2 = await read('webgl2.json');
const luminance = (rgb) => rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;

for (const [name, report] of [['webgpu', webgpu], ['webgl2', webgl2]]) {
	const failed = Object.entries(report.checks ?? {}).filter(([, value]) => value !== true);
	if (failed.length > 0) throw new Error(`${name}: failed checks ${failed.map(([key]) => key).join(', ')}`);
}

const cases = Object.keys(webgpu.cases);
let maxRelativeCardDelta = 0;
const rows = cases.map((id) => {
	const a = webgpu.cases[id];
	const b = webgl2.cases[id];
	const card = luminance(a.card.mean);
	const other = luminance(b.card.mean);
	const relative = card === 0 ? Math.abs(other) : Math.abs(other - card) / card;
	maxRelativeCardDelta = Math.max(maxRelativeCardDelta, relative);
	return {
		id,
		label: a.label,
		sunAltitudeDegrees: a.sun.altitudeDegrees,
		directNormalLux: a.sun.directNormalLux,
		expectedCardLux: a.expectedCardLux,
		cardLuminance: card,
		cardOverExpected: a.expectedCardLux === 0 ? null : card / a.expectedCardLux,
		litOverShadow: a.shadow.litOverShadow,
		archPatchX: a.archPatch.x,
		archPatchLift: a.archPatch.lift,
		sunDiscContrast: a.sunDiscContrast,
		moonDiscContrast: a.moonDiscContrast,
		webgl2CardLuminance: other,
		webgl2RelativeDelta: relative,
	};
});
if (maxRelativeCardDelta > 1e-3) {
	throw new Error(`backends disagree on the card by ${(maxRelativeCardDelta * 100).toFixed(4)}%`);
}

const report = {
	source: 'apps/editor/tests/e2e/lf4-qualification/run.mjs',
	site: 'Toronto 43.6532 N, 79.3832 W, 76 m, north bearing 0; haze 0.15',
	baseline: 'held EV 0 (gain = 1) for every case',
	displayTransform: 'linear float readback; PNG uses a fixed Reinhard 1/1000 and sRGB for review only',
	maxRelativeCardDelta,
	rows,
};
await writeFile(join(dir, 'measure-lf4.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ maxRelativeCardDelta, rows: rows.map((row) => ({
	id: row.id, cardOverExpected: row.cardOverExpected, litOverShadow: row.litOverShadow, patchX: row.archPatchX,
})) }, null, 2));
