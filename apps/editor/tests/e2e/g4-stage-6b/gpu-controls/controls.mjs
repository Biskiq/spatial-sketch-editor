/**
 * G4 CP3C.2 · the three B controls with the photons on the GPU, as production traces them.
 *
 *   node apps/editor/tests/e2e/g4-stage-6b/gpu-controls/controls.mjs
 *
 * Both sides launch by an aimed budget, as production does; the photons alone get the split of it that
 * has the least error here. The other side then gets the least work of a ladder that matches that error.
 * Both choices are made on seeds of their own.
 *
 * `BUDGETS=1,32` multiplies the work of `c2-controls` on both sides alike; 32 is about what production
 * gives one source. `PAIRS=<n>` pairs, 48 at budget 1 and 12 above. `OUT=<file>` keeps the rows.
 * Needs WebGPU, and python3 with NumPy for the truth. Run it on an idle machine.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const editor = resolve(here, '../../../..');
const experiments = resolve(editor, '../../broad-research/constructive-optics/g4-transport-experiments');
const req = createRequire(join(editor, 'package.json'));
const truths = JSON.parse(execFileSync('python3', ['-B', 'export_reference.py'], { cwd: join(experiments, 'flux'), encoding: 'utf8', maxBuffer: 2 ** 24 }));
/** Splits that production can choose: a quarter anywhere, even shares aimed, and what is left to one of them. */
const AIMS = {
	sphere: [{ general: 0.5, aimed: [0.5] }, { general: 0.25, aimed: [0.5] }],
	block: [{ general: 0.5, aimed: [0.5] }, { general: 0.25, aimed: [0.5] }],
	mirror: [{ general: 0.5, aimed: [0.25, 0.25] }, { general: 0.25, aimed: [0.5, 0.25] }, { general: 0.25, aimed: [0.25, 0.5] }],
};
const LADDER = {
	sphere: [256, 512, 1024, 2048].map((draws) => ({ draws, residual: 0 })),
	block: [16, 64].flatMap((draws) => [128, 256, 512, 1024].map((residual) => ({ draws, residual }))),
	mirror: [{ draws: 4, residual: 256 }, { draws: 16, residual: 256 }],
};
const DESIGN = 16;
const ROOTS = 1024;

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const spread = (values) => {
	const m = values.reduce((s, v) => s + v, 0) / values.length;
	return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
};
let state = 7;
const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
const interval = (rows, of) => {
	const all = Array.from({ length: 4000 }, () => of(rows.map(() => rows[Math.floor(random() * rows.length)]))).sort((a, b) => a - b);
	return [all[100], all[3899]];
};
const round = (_, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v);

const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
const { chromium } = req('playwright');
const server = await createServer({ root: editor, configFile: join(here, '../vite.config.ts'), server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'] });
const out = [];
try {
	const page = await browser.newPage();
	page.on('pageerror', (error) => console.error(String(error).slice(0, 1500)));
	await page.goto(`${server.resolvedUrls.local[0]}${relative(editor, here).replaceAll('\\', '/')}/page.html`);
	await page.waitForFunction(() => window.controlPairs, null, { timeout: 120_000 });
	for (const name of (process.env.ONLY ?? 'sphere,block,mirror').split(',')) {
		let chosen = null;
		for (const budget of (process.env.BUDGETS ?? '1,32').split(',').map(Number)) {
			const count = Number(process.env.PAIRS ?? (budget === 1 ? 48 : 12));
			const run = (aims, work, n, first, times = 1) => page.evaluate((asked) => window.controlPairs(...asked), [name, truths, aims, times * ROOTS, work, n, first]);
			const sdOf = ({ pairs, peak }, arm) => spread(pairs.map((row) => row[arm].cells[peak]));
			// Error falls with the root of the work on both sides, so one choice holds for all budgets.
			if (!chosen) {
				let [aims, target] = [null, Infinity];
				for (const each of AIMS[name]) {
					const sd = sdOf(await run(each, LADDER[name][0], DESIGN, 1000), 'general');
					if (sd < target) [aims, target] = [each, sd];
				}
				const design = [];
				for (const each of LADDER[name]) {
					const got = await run(aims, each, DESIGN, 2000);
					design.push({ ...each, ms: median(got.pairs.map((row) => row.other.ms)), ratio: got.pairs[0].other.cells ? sdOf(got, 'other') / target : null });
				}
				// A margin for what sixteen seeds can say of a spread.
				const work = design.filter(({ ratio }) => ratio === null || ratio <= 1 / 1.3).sort((a, b) => a.ms - b.ms)[0] ?? design.at(-1);
				chosen = { aims, design, work };
			}
			const { aims, design } = chosen;
			const work = { draws: budget * chosen.work.draws, residual: budget * chosen.work.residual };
			const { pairs, peak, reference } = await run(aims, work, count, 0, budget);
			const speed = (rows) => median(rows.map((row) => row.general.ms)) / median(rows.map((row) => row.other.ms));
			const judged = pairs[0].other.cells !== null;
			const error = (rows) => spread(rows.map((row) => row.other.cells[peak])) / spread(rows.map((row) => row.general.cells[peak]));
			const total = (arm) => pairs.map((row) => row[arm].cells.reduce((s, v) => s + v, 0));
			const own = {
				control: name, budget, pairs: count, aims, work: { general: budget * ROOTS, draws: work.draws, residual: work.residual }, design,
				ms: { general: median(pairs.map((row) => row.general.ms)), other: median(pairs.map((row) => row.other.ms)), integral: median(pairs.map((row) => row.other.integralMs)) },
				speed: speed(pairs), speed95: interval(pairs, speed),
				peakErrorRatio: judged ? error(pairs) : null, peakErrorRatio95: judged ? interval(pairs, error) : null,
				/** Mean light of the patch: both arms against each other, in standard errors. */
				apartZ: judged ? (() => {
					const [a, b] = [total('general'), total('other')];
					const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
					return (mean(b) - mean(a)) / Math.hypot(spread(a), spread(b)) * Math.sqrt(count);
				})() : null,
				generalPeak: pairs.reduce((s, row) => s + row.general.cells[peak], 0) / count / reference[peak],
				undecided: Math.max(...pairs.map((row) => Math.max(row.general.undecided, row.other.undecided))),
			};
			own.clearsTen = own.speed95[0] >= 10 && (!judged || own.peakErrorRatio95[1] <= 1);
			out.push(own);
			console.log(JSON.stringify(own, round));
		}
	}
} finally {
	await browser.close();
	await server.close();
}
if (process.env.OUT) writeFileSync(process.env.OUT, `${JSON.stringify({ contract: 'c2-controls-gpu/v1', rows: out }, round, '\t')}\n`);
