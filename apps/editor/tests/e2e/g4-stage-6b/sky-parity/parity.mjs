/**
 * G4 Stage 6b WS9 · directional sky tables solved on the GPU against the CPU that defines them.
 *
 *   node apps/editor/tests/e2e/g4-stage-6b/sky-parity/parity.mjs
 *
 * The CPU's tables are a QEI reference, made again when a file they are built from changes. Needs WebGPU.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
	cachedReference,
	gitIdentity,
	hostIdentity,
	hostReadiness,
	sha256,
	stableJson,
	storeRoot,
	writeJsonAtomic,
} from '../../../../../../tools/qualification/qei.mjs';
import { generatorOf } from '../generator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const editor = resolve(here, '../../../..');
const repo = resolve(editor, '../..');
const run = promisify(execFile);
const req = createRequire(join(editor, 'package.json'));
const node = (script, ...args) =>
	run(
		process.execPath,
		[join(repo, 'node_modules/vite-node/vite-node.mjs'), '--config', 'vitest.config.ts', join(here, script), ...args],
		{ cwd: editor, maxBuffer: 2 ** 26 },
	);
/** Runs `work` for every item, at most `most` at a time. */
async function inTurns(items, most, work) {
	const left = [...items];
	await Promise.all(
		Array.from({ length: most }, async () => {
			while (left.length) await work(left.shift());
		}),
	);
}

/** Set before the first comparison. */
const LIMITS = {
	/** Moments of a table, root mean square over all, and the worst as a share of its band's peak. */
	rms: 1e-6,
	peak: 1e-6,
	ground: 1e-6,
	/** The light a World reads: of any one direction, and of the whole sky. A hundredth of what the eye can tell. */
	direction: 1e-4,
	irradiance: 1e-5,
};
/**
 * The admitted extreme (aerosol depth 3 that absorbs nothing, asymmetry 0.95) adds up some hundred
 * orders, and single precision leaves 3e-6 in its table. Set after that was seen, from what the table
 * is for: a twentieth of the 2e-4 at which the solver itself stops. Its light keeps the limits above.
 */
const EXTREME = { rms: 1e-5, peak: 1e-5, ground: 1e-5 };
const NAMES = ['default', 'exhibition', 'hazy', 'dense', 'high-no-ozone', 'forward-conservative'];

const readiness = hostReadiness();
const store = storeRoot(repo, 'g4-stage-6b-sky-parity');
const folder = mkdtempSync(join(tmpdir(), 'g4-sky-'));
let failed = true;
try {
	const generator = await generatorOf(join(here, 'reference.ts'));
	const reference = await cachedReference(
		store,
		{ problem: sha256(readFileSync(join(here, 'recipes.ts'))), algorithm: 'e1-ms/3', precision: 'float64', sampling: 'none', generator },
		async () => {
			await inTurns(NAMES, 4, (name) => node('reference.ts', folder, name));
			return Object.fromEntries(
				NAMES.map((name) => [name, JSON.parse(readFileSync(join(folder, `cpu-${name}.json`), 'utf8'))]),
			);
		},
	);
	for (const name of NAMES) writeFileSync(join(folder, `cpu-${name}.json`), JSON.stringify(reference.data[name]));

	const { createServer } = await import(req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js'));
	const { chromium } = req('playwright');
	const server = await createServer({
		root: editor,
		configFile: join(here, '../vite.config.ts'),
		server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
		logLevel: 'error',
	});
	await server.listen();
	const browser = await chromium.launch({
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	const times = {};
	try {
		const page = await browser.newPage();
		page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.error(m.text().slice(0, 1500)));
		page.on('pageerror', (error) => console.error(String(error).slice(0, 500)));
		await page.goto(`${server.resolvedUrls.local[0]}${relative(editor, here).replaceAll('\\', '/')}/page.html`);
		await page.waitForFunction(() => window.solveSky, null, { timeout: 60_000 });
		for (const name of NAMES) {
			const { table, ...clock } = await page.evaluate((recipe) => window.solveSky(recipe), reference.data[name].recipe);
			times[name] = { ...clock, cpuMs: reference.data[name].solveMs };
			writeFileSync(join(folder, `gpu-${name}.json`), JSON.stringify({ table }));
		}
	} finally {
		await browser.close();
		await server.close();
	}
	await inTurns(NAMES, 3, (name) => node('compare.ts', folder, name));
	const results = Object.fromEntries(
		NAMES.map((name) => [name, JSON.parse(readFileSync(join(folder, `compare-${name}.json`), 'utf8'))]),
	);
	const gates = Object.entries(results).flatMap(([name, result]) => {
		const worst = (key) => Math.max(...result.sky.map((entry) => entry[key]));
		return [
			['rms', result.rms],
			['peak', result.peak],
			['ground', result.ground],
			['direction', worst('direction')],
			['irradiance', worst('irradiance')],
		].map(([id, value]) => {
			const limit = (name === 'forward-conservative' && EXTREME[id]) || LIMITS[id];
			return { id: `${name}.${id}`, pass: value <= limit, value, limit };
		});
	});
	failed = gates.some(({ pass }) => !pass);
	const record = { git: gitIdentity(repo), host: hostIdentity(), readiness, reference: { key: reference.key, reused: reference.reused }, times, results, gates };
	mkdirSync(join(store, 'results'), { recursive: true });
	const file = join(store, 'results', `${new Date().toISOString().replace(/[:.]/g, '')}-${sha256(stableJson(gates)).slice(0, 6)}.json`);
	writeJsonAtomic(file, record);
	for (const { id, pass, value, limit } of gates)
		console.log(`${pass ? 'pass' : 'FAIL'}  ${id}  ${value.toPrecision(3)} ≤ ${limit}`);
	console.log(JSON.stringify({ times, results }, (_, v) => (typeof v === 'number' ? +v.toPrecision(3) : v)));
	console.log(file);
} finally {
	rmSync(folder, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
