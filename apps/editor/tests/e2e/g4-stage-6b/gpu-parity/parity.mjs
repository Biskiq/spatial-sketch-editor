/**
 * G4 Stage 6b WS8 · the view traced on the GPU against the CPU that defines it.
 *
 *   node apps/editor/tests/e2e/g4-stage-6b/gpu-parity/parity.mjs [--plan] [--only=<parts>] [--no-cache] [--no-lock]
 *
 * Options:
 *   --plan             inspect problem/reference cache status and host lock without launching Chromium
 *   --only=<a,b>       run a focused subset of parts (still-life, misty-life, window-life, display, gpu)
 *   --no-cache         regenerate frozen problem artifacts instead of reusing content-addressed QEI artifacts
 *   --no-lock          skip exclusive gpu-timing lease (diagnostic only)
 *
 * Both trace one frozen World with the same random numbers, so what is left between them is
 * single precision and whatever the GPU does wrong. The CPU's pictures are a QEI reference: they
 * are made again when the World, the sampling, or any file their tracer is built from changes, and
 * no file under `gpu-view` is among those. The GPU's pictures are never kept.
 *
 * The light between the patches is noisy and every picture reads one solution of it, so the pictures
 * of both read the same one, and the solves are compared apart, over repeats. Needs WebGPU.
 * `GROUPS=<n>` allows no more groups along one dimension.
 */
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
	cachedArtifact,
	cachedReference,
	gitIdentity,
	hostIdentity,
	hostReadiness,
	QEI_SEMANTICS,
	sha256,
	stableJson,
	storeRoot,
	writeJsonAtomic,
} from '../../../../../../tools/qualification/qei.mjs';
import { acquireLease, preflightResources } from '../../../../../../tools/qualification/coord.mjs';
import { fewGroups, GROUPS } from '../few-groups.mjs';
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
	).catch(({ stderr }) => {
		const at = stderr.search(/^\w*Error/m);
		throw new Error(`${script}: ${stderr.slice(Math.max(0, at), at + 1500)}`);
	});

/** Two-sided 95 % for eight pictures, for four, and for two times sixteen solves. */
const T7 = 2.365;
const T3 = 3.182;
const T30 = 2.042;
/** Set before the first comparison. */
const LIMITS = {
	/** Pixels that only one of them answers for. */
	ownership: 0.001,
	/** Light of a whole view, one colour of one part, with its 95 % interval. */
	total: 0.01,
	/** Light of the darkest quarter of the blocks, likewise. */
	dark: 0.02,
	/** Mean distance between blocks, as a share of the light. */
	blocks: 0.02,
	/** Light that all patches send out, one colour, with its 95 % interval. */
	solve: 0.02,
	/** Spread of the differences between patches in their own standard errors: 1 but for noise. */
	spread: 1.25,
	/** And their mean. */
	lean: 0.1,
};

/** Both read one solution with one set of draws, so hardly anything may be left between them. */
const STILL_LIMITS = { ...LIMITS, total: 0.001, dark: 0.001, blocks: 0.001 };

/**
 * Where bounces aim, each tracer chooses from lists of its own, which costs noise and never light. So
 * these pictures are judged as those of the gallery, and only light that no aim touches as above.
 */
const WINDOW_LIMITS = LIMITS;

/** Same samples, same average: what is left is rounding. */
const DISPLAY_LIMITS = {
	/** Pixels with another coverage. */
	owned: 0,
	/** Mean distance of the pixels and of the picture, as a share of its light. */
	off: 1e-4,
	shift: 1e-5,
	/** The pixel furthest off, against the mean light. */
	most: 0.05,
	/** Colours and normals, the furthest off. */
	guides: 1e-3,
};

function compare(reference, traced, t = T7, limits = LIMITS) {
	const gates = [];
	const gate = (id, value, limit, detail) =>
		gates.push({ id, pass: value <= limit, value, limit, ...detail });
	const views = [...new Set(reference.map((picture) => picture.view))];
	for (const view of views) {
		const pairs = reference
			.filter((picture) => picture.view === view)
			.map((cpu) => [cpu, traced.find((p) => p.view === view && p.picture === cpu.picture)]);
		const pixels = pairs.length * pairs[0][0].owned.length;
		let apart = 0;
		for (const [cpu, gpu] of pairs)
			for (let i = 0; i < cpu.owned.length; i++) if (cpu.owned[i] !== gpu.owned[i]) apart++;
		gate(`${view}.ownership`, apart / pixels, limits.ownership, { apart });
		const all = pairs[0][0].blocks.combined.map(
			(_, i) => pairs.reduce((sum, [cpu]) => sum + cpu.blocks.combined[i], 0) / pairs.length,
		);
		const whole = all.reduce((a, b) => a + b, 0);
		/** The largest relative error that these pictures leave possible. */
		const bound = (blocks, channel) => {
			const light = pairs.map(([cpu]) => blocks.reduce((sum, i) => sum + cpu.blocks[channel][i], 0));
			const off = pairs.map(
				([cpu, gpu], k) => blocks.reduce((sum, i) => sum + gpu.blocks[channel][i], 0) - light[k],
			);
			const mean = off.reduce((a, b) => a + b, 0) / off.length;
			const se = Math.sqrt(off.reduce((s, x) => s + (x - mean) ** 2, 0) / (off.length - 1) / off.length);
			const total = light.reduce((a, b) => a + b, 0) / light.length;
			return { total, value: (Math.abs(mean) + t * se) / total, shift: mean / total, se: se / total };
		};
		for (const channel of Object.keys(pairs[0][0].blocks))
			for (let c = 0; c < 3; c++) {
				const blocks = all.map((_, i) => i).filter((i) => i % 3 === c);
				const { total, value, ...detail } = bound(blocks, channel);
				// The World may have no light of this kind at all; then neither may have any.
				if (total === 0) {
					const any = pairs.some(([, gpu]) => blocks.some((i) => gpu.blocks[channel][i] !== 0));
					gate(`${view}.${channel}.${'rgb'[c]}`, any ? 1 : 0, 0, { total });
					continue;
				}
				// A part with hardly any light is judged by the light it belongs to.
				const share = Math.max(1, (0.01 * whole) / 3 / Math.max(total, 1e-30));
				gate(`${view}.${channel}.${'rgb'[c]}`, value / share, limits.total, { ...detail, total });
			}
		const order = all.map((_, i) => i).sort((a, b) => all[a] - all[b]);
		const dark = bound(order.slice(0, order.length >> 2), 'combined');
		gate(`${view}.dark`, dark.value, limits.dark, { shift: dark.shift, se: dark.se });
		const distance = all.reduce(
			(sum, _, i) =>
				sum +
				Math.abs(
					pairs.reduce((s, [cpu, gpu]) => s + gpu.blocks.combined[i] - cpu.blocks.combined[i], 0) /
						pairs.length,
				),
			0,
		);
		gate(`${view}.blocks`, distance / whole, limits.blocks);
	}
	return gates;
}

/** Two sets of independent solves: their totals, and patch by patch. */
function compareSolves(reference, traced) {
	const gates = [];
	const { areas } = reference[0];
	const moments = (values) => {
		const mean = values.reduce((a, b) => a + b, 0) / values.length;
		const square = values.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (values.length - 1);
		return { mean, error: square / values.length };
	};
	for (let c = 0; c < 3; c++) {
		const [cpu, gpu] = [reference, traced].map((solves) =>
			moments(solves.map(({ exitance }) => areas.reduce((sum, a, i) => sum + a * exitance[3 * i + c], 0))),
		);
		const [shift, se] = [gpu.mean - cpu.mean, Math.sqrt(cpu.error + gpu.error)].map((x) => x / cpu.mean);
		gates.push({ id: `solve.${'rgb'[c]}`, value: Math.abs(shift) + T30 * se, limit: LIMITS.solve, shift, se });
	}
	const apart = [];
	for (let i = 0; i < areas.length; i++) {
		const luminance = ({ exitance: x }) => 0.2126 * x[3 * i] + 0.7152 * x[3 * i + 1] + 0.0722 * x[3 * i + 2];
		const [cpu, gpu] = [reference, traced].map((solves) => moments(solves.map(luminance)));
		if (cpu.error + gpu.error > 0) apart.push((gpu.mean - cpu.mean) / Math.sqrt(cpu.error + gpu.error));
	}
	const { mean } = moments(apart);
	gates.push({ id: 'solve.lean', value: Math.abs(mean), limit: LIMITS.lean });
	gates.push({
		id: 'solve.spread',
		value: Math.sqrt(apart.reduce((sum, z) => sum + z * z, 0) / apart.length),
		limit: LIMITS.spread,
	});
	return gates.map((gate) => ({ ...gate, pass: gate.value <= gate.limit }));
}

const flags = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((arg) => arg.startsWith('--'))
		.map((arg) => {
			const [key, ...value] = arg.slice(2).split('=');
			return [key, value.length ? value.join('=') : true];
		}),
);
const ALL_PARTS = ['still-life', 'misty-life', 'window-life', 'display', 'gpu'];
let selectedParts = ALL_PARTS;
if (flags.only !== undefined) {
	if (typeof flags.only !== 'string' || !flags.only.trim()) {
		console.error(`--only requires a non-empty comma-separated subset of: ${ALL_PARTS.join(', ')}`);
		process.exit(2);
	}
	selectedParts = [...new Set(flags.only.split(',').map((s) => s.trim()).filter(Boolean))];
	if (selectedParts.length === 0) {
		console.error(`--only selection is empty; expected subset of: ${ALL_PARTS.join(', ')}`);
		process.exit(2);
	}
	for (const part of selectedParts) {
		if (!ALL_PARTS.includes(part)) {
			console.error(`unknown --only part ${part}; expected ${ALL_PARTS.join(', ')}`);
			process.exit(2);
		}
	}
}
const partialRun = selectedParts.length < ALL_PARTS.length;
const lockBypassed = Boolean(flags['no-lock']);
const needsMainProblem = selectedParts.includes('display') || selectedParts.includes('gpu');

const readiness = hostReadiness();
const diagnosticReasons = [];
if (partialRun) diagnosticReasons.push(`partial --only=${selectedParts.join(',')}`);
if (GROUPS) diagnosticReasons.push(`override GROUPS=${GROUPS}`);
if (lockBypassed) diagnosticReasons.push('gpu-timing lock bypassed (--no-lock)');
if (!readiness.ready) diagnosticReasons.push(`host not ready: ${readiness.reasons.join(', ')}`);
const evidenceTier = diagnosticReasons.length === 0 ? 'standard' : 'diagnostic';
const store = storeRoot(repo, 'g4-stage-6b-gpu-parity');
const sampling = /export const SAMPLING = (\{[\s\S]*?\n\}) as const;/.exec(
	readFileSync(join(here, 'trace.ts'), 'utf8'),
)[1];
const safeGen = async (path) => {
	try {
		return await generatorOf(path);
	} catch (error) {
		if (flags.plan) return null;
		throw error;
	}
};
const problemGen = needsMainProblem ? await safeGen(join(here, 'problem.ts')) : null;
const stillGen = selectedParts.some((p) => p.endsWith('-life'))
	? await safeGen(join(here, 'still-life.ts'))
	: null;

const problemSpecs = [
	...(needsMainProblem
		? [{ id: 'problem', script: 'problem.ts', args: [], files: ['problem.json', 'problem.bin'], generator: problemGen }]
		: []),
	...(selectedParts.includes('still-life')
		? [{ id: 'still-life', script: 'still-life.ts', args: [], files: ['still-life.json', 'still-life.bin'], generator: stillGen }]
		: []),
	...(selectedParts.includes('misty-life')
		? [{ id: 'misty-life', script: 'still-life.ts', args: ['misty'], files: ['misty-life.json', 'misty-life.bin'], generator: stillGen }]
		: []),
	...(selectedParts.includes('window-life')
		? [{ id: 'window-life', script: 'still-life.ts', args: ['window'], files: ['window-life.json', 'window-life.bin'], generator: stillGen }]
		: []),
];
const problemProvenance = (spec) => ({
	problem: `gpu-parity/${spec.id}`,
	algorithm: 'frozen-problem/1',
	precision: 'float64',
	sampling,
	script: spec.script,
	args: spec.args,
	generator: spec.generator,
});

if (flags.plan) {
	const check = preflightResources(store, { workloadClass: 'gpu-timing', requireQuietHost: false });
	const omitted = ALL_PARTS.filter((part) => !selectedParts.includes(part));
	console.log(`gpu-parity dry-run plan · parts: ${selectedParts.join(', ')}${partialRun ? ' (partial)' : ''} · tier: ${evidenceTier}`);
	if (omitted.length > 0) console.log(`  omitted parts   : ${omitted.join(', ')}`);
	if (diagnosticReasons.length > 0) console.log(`  diagnostic      : ${diagnosticReasons.join('; ')}`);
	for (const spec of problemSpecs) {
		if (!spec.generator) {
			console.log(`  problem ${spec.id.padEnd(12)} : preflight blocked (dependencies missing — run npm ci)`);
			continue;
		}
		const key = sha256(
			stableJson({ semantics: QEI_SEMANTICS, files: [...spec.files].sort(), ...problemProvenance(spec) }),
		);
		const hit = existsSync(join(store, 'artifacts', key, 'provenance.json'));
		console.log(`  problem ${spec.id.padEnd(12)} : ${hit ? 'CACHE HIT (saves ~9-35 s)' : 'miss (will build)'} [${key.slice(0, 12)}]`);
	}
	console.log(`  gpu-timing lock : ${check.ok ? 'free' : check.blockers.join('; ')}`);
	console.log(`  host readiness  : ${readiness.ready ? 'ready' : readiness.reasons.join(', ')}`);
	process.exit(0);
}

let releaseLock = null;
if (!flags['no-lock']) {
	releaseLock = acquireLease(store, {
		workloadClass: 'gpu-timing',
		owner: process.env.QEI_OWNER ?? 'gpu-parity',
		label: `gpu-parity ${selectedParts.join(',')}`,
		worktree: repo,
	});
	process.on('exit', () => releaseLock?.());
}

const folder = mkdtempSync(join(tmpdir(), 'g4-parity-'));
const started = performance.now();
const clock = {};
const problemCache = {};
const timed = async (name, work) => {
	const from = performance.now();
	const result = await work();
	clock[name] = Math.round(performance.now() - from);
	return result;
};
let failed = true;
try {
	await timed('problem', () =>
		Promise.all(
			problemSpecs.map(async (spec) => {
				if (flags['no-cache']) {
					await node(spec.script, folder, ...spec.args);
					problemCache[spec.id] = { reused: false };
					return;
				}
				const art = await cachedArtifact(store, problemProvenance(spec), spec.files, (stage) =>
					node(spec.script, stage, ...spec.args),
				);
				for (const name of spec.files) copyFileSync(art.files[name], join(folder, name));
				problemCache[spec.id] = { reused: art.reused, key: art.key.slice(0, 12), generationMs: art.meta.generationMs };
			}),
		),
	);
	let problem = null;
	let reference = null;
	if (needsMainProblem) {
		problem = sha256(
			sha256(readFileSync(join(folder, 'problem.json'))) + sha256(readFileSync(join(folder, 'problem.bin'))),
		);
		const generator = await generatorOf(join(here, 'reference.ts'));
		const gpuFiles = Object.keys(generator.files).filter((file) => file.includes('/gpu-view/'));
		if (gpuFiles.length) throw new Error(`The reference depends on the GPU view: ${gpuFiles.join(' ')}`);
		const PARTS = 4;
		reference = await timed('reference', () =>
			cachedReference(
				store,
				{ problem, algorithm: 'cpu-view/2', precision: 'float64', sampling, generator },
				async () => {
					// Once for the solution that all pictures read, then the pictures and the solves.
					await node('reference.ts', folder, '0', '1');
					await Promise.all(
						Array.from({ length: PARTS }, (_, i) => node('reference.ts', folder, String(i), String(PARTS))),
					);
					const read = (name) => JSON.parse(readFileSync(join(folder, `${name}.json`), 'utf8'));
					const parts = Array.from({ length: PARTS }, (_, i) => read(`reference-${i}`));
					return {
						solution: read('solution'),
						pictures: parts.flatMap(({ pictures }) => pictures),
						solves: parts.flatMap(({ solves }) => solves),
					};
				},
			),
		);
	}

	const { createServer } = await import(
		req.resolve('vite').replace(/index\.cjs$/, 'dist/node/index.js')
	);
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
	let traced = null;
	let stillLife = null;
	let mistyLife = null;
	let windowLife = null;
	let display = null;
	const errors = [];
	try {
		const page = await browser.newPage();
		if (GROUPS) await page.addInitScript(fewGroups, GROUPS);
		page.on('pageerror', (error) => errors.push(String(error).slice(0, 500)));
		await page.route('**/parity/*.{json,bin}', (route) =>
			route.fulfill({ path: join(folder, route.request().url().split('/').pop()) }),
		);
		await page.goto(
			`${server.resolvedUrls.local[0]}${relative(editor, here).replaceAll('\\', '/')}/page.html`,
		);
		await timed('open', () => page.waitForFunction(() => window.parity, null, { timeout: 120_000 }));
		if (selectedParts.includes('still-life'))
			stillLife = await timed('still-life', () => page.evaluate(() => window.stillLife('still-life')));
		if (selectedParts.includes('misty-life'))
			mistyLife = await timed('misty-life', () => page.evaluate(() => window.stillLife('misty-life')));
		if (selectedParts.includes('window-life'))
			windowLife = await timed('window-life', () => page.evaluate(() => window.stillLife('window-life')));
		if (selectedParts.includes('display'))
			display = await timed('display', () => page.evaluate((solution) => window.display(solution), reference.data.solution));
		if (selectedParts.includes('gpu'))
			traced = await timed('gpu', () => page.evaluate((solution) => window.parity(solution), reference.data.solution));
	} finally {
		if (errors.length) console.error(errors.join('\n'));
		await browser.close();
		await server.close();
	}
	const gpuPics = [...(traced?.pictures ?? []), ...(stillLife?.gpu ?? []), ...(mistyLife?.gpu ?? []), ...(windowLife?.gpu ?? [])];
	const cpuPics = [
		...(traced ? reference.data.pictures : []),
		...(stillLife?.cpu ?? []),
		...(mistyLife?.cpu ?? []),
		...(windowLife?.cpu ?? []),
	];
	const byGpu = gpuPics.every(({ labels }) => labels.includes('gpu-view'));
	const byCpu = cpuPics.every(({ labels }) => !labels.includes('gpu-view'));
	const gates = [
		...(gpuPics.length > 0 || cpuPics.length > 0
			? [{ id: 'tracers', pass: byGpu && byCpu, value: `gpu ${byGpu}, cpu ${byCpu}` }]
			: []),
		...(traced ? compare(reference.data.pictures, traced.pictures) : []),
		...(stillLife ? compare(stillLife.cpu, stillLife.gpu, T3, STILL_LIMITS).map((gate) => ({ ...gate, id: `still-life.${gate.id}` })) : []),
		...(mistyLife ? compare(mistyLife.cpu, mistyLife.gpu, T3, STILL_LIMITS).map((gate) => ({ ...gate, id: `misty-life.${gate.id}` })) : []),
		...(windowLife ? compare(windowLife.cpu, windowLife.gpu, T3, WINDOW_LIMITS).map((gate) => ({ ...gate, id: `window-life.${gate.id}` })) : []),
		...(windowLife
			? compare(windowLife.cpu, windowLife.gpu, T3, STILL_LIMITS)
					.filter(({ id }) => id.includes('explicitU'))
					.map((gate) => ({ ...gate, id: `window-life.gathered.${gate.id}` }))
			: []),
		// The picture that stays on the GPU against the one that is read, before the denoiser.
		...(display
			? display.flatMap(({ view, ...found }) =>
					Object.entries(found).map(([name, value]) => ({
						id: `display.${view}.${name}`,
						pass: value <= DISPLAY_LIMITS[name],
						value,
						limit: DISPLAY_LIMITS[name],
					})),
				)
			: []),
		...(traced ? compareSolves(reference.data.solves, traced.solves) : []),
		// The GPU against itself: caustic light may not touch the ordinary light under it.
		...(traced
			? Object.entries(traced.ordinary).map(([view, { pixels, changed }]) => ({
					id: `${view}.ordinary-unchanged`,
					pass: pixels > 0 && changed === 0,
					value: changed,
					limit: 0,
					detail: `${pixels} pixels`,
				}))
			: []),
	];
	const executedParts = [];
	if (stillLife) executedParts.push('still-life');
	if (mistyLife) executedParts.push('misty-life');
	if (windowLife) executedParts.push('window-life');
	if (display) executedParts.push('display');
	if (traced) executedParts.push('gpu');
	const requiredParts = evidenceTier === 'standard' || !partialRun ? ALL_PARTS : selectedParts;
	const missingParts = requiredParts.filter((part) => !executedParts.includes(part));
	for (const part of missingParts) {
		gates.push({ id: `part.${part}.executed`, pass: false, value: 'omitted', limit: 'executed' });
	}
	const partGateCheck = {
		'still-life': (id) => id.startsWith('still-life.'),
		'misty-life': (id) => id.startsWith('misty-life.'),
		'window-life': (id) => id.startsWith('window-life.'),
		display: (id) => id.startsWith('display.'),
		gpu: (id) => id.startsWith('solve.') || id.endsWith('.ordinary-unchanged'),
	};
	for (const part of executedParts) {
		const check = partGateCheck[part];
		if (check && !gates.some((g) => check(g.id))) {
			gates.push({ id: `part.${part}.gates`, pass: false, value: 0, limit: '>= 1' });
		}
	}
	const omittedParts = ALL_PARTS.filter((part) => !executedParts.includes(part));
	failed = gates.length === 0 || gates.some(({ pass }) => !pass);
	const record = {
		git: gitIdentity(repo),
		host: hostIdentity(),
		readiness,
		evidenceTier,
		diagnosticReasons,
		lockBypassed,
		partial: partialRun,
		selectedParts,
		executedParts,
		omittedParts,
		problemCache,
		reference: reference
			? { key: reference.key, reused: reference.reused, generationMs: reference.meta.generationMs }
			: null,
		problem,
		clock: { ...clock, all: Math.round(performance.now() - started) },
		gates,
	};
	mkdirSync(join(store, 'results'), { recursive: true });
	const file = join(store, 'results', `${new Date().toISOString().replace(/[:.]/g, '')}-${sha256(stableJson(gates)).slice(0, 6)}.json`);
	writeJsonAtomic(file, record);
	for (const { id, pass, value, limit, shift, se } of gates)
		console.log(
			`${pass ? 'pass' : 'FAIL'}  ${id}  ${typeof value === 'number' ? value.toPrecision(3) : value}${limit === undefined ? '' : ` ≤ ${limit}`}${shift === undefined ? '' : `  (${(100 * shift).toFixed(3)} % ± ${(100 * se).toFixed(3)})`}`,
		);
	console.log(
		JSON.stringify({
			evidenceTier,
			diagnosticReasons,
			lockBypassed,
			partial: partialRun,
			problemCache,
			...(record.reference ?? {}),
			...record.clock,
		}),
		file,
	);
} finally {
	releaseLock?.();
	rmSync(folder, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
